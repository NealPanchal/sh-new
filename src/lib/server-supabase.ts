/**
 * Server-Side Supabase Storage Client for Showhouse
 * Connects directly to Supabase PostgreSQL using Supabase JS Client / REST
 * Unlimited free operations with 500MB storage
 */

import { createClient, SupabaseClient } from '@supabase/supabase-js';

let supabaseClient: SupabaseClient | null = null;
let cachedSupabaseUrl = '';
let cachedSupabaseKey = '';

const SUPABASE_TIMEOUT_MS = 8500;
const SUPABASE_WRITE_TIMEOUT_MS = 10000;
const SUPABASE_WRAPPER_TIMEOUT_MS = 11000;
const SUPABASE_COOLDOWN_MS = 8000;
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
  if (consecutiveFailures >= 2) {
    supabaseUnhealthyUntil = Date.now() + SUPABASE_COOLDOWN_MS;
    console.warn(`[Supabase] Tripped 8s circuit breaker after ${consecutiveFailures} failures${reason ? `: ${reason}` : ''}`);
  } else {
    console.warn(`[Supabase] Transient failure (${consecutiveFailures}/2)${reason ? `: ${reason}` : ''}`);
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
          const timeoutMs = method === 'GET' || method === 'HEAD' ? SUPABASE_TIMEOUT_MS : SUPABASE_WRITE_TIMEOUT_MS;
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

async function withSupabaseTimeout<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  if (isSupabaseInCooldown()) {
    return fallback;
  }
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error('Supabase query timed out')), SUPABASE_WRAPPER_TIMEOUT_MS)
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
  if (isSupabaseInCooldown()) return false;
  const cleanColl = String(collection).trim().toLowerCase();
  const cleanId = String(docId).trim().toLowerCase();
  const row = {
    collection: cleanColl,
    doc_id: cleanId,
    data: data,
    updated_at: new Date().toISOString(),
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    if (isSupabaseInCooldown()) return false;
    const startMs = Date.now();
    const ok = await withSupabaseTimeout(async () => {
      try {
        const supabase = getSupabase();
        const { error } = await supabase
          .from('showhouse_store')
          .upsert(row, { onConflict: 'collection,doc_id' });

        if (error) {
          console.warn(`[Supabase] saveDoc error (${cleanColl}/${cleanId}) attempt ${attempt + 1}:`, error.message);
          if (/timeout|aborted|upstream|504|522/i.test(error.message || '')) {
            tripSupabaseCooldown(error.message);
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
          console.warn(`[Supabase] saveDoc exception attempt ${attempt + 1}:`, msg);
        }
        return false;
      }
    }, false);
    if (ok) return true;
    if (Date.now() - startMs > 3000 || isSupabaseInCooldown()) break;
  }
  return false;
}

/**
 * Universal document fetcher from Supabase showhouse_store
 */
export async function fetchDocFromSupabase(
  collection: string,
  docId: string
): Promise<Record<string, any> | null> {
  if (!collection || !docId) return null;
  if (isSupabaseInCooldown()) return null;
  return withSupabaseTimeout(async () => {
    try {
      const supabase = getSupabase();
      const cleanColl = String(collection).trim().toLowerCase();
      const cleanId = String(docId).trim().toLowerCase();

      const { data, error } = await supabase
        .from('showhouse_store')
        .select('data')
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
      return data.data as Record<string, any>;
    } catch (err: any) {
      const msg = err?.message || String(err || '');
      if (/timeout|aborted|upstream/i.test(msg)) {
        tripSupabaseCooldown(msg);
      } else {
        console.warn(`[Supabase] fetchDoc exception:`, msg);
      }
      return null;
    }
  }, null);
}

/**
 * Universal collection fetcher from Supabase showhouse_store
 */
export async function fetchCollectionDocsFromSupabase(
  collection: string,
  excludeDocIds: string[] = []
): Promise<Record<string, any>[]> {
  if (!collection) return [];
  if (isSupabaseInCooldown()) return [];
  return withSupabaseTimeout(async () => {
    try {
      const supabase = getSupabase();
      const cleanColl = String(collection).trim().toLowerCase();

      let query = supabase
        .from('showhouse_store')
        .select('data')
        .eq('collection', cleanColl);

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
        return [];
      }
      if (!Array.isArray(data)) {
        recordSupabaseSuccess();
        return [];
      }
      recordSupabaseSuccess();
      return data.map((row: any) => row.data).filter(Boolean);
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
