'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { usePathname } from 'next/navigation';
import { BusinessProfile, Customer, Product, Challan, ChallanItem, DashboardStats, ChallanStatus, ShareStatus, ChallanActivityLog, AuthUser, Quotation, QuotationItem } from '@/types';
import * as store from '@/lib/demo-store';
import { getCurrentUser } from '@/lib/auth';
import { getNextStaffPONumber as calcNextStaffPONumber } from '@/lib/po-sequence';
import { recordNavigationVisit } from '@/lib/utils';

interface AppContextType {
  // State
  isLoading: boolean;
  isCloudReady: boolean;
  isSetupComplete: boolean;
  profile: BusinessProfile | null;
  customers: Customer[];
  products: Product[];
  currentUser: AuthUser | null;
  isAdmin: boolean;
  isEmployee: boolean;

  // Profile
  saveProfile: (data: Partial<BusinessProfile>) => BusinessProfile;

  // Customers
  refreshCustomers: (search?: string) => void;
  getCustomer: (id: string) => Customer | undefined;
  createCustomer: (data: Partial<Customer> & { skipServerSync?: boolean }) => Customer;
  updateCustomer: (id: string, data: Partial<Customer> & { replace_material_rates?: boolean; replace_sites?: boolean; skipServerSync?: boolean }) => Customer | null;
  deleteCustomer: (id: string) => boolean;
  getCustomerChallans: (customerId: string) => Challan[];

  // Quotations
  quotations: Quotation[];
  getQuotations: () => Quotation[];
  getCustomerQuotations: (customerId: string) => Quotation[];
  getQuotation: (id: string) => Quotation | undefined;
  peekNextQuotationNumber: (targetDate?: Date | string) => string;
  createQuotation: (data: Partial<Quotation> & { skipServerSync?: boolean }, items: Partial<QuotationItem>[]) => Quotation;
  updateQuotation: (id: string, data: Partial<Quotation> & { skipServerSync?: boolean }, items?: Partial<QuotationItem>[]) => Quotation | null;
  deleteQuotation: (id: string) => boolean;

  // Products
  refreshProducts: (search?: string) => void;
  getProduct: (id: string) => Product | undefined;
  createProduct: (data: Partial<Product>) => Product;
  updateProduct: (id: string, data: Partial<Product>) => Product | null;
  deleteProduct: (id: string) => boolean;

  // Challans
  challans: Challan[];
  dataVersion: number;
  peekNextChallanNumber: () => string;
  getNextChallanNumber: () => string;
  peekNextPINumber: () => string;
  getNextPINumber: () => string;
  getNextStaffPONumber: (staffName: string) => string;
  getChallans: (filters?: {
    search?: string;
    status?: ChallanStatus;
    shareStatus?: ShareStatus;
    fromDate?: string;
    toDate?: string;
    customerId?: string;
  }) => Challan[];
  getChallan: (id: string) => Challan | undefined;
  createChallan: (data: Partial<Challan>, items: Partial<ChallanItem>[]) => Promise<Challan>;
  updateChallan: (id: string, data: Partial<Challan> & { skipServerSync?: boolean }, items?: Partial<ChallanItem>[]) => Promise<Challan | null>;
  deleteChallan: (id: string) => Promise<boolean>;
  updateChallanStatus: (id: string, status: ChallanStatus, meta?: { delivered_by?: string }) => Promise<Challan | null>;
  updateShareStatus: (id: string, status: ShareStatus) => Promise<Challan | null>;
  duplicateChallan: (id: string) => Promise<Challan | null>;
  getActivityLog: (challanId: string) => ChallanActivityLog[];

  // Dashboard
  getDashboardStats: () => DashboardStats;

  // Real-time Cloud Sync & PWA Refresh
  reloadAllData: (options?: { force?: boolean; minStaleMs?: number }) => Promise<void>;

  // Toast
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  toast: { message: string; type: string } | null;
}

const AppContext = createContext<AppContextType | null>(null);

function computeCollectionFingerprint(items: any[]): string {
  if (!Array.isArray(items) || items.length === 0) return '0';
  let maxTs = '';
  let sum = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it) continue;
    const ts = String(it.updated_at || it.created_at || '');
    if (ts > maxTs) maxTs = ts;
    sum += Number(it.total_amount ?? it.opening_balance ?? it.amount ?? it.rate ?? 0) || 0;
    sum += String(it.status || it.name || '').length;
  }
  const firstId = String(items[0]?.id || '');
  const lastId = String(items[items.length - 1]?.id || '');
  return `${items.length}|${firstId}|${lastId}|${maxTs}|${Math.round(sum * 100)}`;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [isLoading, setIsLoading] = useState(true);
  const [isCloudReady, setIsCloudReady] = useState(false);
  const [isSetupComplete, setIsSetupComplete] = useState(false);
  const [profile, setProfile] = useState<BusinessProfile | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [challans, setChallans] = useState<Challan[]>([]);
  const [quotations, setQuotations] = useState<Quotation[]>([]);
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const lastReloadAtRef = React.useRef<number>(0);
  const lastQuotesFetchRef = React.useRef<number>(0);
  const lastEmployeesFetchRef = React.useRef<number>(0);
  const isReloadingRef = React.useRef<boolean>(false);
  const fingerprintsRef = React.useRef<{
    challans: string;
    customers: string;
    products: string;
    quotations: string;
    profile: string;
  }>({
    challans: '',
    customers: '',
    products: '',
    quotations: '',
    profile: '',
  });

  const pathname = usePathname();

  useEffect(() => {
    setCurrentUser(getCurrentUser());
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined' && pathname) {
      recordNavigationVisit(pathname + (window.location.search || ''));
    }
  }, [pathname]);

  useEffect(() => {
    store.initDemoStore();

    const initProfile = store.getProfile();
    const initCustomers = store.getCustomers();
    const initProducts = store.getProducts();
    const initChallans = store.getChallans();
    const initQuotations = store.getQuotations();

    setProfile(initProfile);
    setIsSetupComplete(store.isSetupComplete());
    setCustomers(initCustomers);
    setProducts(initProducts);
    setChallans(initChallans);
    setQuotations(initQuotations);
    fingerprintsRef.current = {
      challans: computeCollectionFingerprint(initChallans),
      customers: computeCollectionFingerprint(initCustomers),
      products: computeCollectionFingerprint(initProducts),
      quotations: computeCollectionFingerprint(initQuotations),
      profile: initProfile ? JSON.stringify(initProfile) : '',
    };
    setIsLoading(false);

    // Single batched initial cloud sync so dashboard & pages don't flash 4 times in a row
    let isMounted = true;
    lastReloadAtRef.current = Date.now();
    (async () => {
      try {
        const [{ fetchChallansFromServerSynced, flushPendingSyncChallans, fetchCustomersFromServer, saveChallanToFirebase }, { getClientAuthToken }] =
          await Promise.all([import('@/lib/firebase-service'), import('@/lib/auth')]);

        await flushPendingSyncChallans(
          (id) => store.getChallans().find((c) => c.id === id),
          (resolved) => {
            store.updateChallan(
              resolved.id,
              {
                challan_number: resolved.challan_number,
                pi_number: resolved.pi_number,
                updated_at: resolved.updated_at,
              },
              undefined,
              true
            );
          }
        ).catch(() => {});

        const token = getClientAuthToken();
        if (!token && !getCurrentUser()) return;
        const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

        let needEmployees = true;
        if (typeof window !== 'undefined' && !window.location.pathname.includes('/settings')) {
          try {
            const cachedEmp = localStorage.getItem('showhouse_employee_cache');
            const cachedAt = Number(localStorage.getItem('showhouse_employee_cache_at') || 0);
            if (cachedEmp && Date.now() - cachedAt < 900000) {
              needEmployees = false;
              lastEmployeesFetchRef.current = cachedAt;
            }
          } catch {}
        }

        const [serverResult, remoteCustServer, quotesRes, empRes, settingsRes] = await Promise.all([
          fetchChallansFromServerSynced().catch(() => ({ challans: [], cloudSynced: false })),
          fetchCustomersFromServer().catch(() => []),
          fetch('/api/quotations', { headers, cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
          needEmployees
            ? fetch('/api/employees', { headers, cache: 'no-store' })
                .then((r) => (r.ok ? r.json() : null))
                .catch(() => null)
            : Promise.resolve(null),
          fetch(`/api/settings?_t=${Date.now()}`, { headers, cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
        ]);

        if (!isMounted) return;
        let anyChanged = false;

        // Auto-push any recent local challan created/updated offline on this device that isn't on server yet
        if (serverResult.cloudSynced && serverResult.challans.length > 0) {
          const serverMap = new Map<string, Challan>();
          serverResult.challans.forEach((sc) => {
            if (sc?.id) serverMap.set(sc.id, sc);
          });
          let deletedSet = new Set<string>();
          try {
            const rawDel = localStorage.getItem('showhouse_deleted_challans');
            const arr = rawDel ? JSON.parse(rawDel) : [];
            if (Array.isArray(arr)) deletedSet = new Set(arr.map(String));
          } catch {}
          const localOnlyOrNewer = store.getChallans().filter((lc) => {
            if (!lc?.id || lc.is_deleted || deletedSet.has(lc.id) || lc.status === 'void') return false;
            const sc = serverMap.get(lc.id);
            if (!sc) {
              const ageMs = Date.now() - new Date(lc.created_at || lc.challan_date || 0).getTime();
              return ageMs < 14 * 24 * 60 * 60 * 1000;
            }
            const curUser = getCurrentUser();
            const serverLocked =
              Boolean(sc.is_approved) ||
              sc.status === 'approved' ||
              sc.status === 'delivered' ||
              sc.status === 'final';
            if (curUser?.role === 'employee' && serverLocked) {
              return false;
            }
            const tLocal = new Date(lc.updated_at || lc.created_at || 0).getTime();
            const tServer = new Date(sc.updated_at || sc.created_at || 0).getTime();
            return tLocal > tServer + 2000;
          });
          for (const itemToPush of localOnlyOrNewer.slice(0, 10)) {
            await saveChallanToFirebase(itemToPush).catch(() => null);
          }
        }

        if (serverResult.challans.length > 0) {
          store.syncFromFirebase(serverResult.challans, Boolean(serverResult.cloudSynced));
          const nextCh = [...store.getChallans()];
          const nextFp = computeCollectionFingerprint(nextCh);
          if (nextFp !== fingerprintsRef.current.challans) {
            fingerprintsRef.current.challans = nextFp;
            setChallans(nextCh);
            anyChanged = true;
          }
        }
        if (!serverResult.cloudSynced && typeof window !== 'undefined') {
          setTimeout(() => {
            if (isMounted) window.dispatchEvent(new Event('app-reload-data'));
          }, 15000);
        }

        if (remoteCustServer.length > 0) {
          store.syncCustomersFromFirebase(remoteCustServer);
          const nextCust = store.getCustomers();
          const nextFp = computeCollectionFingerprint(nextCust);
          if (nextFp !== fingerprintsRef.current.customers) {
            fingerprintsRef.current.customers = nextFp;
            setCustomers(nextCust);
            anyChanged = true;
          }
        }

        if (quotesRes && quotesRes.success && Array.isArray(quotesRes.quotations)) {
          lastQuotesFetchRef.current = Date.now();
          store.syncQuotations(quotesRes.quotations);
          const nextQ = [...store.getQuotations()];
          const nextFp = computeCollectionFingerprint(nextQ);
          if (nextFp !== fingerprintsRef.current.quotations) {
            fingerprintsRef.current.quotations = nextFp;
            setQuotations(nextQ);
            anyChanged = true;
          }
        }

        if (empRes && empRes.success && Array.isArray(empRes.employees) && typeof window !== 'undefined') {
          lastEmployeesFetchRef.current = Date.now();
          localStorage.setItem('showhouse_employee_cache', JSON.stringify(empRes.employees));
          localStorage.setItem('showhouse_employee_cache_at', String(Date.now()));
        }

        if (settingsRes && settingsRes.success && settingsRes.profile) {
          const syncedProf = store.saveProfile(settingsRes.profile, true);
          const nextFp = syncedProf ? JSON.stringify(syncedProf) : '';
          if (nextFp !== fingerprintsRef.current.profile) {
            fingerprintsRef.current.profile = nextFp;
            setProfile(syncedProf);
            anyChanged = true;
          }
        }

        lastReloadAtRef.current = Date.now();
        if (anyChanged) {
          setDataVersion((v) => v + 1);
        }
      } catch (err) {
        console.warn('Initial cloud sync note:', err);
      } finally {
        if (isMounted) {
          setIsCloudReady(true);
        }
      }
    })();

    // Fetch products & profile (only update React state if fingerprint actually changed)
    let unsubProducts: (() => void) | null = null;
    let unsubProfile: (() => void) | null = null;
    import('@/lib/firebase-service')
      .then(({ fetchProductsFromFirebase, subscribeToProducts, fetchProfileFromFirebase, subscribeToProfile }) => {
        fetchProductsFromFirebase().then((remoteProducts) => {
          if (!isMounted || !remoteProducts?.length) return;
          store.syncProductsFromFirebase(remoteProducts);
          const nextP = store.getProducts();
          const nextFp = computeCollectionFingerprint(nextP);
          if (nextFp !== fingerprintsRef.current.products) {
            fingerprintsRef.current.products = nextFp;
            setProducts(nextP);
          }
        });
        unsubProducts = subscribeToProducts((remoteProducts) => {
          if (!isMounted || !remoteProducts?.length) return;
          store.syncProductsFromFirebase(remoteProducts);
          const nextP = store.getProducts();
          const nextFp = computeCollectionFingerprint(nextP);
          if (nextFp !== fingerprintsRef.current.products) {
            fingerprintsRef.current.products = nextFp;
            setProducts(nextP);
          }
        });

        fetchProfileFromFirebase().then((remoteProfile) => {
          if (!isMounted || !remoteProfile) return;
          store.syncProfile(remoteProfile);
          const nextProf = store.getProfile();
          const nextFp = nextProf ? JSON.stringify(nextProf) : '';
          if (nextFp !== fingerprintsRef.current.profile) {
            fingerprintsRef.current.profile = nextFp;
            setProfile(nextProf);
          }
        });
        unsubProfile = subscribeToProfile((remoteProfile) => {
          if (!isMounted || !remoteProfile) return;
          store.syncProfile(remoteProfile);
          const nextProf = store.getProfile();
          const nextFp = nextProf ? JSON.stringify(nextProf) : '';
          if (nextFp !== fingerprintsRef.current.profile) {
            fingerprintsRef.current.profile = nextFp;
            setProfile(nextProf);
          }
        });
      })
      .catch(() => {});

    return () => {
      isMounted = false;
      if (unsubProducts) unsubProducts();
      if (unsubProfile) unsubProfile();
    };
  }, []);

  const reloadAllData = useCallback(async (options?: { force?: boolean; minStaleMs?: number }) => {
    if (isReloadingRef.current) return;
    const now = Date.now();
    if (!options?.force && options?.minStaleMs && now - lastReloadAtRef.current < options.minStaleMs) {
      return;
    }
    isReloadingRef.current = true;
    lastReloadAtRef.current = now;
    try {
      const {
        fetchChallansFromServerSynced,
        flushPendingSyncChallans,
        fetchCustomersFromServer,
        fetchQuotationsFromServer,
      } = await import('@/lib/firebase-service');

      await flushPendingSyncChallans(
        (id) => store.getChallans().find((c) => c.id === id),
        (resolved) => {
          store.updateChallan(
            resolved.id,
            {
              challan_number: resolved.challan_number,
              pi_number: resolved.pi_number,
              updated_at: resolved.updated_at,
            },
            undefined,
            true
          );
        }
      ).catch(() => {});

      const onQuotationsPage =
        typeof window !== 'undefined' && window.location.pathname.includes('/quotations');
      const shouldFetchQuotes =
        Boolean(options?.force) ||
        onQuotationsPage ||
        now - lastQuotesFetchRef.current >= 600000;

      const { getClientAuthToken } = await import('@/lib/auth');
      const authTok = getClientAuthToken();
      if (!authTok && !getCurrentUser()) return;
      const authHeaders: Record<string, string> = authTok ? { Authorization: `Bearer ${authTok}` } : {};

      const [serverResult, serverCust, serverQuotes, settingsRes] = await Promise.all([
        fetchChallansFromServerSynced().catch(() => ({ challans: [], cloudSynced: false })),
        fetchCustomersFromServer().catch(() => []),
        shouldFetchQuotes ? fetchQuotationsFromServer().catch(() => []) : Promise.resolve([]),
        fetch(`/api/settings?_t=${Date.now()}`, { headers: authHeaders, cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      if (shouldFetchQuotes) {
        lastQuotesFetchRef.current = Date.now();
      }

      let anyChanged = false;

      if (serverResult.challans.length > 0) {
        store.syncFromFirebase(serverResult.challans, Boolean(serverResult.cloudSynced));
        const nextCh = [...store.getChallans()];
        const nextFp = computeCollectionFingerprint(nextCh);
        if (nextFp !== fingerprintsRef.current.challans) {
          fingerprintsRef.current.challans = nextFp;
          setChallans(nextCh);
          anyChanged = true;
        }
      }

      if (serverCust.length > 0) {
        store.syncCustomersFromFirebase(serverCust);
        const nextCust = store.getCustomers();
        const nextFp = computeCollectionFingerprint(nextCust);
        if (nextFp !== fingerprintsRef.current.customers) {
          fingerprintsRef.current.customers = nextFp;
          setCustomers(nextCust);
          anyChanged = true;
        }
      }

      if (serverQuotes && serverQuotes.length > 0) {
        store.syncQuotations(serverQuotes);
        const nextQ = [...store.getQuotations()];
        const nextFp = computeCollectionFingerprint(nextQ);
        if (nextFp !== fingerprintsRef.current.quotations) {
          fingerprintsRef.current.quotations = nextFp;
          setQuotations(nextQ);
          anyChanged = true;
        }
      }

      if (settingsRes && settingsRes.success && settingsRes.profile) {
        const syncedProf = store.saveProfile(settingsRes.profile, true);
        const nextFp = syncedProf ? JSON.stringify(syncedProf) : '';
        if (nextFp !== fingerprintsRef.current.profile) {
          fingerprintsRef.current.profile = nextFp;
          setProfile(syncedProf);
          anyChanged = true;
        }
      }

      // Refresh employee accounts cache only on force or every 15 minutes to save Vercel CPU
      const hasEmpCache =
        typeof window !== 'undefined' && Boolean(localStorage.getItem('showhouse_employee_cache'));
      if (options?.force || !hasEmpCache || Date.now() - lastEmployeesFetchRef.current >= 900000) {
        try {
          const { getClientAuthToken } = await import('@/lib/auth');
          const token = getClientAuthToken();
          const empRes = await fetch('/api/employees', {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
          if (empRes.ok) {
            const empData = await empRes.json();
            if (empData.success && Array.isArray(empData.employees) && typeof window !== 'undefined') {
              lastEmployeesFetchRef.current = Date.now();
              localStorage.setItem('showhouse_employee_cache', JSON.stringify(empData.employees));
              localStorage.setItem('showhouse_employee_cache_at', String(Date.now()));
            }
          }
        } catch { }
      }

      if (anyChanged) {
        setDataVersion((v) => v + 1);
      }
    } catch (err) {
      console.warn('reloadAllData error:', err);
    } finally {
      isReloadingRef.current = false;
    }
  }, []);

  // Standalone PWA / Mobile Background & Visibility Resume Sync (throttled to minimize serverless CPU usage)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastReloadAtRef.current >= 5000) {
        reloadAllData();
      }
    };

    const handleOnline = () => {
      if (Date.now() - lastReloadAtRef.current >= 5000) {
        reloadAllData();
      }
    };

    const handleForcedReload = () => {
      reloadAllData({ force: true });
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('focus', handleResume);
    window.addEventListener('online', handleOnline);
    window.addEventListener('app-reload-data', handleForcedReload);

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - lastReloadAtRef.current >= 115000) {
        reloadAllData();
      }
    }, 120000);

    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('app-reload-data', handleForcedReload);
      clearInterval(interval);
    };
  }, [reloadAllData]);

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  }, []);

  const saveProfileFn = useCallback((data: Partial<BusinessProfile>) => {
    const p = store.saveProfile(data);
    fingerprintsRef.current.profile = p ? JSON.stringify(p) : '';
    setProfile(p);
    setIsSetupComplete(true);
    setDataVersion((v) => v + 1);
    return p;
  }, []);

  const refreshCustomers = useCallback((search?: string) => {
    setCustomers(store.getCustomers(search));
  }, []);

  const refreshProducts = useCallback((search?: string) => {
    setProducts(store.getProducts(search));
  }, []);

  const createCustomerFn = useCallback((data: Partial<Customer> & { skipServerSync?: boolean }) => {
    const user = getCurrentUser();
    const preparedData: Partial<Customer> & { skipServerSync?: boolean } = {
      ...data,
      created_by: data.created_by || user?.username || 'admin',
      creator_name: data.creator_name || user?.name || user?.username || 'Admin SH',
      user_id: data.user_id || user?.username || 'admin',
    };
    const c = store.createCustomer(preparedData);
    setCustomers(store.getCustomers());
    return c;
  }, []);

  const updateCustomerFn = useCallback((id: string, data: Partial<Customer> & { replace_material_rates?: boolean; replace_sites?: boolean; skipServerSync?: boolean }) => {
    const c = store.updateCustomer(id, data);
    setCustomers(store.getCustomers());
    return c;
  }, []);

  const deleteCustomerFn = useCallback((id: string) => {
    const result = store.deleteCustomer(id);
    setCustomers(store.getCustomers());
    return result;
  }, []);

  const createProductFn = useCallback((data: Partial<Product>) => {
    const p = store.createProduct(data);
    setProducts(store.getProducts());
    return p;
  }, []);

  const updateProductFn = useCallback((id: string, data: Partial<Product>) => {
    const p = store.updateProduct(id, data);
    setProducts(store.getProducts());
    return p;
  }, []);

  const deleteProductFn = useCallback((id: string) => {
    const result = store.deleteProduct(id);
    setProducts(store.getProducts());
    return result;
  }, []);

  const deleteChallanFn = useCallback(async (id: string) => {
    const user = getCurrentUser();
    if (!user || user.role !== 'admin') {
      return false;
    }
    const res = store.deleteChallan(id, true);
    setChallans([...store.getChallans()]);
    setDataVersion((v) => v + 1);
    try {
      const { deleteChallanFromFirebase } = await import('@/lib/firebase-service');
      await deleteChallanFromFirebase(id);
    } catch { }
    return res;
  }, []);

  const createChallanFn = useCallback(async (data: Partial<Challan>, items: Partial<ChallanItem>[]) => {
    // If employee, tie creation strictly to their identity
    const user = getCurrentUser();
    const preparedData = {
      ...data,
      created_by: data.created_by || (user?.role === 'employee' ? user.name : data.prepared_by),
      prepared_by: data.prepared_by || (user?.role === 'employee' ? user.name : data.created_by),
    };

    const res = store.createChallan(preparedData, items, true);
    let finalRes: Challan = { ...res };
    (finalRes as any).__serverSaved = false;
    try {
      const { saveChallanToFirebase } = await import('@/lib/firebase-service');
      const serverResolved = await saveChallanToFirebase(res);
      const saved = Boolean((serverResolved as any)?.__serverSaved);
      if (serverResolved && serverResolved.id) {
        finalRes = { ...serverResolved };
        (finalRes as any).__serverSaved = saved;
        if (!saved && (serverResolved as any).__serverError) {
          (finalRes as any).__serverError = (serverResolved as any).__serverError;
          (finalRes as any).__serverStatus = (serverResolved as any).__serverStatus;
        }
        if (
          serverResolved.challan_number !== res.challan_number ||
          serverResolved.pi_number !== res.pi_number
        ) {
          store.updateChallan(
            res.id,
            {
              challan_number: serverResolved.challan_number,
              pi_number: serverResolved.pi_number,
              updated_at: serverResolved.updated_at,
            },
            undefined,
            true
          );
        }
      }
    } catch {
      (finalRes as any).__serverSaved = false;
    }
    setChallans([...store.getChallans()]);
    setCustomers([...store.getCustomers()]);
    setDataVersion((v) => v + 1);
    if (typeof window !== 'undefined' && (finalRes as any).__serverSaved) {
      try {
        localStorage.setItem('showhouse_last_ledger_sync', String(Date.now()));
        if ('BroadcastChannel' in window) {
          const bc = new BroadcastChannel('showhouse_ledger_sync');
          bc.postMessage({ type: 'LEDGER_UPDATED', challanId: finalRes.id });
          bc.close();
        }
      } catch {}
    }
    return finalRes;
  }, []);

  const updateChallanFn = useCallback(async (id: string, data: Partial<Challan> & { skipServerSync?: boolean }, items?: Partial<ChallanItem>[]) => {
    const { skipServerSync, ...cleanData } = data;
    const res = store.updateChallan(id, cleanData, items, true);
    let finalRes: Challan | null = res;
    if (res && !skipServerSync) {
      try {
        const { saveChallanToFirebase } = await import('@/lib/firebase-service');
        const syncPayload: Challan =
          !items && (!Array.isArray(res.items) || res.items.length === 0)
            ? (() => {
                const copy = { ...res };
                delete (copy as any).items;
                return copy;
              })()
            : res;
        const serverResolved = await saveChallanToFirebase(syncPayload);
        const serverSaved = Boolean((serverResolved as any)?.__serverSaved);
        if (serverSaved && serverResolved && serverResolved.id) {
          const resolvedItems =
            Array.isArray(serverResolved.items) && serverResolved.items.length > 0 && (!res.items || res.items.length === 0)
              ? serverResolved.items
              : undefined;
          finalRes = store.updateChallan(
            id,
            {
              challan_number: serverResolved.challan_number,
              pi_number: serverResolved.pi_number,
              total_amount: serverResolved.total_amount,
              status: serverResolved.status,
              updated_at: serverResolved.updated_at,
            },
            resolvedItems,
            true
          ) || serverResolved;
        }
        if (finalRes) {
          (finalRes as any).__serverSaved = serverSaved;
        }
      } catch { }
    } else if (finalRes && skipServerSync) {
      (finalRes as any).__serverSaved = true;
    }
    const nextCh = [...store.getChallans()];
    fingerprintsRef.current.challans = computeCollectionFingerprint(nextCh);
    setChallans(nextCh);
    setDataVersion((v) => v + 1);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('showhouse_last_ledger_sync', String(Date.now()));
        if ('BroadcastChannel' in window) {
          const bc = new BroadcastChannel('showhouse_ledger_sync');
          bc.postMessage({ type: 'LEDGER_UPDATED', challanId: id });
          bc.close();
        }
      } catch { }
    }
    return finalRes;
  }, []);

  const updateChallanStatusFn = useCallback(async (id: string, status: ChallanStatus, meta?: { delivered_by?: string }) => {
    const user = getCurrentUser();
    const finalMeta = {
      delivered_by: meta?.delivered_by || user?.name || 'Staff',
      ...meta,
    };
    const res = store.updateChallanStatus(id, status, finalMeta, true);
    let finalRes: Challan | null = res;
    if (res) {
      try {
        const { saveChallanToFirebase } = await import('@/lib/firebase-service');
        const serverResolved = await saveChallanToFirebase(res);
        const serverSaved = Boolean((serverResolved as any)?.__serverSaved);
        if (finalRes) {
          (finalRes as any).__serverSaved = serverSaved;
        }
      } catch { }
    }
    const nextCh = [...store.getChallans()];
    fingerprintsRef.current.challans = computeCollectionFingerprint(nextCh);
    setChallans(nextCh);
    setDataVersion((v) => v + 1);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('showhouse_last_ledger_sync', String(Date.now()));
        if ('BroadcastChannel' in window) {
          const bc = new BroadcastChannel('showhouse_ledger_sync');
          bc.postMessage({ type: 'LEDGER_UPDATED', challanId: id });
          bc.close();
        }
      } catch { }
    }
    return finalRes;
  }, []);

  const updateShareStatusFn = useCallback(async (id: string, status: ShareStatus) => {
    const res = store.updateShareStatus(id, status);
    setChallans([...store.getChallans()]);
    setDataVersion((v) => v + 1);
    if (res) {
      try {
        const { saveChallanToFirebase } = await import('@/lib/firebase-service');
        await saveChallanToFirebase(res);
      } catch { }
    }
    return res;
  }, []);

  const duplicateChallanFn = useCallback(async (id: string) => {
    const res = store.duplicateChallan(id);
    setChallans([...store.getChallans()]);
    setDataVersion((v) => v + 1);
    if (res) {
      try {
        const { saveChallanToFirebase } = await import('@/lib/firebase-service');
        await saveChallanToFirebase(res);
      } catch { }
    }
    return res;
  }, []);

  const getChallansFn = useCallback(
    (filters?: Parameters<typeof store.getChallans>[0]) => {
      let list = store.getChallans(filters);
      const user = getCurrentUser();

      // STRICT DATA ISOLATION FOR EMPLOYEES:
      // Employee can ONLY see challans they created or prepared!
      // Matches /api/challans & Dashboard isolation rules so employee challan counts never diverge.
      if (user && user.role === 'employee') {
        const empName = (user.name || '').trim().toLowerCase();
        const empUser = (user.username || '').trim().toLowerCase();
        const empId = ((user as any).id || '').trim().toLowerCase();
        list = list.filter((c) => {
          const creator = (c.created_by || '').trim().toLowerCase();
          const preparer = (c.prepared_by || '').trim().toLowerCase();
          const uid = ((c as any).user_id || '').trim().toLowerCase();
          return (
            (empName && (creator === empName || preparer === empName || creator.includes(empName) || preparer.includes(empName))) ||
            (empUser && (creator === empUser || preparer === empUser || uid === empUser || creator.includes(empUser) || preparer.includes(empUser))) ||
            (empId && uid === empId)
          );
        });
      }

      return list;
    },
    [dataVersion, challans]
  );

  const getDashboardStatsFn = useCallback(() => {
    const user = getCurrentUser();
    if (!user || user.role === 'admin') {
      return store.getDashboardStats();
    }

    // Isolated IST stats for employee
    const userChallans = getChallansFn().filter((c) => c.status !== 'cancelled' && c.status !== 'void' && !c.is_deleted);
    const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    const today = istNow.toISOString().slice(0, 10);
    const thisMonth = today.slice(0, 7);

    return {
      totalChallans: userChallans.length,
      challansToday: userChallans.filter((c) => (c.challan_date || c.created_at || '').slice(0, 10) === today).length,
      challansThisMonth: userChallans.filter((c) => (c.challan_date || c.created_at || '').slice(0, 7) === thisMonth).length,
      recentChallans: [...userChallans].slice(0, 10),
    };
  }, [dataVersion, challans, getChallansFn]);

  const createQuotationFn = useCallback((data: Partial<Quotation> & { skipServerSync?: boolean }, items: Partial<QuotationItem>[]) => {
    const user = getCurrentUser();
    const { skipServerSync, ...restData } = data;
    const q = store.createQuotation(
      {
        ...restData,
        skipServerSync: true,
        prepared_by: restData.prepared_by || user?.name || user?.username || 'Staff',
        created_by: restData.created_by || user?.username || 'admin',
      },
      items
    );
    setQuotations([...store.getQuotations()]);
    setCustomers([...store.getCustomers()]);
    setDataVersion((v) => v + 1);

    if (!skipServerSync && typeof window !== 'undefined' && q) {
      try {
        const { getClientAuthToken } = require('@/lib/auth');
        const token = getClientAuthToken();
        fetch('/api/quotations', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(q),
        }).catch(() => { });
      } catch { }
    }

    return q;
  }, []);

  const updateQuotationFn = useCallback((id: string, data: Partial<Quotation> & { skipServerSync?: boolean }, items?: Partial<QuotationItem>[]) => {
    const { skipServerSync, ...restData } = data;
    const q = store.updateQuotation(id, { ...restData, skipServerSync: true }, items);
    setQuotations([...store.getQuotations()]);
    setCustomers([...store.getCustomers()]);
    setDataVersion((v) => v + 1);

    if (!skipServerSync && typeof window !== 'undefined' && q) {
      try {
        const { getClientAuthToken } = require('@/lib/auth');
        const token = getClientAuthToken();
        fetch('/api/quotations', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(q),
        }).catch(() => { });
      } catch { }
    }

    return q;
  }, []);

  const deleteQuotationFn = useCallback((id: string) => {
    const res = store.deleteQuotation(id);
    setQuotations([...store.getQuotations()]);
    setDataVersion((v) => v + 1);

    if (typeof window !== 'undefined') {
      try {
        const { getClientAuthToken } = require('@/lib/auth');
        const token = getClientAuthToken();
        fetch(`/api/quotations?id=${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }).catch(() => { });
      } catch { }
    }

    return res;
  }, []);

  const value: AppContextType = {
    isLoading,
    isCloudReady,
    isSetupComplete,
    profile,
    customers,
    products,
    challans,
    quotations,
    getQuotations: store.getQuotations,
    getCustomerQuotations: store.getCustomerQuotations,
    getQuotation: store.getQuotation,
    peekNextQuotationNumber: store.peekNextQuotationNumber,
    createQuotation: createQuotationFn,
    updateQuotation: updateQuotationFn,
    deleteQuotation: deleteQuotationFn,
    dataVersion,
    currentUser,
    isAdmin: currentUser?.role === 'admin' || !currentUser,
    isEmployee: currentUser?.role === 'employee',
    saveProfile: saveProfileFn,
    refreshCustomers,
    getCustomer: store.getCustomer,
    createCustomer: createCustomerFn,
    updateCustomer: updateCustomerFn,
    deleteCustomer: deleteCustomerFn,
    getCustomerChallans: store.getCustomerChallans,
    refreshProducts,
    getProduct: store.getProduct,
    createProduct: createProductFn,
    updateProduct: updateProductFn,
    deleteProduct: deleteProductFn,
    peekNextChallanNumber: store.peekNextChallanNumber,
    getNextChallanNumber: store.getNextChallanNumber,
    peekNextPINumber: store.peekNextPINumber,
    getNextPINumber: store.getNextPINumber,
    getNextStaffPONumber: (staffName: string) => calcNextStaffPONumber(staffName, store.getChallans()),
    getChallans: getChallansFn,
    getChallan: store.getChallan,
    createChallan: createChallanFn,
    updateChallan: updateChallanFn,
    deleteChallan: deleteChallanFn,
    updateChallanStatus: updateChallanStatusFn,
    updateShareStatus: updateShareStatusFn,
    duplicateChallan: duplicateChallanFn,
    getActivityLog: store.getActivityLog,
    getDashboardStats: getDashboardStatsFn,
    reloadAllData,
    showToast,
    toast,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within AppProvider');
  }
  return context;
}
