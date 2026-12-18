/**
 * Server-Side Accounting & Ledger Engine for Showhouse
 * Provides decimal-safe financial calculations, immutable transaction records,
 * and ledger derivations for:
 * 1. Customer / Party Ledgers
 * 2. Site-wise Plus/Minus Accounting
 * 3. 45-Day Payment Limit & Credit Control
 * 4. Goods Returns & Credit Adjustments
 * 5. Payment Vouchers & Receipts
 * 6. Audit Trail for Approved Challan Modifications
 */

import fs from 'fs';
import path from 'path';
import { cleanTallyParticulars, formatChallanQtyUnit, deduplicateCustomerSites } from './utils';
import {
  safeReadDataFile,
  safeWriteDataFile,
  safeWriteDataFileAsync,
  isDataFileHydrated,
  isGenericCreator,
} from './server-storage';
import { deleteDocFromFirestoreRest, saveChallanToFirestoreRest } from './server-firestore';
import { deleteDocFromSupabase } from './server-supabase';
import {
  Customer,
  CustomerSite,
  PaymentRecord,
  GoodsReturn,
  SiteAdjustment,
  CustomerLedgerEntry,
  CreditException,
  AuditLog,
  Challan,
  Quotation,
  TallyPartyMapping,
  TallySyncLog,
  TallySettings,
  SiteAccountingSummary,
  CustomerCreditStatus,
} from '@/types';

const SEED_DATA_DIR = path.join(process.cwd(), 'data');
const IS_SERVERLESS = Boolean(
  process.env.VERCEL ||
  process.env.AWS_LAMBDA_FUNCTION_NAME ||
  process.env.CLOUDFLARE ||
  process.env.CF_PAGES
);
const DATA_DIR = IS_SERVERLESS ? path.join('/tmp', 'showhouse-data') : SEED_DATA_DIR;
const BACKUP_DIR = path.join(DATA_DIR, 'backups');

function ensureDataDir(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      if (IS_SERVERLESS && fs.existsSync(SEED_DATA_DIR)) {
        try {
          const files = fs.readdirSync(SEED_DATA_DIR);
          files.forEach((file) => {
            const src = path.join(SEED_DATA_DIR, file);
            const dest = path.join(DATA_DIR, file);
            if (fs.statSync(src).isFile() && !fs.existsSync(dest)) {
              fs.copyFileSync(src, dest);
            }
          });
        } catch (err) {
          console.warn('Seed copy note:', err);
        }
      }
    }
    if (!fs.existsSync(BACKUP_DIR)) {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
    }
  } catch (err) {
    console.warn('ensureDataDir note:', err);
  }
}

interface FileCacheEntry<T> {
  mtimeMs: number;
  data: T;
}
const memoryFileCache = new Map<string, FileCacheEntry<any>>();

/**
 * Strict Ledger Entry Gate:
 * Challans approved via Signed Copy Received OR marked Delivered enter Customer Sites / Ledger Sales Debits immediately.
 */
export function isChallanApprovedForLedger(c: any): boolean {
  if (!c || c.is_deleted || c.is_cleared || c.cleared_at || c.status === 'cancelled' || c.status === 'void') {
    return false;
  }
  const st = String(c.status || '').toLowerCase();
  const dst = String(c.delivery_status || '').toLowerCase();
  return Boolean(
    c.is_approved ||
    c.is_delivered ||
    c.signed_copy_received ||
    st === 'approved' ||
    st === 'delivered' ||
    st === 'partially_delivered' ||
    st === 'signed_copy' ||
    st === 'signed_copy_received' ||
    dst === 'approved' ||
    dst === 'delivered' ||
    dst === 'partially_delivered' ||
    dst === 'signed_copy' ||
    dst === 'signed_copy_received'
  );
}

function readJsonFile<T>(filename: string, fallback: T): T {
  return safeReadDataFile<T>(filename, fallback);
}

function writeJsonFile<T>(filename: string, data: T, backup = false): void {
  safeWriteDataFile(filename, data);
}

// ----------------------------------------------------
// 1. CUSTOMERS & SITES (PERSISTENT & SEEDED)
// ----------------------------------------------------
export function getAllCustomers(): Customer[] {
  let custs = readJsonFile<Customer[]>('customers.json', []);
  if (!Array.isArray(custs)) custs = [];

  let modified = false;

  // Ensure all customers have standard name and profile fields
  custs.forEach((c) => {
    if (!c.name && (c.business_name || c.contact_person)) {
      c.name = (c.business_name || c.contact_person || 'Customer').trim();
      modified = true;
    }
    if (!c.business_name && c.name) {
      c.business_name = c.name;
      modified = true;
    }
  });

  // Dynamic Scan: Auto-detect any missing party from all delivery challans
  try {
    const challans = getAllChallans();
    const existingKeys = new Set<string>();

    custs.forEach((c) => {
      if (c.id) existingKeys.add(c.id.toLowerCase());
      if (c.name) existingKeys.add(c.name.trim().toLowerCase());
      if (c.business_name) existingKeys.add(c.business_name.trim().toLowerCase());
    });

    challans.forEach((c) => {
      const name = (c.customer_name || '').trim();
      if (!name) return;
      const lowerName = name.toLowerCase();
      const cId = (c.customer_id || '').trim();

      const isKnown =
        (cId && existingKeys.has(cId.toLowerCase())) ||
        existingKeys.has(lowerName) ||
        (lowerName.includes('r k') && existingKeys.has('r k sales'));

      const chOwnerRaw =
        [c.created_by, c.prepared_by, c.user_id].find((v) => !isGenericCreator(v)) || '';
      const chOwner = String(chOwnerRaw).trim();

      if (!isKnown) {
        existingKeys.add(lowerName);
        if (cId) existingKeys.add(cId.toLowerCase());
        const newCust: Customer = {
          id: cId || `cust_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          user_id: chOwner ? chOwner.toLowerCase() : 'admin',
          ...(chOwner ? { created_by: chOwner.toLowerCase(), creator_name: chOwner } : {}),
          name,
          business_name: name,
          company_name: name,
          contact_person: name,
          phone: c.customer_phone || '',
          billing_address: c.customer_address || c.delivery_address || 'Thane (W)',
          delivery_address: c.delivery_address || c.customer_address || 'Thane (W)',
          gstin: c.customer_gstin || null,
          notes: null,
          is_active: true,
          opening_balance: 0,
          credit_days: 45,
          credit_limit: 200000,
          sites: [
            {
              id: `site_1_${cId || Date.now()}`,
              customer_id: cId || `cust_${Date.now()}`,
              site_name: c.site_name || 'Site 1',
              name: c.site_name || 'Site 1',
              site_address: c.delivery_address || c.customer_address || 'Thane (W)',
              location: c.delivery_address || c.customer_address || 'Thane (W)',
              is_active: true,
              created_at: c.challan_date || new Date().toISOString(),
            },
          ],
          created_at: c.created_at || new Date().toISOString(),
          updated_at: c.updated_at || new Date().toISOString(),
        };
        custs.push(newCust);
        modified = true;
      }
    });

    // Ensure all existing customers have at least their default site or challan sites configured, and enrich blank owners from challans
    custs.forEach((c) => {
      const cChallans = challans.filter((ch) =>
        (ch.customer_id && ch.customer_id === c.id) ||
        (ch.customer_name && c.name && ch.customer_name.trim().toLowerCase() === c.name.trim().toLowerCase())
      );
      if (isGenericCreator(c.created_by) && isGenericCreator(c.creator_name) && isGenericCreator(c.user_id)) {
        const chOwnerRaw = cChallans
          .map((ch) => [ch.created_by, ch.prepared_by, ch.user_id].find((v) => !isGenericCreator(v)))
          .find(Boolean);
        if (chOwnerRaw) {
          const chOwner = String(chOwnerRaw).trim();
          c.created_by = chOwner.toLowerCase();
          c.creator_name = chOwner;
          c.user_id = chOwner.toLowerCase();
          modified = true;
        }
      }
      const challanSiteNames = Array.from(new Set(cChallans.map((ch) => (ch.site_name || '').trim()).filter(Boolean)));

      const currentSites = Array.isArray(c.sites) ? [...c.sites] : [];
      let sitesUpdated = false;

      // If no sites at all, add default Site 1
      if (currentSites.length === 0) {
        currentSites.push({
          id: `site_1_${c.id}`,
          customer_id: c.id,
          site_name: challanSiteNames[0] || 'Site 1',
          name: challanSiteNames[0] || 'Site 1',
          site_address: c.delivery_address || c.billing_address || 'Thane (W)',
          location: c.delivery_address || c.billing_address || 'Thane (W)',
          is_active: true,
          created_at: c.created_at || new Date().toISOString(),
        });
        sitesUpdated = true;
      }

      // If challans contain additional site names (e.g. Site 2) not in currentSites, add them
      challanSiteNames.forEach((sName) => {
        const has = currentSites.some((s) => (s.site_name || s.name || '').trim().toLowerCase() === sName.toLowerCase());
        if (!has) {
          const matchingChallan = cChallans.find((ch) => (ch.site_name || '').trim().toLowerCase() === sName.toLowerCase());
          currentSites.push({
            id: `site_${c.id}_${sName.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now()}`,
            customer_id: c.id,
            site_name: sName,
            name: sName,
            site_address: matchingChallan?.delivery_address || c.delivery_address || `${sName} Site`,
            location: matchingChallan?.delivery_address || c.delivery_address || `${sName} Site`,
            is_active: true,
            created_at: matchingChallan?.challan_date || new Date().toISOString(),
          });
          sitesUpdated = true;
        }
      });

      if (sitesUpdated) {
        c.sites = currentSites;
        modified = true;
      }
    });
  } catch (err) {
    console.warn('Auto-detect customers from challans note:', err);
  }

  // Update local runtime cache only on read; never fire blind cloud bundle overwrites during GET requests
  if (modified && isDataFileHydrated('customers.json')) {
    safeWriteDataFile('customers.json', custs, true);
  }
  return custs;
}

function syncCustomerSitesFromCustomers(custs: Customer[]): void {
  // Auto-sync customer sites into customer_sites.json
  try {
    const allSitesMap = new Map<string, CustomerSite>();
    const existingSites = getCustomerSites();
    existingSites.forEach((s) => allSitesMap.set(s.id, s));
    custs.forEach((c) => {
      if (Array.isArray(c.sites)) {
        c.sites.forEach((s, idx) => {
          if (!s || !s.id) return;
          allSitesMap.set(s.id, {
            ...s,
            customer_id: c.id,
            site_name: s.site_name || s.name || `Site ${idx + 1}`,
            site_address: s.site_address || s.location || c.delivery_address || 'Thane (W)',
            is_active: s.is_active !== false,
          });
        });
      }
    });
    saveCustomerSites(Array.from(allSitesMap.values()));
  } catch { }
}

export function saveCustomers(custs: Customer[]): void {
  writeJsonFile('customers.json', custs, true);
  syncCustomerSitesFromCustomers(custs);
}

export async function saveCustomersAsync(custs: Customer[]): Promise<boolean> {
  syncCustomerSitesFromCustomers(custs);
  return safeWriteDataFileAsync('customers.json', custs);
}

export function getCustomerSites(): CustomerSite[] {
  return readJsonFile<CustomerSite[]>('customer_sites.json', []);
}

export function saveCustomerSites(sites: CustomerSite[]): void {
  writeJsonFile('customer_sites.json', sites, false);
}

export function getSitesByCustomerId(
  customerId: string,
  externalChallans?: Challan[],
  persistDerived = false
): CustomerSite[] {
  const all = getCustomerSites();
  const allCusts = getAllCustomers();
  const cust = allCusts.find(
    (c) =>
      c.id === customerId ||
      c.name?.toLowerCase() === customerId.toLowerCase() ||
      c.business_name?.toLowerCase() === customerId.toLowerCase()
  );

  const targetId = (customerId || '').trim().toLowerCase();
  const custId = (cust?.id || '').trim().toLowerCase();
  const custName = (cust?.name || '').trim().toLowerCase();
  const custBiz = (cust?.business_name || '').trim().toLowerCase();

  let sites = all.filter(
    (s) =>
      s.customer_id === customerId ||
      (custId && s.customer_id.toLowerCase() === custId) ||
      (targetId && s.customer_id.toLowerCase() === targetId)
  );

  // Merge customer profile's explicit sites (preferring non-generic / newer addresses over stale customer_sites.json)
  if (Array.isArray(cust?.sites) && cust.sites.length > 0) {
    const profileSites: CustomerSite[] = cust.sites.map((cs) => ({
      ...cs,
      customer_id: cust.id,
      site_name: cs.site_name || cs.name || 'Site 1',
      site_address: cs.site_address || cs.location || cust.delivery_address || 'Thane (W)',
      is_active: cs.is_active !== false,
    }));
    sites = deduplicateCustomerSites([...sites, ...profileSites]);
  }

  // Auto-fetch and detect all sites from customer's challans
  try {
    const challans = externalChallans || getAllChallans();
    const isMatchThisCust = (c: Challan) => {
      const cCustId = (c.customer_id || '').trim().toLowerCase();
      const cCustName = (c.customer_name || '').trim().toLowerCase();

      if (custId && cCustId === custId) return true;
      if (cCustId && cCustId.startsWith('cust_') && custId && cCustId !== custId) return false;
      if (targetId && (cCustId === targetId || cCustName === targetId)) return true;
      if (custId && cCustName === custId) return true;
      if (custName && (cCustName === custName || cCustId === custName)) return true;
      if (custBiz && (cCustName === custBiz || cCustId === custBiz)) return true;
      return false;
    };

    const custChallans = challans.filter(
      (c) => isMatchThisCust(c) && isChallanApprovedForLedger(c)
    );

    const existingSiteNames = new Set(sites.map((s) => s.site_name.trim().toLowerCase()));
    let modified = false;

    custChallans.forEach((c) => {
      const detectedNames: string[] = [];
      if (c.site_name && c.site_name.trim()) {
        detectedNames.push(c.site_name.trim());
      } else if (c.delivery_address && c.delivery_address.trim()) {
        const parts = c.delivery_address.split(',').map((p) => p.trim()).filter(Boolean);
        if (parts.length > 0) {
          detectedNames.push(parts[0]);
        }
      }

      detectedNames.forEach((sName) => {
        if (!sName || sName.length < 2) return;
        const lowerSite = sName.toLowerCase();
        const found = sites.find((s) => s.site_name.trim().toLowerCase() === lowerSite);

        // Sum of all challan amounts for this site
        const siteChallansTotal = custChallans
          .filter((ch) => {
            const sn = (ch.site_name || '').trim().toLowerCase();
            const da = (ch.delivery_address || '').trim().toLowerCase();
            return sn === lowerSite || (sn === '' && (da.startsWith(lowerSite) || da.includes(lowerSite)));
          })
          .reduce((sum, ch) => sum + (Number(ch.total_amount) || 0), 0);

        if (!found && !existingSiteNames.has(lowerSite)) {
          existingSiteNames.add(lowerSite);
          const newSite: CustomerSite = {
            id: `site_${cust?.id || customerId}_${sName.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
            customer_id: cust?.id || customerId,
            site_name: sName,
            site_address: c.delivery_address || `${sName} Site`,
            opening_balance: 0,
            credit_adjustment: 0,
            debit_adjustment: siteChallansTotal > 0 ? siteChallansTotal : (Number(c.total_amount) || 0),
            current_balance: siteChallansTotal > 0 ? siteChallansTotal : (Number(c.total_amount) || 0),
            challan_id: c.id,
            challan_number: c.challan_number,
            order_index: sites.length,
            is_verified: true,
            verified_at: new Date().toISOString(),
            verified_by: 'Auto (Challan)',
            is_active: true,
            created_at: c.challan_date || new Date().toISOString(),
          };
          sites.push(newSite);
          all.push(newSite);
          modified = true;
        } else if (found) {
          if (!found.challan_number || found.challan_number.startsWith('SH/')) {
            found.challan_id = c.id;
            found.challan_number = c.challan_number;
            if (c.delivery_address) found.site_address = c.delivery_address;
          }
          if (siteChallansTotal > 0) {
            found.debit_adjustment = siteChallansTotal;
            found.current_balance = (Number(found.opening_balance) || 0) + siteChallansTotal - (Number(found.credit_adjustment) || 0);
          }
          const allIdx = all.findIndex((s) => s.id === found.id);
          if (allIdx >= 0) all[allIdx] = found;
          modified = true;
        }
      });
    });

    if (modified && persistDerived) {
      saveCustomerSites(all);
    }
  } catch (err) {
    console.warn('Auto-fetch sites note:', err);
  }

  sites.sort((a, b) => {
    const idxA = a.order_index ?? 9999;
    const idxB = b.order_index ?? 9999;
    if (idxA !== idxB) return idxA - idxB;
    return new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime();
  });
  return sites;
}

export function addOrUpdateSite(site: CustomerSite): CustomerSite {
  const sites = getCustomerSites();
  const idx = sites.findIndex((s) => s.id === site.id);
  const now = new Date().toISOString();

  const opening = Number(site.opening_balance) || 0;
  const credit = Number(site.credit_adjustment) || 0;
  const debit = Number(site.debit_adjustment) || 0;
  const current_balance = opening + debit - credit;

  const record: CustomerSite = {
    ...site,
    opening_balance: opening,
    credit_adjustment: credit,
    debit_adjustment: debit,
    current_balance,
    challan_id: site.challan_id || undefined,
    challan_number: site.challan_number || undefined,
    order_index: site.order_index !== undefined ? site.order_index : (idx >= 0 ? sites[idx].order_index : sites.length),
    updated_at: now,
    created_at: idx >= 0 ? sites[idx].created_at : site.created_at || now,
  };
  if (idx >= 0) {
    sites[idx] = record;
  } else {
    sites.push(record);
  }
  saveCustomerSites(sites);

  // Sync site update directly into customer profile in customers.json
  try {
    const custs = readJsonFile<Customer[]>('customers.json', []);
    const cIdx = custs.findIndex(
      (c) =>
        c.id === record.customer_id ||
        (c.name && record.customer_id && c.name.toLowerCase() === record.customer_id.toLowerCase())
    );
    if (cIdx >= 0) {
      const c = custs[cIdx];
      const mergedCSites = deduplicateCustomerSites([...(Array.isArray(c.sites) ? c.sites : []), record]);
      c.sites = mergedCSites;
      if (mergedCSites[0]?.id === record.id && record.site_address) {
        c.delivery_address = record.site_address;
        if (!c.billing_address || c.billing_address === 'Showhouse Site') {
          c.billing_address = record.site_address;
        }
      }
      c.updated_at = now;
      writeJsonFile('customers.json', custs, true);
    }
  } catch (syncErr) {
    console.warn('Sync site to customer profile note:', syncErr);
  }

  return record;
}

export function reorderCustomerSites(
  customerId: string,
  orderedSiteIds: string[],
  user: string
): CustomerSite[] {
  const allSites = getCustomerSites();
  const custSites = allSites.filter((s) => s.customer_id === customerId);
  const otherSites = allSites.filter((s) => s.customer_id !== customerId);

  const siteMap = new Map(custSites.map((s) => [s.id, s]));
  const reordered: CustomerSite[] = [];

  orderedSiteIds.forEach((id, idx) => {
    const s = siteMap.get(id);
    if (s) {
      s.order_index = idx;
      s.updated_at = new Date().toISOString();
      reordered.push(s);
      siteMap.delete(id);
    }
  });

  siteMap.forEach((s) => {
    s.order_index = reordered.length;
    reordered.push(s);
  });

  const finalSites = [...otherSites, ...reordered];
  saveCustomerSites(finalSites);

  recordAuditLog({
    entity_type: 'site_adjustment',
    entity_id: customerId,
    user_id: user,
    user_name: user,
    action: 'REORDER_SITES',
    updated_values: { orderedSiteIds },
    reason: `Reordered ${orderedSiteIds.length} sites for customer ${customerId}`,
  });

  return reordered;
}

export function verifyCustomerSite(siteId: string, user: string): CustomerSite {
  const sites = getCustomerSites();
  const site = sites.find((s) => s.id === siteId);
  if (!site) throw new Error('Site not found');

  const now = new Date().toISOString();
  const prevVerified = site.is_verified;
  site.is_verified = true;
  site.verified_at = now;
  site.verified_by = user;

  const snapshot = {
    id: site.id,
    customer_id: site.customer_id,
    site_name: site.site_name,
    opening_balance: site.opening_balance,
    credit_adjustment: site.credit_adjustment,
    debit_adjustment: site.debit_adjustment,
    current_balance: site.current_balance,
    is_verified: true,
  };

  if (!site.audit_history) site.audit_history = [];
  site.audit_history.unshift({
    action: 'VERIFIED',
    user,
    timestamp: now,
    reason: 'Accountant verified site balance adjustments',
    prev_values: { is_verified: prevVerified },
    new_values: snapshot,
  });

  saveCustomerSites(sites);

  // Sync updated site balance directly to customer profile in customers.json
  try {
    const custs = readJsonFile<Customer[]>('customers.json', []);
    const cIdx = custs.findIndex(
      (c) =>
        c.id === site.customer_id ||
        (c.name && site.customer_id && c.name.toLowerCase() === site.customer_id.toLowerCase())
    );
    if (cIdx >= 0) {
      const c = custs[cIdx];
      const cSites = Array.isArray(c.sites) ? [...c.sites] : [];
      const sIdx = cSites.findIndex((s) => s.id === site.id || s.site_name.trim().toLowerCase() === site.site_name.trim().toLowerCase());
      if (sIdx >= 0) {
        cSites[sIdx] = site;
      } else {
        cSites.push(site);
      }
      c.sites = cSites;
      c.updated_at = now;
      writeJsonFile('customers.json', custs, true);
    }
  } catch (syncErr) {
    console.warn('Sync site balance to customer profile note:', syncErr);
  }

  recordAuditLog({
    entity_type: 'site_adjustment',
    entity_id: site.id,
    user_id: user,
    user_name: user,
    action: 'VERIFY_SITE_BALANCE',
    updated_values: snapshot,
    reason: `Verified site balance adjustment for "${site.site_name}": Net ₹${((site.debit_adjustment || 0) - (site.credit_adjustment || 0)).toLocaleString('en-IN')}`,
  });

  return site;
}

export function unverifyCustomerSite(siteId: string, user: string, reason?: string): CustomerSite {
  const sites = getCustomerSites();
  const site = sites.find((s) => s.id === siteId);
  if (!site) throw new Error('Site not found');

  const now = new Date().toISOString();
  site.is_verified = false;
  site.verified_at = null;
  site.verified_by = null;

  const snapshot = {
    id: site.id,
    customer_id: site.customer_id,
    site_name: site.site_name,
    is_verified: false,
  };

  if (!site.audit_history) site.audit_history = [];
  site.audit_history.unshift({
    action: 'UNVERIFIED',
    user,
    timestamp: now,
    reason: reason || 'Unverified site balance for adjustments',
    prev_values: { is_verified: true },
    new_values: snapshot,
  });

  saveCustomerSites(sites);

  // Sync updated site balance directly to customer profile in customers.json
  try {
    const custs = readJsonFile<Customer[]>('customers.json', []);
    const cIdx = custs.findIndex(
      (c) =>
        c.id === site.customer_id ||
        (c.name && site.customer_id && c.name.toLowerCase() === site.customer_id.toLowerCase())
    );
    if (cIdx >= 0) {
      const c = custs[cIdx];
      const cSites = Array.isArray(c.sites) ? [...c.sites] : [];
      const sIdx = cSites.findIndex((s) => s.id === site.id || s.site_name.trim().toLowerCase() === site.site_name.trim().toLowerCase());
      if (sIdx >= 0) {
        cSites[sIdx] = site;
      } else {
        cSites.push(site);
      }
      c.sites = cSites;
      c.updated_at = now;
      writeJsonFile('customers.json', custs, true);
    }
  } catch (syncErr) {
    console.warn('Sync site balance to customer profile note:', syncErr);
  }

  recordAuditLog({
    entity_type: 'site_adjustment',
    entity_id: site.id,
    user_id: user,
    user_name: user,
    action: 'UNVERIFY_SITE_BALANCE',
    updated_values: snapshot,
    reason: `Unverified site balance for "${site.site_name}": ${reason || 'Manual revision'}`,
  });

  return site;
}

export function updateCustomerSiteBalances(
  siteId: string,
  data: {
    site_name?: string;
    opening_balance?: number;
    credit_adjustment?: number;
    debit_adjustment?: number;
    challan_id?: string;
    challan_number?: string;
    is_verified?: boolean;
  },
  user: string
): CustomerSite {
  const sites = getCustomerSites();
  const site = sites.find((s) => s.id === siteId);
  if (!site) throw new Error('Site not found');

  const prev = {
    site_name: site.site_name,
    opening_balance: site.opening_balance,
    credit_adjustment: site.credit_adjustment,
    debit_adjustment: site.debit_adjustment,
    current_balance: site.current_balance,
    is_verified: site.is_verified,
    challan_id: site.challan_id,
    challan_number: site.challan_number,
  };
  const now = new Date().toISOString();

  if (data.site_name !== undefined) site.site_name = data.site_name.trim();
  if (data.opening_balance !== undefined) site.opening_balance = Number(data.opening_balance) || 0;
  if (data.credit_adjustment !== undefined) site.credit_adjustment = Number(data.credit_adjustment) || 0;
  if (data.debit_adjustment !== undefined) site.debit_adjustment = Number(data.debit_adjustment) || 0;
  if (data.challan_id !== undefined) site.challan_id = data.challan_id || undefined;
  if (data.challan_number !== undefined) site.challan_number = data.challan_number || undefined;
  if (data.is_verified !== undefined) {
    site.is_verified = Boolean(data.is_verified);
    if (site.is_verified) {
      site.verified_at = now;
      site.verified_by = user;
    }
  }

  // Recalculate Current Balance
  site.current_balance =
    (site.opening_balance || 0) + (site.debit_adjustment || 0) - (site.credit_adjustment || 0);
  site.updated_at = now;

  const snapshot = {
    id: site.id,
    customer_id: site.customer_id,
    site_name: site.site_name,
    opening_balance: site.opening_balance,
    credit_adjustment: site.credit_adjustment,
    debit_adjustment: site.debit_adjustment,
    current_balance: site.current_balance,
    is_verified: site.is_verified,
  };

  if (!site.audit_history) site.audit_history = [];
  site.audit_history.unshift({
    action: 'UPDATED',
    user,
    timestamp: now,
    prev_values: prev,
    new_values: snapshot,
  });

  saveCustomerSites(sites);

  // Sync updated site balance directly to customer profile in customers.json
  try {
    const custs = readJsonFile<Customer[]>('customers.json', []);
    const cIdx = custs.findIndex(
      (c) =>
        c.id === site.customer_id ||
        (c.name && site.customer_id && c.name.toLowerCase() === site.customer_id.toLowerCase())
    );
    if (cIdx >= 0) {
      const c = custs[cIdx];
      const cSites = Array.isArray(c.sites) ? [...c.sites] : [];
      const sIdx = cSites.findIndex((s) => s.id === site.id || s.site_name.trim().toLowerCase() === site.site_name.trim().toLowerCase());
      if (sIdx >= 0) {
        cSites[sIdx] = site;
      } else {
        cSites.push(site);
      }
      c.sites = cSites;
      c.updated_at = now;
      writeJsonFile('customers.json', custs, true);
    }
  } catch (syncErr) {
    console.warn('Sync site balance to customer profile note:', syncErr);
  }

  recordAuditLog({
    entity_type: 'site_adjustment',
    entity_id: site.id,
    user_id: user,
    user_name: user,
    action: 'UPDATE_SITE_BALANCE',
    updated_values: snapshot,
    reason: `Updated balance adjustment for site "${site.site_name}"`,
  });

  return site;
}

export function deleteCustomerSite(siteId: string, user: string): boolean {
  const sites = getCustomerSites();
  const idx = sites.findIndex((s) => s.id === siteId);
  if (idx < 0) return false;

  const [removed] = sites.splice(idx, 1);
  saveCustomerSites(sites);

  // Sync site deletion from customer profile in customers.json
  try {
    const custs = readJsonFile<Customer[]>('customers.json', []);
    const cIdx = custs.findIndex(
      (c) =>
        c.id === removed.customer_id ||
        (c.name && removed.customer_id && c.name.toLowerCase() === removed.customer_id.toLowerCase())
    );
    if (cIdx >= 0) {
      const c = custs[cIdx];
      if (Array.isArray(c.sites)) {
        c.sites = c.sites.filter((s) => s.id !== siteId && s.id !== removed.id);
        c.updated_at = new Date().toISOString();
        writeJsonFile('customers.json', custs, true);
      }
    }
  } catch (err) {
    console.warn('Sync site deletion to customer profile note:', err);
  }

  recordAuditLog({
    entity_type: 'site_adjustment',
    entity_id: siteId,
    user_id: user,
    user_name: user,
    action: 'DELETE_SITE',
    updated_values: removed,
    reason: `Removed site "${removed.site_name}" from customer`,
  });

  return true;
}

// ----------------------------------------------------
// MANUAL LEDGER TRANSACTIONS (RECEIPT, PAYMENT, SALES GST)
// ----------------------------------------------------
export interface ManualLedgerEntry {
  id: string;
  customer_id: string;
  customer_name?: string;
  date: string;
  particulars: string;
  payment_type: 'Receipt' | 'Sales GST' | 'Payment' | 'Journal' | 'Goods Return' | string;
  voucher_no: string;
  voucher_type?: string;
  debit: number;
  credit: number;
  site_name?: string;
  challan_id?: string;
  created_at: string;
  created_by?: string;
  cleared_at?: string;
  retention_expires_at?: string;
  is_cleared?: boolean;
  last_updated?: string;
  updated_by?: string;
  reason?: string;
  revision_history?: Array<{
    timestamp: string;
    edited_by: string;
    reason: string;
    changes?: string[];
  }>;
}

export function getManualLedgerEntries(): ManualLedgerEntry[] {
  return readJsonFile<ManualLedgerEntry[]>('manual_ledger_entries.json', []);
}

export function saveManualLedgerEntries(entries: ManualLedgerEntry[]): void {
  writeJsonFile('manual_ledger_entries.json', entries, true);
}

export function addManualLedgerEntry(entry: ManualLedgerEntry): ManualLedgerEntry {
  const entries = getManualLedgerEntries();
  entries.push(entry);
  saveManualLedgerEntries(entries);
  return entry;
}

export function updateManualLedgerEntry(
  id: string,
  data: Partial<ManualLedgerEntry>
): ManualLedgerEntry | null {
  const entries = getManualLedgerEntries();
  const idx = entries.findIndex((e) => e.id === id);
  if (idx < 0) return null;
  entries[idx] = { ...entries[idx], ...data };
  saveManualLedgerEntries(entries);
  return entries[idx];
}

export function deleteManualLedgerEntry(id: string, reference?: string): boolean {
  const entries = getManualLedgerEntries();
  const target = (id || '').trim().toLowerCase();
  const refTarget = (reference || '').trim().toLowerCase();
  const remaining = entries.filter((e) => {
    const eId = (e.id || '').trim().toLowerCase();
    const eCh = (e.challan_id || '').trim().toLowerCase();
    const eVch = (e.voucher_no || '').trim().toLowerCase();
    if (target && (eId === target || eCh === target || `entry_ch_${eCh}` === target)) return false;
    if (refTarget && eVch && eVch === refTarget) return false;
    return true;
  });
  if (remaining.length === entries.length) return false;
  saveManualLedgerEntries(remaining);
  return true;
}

// ----------------------------------------------------
// 2. PAYMENTS RECEIVED
// ----------------------------------------------------
export function getPayments(): PaymentRecord[] {
  return readJsonFile<PaymentRecord[]>('payments.json', []);
}

export function savePayments(payments: PaymentRecord[]): void {
  writeJsonFile('payments.json', payments, true);
}

export function addPayment(payment: PaymentRecord): PaymentRecord {
  const payments = getPayments();
  payments.push(payment);
  savePayments(payments);
  return payment;
}

export function deletePayment(id: string, reference?: string): boolean {
  const payments = getPayments();
  const target = (id || '').trim().toLowerCase();
  const refTarget = (reference || '').trim().toLowerCase();
  const remaining = payments.filter((p) => {
    const pId = (p.id || '').trim().toLowerCase();
    const pRec = (p.receipt_number || '').trim().toLowerCase();
    const pRef = (p.reference_no || '').trim().toLowerCase();
    if (target && pId === target) return false;
    if (refTarget && ((pRec && pRec === refTarget) || (pRef && pRef === refTarget))) return false;
    return true;
  });
  if (remaining.length === payments.length) return false;
  savePayments(remaining);
  return true;
}

// ----------------------------------------------------
// 3. GOODS RETURNS (PERSISTENT & LEDGER-SYNCED)
// ----------------------------------------------------
export function getGoodsReturns(): GoodsReturn[] {
  let list = readJsonFile<GoodsReturn[]>('goods_returns.json', []);
  if (!Array.isArray(list)) list = [];
  return list;
}

export function saveGoodsReturns(returns: GoodsReturn[]): void {
  writeJsonFile('goods_returns.json', returns, true);
  try {
    const raw = JSON.stringify(returns, null, 2);
    const pPath = path.join(process.cwd(), 'data', 'goods_returns.json');
    fs.writeFileSync(pPath, raw, 'utf-8');
  } catch { }
}

export function addGoodsReturn(goodsReturn: GoodsReturn): GoodsReturn {
  const returns = getGoodsReturns();
  const existingIdx = returns.findIndex(
    (r) => r.id === goodsReturn.id || (r.return_number && r.return_number === goodsReturn.return_number)
  );
  if (existingIdx >= 0) {
    returns[existingIdx] = goodsReturn;
  } else {
    returns.unshift(goodsReturn);
  }
  saveGoodsReturns(returns);

  // Auto-record Credit Note in manual ledger entries so it is permanently stored across all views
  try {
    const retAmt = Number(goodsReturn.total_return_amount) || 0;
    if (retAmt > 0) {
      const vchId = `vch_gr_${goodsReturn.id}`;
      const manualEntries = getManualLedgerEntries();
      const mIdx = manualEntries.findIndex((m) => m.id === vchId || m.voucher_no === goodsReturn.return_number);
      const creditNoteEntry: ManualLedgerEntry = {
        id: vchId,
        customer_id: goodsReturn.customer_id,
        customer_name: goodsReturn.customer_name,
        site_name: goodsReturn.site_name || undefined,
        challan_id: goodsReturn.challan_id,
        date: goodsReturn.return_date || new Date().toISOString().slice(0, 10),
        particulars: `By Goods Return [${goodsReturn.challan_number}]`,
        voucher_no: goodsReturn.return_number,
        voucher_type: 'goods_return',
        payment_type: 'Goods Return',
        debit: 0,
        credit: retAmt,
        reason: goodsReturn.reason,
        created_at: goodsReturn.created_at || new Date().toISOString(),
      };
      if (mIdx >= 0) {
        manualEntries[mIdx] = creditNoteEntry;
      } else {
        manualEntries.unshift(creditNoteEntry);
      }
      saveManualLedgerEntries(manualEntries);
    }
  } catch (mErr) {
    console.warn('Error recording goods return credit note into manual entries:', mErr);
  }

  return goodsReturn;
}

export async function addGoodsReturnAsync(goodsReturn: GoodsReturn): Promise<GoodsReturn> {
  const saved = addGoodsReturn(goodsReturn);
  await Promise.all([
    safeWriteDataFileAsync('goods_returns.json', getGoodsReturns()),
    safeWriteDataFileAsync('manual_ledger_entries.json', getManualLedgerEntries()),
  ]);
  return saved;
}

export function deleteGoodsReturn(id: string): boolean {
  const returns = getGoodsReturns();
  const idx = returns.findIndex((r) => r.id === id);
  if (idx < 0) return false;
  returns.splice(idx, 1);
  saveGoodsReturns(returns);

  // Also remove linked manual ledger entry if present
  try {
    const manualEntries = getManualLedgerEntries();
    const vchId = `vch_gr_${id}`;
    const surviving = manualEntries.filter((m) => m.id !== vchId);
    if (surviving.length !== manualEntries.length) {
      saveManualLedgerEntries(surviving);
    }
  } catch { }

  return true;
}

// ----------------------------------------------------
// 4. SITE-WISE PLUS/MINUS ADJUSTMENTS
// ----------------------------------------------------
export function getSiteAdjustments(): SiteAdjustment[] {
  return readJsonFile<SiteAdjustment[]>('site_adjustments.json', []);
}

export function saveSiteAdjustments(adjustments: SiteAdjustment[]): void {
  writeJsonFile('site_adjustments.json', adjustments, true);
}

export function addSiteAdjustment(adj: SiteAdjustment): SiteAdjustment {
  const list = getSiteAdjustments();
  list.push(adj);
  saveSiteAdjustments(list);
  return adj;
}

export function deleteSiteAdjustment(id: string, reference?: string): boolean {
  const list = getSiteAdjustments();
  const target = (id || '').trim().toLowerCase();
  const refTarget = (reference || '').trim().toLowerCase();
  const remaining = list.filter((a) => {
    const aId = (a.id || '').trim().toLowerCase();
    const aNum = (a.adjustment_number || '').trim().toLowerCase();
    if (target && (aId === target || aNum === target)) return false;
    if (refTarget && aNum && aNum === refTarget) return false;
    return true;
  });
  if (remaining.length === list.length) return false;
  saveSiteAdjustments(remaining);
  return true;
}

// ----------------------------------------------------
// 5. CREDIT EXCEPTIONS
// ----------------------------------------------------
export function getCreditExceptions(): CreditException[] {
  return readJsonFile<CreditException[]>('credit_exceptions.json', []);
}

export function saveCreditExceptions(exceptions: CreditException[]): void {
  writeJsonFile('credit_exceptions.json', exceptions, false);
}

export async function saveCreditExceptionsAsync(exceptions: CreditException[]): Promise<boolean> {
  const { safeWriteDataFileAsync } = await import('@/lib/server-storage');
  saveCreditExceptions(exceptions);
  return safeWriteDataFileAsync('credit_exceptions.json', exceptions);
}

export function grantCreditException(exception: CreditException): CreditException {
  const list = getCreditExceptions();
  list.push(exception);
  saveCreditExceptions(list);
  return exception;
}

export function hasActiveCreditException(
  customerId: string,
  exceptionsOverride?: CreditException[] | null,
  customerName?: string | null
): boolean {
  const exceptions = exceptionsOverride || getCreditExceptions();
  const now = new Date().toISOString();
  const targetName = (customerName || '').trim().toLowerCase();
  return exceptions.some((e) => {
    if (!e || e.is_active === false) return false;
    if (e.expires_at && e.expires_at <= now) return false;
    if (e.customer_id === customerId) return true;
    if (targetName && (e.customer_name || '').trim().toLowerCase() === targetName) return true;
    return false;
  });
}

// ----------------------------------------------------
// 6. AUDIT LOGS
// ----------------------------------------------------
export function getAuditLogs(): AuditLog[] {
  return readJsonFile<AuditLog[]>('audit_logs.json', []);
}

export function recordAuditLog(log: Omit<AuditLog, 'id' | 'timestamp'>): AuditLog {
  const logs = getAuditLogs();
  const fullLog: AuditLog = {
    ...log,
    id: `audit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString(),
  };
  logs.unshift(fullLog);
  // Retain up to 2000 logs
  if (logs.length > 2000) {
    logs.length = 2000;
  }
  writeJsonFile('audit_logs.json', logs, false);
  return fullLog;
}

// ----------------------------------------------------
// 7. TALLY INTEGRATION & SYNC LOGS
// ----------------------------------------------------
export function getTallyPartyMappings(): TallyPartyMapping[] {
  return readJsonFile<TallyPartyMapping[]>('tally_mappings.json', []);
}

export function saveTallyPartyMappings(mappings: TallyPartyMapping[]): void {
  writeJsonFile('tally_mappings.json', mappings, false);
}

export function getTallySyncLogs(): TallySyncLog[] {
  return readJsonFile<TallySyncLog[]>('tally_sync_logs.json', []);
}

export function saveTallySyncLogs(logs: TallySyncLog[]): void {
  writeJsonFile('tally_sync_logs.json', logs, false);
}

export function addTallySyncLog(log: TallySyncLog): void {
  const logs = getTallySyncLogs();
  logs.unshift(log);
  if (logs.length > 1000) logs.length = 1000;
  saveTallySyncLogs(logs);
}

// ----------------------------------------------------
// 8. CHALLANS HELPER (from data/challans.json)
// ----------------------------------------------------
export function getAllChallans(): Challan[] {
  return readJsonFile<Challan[]>('challans.json', []);
}

export function saveAllChallans(challans: Challan[]): void {
  writeJsonFile('challans.json', challans, true);
}

export function isAdvancePaymentRecord(p: Partial<PaymentRecord>): boolean {
  const mode = String(p.payment_mode || '').toLowerCase();
  return Boolean(
    (p as any).is_advance ||
    mode === 'advance' ||
    mode === 'advance_payment' ||
    /advance/i.test(p.notes || '')
  );
}

/**
 * Compute settled amount (non-duplicated advance + active payment receipts) and remaining balance for a challan.
 */
export function computeChallanPaidBreakdown(
  ch: Partial<Challan>,
  paymentsList: PaymentRecord[]
): {
  totalAmount: number;
  advanceAmount: number;
  receiptsAmount: number;
  totalPaid: number;
  remainingBalance: number;
  isPaid: boolean;
} {
  const chId = (ch.id || '').trim();
  const chNumLower = (ch.challan_number || '').trim().toLowerCase();
  const matching = paymentsList.filter((p) => {
    if (!p || (p as any).is_cleared || (p as any).cleared_at || (p as any).is_deleted) return false;
    if (chId && p.challan_id === chId) return true;
    const pNumLower = (p.challan_number || '').trim().toLowerCase();
    return Boolean(chNumLower && pNumLower && pNumLower === chNumLower);
  });

  const receiptsAmount =
    Math.round(matching.reduce((sum, p) => sum + (Number(p.amount) || 0), 0) * 100) / 100;
  const hasExplicitAdvancePayment = matching.some((p) => isAdvancePaymentRecord(p));
  const rawAdvance = Math.max(0, Number(ch.advance_payment) || 0);
  const advanceAmount = hasExplicitAdvancePayment ? 0 : Math.round(rawAdvance * 100) / 100;
  const totalPaid = Math.round((receiptsAmount + advanceAmount) * 100) / 100;
  const totalAmount = Math.max(0, Number(ch.total_amount) || 0);
  const remainingBalance = Math.max(0, Math.round((totalAmount - totalPaid) * 100) / 100);
  const isPaid = totalAmount > 0 && totalPaid + 0.01 >= totalAmount;

  return { totalAmount, advanceAmount, receiptsAmount, totalPaid, remainingBalance, isPaid };
}

export function updateChallanPayment(
  challanIdentifier: string,
  _amountPaid: number,
  paidAt?: string
): Challan | null {
  const challans = getAllChallans();
  const lower = challanIdentifier.trim().toLowerCase();
  const idx = challans.findIndex(
    (c) =>
      c.id === challanIdentifier ||
      (c.challan_number && c.challan_number.trim().toLowerCase() === lower) ||
      (c.reference_number && c.reference_number.trim().toLowerCase() === lower)
  );
  if (idx < 0) return null;

  const payments = getPayments();
  const ch = challans[idx];
  const { totalPaid, isPaid } = computeChallanPaidBreakdown(ch, payments);
  ch.paid_amount = totalPaid;
  ch.payment_status = isPaid ? 'paid' : (totalPaid > 0 ? 'partial' : 'unpaid');
  ch.paid_at = totalPaid > 0 ? (paidAt || ch.paid_at || new Date().toISOString()) : undefined;
  ch.updated_at = new Date().toISOString();

  challans[idx] = ch;
  saveAllChallans(challans);
  return ch;
}

export function deleteChallanRecord(challanId: string, user: string): boolean {
  const challans = getAllChallans();
  const lower = challanId.trim().toLowerCase();
  const stripped = lower.replace(/^entry_ch_/, '');
  const now = new Date().toISOString();
  let matchedAny = false;

  challans.forEach((c, i) => {
    const cId = (c.id || '').trim().toLowerCase();
    const cNum = (c.challan_number || '').trim().toLowerCase();
    const cRef = (c.reference_number || '').trim().toLowerCase();
    if (
      c.id === challanId ||
      cId === lower ||
      cId === stripped ||
      (cNum && (cNum === lower || cNum === stripped)) ||
      (cRef && (cRef === lower || cRef === stripped))
    ) {
      challans[i] = {
        ...c,
        is_deleted: true,
        is_cleared: true,
        cleared_at: now,
        status: 'void',
        updated_at: now,
      };
      matchedAny = true;
    }
  });

  if (!matchedAny) return false;

  saveAllChallans(challans);
  return true;
}

export function deleteLedgerEntry(
  options: {
    entryId?: string;
    sourceType?: string;
    challanId?: string;
    paymentId?: string;
    returnId?: string;
    manualId?: string;
    reference?: string;
  },
  user: string
): { success: boolean; deletedType?: string } {
  const { entryId, sourceType, challanId, paymentId, returnId, manualId, reference } = options;

  // Handle Advance Payment credit entry tied to a Challan or Quotation
  if (entryId && entryId.startsWith('adv_ch_')) {
    const chId = entryId.replace(/^adv_ch_/, '').trim();
    const challans = getAllChallans();
    const idx = challans.findIndex((c) => c.id === chId || c.challan_number === chId);
    if (idx >= 0) {
      const linkedQuotationId = challans[idx].source_quotation_id;
      challans[idx] = { ...challans[idx], advance_payment: 0, updated_at: new Date().toISOString() };
      saveAllChallans(challans);
      // Also zero advance on source quotation so Section 3B never resurrects a deleted challan advance
      if (linkedQuotationId) {
        const quotes = getAllQuotations();
        const qIdx = quotes.findIndex((q) => q.id === linkedQuotationId);
        if (qIdx >= 0 && (Number(quotes[qIdx].advance_payment) || 0) > 0) {
          quotes[qIdx] = { ...quotes[qIdx], advance_payment: 0, updated_at: new Date().toISOString() };
          saveQuotations(quotes);
        }
      }
      return { success: true, deletedType: 'advance_payment' };
    }
  }
  if (entryId && entryId.startsWith('adv_qt_')) {
    const qtId = entryId.replace(/^adv_qt_/, '').trim();
    const quotes = getAllQuotations();
    const idx = quotes.findIndex((q) => q.id === qtId || q.quotation_number === qtId);
    if (idx >= 0) {
      quotes[idx] = { ...quotes[idx], advance_payment: 0, updated_at: new Date().toISOString() };
      saveQuotations(quotes);
      return { success: true, deletedType: 'advance_payment' };
    }
  }

  // Extract synthetic reference if entryId looks like "led_0_SH/11/001"
  const syntheticRef =
    reference ||
    (entryId && /^led_\d+_(.+)$/.test(entryId) ? entryId.replace(/^led_\d+_/, '').trim() : undefined);

  // 1. Manual Ledger Entry
  if (sourceType === 'manual' || manualId || (entryId && entryId.startsWith('mle_'))) {
    const idToDelete = manualId || entryId!;
    const ok = deleteManualLedgerEntry(idToDelete, syntheticRef);
    // If this manual entry was a sales/challan override, also void the linked challan so it does not resurface
    let voidedLinkedChallan = false;
    if (challanId) {
      voidedLinkedChallan = deleteChallanRecord(challanId, user);
    }
    if (ok || voidedLinkedChallan) {
      recordAuditLog({
        entity_type: voidedLinkedChallan ? 'challan' : 'site_adjustment',
        entity_id: idToDelete,
        user_id: user,
        user_name: user,
        action: 'DELETE_LEDGER_ENTRY',
        reason: `Deleted manual ledger entry: ${idToDelete}`,
      });
      return { success: true, deletedType: voidedLinkedChallan ? 'challan' : 'manual' };
    }
  }

  // 2. Payment Entry
  if (sourceType === 'payment' || paymentId) {
    const idToDelete = paymentId || entryId!;
    const ok = deletePayment(idToDelete, syntheticRef);
    if (ok) {
      recordAuditLog({
        entity_type: 'payment',
        entity_id: idToDelete,
        user_id: user,
        user_name: user,
        action: 'DELETE_LEDGER_ENTRY',
        reason: `Deleted payment receipt entry from ledger: ${idToDelete}`,
      });
      return { success: true, deletedType: 'payment' };
    }
  }

  // 3. Goods Return Entry
  if (sourceType === 'goods_return' || returnId) {
    const idToDelete = returnId || entryId!;
    const ok = deleteGoodsReturn(idToDelete);
    if (ok) {
      recordAuditLog({
        entity_type: 'goods_return',
        entity_id: idToDelete,
        user_id: user,
        user_name: user,
        action: 'DELETE_LEDGER_ENTRY',
        reason: `Deleted goods return entry from ledger: ${idToDelete}`,
      });
      return { success: true, deletedType: 'goods_return' };
    }
  }

  // 4. Challan Entry (also remove any linked manual override and persist tombstone even if already deleted on /api/challans)
  if (sourceType === 'challan' || challanId || (entryId && entryId.startsWith('entry_ch_'))) {
    const idToDelete = challanId || entryId!.replace(/^entry_ch_/, '');
    const deletedManual = deleteManualLedgerEntry(idToDelete, syntheticRef);
    const deletedChallan = deleteChallanRecord(idToDelete, user);
    const deletedByRef = !deletedChallan && syntheticRef ? deleteChallanRecord(syntheticRef, user) : false;
    if (deletedManual || deletedChallan || deletedByRef || idToDelete) {
      recordAuditLog({
        entity_type: 'challan',
        entity_id: idToDelete || syntheticRef || '',
        user_id: user,
        user_name: user,
        action: 'DELETE_LEDGER_ENTRY',
        reason: `Deleted/voided challan entry from ledger: ${idToDelete || syntheticRef}`,
      });
      return { success: true, deletedType: 'challan' };
    }
  }

  // 5. Site Adjustment Entry
  if (sourceType === 'site_adjustment') {
    const idToDelete = entryId!;
    const ok = deleteSiteAdjustment(idToDelete, syntheticRef);
    if (ok) {
      recordAuditLog({
        entity_type: 'site_adjustment',
        entity_id: idToDelete,
        user_id: user,
        user_name: user,
        action: 'DELETE_LEDGER_ENTRY',
        reason: `Deleted site adjustment entry from ledger: ${idToDelete}`,
      });
      return { success: true, deletedType: 'site_adjustment' };
    }
  }

  // Fallback search across all entities if not explicitly tagged
  if (entryId || syntheticRef) {
    const target = entryId || syntheticRef || '';
    if (deleteManualLedgerEntry(target, syntheticRef)) return { success: true, deletedType: 'manual' };
    if (deletePayment(target, syntheticRef)) return { success: true, deletedType: 'payment' };
    if (deleteGoodsReturn(target)) return { success: true, deletedType: 'goods_return' };
    if (deleteSiteAdjustment(target, syntheticRef)) return { success: true, deletedType: 'site_adjustment' };
    if (deleteChallanRecord(target, user)) return { success: true, deletedType: 'challan' };
  }

  return { success: false };
}

export async function deleteLedgerEntryAsync(
  options: {
    entryId?: string;
    sourceType?: string;
    challanId?: string;
    paymentId?: string;
    returnId?: string;
    manualId?: string;
    reference?: string;
  },
  user: string
): Promise<{ success: boolean; deletedType?: string }> {
  const res = deleteLedgerEntry(options, user);
  if (!res.success) return res;

  const { entryId, challanId, paymentId, returnId, manualId } = options;
  const saves: Promise<any>[] = [];

  if (res.deletedType === 'manual') {
    saves.push(safeWriteDataFileAsync('manual_ledger_entries.json', getManualLedgerEntries()));
    const delId = String(manualId || entryId || '').trim().toLowerCase();
    if (delId) {
      saves.push(deleteDocFromFirestoreRest('manual_ledger_entries', delId).catch(() => false));
      saves.push(deleteDocFromSupabase('manual_ledger_entries', delId).catch(() => false));
    }
  } else if (res.deletedType === 'payment') {
    saves.push(safeWriteDataFileAsync('payments.json', getPayments()));
    const delId = String(paymentId || entryId || '').trim().toLowerCase();
    if (delId) {
      saves.push(deleteDocFromFirestoreRest('payments', delId).catch(() => false));
      saves.push(deleteDocFromSupabase('payments', delId).catch(() => false));
    }
  } else if (res.deletedType === 'goods_return') {
    saves.push(safeWriteDataFileAsync('goods_returns.json', getGoodsReturns()));
    saves.push(safeWriteDataFileAsync('manual_ledger_entries.json', getManualLedgerEntries()));
    const delId = String(returnId || entryId || '').trim().toLowerCase();
    if (delId) {
      saves.push(deleteDocFromFirestoreRest('goods_returns', delId).catch(() => false));
      saves.push(deleteDocFromSupabase('goods_returns', delId).catch(() => false));
    }
  } else if (res.deletedType === 'site_adjustment') {
    saves.push(safeWriteDataFileAsync('site_adjustments.json', getSiteAdjustments()));
  } else if (res.deletedType === 'advance_payment') {
    saves.push(safeWriteDataFileAsync('challans.json', getAllChallans()));
    saves.push(safeWriteDataFileAsync('quotations.json', getAllQuotations()));
    const advTargetChId = challanId || (entryId && entryId.startsWith('adv_ch_') ? entryId.replace(/^adv_ch_/, '').trim() : '');
    if (advTargetChId) {
      const updatedCh = getAllChallans().find((c) => c.id === advTargetChId || c.challan_number === advTargetChId);
      if (updatedCh) {
        saves.push(saveChallanToFirestoreRest(updatedCh).catch(() => false));
      }
    }
  } else if (res.deletedType === 'challan') {
    saves.push(safeWriteDataFileAsync('challans.json', getAllChallans()));
    saves.push(safeWriteDataFileAsync('manual_ledger_entries.json', getManualLedgerEntries()));
    const rawChId = challanId || (entryId ? entryId.replace(/^entry_ch_/, '') : '');
    if (rawChId) {
      saves.push(deleteDocFromFirestoreRest('challans', rawChId).catch(() => false));
      saves.push(deleteDocFromSupabase('challans', rawChId).catch(() => false));
    }
  }

  await Promise.all(saves);
  return res;
}

const RETENTION_MS = 45 * 24 * 60 * 60 * 1000; // 45 days

/**
 * Auto-delete records that were marked cleared/settled and have passed the 45-day retention window
 */
export function purgeExpiredClearedRecords(): { purgedChallans: number; purgedManual: number; purgedPayments: number } {
  const now = Date.now();
  let purgedChallans = 0;
  let purgedManual = 0;
  let purgedPayments = 0;

  // 1. Challans: delete only when cleared_at is older than 45 days
  const allChallans = getAllChallans();
  const survivingChallans = allChallans.filter((c) => {
    if (c.cleared_at) {
      const clearedTime = new Date(c.cleared_at).getTime();
      if (now - clearedTime >= RETENTION_MS) {
        purgedChallans++;
        return false;
      }
    }
    return true;
  });
  if (purgedChallans > 0) {
    saveAllChallans(survivingChallans);
  }

  // 2. Manual entries
  const allManual = getManualLedgerEntries();
  const survivingManual = allManual.filter((m) => {
    if (m.cleared_at) {
      const clearedTime = new Date(m.cleared_at).getTime();
      if (now - clearedTime >= RETENTION_MS) {
        purgedManual++;
        return false;
      }
    }
    return true;
  });
  if (purgedManual > 0) {
    saveManualLedgerEntries(survivingManual);
  }

  // 3. Payments
  const allPayments = getPayments();
  const survivingPayments = allPayments.filter((p) => {
    if (p.cleared_at) {
      const clearedTime = new Date(p.cleared_at).getTime();
      if (now - clearedTime >= RETENTION_MS) {
        purgedPayments++;
        return false;
      }
    }
    return true;
  });
  if (purgedPayments > 0) {
    savePayments(survivingPayments);
  }

  return { purgedChallans, purgedManual, purgedPayments };
}

/**
 * Clear customer ledger with 45-day retention period.
 * Does NOT immediately delete records — keeps them intact in ledger history for 45 days,
 * after which purgeExpiredClearedRecords() will automatically delete them.
 */
export function clearCustomerLedger(
  customerId: string,
  user: string
): { success: boolean; clearedCount: number; retentionExpiresAt: string; clearedRefs: string[] } {
  const allCusts = getAllCustomers();
  const cust = allCusts.find(
    (c) =>
      c.id === customerId ||
      c.name?.toLowerCase() === customerId.toLowerCase() ||
      c.business_name?.toLowerCase() === customerId.toLowerCase()
  );

  const targetId = (customerId || '').trim().toLowerCase();
  const custId = (cust?.id || '').trim().toLowerCase();
  const custName = (cust?.name || '').trim().toLowerCase();
  const custBiz = (cust?.business_name || '').trim().toLowerCase();

  const isMatchThisCust = (itemCustId?: string, itemCustName?: string) => {
    const id = (itemCustId || '').trim().toLowerCase();
    const name = (itemCustName || '').trim().toLowerCase();
    if (custId && id === custId) return true;
    if (id && id.startsWith('cust_') && custId && id !== custId) return false;
    if (targetId && (id === targetId || name === targetId)) return true;
    if (custId && name === custId) return true;
    if (custName && (name === custName || id === custName)) return true;
    if (custBiz && (name === custBiz || id === custBiz)) return true;
    return false;
  };

  const clearedRefs: string[] = [];

  const nowIso = new Date().toISOString();
  const retentionExpiresAt = new Date(Date.now() + RETENTION_MS).toISOString();
  let clearedCount = 0;

  // 1. Mark manual ledger entries as cleared with 45-day retention
  const allManual = getManualLedgerEntries();
  let manualChanged = false;
  allManual.forEach((m) => {
    if (isMatchThisCust(m.customer_id, m.customer_name) && !m.cleared_at) {
      m.cleared_at = nowIso;
      m.retention_expires_at = retentionExpiresAt;
      m.is_cleared = true;
      manualChanged = true;
      clearedCount++;
      if (m.id) clearedRefs.push(m.id);
      if (m.voucher_no) clearedRefs.push(m.voucher_no);
    }
  });
  if (manualChanged) {
    saveManualLedgerEntries(allManual);
  }

  // 2. Mark payments as cleared
  const allPayments = getPayments();
  let paymentsChanged = false;
  allPayments.forEach((p: PaymentRecord) => {
    if (isMatchThisCust(p.customer_id, p.customer_name) && !p.cleared_at) {
      p.cleared_at = nowIso;
      p.retention_expires_at = retentionExpiresAt;
      p.is_cleared = true;
      paymentsChanged = true;
      clearedCount++;
    }
  });
  if (paymentsChanged) {
    savePayments(allPayments);
  }

  // 3. Mark customer challans as cleared (excluded from ledger calculations)
  const allChallans = getAllChallans();
  let challanChanged = false;
  allChallans.forEach((c) => {
    if (isMatchThisCust(c.customer_id, c.customer_name) && !c.cleared_at && !c.is_deleted) {
      c.cleared_at = nowIso;
      c.retention_expires_at = retentionExpiresAt;
      c.is_cleared = true;
      c.updated_at = nowIso;
      challanChanged = true;
      clearedCount++;
      if (c.id) clearedRefs.push(c.id);
      if (c.challan_number) clearedRefs.push(c.challan_number);
    }
  });
  if (challanChanged) {
    saveAllChallans(allChallans);
  }

  // 4. Mark customer quotations as cleared so advance payments do not reappear in ledger
  const allQuotations = getAllQuotations();
  let quotesChanged = false;
  allQuotations.forEach((q: any) => {
    if (isMatchThisCust(q.customer_id, q.customer_name) && !q.cleared_at && !q.is_deleted) {
      q.cleared_at = nowIso;
      q.retention_expires_at = retentionExpiresAt;
      q.is_cleared = true;
      quotesChanged = true;
      clearedCount++;
    }
  });
  if (quotesChanged) {
    saveQuotations(allQuotations);
  }

  // 5. Mark goods returns & site adjustments as cleared
  const allReturns = getGoodsReturns();
  let returnsChanged = false;
  allReturns.forEach((gr: any) => {
    if (isMatchThisCust(gr.customer_id, gr.customer_name) && !gr.cleared_at) {
      gr.cleared_at = nowIso;
      gr.retention_expires_at = retentionExpiresAt;
      gr.is_cleared = true;
      returnsChanged = true;
      clearedCount++;
    }
  });
  if (returnsChanged) {
    saveGoodsReturns(allReturns);
  }

  const allAdjustments = getSiteAdjustments();
  let adjChanged = false;
  allAdjustments.forEach((adj: any) => {
    if (isMatchThisCust(adj.customer_id, adj.customer_name) && !adj.cleared_at) {
      adj.cleared_at = nowIso;
      adj.retention_expires_at = retentionExpiresAt;
      adj.is_cleared = true;
      adjChanged = true;
      clearedCount++;
    }
  });
  if (adjChanged) {
    saveSiteAdjustments(allAdjustments);
  }

  // 6. Reset customer opening balance & site balances to zero
  let customersChanged = false;
  allCusts.forEach((c) => {
    if (isMatchThisCust(c.id, c.name || c.business_name)) {
      if ((Number(c.opening_balance) || 0) !== 0) {
        c.opening_balance = 0;
        c.updated_at = nowIso;
        customersChanged = true;
      }
    }
  });
  if (customersChanged) {
    saveCustomers(allCusts);
  }

  const allSites = getCustomerSites();
  let sitesChanged = false;
  allSites.forEach((s) => {
    if (isMatchThisCust(s.customer_id, undefined)) {
      if (
        (Number(s.opening_balance) || 0) !== 0 ||
        (Number(s.credit_adjustment) || 0) !== 0 ||
        (Number(s.debit_adjustment) || 0) !== 0 ||
        (Number(s.current_balance) || 0) !== 0
      ) {
        s.opening_balance = 0;
        s.credit_adjustment = 0;
        s.debit_adjustment = 0;
        s.current_balance = 0;
        s.updated_at = nowIso;
        sitesChanged = true;
      }
    }
  });
  if (sitesChanged) {
    saveCustomerSites(allSites);
  }

  recordAuditLog({
    entity_type: 'site_adjustment',
    entity_id: customerId,
    user_id: user,
    user_name: user,
    action: 'CLEAR_CUSTOMER_LEDGER',
    reason: `Cleared and deleted all ledger entries for customer: ${customerId}`,
  });

  return { success: true, clearedCount, retentionExpiresAt, clearedRefs };
}

export async function clearCustomerLedgerAsync(
  customerId: string,
  user: string
): Promise<{ success: boolean; clearedCount: number; retentionExpiresAt: string; clearedRefs: string[] }> {
  const res = clearCustomerLedger(customerId, user);
  await Promise.all([
    safeWriteDataFileAsync('manual_ledger_entries.json', getManualLedgerEntries()),
    safeWriteDataFileAsync('payments.json', getPayments()),
    safeWriteDataFileAsync('challans.json', getAllChallans()),
    safeWriteDataFileAsync('quotations.json', getAllQuotations()),
    safeWriteDataFileAsync('goods_returns.json', getGoodsReturns()),
    safeWriteDataFileAsync('site_adjustments.json', getSiteAdjustments()),
    safeWriteDataFileAsync('customers.json', getAllCustomers()),
    safeWriteDataFileAsync('customer_sites.json', getCustomerSites()),
  ]);
  return res;
}

/**
 * Reset ALL customer ledgers across the entire system to ₹0.00 (Make it zero-zero)
 */
export async function clearAllLedgersAsync(
  user: string
): Promise<{ success: boolean; clearedCount: number; retentionExpiresAt: string }> {
  const nowIso = new Date().toISOString();
  const retentionExpiresAt = new Date(Date.now() + RETENTION_MS).toISOString();
  let clearedCount = 0;

  const allManual = getManualLedgerEntries();
  allManual.forEach((m) => {
    if (!m.cleared_at) {
      m.cleared_at = nowIso;
      m.retention_expires_at = retentionExpiresAt;
      m.is_cleared = true;
      clearedCount++;
    }
  });
  saveManualLedgerEntries(allManual);

  const allPayments = getPayments();
  allPayments.forEach((p: PaymentRecord) => {
    if (!p.cleared_at) {
      p.cleared_at = nowIso;
      p.retention_expires_at = retentionExpiresAt;
      p.is_cleared = true;
      clearedCount++;
    }
  });
  savePayments(allPayments);

  const allChallans = getAllChallans();
  allChallans.forEach((c) => {
    if (!c.cleared_at && !c.is_deleted) {
      c.cleared_at = nowIso;
      c.retention_expires_at = retentionExpiresAt;
      c.is_cleared = true;
      c.updated_at = nowIso;
      clearedCount++;
    }
  });
  saveAllChallans(allChallans);

  const allQuotations = getAllQuotations();
  allQuotations.forEach((q: any) => {
    if (!q.cleared_at && !q.is_deleted) {
      q.cleared_at = nowIso;
      q.retention_expires_at = retentionExpiresAt;
      q.is_cleared = true;
      clearedCount++;
    }
  });
  saveQuotations(allQuotations);

  const allReturns = getGoodsReturns();
  allReturns.forEach((gr: any) => {
    if (!gr.cleared_at) {
      gr.cleared_at = nowIso;
      gr.retention_expires_at = retentionExpiresAt;
      gr.is_cleared = true;
      clearedCount++;
    }
  });
  saveGoodsReturns(allReturns);

  const allAdjustments = getSiteAdjustments();
  allAdjustments.forEach((adj: any) => {
    if (!adj.cleared_at) {
      adj.cleared_at = nowIso;
      adj.retention_expires_at = retentionExpiresAt;
      adj.is_cleared = true;
      clearedCount++;
    }
  });
  saveSiteAdjustments(allAdjustments);

  const allCusts = getAllCustomers();
  allCusts.forEach((c) => {
    c.opening_balance = 0;
    c.updated_at = nowIso;
  });
  saveCustomers(allCusts);

  const allSites = getCustomerSites();
  allSites.forEach((s) => {
    s.opening_balance = 0;
    s.credit_adjustment = 0;
    s.debit_adjustment = 0;
    s.current_balance = 0;
    s.updated_at = nowIso;
  });
  saveCustomerSites(allSites);

  recordAuditLog({
    entity_type: 'site_adjustment',
    entity_id: 'ALL_PARTIES',
    user_id: user,
    user_name: user,
    action: 'CLEAR_ALL_LEDGERS_ZERO_RESET',
    reason: `Cleared all customer ledgers and reset all balances to ₹0.00 (${clearedCount} records settled)`,
  });

  await Promise.all([
    safeWriteDataFileAsync('manual_ledger_entries.json', allManual),
    safeWriteDataFileAsync('payments.json', allPayments),
    safeWriteDataFileAsync('challans.json', allChallans),
    safeWriteDataFileAsync('quotations.json', allQuotations),
    safeWriteDataFileAsync('goods_returns.json', allReturns),
    safeWriteDataFileAsync('site_adjustments.json', allAdjustments),
    safeWriteDataFileAsync('customers.json', allCusts),
    safeWriteDataFileAsync('customer_sites.json', allSites),
  ]);

  return { success: true, clearedCount, retentionExpiresAt };
}

/**
 * Rebuild / initialize a customer's ledger from all delivery challans with 1-click
 */
export function rebuildCustomerLedgerFromChallans(
  customerId: string,
  user: string
): { success: boolean; challansAttached: number; sitesCreated: number } {
  const allCusts = getAllCustomers();
  const cust = allCusts.find(
    (c) =>
      c.id === customerId ||
      c.name?.toLowerCase() === customerId.toLowerCase() ||
      c.business_name?.toLowerCase() === customerId.toLowerCase()
  );

  const targetId = (customerId || '').trim().toLowerCase();
  const custId = (cust?.id || customerId).trim();
  const custName = (cust?.name || cust?.business_name || '').trim().toLowerCase();

  const isMatchThisCust = (c: Challan) => {
    const cId = (c.customer_id || '').trim().toLowerCase();
    const cName = (c.customer_name || '').trim().toLowerCase();
    if (targetId && (cId === targetId || cName === targetId)) return true;
    if (targetId && (cName.includes(targetId) || targetId.includes(cName))) return true;
    if (custName && (cName === custName || cName.includes(custName) || custName.includes(cName))) return true;
    if (
      (targetId === 'cust_rk_sales' || targetId.includes('rk') || custName.includes('rk')) &&
      (cName.includes('r k') || cName.includes('rk sales'))
    ) {
      return true;
    }
    return false;
  };

  const allChallans = getAllChallans();
  const matchedChallans = allChallans.filter(
    (c) => isMatchThisCust(c) && isChallanApprovedForLedger(c)
  );

  // Auto-detect sites and save
  const detectedSites = getSitesByCustomerId(custId, matchedChallans);

  recordAuditLog({
    entity_type: 'challan',
    entity_id: custId,
    user_id: user,
    user_name: user,
    action: 'REBUILD_LEDGER_FROM_CHALLANS',
    reason: `Rebuilt ledger with ${matchedChallans.length} challans and ${detectedSites.length} sites`,
  });

  return {
    success: true,
    challansAttached: matchedChallans.length,
    sitesCreated: detectedSites.length,
  };
}

// ----------------------------------------------------
// 9. PARTY LEDGER COMPUTATION (TALLY STYLE)
// ----------------------------------------------------
export interface LedgerComputationResult {
  openingBalance: number;
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
  verifiedSiteDebits: number;
  verifiedSiteCredits: number;
  netVerifiedSiteAdjustment: number;
  verifiedClosingBalance: number;
  is_account_settled: boolean;
  entries: CustomerLedgerEntry[];
  sites: CustomerSite[];
}

export function computeCustomerLedger(
  customerId: string,
  options?: {
    customerName?: string;
    siteId?: string;
    siteName?: string;
    fromDate?: string;
    toDate?: string;
    typeFilter?: string;
    allChallans?: Challan[];
    customers?: Customer[];
    payments?: PaymentRecord[];
    goodsReturns?: GoodsReturn[];
    siteAdjustments?: SiteAdjustment[];
    manualEntries?: ManualLedgerEntry[];
    quotations?: Quotation[];
    allCustomerSites?: CustomerSite[];
  }
): LedgerComputationResult {
  const challans = options?.allChallans || getAllChallans();
  const payments = options?.payments || getPayments();
  const goodsReturns = options?.goodsReturns || getGoodsReturns();
  const siteAdjustments = options?.siteAdjustments || getSiteAdjustments();
  const manualEntries = options?.manualEntries || getManualLedgerEntries();
  const customerSites = options?.allCustomerSites
    ? (() => {
        const target = (customerId || '').trim().toLowerCase();
        const allCustsList = options?.customers || [];
        const cObj = allCustsList.find(
          (c) =>
            c.id === customerId ||
            c.name?.toLowerCase() === target ||
            c.business_name?.toLowerCase() === target
        );
        const cId = (cObj?.id || customerId || '').trim().toLowerCase();
        const cName = (cObj?.name || options?.customerName || '').trim().toLowerCase();
        return options.allCustomerSites.filter((s) => {
          const sCid = (s.customer_id || '').trim().toLowerCase();
          return (cId && sCid === cId) || (target && sCid === target) || (cName && sCid === cName);
        });
      })()
    : getSitesByCustomerId(customerId, challans);

  // Find customer opening balance if any
  let openingBalance = 0;
  const allCusts = options?.customers || getAllCustomers();
  const cust = allCusts.find(
    (c) =>
      c.id === customerId ||
      c.name?.toLowerCase() === customerId?.toLowerCase() ||
      c.business_name?.toLowerCase() === customerId?.toLowerCase() ||
      c.company_name?.toLowerCase() === customerId?.toLowerCase()
  );
  if (cust) {
    openingBalance = Number(cust.opening_balance) || 0;
  }

  // Universal customer matcher (exact ID or exact normalized name; never cross-match distinct customers by substring)
  const isMatchCust = (recCustId?: string | null, recCustName?: string | null): boolean => {
    const target = (customerId || '').trim().toLowerCase();
    const targetName = (options?.customerName || '').trim().toLowerCase();
    const rId = (recCustId || '').trim().toLowerCase();
    const rName = (recCustName || '').trim().toLowerCase();

    if (cust) {
      const cId = (cust.id || '').trim().toLowerCase();
      const cName = (cust.name || '').trim().toLowerCase();
      const cBiz = (cust.business_name || '').trim().toLowerCase();
      const cComp = (cust.company_name || '').trim().toLowerCase();

      if (rId && rId === cId) return true;
      // If record carries a distinct customer ID belonging to another customer, never cross-assign by name
      if (rId && rId.startsWith('cust_') && rId !== cId) return false;

      if (rId && (rId === cName || rId === cBiz || rId === cComp)) return true;
      if (rName && (rName === cId || rName === cName || rName === cBiz || rName === cComp)) return true;
      return false;
    }

    if (rId && (rId === target || (targetName && rId === targetName))) return true;
    if (rName && (rName === target || (targetName && rName === targetName))) return true;
    return false;
  };

  const rawEntries: Array<{
    date: string;
    particulars: string;
    reference: string;
    voucher_type: CustomerLedgerEntry['voucher_type'];
    source_type?: CustomerLedgerEntry['source_type'];
    payment_type?: string;
    site_name?: string;
    debit: number;
    credit: number;
    challan_id?: string;
    payment_id?: string;
    return_id?: string;
    manual_id?: string;
    replacement_challan_id?: string;
    replacement_challan_number?: string;
    is_paid?: boolean;
    is_advance?: boolean;
    paid_amount?: number;
    payment_status?: 'paid' | 'partial' | 'unpaid';
    created_at: string;
    last_updated?: string;
    updated_by?: string;
    reason?: string;
    revision_history?: any[];
  }> = [];

  // Helper map for fast challan number -> id linking
  const challanLookup = new Map<string, string>();
  challans.forEach((c) => {
    if (c.challan_number) challanLookup.set(c.challan_number.trim().toLowerCase(), c.id);
    if (c.reference_number) challanLookup.set(c.reference_number.trim().toLowerCase(), c.id);
  });

  // Pre-calculate settled amount per challan without double-counting challan_id vs challan_number
  const getChallanPaidSum = (ch: Partial<Challan>): number =>
    computeChallanPaidBreakdown(ch, payments).totalPaid;

  // Keep track of already included vouchers / challans / goods returns / advance overrides so no double entry occurs
  const addedChallanKeys = new Set<string>();
  const addedReturnKeys = new Set<string>();
  const addedChallanAdvanceKeys = new Set<string>();

  // Helper to normalize any date string (ISO, DD-MM-YYYY, DD/MM/YYYY, YYYY-MM-DD) to YYYY-MM-DD
  const normalizeDateYmd = (rawDate?: string | null): string => {
    if (!rawDate) return '';
    const s = String(rawDate).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/);
    if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    const parsed = new Date(s);
    if (!isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
    return s;
  };

  // Universal site filter matcher when options.siteName is active
  const targetSiteLower = (options?.siteName && options.siteName !== 'all')
    ? options.siteName.trim().toLowerCase()
    : '';
  const matchesSiteOption = (recSiteName?: string | null, fallbackText?: string | null): boolean => {
    if (!targetSiteLower) return true;
    const s = (recSiteName || '').trim().toLowerCase();
    const f = (fallbackText || '').trim().toLowerCase();
    return s === targetSiteLower || s.includes(targetSiteLower) || f.includes(targetSiteLower);
  };

  // 1. Manual Ledger Entries (processed first so manual overrides & admin edits take precedence)
  manualEntries.forEach((mle) => {
    if ((mle as any).is_cleared || (mle as any).cleared_at || (mle as any).is_deleted) return;
    if (!isMatchCust(mle.customer_id, mle.customer_name || mle.customer_id)) {
      return;
    }
    if (!matchesSiteOption(mle.site_name, mle.particulars)) return;

    // Auto-heal any legacy entry with payment mode / "To By Cash" having debit > 0
    const isPaymentMode =
      (mle.payment_type && ['cash', 'upi', 'cheque', 'bank transfer', 'receipt', 'payment', 'credit adjustment'].includes(mle.payment_type.toLowerCase())) ||
      (mle.particulars && /(by\s+(cash|upi|cheque|bank|hdfc)|to\s+by\s+(cash|upi|cheque|bank|hdfc))/i.test(mle.particulars));

    if (isPaymentMode && Number(mle.debit) > 0 && Number(mle.credit) === 0) {
      mle.credit = Number(mle.debit);
      mle.debit = 0;
      mle.particulars = cleanTallyParticulars(mle.particulars, false);
    }

    const isDebit = (Number(mle.debit) || 0) > 0;
    const formattedParticulars = cleanTallyParticulars(mle.particulars, isDebit);

    // CRITICAL: Only DEBIT manual entries (sales challan adjustments) override sales challans.
    // A Credit receipt (payment) referencing the challan number must NEVER suppress the challan debit!
    const isAdvanceOverride =
      !isDebit &&
      ((mle.payment_type && /advance/i.test(mle.payment_type)) ||
        (mle.particulars && /advance\s*payment/i.test(mle.particulars)));
    if (isDebit) {
      const refKey = (mle.voucher_no || '').trim().toLowerCase();
      const idKey = (mle.challan_id || '').toLowerCase();
      if (refKey) addedChallanKeys.add(refKey);
      if (idKey) addedChallanKeys.add(idKey);
    } else if (isAdvanceOverride) {
      const refKey = (mle.voucher_no || '').trim().toLowerCase();
      const idKey = (mle.challan_id || '').toLowerCase();
      if (refKey) addedChallanAdvanceKeys.add(refKey);
      if (idKey) addedChallanAdvanceKeys.add(idKey);
    }

    let linkedId = mle.challan_id;
    if (!linkedId && mle.voucher_no) {
      linkedId = challanLookup.get(mle.voucher_no.trim().toLowerCase());
    }

    const linkedChallan = linkedId ? challans.find((c) => c.id === linkedId) : undefined;
    let displayRef = mle.voucher_no;
    let displayParticulars = formattedParticulars;
    if (
      linkedChallan &&
      linkedChallan.challan_number &&
      mle.voucher_type !== 'goods_return' &&
      !(mle.id && mle.id.startsWith('vch_gr_')) &&
      displayRef &&
      /^(SH|CH)\//i.test(displayRef.trim()) &&
      displayRef.trim().toLowerCase() !== linkedChallan.challan_number.trim().toLowerCase()
    ) {
      const oldRef = displayRef.trim();
      displayRef = linkedChallan.challan_number.trim();
      if (displayParticulars && displayParticulars.includes(oldRef)) {
        displayParticulars = displayParticulars.replace(oldRef, displayRef);
      }
    }

    let isPaid = Boolean(mle.credit > 0);
    if (!isPaid && linkedId) {
      const ch = linkedChallan || challans.find((c) => c.id === linkedId || (c.challan_number && c.challan_number.trim().toLowerCase() === displayRef.trim().toLowerCase()));
      if (ch) {
        const paidSum = getChallanPaidSum(ch);
        isPaid = ch.payment_status === 'paid' || (Number(mle.debit) > 0 && paidSum + 0.01 >= Number(mle.debit));
      }
    }

    const revs = Array.isArray(mle.revision_history) && mle.revision_history.length > 0
      ? mle.revision_history[mle.revision_history.length - 1]
      : null;

    if (mle.voucher_type === 'goods_return' || (mle.id && mle.id.startsWith('vch_gr_'))) {
      if (mle.voucher_no) addedReturnKeys.add(mle.voucher_no.trim().toLowerCase());
      if (mle.id) addedReturnKeys.add(mle.id.replace(/^vch_gr_/, '').trim().toLowerCase());
    }

    rawEntries.push({
      date: mle.date,
      particulars: displayParticulars,
      reference: displayRef,
      voucher_type: mle.voucher_type === 'goods_return' || (mle.id && mle.id.startsWith('vch_gr_')) ? 'goods_return' : (isDebit ? 'sales_gst' : 'receipt'),
      source_type: mle.voucher_type === 'goods_return' || (mle.id && mle.id.startsWith('vch_gr_')) ? 'goods_return' : 'manual',
      manual_id: mle.id,
      return_id: mle.id && mle.id.startsWith('vch_gr_') ? mle.id.replace(/^vch_gr_/, '') : undefined,
      replacement_challan_id: (mle as any).replacement_challan_id,
      replacement_challan_number: (mle as any).replacement_challan_number,
      payment_type:
        !isDebit && (mle.payment_type === 'Sales GST' || mle.payment_type === 'Party Challan')
          ? 'Receipt'
          : (mle.payment_type || (isDebit ? 'Sales GST' : 'Receipt')),
      site_name: mle.site_name,
      debit: Number(mle.debit) || 0,
      credit: Number(mle.credit) || 0,
      challan_id: linkedId,
      is_paid: isPaid,
      ...(isAdvanceOverride ? { is_advance: true } : {}),
      created_at: mle.created_at,
      last_updated: mle.last_updated || (revs ? revs.timestamp : undefined),
      updated_by: mle.updated_by || (revs ? revs.edited_by : undefined),
      reason: mle.reason || (revs ? revs.reason : undefined),
      revision_history: mle.revision_history,
    });
  });

  // 2. Challans / Invoices -> DEBIT (Sales GST) - auto-fetched immediately upon creation
  challans.forEach((c) => {
    if (c.is_deleted || (c as any).is_cleared || (c as any).cleared_at || c.status === 'cancelled' || c.status === 'void') return;
    if (!isMatchCust(c.customer_id, c.customer_name)) {
      return;
    }

    // Delivery Approval Gate:
    // Only challans approved in Delivery Status by Admin enter the party ledger as Sales Debit.
    if (!isChallanApprovedForLedger(c)) return;

    if (options?.siteId && c.site_id && c.site_id !== options.siteId) return;
    if (!matchesSiteOption(c.site_name || c.delivery_address, c.delivery_address)) return;

    // Skip if already overridden by manual entry
    if (c.id && addedChallanKeys.has(c.id.toLowerCase())) return;
    if (c.challan_number && addedChallanKeys.has(c.challan_number.trim().toLowerCase())) return;
    if (c.reference_number && addedChallanKeys.has(c.reference_number.trim().toLowerCase())) return;

    const amt = (() => {
      if (c.total_amount != null && !isNaN(Number(c.total_amount))) {
        return Math.max(0, Number(c.total_amount));
      }
      const itemsSum = (c.items || []).reduce((s, it) => {
        if (it.amount != null && !isNaN(Number(it.amount))) return s + Number(it.amount);
        const q = Number(it.quantity) || 0;
        const r = Number(it.rate) || 0;
        const d = Number(it.discount_amount) || (Number(it.discount_percent) > 0 ? Math.round(((q * r * Number(it.discount_percent)) / 100) * 100) / 100 : 0);
        return s + Math.max(0, q * r - d);
      }, 0);
      const rawSub = itemsSum + (Number(c.transportation_charges) || 0) + (Number(c.loading_charges) || 0);
      const disc = Number(c.discount_amount) || (Number(c.discount_percent) > 0 ? Math.round(((rawSub * Number(c.discount_percent)) / 100) * 100) / 100 : 0);
      const sub = Math.max(0, rawSub - disc);
      const cgst = c.apply_gst ? (Number(c.cgst_amount) || (sub > 0 ? Math.round(sub * 0.09 * 100) / 100 : 0)) : 0;
      const sgst = c.apply_gst ? (Number(c.sgst_amount) || (sub > 0 ? Math.round(sub * 0.09 * 100) / 100 : 0)) : 0;
      const add9 = c.apply_additional_9 ? (Number(c.additional_9_amount) || (sub > 0 ? Math.round(sub * 0.09 * 100) / 100 : 0)) : 0;
      return Math.round((sub + cgst + sgst + add9) * 100) / 100;
    })();
    if (amt > 0) {
      if (c.id) addedChallanKeys.add(c.id.toLowerCase());
      if (c.challan_number) addedChallanKeys.add(c.challan_number.trim().toLowerCase());
      if (c.reference_number) addedChallanKeys.add(c.reference_number.trim().toLowerCase());

      const itemsCount = (c.items || []).length;
      let itemSummary = '';
      if (Array.isArray(c.items) && c.items.length > 0) {
        const itemNames = c.items
          .map((it) => {
            const desc = (it.item_description || it.brand || '').trim();
            const qty = it.quantity ? ` (${it.quantity} ${formatChallanQtyUnit(it.unit)})`.trim() : '';
            return `${desc}${qty}`.trim();
          })
          .filter(Boolean);
        if (itemNames.length > 0) {
          itemSummary = itemNames.slice(0, 3).join(', ') + (itemNames.length > 3 ? ` +${itemNames.length - 3} more` : '');
        }
      }

      const basePrefix = c.apply_gst ? 'To SALE GST 18%' : 'To SALE';
      const desc = (c as any).particulars && (c as any).particulars.trim()
        ? (c as any).particulars.trim()
        : itemSummary
          ? `${basePrefix}: ${itemSummary}`
          : `${basePrefix} (${itemsCount} items)`;

      const paidSum = getChallanPaidSum(c);
      const isPaid = Boolean(c.payment_status === 'paid' || (amt > 0 && paidSum + 0.01 >= amt));

      const revs = Array.isArray(c.revision_history) && c.revision_history.length > 0
        ? c.revision_history[c.revision_history.length - 1]
        : null;

      rawEntries.push({
        date: c.challan_date || c.created_at,
        particulars: desc,
        reference: c.challan_number,
        voucher_type: 'sales_gst',
        source_type: 'challan',
        payment_type: 'Sales GST',
        site_name: c.site_name || c.delivery_address || undefined,
        debit: amt,
        credit: 0,
        challan_id: c.id,
        is_paid: isPaid,
        paid_amount: paidSum,
        payment_status: isPaid ? 'paid' : (paidSum > 0 ? 'partial' : 'unpaid'),
        created_at: c.created_at || c.challan_date,
        last_updated: revs ? revs.timestamp : (c.updated_at && c.updated_at !== c.created_at ? c.updated_at : undefined),
        updated_by: revs ? revs.edited_by : undefined,
        reason: revs ? revs.reason : undefined,
        revision_history: c.revision_history,
      });
    }
  });

  // 3. Payments Received -> CREDIT (Receipt)
  payments.forEach((p) => {
    if ((p as any).is_cleared || (p as any).cleared_at || (p as any).is_deleted) return;
    if (!isMatchCust(p.customer_id, p.customer_name)) {
      return;
    }
    if (options?.siteId && p.site_id && p.site_id !== options.siteId) return;
    if (!matchesSiteOption(p.site_name, p.notes)) return;

    const amt = Number(p.amount) || 0;
    if (amt > 0) {
      // User-selected payment type & description according to payment_mode
      let paymentTypeLabel = 'Receipt';
      let particularsLabel = '';

      const mode = (p.payment_mode || '').toLowerCase();
      const isAdvPayment = Boolean((p as any).is_advance) || mode === 'advance' || mode === 'advance_payment' || /advance/i.test(p.notes || '');
      if (isAdvPayment) {
        if (p.challan_id) addedChallanAdvanceKeys.add(String(p.challan_id).toLowerCase());
        if (p.challan_number) addedChallanAdvanceKeys.add(String(p.challan_number).trim().toLowerCase());
      }
      if (isAdvPayment) {
        paymentTypeLabel = 'Advance Payment';
        particularsLabel = p.reference_no
          ? `By Advance Payment (${p.reference_no})`
          : 'By Advance Payment';
      } else if (mode === 'upi') {
        paymentTypeLabel = 'UPI';
        particularsLabel = p.reference_no
          ? `By UPI (${p.reference_no})`
          : 'By UPI Payment';
      } else if (mode === 'cash') {
        paymentTypeLabel = 'Cash';
        particularsLabel = p.reference_no
          ? `By Cash (${p.reference_no})`
          : 'By Cash Payment';
      } else if (mode === 'cheque') {
        paymentTypeLabel = 'Cheque';
        particularsLabel = p.reference_no
          ? `By Cheque (${p.reference_no})`
          : 'By Cheque Payment';
      } else if (mode === 'bank_transfer') {
        paymentTypeLabel = 'Bank Transfer';
        particularsLabel = p.reference_no?.includes('HDFC')
          ? p.reference_no
          : (p.reference_no ? `By HDFC Bank (${p.reference_no})` : 'By HDFC BANK-50200003880041');
      } else {
        paymentTypeLabel = 'Receipt';
        particularsLabel = p.reference_no
          ? `By Receipt (${p.reference_no})`
          : 'By Bank/Receipt';
      }

      rawEntries.push({
        date: p.payment_date || p.created_at,
        particulars: particularsLabel,
        reference: p.receipt_number || p.reference_no || 'REC',
        voucher_type: 'receipt',
        source_type: 'payment',
        payment_type: paymentTypeLabel,
        site_name: p.site_name || undefined,
        debit: 0,
        credit: amt,
        payment_id: p.id,
        is_paid: true,
        ...(isAdvPayment ? { is_advance: true } : {}),
        paid_amount: amt,
        payment_status: 'paid',
        created_at: p.created_at || p.payment_date,
      });
    }
  });

  // 3B. Advance Payments recorded on Challans ONLY (never quotations) -> CREDIT (Green Advance Payment)
  challans.forEach((c) => {
    if (c.is_deleted || (c as any).is_cleared || (c as any).cleared_at || c.status === 'cancelled' || c.status === 'void') return;
    if (!isMatchCust(c.customer_id, c.customer_name)) return;
    if (options?.siteId && c.site_id && c.site_id !== options.siteId) return;
    if (!matchesSiteOption(c.site_name || c.delivery_address, c.delivery_address)) return;

    const advAmt = Number(c.advance_payment) || 0;
    if (advAmt > 0) {
      const cIdL = (c.id || '').toLowerCase();
      const cNumL = (c.challan_number || '').trim().toLowerCase();
      if ((cIdL && addedChallanAdvanceKeys.has(cIdL)) || (cNumL && addedChallanAdvanceKeys.has(cNumL))) {
        return;
      }
      rawEntries.push({
        date: c.challan_date || c.created_at,
        particulars: `By Advance Payment (${c.challan_number})`,
        reference: c.challan_number,
        voucher_type: 'receipt',
        source_type: 'payment',
        payment_type: 'Advance Payment',
        site_name: c.site_name || c.delivery_address || undefined,
        debit: 0,
        credit: advAmt,
        challan_id: c.id,
        is_paid: true,
        is_advance: true,
        paid_amount: advAmt,
        payment_status: 'paid',
        created_at: c.created_at || c.challan_date,
      });
    }
  });

  // 4. Goods Returns -> CREDIT
  goodsReturns.forEach((gr) => {
    if ((gr as any).is_cleared || (gr as any).cleared_at || (gr as any).is_deleted) return;
    if (!isMatchCust(gr.customer_id, gr.customer_name)) {
      return;
    }
    if (options?.siteId && gr.site_id && gr.site_id !== options.siteId) return;
    if (!matchesSiteOption(gr.site_name, gr.challan_number)) return;

    // Skip if already included via manual credit note vch_gr_* so we never double-count
    const grIdL = (gr.id || '').trim().toLowerCase();
    const grNumL = (gr.return_number || '').trim().toLowerCase();
    if ((grIdL && addedReturnKeys.has(grIdL)) || (grNumL && addedReturnKeys.has(grNumL))) {
      return;
    }
    if (grIdL) addedReturnKeys.add(grIdL);
    if (grNumL) addedReturnKeys.add(grNumL);

    const amt = Number(gr.total_return_amount) || 0;
    if (amt > 0) {
      const linkedChallanId = challanLookup.get(gr.challan_number.trim().toLowerCase());
      const origNo = gr.challan_number.trim().toLowerCase();
      const rep = challans.find(
        (c) =>
          !c.is_deleted &&
          ((c.reference_number && c.reference_number.trim().toLowerCase() === `repl/${origNo}`) ||
            (c.notes && c.notes.includes(gr.return_number)) ||
            (Boolean((c as any).is_goods_return) && c.customer_id === gr.customer_id && (c.notes?.includes(gr.challan_number) || c.reference_number?.includes(gr.challan_number))))
      );

      rawEntries.push({
        date: gr.return_date || gr.created_at,
        particulars: `By Goods Return [${gr.challan_number}]`,
        reference: gr.return_number,
        voucher_type: 'goods_return',
        source_type: 'goods_return',
        payment_type: 'Goods Return',
        site_name: gr.site_name || undefined,
        debit: 0,
        credit: amt,
        challan_id: linkedChallanId,
        return_id: gr.id,
        replacement_challan_id: rep?.id,
        replacement_challan_number: rep?.challan_number,
        created_at: gr.created_at || gr.return_date,
      });
    }
  });

  // 5. Site-wise Plus (+) -> DEBIT, Minus (-) -> CREDIT
  siteAdjustments.forEach((adj) => {
    if ((adj as any).is_cleared || (adj as any).cleared_at || (adj as any).is_deleted) return;
    if (!isMatchCust(adj.customer_id, adj.customer_name)) {
      return;
    }
    if (options?.siteId && adj.site_id && adj.site_id !== options.siteId) return;
    if (!matchesSiteOption(adj.site_name, adj.reason)) return;

    const amt = Number(adj.amount) || 0;
    if (amt <= 0) return;

    if (adj.type === 'plus') {
      rawEntries.push({
        date: adj.created_at.slice(0, 10),
        particulars: `To Adjustment (+): ${adj.reason}`,
        reference: adj.adjustment_number,
        voucher_type: 'site_plus',
        source_type: 'site_adjustment',
        payment_type: 'Debit Adjustment',
        site_name: adj.site_name,
        debit: amt,
        credit: 0,
        created_at: adj.created_at,
      });
    } else {
      rawEntries.push({
        date: adj.created_at.slice(0, 10),
        particulars: `By Adjustment (-): ${adj.reason}`,
        reference: adj.adjustment_number,
        voucher_type: 'site_minus',
        source_type: 'site_adjustment',
        payment_type: 'Credit Adjustment',
        site_name: adj.site_name,
        debit: 0,
        credit: amt,
        created_at: adj.created_at,
      });
    }
  });

  // Normalize entry dates once so sorting and YYYY-MM-DD range filtering handle ISO timestamps reliably
  rawEntries.forEach((e) => {
    e.date = normalizeDateYmd(e.date) || e.date;
  });

  // Sort raw entries chronologically downwards (oldest at top, newest at bottom)
  // On the same date/day: Debit entries first, then Credit entries below it
  rawEntries.sort((a, b) => {
    const da = new Date(a.date).getTime() || 0;
    const db = new Date(b.date).getTime() || 0;
    if (da !== db) return da - db;
    // Sequence: Debit first (weight 0), then Credit (weight 1)
    const aWeight = (a.debit || 0) > 0 ? 0 : 1;
    const bWeight = (b.debit || 0) > 0 ? 0 : 1;
    if (aWeight !== bWeight) return aWeight - bWeight;
    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
  });

  // Filter by voucher type first if specified (and site/type filters do not carry party-wide opening balances)
  const isSiteFiltered = Boolean(targetSiteLower || options?.siteId);
  const isTypeFiltered = Boolean(options?.typeFilter && options.typeFilter !== 'all');
  const fromYmd = options?.fromDate ? normalizeDateYmd(options.fromDate) : '';
  const toYmd = options?.toDate ? normalizeDateYmd(options.toDate) : '';

  let poolForPeriod = rawEntries;
  if (isTypeFiltered) {
    const tf = options!.typeFilter!.toLowerCase();
    if (tf.includes('challan') || tf.includes('party')) {
      poolForPeriod = poolForPeriod.filter(
        (e) =>
          e.source_type === 'challan' ||
          e.voucher_type === 'sales_gst' ||
          (e.payment_type || '').toLowerCase().includes('sales')
      );
    } else {
      poolForPeriod = poolForPeriod.filter((e) => (e.payment_type || '').toLowerCase().includes(tf));
    }
  }

  // 1. Calculate Period Opening Balance (Base opening balance + all transactions before fromDate when unfiltered by site/type)
  let periodOpeningBalance = (isSiteFiltered || isTypeFiltered) ? 0 : openingBalance;
  if (fromYmd && !isSiteFiltered && !isTypeFiltered) {
    let preDebits = 0;
    let preCredits = 0;
    poolForPeriod.forEach((e) => {
      if (e.date && e.date < fromYmd) {
        preDebits += e.debit;
        preCredits += e.credit;
      }
    });
    periodOpeningBalance = Math.round((openingBalance + preDebits - preCredits) * 100) / 100;
  }

  // 2. Filter by date range if provided
  let filtered = poolForPeriod;
  if (fromYmd) {
    filtered = filtered.filter((e) => !e.date || e.date >= fromYmd);
  }
  if (toYmd) {
    filtered = filtered.filter((e) => !e.date || e.date <= toYmd);
  }

  // 3. Calculate Running Balance starting from periodOpeningBalance
  let running = periodOpeningBalance;
  let totalDebit = 0;
  let totalCredit = 0;

  const entries: CustomerLedgerEntry[] = filtered.map((item, idx) => {
    running = Math.round((running + item.debit - item.credit) * 100) / 100;
    totalDebit += item.debit;
    totalCredit += item.credit;

    return {
      id: `led_${idx}_${item.reference}`,
      date: item.date,
      particulars: item.particulars,
      reference: item.reference,
      voucher_type: item.voucher_type,
      source_type: item.source_type,
      payment_type: item.payment_type || (item.debit > 0 ? 'Sales GST' : 'Receipt'),
      site_name: item.site_name,
      debit: item.debit,
      credit: item.credit,
      running_balance: running,
      challan_id: item.challan_id,
      payment_id: item.payment_id,
      return_id: item.return_id,
      manual_id: item.manual_id,
      replacement_challan_id: item.replacement_challan_id,
      replacement_challan_number: item.replacement_challan_number,
      is_paid: item.is_paid,
      is_advance: item.is_advance,
      paid_amount: item.paid_amount,
      payment_status: item.payment_status,
      last_updated: item.last_updated,
      updated_by: item.updated_by,
      reason: item.reason,
      revision_history: item.revision_history,
    };
  });

  // Site-wise verified calculations
  let verifiedSiteDebits = 0;
  let verifiedSiteCredits = 0;

  customerSites.forEach((s) => {
    if (s.is_verified) {
      verifiedSiteDebits += Number(s.debit_adjustment) || 0;
      verifiedSiteCredits += Number(s.credit_adjustment) || 0;
    }
  });

  const finalClosingBalance = Math.round(running * 100) / 100;
  const is_account_settled = finalClosingBalance <= 0;

  return {
    openingBalance: periodOpeningBalance,
    totalDebit: Math.round(totalDebit * 100) / 100,
    totalCredit: Math.round(totalCredit * 100) / 100,
    closingBalance: finalClosingBalance,
    verifiedSiteDebits: Math.round(verifiedSiteDebits * 100) / 100,
    verifiedSiteCredits: Math.round(verifiedSiteCredits * 100) / 100,
    netVerifiedSiteAdjustment: 0,
    verifiedClosingBalance: finalClosingBalance,
    is_account_settled,
    entries,
    sites: customerSites,
  };
}

export interface UnifiedCollectionItem {
  id: string;
  receipt_number: string;
  payment_date: string;
  customer_id: string;
  customer_name: string;
  site_id?: string | null;
  site_name?: string | null;
  challan_id?: string | null;
  challan_number?: string | null;
  amount: number;
  payment_mode: string;
  mode_label: string;
  reference_no?: string | null;
  notes?: string | null;
  source: 'payment' | 'challan_advance' | 'ledger_entry';
  is_advance: boolean;
  created_by?: string | null;
  created_at?: string;
}

/**
 * Compute Overall Ledger Calculation Summary for All Parties
 */
export function computeAllPartiesLedgerSummary(options?: {
  includeEntries?: boolean;
  includeCollectionsList?: boolean;
}): {
  summary: {
    totalParties: number;
    totalDebit: number;
    totalCredit: number;
    totalOutstanding: number;
    totalReceivable: number;
    totalPayable: number;
    monthlyCollections: Record<string, number>;
    monthlyAdvanceCollections: Record<string, number>;
  };
  parties: Array<{
    id: string;
    name: string;
    business_name: string;
    contact_person: string;
    phone: string;
    is_architect: boolean;
    credit_status: string;
    sites_count: number;
    sites: string[];
    opening_balance: number;
    total_debit: number;
    total_credit: number;
    closing_balance: number;
    last_activity_date?: string;
    included_refs?: string[];
    entries?: CustomerLedgerEntry[];
  }>;
  collections?: UnifiedCollectionItem[];
} {
  const allCusts = getAllCustomers();
  const allChallans = getAllChallans();
  const allPayments = getPayments();
  const allGoodsReturns = getGoodsReturns();
  const allSiteAdjustments = getSiteAdjustments();
  const allManualEntries = getManualLedgerEntries();
  const allQuotations = getAllQuotations();
  const allCustomerSites = getCustomerSites();

  // Pre-bucket collections once by customer ID/name so 275 parties compute in O(N) instead of O(N*M)
  const buildBucketIndex = <T extends Record<string, any>>(items: T[]) => {
    const byKey = new Map<string, T[]>();
    const unkeyedOrSpecial: T[] = [];
    const pushKey = (k: string | undefined | null, item: T) => {
      const clean = (k || '').trim().toLowerCase();
      if (!clean) return;
      let arr = byKey.get(clean);
      if (!arr) {
        arr = [];
        byKey.set(clean, arr);
      }
      arr.push(item);
    };
    for (const item of items) {
      if (!item) continue;
      const cId = String(item.customer_id || '').trim().toLowerCase();
      const cName = String(item.customer_name || '').trim().toLowerCase();
      if (!cId && !cName) {
        unkeyedOrSpecial.push(item);
        continue;
      }
      if (cName.includes('r k') || cName.includes('rk sales') || cId.includes('rk')) {
        unkeyedOrSpecial.push(item);
      }
      pushKey(cId, item);
      if (cName && cName !== cId) pushKey(cName, item);
    }
    return {
      forCustomer: (c: Customer): T[] => {
        const seen = new Set<T>();
        const out: T[] = [];
        const addAll = (arr?: T[]) => {
          if (!arr) return;
          for (const it of arr) {
            if (!seen.has(it)) {
              seen.add(it);
              out.push(it);
            }
          }
        };
        if (c.id) addAll(byKey.get(c.id.trim().toLowerCase()));
        if (c.name) addAll(byKey.get(c.name.trim().toLowerCase()));
        if (c.business_name) addAll(byKey.get(c.business_name.trim().toLowerCase()));
        if (c.company_name) addAll(byKey.get(c.company_name.trim().toLowerCase()));
        addAll(unkeyedOrSpecial);
        return out;
      },
    };
  };

  const challansIdx = buildBucketIndex(allChallans);
  const paymentsIdx = buildBucketIndex(allPayments);
  const returnsIdx = buildBucketIndex(allGoodsReturns);
  const adjIdx = buildBucketIndex(allSiteAdjustments);
  const manualIdx = buildBucketIndex(allManualEntries);
  const quotesIdx = buildBucketIndex(allQuotations);
  const sitesIdx = buildBucketIndex(allCustomerSites);

  let totDebit = 0;
  let totCredit = 0;
  let totOutstanding = 0;
  let totReceivable = 0;
  let totPayable = 0;

  const monthlyCollections: Record<string, number> = {};
  const monthlyAdvanceCollections: Record<string, number> = {};
  const collectionsList: UnifiedCollectionItem[] = [];
  const seenCollectionKeys = new Set<string>();
  const manualAdvanceChallanIds = new Set<string>();

  const paymentById = new Map<string, PaymentRecord>();
  for (const p of allPayments) {
    if (p?.id) paymentById.set(p.id, p);
  }
  const challanById = new Map<string, Challan>();
  for (const ch of allChallans) {
    if (ch?.id) challanById.set(ch.id, ch);
  }
  const manualById = new Map<string, ManualLedgerEntry>();
  for (const mle of allManualEntries) {
    if (mle?.id) manualById.set(mle.id, mle);
  }

  const toCollectionMonth = (raw?: string | null): string => {
    if (!raw) return '';
    const s = String(raw).trim();
    if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7);
    const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/);
    if (dmy) return `${dmy[3]}-${dmy[2]}`;
    const dt = new Date(s);
    return !isNaN(dt.getTime()) ? dt.toISOString().slice(0, 7) : '';
  };

  const normalizeCollectionMode = (rawMode?: string | null, isAdv?: boolean): string => {
    if (isAdv) return 'advance';
    const m = String(rawMode || '').toLowerCase().trim();
    if (m.includes('upi')) return 'upi';
    if (m.includes('cash')) return 'cash';
    if (m.includes('cheque')) return 'cheque';
    if (m.includes('bank') || m.includes('neft') || m.includes('rtgs') || m.includes('hdfc')) {
      return 'bank_transfer';
    }
    return 'other';
  };

  const recordCollection = (
    key: string,
    month: string,
    amount: number,
    isAdvance: boolean,
    itemBuilder?: () => UnifiedCollectionItem
  ) => {
    if (!month || !/^\d{4}-\d{2}$/.test(month) || amount <= 0) return;
    if (seenCollectionKeys.has(key)) return;
    seenCollectionKeys.add(key);
    monthlyCollections[month] = Math.round(((monthlyCollections[month] || 0) + amount) * 100) / 100;
    if (isAdvance) {
      monthlyAdvanceCollections[month] =
        Math.round(((monthlyAdvanceCollections[month] || 0) + amount) * 100) / 100;
    }
    if (options?.includeCollectionsList && itemBuilder) {
      collectionsList.push(itemBuilder());
    }
  };

  const parties = allCusts.map((c) => {
    const l = computeCustomerLedger(c.id, {
      customerName: c.name || c.business_name,
      allChallans: challansIdx.forCustomer(c),
      customers: [c],
      payments: paymentsIdx.forCustomer(c),
      goodsReturns: returnsIdx.forCustomer(c),
      siteAdjustments: adjIdx.forCustomer(c),
      manualEntries: manualIdx.forCustomer(c),
      quotations: quotesIdx.forCustomer(c),
      allCustomerSites: sitesIdx.forCustomer(c),
    });

    const dr = Math.round(l.totalDebit * 100) / 100;
    const cr = Math.round(l.totalCredit * 100) / 100;
    const bal = Math.round(l.closingBalance * 100) / 100;

    totDebit += dr;
    totCredit += cr;
    totOutstanding += bal;
    if (bal > 0) totReceivable += bal;
    else if (bal < 0) totPayable += Math.abs(bal);

    for (const e of l.entries || []) {
      const creditAmt = Number(e.credit) || 0;
      if (creditAmt <= 0) continue;
      if (e.source_type === 'goods_return' || e.voucher_type === 'goods_return') continue;
      if (e.manual_id && e.manual_id.startsWith('vch_gr_')) continue;
      const ptLower = (e.payment_type || '').toLowerCase();
      const partLower = (e.particulars || '').toLowerCase();
      if (ptLower.includes('goods return') || partLower.includes('goods return')) continue;

      const isAdv = Boolean(e.is_advance) || /advance/i.test(`${ptLower} ${partLower}`);
      const isCollection =
        e.source_type === 'payment' ||
        (e.source_type === 'manual' &&
          (isAdv || /advance|cash|upi|cheque|bank|hdfc|receipt|payment/i.test(`${ptLower} ${partLower}`)));

      if (!isCollection) continue;

      if (isAdv && e.challan_id) {
        manualAdvanceChallanIds.add(String(e.challan_id).toLowerCase());
      }
      if (isAdv && e.reference) {
        manualAdvanceChallanIds.add(String(e.reference).trim().toLowerCase());
      }

      const month = toCollectionMonth(e.date || e.created_at);
      const dedupeKey = e.payment_id
        ? `pay:${e.payment_id}`
        : e.manual_id
        ? `mle:${e.manual_id}`
        : isAdv && e.challan_id
        ? `chadv:${e.challan_id}`
        : `ref:${c.id}:${month}:${e.reference}:${creditAmt}:${partLower}`;

      recordCollection(dedupeKey, month, creditAmt, isAdv, () => {
        const payRec = e.payment_id ? paymentById.get(e.payment_id) : undefined;
        const chRec = e.challan_id ? challanById.get(e.challan_id) : undefined;
        const mleRec = e.manual_id ? manualById.get(e.manual_id) : undefined;
        const custLabel = c.business_name || c.name || payRec?.customer_name || chRec?.customer_name || 'Party';
        const dateStr = String(e.date || e.created_at || '').slice(0, 10);

        if (payRec) {
          return {
            id: payRec.id,
            receipt_number: payRec.receipt_number || e.reference || 'REC',
            payment_date: (payRec.payment_date || dateStr).slice(0, 10),
            customer_id: c.id,
            customer_name: payRec.customer_name || custLabel,
            site_id: payRec.site_id || null,
            site_name: payRec.site_name || e.site_name || null,
            challan_id: payRec.challan_id || chRec?.id || null,
            challan_number: payRec.challan_number || chRec?.challan_number || null,
            amount: creditAmt,
            payment_mode: normalizeCollectionMode(payRec.payment_mode, isAdv),
            mode_label: isAdv ? 'ADVANCE PAYMENT' : String(payRec.payment_mode || 'RECEIPT').replace(/_/g, ' ').toUpperCase(),
            reference_no: payRec.reference_no || null,
            notes: payRec.notes || e.particulars || null,
            source: 'payment',
            is_advance: isAdv,
            created_by: payRec.created_by,
            created_at: payRec.created_at || payRec.payment_date,
          };
        }
        if (mleRec) {
          return {
            id: mleRec.id,
            receipt_number: mleRec.voucher_no || e.reference || 'LED-REC',
            payment_date: (mleRec.date || dateStr).slice(0, 10),
            customer_id: c.id,
            customer_name: mleRec.customer_name || custLabel,
            site_id: null,
            site_name: mleRec.site_name || e.site_name || null,
            challan_id: chRec?.id || mleRec.challan_id || null,
            challan_number: chRec?.challan_number || (/^(SH|CH)\//i.test(e.reference || '') ? e.reference : null),
            amount: creditAmt,
            payment_mode: normalizeCollectionMode(mleRec.payment_type || e.payment_type, isAdv),
            mode_label: isAdv ? 'ADVANCE (LEDGER)' : String(mleRec.payment_type || e.payment_type || 'LEDGER RECEIPT').toUpperCase(),
            reference_no: mleRec.voucher_no || e.reference || null,
            notes: `${e.particulars || mleRec.particulars || 'Party Ledger Receipt'}${mleRec.created_by ? ` • By ${mleRec.created_by}` : ''}`,
            source: 'ledger_entry',
            is_advance: isAdv,
            created_by: mleRec.created_by,
            created_at: mleRec.created_at || mleRec.date,
          };
        }
        if (chRec && isAdv) {
          const staffName = chRec.prepared_by || chRec.created_by;
          return {
            id: `chadv_${chRec.id}`,
            receipt_number: `ADV / ${chRec.challan_number}`,
            payment_date: (chRec.challan_date || dateStr).slice(0, 10),
            customer_id: c.id,
            customer_name: chRec.customer_name || custLabel,
            site_id: chRec.site_id || null,
            site_name: chRec.site_name || chRec.delivery_address || e.site_name || null,
            challan_id: chRec.id,
            challan_number: chRec.challan_number,
            amount: creditAmt,
            payment_mode: 'advance',
            mode_label: 'ADVANCE (CHALLAN)',
            reference_no: chRec.reference_number || chRec.challan_number,
            notes: `Advance received on Challan ${chRec.challan_number}${staffName ? ` • By ${staffName}` : ''}`,
            source: 'challan_advance',
            is_advance: true,
            created_by: staffName,
            created_at: chRec.created_at || chRec.challan_date,
          };
        }
        return {
          id: `col_${c.id}_${e.reference}_${month}`,
          receipt_number: e.reference ? `ADV / ${e.reference}` : 'ADVANCE',
          payment_date: dateStr,
          customer_id: c.id,
          customer_name: custLabel,
          site_id: null,
          site_name: e.site_name || null,
          challan_id: chRec?.id || null,
          challan_number: chRec?.challan_number || (/^(SH|CH)\//i.test(e.reference || '') ? e.reference : null),
          amount: creditAmt,
          payment_mode: normalizeCollectionMode(e.payment_type, isAdv),
          mode_label: isAdv ? 'ADVANCE RECEIPT' : String(e.payment_type || 'COLLECTION').toUpperCase(),
          reference_no: e.reference || null,
          notes: e.particulars || 'Collection',
          source: isAdv ? 'challan_advance' : 'ledger_entry',
          is_advance: isAdv,
          created_at: e.created_at || e.date,
        };
      });
    }

    const siteNames = (l.sites || []).map((s) => s.site_name).filter(Boolean);
    const lastEntry = l.entries && l.entries.length > 0 ? l.entries[l.entries.length - 1] : undefined;
    const includedRefs = Array.from(
      new Set(
        (l.entries || [])
          .flatMap((e) => [e.challan_id, e.reference, e.manual_id])
          .filter((v): v is string => Boolean(v && String(v).trim()))
          .map((v) => String(v).trim().toLowerCase())
      )
    );

    return {
      id: c.id,
      name: c.name || c.business_name || 'Party',
      business_name: c.business_name || c.name || 'Party',
      contact_person: c.contact_person || '',
      phone: c.phone || '',
      is_architect: Boolean(c.is_architect || c.customer_type === 'architect'),
      credit_status: c.credit_status || 'credit',
      sites_count: siteNames.length,
      sites: siteNames,
      opening_balance: Math.round((Number(l.openingBalance) || 0) * 100) / 100,
      total_debit: dr,
      total_credit: cr,
      closing_balance: bal,
      last_activity_date: lastEntry?.date,
      included_refs: includedRefs,
      ...(options?.includeEntries ? { entries: l.entries || [] } : {}),
    };
  });

  // Ensure walk-in/unmatched payments & challan advance_payments are also included cleanly
  for (const p of allPayments) {
    if (!p || (p as any).is_cleared || (p as any).cleared_at || (p as any).is_deleted) continue;
    const amt = Number(p.amount) || 0;
    if (amt <= 0) continue;
    const mode = (p.payment_mode || '').toLowerCase();
    const isAdv = Boolean((p as any).is_advance) || mode === 'advance' || mode === 'advance_payment' || /advance/i.test(p.notes || '');
    if (isAdv && p.challan_id) manualAdvanceChallanIds.add(String(p.challan_id).toLowerCase());
    if (isAdv && p.challan_number) manualAdvanceChallanIds.add(String(p.challan_number).trim().toLowerCase());
    recordCollection(`pay:${p.id}`, toCollectionMonth(p.payment_date || p.created_at), amt, isAdv, () => ({
      id: p.id,
      receipt_number: p.receipt_number || 'REC',
      payment_date: (p.payment_date || p.created_at || '').slice(0, 10),
      customer_id: p.customer_id || '',
      customer_name: p.customer_name || 'Walk-in Customer',
      site_id: p.site_id || null,
      site_name: p.site_name || null,
      challan_id: p.challan_id || null,
      challan_number: p.challan_number || null,
      amount: amt,
      payment_mode: normalizeCollectionMode(p.payment_mode, isAdv),
      mode_label: isAdv ? 'ADVANCE PAYMENT' : String(p.payment_mode || 'RECEIPT').replace(/_/g, ' ').toUpperCase(),
      reference_no: p.reference_no || null,
      notes: p.notes || null,
      source: 'payment',
      is_advance: isAdv,
      created_by: p.created_by,
      created_at: p.created_at || p.payment_date,
    }));
  }
  for (const c of allChallans) {
    if (!c || c.is_deleted || (c as any).is_cleared || (c as any).cleared_at || c.status === 'cancelled' || c.status === 'void') continue;
    const advAmt = Number(c.advance_payment) || 0;
    if (advAmt <= 0) continue;
    const cIdL = (c.id || '').toLowerCase();
    const cNumL = (c.challan_number || '').trim().toLowerCase();
    if ((cIdL && manualAdvanceChallanIds.has(cIdL)) || (cNumL && manualAdvanceChallanIds.has(cNumL))) continue;
    const staffName = c.prepared_by || c.created_by;
    recordCollection(`chadv:${c.id}`, toCollectionMonth(c.challan_date || c.created_at), advAmt, true, () => ({
      id: `chadv_${c.id}`,
      receipt_number: `ADV / ${c.challan_number}`,
      payment_date: (c.challan_date || c.created_at || '').slice(0, 10),
      customer_id: c.customer_id || '',
      customer_name: c.customer_name || 'Walk-in Customer',
      site_id: c.site_id || null,
      site_name: c.site_name || c.delivery_address || null,
      challan_id: c.id,
      challan_number: c.challan_number,
      amount: advAmt,
      payment_mode: 'advance',
      mode_label: 'ADVANCE (CHALLAN)',
      reference_no: c.reference_number || c.challan_number,
      notes: `Advance received on Challan ${c.challan_number}${staffName ? ` • By ${staffName}` : ''}`,
      source: 'challan_advance',
      is_advance: true,
      created_by: staffName,
      created_at: c.created_at || c.challan_date,
    }));
  }

  if (options?.includeCollectionsList) {
    collectionsList.sort(
      (a, b) =>
        new Date(b.payment_date || b.created_at || 0).getTime() -
        new Date(a.payment_date || a.created_at || 0).getTime()
    );
  }

  return {
    summary: {
      totalParties: parties.length,
      totalDebit: Math.round(totDebit * 100) / 100,
      totalCredit: Math.round(totCredit * 100) / 100,
      totalOutstanding: Math.round(totOutstanding * 100) / 100,
      totalReceivable: Math.round(totReceivable * 100) / 100,
      totalPayable: Math.round(totPayable * 100) / 100,
      monthlyCollections,
      monthlyAdvanceCollections,
    },
    parties,
    ...(options?.includeCollectionsList ? { collections: collectionsList } : {}),
  };
}

// ----------------------------------------------------
// 10. SITE-WISE SUMMARY & PLUS/MINUS CALCULATION
// ----------------------------------------------------
export function computeSiteAccounting(
  siteId: string,
  siteName: string,
  customerId: string,
  customerName: string
): SiteAccountingSummary {
  const challans = getAllChallans();
  const payments = getPayments();
  const returns = getGoodsReturns();
  const adjustments = getSiteAdjustments();

  const siteChallans = challans.filter(
    (c) =>
      !c.is_deleted &&
      c.status !== 'cancelled' &&
      c.status !== 'void' &&
      ((c.site_id && c.site_id === siteId) ||
        (c.site_name && c.site_name.toLowerCase() === siteName.toLowerCase()) ||
        (c.customer_id === customerId && c.delivery_address?.toLowerCase().includes(siteName.toLowerCase())))
  );

  const sitePayments = payments.filter(
    (p) =>
      (p.site_id && p.site_id === siteId) ||
      (p.site_name && p.site_name.toLowerCase() === siteName.toLowerCase())
  );

  const siteReturns = returns.filter(
    (r) =>
      (r.site_id && r.site_id === siteId) ||
      (r.site_name && r.site_name.toLowerCase() === siteName.toLowerCase())
  );

  const sitePlus = adjustments.filter(
    (a) =>
      a.type === 'plus' &&
      ((a.site_id && a.site_id === siteId) ||
        (a.site_name && a.site_name.toLowerCase() === siteName.toLowerCase()))
  );

  const siteMinus = adjustments.filter(
    (a) =>
      a.type === 'minus' &&
      ((a.site_id && a.site_id === siteId) ||
        (a.site_name && a.site_name.toLowerCase() === siteName.toLowerCase()))
  );

  const totalChallan = siteChallans.reduce((s, c) => s + (Number(c.total_amount) || 0), 0);
  const totalPay = sitePayments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const totalRet = siteReturns.reduce((s, r) => s + (Number(r.total_return_amount) || 0), 0);
  const totalPlus = sitePlus.reduce((s, a) => s + (Number(a.amount) || 0), 0);
  const totalMinus = siteMinus.reduce((s, a) => s + (Number(a.amount) || 0), 0);

  const opening = 0;
  // Opening + Challans + PLUS - Payments - MINUS - Returns = Closing
  const closing = Math.round((opening + totalChallan + totalPlus - totalPay - totalMinus - totalRet) * 100) / 100;

  return {
    siteId,
    siteName,
    siteAddress: '',
    customerId,
    customerName,
    openingBalance: opening,
    totalChallanAmount: Math.round(totalChallan * 100) / 100,
    challanCount: siteChallans.length,
    totalPlusEntries: Math.round(totalPlus * 100) / 100,
    totalPlusAdjustments: Math.round(totalPlus * 100) / 100,
    totalMinusEntries: Math.round(totalMinus * 100) / 100,
    totalMinusAdjustments: Math.round(totalMinus * 100) / 100,
    totalPayments: Math.round(totalPay * 100) / 100,
    totalPaymentsReceived: Math.round(totalPay * 100) / 100,
    totalReturns: Math.round(totalRet * 100) / 100,
    totalGoodsReturns: Math.round(totalRet * 100) / 100,
    closingOutstanding: closing,
    closingOutstandingBalance: closing,
  };
}

// ----------------------------------------------------
// 11. 45-DAY PAYMENT LIMIT & CREDIT CONTROL
// ----------------------------------------------------
export function checkCustomerCreditStatus(
  customer: Customer,
  allChallans?: Challan[],
  precomputed?: {
    ledger?: LedgerComputationResult;
    exceptions?: CreditException[];
    allCustomers?: Customer[];
    payments?: PaymentRecord[];
    goodsReturns?: GoodsReturn[];
    siteAdjustments?: SiteAdjustment[];
    manualEntries?: ManualLedgerEntry[];
    allCustomerSites?: CustomerSite[];
  }
): CustomerCreditStatus {
  const isNoCredit =
    customer.credit_status === 'no_credit' ||
    customer.credit_days === 0 ||
    (customer.credit_limit !== undefined && Number(customer.credit_limit) === 0);

  // If No Credit customer, policy strictly allows max 3 days before alert & billing block
  const creditDays = isNoCredit ? 3 : (Number(customer.credit_days) || 45);
  const creditLimit = isNoCredit ? 0 : (Number(customer.credit_limit) || 200000);
  const ledger =
    precomputed?.ledger ||
    computeCustomerLedger(customer.id, {
      customerName: customer.business_name || customer.name,
      allChallans,
      customers: precomputed?.allCustomers || [customer],
      payments: precomputed?.payments,
      goodsReturns: precomputed?.goodsReturns,
      siteAdjustments: precomputed?.siteAdjustments,
      manualEntries: precomputed?.manualEntries,
      allCustomerSites: precomputed?.allCustomerSites,
    });

  const totalOutstanding = ledger.closingBalance;
  const now = new Date();
  const msPerDay = 24 * 60 * 60 * 1000;

  // Find unpaid challans older than creditDays
  const challans = allChallans || getAllChallans();
  const cNameLower = (customer.business_name || customer.name || '').trim().toLowerCase();
  const custChallans = challans
    .filter(
      (c) =>
        (c.customer_id === customer.id || (cNameLower && c.customer_name?.trim().toLowerCase() === cNameLower)) &&
        !c.is_deleted &&
        c.status !== 'cancelled' &&
        c.status !== 'void'
    )
    .sort((a, b) => new Date(a.challan_date).getTime() - new Date(b.challan_date).getTime());

  let oldestOverdueDate: string | undefined = undefined;
  let maxDaysOverdue = 0;

  if (totalOutstanding > 0) {
    // If closing balance is positive, examine earliest orders
    for (const c of custChallans) {
      const cDate = new Date(c.challan_date);
      if (isNaN(cDate.getTime())) continue;

      const diffDays = Math.floor((now.getTime() - cDate.getTime()) / msPerDay);
      if (diffDays > creditDays) {
        if (!oldestOverdueDate) {
          oldestOverdueDate = c.challan_date;
        }
        if (diffDays > maxDaysOverdue) {
          maxDaysOverdue = diffDays;
        }
      }
    }
  }

  const isOverdue = maxDaysOverdue > creditDays;
  const isOverLimit = !isNoCredit && creditLimit > 0 && totalOutstanding > creditLimit;
  const hasException = hasActiveCreditException(
    customer.id,
    precomputed?.exceptions,
    customer.business_name || customer.name
  );

  let isBlocked = false;
  let blockReason = '';

  const hasExplicitManualBlock = Boolean(
    customer.is_credit_blocked &&
      (customer.credit_block_reason || customer.credit_status !== 'no_credit')
  );

  if (hasExplicitManualBlock) {
    isBlocked = true;
    blockReason = customer.credit_block_reason || 'Manually blocked by administration';
  } else if (!hasException) {
    if (isNoCredit && totalOutstanding > 0 && maxDaysOverdue > 3) {
      isBlocked = true;
      blockReason = `NO CREDIT ALERT: Payment pending for ${maxDaysOverdue} days (> 3 days cash/advance limit). Outstanding: ₹${totalOutstanding.toLocaleString('en-IN')}`;
    } else if (isOverdue && isOverLimit) {
      isBlocked = true;
      blockReason = `Overdue payment (${maxDaysOverdue} days > ${creditDays} days limit) & Outstanding (₹${totalOutstanding.toLocaleString('en-IN')}) exceeds credit limit (₹${creditLimit.toLocaleString('en-IN')})`;
    } else if (isOverdue) {
      isBlocked = true;
      blockReason = isNoCredit
        ? `NO CREDIT ALERT: Payment pending for ${maxDaysOverdue} days (> 3 days cash/advance limit)`
        : `Overdue payment: ${maxDaysOverdue} days since order on ${oldestOverdueDate} (allowed ${creditDays} days)`;
    } else if (isOverLimit) {
      isBlocked = true;
      blockReason = `Credit limit exceeded: Outstanding ₹${totalOutstanding.toLocaleString('en-IN')} exceeds limit ₹${creditLimit.toLocaleString('en-IN')}`;
    }
  }

  return {
    customerId: customer.id,
    customerName: customer.business_name || customer.name || 'Customer',
    creditDays,
    creditLimit,
    totalOutstanding,
    isOverdue,
    oldestOverdueDate,
    daysOverdue: maxDaysOverdue,
    isOverLimit,
    isBlocked,
    isNoCredit,
    blockReason: isBlocked ? blockReason : undefined,
    hasException,
    hasActiveException: hasException,
    canCreateChallan: !isBlocked,
  };
}

/**
 * Fast O(N) Credit Status computation across all unique customer parties.
 * Pre-buckets all collections once so 400+ customers evaluate in <100ms without
 * N*M file reads or nested full-array scans, and merges duplicate customer records.
 */
export function computeAllCreditStatuses(externalCustomers?: Customer[]): {
  statuses: CustomerCreditStatus[];
  exceptions: CreditException[];
} {
  const rawCusts = externalCustomers || getAllCustomers();
  const allChallans = getAllChallans();
  const allPayments = getPayments();
  const allGoodsReturns = getGoodsReturns();
  const allSiteAdjustments = getSiteAdjustments();
  const allManualEntries = getManualLedgerEntries();
  const allCustomerSites = getCustomerSites();
  const exceptions = getCreditExceptions();

  // Deduplicate exact same party names cleanly (keep richest record)
  const dedupedMap = new Map<string, Customer>();
  for (const c of rawCusts) {
    if (!c || !c.id) continue;
    const normName = (c.business_name || c.name || '').trim().toLowerCase();
    const key = normName || c.id.toLowerCase();
    const prev = dedupedMap.get(key);
    if (!prev) {
      dedupedMap.set(key, c);
    } else {
      const score = (x: Customer) =>
        (Array.isArray(x.material_rates) ? x.material_rates.length * 10 : 0) +
        (Array.isArray(x.sites) ? x.sites.length * 5 : 0) +
        (x.updated_at ? 1 : 0);
      dedupedMap.set(key, score(c) > score(prev) ? c : prev);
    }
  }
  const uniqueCustomers = Array.from(dedupedMap.values());

  const buildIndex = <T extends Record<string, any>>(items: T[]) => {
    const byKey = new Map<string, T[]>();
    const pushKey = (k: string | undefined | null, item: T) => {
      const clean = (k || '').trim().toLowerCase();
      if (!clean) return;
      let arr = byKey.get(clean);
      if (!arr) {
        arr = [];
        byKey.set(clean, arr);
      }
      arr.push(item);
    };
    for (const item of items) {
      if (!item) continue;
      const cId = String(item.customer_id || '').trim().toLowerCase();
      const cName = String(item.customer_name || '').trim().toLowerCase();
      pushKey(cId, item);
      if (cName && cName !== cId) pushKey(cName, item);
    }
    return (c: Customer): T[] => {
      const seen = new Set<T>();
      const out: T[] = [];
      const addAll = (arr?: T[]) => {
        if (!arr) return;
        for (const it of arr) {
          if (!seen.has(it)) {
            seen.add(it);
            out.push(it);
          }
        }
      };
      if (c.id) addAll(byKey.get(c.id.trim().toLowerCase()));
      if (c.name) addAll(byKey.get(c.name.trim().toLowerCase()));
      if (c.business_name) addAll(byKey.get(c.business_name.trim().toLowerCase()));
      if (c.company_name) addAll(byKey.get(c.company_name.trim().toLowerCase()));
      return out;
    };
  };

  const chFor = buildIndex(allChallans);
  const payFor = buildIndex(allPayments);
  const retFor = buildIndex(allGoodsReturns);
  const adjFor = buildIndex(allSiteAdjustments);
  const manFor = buildIndex(allManualEntries);
  const siteFor = buildIndex(allCustomerSites);

  const statuses: CustomerCreditStatus[] = uniqueCustomers.map((c) => {
    const custChallans = chFor(c);
    const ledger = computeCustomerLedger(c.id, {
      customerName: c.business_name || c.name,
      allChallans: custChallans,
      customers: [c],
      payments: payFor(c),
      goodsReturns: retFor(c),
      siteAdjustments: adjFor(c),
      manualEntries: manFor(c),
      allCustomerSites: siteFor(c),
    });

    return checkCustomerCreditStatus(c, custChallans, {
      ledger,
      exceptions,
    });
  });

  // Sort: Blocked first, then highest outstanding
  statuses.sort((a, b) => {
    if (a.isBlocked !== b.isBlocked) return a.isBlocked ? -1 : 1;
    return (b.totalOutstanding || 0) - (a.totalOutstanding || 0);
  });

  return { statuses, exceptions };
}

// ----------------------------------------------------
// 12. TALLY XML EXPORT BUILDER (TALLYPRIME COMPLIANT)
// ----------------------------------------------------
export function generateTallyPrimeXml(options: {
  challans: Challan[];
  payments: PaymentRecord[];
  goodsReturns: GoodsReturn[];
  companyName?: string;
}): string {
  const company = options.companyName || 'SHOWHOUSE';

  let xml = `<?xml version="1.0" encoding="utf-8"?>\n`;
  xml += `<ENVELOPE>\n`;
  xml += `  <HEADER>\n`;
  xml += `    <TALLYREQUEST>Import Data</TALLYREQUEST>\n`;
  xml += `  </HEADER>\n`;
  xml += `  <BODY>\n`;
  xml += `    <IMPORTDATA>\n`;
  xml += `      <REQUESTDESC>\n`;
  xml += `        <REPORTNAME>Vouchers</REPORTNAME>\n`;
  xml += `        <STATICVARIABLES>\n`;
  xml += `          <SVCURRENTCOMPANY>${company}</SVCURRENTCOMPANY>\n`;
  xml += `        </STATICVARIABLES>\n`;
  xml += `      </REQUESTDESC>\n`;
  xml += `      <REQUESTDATA>\n`;

  // 1. Sales Vouchers (Challans)
  options.challans.forEach((c) => {
    if (c.is_deleted || c.status === 'cancelled') return;
    const dateFormatted = (c.challan_date || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
    const amount = Number(c.total_amount) || 0;
    const partyName = c.customer_name || 'Sundry Debtors';

    xml += `        <TALLYMESSAGE xmlns:UDF="TallyUDF">\n`;
    xml += `          <VOUCHER VCHTYPE="Sales" ACTION="Create" OBJVIEW="Invoice Voucher View">\n`;
    xml += `            <DATE>${dateFormatted}</DATE>\n`;
    xml += `            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>\n`;
    xml += `            <VOUCHERNUMBER>${c.challan_number}</VOUCHERNUMBER>\n`;
    xml += `            <REFERENCE>${c.reference_number || c.challan_number}</REFERENCE>\n`;
    xml += `            <PARTYLEDGERNAME>${partyName}</PARTYLEDGERNAME>\n`;
    xml += `            <NARRATION>Delivery Challan ${c.challan_number} to ${c.customer_name}${c.delivery_address ? ` at ${c.delivery_address}` : ''}</NARRATION>\n`;
    xml += `            <ALLLEDGERENTRIES.LIST>\n`;
    xml += `              <LEDGERNAME>${partyName}</LEDGERNAME>\n`;
    xml += `              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>\n`;
    xml += `              <AMOUNT>-${amount}</AMOUNT>\n`;
    xml += `            </ALLLEDGERENTRIES.LIST>\n`;
    xml += `            <ALLLEDGERENTRIES.LIST>\n`;
    xml += `              <LEDGERNAME>Sales Account</LEDGERNAME>\n`;
    xml += `              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>\n`;
    xml += `              <AMOUNT>${amount}</AMOUNT>\n`;
    xml += `            </ALLLEDGERENTRIES.LIST>\n`;
    xml += `          </VOUCHER>\n`;
    xml += `        </TALLYMESSAGE>\n`;
  });

  // 2. Receipt Vouchers (Payments)
  options.payments.forEach((p) => {
    const dateFormatted = (p.payment_date || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
    const partyName = p.customer_name || 'Sundry Debtors';
    const bankOrCashLedger = p.payment_mode === 'cash' ? 'Cash' : 'Bank Account';

    xml += `        <TALLYMESSAGE xmlns:UDF="TallyUDF">\n`;
    xml += `          <VOUCHER VCHTYPE="Receipt" ACTION="Create" OBJVIEW="Accounting Voucher View">\n`;
    xml += `            <DATE>${dateFormatted}</DATE>\n`;
    xml += `            <VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME>\n`;
    xml += `            <VOUCHERNUMBER>${p.receipt_number}</VOUCHERNUMBER>\n`;
    xml += `            <REFERENCE>${p.reference_no || p.receipt_number}</REFERENCE>\n`;
    xml += `            <PARTYLEDGERNAME>${partyName}</PARTYLEDGERNAME>\n`;
    xml += `            <NARRATION>Payment received via ${p.payment_mode.toUpperCase()}${p.notes ? ` - ${p.notes}` : ''}</NARRATION>\n`;
    xml += `            <ALLLEDGERENTRIES.LIST>\n`;
    xml += `              <LEDGERNAME>${bankOrCashLedger}</LEDGERNAME>\n`;
    xml += `              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>\n`;
    xml += `              <AMOUNT>-${p.amount}</AMOUNT>\n`;
    xml += `            </ALLLEDGERENTRIES.LIST>\n`;
    xml += `            <ALLLEDGERENTRIES.LIST>\n`;
    xml += `              <LEDGERNAME>${partyName}</LEDGERNAME>\n`;
    xml += `              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>\n`;
    xml += `              <AMOUNT>${p.amount}</AMOUNT>\n`;
    xml += `            </ALLLEDGERENTRIES.LIST>\n`;
    xml += `          </VOUCHER>\n`;
    xml += `        </TALLYMESSAGE>\n`;
  });

  // 3. Credit Notes (Goods Returns)
  options.goodsReturns.forEach((gr) => {
    const dateFormatted = (gr.return_date || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
    const partyName = gr.customer_name || 'Sundry Debtors';

    xml += `        <TALLYMESSAGE xmlns:UDF="TallyUDF">\n`;
    xml += `          <VOUCHER VCHTYPE="Credit Note" ACTION="Create">\n`;
    xml += `            <DATE>${dateFormatted}</DATE>\n`;
    xml += `            <VOUCHERTYPENAME>Credit Note</VOUCHERTYPENAME>\n`;
    xml += `            <VOUCHERNUMBER>${gr.return_number}</VOUCHERNUMBER>\n`;
    xml += `            <REFERENCE>${gr.challan_number}</REFERENCE>\n`;
    xml += `            <PARTYLEDGERNAME>${partyName}</PARTYLEDGERNAME>\n`;
    xml += `            <NARRATION>Goods return against Challan ${gr.challan_number}: ${gr.reason}</NARRATION>\n`;
    xml += `            <ALLLEDGERENTRIES.LIST>\n`;
    xml += `              <LEDGERNAME>Sales Return</LEDGERNAME>\n`;
    xml += `              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>\n`;
    xml += `              <AMOUNT>-${gr.total_return_amount}</AMOUNT>\n`;
    xml += `            </ALLLEDGERENTRIES.LIST>\n`;
    xml += `            <ALLLEDGERENTRIES.LIST>\n`;
    xml += `              <LEDGERNAME>${partyName}</LEDGERNAME>\n`;
    xml += `              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>\n`;
    xml += `              <AMOUNT>${gr.total_return_amount}</AMOUNT>\n`;
    xml += `            </ALLLEDGERENTRIES.LIST>\n`;
    xml += `          </VOUCHER>\n`;
    xml += `        </TALLYMESSAGE>\n`;
  });

  xml += `      </REQUESTDATA>\n`;
  xml += `    </IMPORTDATA>\n`;
  xml += `  </BODY>\n`;
  xml += `</ENVELOPE>\n`;

  return xml;
}

// ----------------------------------------------------
// 8. QUOTATIONS (PRE-CHALLAN ESTIMATES & SELECTIONS)
// ----------------------------------------------------
export function getAllQuotations(): Quotation[] {
  let quotes = readJsonFile<Quotation[]>('quotations.json', []);
  if (!Array.isArray(quotes)) quotes = [];
  return quotes;
}

export function saveQuotations(quotes: Quotation[]): void {
  writeJsonFile('quotations.json', quotes, true);
}

export async function saveQuotationsAsync(quotes: Quotation[]): Promise<boolean> {
  const { safeWriteDataFileAsync } = await import('@/lib/server-storage');
  return safeWriteDataFileAsync('quotations.json', quotes);
}

