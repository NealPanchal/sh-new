/**
 * Demo/Mock data store for local development without Supabase.
 * Uses in-memory state with localStorage persistence.
 */

import {
  BusinessProfile,
  Customer,
  Product,
  Challan,
  ChallanItem,
  ChallanActivityLog,
  ChallanStatus,
  ShareStatus,
  DashboardStats,
  Quotation,
  QuotationItem,
  QuotationStatus,
} from '@/types';
import { generateId, getFinancialYear, generateChallanNumber, getTodayISO, deduplicateMaterialRates, deduplicateCustomerSites, normalizeSiteKey, sortChallansByNumber } from '@/lib/utils';
import { getNextStaffPONumber } from '@/lib/po-sequence';
import {
  saveChallanToFirebase,
  deleteChallanFromFirebase,
  saveCustomerToFirebase,
  deleteCustomerFromFirebase,
  saveProductToFirebase,
  deleteProductFromFirebase,
  saveProfileToFirebase,
  broadcastChallansUpdate,
} from '@/lib/firebase-service';

/** Safely get auth token for client-side API calls without crashing on SSR */
function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (typeof window === 'undefined') return headers;
  try {
    const token =
      localStorage.getItem('showhouse_admin_token') ||
      localStorage.getItem('showhouse_auth_token') ||
      sessionStorage.getItem('showhouse_admin_token') ||
      sessionStorage.getItem('showhouse_auth_token') ||
      document.cookie.match(/sh_admin_session=([^;]+)/)?.[1] ||
      document.cookie.match(/sh_auth_token=([^;]+)/)?.[1] ||
      null;
    if (token) headers['Authorization'] = `Bearer ${token}`;
  } catch {}
  return headers;
}

/** Non-blocking server API POST (without 64KB keepalive truncation) */
function serverPost(url: string, body: unknown) {
  if (typeof window === 'undefined') return;
  fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: getAuthHeaders(),
    body: JSON.stringify(body),
  }).catch(() => {});
}

/** Awaited customer persistence to Server API + non-blocking Firestore mirror */
export async function persistCustomerToServer(
  customer: Customer,
  replaceMaterialRates = false
): Promise<{ success: boolean; customer?: Customer; error?: string }> {
  if (typeof window === 'undefined') return { success: true, customer };
  const payload = {
    ...customer,
    ...(replaceMaterialRates ? { replace_material_rates: true } : {}),
  };

  // Fire Firestore mirror in background (never block Save button on WebChannel hang)
  saveCustomerToFirebase(customer).catch((err) => {
    console.warn('Firebase saveCustomer sync note:', err);
  });

  try {
    const apiRes = await fetch('/api/customers', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    });

    const data = await apiRes.json().catch(() => ({}));
    if (!apiRes.ok || !data.success) {
      return {
        success: false,
        error: data?.error || `Server returned ${apiRes.status}`,
      };
    }

    if (data.customer && data.customer.id) {
      const idx = state.customers.findIndex((c) => c.id === data.customer.id);
      if (idx !== -1) {
        state.customers[idx] = data.customer;
        saveState(state);
      }
      return { success: true, customer: data.customer };
    }

    return { success: true, customer };
  } catch (err: any) {
    return {
      success: false,
      error: err?.name === 'TimeoutError' ? 'Save timed out. Please try again.' : err?.message || 'Network error while saving customer',
    };
  }
}

/** Awaited quotation persistence to Server API */
export async function persistQuotationToServer(
  quotation: Quotation
): Promise<{ success: boolean; error?: string }> {
  if (typeof window === 'undefined') return { success: true };
  try {
    const res = await fetch('/api/quotations', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
      headers: getAuthHeaders(),
      body: JSON.stringify(quotation),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      return { success: false, error: data?.error || `Server returned ${res.status}` };
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to sync quotation to server' };
  }
}

const STORAGE_KEY = 'showhouse_demo_data';
const DELETED_CHALLANS_KEY = 'showhouse_deleted_challans';
const DEMO_SEEDED_KEY = 'showhouse_demo_seeded_v1';

function isValidDeletedDocId(str: string): boolean {
  return typeof str === 'string' && str.trim().length >= 4 && !str.includes('/');
}

export function getDeletedChallanIdentifiers(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(DELETED_CHALLANS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        return new Set(arr.filter((item: string) => isValidDeletedDocId(item)));
      }
    }
  } catch {}
  return new Set();
}

export function recordDeletedChallan(id: string): void {
  if (typeof window === 'undefined' || !isValidDeletedDocId(id)) return;
  try {
    const set = getDeletedChallanIdentifiers();
    set.add(id);
    localStorage.setItem(DELETED_CHALLANS_KEY, JSON.stringify(Array.from(set)));
  } catch {}
}

interface DemoState {
  profile: BusinessProfile | null;
  customers: Customer[];
  products: Product[];
  challans: Challan[];
  challanItems: ChallanItem[];
  quotations: Quotation[];
  activityLog: ChallanActivityLog[];
  isSetupComplete: boolean;
  challanSequence: number;
}

function getDefaultState(): DemoState {
  return {
    profile: null,
    customers: [],
    products: [],
    challans: [],
    challanItems: [],
    quotations: [],
    activityLog: [],
    isSetupComplete: false,
    challanSequence: 0,
  };
}

function loadState(): DemoState {
  if (typeof window === 'undefined') return getDefaultState();
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (!parsed || typeof parsed !== 'object') return getDefaultState();
      if (!Array.isArray(parsed.quotations)) parsed.quotations = [];
      if (!Array.isArray(parsed.challans)) parsed.challans = [];
      if (!Array.isArray(parsed.customers)) parsed.customers = [];
      if (!Array.isArray(parsed.products)) parsed.products = [];
      if (!Array.isArray(parsed.challanItems)) parsed.challanItems = [];
      if (!Array.isArray(parsed.activityLog)) parsed.activityLog = [];

      // Filter out any bundle docs or invalid items from state
      parsed.challans = parsed.challans.filter(
        (c: any) => c && c.id && c.id !== 'all_challans' && !c.id.startsWith('all_') && (c.challan_number || c.customer_name)
      );
      parsed.customers = parsed.customers.filter(
        (c: any) => c && c.id && c.id !== 'all_customers' && !c.id.startsWith('all_') && (c.name || c.business_name || c.contact_person)
      );
      return parsed;
    }
  } catch {
    // ignore
  }
  return getDefaultState();
}

function saveState(state: DemoState): void {
  if (typeof window === 'undefined') return;
  
  const trySave = (data: DemoState, attempt = 0): boolean => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      return true;
    } catch (err: any) {
      const isQuotaExceeded = 
        err?.name === 'QuotaExceededError' || 
        err?.code === 22 || 
        err?.name === 'NS_ERROR_DOM_QUOTA_REACHED';
      if (isQuotaExceeded && attempt < 3) {
        console.warn(`[demo-store] localStorage quota exceeded, trimming data (attempt ${attempt + 1})`);
        
        // Trim non-essential heavy data
        const trimmed = { ...data };
        
        if (attempt === 0) {
          // First attempt: trim verbose revision_history on challans (keep last 3)
          if (trimmed.challans) {
            trimmed.challans = trimmed.challans.map((c: any) => ({
              ...c,
              revision_history: Array.isArray(c.revision_history) && c.revision_history.length > 3
                ? c.revision_history.slice(-3)
                : c.revision_history,
            }));
          }
          // Trim activity log to last 100 entries
          if (trimmed.activityLog && trimmed.activityLog.length > 100) {
            trimmed.activityLog = trimmed.activityLog.slice(-100);
          }
          // Trim challan items to essential fields only if still too large
          if (trimmed.challanItems && trimmed.challanItems.length > 5000) {
            trimmed.challanItems = trimmed.challanItems.slice(-5000);
          }
        } else if (attempt === 1) {
          // Second attempt: more aggressive trimming
          if (trimmed.challans) {
            trimmed.challans = trimmed.challans.map((c: any) => ({
              ...c,
              revision_history: undefined,
              items: undefined, // items are in challanItems
            }));
          }
          trimmed.activityLog = [];
          trimmed.quotations = trimmed.quotations?.slice(-50) || [];
        } else {
          // Final attempt: keep only critical data
          trimmed.customers = trimmed.customers?.slice(-200) || [];
          trimmed.products = trimmed.products?.slice(-200) || [];
          trimmed.challans = trimmed.challans?.slice(-500) || [];
          trimmed.challanItems = trimmed.challanItems?.slice(-3000) || [];
          trimmed.quotations = [];
          trimmed.activityLog = [];
        }
        
        return trySave(trimmed, attempt + 1);
      }
      console.error('[demo-store] Failed to save to localStorage:', err);
      return false;
    }
  };
  
  trySave(state);
}

let state: DemoState = getDefaultState();

export function initDemoStore() {
  if (typeof window !== 'undefined') {
    const FRESH_START_KEY = 'showhouse_fresh_start_v1';
    if (!localStorage.getItem(FRESH_START_KEY)) {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(DEMO_SEEDED_KEY);
      localStorage.removeItem(DELETED_CHALLANS_KEY);
      localStorage.setItem(FRESH_START_KEY, 'true');
      state = getDefaultState();
      saveState(state);
      return;
    }
  }

  state = loadState();
  if (Array.isArray(state.customers) && state.customers.length > 0) {
    state.customers = state.customers.map((c) =>
      c && Array.isArray(c.material_rates) && c.material_rates.length > 0
        ? { ...c, material_rates: deduplicateMaterialRates(c.material_rates, c.sites) }
        : c
    );
  }

  // Clean up any non-UUID entries (such as human challan numbers) from showhouse_deleted_challans in localStorage
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(DELETED_CHALLANS_KEY);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          const cleaned = arr.filter((item: string) => isValidDeletedDocId(item));
          if (cleaned.length !== arr.length) {
            localStorage.setItem(DELETED_CHALLANS_KEY, JSON.stringify(cleaned));
          }
        }
      }
    } catch {}
  }
}

// ============================================================
// Business Profile
// ============================================================

export function getProfile(): BusinessProfile | null {
  if (state.profile && (!state.profile.employees || !Array.isArray(state.profile.employees))) {
    state.profile.employees = ['Neal', 'Vrushank'];
  }
  return state.profile;
}

export function syncProfile(remoteProfile: BusinessProfile): void {
  if (!remoteProfile) return;
  const localTime = state.profile?.updated_at ? new Date(state.profile.updated_at).getTime() : 0;
  const remoteTime = remoteProfile.updated_at ? new Date(remoteProfile.updated_at).getTime() : 0;
  // Never let an older Firestore snapshot overwrite a newer profile fetched from /api/settings or saved locally
  if (state.profile && localTime > 0 && remoteTime > 0 && remoteTime < localTime) {
    return;
  }
  state.profile = {
    ...state.profile,
    ...remoteProfile,
    employees:
      remoteProfile.employees && remoteProfile.employees.length > 0
        ? remoteProfile.employees
        : state.profile?.employees || ['Neal', 'Vrushank'],
  };
  state.isSetupComplete = true;
  saveState(state);
}

export function isSetupComplete(): boolean {
  return state.isSetupComplete;
}

export function saveProfile(data: Partial<BusinessProfile>, skipRemoteSync = false): BusinessProfile {
  const now = new Date().toISOString();
  if (state.profile) {
    state.profile = {
      ...state.profile,
      ...data,
      employees: data.employees || state.profile.employees || ['Neal', 'Vrushank'],
      updated_at: data.updated_at || now,
    };
  } else {
    state.profile = {
      id: generateId(),
      user_id: 'demo-user',
      business_name: 'SHOWHOUSE',
      tagline: 'Decor Studio',
      legal_name: 'Showhouse Concept & Design LLP',
      logo_url: '/logo-official.png',
      address: 'Vishram Baug, Near Makhmali Talao, LBS Marg, Thane (W) - 400602',
      phone: '+91 93248 69306 / 022 - 2538 7683',
      email: 'forshowhouse@gmail.com',
      gstin: '27ACMFS3838C1ZY',
      challan_prefix: 'SH',
      financial_year_start_month: 4,
      default_unit: 'sheets',
      footer_message: 'Thank you for your business!',
      show_rate_column: true,
      show_amount_column: true,
      show_signature_area: true,
      show_prepared_by: true,
      employees: data.employees || ['Neal', 'Vrushank'],
      created_at: now,
      updated_at: data.updated_at || now,
      ...data,
    } as BusinessProfile;
  }
  state.isSetupComplete = true;
  saveState(state);
  if (!skipRemoteSync && state.profile) {
    saveProfileToFirebase(state.profile).catch((err) =>
      console.warn('Firebase profile sync:', err)
    );
  }
  return state.profile;
}

// ============================================================
// Customers
// ============================================================

export function getCustomers(search?: string): Customer[] {
  let customers = state.customers.filter((c) => c.is_active);
  if (search) {
    const q = search.toLowerCase();
    customers = customers.filter(
      (c) =>
        c.business_name.toLowerCase().includes(q) ||
        c.phone.includes(q) ||
        (c.contact_person && c.contact_person.toLowerCase().includes(q))
    );
  }
  return customers.sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );
}

export function getCustomer(id: string): Customer | undefined {
  return state.customers.find((c) => c.id === id);
}

export function createCustomer(
  data: Partial<Customer> & { skipServerSync?: boolean }
): Customer {
  const now = new Date().toISOString();
  const { skipServerSync, ...restData } = data;
  const newId = restData.id || generateId();
  const sites = Array.isArray(restData.sites)
    ? restData.sites.map((s, idx) => ({
        ...s,
        id: s.id || `site_${newId}_${idx + 1}`,
        customer_id: newId,
        site_name: s.site_name || (s as any).name || `Site ${idx + 1}`,
        site_address: s.site_address || (s as any).location || restData.delivery_address || 'Thane (W)',
      }))
    : undefined;

  const ownerId = restData.created_by || restData.user_id || 'admin';
  const customer: Customer = {
    user_id: ownerId,
    created_by: ownerId,
    creator_name: restData.creator_name || ownerId,
    business_name: '',
    contact_person: null,
    phone: '',
    billing_address: '',
    delivery_address: null,
    gstin: null,
    notes: null,
    is_active: true,
    created_at: now,
    updated_at: now,
    ...restData,
    id: newId,
    sites,
  } as Customer;
  state.customers.push(customer);
  saveState(state);
  if (!skipServerSync) {
    saveCustomerToFirebase(customer).catch((err) =>
      console.warn('Firebase saveCustomer sync:', err)
    );
    serverPost('/api/customers', customer);
  }
  return customer;
}

export function updateCustomer(
  id: string,
  data: Partial<Customer> & { replace_material_rates?: boolean; skipServerSync?: boolean }
): Customer | null {
  const idx = state.customers.findIndex((c) => c.id === id);
  if (idx === -1) return null;
  const { replace_material_rates, skipServerSync, ...restData } = data;
  const sites = Array.isArray(restData.sites)
    ? restData.sites.map((s, sIdx) => ({
        ...s,
        id: s.id || `site_${id}_${sIdx + 1}`,
        customer_id: id,
        site_name: s.site_name || (s as any).name || `Site ${sIdx + 1}`,
        site_address: s.site_address || (s as any).location || restData.delivery_address || state.customers[idx].delivery_address || 'Thane (W)',
      }))
    : restData.sites !== undefined
    ? restData.sites
    : state.customers[idx].sites;

  // When updating material rates, deduplicate canonical rates strictly
  const material_rates =
    restData.material_rates !== undefined
      ? deduplicateMaterialRates(restData.material_rates, sites)
      : state.customers[idx].material_rates;

  state.customers[idx] = {
    ...state.customers[idx],
    ...restData,
    sites,
    material_rates,
    updated_at: new Date().toISOString(),
  };
  saveState(state);
  if (!skipServerSync) {
    saveCustomerToFirebase(state.customers[idx]).catch((err) =>
      console.warn('Firebase updateCustomer sync:', err)
    );
    serverPost('/api/customers', {
      ...state.customers[idx],
      ...(replace_material_rates ? { replace_material_rates: true } : {}),
    });
  }
  return state.customers[idx];
}

export function deleteCustomer(id: string): boolean {
  const idx = state.customers.findIndex((c) => c.id === id);
  if (idx === -1) return false;
  state.customers[idx].is_active = false;
  saveState(state);
  deleteCustomerFromFirebase(id).catch((err) =>
    console.warn('Firebase deleteCustomer sync:', err)
  );
  return true;
}

export function syncCustomersFromFirebase(remoteCustomers: Customer[]): void {
  if (!remoteCustomers || !Array.isArray(remoteCustomers) || remoteCustomers.length === 0) return;
  const map = new Map<string, Customer>();
  state.customers.forEach((c) => map.set(c.id, c));
  remoteCustomers.forEach((rc) => {
    if (!rc || !rc.id || rc.id === 'all_customers') return;
    const existing = map.get(rc.id);
    if (!existing) {
      map.set(rc.id, {
        ...rc,
        material_rates: Array.isArray(rc.material_rates) ? deduplicateMaterialRates(rc.material_rates, rc.sites) : rc.material_rates,
      });
    } else {
      const tLocal = new Date(existing.updated_at || existing.created_at || 0).getTime();
      const tRemote = new Date(rc.updated_at || rc.created_at || 0).getTime();
      const mergedSites = deduplicateCustomerSites(
        Math.abs(tRemote - tLocal) > 1000
          ? (tRemote >= tLocal
              ? (Array.isArray(rc.sites) ? rc.sites : (existing.sites || []))
              : (Array.isArray(existing.sites) ? existing.sites : (rc.sites || [])))
          : [...(Array.isArray(rc.sites) ? rc.sites : []), ...(Array.isArray(existing.sites) ? existing.sites : [])]
      );

      // Respect newest record's material_rates so deletions/edits aren't overwritten,
      // and only merge arrays when timestamps are within 1s
      const existingRates = Array.isArray(existing.material_rates) ? existing.material_rates : [];
      const remoteRates = Array.isArray(rc.material_rates) ? rc.material_rates : [];
      const mergedRates =
        Math.abs(tRemote - tLocal) > 1000
          ? deduplicateMaterialRates(tRemote >= tLocal ? remoteRates : existingRates, mergedSites)
          : deduplicateMaterialRates([...existingRates, ...remoteRates], mergedSites);

      if (tRemote >= tLocal) {
        map.set(rc.id, {
          ...existing,
          ...rc,
          name: (rc.name || rc.business_name || existing.name || existing.business_name || '').trim(),
          business_name: (rc.business_name || rc.name || existing.business_name || existing.name || '').trim(),
          sites: mergedSites,
          material_rates: mergedRates,
        });
      } else {
        map.set(rc.id, {
          ...rc,
          ...existing,
          name: (existing.name || existing.business_name || rc.name || rc.business_name || '').trim(),
          business_name: (existing.business_name || existing.name || rc.business_name || rc.name || '').trim(),
          sites: mergedSites,
          material_rates: mergedRates,
        });
      }
    }
  });
  state.customers = Array.from(map.values()).sort(
    (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
  );
  saveState(state);
}

// ============================================================
// Products
// ============================================================

export function getProducts(search?: string): Product[] {
  let products = state.products.filter((p) => p.is_active);
  if (search) {
    const q = search.toLowerCase();
    products = products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.brand && p.brand.toLowerCase().includes(q)) ||
        (p.sku && p.sku.toLowerCase().includes(q))
    );
  }
  return products.sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );
}

export function getProduct(id: string): Product | undefined {
  return state.products.find((p) => p.id === id);
}

export function createProduct(data: Partial<Product>): Product {
  const now = new Date().toISOString();
  const product: Product = {
    id: generateId(),
    user_id: 'demo-user',
    name: '',
    brand: null,
    sku: null,
    colour_design: null,
    size_thickness: null,
    unit: 'sheets',
    default_rate: null,
    is_active: true,
    created_at: now,
    updated_at: now,
    ...data,
  } as Product;
  state.products.push(product);
  saveState(state);
  saveProductToFirebase(product).catch((err) =>
    console.warn('Firebase saveProduct sync:', err)
  );
  return product;
}

export function updateProduct(id: string, data: Partial<Product>): Product | null {
  const idx = state.products.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  state.products[idx] = {
    ...state.products[idx],
    ...data,
    updated_at: new Date().toISOString(),
  };
  saveState(state);
  saveProductToFirebase(state.products[idx]).catch((err) =>
    console.warn('Firebase updateProduct sync:', err)
  );
  return state.products[idx];
}

export function deleteProduct(id: string): boolean {
  const idx = state.products.findIndex((p) => p.id === id);
  if (idx === -1) return false;
  state.products[idx].is_active = false;
  saveState(state);
  deleteProductFromFirebase(id).catch((err) =>
    console.warn('Firebase deleteProduct sync:', err)
  );
  return true;
}

export function syncProductsFromFirebase(remoteProducts: Product[]): void {
  if (!remoteProducts || !Array.isArray(remoteProducts) || remoteProducts.length === 0) return;
  const map = new Map<string, Product>();
  state.products.forEach((p) => map.set(p.id, p));
  remoteProducts.forEach((rp) => {
    const existing = map.get(rp.id);
    if (!existing) {
      map.set(rp.id, rp);
    } else {
      const tLocal = new Date(existing.updated_at || existing.created_at || 0).getTime();
      const tRemote = new Date(rp.updated_at || rp.created_at || 0).getTime();
      if (tRemote >= tLocal) {
        map.set(rp.id, rp);
      }
    }
  });
  state.products = Array.from(map.values()).sort(
    (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
  );
  saveState(state);
}

// ============================================================
// Challans
// ============================================================

export function peekNextChallanNumber(targetDate?: Date | string): string {
  const profile = state.profile;
  const rawPrefix = profile?.challan_prefix || 'SH/';
  const cleanPrefix = rawPrefix.endsWith('/') ? rawPrefix : `${rawPrefix}/`;
  const d = targetDate ? new Date(targetDate) : new Date();
  const monthPadded = String(!isNaN(d.getTime()) ? d.getMonth() + 1 : new Date().getMonth() + 1).padStart(2, '0');

  let maxSeq = 0;
  const escapedPrefix = cleanPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const monthPattern = new RegExp(`^${escapedPrefix}${monthPadded}\\/(\\d+)$`, 'i');

  for (const c of state.challans) {
    if (c.challan_number && !c.is_deleted) {
      const m = c.challan_number.match(monthPattern);
      if (m && m[1]) {
        const num = parseInt(m[1], 10);
        if (!isNaN(num) && num > maxSeq) {
          maxSeq = num;
        }
      }
    }
  }

  let nextSeq = maxSeq + 1;
  while (
    state.challans.some(
      (c) => c.challan_number === generateChallanNumber(cleanPrefix, d, nextSeq) && !c.is_deleted
    )
  ) {
    nextSeq++;
  }

  return generateChallanNumber(cleanPrefix, d, nextSeq);
}

export function getNextChallanNumber(targetDate?: Date | string): string {
  const profile = state.profile;
  const rawPrefix = profile?.challan_prefix || 'SH/';
  const cleanPrefix = rawPrefix.endsWith('/') ? rawPrefix : `${rawPrefix}/`;
  const d = targetDate ? new Date(targetDate) : new Date();
  const monthPadded = String(!isNaN(d.getTime()) ? d.getMonth() + 1 : new Date().getMonth() + 1).padStart(2, '0');

  let maxSeq = 0;
  const escapedPrefix = cleanPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const monthPattern = new RegExp(`^${escapedPrefix}${monthPadded}\\/(\\d+)$`, 'i');

  for (const c of state.challans) {
    if (c.challan_number && !c.is_deleted) {
      const m = c.challan_number.match(monthPattern);
      if (m && m[1]) {
        const num = parseInt(m[1], 10);
        if (!isNaN(num) && num > maxSeq) {
          maxSeq = num;
        }
      }
    }
  }

  let nextSeq = maxSeq + 1;
  while (
    state.challans.some(
      (c) => c.challan_number === generateChallanNumber(cleanPrefix, d, nextSeq) && !c.is_deleted
    )
  ) {
    nextSeq++;
  }

  state.challanSequence = nextSeq;
  saveState(state);
  return generateChallanNumber(cleanPrefix, d, nextSeq);
}

export function peekNextPINumber(): string {
  const profile = state.profile;
  const prefix = profile?.pi_prefix || 'PI';
  const startMonth = profile?.financial_year_start_month || 4;
  const fy = getFinancialYear(new Date(), startMonth);

  let maxSeq = 0;
  const prefixFyPattern = new RegExp(`^${prefix}\\/${fy}\\/(\\d+)$`, 'i');

  for (const c of state.challans) {
    if (c.pi_number) {
      const m = c.pi_number.match(prefixFyPattern);
      if (m && m[1]) {
        const num = parseInt(m[1], 10);
        if (!isNaN(num) && num > maxSeq) {
          maxSeq = num;
        }
      }
    }
  }

  // Fallback: align with current challan sequence if no PI recorded yet
  if (maxSeq === 0 && state.challanSequence > 0) {
    maxSeq = state.challanSequence - 1;
  }

  let nextSeq = maxSeq + 1;
  while (state.challans.some((c) => c.pi_number === `${prefix}/${fy}/${String(nextSeq).padStart(4, '0')}` && !c.is_deleted)) {
    nextSeq++;
  }

  return `${prefix}/${fy}/${String(nextSeq).padStart(4, '0')}`;
}

export function getNextPINumber(): string {
  const profile = state.profile;
  const prefix = profile?.pi_prefix || 'PI';
  const startMonth = profile?.financial_year_start_month || 4;
  const fy = getFinancialYear(new Date(), startMonth);

  let maxSeq = 0;
  const prefixFyPattern = new RegExp(`^${prefix}\\/${fy}\\/(\\d+)$`, 'i');

  for (const c of state.challans) {
    if (c.pi_number) {
      const m = c.pi_number.match(prefixFyPattern);
      if (m && m[1]) {
        const num = parseInt(m[1], 10);
        if (!isNaN(num) && num > maxSeq) {
          maxSeq = num;
        }
      }
    }
  }

  if (maxSeq === 0 && state.challanSequence > 0) {
    maxSeq = state.challanSequence - 1;
  }

  let nextSeq = maxSeq + 1;
  while (state.challans.some((c) => c.pi_number === `${prefix}/${fy}/${String(nextSeq).padStart(4, '0')}` && !c.is_deleted)) {
    nextSeq++;
  }

  saveState(state);
  return `${prefix}/${fy}/${String(nextSeq).padStart(4, '0')}`;
}

export function getChallans(filters?: {
  search?: string;
  status?: ChallanStatus;
  shareStatus?: ShareStatus;
  fromDate?: string;
  toDate?: string;
  customerId?: string;
}): Challan[] {
  const source = Array.isArray(state?.challans) ? state.challans : [];
  let challans = source.filter((c) => c && c.status !== 'void' && !c.is_deleted);

  if (filters) {
    if (filters.search) {
      const q = filters.search.toLowerCase().trim();
      if (q) {
        challans = challans.filter(
          (c) =>
            (c.challan_number && c.challan_number.toLowerCase().includes(q)) ||
            (c.pi_number && c.pi_number.toLowerCase().includes(q)) ||
            (c.customer_name && c.customer_name.toLowerCase().includes(q)) ||
            (c.customer_phone && c.customer_phone.toLowerCase().includes(q)) ||
            (c.reference_number && c.reference_number.toLowerCase().includes(q)) ||
            (c.created_by && c.created_by.toLowerCase().includes(q)) ||
            (c.prepared_by && c.prepared_by.toLowerCase().includes(q)) ||
            (c.items &&
              Array.isArray(c.items) &&
              c.items.some(
                (it) => it && it.item_description && it.item_description.toLowerCase().includes(q)
              ))
        );
      }
    }
    if (filters.status) {
      challans = challans.filter((c) => c.status === filters.status);
    }
    if (filters.shareStatus) {
      challans = challans.filter((c) => c.share_status === filters.shareStatus);
    }
    if (filters.fromDate) {
      challans = challans.filter((c) => (c.challan_date || '') >= filters.fromDate!);
    }
    if (filters.toDate) {
      challans = challans.filter((c) => (c.challan_date || '') <= filters.toDate!);
    }
    if (filters.customerId) {
      challans = challans.filter((c) => c.customer_id === filters.customerId);
    }
  }

  // Ensure items are populated and sorted strictly in Challan Number sequence (highest sequence first)
  const safeItems = Array.isArray(state?.challanItems) ? state.challanItems : [];
  const hydrated = challans.map((c) => {
    if (!c.items || c.items.length === 0) {
      const items = safeItems
        .filter((i) => i && i.challan_id === c.id)
        .sort((a, b) => (a.serial_number || 0) - (b.serial_number || 0));
      if (items.length > 0) {
        return { ...c, items };
      }
    }
    return c;
  });
  return sortChallansByNumber(hydrated, 'desc');
}

export function getChallan(id: string): Challan | undefined {
  if (!id) return undefined;
  const challan = state.challans.find((c) => c.id === id || c.challan_number === id);
  if (challan) {
    const items = state.challanItems
      .filter((i) => i.challan_id === challan.id)
      .sort((a, b) => (a.serial_number || 0) - (b.serial_number || 0));
    return {
      ...challan,
      items: items.length > 0 ? items : challan.items || [],
    };
  }
  return undefined;
}

export function createChallan(
  data: Partial<Challan>,
  items: Partial<ChallanItem>[],
  skipRemoteSync = false
): Challan {
  const now = new Date().toISOString();
  const challanId = data.id || generateId();

  // Assign or validate unique challan number
  let challanNumber = data.challan_number;
  const isDuplicateNumber =
    challanNumber &&
    state.challans.some(
      (c) => c.challan_number === challanNumber && c.id !== challanId && !c.is_deleted
    );

  if (!challanNumber || isDuplicateNumber) {
    challanNumber = getNextChallanNumber();
  }

  // Assign or validate unique PI number (Proforma Invoice ID is distinct from Challan No)
  let piNumber = data.pi_number;
  if (!piNumber) {
    piNumber = getNextPINumber();
  }

  // Auto-assign staff PO number if not provided (e.g. PO VS 001 for Vrushank, PO BH 001 for Bhavin)
  let refNumber = data.reference_number?.trim() || null;
  if (!refNumber) {
    const creator = data.created_by || data.prepared_by || state.profile?.employees?.[0] || 'Neal';
    refNumber = getNextStaffPONumber(creator, state.challans);
  }

  // If a specific challan_number was provided, make sure state.challanSequence tracks it
  const prefix = state.profile?.challan_prefix || 'SH';
  const startMonth = state.profile?.financial_year_start_month || 4;
  const fy = getFinancialYear(new Date(), startMonth);
  const m = challanNumber.match(new RegExp(`^${prefix}\\/${fy}\\/(\\d+)$`, 'i'));
  if (m && m[1]) {
    const parsed = parseInt(m[1], 10);
    if (!isNaN(parsed) && parsed > state.challanSequence) {
      state.challanSequence = parsed;
    }
  }

  // Calculate totals
  let totalQuantity = 0;
  let totalAmount: number | null = null;

  const challanItems: ChallanItem[] = items.map((item, idx) => {
    const qty = Number(item.quantity) || 0;
    totalQuantity += qty;
    const rate = Number(item.rate) || 0;
    const discPct = Number(item.discount_percent) || 0;
    const discAmt =
      item.discount_amount != null && Number(item.discount_amount) > 0
        ? Number(item.discount_amount)
        : discPct > 0
        ? Math.round(((qty * rate * discPct) / 100) * 100) / 100
        : 0;
    const rawAmount = rate > 0 ? qty * rate : 0;
    const itemAmount = item.amount != null ? Number(item.amount) : rawAmount > 0 ? Math.max(0, rawAmount - discAmt) : null;
    if (itemAmount !== null) {
      totalAmount = (totalAmount || 0) + itemAmount;
    }

    const codeVal = (item as any).code || (item as any).item_code || item.product_id || null;
    return {
      id: item.id || generateId(),
      challan_id: challanId,
      serial_number: idx + 1,
      product_id: codeVal,
      code: codeVal,
      item_code: codeVal,
      item_description: item.item_description || '',
      brand: item.brand || null,
      colour_finish: item.colour_finish || null,
      room: (item as any).room ?? null,
      size: item.size || null,
      unit: item.unit || 'sheets',
      quantity: qty,
      rate: rate > 0 ? rate : null,
      discount_percent: discPct > 0 ? discPct : null,
      discount_amount: discAmt > 0 ? discAmt : null,
      amount: itemAmount,
      created_at: now,
    } as ChallanItem;
  });

  const transport = Number(data.transportation_charges) || 0;
  const loading = Number(data.loading_charges) || 0;
  const overallDiscPct = Number(data.discount_percent) || 0;
  const rawSubtotal = (totalAmount || 0) + transport + loading;
  const overallDiscAmt =
    data.discount_amount != null && Number(data.discount_amount) > 0
      ? Number(data.discount_amount)
      : overallDiscPct > 0
      ? Math.round(((rawSubtotal * overallDiscPct) / 100) * 100) / 100
      : 0;
  const subtotal = Math.max(0, rawSubtotal - overallDiscAmt);

  const applyGst = Boolean(data.apply_gst);
  const applyAdditional9 = Boolean(data.apply_additional_9);
  const cgst = applyGst && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const sgst = applyGst && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const additional9 = applyAdditional9 && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const finalTotal =
    data.total_amount !== undefined && data.total_amount !== null
      ? data.total_amount
      : subtotal > 0
      ? subtotal + cgst + sgst + additional9
      : null;

  const challan: Challan = {
    id: challanId,
    user_id: 'demo-user',
    challan_number: challanNumber,
    pi_number: piNumber,
    document_type: data.document_type || 'both',
    challan_date: data.challan_date || getTodayISO(),
    customer_id: data.customer_id || '',
    customer_name: data.customer_name || 'Walk-in Customer',
    customer_phone: data.customer_phone || '',
    customer_address: data.customer_address || '',
    customer_gstin: data.customer_gstin || null,
    delivery_address: data.delivery_address || data.customer_address || '',
    site_id: data.site_id || null,
    site_name: data.site_name || null,
    reference_number: refNumber,
    notes: data.notes || null,
    prepared_by: data.prepared_by || data.created_by || state.profile?.employees?.[0] || 'Neal',
    created_by: data.created_by || data.prepared_by || state.profile?.employees?.[0] || 'Neal',
    status: data.status || 'draft',
    delivery_status: data.delivery_status || 'pending',
    delivery_confirmed_at: data.delivery_confirmed_at || null,
    delivery_confirmed_by: data.delivery_confirmed_by || null,
    delivery_remarks: data.delivery_remarks || null,
    is_approved: data.is_approved || false,
    approved_by: data.approved_by || null,
    approved_at: data.approved_at || null,
    share_status: data.share_status || 'not_shared',
    total_quantity: totalQuantity,
    discount_percent: overallDiscPct > 0 ? overallDiscPct : null,
    discount_amount: overallDiscAmt > 0 ? overallDiscAmt : null,
    advance_payment: Number(data.advance_payment) > 0 ? Number(data.advance_payment) : null,
    source_quotation_id: data.source_quotation_id || null,
    subtotal_amount: subtotal > 0 ? subtotal : null,
    transportation_charges: transport > 0 ? transport : null,
    loading_charges: loading > 0 ? loading : null,
    apply_gst: applyGst,
    cgst_amount: cgst > 0 ? cgst : null,
    sgst_amount: sgst > 0 ? sgst : null,
    apply_additional_9: applyAdditional9,
    additional_9_amount: additional9 > 0 ? additional9 : null,
    total_amount: finalTotal,
    created_at: data.created_at || now,
    updated_at: now,
    items: challanItems,
  } as Challan;

  // Insert or update in state.challans
  const existingIdx = state.challans.findIndex((c) => c.id === challanId);
  if (existingIdx >= 0) {
    state.challans[existingIdx] = challan;
  } else {
    state.challans.push(challan);
  }

  // Update state.challanItems
  state.challanItems = state.challanItems.filter((i) => i.challan_id !== challanId);
  state.challanItems.push(...challanItems);

  // Log activity
  addActivityLog(challanId, 'created', `Challan ${challanNumber} created as ${data.status || 'draft'}`);

  saveState(state);
  if (!skipRemoteSync) {
    saveChallanToFirebase(challan).catch((err) =>
      console.warn('Firebase createChallan sync:', err)
    );
  }
  broadcastChallansUpdate(state.challans);

  // Auto-sync challan materials to customer's permanent agreed rates & ensure site is saved
  if (challan.customer_id) {
    autoSyncCustomerMaterialRates(
      challan.customer_id,
      challanItems.map((ci) => ({
        item_description: ci.item_description,
        brand: ci.brand,
        code: (ci as any).code || (ci as any).item_code || ci.product_id || null,
        product_id: ci.product_id,
        colour_finish: ci.colour_finish,
        size: ci.size,
        unit: ci.unit,
        rate: ci.rate != null ? ci.rate : undefined,
      })),
      challan.site_id,
      challan.site_name
    );

    if (challan.site_name && challan.site_name !== 'All Sites') {
      const custIdx = state.customers.findIndex((c) => c.id === challan.customer_id);
      if (custIdx !== -1) {
        const cust = state.customers[custIdx];
        const existingSites = Array.isArray(cust.sites) ? [...cust.sites] : [];
        const siteExists = existingSites.some(
          (s) =>
            (challan.site_id && s.id === challan.site_id) ||
            (s.site_name && s.site_name.toLowerCase() === challan.site_name!.toLowerCase())
        );
        if (!siteExists) {
          existingSites.push({
            id: challan.site_id || `site_${cust.id}_${Date.now()}`,
            customer_id: cust.id,
            site_name: challan.site_name,
            site_address: challan.delivery_address || cust.delivery_address || 'Thane (W)',
            is_active: true,
            created_at: new Date().toISOString(),
          });
          state.customers[custIdx] = {
            ...cust,
            sites: existingSites,
            updated_at: new Date().toISOString(),
          };
          saveState(state);
          saveCustomerToFirebase(state.customers[custIdx]).catch(() => {});
          serverPost('/api/customers', state.customers[custIdx]);
        }
      }
    }
  }

  return challan;
}

export function updateChallan(
  id: string,
  data: Partial<Challan>,
  items?: Partial<ChallanItem>[],
  skipServerSync = false
): Challan | null {
  const idx = state.challans.findIndex((c) => c.id === id);
  if (idx === -1) return null;
  const now = new Date().toISOString();

  if (items) {
    // Remove old items
    state.challanItems = state.challanItems.filter((i) => i.challan_id !== id);

    // Add new items
    let totalQuantity = 0;
    let totalAmount: number | null = null;

    const newItems: ChallanItem[] = items.map((item, i) => {
      const qty = Number(item.quantity) || 0;
      totalQuantity += qty;
      const rate = Number(item.rate) || 0;
      const discPct = Number(item.discount_percent) || 0;
      const discAmt =
        item.discount_amount != null && Number(item.discount_amount) > 0
          ? Number(item.discount_amount)
          : discPct > 0
          ? Math.round(((qty * rate * discPct) / 100) * 100) / 100
          : 0;
      const rawAmt = rate > 0 ? qty * rate : 0;
      const itemAmount = item.amount != null ? Number(item.amount) : rawAmt > 0 ? Math.max(0, rawAmt - discAmt) : null;
      if (itemAmount !== null) {
        totalAmount = (totalAmount || 0) + itemAmount;
      }
      const codeVal = (item as any).code || (item as any).item_code || item.product_id || null;
      return {
        id: generateId(),
        challan_id: id,
        serial_number: i + 1,
        product_id: codeVal,
        code: codeVal,
        item_code: codeVal,
        item_description: item.item_description || '',
        brand: item.brand || null,
        colour_finish: item.colour_finish || null,
        room: (item as any).room ?? null,
        size: item.size || null,
        unit: item.unit || 'sheets',
        quantity: qty,
        rate: rate > 0 ? rate : null,
        discount_percent: discPct > 0 ? discPct : null,
        discount_amount: discAmt > 0 ? discAmt : null,
        amount: itemAmount,
        created_at: now,
      } as ChallanItem;
    });

    const transport =
      data.transportation_charges !== undefined
        ? Number(data.transportation_charges) || 0
        : Number(state.challans[idx].transportation_charges) || 0;
    const loading =
      data.loading_charges !== undefined
        ? Number(data.loading_charges) || 0
        : Number(state.challans[idx].loading_charges) || 0;
    const overallDiscPct =
      data.discount_percent !== undefined
        ? Number(data.discount_percent) || 0
        : Number(state.challans[idx].discount_percent) || 0;

    const rawSubtotal = (totalAmount !== null ? totalAmount : 0) + transport + loading;
    const overallDiscAmt =
      data.discount_amount !== undefined && data.discount_amount !== null && Number(data.discount_amount) > 0
        ? Number(data.discount_amount)
        : overallDiscPct > 0
        ? Math.round(((rawSubtotal * overallDiscPct) / 100) * 100) / 100
        : 0;
    const subtotal = Math.max(0, rawSubtotal - overallDiscAmt);

    const applyGst =
      data.apply_gst !== undefined
        ? Boolean(data.apply_gst)
        : Boolean(state.challans[idx].apply_gst);
    const applyAdditional9 =
      data.apply_additional_9 !== undefined
        ? Boolean(data.apply_additional_9)
        : Boolean(state.challans[idx].apply_additional_9);

    const cgst = applyGst && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
    const sgst = applyGst && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
    const additional9 = applyAdditional9 && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
    const finalTotal =
      data.total_amount !== undefined && data.total_amount !== null
        ? data.total_amount
        : subtotal > 0
        ? subtotal + cgst + sgst + additional9
        : null;

    state.challanItems.push(...newItems);
    data.items = newItems;
    data.total_quantity = totalQuantity;
    data.discount_percent = overallDiscPct > 0 ? overallDiscPct : null;
    data.discount_amount = overallDiscAmt > 0 ? overallDiscAmt : null;
    if (data.advance_payment !== undefined) {
      data.advance_payment = Number(data.advance_payment) > 0 ? Number(data.advance_payment) : null;
    }
    data.subtotal_amount = subtotal > 0 ? subtotal : null;
    data.transportation_charges = transport > 0 ? transport : null;
    data.loading_charges = loading > 0 ? loading : null;
    data.apply_gst = applyGst;
    data.cgst_amount = cgst > 0 ? cgst : null;
    data.sgst_amount = sgst > 0 ? sgst : null;
    data.apply_additional_9 = applyAdditional9;
    data.additional_9_amount = additional9 > 0 ? additional9 : null;
    data.total_amount = finalTotal;
  }

  const prev = state.challans[idx];
  const diffs: string[] = [];
  if (data.total_amount != null && Number(prev.total_amount) !== Number(data.total_amount)) {
    diffs.push(
      `Grand Total changed from ₹${Number(prev.total_amount || 0).toLocaleString('en-IN')} to ₹${Number(data.total_amount).toLocaleString('en-IN')}`
    );
  }
  if (data.total_quantity != null && Number(prev.total_quantity) !== Number(data.total_quantity)) {
    diffs.push(`Total Quantity changed from ${prev.total_quantity} to ${data.total_quantity}`);
  }
  if (items && Array.isArray(items)) {
    const prevItems = state.challanItems.filter((it) => it.challan_id === id);
    items.forEach((newItem, i) => {
      const oldItem = prevItems[i] || prevItems.find((o) => o.item_description === newItem.item_description);
      if (oldItem) {
        if (newItem.rate != null && oldItem.rate !== newItem.rate) {
          diffs.push(`Item "${newItem.item_description || 'Item #' + (i + 1)}": Rate changed from ₹${oldItem.rate ?? 0} to ₹${newItem.rate}`);
        }
        if (newItem.quantity != null && oldItem.quantity !== newItem.quantity) {
          diffs.push(`Item "${newItem.item_description || 'Item #' + (i + 1)}": Qty changed from ${oldItem.quantity} to ${newItem.quantity}`);
        }
      } else {
        diffs.push(`Added item: "${newItem.item_description || 'Item #' + (i + 1)}" (Qty: ${newItem.quantity || 0}, Rate: ₹${newItem.rate || 0})`);
      }
    });
  }

  let revisionHistory = Array.isArray(prev.revision_history) ? [...prev.revision_history] : [];
  if (diffs.length > 0) {
    revisionHistory.push({
      timestamp: now,
      edited_by: 'Admin / Staff',
      reason: 'Challan modified with rate/item adjustments',
      changes: diffs,
      previous_total: prev.total_amount,
      new_total: data.total_amount,
    });
  }

  state.challans[idx] = {
    ...state.challans[idx],
    ...data,
    revision_history: revisionHistory,
    updated_at: now,
  };

  addActivityLog(id, 'updated', `Challan updated`);
  saveState(state);

  const updated = getChallan(id);
  if (updated && !skipServerSync) {
    saveChallanToFirebase(updated).catch((err) =>
      console.warn('Firebase updateChallan sync:', err)
    );
  }
  broadcastChallansUpdate(state.challans);

  return updated || null;
}

export function updateChallanStatus(
  id: string,
  status: ChallanStatus,
  meta?: { delivered_by?: string },
  skipServerSync = false
): Challan | null {
  const idx = state.challans.findIndex((c) => c.id === id);
  if (idx === -1) return null;
  const now = new Date().toISOString();
  state.challans[idx].status = status;
  if (status === 'delivered') {
    state.challans[idx].is_delivered = true;
    state.challans[idx].delivered_at = now;
    if (meta?.delivered_by) {
      state.challans[idx].delivered_by = meta.delivered_by;
    }
  } else if (status === 'approved') {
    state.challans[idx].is_approved = true;
    state.challans[idx].signed_copy_received = true;
    state.challans[idx].signed_copy_at = now;
    state.challans[idx].approved_at = now;
    state.challans[idx].is_delivered = true;
  }
  state.challans[idx].updated_at = now;
  addActivityLog(id, `status_changed`, `Status changed to ${status}`);
  saveState(state);
  const updated = getChallan(id);
  if (updated && !skipServerSync) {
    saveChallanToFirebase(updated).catch((err) =>
      console.warn('Firebase statusChallan sync:', err)
    );
  }
  broadcastChallansUpdate(state.challans);
  return state.challans[idx];
}

export function updateShareStatus(id: string, shareStatus: ShareStatus): Challan | null {
  const idx = state.challans.findIndex((c) => c.id === id);
  if (idx === -1) return null;
  state.challans[idx].share_status = shareStatus;
  state.challans[idx].updated_at = new Date().toISOString();
  addActivityLog(id, `share_${shareStatus}`, `Share status: ${shareStatus}`);
  saveState(state);
  const updated = getChallan(id);
  if (updated) {
    saveChallanToFirebase(updated).catch((err) =>
      console.warn('Firebase shareStatus sync:', err)
    );
  }
  broadcastChallansUpdate(state.challans);
  return state.challans[idx];
}

export function deleteChallan(id: string, skipRemoteSync = false): boolean {
  if (typeof window !== 'undefined') {
    try {
      const rawUser = localStorage.getItem('showhouse_current_user');
      const parsedUser = rawUser ? JSON.parse(rawUser) : null;
      if (parsedUser && parsedUser.role === 'employee') {
        return false;
      }
    } catch {}
  }
  const initialLen = state.challans.length;

  // Record strictly document UUID into persistent deleted identifiers set
  recordDeletedChallan(id);

  // Remove from in-memory state
  state.challans = state.challans.filter((c) => c.id !== id);
  state.challanItems = state.challanItems.filter((i) => i.challan_id !== id);
  state.activityLog = state.activityLog.filter((l) => l.challan_id !== id);
  saveState(state);

  if (!skipRemoteSync) {
    deleteChallanFromFirebase(id).catch((err) =>
      console.warn('Firebase deleteChallan sync:', err)
    );
  }
  broadcastChallansUpdate(state.challans);
  return state.challans.length < initialLen;
}

export function syncFromFirebase(firebaseChallans: Challan[], authoritativeServer = false): void {
  if (!firebaseChallans || !Array.isArray(firebaseChallans)) return;

  const deletedSet = getDeletedChallanIdentifiers();

  // Filter out any challans that have been deleted locally or marked is_deleted
  const activeRemote = firebaseChallans.filter(
    (c) => c && c.id && c.id !== 'all_challans' && !c.id.startsWith('all_') && !c.is_deleted && !deletedSet.has(c.id) && (c.challan_number || c.customer_name)
  );

  // If remote is empty and we have local challans, DO NOT wipe local challans!
  if (activeRemote.length === 0 && state.challans.length > 0) {
    return;
  }

  const remoteIdSet = new Set(activeRemote.map((rc) => rc.id));
  const nowMs = Date.now();

  // Merge local and remote safely
  const map = new Map<string, Challan>();

  let pendingSyncIds = new Set<string>();
  if (typeof window !== 'undefined') {
    try {
      const rawPending = localStorage.getItem('showhouse_pending_sync_challans');
      const parsedPending = rawPending ? JSON.parse(rawPending) : [];
      if (Array.isArray(parsedPending)) {
        pendingSyncIds = new Set(parsedPending.filter((id) => typeof id === 'string'));
      }
    } catch {}
  }

  // 1. Keep local non-deleted challans; NEVER drop unsynced pending challans or recently created local items
  state.challans.forEach((c) => {
    if (!c || !c.id || c.id === 'all_challans' || c.id.startsWith('all_') || c.is_deleted || deletedSet.has(c.id) || !(c.challan_number || c.customer_name)) {
      return;
    }
    if (authoritativeServer && activeRemote.length > 0 && !remoteIdSet.has(c.id) && !pendingSyncIds.has(c.id)) {
      const updatedMs = new Date(c.updated_at || c.created_at || 0).getTime();
      // Retain unconfirmed local records for 60 minutes before assuming stale device ghost
      if (nowMs - updatedMs > 3600000) {
        return;
      }
    }
    map.set(c.id, c);
  });

  // 2. Overlay remote challans (take newer if conflict)
  activeRemote.forEach((rc) => {
    const existing = map.get(rc.id);
    if (!existing) {
      map.set(rc.id, rc);
    } else {
      const tLocal = new Date(existing.updated_at || existing.created_at || 0).getTime();
      const tRemote = new Date(rc.updated_at || rc.created_at || 0).getTime();
      const localMissingItems = !Array.isArray(existing.items) || existing.items.length === 0;
      const remoteHasItems = Array.isArray(rc.items) && rc.items.length > 0;
      if (tRemote >= tLocal || (localMissingItems && remoteHasItems)) {
        const preservedItems =
          !remoteHasItems && !localMissingItems ? existing.items : rc.items;
        map.set(rc.id, preservedItems !== rc.items ? { ...rc, items: preservedItems } : rc);
      }
    }
  });

  const merged = Array.from(map.values()).filter(
    (c) => c && c.id && c.id !== 'all_challans' && !c.id.startsWith('all_') && !deletedSet.has(c.id) && (c.challan_number || c.customer_name)
  );
  state.challans = sortChallansByNumber(merged, 'desc');

  const allItems: ChallanItem[] = [];
  state.challans.forEach((fc) => {
    if (fc.items && Array.isArray(fc.items)) {
      allItems.push(...fc.items);
    }
  });
  if (allItems.length > 0) {
    state.challanItems = allItems;
  }

  // Update sequence to the maximum of existing challans
  const prefix = state.profile?.challan_prefix || 'SH';
  const startMonth = state.profile?.financial_year_start_month || 4;
  const fy = getFinancialYear(new Date(), startMonth);
  const prefixFyPattern = new RegExp(`^${prefix}\\/${fy}\\/(\\d+)$`, 'i');
  let maxSeq = state.challanSequence || 0;
  for (const c of state.challans) {
    if (c.challan_number) {
      const m = c.challan_number.match(prefixFyPattern);
      if (m && m[1]) {
        const num = parseInt(m[1], 10);
        if (!isNaN(num) && num > maxSeq) {
          maxSeq = num;
        }
      }
    }
  }
  state.challanSequence = maxSeq;

  saveState(state);
}

export function duplicateChallan(id: string): Challan | null {
  const original = getChallan(id);
  if (!original) return null;

  const items = (original.items || []).map((item) => ({
    product_id: item.product_id,
    item_description: item.item_description,
    brand: item.brand,
    colour_finish: item.colour_finish,
    size: item.size,
    unit: item.unit,
    quantity: item.quantity,
    rate: item.rate,
  }));

  return createChallan(
    {
      challan_date: getTodayISO(),
      customer_id: original.customer_id,
      customer_name: original.customer_name,
      customer_phone: original.customer_phone,
      customer_address: original.customer_address,
      customer_gstin: original.customer_gstin,
      delivery_address: original.delivery_address,
      reference_number: original.reference_number,
      notes: original.notes,
      prepared_by: original.prepared_by,
      status: 'draft',
    },
    items
  );
}

// ============================================================
// Activity Log
// ============================================================

function addActivityLog(challanId: string, action: string, details: string): void {
  state.activityLog.push({
    id: generateId(),
    challan_id: challanId,
    user_id: 'demo-user',
    action,
    details,
    created_at: new Date().toISOString(),
  });
}

export function getActivityLog(challanId: string): ChallanActivityLog[] {
  return state.activityLog
    .filter((l) => l.challan_id === challanId)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}

// ============================================================
// Dashboard Stats
// ============================================================

export function getDashboardStats(): DashboardStats {
  const today = getTodayISO();
  const [yrStr, moStr] = today.split('-');
  const yr = parseInt(yrStr, 10) || new Date().getFullYear();
  const mo = (parseInt(moStr, 10) || 1) - 1;
  const thisMonthStart = today.slice(0, 7); // YYYY-MM
  const prevDate = new Date(yr, mo - 1, 1);
  const prevMonthStart = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const thisMonthName = monthNames[mo];
  const lastMonthName = monthNames[prevDate.getMonth()];

  const activeChallans = state.challans.filter((c) => c.status !== 'void' && !c.is_deleted);

  return {
    totalChallans: activeChallans.length,
    challansToday: activeChallans.filter((c) => (c.challan_date || c.created_at || '').slice(0, 10) === today).length,
    challansThisMonth: activeChallans.filter((c) =>
      (c.challan_date || c.created_at || '').slice(0, 7) === thisMonthStart
    ).length,
    challansLastMonth: activeChallans.filter((c) =>
      (c.challan_date || c.created_at || '').slice(0, 7) === prevMonthStart
    ).length,
    thisMonthName,
    lastMonthName,
    recentChallans: [...activeChallans]
      .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
      .slice(0, 10),
  };
}

// ============================================================
// Seed Data
// ============================================================

export function seedDemoData(): void {
  if (typeof window !== 'undefined' && localStorage.getItem(DEMO_SEEDED_KEY)) {
    return; // Already seeded once, do not resurrect deleted demo challans
  }
  if (state.customers.length > 0) return; // Already seeded

  if (typeof window !== 'undefined') {
    localStorage.setItem(DEMO_SEEDED_KEY, 'true');
  }

  // Create demo profile
  saveProfile({
    business_name: 'SHOWHOUSE',
    tagline: 'Decor Studio',
    legal_name: 'Showhouse Concept & Design LLP',
    logo_url: '/logo-official.png',
    address: 'Vishram Baug, Near Makhmali Talao, LBS Marg, Thane (W) - 400602',
    phone: '+91 93248 69306 / 022 - 2538 7683',
    email: 'forshowhouse@gmail.com',
    gstin: '27ACMFS3838C1ZY',
    challan_prefix: 'SH',
    financial_year_start_month: 4,
    default_unit: 'sheets',
    footer_message: 'Thank you for choosing Showhouse Decor Studio!',
    show_rate_column: true,
    show_amount_column: true,
    show_signature_area: true,
    show_prepared_by: true,
  });

  // Create demo customers
  const c0 = createCustomer({
    business_name: 'Harshad Fadnis Sir',
    contact_person: 'Harshad Fadnis',
    phone: '9819098961',
    billing_address: '314, 3rd floor, Blue Nile Commercial Complex, Thane (W)',
    delivery_address: '314, 3rd floor, Blue Nile Commercial Complex, Thane (W)',
  });

  const c1 = createCustomer({
    business_name: 'Sharma Interiors',
    contact_person: 'Rajesh Sharma',
    phone: '9812345678',
    billing_address: 'Shop No. 45, Furniture Market\nSector 34, Chandigarh',
    delivery_address: 'Plot 22, Phase 7, Industrial Area, Mohali',
    gstin: '03AADCS5678F2ZP',
  });

  const c2 = createCustomer({
    business_name: 'Modern Kitchen Studio',
    contact_person: 'Priya Mehta',
    phone: '9988776655',
    billing_address: '201, Mall Road\nLudhiana, Punjab',
  });

  const c3 = createCustomer({
    business_name: 'Gupta Plywood & Laminates',
    contact_person: 'Amit Gupta',
    phone: '9123456789',
    billing_address: '78, Timber Market\nYamunanagar, Haryana',
    gstin: '06AADCG1234H1ZK',
  });

  const c4 = createCustomer({
    business_name: 'Taniya Arch',
    contact_person: 'Taniya Arch',
    phone: '9373728833',
    customer_type: 'architect',
    is_architect: true,
    architect_firm: 'Taniya Arch Studio',
    billing_address: '2508, Samnvay and Mitradham, Kopri, Thane (E)',
    delivery_address: '2508, Samnvay and Mitradham, Kopri, Thane (E)',
    created_by: 'vrushank',
    creator_name: 'Vrushank',
  });

  // Create demo products
  const p1 = createProduct({
    name: 'Century Laminates - Walnut Matte',
    brand: 'Century',
    sku: 'CEN-WM-001',
    colour_design: 'Walnut',
    size_thickness: '8x4 ft / 0.8mm',
    unit: 'sheets',
    default_rate: 1450,
  });

  const p2 = createProduct({
    name: 'Greenlam HPL - White Glossy',
    brand: 'Greenlam',
    sku: 'GL-WG-102',
    colour_design: 'White Glossy',
    size_thickness: '8x4 ft / 1mm',
    unit: 'sheets',
    default_rate: 1800,
  });

  const p3 = createProduct({
    name: 'Merino Laminates - Oak Texture',
    brand: 'Merino',
    sku: 'MER-OT-205',
    colour_design: 'Natural Oak',
    size_thickness: '8x4 ft / 0.8mm',
    unit: 'sheets',
    default_rate: 1350,
  });

  createProduct({
    name: 'Royale Touche - Marble Finish',
    brand: 'Royale Touche',
    sku: 'RT-MF-310',
    colour_design: 'Carrara Marble',
    size_thickness: '8x4 ft / 1mm',
    unit: 'sheets',
    default_rate: 2100,
  });

  createProduct({
    name: 'Sundek Acrylic Sheet',
    brand: 'Sundek',
    sku: 'SDK-AS-401',
    colour_design: 'Solid White',
    size_thickness: '8x4 ft / 1.5mm',
    unit: 'sheets',
    default_rate: 3200,
  });

  // Create demo challans
  createChallan(
    {
      challan_date: '2026-03-02',
      customer_id: c0.id,
      customer_name: c0.business_name,
      customer_phone: c0.phone,
      customer_address: c0.billing_address,
      delivery_address: c0.delivery_address,
      reference_number: '0120',
      notes: 'Confirm By Rushank',
      prepared_by: 'Rushank',
      status: 'final',
    },
    [
      {
        item_description: 'Vinyl flooring',
        unit: 'running ft',
        quantity: 250,
        rate: 58,
        amount: 16240,
      },
    ]
  );

  createChallan(
    {
      challan_date: '2026-10-20',
      customer_id: c1.id,
      customer_name: c1.business_name,
      customer_phone: c1.phone,
      customer_address: c1.billing_address,
      customer_gstin: c1.gstin,
      delivery_address: c1.delivery_address,
      notes: 'Handle with care. Delivery before 5 PM.',
      prepared_by: 'Rahul',
      status: 'final',
    },
    [
      {
        product_id: p1.id,
        item_description: p1.name,
        brand: p1.brand,
        unit: p1.unit,
        quantity: 25,
        rate: 1450,
        amount: 36250,
      },
      {
        product_id: p2.id,
        item_description: p2.name,
        brand: p2.brand,
        unit: p2.unit,
        quantity: 15,
        rate: 1800,
        amount: 27000,
      },
    ]
  );

  createChallan(
    {
      challan_date: '2026-10-19',
      customer_id: c2.id,
      customer_name: c2.business_name,
      customer_phone: c2.phone,
      customer_address: c2.billing_address,
      notes: 'Kitchen modular project delivery.',
      status: 'final',
      share_status: 'user_marked_sent',
    },
    [
      {
        product_id: p3.id,
        item_description: p3.name,
        brand: p3.brand,
        unit: p3.unit,
        quantity: 30,
        rate: 1350,
        amount: 40500,
      },
    ]
  );

  createChallan(
    {
      challan_date: '2026-10-20',
      customer_id: c3.id,
      customer_name: c3.business_name,
      customer_phone: c3.phone,
      customer_address: c3.billing_address,
      customer_gstin: c3.gstin,
      reference_number: 'PO-2026-112',
      status: 'draft',
    },
    [
      {
        item_description: 'Assorted Laminate Samples',
        unit: 'pieces',
        quantity: 50,
        rate: 120,
        amount: 6000,
      },
      {
        product_id: p1.id,
        item_description: p1.name,
        brand: p1.brand,
        unit: p1.unit,
        quantity: 10,
        rate: 1450,
        amount: 14500,
      },
    ]
  );

  saveState(state);
}

// ============================================================
// Customer challan history
// ============================================================
export function getCustomerChallans(customerId: string): Challan[] {
  return state.challans
    .filter((c) => c.customer_id === customerId && c.status !== 'void')
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}

// ============================================================
// Reset demo data
// ============================================================
export function importBackupData(parsed: {
  profile?: BusinessProfile;
  customers?: Customer[];
  products?: Product[];
  challans?: Challan[];
}): void {
  if (parsed.profile) {
    state.profile = parsed.profile;
    saveProfileToFirebase(parsed.profile).catch(() => {});
  }
  if (Array.isArray(parsed.customers) && parsed.customers.length > 0) {
    state.customers = parsed.customers;
  }
  if (Array.isArray(parsed.products) && parsed.products.length > 0) {
    state.products = parsed.products;
  }
  if (Array.isArray(parsed.challans) && parsed.challans.length > 0) {
    state.challans = parsed.challans;
    const allItems: ChallanItem[] = [];
    parsed.challans.forEach((c) => {
      if (c.items && Array.isArray(c.items)) {
        allItems.push(...c.items);
      }
      // Save each challan to the server database
      saveChallanToFirebase(c).catch(() => {});
    });
    state.challanItems = allItems;
  }
  state.isSetupComplete = true;
  saveState(state);
  broadcastChallansUpdate(state.challans);
}

// ============================================================
// Quotations (Pre-Challan Estimates)
// ============================================================

export function getQuotations(): Quotation[] {
  return (state.quotations || []).sort(
    (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
  );
}

export function getCustomerQuotations(customerId: string): Quotation[] {
  const cust = (state.customers || []).find(
    (c) => c.id === customerId || c.name?.toLowerCase() === customerId?.toLowerCase()
  );
  const cName = (cust?.name || cust?.business_name || '').trim().toLowerCase();
  const cidL = (customerId || '').trim().toLowerCase();
  const matches = (state.quotations || []).filter((q) => {
    const qCid = (q.customer_id || '').trim().toLowerCase();
    const qName = (q.customer_name || '').trim().toLowerCase();
    if (cidL && qCid === cidL) return true;
    if (cust?.id && qCid === cust.id.toLowerCase()) return true;
    if (cName && qName && (qName === cName || qName.includes(cName) || cName.includes(qName))) return true;
    return false;
  });

  // Fallback to profile-saved quotation references if full quotations array is still syncing
  if (cust && Array.isArray(cust.quotations) && cust.quotations.length > 0) {
    const seen = new Set(matches.map((m) => m.id));
    cust.quotations.forEach((pq) => {
      if (pq.id && !seen.has(pq.id)) {
        matches.push({
          id: pq.id,
          quotation_number: pq.quotation_number,
          quotation_date: pq.quotation_date,
          customer_id: cust.id,
          customer_name: cust.business_name || cust.name || '',
          customer_phone: cust.phone || '',
          customer_address: cust.billing_address || '',
          site_id: pq.site_id || null,
          site_name: pq.site_name || null,
          status: (pq.status as any) || 'draft',
          items: [],
          total_quantity: pq.total_quantity || 0,
          subtotal_amount: pq.total_amount || 0,
          total_amount: pq.total_amount || 0,
          created_at: pq.updated_at || pq.quotation_date,
          updated_at: pq.updated_at || pq.quotation_date,
        } as Quotation);
      }
    });
  }

  return matches.sort(
    (a, b) => new Date(b.created_at || b.quotation_date || 0).getTime() - new Date(a.created_at || a.quotation_date || 0).getTime()
  );
}

export function syncQuotations(list: Quotation[]): void {
  if (!Array.isArray(list)) return;
  if (!state.quotations) state.quotations = [];
  const map = new Map<string, Quotation>();
  state.quotations.forEach((q) => map.set(q.id, q));
  list.forEach((q) => {
    if (q && q.id) map.set(q.id, q);
  });
  state.quotations = Array.from(map.values()).sort(
    (a, b) => new Date(b.created_at || b.quotation_date || 0).getTime() - new Date(a.created_at || a.quotation_date || 0).getTime()
  );
  saveState(state);
}

export function getQuotation(id: string): Quotation | undefined {
  return (state.quotations || []).find((q) => q.id === id);
}

export function peekNextQuotationNumber(targetDate?: Date | string): string {
  const d = targetDate ? new Date(targetDate) : new Date();
  const monthPadded = String(!isNaN(d.getTime()) ? d.getMonth() + 1 : new Date().getMonth() + 1).padStart(2, '0');
  const quotes = state.quotations || [];
  let maxSeq = 0;
  const pattern = new RegExp(`^QT\\/${monthPadded}\\/(\\d+)$`, 'i');

  quotes.forEach((q) => {
    const m = q.quotation_number.match(pattern);
    if (m && m[1]) {
      const num = parseInt(m[1], 10);
      if (!isNaN(num) && num > maxSeq) maxSeq = num;
    }
  });

  return `QT/${monthPadded}/${String(maxSeq + 1).padStart(3, '0')}`;
}

function autoSyncCustomerMaterialRates(
  customerId: string,
  items: Array<{ item_description?: string; brand?: string | null; code?: string | null; item_code?: string | null; product_id?: string | null; rate?: number; colour_finish?: string | null }>,
  siteId?: string | null,
  siteName?: string | null
) {
  if (!customerId || !Array.isArray(items) || items.length === 0) return;
  const custIdx = state.customers.findIndex((c) => c.id === customerId);
  if (custIdx === -1) return;
  const cust = state.customers[custIdx];
  const existingRates = Array.isArray(cust.material_rates) ? [...cust.material_rates] : [];

  const rateMap = new Map<string, any>();
  const getRateKey = (mr: any) => {
    const sKey = normalizeSiteKey(mr.site_name || mr.site_id);
    const raw = (mr.particulars || mr.material || '').trim();
    const cleanParticulars = raw.replace(/^\s*\[\s*([^\]]+?)\s*\]\s*/, '').trim().toLowerCase();
    return `${sKey}::${cleanParticulars}`;
  };

  existingRates.forEach((mr) => {
    if (mr && (mr.particulars || mr.material || mr.rate)) {
      const key = getRateKey(mr);
      const prev = rateMap.get(key);
      const raw = (mr.particulars || mr.material || '').trim();
      const cleanParticulars = raw.replace(/^\s*\[\s*([^\]]+?)\s*\]\s*/, '').trim();
      let room = mr.room || 'General';
      const bracketMatch = raw.match(/^\s*\[\s*([^\]]+?)\s*\]\s*/);
      if (bracketMatch && room === 'General') {
        room = bracketMatch[1].trim();
      }

      if (prev) {
        const preferredRoom = (mr.room && mr.room !== 'General') ? mr.room : (prev.room && prev.room !== 'General') ? prev.room : room;
        rateMap.set(key, {
          ...prev,
          particulars: cleanParticulars || prev.particulars,
          material: cleanParticulars || prev.material,
          room: preferredRoom,
          code: mr.code || prev.code || '',
          company_name: mr.company_name || prev.company_name || 'Showhouse',
          rate: Number(mr.rate) || Number(prev.rate) || 0,
        });
      } else {
        rateMap.set(key, {
          ...mr,
          particulars: cleanParticulars || mr.particulars,
          material: cleanParticulars || mr.material,
          room: room,
        });
      }
    }
  });

  items.forEach((it) => {
    let rawDesc = (it.item_description || '').trim();
    if (!rawDesc) return;
    const rate = Number(it.rate) || 0;
    if (rate <= 0) return;

    let extractedRoom: string | null = null;
    const roomMatch = rawDesc.match(/^\s*\[\s*([^\]]+?)\s*\]\s*/);
    if (roomMatch) {
      extractedRoom = roomMatch[1].trim();
      rawDesc = rawDesc.replace(/^\s*\[\s*([^\]]+?)\s*\]\s*/, '').trim();
    }
    const desc = rawDesc;
    const brand = (it.brand || '').trim();
    const rawPid = (it.product_id || '').trim();
    const cleanPid = rawPid && !/^(prod_|p_|it_)/.test(rawPid) ? rawPid : '';
    const itemCode = (it.code || it.item_code || cleanPid || '').trim();
    const sId = siteId || null;
    const sName = siteName || null;
    const sKey = normalizeSiteKey(sName || sId);
    const resolvedRoom = extractedRoom || ((it.colour_finish && /^(?:living|bed|master|kitchen|bath|balcony|dining|foyer|lobby|passage|common|parents|guest|kids|study|pooja|dress|safety|ceiling|tv)/i.test(it.colour_finish.trim())) ? it.colour_finish.trim() : '') || 'General';
    const rKey = resolvedRoom.toLowerCase();
    const mKey = desc.toLowerCase();
    const key = `${sKey}::${rKey}::${mKey}`;

    const prev = rateMap.get(key);
    if (prev) {
      rateMap.set(key, {
        ...prev,
        particulars: desc,
        material: desc,
        company_name: brand || prev.company_name || 'Showhouse',
        rate: rate,
        room: (prev.room && prev.room !== 'General') ? prev.room : resolvedRoom,
        code: itemCode || prev.code || '',
        site_id: sId || prev.site_id,
        site_name: sName || prev.site_name,
      });
    } else {
      rateMap.set(key, {
        id: `mr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        site_id: sId,
        site_name: sName,
        material: desc,
        particulars: desc,
        room: resolvedRoom,
        code: itemCode,
        company_name: brand || 'Showhouse',
        rate: rate,
      });
    }
  });

  const updatedRates = deduplicateMaterialRates(Array.from(rateMap.values()), cust.sites);
  state.customers[custIdx] = {
    ...cust,
    material_rates: updatedRates,
    updated_at: new Date().toISOString(),
  };
  saveState(state);
  persistCustomerToServer(state.customers[custIdx], true).catch(() => {});
}

export function createQuotation(
  data: Partial<Quotation> & { skipServerSync?: boolean },
  items: Partial<QuotationItem>[]
): Quotation {
  const now = new Date().toISOString();
  const qId = generateId();
  const qNumber = data.quotation_number || peekNextQuotationNumber(data.quotation_date || now);

  const cleanItems: QuotationItem[] = (items || []).map((it, idx) => {
    const qty = Number(it.quantity) || 0;
    const rate = Number(it.rate) || 0;
    const codeVal = it.code || it.item_code || it.product_id || null;
    return {
      id: generateId(),
      quotation_id: qId,
      serial_number: idx + 1,
      item_description: it.item_description || '',
      code: codeVal,
      item_code: codeVal,
      product_id: codeVal,
      brand: it.brand || null,
      colour_finish: it.colour_finish || null,
      room: it.room ?? null,
      size: it.size || null,
      unit: it.unit || 'sheets',
      quantity: qty,
      rate: rate,
      amount: it.amount != null ? Number(it.amount) : qty * rate,
    };
  });

  const transportCharges = Number(data.transportation_charges) || 0;
  const selectionCharges = Number(data.selection_charges) || 0;
  const totalQty = cleanItems.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
  const itemsSubtotal = cleanItems.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);
  const grossSubtotal = itemsSubtotal + transportCharges + selectionCharges;

  const discountType: 'percent' | 'amount' = data.discount_type === 'amount' ? 'amount' : 'percent';
  const rawDiscValue = Number(data.discount_value) || 0;
  const rawDiscAmount = Number(data.discount_amount) || 0;
  let discountAmount = 0;
  let discountValue: number | null = null;
  if (rawDiscValue > 0 && grossSubtotal > 0) {
    discountValue = rawDiscValue;
    discountAmount =
      discountType === 'percent'
        ? Math.round(((grossSubtotal * rawDiscValue) / 100) * 100) / 100
        : Math.min(grossSubtotal, rawDiscValue);
  } else if (rawDiscAmount > 0 && grossSubtotal > 0) {
    discountAmount = Math.min(grossSubtotal, rawDiscAmount);
    discountValue = discountType === 'amount' ? discountAmount : null;
  }

  const subtotal = Math.max(0, Math.round((grossSubtotal - discountAmount) * 100) / 100);
  const applyGst = Boolean(data.apply_gst);
  const applyAdditional9 = Boolean(data.apply_additional_9);
  const cgst = applyGst && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const sgst = applyGst && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const additional9 = applyAdditional9 && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const total = Math.round((subtotal + cgst + sgst + additional9) * 100) / 100;

  const quotation: Quotation = {
    id: qId,
    quotation_number: qNumber,
    quotation_date: data.quotation_date || getTodayISO(),
    customer_id: data.customer_id || '',
    customer_name: data.customer_name || '',
    customer_phone: data.customer_phone || '',
    customer_address: data.customer_address || '',
    site_id: data.site_id || null,
    site_name: data.site_name || null,
    delivery_address: data.delivery_address || null,
    status: data.status || 'draft',
    items: cleanItems,
    total_quantity: totalQty,
    subtotal_amount: subtotal,
    transportation_charges: transportCharges,
    selection_charges: selectionCharges,
    discount_type: discountAmount > 0 ? discountType : null,
    discount_value: discountAmount > 0 ? discountValue : null,
    discount_amount: discountAmount > 0 ? discountAmount : null,
    advance_payment: Number(data.advance_payment) > 0 ? Number(data.advance_payment) : null,
    apply_gst: applyGst,
    cgst_amount: cgst,
    sgst_amount: sgst,
    apply_additional_9: applyAdditional9,
    additional_9_amount: additional9,
    total_amount: total,
    notes: data.notes || null,
    terms_conditions: data.terms_conditions || null,
    prepared_by: data.prepared_by || null,
    created_by: data.created_by || null,
    created_at: now,
    updated_at: now,
  };

  if (!state.quotations) state.quotations = [];
  state.quotations.unshift(quotation);

  // Save quotation reference onto customer's profile immediately as well
  if (quotation.customer_id || quotation.customer_name) {
    const custIdx = state.customers.findIndex(
      (c) =>
        (quotation.customer_id && c.id === quotation.customer_id) ||
        (quotation.customer_name &&
          (c.name?.trim().toLowerCase() === quotation.customer_name.trim().toLowerCase() ||
           c.business_name?.trim().toLowerCase() === quotation.customer_name.trim().toLowerCase()))
    );
    if (custIdx !== -1) {
      const cust = state.customers[custIdx];
      const existingProfileQuotes = Array.isArray(cust.quotations) ? [...cust.quotations] : [];
      const summary = {
        id: quotation.id,
        quotation_number: quotation.quotation_number,
        quotation_date: quotation.quotation_date,
        site_id: quotation.site_id || null,
        site_name: quotation.site_name || null,
        total_amount: Number(quotation.total_amount) || 0,
        total_quantity: Number(quotation.total_quantity) || 0,
        status: quotation.status || 'draft',
        updated_at: now,
      };
      const qPIdx = existingProfileQuotes.findIndex((pq) => pq.id === quotation.id);
      if (qPIdx >= 0) existingProfileQuotes[qPIdx] = summary;
      else existingProfileQuotes.unshift(summary);
      state.customers[custIdx] = {
        ...cust,
        quotations: existingProfileQuotes,
        updated_at: now,
      };
    }
  }
  saveState(state);

  // Auto-sync quoted materials to customer's permanent agreed material_rates & save site
  if (quotation.customer_id) {
    autoSyncCustomerMaterialRates(quotation.customer_id, cleanItems, quotation.site_id, quotation.site_name);

    if (quotation.site_name && quotation.site_name !== 'All Sites') {
      const custIdx = state.customers.findIndex((c) => c.id === quotation.customer_id);
      if (custIdx !== -1) {
        const cust = state.customers[custIdx];
        const existingSites = Array.isArray(cust.sites) ? [...cust.sites] : [];
        const siteExists = existingSites.some(
          (s) =>
            (quotation.site_id && s.id === quotation.site_id) ||
            (s.site_name && s.site_name.toLowerCase() === quotation.site_name!.toLowerCase())
        );
        if (!siteExists) {
          existingSites.push({
            id: quotation.site_id || `site_${cust.id}_${Date.now()}`,
            customer_id: cust.id,
            site_name: quotation.site_name,
            site_address: quotation.delivery_address || cust.delivery_address || 'Thane (W)',
            is_active: true,
            created_at: new Date().toISOString(),
          });
          state.customers[custIdx] = {
            ...cust,
            sites: existingSites,
            updated_at: new Date().toISOString(),
          };
          saveState(state);
          saveCustomerToFirebase(state.customers[custIdx]).catch(() => {});
          serverPost('/api/customers', state.customers[custIdx]);
        }
      }
    }
  }

  // Dual sync quotation to server API (unless caller handles awaited persistence directly)
  if (!data.skipServerSync) {
    serverPost('/api/quotations', quotation);
  }

  return quotation;
}

export function updateQuotation(
  id: string,
  data: Partial<Quotation> & { skipServerSync?: boolean },
  items?: Partial<QuotationItem>[]
): Quotation | null {
  if (!state.quotations) state.quotations = [];
  const idx = state.quotations.findIndex((q) => q.id === id);
  if (idx === -1) return null;

  const prev = state.quotations[idx];
  let cleanItems = prev.items;

  if (items && Array.isArray(items)) {
    cleanItems = items.map((it, i) => {
      const qty = Number(it.quantity) || 0;
      const rate = Number(it.rate) || 0;
      const codeVal = it.code || it.item_code || it.product_id || null;
      return {
        id: it.id || generateId(),
        quotation_id: id,
        serial_number: i + 1,
        item_description: it.item_description || '',
        code: codeVal,
        item_code: codeVal,
        product_id: codeVal,
        brand: it.brand || null,
        colour_finish: it.colour_finish || null,
        room: it.room ?? null,
        size: it.size || null,
        unit: it.unit || 'sheets',
        quantity: qty,
        rate: rate,
        amount: it.amount != null ? Number(it.amount) : qty * rate,
      };
    });
  }

  const transportCharges = Number(
    data.transportation_charges !== undefined ? data.transportation_charges : prev.transportation_charges
  ) || 0;
  const selectionCharges = Number(
    data.selection_charges !== undefined ? data.selection_charges : prev.selection_charges
  ) || 0;
  const totalQty = cleanItems.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
  const itemsSubtotal = cleanItems.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);
  const grossSubtotal = itemsSubtotal + transportCharges + selectionCharges;

  const discountType: 'percent' | 'amount' =
    data.discount_type !== undefined
      ? (data.discount_type === 'amount' ? 'amount' : 'percent')
      : (prev.discount_type === 'amount' ? 'amount' : 'percent');
  const rawDiscValue =
    data.discount_value !== undefined
      ? (Number(data.discount_value) || 0)
      : (Number(prev.discount_value) || 0);
  const rawDiscAmount =
    data.discount_amount !== undefined
      ? (Number(data.discount_amount) || 0)
      : (Number(prev.discount_amount) || 0);
  let discountAmount = 0;
  let discountValue: number | null = null;
  if (rawDiscValue > 0 && grossSubtotal > 0) {
    discountValue = rawDiscValue;
    discountAmount =
      discountType === 'percent'
        ? Math.round(((grossSubtotal * rawDiscValue) / 100) * 100) / 100
        : Math.min(grossSubtotal, rawDiscValue);
  } else if (rawDiscAmount > 0 && grossSubtotal > 0 && data.discount_amount !== null) {
    discountAmount = Math.min(grossSubtotal, rawDiscAmount);
    discountValue = discountType === 'amount' ? discountAmount : null;
  }

  const subtotal = Math.max(0, Math.round((grossSubtotal - discountAmount) * 100) / 100);
  const applyGst = data.apply_gst !== undefined ? Boolean(data.apply_gst) : Boolean(prev.apply_gst);
  const applyAdditional9 =
    data.apply_additional_9 !== undefined
      ? Boolean(data.apply_additional_9)
      : Boolean(prev.apply_additional_9);
  const cgst = applyGst && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const sgst = applyGst && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const additional9 = applyAdditional9 && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const total = Math.round((subtotal + cgst + sgst + additional9) * 100) / 100;

  state.quotations[idx] = {
    ...prev,
    ...data,
    transportation_charges: transportCharges,
    selection_charges: selectionCharges,
    discount_type: discountAmount > 0 ? discountType : null,
    discount_value: discountAmount > 0 ? discountValue : null,
    discount_amount: discountAmount > 0 ? discountAmount : null,
    advance_payment:
      data.advance_payment !== undefined
        ? (Number(data.advance_payment) > 0 ? Number(data.advance_payment) : null)
        : (Number(prev.advance_payment) > 0 ? Number(prev.advance_payment) : null),
    items: cleanItems,
    total_quantity: totalQty,
    subtotal_amount: subtotal,
    apply_gst: applyGst,
    cgst_amount: cgst,
    sgst_amount: sgst,
    apply_additional_9: applyAdditional9,
    additional_9_amount: additional9,
    total_amount: total,
    updated_at: new Date().toISOString(),
  };

  saveState(state);

  const updatedQ = state.quotations[idx];
  if (updatedQ.customer_id) {
    autoSyncCustomerMaterialRates(updatedQ.customer_id, cleanItems, updatedQ.site_id, updatedQ.site_name);

    if (updatedQ.site_name && updatedQ.site_name !== 'All Sites') {
      const custIdx = state.customers.findIndex((c) => c.id === updatedQ.customer_id);
      if (custIdx !== -1) {
        const cust = state.customers[custIdx];
        const existingSites = Array.isArray(cust.sites) ? [...cust.sites] : [];
        const siteExists = existingSites.some(
          (s) =>
            (updatedQ.site_id && s.id === updatedQ.site_id) ||
            (s.site_name && s.site_name.toLowerCase() === updatedQ.site_name!.toLowerCase())
        );
        if (!siteExists) {
          existingSites.push({
            id: updatedQ.site_id || `site_${cust.id}_${Date.now()}`,
            customer_id: cust.id,
            site_name: updatedQ.site_name,
            site_address: updatedQ.delivery_address || cust.delivery_address || 'Thane (W)',
            is_active: true,
            created_at: new Date().toISOString(),
          });
          state.customers[custIdx] = {
            ...cust,
            sites: existingSites,
            updated_at: new Date().toISOString(),
          };
          saveState(state);
          saveCustomerToFirebase(state.customers[custIdx]).catch(() => {});
          serverPost('/api/customers', state.customers[custIdx]);
        }
      }
    }
  }

  // Update quotation summary on customer's profile as well
  if (updatedQ.customer_id || updatedQ.customer_name) {
    const cIdx = state.customers.findIndex(
      (c) =>
        (updatedQ.customer_id && c.id === updatedQ.customer_id) ||
        (updatedQ.customer_name &&
          (c.name?.trim().toLowerCase() === updatedQ.customer_name.trim().toLowerCase() ||
           c.business_name?.trim().toLowerCase() === updatedQ.customer_name.trim().toLowerCase()))
    );
    if (cIdx !== -1) {
      const cust = state.customers[cIdx];
      const existingProfileQuotes = Array.isArray(cust.quotations) ? [...cust.quotations] : [];
      const summary = {
        id: updatedQ.id,
        quotation_number: updatedQ.quotation_number,
        quotation_date: updatedQ.quotation_date,
        site_id: updatedQ.site_id || null,
        site_name: updatedQ.site_name || null,
        total_amount: Number(updatedQ.total_amount) || 0,
        total_quantity: Number(updatedQ.total_quantity) || 0,
        status: updatedQ.status || 'draft',
        updated_at: updatedQ.updated_at || new Date().toISOString(),
      };
      const qPIdx = existingProfileQuotes.findIndex((pq) => pq.id === updatedQ.id);
      if (qPIdx >= 0) existingProfileQuotes[qPIdx] = summary;
      else existingProfileQuotes.unshift(summary);
      state.customers[cIdx] = {
        ...cust,
        quotations: existingProfileQuotes,
        updated_at: new Date().toISOString(),
      };
      saveState(state);
    }
  }

  if (!data.skipServerSync) {
    serverPost('/api/quotations', updatedQ);
  }

  return state.quotations[idx];
}

export function deleteQuotation(id: string): boolean {
  if (!state.quotations) return false;
  const initialLen = state.quotations.length;
  const target = state.quotations.find((q) => q.id === id);
  state.quotations = state.quotations.filter((q) => q.id !== id);
  if (target?.customer_id) {
    const cIdx = state.customers.findIndex((c) => c.id === target.customer_id);
    if (cIdx !== -1 && Array.isArray(state.customers[cIdx].quotations)) {
      state.customers[cIdx] = {
        ...state.customers[cIdx],
        quotations: state.customers[cIdx].quotations!.filter((pq) => pq.id !== id),
      };
    }
  }
  saveState(state);
  return state.quotations.length < initialLen;
}

export function clearAllData(): void {
  state = getDefaultState();
  saveState(state);
}
