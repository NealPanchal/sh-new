import fs from 'fs';
import path from 'path';
import { deduplicateMaterialRates, deduplicateCustomerSites } from './utils';
import {
  saveDocToFirestoreRest,
  fetchDocFromFirestoreRest,
  fetchCollectionDocsFromFirestoreRest,
  deleteDocFromFirestoreRest,
} from './server-firestore';
import {
  saveDocToSupabase,
  fetchDocFromSupabase,
  fetchDocWithVersionFromSupabase,
  fetchDocUpdatedAtFromSupabase,
  fetchCollectionDocsFromSupabase,
  deleteDocFromSupabase,
  isSupabaseInCooldown,
} from './server-supabase';

const DATA_DIR = path.join(process.cwd(), 'data');
const TMP_DATA_DIR = path.join('/tmp', 'showhouse_data');

// In-memory cache with TTL + remote updated_at tracking so unchanged 2-3MB bundles cost 0KB data egress
const inMemoryCache = new Map<string, any>();
const cacheTimestamps = new Map<string, number>();
const cacheRemoteUpdatedAt = new Map<string, number>();
const firestoreHydrated = new Set<string>();
const supabaseHydrated = new Set<string>();
const degradedFallback = new Set<string>();
const inFlightSyncPromises = new Map<string, Promise<any>>();
const CACHE_TTL_MS = 10000;

const SUPABASE_AUTHORITATIVE_BUNDLES = new Set<string>([
  'customers.json',
  'challans.json',
  'quotations.json',
  'payments.json',
  'goods_returns.json',
  'manual_ledger_entries.json',
  'customer_sites.json',
]);

export function isGenericCreator(val: unknown): boolean {
  const s = String(val || '').trim().toLowerCase();
  return !s || s === 'admin' || s === 'adminsh' || s === 'admin sh' || s === 'demo-user' || s === 'system';
}

export function mergeCustomerRecords(existing: any, incoming: any): any {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const tPrev = new Date(existing.updated_at || existing.created_at || 0).getTime();
  const tNext = new Date(incoming.updated_at || incoming.created_at || 0).getTime();
  const nextIsNewer = tNext >= tPrev;

  const mergedSites = deduplicateCustomerSites(
    nextIsNewer
      ? [...(Array.isArray(existing.sites) ? existing.sites : []), ...(Array.isArray(incoming.sites) ? incoming.sites : [])]
      : [...(Array.isArray(incoming.sites) ? incoming.sites : []), ...(Array.isArray(existing.sites) ? existing.sites : [])]
  );

  const delSet = new Set<string>(
    [
      ...(Array.isArray(existing.deleted_rate_ids) ? existing.deleted_rate_ids : []),
      ...(Array.isArray(incoming.deleted_rate_ids) ? incoming.deleted_rate_ids : []),
    ].filter((x) => typeof x === 'string' && x.trim())
  );
  const mergedRates = deduplicateMaterialRates(
    [
      ...(Array.isArray(existing.material_rates) ? existing.material_rates : []),
      ...(Array.isArray(incoming.material_rates) ? incoming.material_rates : []),
    ].filter((r) => r && (!r.id || !delSet.has(String(r.id)))),
    mergedSites
  );

  const base = nextIsNewer ? { ...existing, ...incoming } : { ...incoming, ...existing };

  // Never let a generic 'admin' / empty challan-rebuilt record overwrite a real employee owner
  const pickOwnerField = (field: string): string => {
    const first = nextIsNewer ? incoming?.[field] : existing?.[field];
    const second = nextIsNewer ? existing?.[field] : incoming?.[field];
    if (!isGenericCreator(first)) return String(first).trim();
    if (!isGenericCreator(second)) return String(second).trim();
    return String(first || second || '').trim();
  };

  const preservedCreatedBy = pickOwnerField('created_by') || pickOwnerField('user_id');
  const preservedCreatorName = pickOwnerField('creator_name') || preservedCreatedBy;
  const preservedUserId = pickOwnerField('user_id') || preservedCreatedBy || 'admin';
  const preservedAssignedId = pickOwnerField('assigned_staff_id');
  const preservedAssignedName = pickOwnerField('assigned_staff_name');

  const mergedDeletedIds = Array.from(delSet).slice(-50);
  return {
    ...base,
    name: String(base.name || base.business_name || base.contact_person || 'Customer').trim(),
    business_name: String(base.business_name || base.name || 'Customer').trim(),
    company_name: String(base.company_name || base.business_name || base.name || 'Customer').trim(),
    contact_person: String(base.contact_person || base.name || 'Customer').trim(),
    ...(preservedCreatedBy ? { created_by: preservedCreatedBy } : {}),
    ...(preservedCreatorName ? { creator_name: preservedCreatorName } : {}),
    user_id: preservedUserId,
    ...(preservedAssignedId ? { assigned_staff_id: preservedAssignedId } : {}),
    ...(preservedAssignedName ? { assigned_staff_name: preservedAssignedName } : {}),
    sites: mergedSites,
    material_rates: mergedRates,
    ...(mergedDeletedIds.length > 0 ? { deleted_rate_ids: mergedDeletedIds } : {}),
  };
}

function mergeBundleArrays(filename: string, prevArr: any[], nextArr: any[], idField = 'id'): any[] {
  if (filename === 'customers.json') {
    const map = new Map<string, any>();
    for (const c of prevArr) {
      if (c?.id) map.set(c.id, c);
    }
    for (const rc of nextArr) {
      if (!rc?.id) continue;
      const existing = map.get(rc.id);
      map.set(rc.id, existing ? mergeCustomerRecords(existing, rc) : rc);
    }
    return Array.from(map.values());
  }

  const mergedMap = new Map<string, any>();
  for (const item of prevArr) {
    const k = item?.[idField] || item?.id;
    if (k) mergedMap.set(String(k), item);
  }
  for (const item of nextArr) {
    const k = item?.[idField] || item?.id;
    if (k) mergedMap.set(String(k), item);
  }
  return Array.from(mergedMap.values());
}

function guardAgainstShrink<T>(filename: string, data: T): T {
  const mapping = FIRESTORE_SYNC_MAP[filename];
  if (!mapping?.wrapAs || !Array.isArray(data)) return data;
  const prevCached = inMemoryCache.get(filename);
  if (Array.isArray(prevCached) && prevCached.length > data.length + 5) {
    console.warn(
      `[server-storage] Prevented partial shrink of ${filename}: incoming=${data.length}, previous=${prevCached.length}. Merging safely.`
    );
    return mergeBundleArrays(filename, prevCached, data, mapping.idField || 'id') as unknown as T;
  }
  return data;
}

function ensureDirSafe(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    return true;
  } catch {
    return false;
  }
}

// Initialize directories safely
ensureDirSafe(DATA_DIR);
ensureDirSafe(TMP_DATA_DIR);

interface SyncConfig {
  collection: string;
  docId: string;
  wrapAs?: string;
  saveIndividualToCollection?: string;
  idField?: string;
  skipFirestoreBundle?: boolean;
}

const FIRESTORE_SYNC_MAP: Record<string, SyncConfig> = {
  'admin_credentials.json': { collection: 'auth_config', docId: 'admin_credentials' },
  'security_config.json': { collection: 'auth_config', docId: 'security_config' },
  'employees.json': {
    collection: 'auth_config',
    docId: 'employees',
    wrapAs: 'list',
    saveIndividualToCollection: 'employees',
    idField: 'username',
  },
  'settings.json': { collection: 'settings', docId: 'business_profile' },
  'security_audit_logs.json': { collection: 'auth_config', docId: 'security_audit_logs', wrapAs: 'list' },
  'customers.json': {
    collection: 'customers',
    docId: 'all_customers',
    wrapAs: 'list',
    saveIndividualToCollection: 'customers',
    idField: 'id',
  },
  'manual_ledger_entries.json': {
    collection: 'manual_ledger_entries',
    docId: 'all_entries',
    wrapAs: 'list',
    saveIndividualToCollection: 'manual_ledger_entries',
    idField: 'id',
  },
  'payments.json': {
    collection: 'payments',
    docId: 'all_payments',
    wrapAs: 'list',
    saveIndividualToCollection: 'payments',
    idField: 'id',
  },
  'goods_returns.json': {
    collection: 'goods_returns',
    docId: 'all_returns',
    wrapAs: 'list',
    saveIndividualToCollection: 'goods_returns',
    idField: 'id',
  },
  'site_adjustments.json': { collection: 'site_adjustments', docId: 'all_adjustments', wrapAs: 'list' },
  'quotations.json': {
    collection: 'quotations',
    docId: 'all_quotations',
    wrapAs: 'list',
    saveIndividualToCollection: 'quotations',
    idField: 'id',
  },
  'challans.json': {
    collection: 'challans',
    docId: 'all_challans',
    wrapAs: 'list',
    saveIndividualToCollection: 'challans',
    idField: 'id',
    skipFirestoreBundle: true,
  },
  'customer_sites.json': {
    collection: 'customer_sites',
    docId: 'all_sites',
    wrapAs: 'list',
    saveIndividualToCollection: 'customer_sites',
    idField: 'id',
  },
  'credit_exceptions.json': {
    collection: 'credit_exceptions',
    docId: 'all_exceptions',
    wrapAs: 'list',
    saveIndividualToCollection: 'credit_exceptions',
    idField: 'id',
  },
  'user_totp_credentials.json': {
    collection: 'auth_config',
    docId: 'user_totp_credentials',
  },
};

/**
 * Universal safe data writer
 * Automatically handles serverless read-only file systems (EROFS on Vercel/Lambda)
 * Stores in memory -> writes to /tmp/showhouse_data -> attempts cwd/data -> dual-syncs to Firestore REST
 */
export function safeWriteDataFile<T = any>(filename: string, data: T, localCacheOnly = false): boolean {
  if (!filename) return false;

  // Read prevCached BEFORE updating inMemoryCache so shrink guard actually works!
  const safeData = guardAgainstShrink(filename, data);

  // 1. Keep in memory cache with fresh timestamp
  inMemoryCache.set(filename, safeData);
  cacheTimestamps.set(filename, Date.now());
  firestoreHydrated.add(filename);

  const content = typeof safeData === 'string' ? safeData : JSON.stringify(safeData, null, 2);
  const contentSize = Buffer.byteLength(content, 'utf8');
  const isLargeDoc = contentSize > 900_000; // Auto-skip Firestore bundle if > 900KB (1 MiB limit)
  let writtenSuccessfully = false;

  // 2. Always write to /tmp/showhouse_data/ (guaranteed writable on Linux/Vercel/Lambda/Mac)
  try {
    ensureDirSafe(TMP_DATA_DIR);
    const tmpPath = path.join(TMP_DATA_DIR, filename);
    fs.writeFileSync(tmpPath, content, 'utf-8');
    writtenSuccessfully = true;
  } catch (tmpErr) {
    console.warn(`[server-storage] /tmp write fallback failed for ${filename}:`, tmpErr);
  }

  // 3. Try writing to primary process.cwd()/data/ (silently ignore EROFS on serverless)
  try {
    ensureDirSafe(DATA_DIR);
    const primaryPath = path.join(DATA_DIR, filename);
    fs.writeFileSync(primaryPath, content, 'utf-8');
    writtenSuccessfully = true;
  } catch {
    // Expected on Vercel / AWS Lambda where /var/task is read-only (EROFS)
  }

  if (localCacheOnly) {
    return writtenSuccessfully || true;
  }

  // 4. Background sync to Supabase & Firestore ONLY when this runtime wasn't hydrated from a degraded fallback
  const mapping = FIRESTORE_SYNC_MAP[filename];
  if (mapping && !degradedFallback.has(filename)) {
    // Route critical customer/challan bundles through safeWriteDataFileAsync so they ALWAYS merge with live Supabase first
    if (filename === 'customers.json' || filename === 'challans.json') {
      void safeWriteDataFileAsync(filename, safeData).catch(() => {});
      return writtenSuccessfully || true;
    }

    const payload = mapping.wrapAs
      ? { [mapping.wrapAs]: safeData, count: Array.isArray(safeData) ? safeData.length : 1 }
      : typeof safeData === 'object' && safeData !== null
      ? safeData
      : { value: safeData };

    const shouldSkipFirestore = mapping.skipFirestoreBundle || isLargeDoc;
    if (!shouldSkipFirestore) {
      saveDocToFirestoreRest(mapping.collection, mapping.docId, payload).catch((syncErr) => {
        console.warn(`[server-storage] Firestore REST sync warning for ${filename}:`, syncErr);
      });
    }

    // Background sync to Supabase PostgreSQL (Unlimited Free)
    saveDocToSupabase(mapping.collection, mapping.docId, payload).catch(() => {});

    return writtenSuccessfully || true;
  }

  return writtenSuccessfully || true;
}

/**
 * Universal async data writer for Serverless / Cloud environments.
 * Writes Supabase PostgreSQL first (fast & authoritative), verifying against live Supabase
 * before overwriting critical customer/challan bundles so stale Lambdas can NEVER shrink cloud data.
 */
export async function safeWriteDataFileAsync<T = any>(filename: string, data: T): Promise<boolean> {
  if (!filename) return false;

  // Read prevCached BEFORE updating inMemoryCache!
  let safeData: any = guardAgainstShrink(filename, data);
  const mapping = FIRESTORE_SYNC_MAP[filename];

  // If this instance had failed to read Supabase earlier OR is writing a critical bundle,
  // merge safely against live Supabase copy first so a timeout/stale cache never shrinks or drops data
  // (Skip redundant 1.5-2.5MB re-fetch if this instance JUST hydrated cleanly from Supabase within 4 seconds)
  const memCached = inMemoryCache.get(filename);
  const memAgeMs = Date.now() - (cacheTimestamps.get(filename) || 0);
  const recentlyHydratedFromSupabase =
    supabaseHydrated.has(filename) &&
    !degradedFallback.has(filename) &&
    memAgeMs >= 0 &&
    memAgeMs < 4000 &&
    Array.isArray(memCached) &&
    Array.isArray(safeData) &&
    safeData.length >= memCached.length;

  if (
    mapping?.wrapAs &&
    Array.isArray(safeData) &&
    !recentlyHydratedFromSupabase &&
    (degradedFallback.has(filename) || filename === 'customers.json' || filename === 'challans.json')
  ) {
    let liveSupa: any = null;
    try {
      liveSupa = await fetchDocFromSupabase(mapping.collection, mapping.docId);
      if (!liveSupa) {
        await new Promise((r) => setTimeout(r, 200));
        liveSupa = await fetchDocFromSupabase(mapping.collection, mapping.docId);
      }
      const liveList = Array.isArray(liveSupa?.[mapping.wrapAs]) ? liveSupa![mapping.wrapAs] : null;
      if (liveList && (filename === 'customers.json' || liveList.length > safeData.length + 3)) {
        console.warn(
          `[server-storage] Cloud shrink-guard merged live Supabase ${filename}: incoming=${safeData.length}, live=${liveList.length}`
        );
        safeData = mergeBundleArrays(filename, liveList, safeData, mapping.idField || 'id');
      }
      if (liveSupa) {
        supabaseHydrated.add(filename);
        degradedFallback.delete(filename);
      }
    } catch {}

    // Never allow a degraded runtime (or unverified write when Supabase could not be read) to clobber cloud customers/challans
    if (!liveSupa && (degradedFallback.has(filename) || (filename === 'customers.json' && safeData.length < 380))) {
      console.error(
        `[server-storage] Aborting Supabase overwrite for ${filename}: live cloud copy unreachable during write (incoming=${safeData.length}).`
      );
      return false;
    }
  }

  // 1. Keep merged result in memory cache with fresh timestamp (clear remote version tag so next expiry re-validates)
  inMemoryCache.set(filename, safeData);
  cacheTimestamps.set(filename, Date.now());
  cacheRemoteUpdatedAt.delete(filename);
  firestoreHydrated.add(filename);

  const content = typeof safeData === 'string' ? safeData : JSON.stringify(safeData, null, 2);
  let writtenSuccessfully = false;

  // 2. Always write to /tmp/showhouse_data/ (guaranteed writable on Linux/Vercel/Lambda/Mac)
  try {
    ensureDirSafe(TMP_DATA_DIR);
    const tmpPath = path.join(TMP_DATA_DIR, filename);
    fs.writeFileSync(tmpPath, content, 'utf-8');
    writtenSuccessfully = true;
  } catch (tmpErr) {
    console.warn(`[server-storage] /tmp write failed for ${filename}:`, tmpErr);
  }

  // 3. Try writing to primary process.cwd()/data/ (silently ignore EROFS on serverless)
  try {
    ensureDirSafe(DATA_DIR);
    const primaryPath = path.join(DATA_DIR, filename);
    fs.writeFileSync(primaryPath, content, 'utf-8');
    writtenSuccessfully = true;
  } catch {
    // Expected on Vercel / AWS Lambda where /var/task is read-only (EROFS)
  }

  // 4. Primary cloud persistence: Supabase PostgreSQL FIRST
  const payload = mapping?.wrapAs
    ? { [mapping.wrapAs]: safeData, count: Array.isArray(safeData) ? safeData.length : 1 }
    : typeof safeData === 'object' && safeData !== null
    ? safeData
    : { value: safeData };
  const contentSize = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  const isLargeDoc = contentSize > 900_000; // Auto-skip Firestore bundle if > 900KB (1 MiB limit)
  let cloudSaved = false;
  if (mapping) {

    try {
      const supaOk = await saveDocToSupabase(mapping.collection, mapping.docId, payload);
      if (supaOk) {
        cloudSaved = true;
        writtenSuccessfully = true;
      }
    } catch (supaErr) {
      console.warn(`[server-storage] Supabase sync note for ${filename}:`, supaErr);
    }

    // Secondary cloud mirror: fire-and-forget when Supabase succeeded so saves never stall on Firestore 429s
    // BUT skip Firestore bundle write if skipFirestoreBundle is true OR document is too large
    const shouldSkipFirestore = mapping.skipFirestoreBundle || isLargeDoc;
    if (cloudSaved) {
      if (!shouldSkipFirestore) {
        void saveDocToFirestoreRest(mapping.collection, mapping.docId, payload).catch(() => {});
      } else {
        const reason = mapping.skipFirestoreBundle ? 'skipFirestoreBundle=true' : `size=${contentSize} bytes > 900KB`;
        console.log(`[server-storage] Skipping Firestore bundle write for ${filename} (${reason})`);
      }
    } else {
      if (!shouldSkipFirestore) {
        try {
          const fsOk = await Promise.race([
            saveDocToFirestoreRest(mapping.collection, mapping.docId, payload),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 6000)),
          ]);
          if (fsOk) {
            cloudSaved = true;
            writtenSuccessfully = true;
          }
        } catch (syncErr) {
          console.warn(`[server-storage] Firestore REST sync warning for ${filename}:`, syncErr);
        }
      }
    }
    return cloudSaved;
  }

  return writtenSuccessfully;
}

/**
 * Universal safe data reader
 * Reads from memory cache -> /tmp -> primary data/ -> fallback
 */
export function safeReadDataFile<T = any>(filename: string, fallback: T): T {
  if (!filename) return fallback;

  // 1. In-memory cache
  if (inMemoryCache.has(filename)) {
    return inMemoryCache.get(filename);
  }

  // 2. /tmp data file (contains latest serverless writes)
  try {
    const tmpPath = path.join(TMP_DATA_DIR, filename);
    if (fs.existsSync(tmpPath)) {
      const raw = fs.readFileSync(tmpPath, 'utf-8');
      if (raw.trim()) {
        const parsed = JSON.parse(raw);
        inMemoryCache.set(filename, parsed);
        return parsed;
      }
    }
  } catch {}

  // 3. Primary data/ file
  try {
    const primaryPath = path.join(DATA_DIR, filename);
    if (fs.existsSync(primaryPath)) {
      const raw = fs.readFileSync(primaryPath, 'utf-8');
      if (raw.trim()) {
        const parsed = JSON.parse(raw);
        inMemoryCache.set(filename, parsed);
        return parsed;
      }
    }
  } catch {}

  return fallback;
}

/**
 * Returns true if the given filename has been hydrated from cloud storage in this runtime.
 */
export function isDataFileHydrated(filename: string): boolean {
  return firestoreHydrated.has(filename);
}

export function isDataFileDegraded(filename: string): boolean {
  return degradedFallback.has(filename);
}

let lastAuthoritativeChallanSyncAt = 0;

/**
 * Shared authoritative challan hydrator for Ledger & Credit Control APIs.
 * Merges all_challans + recent individual updates and clears degradedFallback ONLY when a full bundle loaded.
 */
export async function syncAuthoritativeChallansSnapshot(forceFresh = false): Promise<boolean> {
  if (!forceFresh && Date.now() - lastAuthoritativeChallanSyncAt < 60000 && isDataFileHydrated('challans.json') && !isDataFileDegraded('challans.json')) {
    const cached = readRuntimeTmpDataFile<any[]>('challans.json', []);
    if (Array.isArray(cached) && cached.length > 0) {
      return true;
    }
  }
  if (isSupabaseInCooldown() && isDataFileHydrated('challans.json') && !isDataFileDegraded('challans.json')) {
    const cached = readRuntimeTmpDataFile<any[]>('challans.json', []);
    if (Array.isArray(cached) && cached.length > 0) {
      return true;
    }
  }
  try {
    const { fetchAllChallansWithMeta } = await import('./server-firestore');
    const [remoteMeta, delDoc] = await Promise.all([
      fetchAllChallansWithMeta(true, forceFresh),
      isSupabaseInCooldown() ? Promise.resolve(null) : fetchDocFromSupabase('challans', 'deleted_ids').catch(() => null),
    ]);
    const remote = remoteMeta.challans;
    const deletedIds = new Set<string>(Array.isArray(delDoc?.ids) ? delDoc.ids.map(String) : []);
    if (Array.isArray(remote) && remote.length > 0 && remoteMeta.bundleLoaded) {
      const filtered = remote.filter((c) => c && c.id && !(deletedIds.has(c.id) && !c.is_deleted));
      safeWriteDataFile('challans.json', filtered, true);
      degradedFallback.delete('challans.json');
      lastAuthoritativeChallanSyncAt = Date.now();
      return true;
    }
  } catch (err) {
    console.warn('[server-storage] Authoritative challan sync fallback:', err);
  }
  const fallback = await syncFromFirestoreIfCold('challans.json', [], false);
  return Array.isArray(fallback) && fallback.length > 0 && !isDataFileDegraded('challans.json');
}

/**
 * Reads runtime-written /tmp cache ONLY (never static Git-bundled seed files in data/).
 */
export function readRuntimeTmpDataFile<T = any>(filename: string, fallback: T): T {
  if (!filename) return fallback;
  try {
    const tmpPath = path.join(TMP_DATA_DIR, filename);
    if (fs.existsSync(tmpPath)) {
      const raw = fs.readFileSync(tmpPath, 'utf-8');
      if (raw.trim()) {
        return JSON.parse(raw) as T;
      }
    }
  } catch {}
  return fallback;
}

/**
 * Invalidate memory cache key
 */
export function invalidateDataCache(filename: string): void {
  inMemoryCache.delete(filename);
  cacheTimestamps.delete(filename);
  firestoreHydrated.delete(filename);
}

/**
 * Normalize and sanitize remote datasets when cloud storage is already the source of truth.
 * IMPORTANT: Never merge static Git-bundled seed files back over cloud datasets for transactional/deletable stores,
 * otherwise deleted challans/ledger entries resurrect on cold serverless starts.
 */
function normalizeAndMergeWithLocal(filename: string, remoteData: any, fromCloudAuthoritative = false): any {
  if (!remoteData) return remoteData;
  if (filename === 'customers.json') {
    const local = fromCloudAuthoritative ? [] : safeReadDataFile<any[]>('customers.json', []);
    const remoteList = Array.isArray(remoteData) ? remoteData : [];
    const map = new Map<string, any>();
    for (const c of local) {
      if (c && c.id) map.set(c.id, c);
    }
    for (const rc of remoteList) {
      if (!rc || !rc.id) continue;
      const existing = map.get(rc.id);
      map.set(rc.id, existing ? mergeCustomerRecords(existing, rc) : mergeCustomerRecords(null, rc));
    }
    return Array.from(map.values());
  }

  if (fromCloudAuthoritative) {
    return remoteData;
  }

  if (filename === 'challans.json') {
    const local = safeReadDataFile<any[]>('challans.json', []);
    const remoteList = Array.isArray(remoteData) ? remoteData : [];
    const map = new Map<string, any>();
    for (const c of local) {
      if (c && (c.id || c.challan_number)) map.set(c.id || c.challan_number, c);
    }
    for (const rc of remoteList) {
      if (!rc || (!rc.id && !rc.challan_number)) continue;
      const key = rc.id || rc.challan_number;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, rc);
      } else {
        const tLocal = new Date(existing.updated_at || existing.created_at || 0).getTime();
        const tRemote = new Date(rc.updated_at || rc.created_at || 0).getTime();
        const winner = tRemote >= tLocal ? { ...existing, ...rc } : { ...rc, ...existing };
        if (!Array.isArray(winner.items) || winner.items.length === 0) {
          const fallbackItems =
            Array.isArray(rc.items) && rc.items.length > 0
              ? rc.items
              : Array.isArray(existing.items) && existing.items.length > 0
              ? existing.items
              : null;
          if (fallbackItems) {
            winner.items = fallbackItems;
          }
        }
        map.set(key, winner);
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      const da = new Date(b.challan_date || b.created_at || 0).getTime();
      const db = new Date(a.challan_date || a.created_at || 0).getTime();
      return da - db;
    });
  }

  if (filename === 'customer_sites.json') {
    const local = safeReadDataFile<any[]>('customer_sites.json', []);
    const remoteList = Array.isArray(remoteData) ? remoteData : [];
    const map = new Map<string, any>();
    for (const s of local) {
      if (s && s.id) map.set(s.id, s);
    }
    for (const rs of remoteList) {
      if (!rs || !rs.id) continue;
      map.set(rs.id, rs);
    }
    return Array.from(map.values());
  }

  if (filename === 'goods_returns.json') {
    const local = safeReadDataFile<any[]>('goods_returns.json', []);
    const remoteList = Array.isArray(remoteData) ? remoteData : [];
    const map = new Map<string, any>();
    for (const r of local) {
      if (r && (r.id || r.return_number)) map.set(r.id || r.return_number, r);
    }
    for (const r of remoteList) {
      if (!r || !(r.id || r.return_number)) continue;
      const key = r.id || r.return_number;
      if (!map.has(key)) {
        map.set(key, r);
      } else {
        const existing = map.get(key);
        map.set(key, { ...existing, ...r });
      }
    }
    return Array.from(map.values());
  }

  if (filename === 'manual_ledger_entries.json') {
    const local = safeReadDataFile<any[]>('manual_ledger_entries.json', []);
    const remoteList = Array.isArray(remoteData) ? remoteData : [];
    const map = new Map<string, any>();
    for (const e of local) {
      if (e && e.id) map.set(e.id, e);
    }
    for (const re of remoteList) {
      if (!re || !re.id) continue;
      if (!map.has(re.id)) {
        map.set(re.id, re);
      } else {
        const existing = map.get(re.id);
        map.set(re.id, { ...existing, ...re });
      }
    }
    return Array.from(map.values());
  }

  if (filename === 'quotations.json') {
    const local = safeReadDataFile<any[]>('quotations.json', []);
    const remoteList = Array.isArray(remoteData) ? remoteData : [];
    const map = new Map<string, any>();
    for (const q of local) {
      if (q && (q.id || q.quotation_number)) map.set(q.id || q.quotation_number, q);
    }
    for (const rq of remoteList) {
      if (!rq || (!rq.id && !rq.quotation_number)) continue;
      const key = rq.id || rq.quotation_number;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, rq);
      } else {
        const tLocal = new Date(existing.updated_at || existing.created_at || 0).getTime();
        const tRemote = new Date(rq.updated_at || rq.created_at || 0).getTime();
        map.set(key, tRemote >= tLocal ? { ...existing, ...rq } : { ...rq, ...existing });
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      const da = new Date(b.quotation_date || b.created_at || 0).getTime();
      const db = new Date(a.quotation_date || a.created_at || 0).getTime();
      return da - db;
    });
  }

  if (filename === 'employees.json') {
    const remoteList = Array.isArray(remoteData)
      ? remoteData.filter((e: any) => e && typeof e === 'object' && typeof e.username === 'string' && e.username.trim())
      : [];
    if (remoteList.length > 0) {
      return remoteList;
    }
    const localEmp = safeReadDataFile<any[]>('employees.json', []);
    return Array.isArray(localEmp) ? localEmp : [];
  }

  return remoteData;
}

/**
 * Merges individual customer documents saved to Firestore during Supabase outages back into customers list,
 * and cleans up healed Firestore markers once Supabase all_customers is back online.
 */
async function mergePendingFirestoreCustomerMarkers(list: any[], healToSupabase: boolean): Promise<{ list: any[]; changed: boolean }> {
  if (!Array.isArray(list)) return { list, changed: false };
  try {
    const markers = await fetchCollectionDocsFromFirestoreRest('customer_sync_markers').catch(() => []);
    if (!Array.isArray(markers) || markers.length === 0) return { list, changed: false };

    const byId = new Map<string, any>();
    for (const c of list) {
      if (c?.id) byId.set(c.id, c);
    }

    const toFetchIds: string[] = [];
    const staleMarkerIds: string[] = [];
    for (const m of markers) {
      const id = String(m?.id || '').trim();
      if (!id || id === 'all_customers') continue;
      const existing = byId.get(id);
      const tMark = m?.updated_at ? Date.parse(String(m.updated_at)) : 0;
      const tExist = existing?.updated_at ? Date.parse(String(existing.updated_at)) : 0;
      if (!existing || (tMark && tMark > tExist)) {
        toFetchIds.push(id);
      } else if (healToSupabase) {
        staleMarkerIds.push(id);
      }
    }

    let changed = false;
    if (toFetchIds.length > 0) {
      const docs = await Promise.all(
        toFetchIds.slice(0, 30).map((id) => fetchDocFromFirestoreRest('customers', id).catch(() => null))
      );
      for (const doc of docs) {
        if (!doc || !doc.id) continue;
        const prev = byId.get(doc.id);
        byId.set(doc.id, prev ? mergeCustomerRecords(prev, doc) : mergeCustomerRecords(null, doc));
        changed = true;
      }
    }

    const merged = changed ? Array.from(byId.values()) : list;
    if (healToSupabase && !isSupabaseInCooldown()) {
      if (changed) {
        const ok = await saveDocToSupabase('customers', 'all_customers', { list: merged, count: merged.length }).catch(() => false);
        if (ok) {
          for (const id of toFetchIds) {
            void deleteDocFromFirestoreRest('customer_sync_markers', id).catch(() => {});
          }
        }
      }
      for (const id of staleMarkerIds) {
        void deleteDocFromFirestoreRest('customer_sync_markers', id).catch(() => {});
      }
    }
    return { list: merged, changed };
  } catch {
    return { list, changed: false };
  }
}

/**
 * Async hydrator from Cloud Firestore REST API for cold start serverless containers
 */
export async function syncFromFirestoreIfCold<T = any>(
  filename: string,
  fallback: T,
  forceFresh = false
): Promise<T> {
  const mapping = FIRESTORE_SYNC_MAP[filename];
  if (!mapping) return safeReadDataFile(filename, fallback);

  // Use short-lived TTL cache unless forceFresh is requested (writes/deletes always bypass cache)
  const cachedAge = Date.now() - (cacheTimestamps.get(filename) || 0);
  if (!forceFresh && firestoreHydrated.has(filename) && inMemoryCache.has(filename) && cachedAge < CACHE_TTL_MS) {
    return inMemoryCache.get(filename);
  }

  const inflightKey = `${filename}:${forceFresh ? '1' : '0'}`;
  const existingPromise = inFlightSyncPromises.get(inflightKey);
  if (existingPromise) {
    return existingPromise;
  }

  const runSync = (async (): Promise<T> => {
  try {
    // 0. Primary Check: Supabase PostgreSQL (Authoritative cloud store)
    try {
      // Lightweight ~40-byte timestamp check before downloading 2-3MB JSON payloads when cache expired
      if (
        !forceFresh &&
        firestoreHydrated.has(filename) &&
        inMemoryCache.has(filename) &&
        cacheRemoteUpdatedAt.has(filename) &&
        !degradedFallback.has(filename)
      ) {
        const remoteTsStr = await fetchDocUpdatedAtFromSupabase(mapping.collection, mapping.docId).catch(() => null);
        const remoteMs = remoteTsStr ? Date.parse(remoteTsStr) : NaN;
        if (!Number.isNaN(remoteMs) && remoteMs === cacheRemoteUpdatedAt.get(filename)) {
          cacheTimestamps.set(filename, Date.now());
          return inMemoryCache.get(filename);
        }
      }

      const supaRes = isSupabaseInCooldown()
        ? null
        : await fetchDocWithVersionFromSupabase(mapping.collection, mapping.docId);
      const supaDoc = supaRes?.data || null;
      if (supaDoc) {
        const rawSupaData =
          mapping.wrapAs && Array.isArray(supaDoc[mapping.wrapAs])
            ? supaDoc[mapping.wrapAs]
            : mapping.wrapAs
            ? null
            : supaDoc;

        let supaData = rawSupaData !== null ? normalizeAndMergeWithLocal(filename, rawSupaData, true) : null;
        if (filename === 'customers.json' && Array.isArray(supaData)) {
          const healed = await mergePendingFirestoreCustomerMarkers(supaData, true);
          supaData = healed.list;
        }
        const isEmptyProtectedList =
          filename === 'employees.json' && (!Array.isArray(supaData) || supaData.length === 0);

        if (supaData !== null && !isEmptyProtectedList) {
          inMemoryCache.set(filename, supaData);
          cacheTimestamps.set(filename, Date.now());
          const supaMs = supaRes?.updated_at ? Date.parse(supaRes.updated_at) : NaN;
          if (!Number.isNaN(supaMs)) {
            cacheRemoteUpdatedAt.set(filename, supaMs);
          } else {
            cacheRemoteUpdatedAt.delete(filename);
          }
          firestoreHydrated.add(filename);
          supabaseHydrated.add(filename);
          degradedFallback.delete(filename);
          try {
            ensureDirSafe(TMP_DATA_DIR);
            const tmpPath = path.join(TMP_DATA_DIR, filename);
            fs.writeFileSync(tmpPath, JSON.stringify(supaData, null, 2), 'utf-8');
          } catch {}
          try {
            ensureDirSafe(DATA_DIR);
            const primaryPath = path.join(DATA_DIR, filename);
            fs.writeFileSync(primaryPath, JSON.stringify(supaData, null, 2), 'utf-8');
          } catch {}
          return supaData as T;
        }
      }
    } catch {}

    // If Supabase is degraded/throttled, mark degradedFallback so cache NEVER overwrites Supabase,
    // and return the richest read-only copy among in-memory cache, /tmp runtime snapshot, Firestore bundle, or disk.
    if (SUPABASE_AUTHORITATIVE_BUNDLES.has(filename)) {
      degradedFallback.add(filename);
      const cachedMem = inMemoryCache.get(filename);
      const runtimeTmp = readRuntimeTmpDataFile(filename, null);
      const cachedOrDisk = runtimeTmp ?? safeReadDataFile(filename, fallback);

      let firestoreBundleData: any = null;
      if (filename !== 'challans.json' && mapping.wrapAs) {
        try {
          const remoteBundle = await fetchDocFromFirestoreRest(mapping.collection, mapping.docId).catch(() => null);
          const rawList = Array.isArray(remoteBundle?.[mapping.wrapAs])
            ? remoteBundle[mapping.wrapAs]
            : Array.isArray(remoteBundle)
            ? remoteBundle
            : null;
          if (rawList && rawList.length > 0) {
            firestoreBundleData = normalizeAndMergeWithLocal(filename, rawList, true);
          }
        } catch {}
      }

      const candidates = [cachedMem, firestoreBundleData, cachedOrDisk].filter((x) => x !== undefined && x !== null);
      let best: any = fallback;
      let bestLen = -1;
      for (const cand of candidates) {
        const len = Array.isArray(cand) ? cand.length : 0;
        if (len > bestLen) {
          bestLen = len;
          best = cand;
        }
      }
      if (filename === 'customers.json' && Array.isArray(best)) {
        const patched = await mergePendingFirestoreCustomerMarkers(best, false);
        best = patched.list;
      }
      if (best !== fallback) {
        inMemoryCache.set(filename, best);
        cacheTimestamps.set(filename, Date.now());
      }
      return best as T;
    }

    // 1. If mapping saves individual items to a collection
    if (mapping.saveIndividualToCollection) {
      // First try fetching the primary bundle doc (single fast read, always reflects exact saved state)
      const remoteBundle = await fetchDocFromFirestoreRest(mapping.collection, mapping.docId).catch(() => null);

      const rawBundleList = mapping.wrapAs && Array.isArray(remoteBundle?.[mapping.wrapAs])
        ? remoteBundle[mapping.wrapAs]
        : Array.isArray(remoteBundle)
        ? remoteBundle
        : null;

      if (rawBundleList && Array.isArray(rawBundleList) && rawBundleList.length > 0) {
        const bundleList = normalizeAndMergeWithLocal(filename, rawBundleList, true);
        inMemoryCache.set(filename, bundleList);
        cacheTimestamps.set(filename, Date.now());
        firestoreHydrated.add(filename);
        try {
          ensureDirSafe(TMP_DATA_DIR);
          const tmpPath = path.join(TMP_DATA_DIR, filename);
          fs.writeFileSync(tmpPath, JSON.stringify(bundleList, null, 2), 'utf-8');
        } catch {}
        try {
          ensureDirSafe(DATA_DIR);
          const primaryPath = path.join(DATA_DIR, filename);
          fs.writeFileSync(primaryPath, JSON.stringify(bundleList, null, 2), 'utf-8');
        } catch {}
        return bundleList as T;
      }

      // Fallback: only if bundle doc does not exist, query individual collection documents
      const colDocs = await fetchCollectionDocsFromFirestoreRest(mapping.saveIndividualToCollection).catch(() => []);
      if (Array.isArray(colDocs) && colDocs.length > 0) {
        const keyField = mapping.idField || 'id';
        const mergedMap = new Map<string, any>();
        colDocs.forEach((doc) => {
          if (!doc || typeof doc !== 'object') return;
          const docId = String(doc.id || '').trim();
          if (docId.startsWith('all_')) return;
          const k = String(doc[keyField] || doc.id || '').trim().toLowerCase();
          if (k) mergedMap.set(k, doc);
        });

        if (mergedMap.size > 0) {
          const rawConsolidated = Array.from(mergedMap.values());
          const consolidated = normalizeAndMergeWithLocal(filename, rawConsolidated, true);
          inMemoryCache.set(filename, consolidated);
          cacheTimestamps.set(filename, Date.now());
          firestoreHydrated.add(filename);
          try {
            ensureDirSafe(TMP_DATA_DIR);
            const tmpPath = path.join(TMP_DATA_DIR, filename);
            fs.writeFileSync(tmpPath, JSON.stringify(consolidated, null, 2), 'utf-8');
          } catch {}
          try {
            ensureDirSafe(DATA_DIR);
            const primaryPath = path.join(DATA_DIR, filename);
            fs.writeFileSync(primaryPath, JSON.stringify(consolidated, null, 2), 'utf-8');
          } catch {}
          return consolidated as T;
        }
      }
    } else {
      // 2. Single document mapping (e.g. settings/business_profile, auth_config/admin_credentials)
      const remote = await fetchDocFromFirestoreRest(mapping.collection, mapping.docId);
      if (remote) {
        const data =
          mapping.wrapAs && Array.isArray(remote[mapping.wrapAs])
            ? remote[mapping.wrapAs]
            : remote;
        inMemoryCache.set(filename, data);
        firestoreHydrated.add(filename);
        try {
          ensureDirSafe(TMP_DATA_DIR);
          const tmpPath = path.join(TMP_DATA_DIR, filename);
          fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
        } catch {}
        try {
          ensureDirSafe(DATA_DIR);
          const primaryPath = path.join(DATA_DIR, filename);
          fs.writeFileSync(primaryPath, JSON.stringify(data, null, 2), 'utf-8');
        } catch {}
        return data as T;
      }
    }
  } catch (err) {
    console.warn(`[server-storage] Firestore hydration warning for ${filename}:`, err);
  }

  const localFallback = safeReadDataFile(filename, fallback);
  const resolvedFallback =
    filename === 'employees.json' && (!Array.isArray(localFallback) || localFallback.length === 0)
      ? fallback
      : localFallback;
  inMemoryCache.set(filename, resolvedFallback);
  cacheTimestamps.set(filename, Date.now());
  // Do NOT mark firestoreHydrated on failed cloud fallback so next request retries cloud
  return resolvedFallback;
  })();
  inFlightSyncPromises.set(inflightKey, runSync);
  try {
    return await runSync;
  } finally {
    inFlightSyncPromises.delete(inflightKey);
  }
}
