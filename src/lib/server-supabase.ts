/**
 * Server-Side Supabase Storage Client for Showhouse
 * Connects directly to Supabase PostgreSQL using Supabase JS Client / REST
 * Unlimited free operations with 500MB storage
 */

import { createClient, SupabaseClient } from '@supabase/supabase-js';

let supabaseClient: SupabaseClient | null = null;
let cachedSupabaseUrl = '';
let cachedSupabaseKey = '';
let supabaseCooldownUntil = 0;

const SUPABASE_TIMEOUT_MS = 3500;
const SUPABASE_COOLDOWN_MS = 12000;

function isSupabaseInCooldown(): boolean {
  return Date.now() < supabaseCooldownUntil;
}

function triggerSupabaseCooldown(errMsg?: string) {
  supabaseCooldownUntil = Date.now() + SUPABASE_COOLDOWN_MS;
  console.warn(`[Supabase] Entering ${SUPABASE_COOLDOWN_MS / 1000}s cooldown after error/timeout:`, errMsg || 'timeout');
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
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            signal: init?.signal || AbortSignal.timeout(SUPABASE_TIMEOUT_MS),
          }),
      },
    });
  }
  return supabaseClient;
}

async function withSupabaseTimeout<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  if (isSupabaseInCooldown()) return fallback;
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error('Supabase query timed out')), SUPABASE_TIMEOUT_MS)
      ),
    ]);
  } catch (err: any) {
    const msg = err?.message || String(err);
    if (msg.includes('timed out') || msg.includes('aborted') || msg.includes('TimeoutError')) {
      triggerSupabaseCooldown(msg);
    }
    return fallback;
  }
}

/**
 * Universal document saver to Supabase showhouse_store
 */
export async function saveDocToSupabase(
  collection: string,
  docId: string,
  data: Record<string, any>
): Promise<boolean> {
  if (!collection || !docId || !data) return false;
  return withSupabaseTimeout(async () => {
    try {
      const supabase = getSupabase();
      const cleanColl = String(collection).trim().toLowerCase();
      const cleanId = String(docId).trim().toLowerCase();

      const { error } = await supabase
        .from('showhouse_store')
        .upsert(
          {
            collection: cleanColl,
            doc_id: cleanId,
            data: data,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'collection,doc_id' }
        );

      if (error) {
        console.warn(`[Supabase] saveDoc error (${cleanColl}/${cleanId}):`, error.message);
        return false;
      }
      return true;
    } catch (err: any) {
      console.warn(`[Supabase] saveDoc exception:`, err?.message || err);
      return false;
    }
  }, false);
}

/**
 * Universal document fetcher from Supabase showhouse_store
 */
export async function fetchDocFromSupabase(
  collection: string,
  docId: string
): Promise<Record<string, any> | null> {
  if (!collection || !docId) return null;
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

      if (error || !data) {
        return null;
      }
      return data.data as Record<string, any>;
    } catch (err: any) {
      console.warn(`[Supabase] fetchDoc exception:`, err?.message || err);
      return null;
    }
  }, null);
}

/**
 * Universal collection fetcher from Supabase showhouse_store
 */
export async function fetchCollectionDocsFromSupabase(
  collection: string
): Promise<Record<string, any>[]> {
  if (!collection) return [];
  return withSupabaseTimeout(async () => {
    try {
      const supabase = getSupabase();
      const cleanColl = String(collection).trim().toLowerCase();

      const { data, error } = await supabase
        .from('showhouse_store')
        .select('data')
        .eq('collection', cleanColl);

      if (error || !Array.isArray(data)) {
        return [];
      }
      return data.map((row: any) => row.data).filter(Boolean);
    } catch (err: any) {
      console.warn(`[Supabase] fetchCollection exception:`, err?.message || err);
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
        console.warn(`[Supabase] deleteDoc error (${cleanColl}/${cleanId}):`, error.message);
        return false;
      }
      return true;
    } catch (err: any) {
      console.warn(`[Supabase] deleteDoc exception:`, err?.message || err);
      return false;
    }
  }, false);
}
