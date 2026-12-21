/**
 * Server-Side Supabase Storage Client for Showhouse
 * Connects directly to Supabase PostgreSQL using Supabase JS Client / REST
 * Unlimited free operations with 500MB storage
 */

import { createClient, SupabaseClient } from '@supabase/supabase-js';

let supabaseClient: SupabaseClient | null = null;
let cachedSupabaseUrl = '';
let cachedSupabaseKey = '';

const SUPABASE_TIMEOUT_MS = 10000;
const SUPABASE_BUNDLE_TIMEOUT_MS = 18000;
const SUPABASE_WRITE_TIMEOUT_MS = 12000;
const SUPABASE_BUNDLE_WRITE_TIMEOUT_MS = 24000;
const SUPABASE_WRAPPER_TIMEOUT_MS = 20000;
const SUPABASE_COOLDOWN_MS = 5000;
let supabaseUnhealthyUntil = 0;
let consecutiveFailures = 0;

export function isSupabaseInCooldown(): boolean {
  return Date.now() < supabaseUnhealthyUntil;
}

function recordSupabaseSuccess(): void {
  consecutiveFailures = 0;
  supabaseUnhealthyUntil = 0;
}

function tripSupabaseCooldown(reason?: string): void {
  consecutiveFailures += 1;
  if (consecutiveFailures >= 4) {
    supabaseUnhealthyUntil = Date.now() + SUPABASE_COOLDOWN_MS;
    console.warn(`[Supabase] Tripped 5s circuit breaker after ${consecutiveFailures} failures${reason ? `: ${reason}` : ''}`);
  } else {
    console.warn(`[Supabase] Transient failure (${consecutiveFailures}/4)${reason ? `: ${reason}` : ''}`);
  }
}

export function getSupabase(): SupabaseClient {
  const url =
    process.env.NEXT_PUBLIC_SUPABASE_URL_1 ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    '';
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY_1 ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY_1 ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    '';

  if (!supabaseClient || url !== cachedSupabaseUrl || key !== cachedSupabaseKey) {
    cachedSupabaseUrl = url;
    cachedSupabaseKey = key;
    supabaseClient = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      global: {
        fetch: (input, init) => {
          const method = (init?.method || 'GET').toUpperCase();
          const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as any)?.url || '');
          const isBundleRead = urlStr.includes('doc_id=eq.all_');
          const timeoutMs =
            method === 'GET' || method === 'HEAD'
              ? (isBundleRead ? SUPABASE_BUNDLE_TIMEOUT_MS : SUPABASE_TIMEOUT_MS)
              : SUPABASE_BUNDLE_WRITE_TIMEOUT_MS;
          return fetch(input, {
            ...init,
            cache: 'no-store',
            signal: init?.signal || AbortSignal.timeout(timeoutMs),
          });
        },
      },
    });
  }
  return supabaseClient;
}

async function withSupabaseTimeout<T>(
  fn: () => Promise<T>,
  fallback: T,
  timeoutMs = SUPABASE_WRAPPER_TIMEOUT_MS
): Promise<T> {
  if (isSupabaseInCooldown()) {
    return fallback;
  }
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error('Supabase query timed out')), timeoutMs)
      ),
    ]);
  } catch (err: any) {
    const msg = err?.message || String(err || '');
    if (/timed out|timeout|aborted|upstream/i.test(msg)) {
      tripSupabaseCooldown(msg);
    } else {
      console.warn('[Supabase] query warning:', msg);
    }
    return fallback;
  }
}

/**
 * Universal document saver to Supabase showhouse_store (with fast transient retry only)
 */
export async function saveDocToSupabase(
  collection: string,
  docId: string,
  data: Record<string, any>
): Promise<boolean> {
  if (!collection || !docId || !data) return false;
  const cleanColl = String(collection).trim().toLowerCase();
  const cleanId = String(docId).trim().toLowerCase();
  const isLargeBundle = cleanId.startsWith('all_');
  if (!isLargeBundle && isSupabaseInCooldown()) return false;
  const row = {
    collection: cleanColl,
    doc_id: cleanId,
    data: data,
    updated_at: new Date().toISOString(),
  };

  const wrapperTimeout = isLargeBundle ? SUPABASE_BUNDLE_WRITE_TIMEOUT_MS + 3000 : SUPABASE_WRAPPER_TIMEOUT_MS;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!isLargeBundle && isSupabaseInCooldown()) return false;
    const startMs = Date.now();
    const ok = await withSupabaseTimeout(async () => {
      try {
        const supabase = getSupabase();
        const { error } = await supabase
          .from('showhouse_store')
          .upsert(row, { onConflict: 'collection,doc_id' });

        if (error) {
          console.warn(`[Supabase] saveDoc error (${cleanColl}/${cleanId}) attempt ${attempt + 1}:`, error.message);
          if (!isLargeBundle && /timeout|aborted|upstream|504|522/i.test(error.message || '')) {
            tripSupabaseCooldown(error.message);
          }
          return false;
        }
        recordSupabaseSuccess();
        return true;
      } catch (err: any) {
        const msg = err?.message || String(err || '');
        if (!isLargeBundle && /timeout|aborted|upstream/i.test(msg)) {
          tripSupabaseCooldown(msg);
        } else {
          console.warn(`[Supabase] saveDoc exception attempt ${attempt + 1}:`, msg);
        }
        return false;
      }
    }, false, wrapperTimeout);
    if (ok) return true;
    if (isLargeBundle && attempt === 0 && Date.now() - startMs < 15000) {
      await new Promise((r) => setTimeout(r, 350));
      continue;
    }
    if (Date.now() - startMs > 2500 || (!isLargeBundle && isSupabaseInCooldown())) break;
  }
  return false;
}

export async function fetchDocWithVersionFromSupabase(
  collection: string,
  docId: string
): Promise<{ data: Record<string, any>; updated_at: string | null } | null> {
  if (!collection || !docId) return null;
  if (isSupabaseInCooldown()) return null;
  const cleanId = String(docId).trim().toLowerCase();
  return withSupabaseTimeout(async () => {
    try {
      const supabase = getSupabase();
      const cleanColl = String(collection).trim().toLowerCase();

      const { data, error } = await supabase
        .from('showhouse_store')
        .select('data, updated_at')
        .eq('collection', cleanColl)
        .eq('doc_id', cleanId)
        .maybeSingle();

      if (error) {
        if (/timeout|aborted|upstream|504|522/i.test(error.message || '')) {
          tripSupabaseCooldown(error.message);
        }
        return null;
      }
      if (!data) {
        recordSupabaseSuccess();
        return null;
      }
      recordSupabaseSuccess();
      return {
        data: data.data as Record<string, any>,
        updated_at: typeof data.updated_at === 'string' ? data.updated_at : null,
      };
    } catch (err: any) {
      const msg = err?.message || String(err || '');
      if (/timeout|aborted|upstream/i.test(msg)) {
        tripSupabaseCooldown(msg);
      } else {
        console.warn(`[Supabase] fetchDoc exception:`, msg);
      }
      return null;
    }
  }, null, cleanId.startsWith('all_') ? SUPABASE_BUNDLE_TIMEOUT_MS : SUPABASE_TIMEOUT_MS + 1000);
}

/**
 * Lightweight (~40-byte) updated_at check so cached bundles skip 2-3MB data downloads when unchanged.
 */
export async function fetchDocUpdatedAtFromSupabase(
  collection: string,
  docId: string
): Promise<string | null> {
  if (!collection || !docId) return null;
  if (isSupabaseInCooldown()) return null;
  const cleanId = String(docId).trim().toLowerCase();
  return withSupabaseTimeout(async () => {
    try {
      const supabase = getSupabase();
      const cleanColl = String(collection).trim().toLowerCase();
      const { data, error } = await supabase
        .from('showhouse_store')
        .select('updated_at')
        .eq('collection', cleanColl)
        .eq('doc_id', cleanId)
        .maybeSingle();

      if (error) {
        if (/timeout|aborted|upstream|504|522/i.test(error.message || '')) {
          tripSupabaseCooldown(error.message);
        }
        return null;
      }
      recordSupabaseSuccess();
      return typeof data?.updated_at === 'string' ? data.updated_at : null;
    } catch (err: any) {
      const msg = err?.message || String(err || '');
      if (/timeout|aborted|upstream/i.test(msg)) {
        tripSupabaseCooldown(msg);
      }
      return null;
    }
  }, null, SUPABASE_TIMEOUT_MS);
}

/**
 * Lightweight collection signature (doc_id + updated_at only, zero JSON data payload)
 * so read-only /api/challans & /api/ledger calls skip multi-MB downloads when nothing changed.
 */
export async function fetchCollectionVersionSignatureFromSupabase(
  collection: string
): Promise<string | null> {
  if (!collection) return null;
  if (isSupabaseInCooldown()) return null;
  return withSupabaseTimeout(async () => {
    try {
      const supabase = getSupabase();
      const cleanColl = String(collection).trim().toLowerCase();
      const pageSize = 1000;
      let totalRows = 0;
      let maxUpdatedMs = 0;
      let newestDocId = '';

      for (let page = 0; page < 5; page++) {
        const from = page * pageSize;
        const to = from + pageSize - 1;
        const { data, error } = await supabase
          .from('showhouse_store')
          .select('doc_id, updated_at')
          .eq('collection', cleanColl)
          .range(from, to);

        if (error) {
          if (/timeout|aborted|upstream|504|522/i.test(error.message || '')) {
            tripSupabaseCooldown(error.message);
          }
          return null;
        }
        if (!Array.isArray(data) || data.length === 0) break;

        totalRows += data.length;
        for (const row of data) {
          const ms = row?.updated_at ? Date.parse(String(row.updated_at)) : 0;
          if (!Number.isNaN(ms) && ms > maxUpdatedMs) {
            maxUpdatedMs = ms;
            newestDocId = String(row.doc_id || '');
          }
        }
        if (data.length < pageSize) break;
      }

      recordSupabaseSuccess();
      return `${totalRows}|${maxUpdatedMs}|${newestDocId}`;
    } catch (err: any) {
      const msg = err?.message || String(err || '');
      if (/timeout|aborted|upstream/i.test(msg)) {
        tripSupabaseCooldown(msg);
      }
      return null;
    }
  }, null, SUPABASE_TIMEOUT_MS + 1000);
}

/**
 * Universal document fetcher from Supabase showhouse_store
 */
export async function fetchDocFromSupabase(
  collection: string,
  docId: string
): Promise<Record<string, any> | null> {
  const res = await fetchDocWithVersionFromSupabase(collection, docId);
  return res ? res.data : null;
}

/**
 * Universal collection fetcher from Supabase showhouse_store
 */
export async function fetchCollectionDocsFromSupabase(
  collection: string,
  excludeDocIds: string[] = [],
  updatedAfterIso?: string
): Promise<Record<string, any>[]> {
  if (!collection) return [];
  if (isSupabaseInCooldown()) return [];
  return withSupabaseTimeout(async () => {
    try {
      const supabase = getSupabase();
      const cleanColl = String(collection).trim().toLowerCase();
      const pageSize = 500;
      const allRows: any[] = [];

      for (let page = 0; page < 10; page++) {
        const from = page * pageSize;
        const to = from + pageSize - 1;
        let query = supabase
          .from('showhouse_store')
          .select('data')
          .eq('collection', cleanColl)
          .range(from, to);

        if (updatedAfterIso) {
          query = query.gte('updated_at', updatedAfterIso);
        }

        for (const exId of excludeDocIds) {
          if (exId) {
            query = query.neq('doc_id', String(exId).trim().toLowerCase());
          }
        }

        const { data, error } = await query;

        if (error) {
          if (/timeout|aborted|upstream|504|522/i.test(error.message || '')) {
            tripSupabaseCooldown(error.message);
          }
          return allRows.length > 0 ? allRows : [];
        }
        if (!Array.isArray(data) || data.length === 0) {
          break;
        }
        for (const row of data) {
          if (row?.data) allRows.push(row.data);
        }
        if (data.length < pageSize) {
          break;
        }
      }
      recordSupabaseSuccess();
      return allRows;
    } catch (err: any) {
      const msg = err?.message || String(err || '');
      if (/timeout|aborted|upstream/i.test(msg)) {
        tripSupabaseCooldown(msg);
      } else {
        console.warn(`[Supabase] fetchCollection exception:`, msg);
      }
      return [];
    }
  }, []);
}

/**
 * Universal document deleter from Supabase showhouse_store
 */
export async function deleteDocFromSupabase(
  collection: string,
  docId: string
): Promise<boolean> {
  if (!collection || !docId) return false;
  if (isSupabaseInCooldown()) return false;
  return withSupabaseTimeout(async () => {
    try {
      const supabase = getSupabase();
      const cleanColl = String(collection).trim().toLowerCase();
      const cleanId = String(docId).trim().toLowerCase();

      const { error } = await supabase
        .from('showhouse_store')
        .delete()
        .eq('collection', cleanColl)
        .eq('doc_id', cleanId);

      if (error) {
        if (/timeout|aborted|upstream|504|522/i.test(error.message || '')) {
          tripSupabaseCooldown(error.message);
        } else {
          console.warn(`[Supabase] deleteDoc error (${cleanColl}/${cleanId}):`, error.message);
        }
        return false;
      }
      recordSupabaseSuccess();
      return true;
    } catch (err: any) {
      const msg = err?.message || String(err || '');
      if (/timeout|aborted|upstream/i.test(msg)) {
        tripSupabaseCooldown(msg);
      } else {
        console.warn(`[Supabase] deleteDoc exception:`, msg);
      }
      return false;
    }
  }, false);
}

/**
 * Atomically claim a challan or PI number in PostgreSQL via strict INSERT on unique (collection, doc_id).
 * First saver wins 'claimed'; any concurrent Lambda trying the same number gets PostgreSQL 23505 -> 'conflict'.
 */
export async function claimSequenceNumberInSupabase(
  lockCollection: 'challan_num_locks' | 'pi_num_locks',
  sequenceValue: string,
  challanId: string
): Promise<'claimed' | 'conflict' | 'unavailable'> {
  if (!sequenceValue || !challanId) return 'unavailable';
  if (isSupabaseInCooldown()) return 'unavailable';

  const cleanVal = String(sequenceValue).trim().toLowerCase();
  if (!cleanVal) return 'unavailable';

  const now = new Date().toISOString();
  const row = {
    collection: lockCollection,
    doc_id: cleanVal,
    data: {
      challan_id: challanId,
      value: String(sequenceValue).trim(),
      claimed_at: now,
    },
    updated_at: now,
  };

  return withSupabaseTimeout(async () => {
    try {
      const supabase = getSupabase();
      const { error } = await supabase.from('showhouse_store').insert(row);

      if (!error) {
        recordSupabaseSuccess();
        return 'claimed' as const;
      }

      const isDup =
        error.code === '23505' ||
        /duplicate key|already exists|unique constraint/i.test(error.message || '');

      if (isDup) {
        recordSupabaseSuccess();
        const existing = await fetchDocFromSupabase(lockCollection, cleanVal);
        if (existing && existing.challan_id === challanId) {
          return 'claimed' as const;
        }
        return 'conflict' as const;
      }

      if (/timeout|aborted|upstream|504|522/i.test(error.message || '')) {
        tripSupabaseCooldown(error.message);
      } else {
        console.warn(`[Supabase] claimSequence error (${lockCollection}/${cleanVal}):`, error.message);
      }
      return 'unavailable' as const;
    } catch (err: any) {
      const msg = err?.message || String(err || '');
      if (/timeout|aborted|upstream/i.test(msg)) {
        tripSupabaseCooldown(msg);
      } else {
        console.warn('[Supabase] claimSequence exception:', msg);
      }
      return 'unavailable' as const;
    }
  }, 'unavailable' as const);
}

/**
 * Release a claimed challan or PI number lock when deleted or renumbered away.
 */
export async function releaseSequenceNumberInSupabase(
  lockCollection: 'challan_num_locks' | 'pi_num_locks',
  sequenceValue: string,
  challanId?: string
): Promise<boolean> {
  if (!sequenceValue) return false;
  const cleanVal = String(sequenceValue).trim().toLowerCase();
  if (!cleanVal) return false;
  if (challanId) {
    const existing = await fetchDocFromSupabase(lockCollection, cleanVal);
    if (existing && existing.challan_id && existing.challan_id !== challanId) {
      return false;
    }
  }
  return deleteDocFromSupabase(lockCollection, cleanVal);
}
