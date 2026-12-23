/**
 * Firebase Firestore Cloud Sync Service
 * Real-time synchronization for Showhouse Challans, Customers, Products, and Business Profile
 */

import {
  collection,
  doc,
  setDoc,
  getDoc,
  deleteDoc,
  getDocs,
  onSnapshot,
  query,
  orderBy,
  where,
} from 'firebase/firestore';
import { firestore } from '@/lib/firebase';
import { Challan, Customer, Product, BusinessProfile } from '@/types';
import { getClientAuthToken } from '@/lib/auth';

const COLLECTIONS = {
  CHALLANS: 'challans',
  CUSTOMERS: 'customers',
  PRODUCTS: 'products',
  SETTINGS: 'settings',
};

// Clean undefined values before writing to Firestore
function sanitizeForFirestore<T extends Record<string, any>>(obj: T): T {
  const clean: Record<string, any> = {};
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val !== undefined) {
      if (val !== null && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
        clean[key] = sanitizeForFirestore(val);
      } else if (Array.isArray(val)) {
        clean[key] = val.map((item) =>
          typeof item === 'object' && item !== null ? sanitizeForFirestore(item) : item
        );
      } else {
        clean[key] = val;
      }
    }
  }
  return clean as T;
}

/**
 * Fetch global next unique Challan & PI numbers from Server API (across all 10 staff members)
 */
export async function fetchNextGlobalChallanNumbers(date?: string): Promise<{
  challanNumber?: string;
  piNumber?: string;
} | null> {
  if (typeof window === 'undefined') return null;
  try {
    const token = getClientAuthToken();
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const qs = new URLSearchParams({ next_number: 'true' });
    if (date) qs.set('date', date);
    const res = await fetch(`/api/challans?${qs.toString()}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      headers,
    });
    if (res.ok) {
      const json = await res.json();
      if (json.success) {
        return {
          challanNumber: json.next_challan_number,
          piNumber: json.next_pi_number,
        };
      }
    }
  } catch {}
  return null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

const PENDING_SYNC_KEY = 'showhouse_pending_sync_challans';
const pendingSyncMemory = new Set<string>();
const verifiedServerChallans = new Map<string, string>();

function normalizeChallanNumberKey(num: string | null | undefined): string {
  return String(num || '').trim().toUpperCase();
}

export function getPendingSyncChallanIds(): string[] {
  if (typeof window === 'undefined') return Array.from(pendingSyncMemory);
  const merged = new Set<string>(pendingSyncMemory);
  try {
    const raw = localStorage.getItem(PENDING_SYNC_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      for (const id of parsed) {
        if (typeof id === 'string' && id.trim()) merged.add(id);
      }
    }
  } catch {}
  return Array.from(merged);
}

export function markPendingSyncChallan(id: string): void {
  if (!id) return;
  pendingSyncMemory.add(id);
  verifiedServerChallans.delete(id);
  if (typeof window === 'undefined') return;
  try {
    const set = new Set(getPendingSyncChallanIds());
    set.add(id);
    localStorage.setItem(PENDING_SYNC_KEY, JSON.stringify(Array.from(set)));
  } catch {}
}

export function clearPendingSyncChallan(id: string): void {
  if (!id) return;
  pendingSyncMemory.delete(id);
  if (typeof window === 'undefined') return;
  try {
    const filtered = getPendingSyncChallanIds().filter((x) => x !== id);
    localStorage.setItem(PENDING_SYNC_KEY, JSON.stringify(filtered));
  } catch {}
}

export function markServerConfirmedChallan(
  challan: Pick<Challan, 'id' | 'challan_number'> | null | undefined
): void {
  if (!challan?.id || !challan.challan_number) return;
  const numKey = normalizeChallanNumberKey(challan.challan_number);
  if (!numKey) return;
  verifiedServerChallans.set(challan.id, numKey);
  clearPendingSyncChallan(challan.id);
}

export function markServerConfirmedChallans(challans: Challan[]): void {
  if (!Array.isArray(challans) || challans.length === 0) return;
  const pendingSet = new Set(getPendingSyncChallanIds());
  for (const ch of challans) {
    if (!ch?.id || !ch.challan_number || pendingSet.has(ch.id)) continue;
    const numKey = normalizeChallanNumberKey(ch.challan_number);
    if (numKey) {
      verifiedServerChallans.set(ch.id, numKey);
    }
  }
}

export function isChallanServerConfirmedForOutput(
  challan: (Pick<Challan, 'id' | 'challan_number'> & { __serverSaved?: boolean }) | null | undefined
): boolean {
  if (typeof window === 'undefined') return true;
  if (!challan?.id || !challan.challan_number) return false;
  if (getPendingSyncChallanIds().includes(challan.id)) return false;
  if ((challan as any).__serverSaved === false) return false;
  if ((challan as any).__serverSaved === true) return true;
  const verifiedNum = verifiedServerChallans.get(challan.id);
  return Boolean(verifiedNum && verifiedNum === normalizeChallanNumberKey(challan.challan_number));
}

/**
 * Ensures any unconfirmed or pending-sync challan is verified/locked with its unique server
 * Challan No. BEFORE printing, PDF export, or WhatsApp sharing — returning null if still offline.
 */
export async function ensureChallanConfirmedBeforeOutput(
  challan: Challan,
  options?: {
    onUpdated?: (resolved: Challan) => void;
    onToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
  }
): Promise<Challan | null> {
  if (!challan?.id) return null;
  if (typeof window === 'undefined') return challan;

  if (isChallanServerConfirmedForOutput(challan)) {
    return challan;
  }

  try {
    // 1. Check cloud server first: if this challan is already saved on Supabase,
    //    accept its locked server challan_number (even if local pending flag was stale or Storage failed).
    try {
      const token = getClientAuthToken();
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const checkRes = await fetch(`/api/challans?id=${encodeURIComponent(challan.id)}`, {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: AbortSignal.timeout(10000),
        headers,
      });
      if (checkRes.ok) {
        const checkJson = await checkRes.json().catch(() => null);
        const remote = checkJson?.challan as Challan | undefined;
        if (remote?.id && remote.challan_number) {
          const tLocal = new Date(challan.updated_at || challan.created_at || 0).getTime();
          const tRemote = new Date(remote.updated_at || remote.created_at || 0).getTime();
          const remoteLocked =
            Boolean(remote.is_approved) ||
            remote.status === 'approved' ||
            remote.status === 'delivered' ||
            remote.status === 'final';
          if (remoteLocked || tRemote >= tLocal || remote.challan_number === challan.challan_number) {
            markServerConfirmedChallan(remote);
            const verified: Challan = { ...remote };
            (verified as any).__serverSaved = true;
            if (verified.challan_number !== challan.challan_number) {
              options?.onToast?.(
                `Confirmed unique Challan No: ${verified.challan_number} (reassigned from ${challan.challan_number} to match cloud server)`,
                'info'
              );
            }
            if (
              verified.challan_number !== challan.challan_number ||
              verified.status !== challan.status ||
              tRemote > tLocal
            ) {
              options?.onUpdated?.(verified);
            }
            return verified;
          }
        }
      }
    } catch {}

    // 2. Otherwise genuinely not synced yet (or newer draft edit): save & lock on server now
    const resolved = await saveChallanToFirebase(challan);
    const savedOk = Boolean((resolved as any)?.__serverSaved);
    if (!savedOk || !resolved?.id) {
      options?.onToast?.(
        'Cannot print, download, or share until cloud server confirms Challan No. — please retry while online.',
        'error'
      );
      return null;
    }
    if (resolved.challan_number !== challan.challan_number) {
      options?.onToast?.(
        `Confirmed unique Challan No: ${resolved.challan_number} (reassigned from ${challan.challan_number} to avoid clash)`,
        'info'
      );
    }
    options?.onUpdated?.(resolved);
    return resolved;
  } catch {
    options?.onToast?.(
      'Cannot print, download, or share until Challan No. is confirmed on cloud server.',
      'error'
    );
    return null;
  }
}

/**
 * Save / Update a challan in Server Database & Firebase Firestore
 * Returns the server-resolved challan (with guaranteed unique challan_number & pi_number).
 */
export async function saveChallanToFirebase(challan: Challan): Promise<Challan> {
  let finalChallan: Challan = challan;
  const rawPayload: Record<string, any> = {
    ...challan,
    id: challan.id,
    updated_at: new Date().toISOString(),
  };
  // Never overwrite existing server items with an empty items array during status/metadata updates
  if (
    (!Array.isArray(rawPayload.items) || rawPayload.items.length === 0) &&
    !rawPayload.allow_empty_items &&
    ((Number(rawPayload.total_quantity) || 0) > 0 || (Number(rawPayload.total_amount) || 0) > 0)
  ) {
    delete rawPayload.items;
  }
  const data = sanitizeForFirestore(rawPayload);

  if (typeof window !== 'undefined' && challan?.id) {
    markPendingSyncChallan(challan.id);
  }

  // 1. Authoritative Server DB save first (up to 3 attempts on transient network/5xx errors) so concurrent staff never get duplicate numbers
  let serverSaved = false;
  let lastServerError = '';
  let lastServerStatus = 0;
  if (typeof window !== 'undefined') {
    const token = getClientAuthToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch('/api/challans', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          signal: AbortSignal.timeout(28000),
          headers,
          body: JSON.stringify({ challan: data }),
        });
        if (res.ok) {
          const resJson = await res.json().catch(() => null);
          if (resJson?.success && resJson?.challan) {
            finalChallan = resJson.challan as Challan;
            serverSaved = true;
            lastServerError = '';
            lastServerStatus = 200;
            markServerConfirmedChallan(finalChallan);
            break;
          }
        } else {
          const errJson = await res.json().catch(() => ({}));
          lastServerStatus = res.status;
          lastServerError = errJson?.error || `Server error (HTTP ${res.status})`;
          console.error(`Server DB save error (attempt ${attempt + 1}):`, res.status, errJson);
          if (res.status === 403 && challan.id) {
            // Employee attempted re-POST on a challan already finalized/approved on cloud server; verify GET & clear stale pending flag
            try {
              const verifyRes = await fetch(`/api/challans?id=${encodeURIComponent(challan.id)}`, {
                cache: 'no-store',
                credentials: 'same-origin',
                signal: AbortSignal.timeout(8000),
                headers,
              });
              if (verifyRes.ok) {
                const verifyJson = await verifyRes.json().catch(() => null);
                if (verifyJson?.challan?.id && verifyJson.challan.challan_number) {
                  finalChallan = verifyJson.challan as Challan;
                  serverSaved = true;
                  lastServerError = '';
                  markServerConfirmedChallan(finalChallan);
                  break;
                }
              }
            } catch {}
          }
          if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
            break;
          }
        }
      } catch (err: any) {
        lastServerError =
          err?.name === 'TimeoutError'
            ? 'Server took too long to respond (timeout).'
            : err?.message || 'Network connection error while reaching server.';
        console.warn(`Server DB sync network error (attempt ${attempt + 1}):`, err);
      }
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
      }
    }
  }

  (finalChallan as any).__serverSaved = serverSaved;
  if (!serverSaved && lastServerError) {
    (finalChallan as any).__serverError = lastServerError;
    (finalChallan as any).__serverStatus = lastServerStatus;
  }

  // 2. Mirror ONLY server-verified challan (with server-assigned sequential number) to Cloud Firestore
  if (serverSaved || typeof window === 'undefined') {
    try {
      const docRef = doc(firestore, COLLECTIONS.CHALLANS, finalChallan.id);
      const cleanFinal = sanitizeForFirestore({
        ...finalChallan,
        id: finalChallan.id,
        updated_at: finalChallan.updated_at || new Date().toISOString(),
      });
      withTimeout(setDoc(docRef, cleanFinal, { merge: true }), 1500, undefined).catch(() => {});
    } catch (err: any) {
      console.warn('Firebase saveChallan warning:', err?.message || err);
    }
  }

  return finalChallan;
}

const MAX_PENDING_SYNC_AGE_MS = 6 * 60 * 60 * 1000;

export async function flushPendingSyncChallans(
  getChallanById: (id: string) => Challan | undefined,
  onSynced?: (resolved: Challan) => void
): Promise<void> {
  if (typeof window === 'undefined') return;
  const pendingIds = getPendingSyncChallanIds();
  if (pendingIds.length === 0) return;

  const nowMs = Date.now();
  for (const id of pendingIds) {
    const ch = getChallanById(id);
    if (!ch || ch.is_deleted) {
      clearPendingSyncChallan(id);
      continue;
    }
    const chTs = new Date(ch.updated_at || ch.created_at || 0).getTime();
    if (chTs && nowMs - chTs > MAX_PENDING_SYNC_AGE_MS) {
      clearPendingSyncChallan(id);
      continue;
    }
    try {
      const resolved = await saveChallanToFirebase(ch);
      if ((resolved as any).__serverSaved && onSynced) {
        onSynced(resolved);
      }
    } catch {}
  }
}

/**
 * Delete a challan from Firebase Firestore & Server Database strictly by Document UUID
 */
export async function deleteChallanFromFirebase(id: string): Promise<void> {
  if (!id) return;

  // 1. Authoritative Server DB delete first (awaited so reload / /delivery immediately drops it)
  if (typeof window !== 'undefined') {
    try {
      const token = getClientAuthToken();
      const headers: Record<string, string> = {};
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const params = new URLSearchParams({ id });
      await fetch(`/api/challans?${params.toString()}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(20000),
        headers,
      });
    } catch (err) {
      console.warn('Server deleteChallan note:', err);
    }
  }

  // 2. Sync to Cloud Firestore: soft-delete (move to Recycle Bin) instead of permanent delete
  try {
    const docRef = doc(firestore, COLLECTIONS.CHALLANS, id);
    await withTimeout(
      setDoc(
        docRef,
        {
          is_deleted: true,
          deleted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { merge: true }
      ),
      2000,
      undefined
    );
  } catch (err: any) {
    console.warn('Firebase deleteChallan warning:', err?.message || err);
  }
}

/**
 * Save / Update a customer in Firebase Firestore
 */
export async function saveCustomerToFirebase(customer: Customer): Promise<void> {
  try {
    const docRef = doc(firestore, COLLECTIONS.CUSTOMERS, customer.id);
    const data = sanitizeForFirestore({
      ...customer,
      updated_at: new Date().toISOString(),
    });
    await withTimeout(setDoc(docRef, data, { merge: true }), 2000, undefined);
  } catch (err) {
    console.warn('Firebase saveCustomer failed:', err);
  }
}

/**
 * Delete a customer from Firebase Firestore
 */
export async function deleteCustomerFromFirebase(id: string): Promise<void> {
  try {
    const docRef = doc(firestore, COLLECTIONS.CUSTOMERS, id);
    await withTimeout(deleteDoc(docRef), 2000, undefined);
  } catch (err) {
    console.warn('Firebase deleteCustomer failed:', err);
  }
}

/**
 * Save / Update a product in Firebase Firestore
 */
export async function saveProductToFirebase(product: Product): Promise<void> {
  try {
    const docRef = doc(firestore, COLLECTIONS.PRODUCTS, product.id);
    const data = sanitizeForFirestore({
      ...product,
      updated_at: new Date().toISOString(),
    });
    await withTimeout(setDoc(docRef, data, { merge: true }), 2000, undefined);
  } catch (err) {
    console.warn('Firebase saveProduct failed:', err);
  }
}

/**
 * Delete a product from Firebase Firestore
 */
export async function deleteProductFromFirebase(id: string): Promise<void> {
  try {
    const docRef = doc(firestore, COLLECTIONS.PRODUCTS, id);
    await withTimeout(deleteDoc(docRef), 2000, undefined);
  } catch (err) {
    console.warn('Firebase deleteProduct failed:', err);
  }
}

/**
 * Save Business Profile in Firebase Firestore & Server Database
 */
export async function saveProfileToFirebase(profile: BusinessProfile): Promise<void> {
  const data = sanitizeForFirestore({
    ...profile,
    updated_at: new Date().toISOString(),
  });

  // 1. Dual sync to Next.js server API
  if (typeof window !== 'undefined') {
    const token = getClientAuthToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    fetch('/api/settings', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({ profile: data }),
    }).catch(() => {});
  }

  // 2. Sync to Cloud Firestore
  try {
    const docRef = doc(firestore, COLLECTIONS.SETTINGS, 'business_profile');
    await withTimeout(setDoc(docRef, data, { merge: true }), 2000, undefined);
  } catch (err) {
    console.warn('Firebase saveProfile failed:', err);
  }
}

/**
 * Fetch business profile from Firebase Firestore or Server API
 */
export async function fetchProfileFromFirebase(): Promise<BusinessProfile | null> {
  // Try Firestore first
  try {
    const docRef = doc(firestore, COLLECTIONS.SETTINGS, 'business_profile');
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      return snap.data() as BusinessProfile;
    }
  } catch (err) {
    console.warn('Firebase fetchProfile warning:', err);
  }

  // Fallback to server API
  if (typeof window !== 'undefined') {
    try {
      const token = getClientAuthToken();
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch('/api/settings', {
        cache: 'no-store',
        credentials: 'same-origin',
        headers,
      });
      if (res.ok) {
        const data = await res.json();
        if (data.success && data.profile) {
          return data.profile as BusinessProfile;
        }
      }
    } catch {}
  }

  return null;
}

/**
 * Real-time subscription to Business Profile updates
 */
export function subscribeToProfile(onUpdate: (profile: BusinessProfile) => void): () => void {
  let unsubFirestore: (() => void) | null = null;
  try {
    const docRef = doc(firestore, COLLECTIONS.SETTINGS, 'business_profile');
    unsubFirestore = onSnapshot(
      docRef,
      (snapshot) => {
        if (snapshot.exists()) {
          onUpdate(snapshot.data() as BusinessProfile);
        }
      },
      (error) => {
        console.warn('Profile onSnapshot note:', error.message);
      }
    );
  } catch (err) {
    console.warn('subscribeToProfile init error:', err);
  }

  let pollTimer: any = null;
  if (typeof window !== 'undefined' && !unsubFirestore) {
    pollTimer = setInterval(async () => {
      try {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
        const pollToken = getClientAuthToken();
        if (!pollToken) return;
        const res = await fetch('/api/settings', {
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { Authorization: `Bearer ${pollToken}` },
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.success && data?.profile) {
            onUpdate(data.profile as BusinessProfile);
          }
        }
      } catch {}
    }, 900000);
  }

  return () => {
    if (unsubFirestore) unsubFirestore();
    if (pollTimer) clearInterval(pollTimer);
  };
}

/**
 * Fetch all challans from Firebase Firestore
 */
export async function fetchChallansFromFirebase(): Promise<Challan[]> {
  try {
    const colRef = collection(firestore, COLLECTIONS.CHALLANS);
    const snap = await withTimeout(getDocs(colRef), 4000, null as any);
    if (!snap) return [];
    const list: Challan[] = [];
    snap.forEach((d: any) => {
      if (d.id === 'all_challans' || d.id.startsWith('all_')) return;
      const data = d.data() as Challan;
      if (!data.challan_number && !data.customer_name) return;
      list.push({ ...data, id: d.id || data.id, items: Array.isArray(data.items) ? data.items : [] });
    });
    return list;
  } catch (err) {
    console.warn('Firebase fetchChallans failed:', err);
    return [];
  }
}

/**
 * Fetch a single challan directly from Firebase Firestore by ID or Challan Number
 */
export async function fetchSingleChallanFromFirebase(id: string): Promise<Challan | null> {
  if (!id) return null;
  try {
    // 1. Direct document ID lookup
    const docRef = doc(firestore, COLLECTIONS.CHALLANS, id);
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      const data = snap.data() as Challan;
      return { ...data, id: snap.id || data.id, items: data.items || [] };
    }

    // 2. Query by challan_number
    const q = query(
      collection(firestore, COLLECTIONS.CHALLANS),
      where('challan_number', '==', id)
    );
    const querySnap = await getDocs(q);
    if (!querySnap.empty) {
      const d = querySnap.docs[0];
      const data = d.data() as Challan;
      return { ...data, id: d.id || data.id, items: data.items || [] };
    }
  } catch (err) {
    console.warn('Firebase fetchSingleChallan warning:', err);
  }
  return null;
}

/**
 * Fetch all customers from Firebase Firestore
 */
export async function fetchCustomersFromFirebase(): Promise<Customer[]> {
  try {
    const colRef = collection(firestore, COLLECTIONS.CUSTOMERS);
    const snap = await withTimeout(getDocs(colRef), 4000, null as any);
    if (!snap) return [];
    const list: Customer[] = [];
    snap.forEach((d: any) => {
      if (d.id === 'all_customers' || d.id.startsWith('all_')) return;
      const data = d.data() as Customer;
      if (!data.name && !data.business_name && !data.contact_person) return;
      list.push({ ...data, id: d.id || data.id });
    });
    return list;
  } catch (err) {
    console.warn('Firebase fetchCustomers failed:', err);
    return [];
  }
}

/**
 * Fetch all customers directly from Server API (Supabase PostgreSQL / Next.js DB)
 */
export async function fetchCustomersFromServer(): Promise<Customer[]> {
  if (typeof window === 'undefined') return [];
  try {
    const token = getClientAuthToken();
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`/api/customers?_t=${Date.now()}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(25000),
      headers,
    });
    if (res.ok) {
      const data = await res.json();
      if (data.success && Array.isArray(data.customers)) {
        return data.customers as Customer[];
      }
    }
  } catch (err) {
    console.warn('Server fetchCustomers note:', err);
  }
  return [];
}

/**
 * Fetch all quotations directly from Server API
 */
export async function fetchQuotationsFromServer(): Promise<any[]> {
  if (typeof window === 'undefined') return [];
  try {
    const token = getClientAuthToken();
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`/api/quotations?_t=${Date.now()}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(25000),
      headers,
    });
    if (res.ok) {
      const data = await res.json();
      if (data.success && Array.isArray(data.quotations)) {
        return data.quotations;
      }
    }
  } catch {}
  return [];
}

/**
 * Real-time subscription to Customer changes (Firestore + Server API 6s live polling)
 */
export function subscribeToCustomers(onUpdate: (customers: Customer[]) => void): () => void {
  let unsubFirestore: (() => void) | null = null;
  try {
    const colRef = collection(firestore, COLLECTIONS.CUSTOMERS);
    unsubFirestore = onSnapshot(
      colRef,
      (snapshot) => {
        const list: Customer[] = [];
        snapshot.forEach((d) => {
          if (d.id === 'all_customers' || d.id.startsWith('all_')) return;
          const item = d.data() as Customer;
          if (!item.name && !item.business_name && !item.contact_person) return;
          list.push({ ...item, id: d.id || item.id });
        });
        if (list.length > 0) {
          onUpdate(list);
        }
      },
      (error) => {
        console.warn('Firestore customers onSnapshot note:', error.message);
      }
    );
  } catch (err) {
    console.warn('subscribeToCustomers init error:', err);
  }

  let pollInterval: any = null;
  if (typeof window !== 'undefined') {
    pollInterval = setInterval(async () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const serverCusts = await fetchCustomersFromServer().catch(() => []);
      if (serverCusts.length > 0) {
        onUpdate(serverCusts);
      }
    }, 300000);
  }

  return () => {
    if (unsubFirestore) unsubFirestore();
    if (pollInterval) clearInterval(pollInterval);
  };
}

/**
 * Fetch all products from Firebase Firestore
 */
export async function fetchProductsFromFirebase(): Promise<Product[]> {
  try {
    const colRef = collection(firestore, COLLECTIONS.PRODUCTS);
    const snap = await getDocs(colRef);
    const list: Product[] = [];
    snap.forEach((d) => {
      const data = d.data() as Product;
      list.push({ ...data, id: d.id || data.id });
    });
    return list;
  } catch (err) {
    console.warn('Firebase fetchProducts failed:', err);
    return [];
  }
}

/**
 * Real-time subscription to Product changes in Firestore
 */
export function subscribeToProducts(onUpdate: (products: Product[]) => void): () => void {
  try {
    const colRef = collection(firestore, COLLECTIONS.PRODUCTS);
    return onSnapshot(
      colRef,
      (snapshot) => {
        const list: Product[] = [];
        snapshot.forEach((d) => {
          const item = d.data() as Product;
          list.push({ ...item, id: d.id || item.id });
        });
        if (list.length > 0) {
          onUpdate(list);
        }
      },
      (error) => {
        console.warn('Firestore products onSnapshot note:', error.message);
      }
    );
  } catch (err) {
    console.warn('subscribeToProducts init error:', err);
    return () => {};
  }
}

function syncDeletedIdsToStorage(deletedIds?: string[], replaceAuthoritative = false) {
  if (typeof window === 'undefined' || !Array.isArray(deletedIds)) return;
  try {
    if (replaceAuthoritative) {
      const clean = Array.from(new Set(deletedIds.filter(Boolean)));
      localStorage.setItem('showhouse_deleted_challans', JSON.stringify(clean));
      return;
    }
    if (deletedIds.length === 0) return;
    const raw = localStorage.getItem('showhouse_deleted_challans');
    const current: string[] = raw ? JSON.parse(raw) : [];
    const set = new Set<string>(Array.isArray(current) ? current : []);
    let changed = false;
    deletedIds.forEach((id) => {
      if (id && !set.has(id)) {
        set.add(id);
        changed = true;
      }
    });
    if (changed) {
      localStorage.setItem('showhouse_deleted_challans', JSON.stringify(Array.from(set)));
    }
  } catch {}
}

/**
 * Fetch all challans directly from Next.js server Database API (data/challans.json)
 */
export async function fetchChallansFromServerSynced(): Promise<{ challans: Challan[]; cloudSynced: boolean }> {
  if (typeof window === 'undefined') return { challans: [], cloudSynced: false };
  try {
    const token = getClientAuthToken();
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`/api/challans?_t=${Date.now()}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(25000),
      headers,
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.deleted_ids)) {
        syncDeletedIdsToStorage(data.deleted_ids, Boolean(data.cloud_synced));
      }
      if (data.success && Array.isArray(data.challans)) {
        if (data.cloud_synced) {
          markServerConfirmedChallans(data.challans as Challan[]);
        }
        return {
          challans: data.challans as Challan[],
          cloudSynced: Boolean(data.cloud_synced),
        };
      }
    }
  } catch (err) {
    console.warn('Failed to fetch challans from server DB:', err);
  }
  return { challans: [], cloudSynced: false };
}

export async function fetchChallansFromServer(): Promise<Challan[]> {
  const { challans } = await fetchChallansFromServerSynced();
  return challans;
}

/**
 * Subscribe to real-time challans changes from Firestore, Server API, and BroadcastChannel
 */
export function subscribeToChallans(
  onUpdate: (challans: Challan[], authoritative?: boolean) => void
): () => void {
  // 1. Cross-tab real-time BroadcastChannel (0ms delay across tabs/windows on same device)
  let broadcastChannel: BroadcastChannel | null = null;
  if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
    try {
      broadcastChannel = new BroadcastChannel('showhouse_challans_sync');
      broadcastChannel.onmessage = (event) => {
        if (event.data?.type === 'CHALLANS_UPDATED' && Array.isArray(event.data.challans)) {
          onUpdate(event.data.challans, true);
        }
      };
    } catch {}
  }

  // 2. Real-time Cloud Firestore onSnapshot (Multi-Device Cloud)
  let unsubFirestore: (() => void) | null = null;
  try {
    const colRef = collection(firestore, COLLECTIONS.CHALLANS);
    unsubFirestore = onSnapshot(
      colRef,
      (snapshot) => {
        const list: Challan[] = [];
        snapshot.forEach((d) => {
          if (d.id === 'all_challans' || d.id.startsWith('all_')) return;
          const item = d.data() as Challan;
          if (!item.challan_number && !item.customer_name) return;
          list.push({ ...item, id: d.id || item.id, items: Array.isArray(item.items) ? item.items : [] });
        });
        // Only update if there are remote records; never wipe local records with empty list
        if (list.length > 0) {
          onUpdate(list, false);
        }
      },
      (error) => {
        console.warn('Firestore real-time subscription note:', error.message);
      }
    );
  } catch (err) {
    console.warn('subscribeToChallans Firestore init:', err);
  }

  // 3. Multi-device Server API sync polling (Throttled to 5 min to preserve serverless CPU quota)
  let pollInterval: any = null;
  if (typeof window !== 'undefined') {
    pollInterval = setInterval(async () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      try {
        const token = getClientAuthToken();
        const headers: Record<string, string> = {};
        if (token) headers['Authorization'] = `Bearer ${token}`;

        const res = await fetch(`/api/challans?_t=${Date.now()}`, {
          cache: 'no-store',
          credentials: 'same-origin',
          signal: AbortSignal.timeout(20000),
          headers,
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.deleted_ids)) {
            syncDeletedIdsToStorage(data.deleted_ids);
          }
          if (data.success && Array.isArray(data.challans)) {
            if (data.cloud_synced) {
              markServerConfirmedChallans(data.challans as Challan[]);
            }
            onUpdate(data.challans, Boolean(data.cloud_synced));
          }
        }
      } catch {}
    }, 300000);
  }

  return () => {
    if (unsubFirestore) unsubFirestore();
    if (broadcastChannel) broadcastChannel.close();
    if (pollInterval) clearInterval(pollInterval);
  };
}

/**
 * Broadcast local update to other tabs/windows immediately
 */
export function broadcastChallansUpdate(challans: Challan[]): void {
  if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
    try {
      const bc = new BroadcastChannel('showhouse_challans_sync');
      bc.postMessage({ type: 'CHALLANS_UPDATED', challans });
      bc.close();
    } catch {}
  }
}
