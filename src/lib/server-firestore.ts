/**
 * Server-Side Cloud Firestore REST Service
 * Directly interacts with Google Cloud Firestore REST API in Node.js / Vercel Serverless environment
 */

import { Challan } from '@/types';
import { safeWriteDataFile } from './server-storage';
import {
  saveDocToSupabase,
  fetchDocFromSupabase,
  fetchDocWithVersionFromSupabase,
  fetchCollectionDocsFromSupabase,
  fetchCollectionVersionSignatureFromSupabase,
  deleteDocFromSupabase,
} from './server-supabase';

const FIRESTORE_PROJECT_ID = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || 'showhouse-2ea0f';
const BASE_FIRESTORE_URL = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents`;

function convertFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return parseInt(val.integerValue, 10);
  if ('doubleValue' in val) return parseFloat(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    const values = val.arrayValue?.values || [];
    return values.map(convertFirestoreValue);
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const res: Record<string, any> = {};
    for (const k of Object.keys(fields)) {
      res[k] = convertFirestoreValue(fields[k]);
    }
    return res;
  }
  return val;
}

export function firestoreDocToChallan(doc: any): Challan | null {
  if (!doc || !doc.fields) return null;
  const docId = doc.name ? doc.name.split('/').pop() : '';
  const res: Record<string, any> = { id: docId };

  for (const k of Object.keys(doc.fields)) {
    res[k] = convertFirestoreValue(doc.fields[k]);
  }

  // Ensure ID and items
  if (!res.id && docId) res.id = docId;
  if (!Array.isArray(res.items)) {
    res.items = [];
  }

  return res as Challan;
}

function jsToFirestoreValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: val.toString() };
    return { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map(jsToFirestoreValue),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const k of Object.keys(val)) {
      if (val[k] !== undefined) {
        fields[k] = jsToFirestoreValue(val[k]);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function challanToFirestoreFields(challan: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const k of Object.keys(challan)) {
    if (challan[k] !== undefined) {
      fields[k] = jsToFirestoreValue(challan[k]);
    }
  }
  return fields;
}

const DEFAULT_FIRESTORE_TIMEOUT_MS = 4500;
let firestoreDocCooldownUntil = 0;
let firestoreScanCooldownUntil = 0;
let cachedChallansSnapshot: { challans: Challan[]; bundleLoaded: boolean; ts: number } | null = null;
let cachedChallansVersionSig = '';

function isFirestoreInCooldown(isScan = false): boolean {
  return Date.now() < (isScan ? firestoreScanCooldownUntil : firestoreDocCooldownUntil);
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = DEFAULT_FIRESTORE_TIMEOUT_MS,
  isScan = false
): Promise<Response> {
  if (isFirestoreInCooldown(isScan)) {
    return new Response(null, { status: 429, statusText: 'Firestore cooldown active' });
  }
  const res = await fetch(url, {
    ...options,
    cache: 'no-store',
    signal: options.signal || AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 429 || res.status === 403) {
    if (isScan) {
      firestoreScanCooldownUntil = Date.now() + 120000;
      console.warn(`[Firestore REST] ${res.status} on scan; pausing bulk scans for 120s`);
    } else {
      firestoreDocCooldownUntil = Date.now() + 30000;
      console.warn(`[Firestore REST] ${res.status} on doc op; pausing 30s`);
    }
  }
  return res;
}

/**
 * Fetch a single challan from Cloud Firestore REST API by Document ID or Challan Number
 */
export async function fetchSingleChallanFromFirestore(id: string): Promise<Challan | null> {
  if (!id) return null;

  // 0. Try Supabase individual doc first (Instant)
  try {
    const supa = await fetchDocFromSupabase('challans', id);
    if (supa && supa.id) return supa as Challan;
  } catch { }

  // 0b. Also check cached snapshot or all_challans bundle in case individual doc row wasn't written yet
  const cleanTarget = String(id).trim().toLowerCase();
  const findInList = (list?: any[] | null): Challan | null => {
    if (!Array.isArray(list)) return null;
    const hit = list.find(
      (c) =>
        c &&
        (String(c.id || '').trim().toLowerCase() === cleanTarget ||
          String(c.challan_number || '').trim().toLowerCase() === cleanTarget)
    );
    return (hit as Challan) || null;
  };

  const fromSnap = findInList(cachedChallansSnapshot?.challans);
  if (fromSnap) return fromSnap;

  try {
    const bundleDoc = await fetchDocFromSupabase('challans', 'all_challans');
    const fromBundle = findInList(bundleDoc?.list);
    if (fromBundle) return fromBundle;
  } catch { }

  // 1. Try direct doc lookup in Firestore
  try {
    const res = await fetchWithTimeout(`${BASE_FIRESTORE_URL}/challans/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });

    if (res.ok) {
      const doc = await res.json();
      const parsed = firestoreDocToChallan(doc);
      if (parsed) return parsed;
    }
  } catch (err) {
    console.warn('fetchSingleChallanFromFirestore direct lookup note:', err);
  }

  // 2. Query by challan_number
  try {
    const queryUrl = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents:runQuery`;
    const queryBody = {
      structuredQuery: {
        from: [{ collectionId: 'challans' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'challan_number' },
            op: 'EQUAL',
            value: { stringValue: id },
          },
        },
        limit: 1,
      },
    };

    const res = await fetchWithTimeout(queryUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(queryBody),
      cache: 'no-store',
    });

    if (res.ok) {
      const results = await res.json();
      if (Array.isArray(results) && results.length > 0 && results[0].document) {
        return firestoreDocToChallan(results[0].document);
      }
    }
  } catch (err) {
    console.warn('fetchSingleChallanFromFirestore query lookup note:', err);
  }

  return null;
}

/**
 * Fetch all active challans by merging Cloud Firestore REST API & Supabase,
 * returning whether the full all_challans bundle (or full scan) was cleanly loaded.
 */
export async function fetchAllChallansWithMeta(
  includeDeleted = false,
  forceAuthoritative = false
): Promise<{ challans: Challan[]; bundleLoaded: boolean }> {
  const merged = new Map<string, Challan>();
  const isDocValid = (c: any): boolean =>
    Boolean(
      c &&
      (includeDeleted || !c.is_deleted) &&
      c.id &&
      c.id !== 'all_challans' &&
      !String(c.id).startsWith('all_') &&
      !String(c.id).startsWith('seq_') &&
      c.challan_number
    );

  const mergeRecord = (c: Challan) => {
    if (!isDocValid(c)) return;
    const existing = merged.get(c.id);
    if (!existing) {
      merged.set(c.id, c);
      return;
    }
    const tExisting = new Date(existing.updated_at || existing.created_at || 0).getTime();
    const tIncoming = new Date(c.updated_at || c.created_at || 0).getTime();
    if (tIncoming >= tExisting) {
      const keepExistingItems =
        (!Array.isArray(c.items) || c.items.length === 0) &&
        Array.isArray(existing.items) &&
        existing.items.length > 0;
      merged.set(c.id, keepExistingItems ? { ...c, items: existing.items } : c);
    } else if (
      (!Array.isArray(existing.items) || existing.items.length === 0) &&
      Array.isArray(c.items) &&
      c.items.length > 0
    ) {
      merged.set(c.id, { ...existing, items: c.items });
    }
  };

  // Fast read path: if we already have an authoritative snapshot, serve 2s TTL or verify lightweight version signature (~1KB)
  if (!forceAuthoritative && cachedChallansSnapshot && cachedChallansSnapshot.bundleLoaded && cachedChallansSnapshot.challans.length > 0) {
    if (Date.now() - cachedChallansSnapshot.ts < 2000) {
      for (const c of cachedChallansSnapshot.challans) mergeRecord(c);
      return { challans: Array.from(merged.values()), bundleLoaded: true };
    }
    if (cachedChallansVersionSig) {
      const liveSig = await fetchCollectionVersionSignatureFromSupabase('challans').catch(() => null);
      if (liveSig && liveSig === cachedChallansVersionSig) {
        cachedChallansSnapshot.ts = Date.now();
        for (const c of cachedChallansSnapshot.challans) mergeRecord(c);
        return { challans: Array.from(merged.values()), bundleLoaded: true };
      }
    }
  }

  // 1. Read authoritative all_challans bundle + version signature FIRST (avoids re-downloading 950 redundant individual rows!),
  //    then overlay ONLY individual rows updated near/after bundle updated_at (0-5 rows instead of 950 rows!).
  let supabaseHasBundle = false;
  let fetchedSig: string | null = null;
  try {
    const [supaBundleRes, sig] = await Promise.all([
      fetchDocWithVersionFromSupabase('challans', 'all_challans').catch(() => null),
      fetchCollectionVersionSignatureFromSupabase('challans').catch(() => null),
    ]);
    fetchedSig = sig;
    const supaDoc = supaBundleRes?.data || null;
    if (supaDoc && Array.isArray(supaDoc.list) && supaDoc.list.length > 0) {
      supabaseHasBundle = true;
      for (const c of supaDoc.list) {
        if (c) mergeRecord(c as Challan);
      }
      // Overlay only recently modified individual challan rows (within 30 min before bundle updated_at or newer)
      const bundleMs = supaBundleRes?.updated_at ? Date.parse(supaBundleRes.updated_at) : NaN;
      const sinceIso = !Number.isNaN(bundleMs)
        ? new Date(bundleMs - 30 * 60 * 1000).toISOString()
        : new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const recentDocs = await fetchCollectionDocsFromSupabase(
        'challans',
        ['all_challans', 'deleted_ids', 'sequence_counters'],
        sinceIso
      ).catch(() => []);
      if (Array.isArray(recentDocs)) {
        for (const c of recentDocs) {
          if (c) mergeRecord(c as Challan);
        }
      }
    } else {
      // Fallback: bundle missing -> load all individual rows cleanly
      const supaDocs = await fetchCollectionDocsFromSupabase('challans', [
        'all_challans',
        'deleted_ids',
        'sequence_counters',
      ]).catch(() => []);
      if (Array.isArray(supaDocs)) {
        for (const c of supaDocs) {
          if (c) mergeRecord(c as Challan);
        }
      }
    }
  } catch { }

  // 2. Fallback to Cloud Firestore scan ONLY when Supabase failed AND not recently scanned / in 429 cooldown
  let firestoreFullScanOk = false;
  const cachedAgeMs = cachedChallansSnapshot ? Date.now() - cachedChallansSnapshot.ts : Infinity;
  if (!supabaseHasBundle && cachedChallansSnapshot && cachedAgeMs < 120000 && cachedChallansSnapshot.challans.length > 0) {
    for (const c of cachedChallansSnapshot.challans) {
      mergeRecord(c);
    }
    return {
      challans: Array.from(merged.values()),
      bundleLoaded: cachedChallansSnapshot.bundleLoaded,
    };
  }

  if (!supabaseHasBundle && !isFirestoreInCooldown(true)) {
    try {
      let pageToken = '';
      let scanComplete = true;
      for (let page = 0; page < 10; page++) {
        const url = `${BASE_FIRESTORE_URL}/challans?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
        const res = await fetchWithTimeout(url, {
          method: 'GET',
          headers: { 'Content-Type': 'application/json' },
        }, 6000, true);
        if (!res.ok) {
          scanComplete = false;
          break;
        }
        const data = await res.json();
        if (Array.isArray(data.documents)) {
          for (const doc of data.documents) {
            const docId = doc.name ? doc.name.split('/').pop() : '';
            if (!docId || docId === 'all_challans' || docId.startsWith('all_') || docId.startsWith('seq_')) continue;
            const parsed = firestoreDocToChallan(doc);
            if (parsed) mergeRecord(parsed);
          }
        }
        if (!data.nextPageToken) break;
        pageToken = data.nextPageToken;
      }
      firestoreFullScanOk = scanComplete && merged.size > 0;
    } catch (err) {
      console.warn('fetchAllChallansFromFirestore Firestore error:', err);
    }
  }

  const finalList = Array.from(merged.values());
  const resolvedBundleLoaded = supabaseHasBundle || firestoreFullScanOk;
  if (finalList.length > 0) {
    cachedChallansSnapshot = {
      challans: finalList,
      bundleLoaded: resolvedBundleLoaded,
      ts: Date.now(),
    };
    if (supabaseHasBundle && fetchedSig) {
      cachedChallansVersionSig = fetchedSig;
    }
    if (supabaseHasBundle) {
      try {
        safeWriteDataFile('challans.json', finalList, true);
      } catch {}
    }
  } else if (cachedChallansSnapshot && cachedChallansSnapshot.challans.length > 0) {
    return {
      challans: cachedChallansSnapshot.challans,
      bundleLoaded: cachedChallansSnapshot.bundleLoaded,
    };
  }

  return {
    challans: finalList,
    bundleLoaded: resolvedBundleLoaded,
  };
}

export async function fetchAllChallansFromFirestore(includeDeleted = false): Promise<Challan[]> {
  const { challans } = await fetchAllChallansWithMeta(includeDeleted);
  return challans;
}

/**
 * Persist or update a challan in Supabase (authoritative) + best-effort Cloud Firestore REST mirror
 */
export async function saveChallanToFirestoreRest(challan: Challan): Promise<boolean> {
  if (!challan || !challan.id) return false;
  cachedChallansSnapshot = null;
  cachedChallansVersionSig = '';

  // 1. Primary save to Supabase PostgreSQL (Guaranteed persistence)
  let supaOk = false;
  try {
    supaOk = await saveDocToSupabase('challans', challan.id, challan);
  } catch { }

  // 2. Non-blocking mirror to Firestore unless Supabase failed (in which case try Firestore directly)
  const patchFirestore = async () => {
    try {
      const fields = challanToFirestoreFields({
        ...challan,
        updated_at: new Date().toISOString(),
      });

      const url = `${BASE_FIRESTORE_URL}/challans/${encodeURIComponent(challan.id)}`;
      const res = await fetchWithTimeout(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields }),
      });

      return res.ok;
    } catch (err) {
      console.warn('saveChallanToFirestoreRest error:', err);
      return false;
    }
  };

  if (supaOk) {
    void patchFirestore();
    return true;
  }
  return await patchFirestore();
}

/**
 * Delete a challan from Cloud Firestore via REST API
 */
export async function deleteChallanFromFirestoreRest(id: string): Promise<boolean> {
  if (!id) return false;
  cachedChallansSnapshot = null;
  cachedChallansVersionSig = '';

  // 1. Dual delete from Supabase PostgreSQL
  try {
    await deleteDocFromSupabase('challans', id);
  } catch { }

  try {
    const url = `${BASE_FIRESTORE_URL}/challans/${encodeURIComponent(id)}`;
    const res = await fetchWithTimeout(url, {
      method: 'DELETE',
    });
    return res.ok;
  } catch (err) {
    console.warn('deleteChallanFromFirestoreRest error:', err);
    return false;
  }
}

/**
 * Universal document saver to Cloud Firestore REST API
 */
export async function saveDocToFirestoreRest(
  collection: string,
  docId: string,
  data: Record<string, any>
): Promise<boolean> {
  if (!collection || !docId || !data) return false;
  try {
    const fields = challanToFirestoreFields({
      ...data,
      updated_at: data.updated_at || new Date().toISOString(),
    });
    const url = `${BASE_FIRESTORE_URL}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
    const res = await fetchWithTimeout(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    });
    return res.ok;
  } catch (err) {
    console.warn(`saveDocToFirestoreRest (${collection}/${docId}) warning:`, err);
    return false;
  }
}

/**
 * Universal document fetcher from Cloud Firestore REST API
 */
export async function fetchDocFromFirestoreRest(
  collection: string,
  docId: string
): Promise<Record<string, any> | null> {
  if (!collection || !docId) return null;
  try {
    const url = `${BASE_FIRESTORE_URL}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
    const res = await fetchWithTimeout(url, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
    if (res.ok) {
      const doc = await res.json();
      if (doc && doc.fields) {
        const result: Record<string, any> = {};
        for (const k of Object.keys(doc.fields)) {
          result[k] = convertFirestoreValue(doc.fields[k]);
        }
        return result;
      }
    }
  } catch (err) {
    console.warn(`fetchDocFromFirestoreRest (${collection}/${docId}) warning:`, err);
  }
  return null;
}

/**
 * Universal document deleter from Cloud Firestore REST API
 */
export async function deleteDocFromFirestoreRest(
  collection: string,
  docId: string
): Promise<boolean> {
  if (!collection || !docId) return false;
  try {
    const url = `${BASE_FIRESTORE_URL}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
    const res = await fetchWithTimeout(url, {
      method: 'DELETE',
    });
    return res.ok;
  } catch (err) {
    console.warn(`deleteDocFromFirestoreRest (${collection}/${docId}) warning:`, err);
    return false;
  }
}

/**
 * Universal collection fetcher from Cloud Firestore REST API
 */
export async function fetchCollectionDocsFromFirestoreRest(
  collection: string
): Promise<Record<string, any>[]> {
  if (!collection) return [];
  try {
    const url = `${BASE_FIRESTORE_URL}/${encodeURIComponent(collection)}?pageSize=300`;
    const res = await fetchWithTimeout(url, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
    }, 8000, true);
    if (res.ok) {
      const data = await res.json();
      const docs = data.documents || [];
      return docs.map((doc: any) => {
        const docId = doc.name ? doc.name.split('/').pop() : '';
        const item: Record<string, any> = { id: docId };
        if (doc.fields) {
          for (const k of Object.keys(doc.fields)) {
            item[k] = convertFirestoreValue(doc.fields[k]);
          }
        }
        return item;
      });
    }
  } catch (err) {
    console.warn(`fetchCollectionDocsFromFirestoreRest (${collection}) warning:`, err);
  }
  return [];
}

