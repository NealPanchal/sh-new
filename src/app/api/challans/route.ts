import { NextRequest, NextResponse, after } from 'next/server';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { Challan } from '@/types';
import { getAuthenticatedSession } from '@/lib/server-auth';
import {
  fetchSingleChallanFromFirestore,
  fetchAllChallansFromFirestore,
  fetchAllChallansWithMeta,
  saveChallanToFirestoreRest,
  deleteChallanFromFirestoreRest,
} from '@/lib/server-firestore';
import {
  safeReadDataFile,
  safeWriteDataFile,
  safeWriteDataFileAsync,
  syncFromFirestoreIfCold,
  readRuntimeTmpDataFile,
  invalidateDataCache,
} from '@/lib/server-storage';
import { sortChallansByNumber, deduplicateCustomerSites, syncItemsIntoCustomerMaterialRates } from '@/lib/utils';
import {
  recordAuditLog,
  hasActiveCreditException,
  checkCustomerCreditStatus,
} from '@/lib/server-accounting';

const DATA_DIR = path.join(process.cwd(), 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const DATA_FILE = path.join(DATA_DIR, 'challans.json');

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Ensure database & backup directories exist
function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }
}

// Zod Schema for robust validation & sanitization
const challanItemSchema = z.object({
  id: z.string().min(1).default(() => crypto.randomUUID()),
  challan_id: z.string().nullish(),
  serial_number: z.coerce.number().int().nullish(),
  product_id: z.string().nullish(),
  code: z.string().nullish(),
  item_code: z.string().nullish(),
  item_description: z.string().nullish().transform((v) => v || ''),
  brand: z.string().nullish(),
  colour_finish: z.string().nullish(),
  room: z.string().nullish(),
  size: z.string().nullish(),
  unit: z.string().nullish().default('sheets'),
  length: z.union([z.number(), z.string()]).nullish(),
  width: z.union([z.number(), z.string()]).nullish(),
  dimension_unit: z.string().nullish(),
  calculated_sqft: z.union([z.number(), z.string()]).nullish(),
  quantity: z.coerce.number().nonnegative().default(0),
  rate: z.coerce.number().nullish(),
  discount_type: z.enum(['percent', 'amount']).nullish(),
  discount_value: z.coerce.number().nullish(),
  discount_amount: z.coerce.number().nullish(),
  amount: z.coerce.number().nullish(),
  created_at: z.string().nullish(),
});

const challanSchema = z.object({
  id: z.string().min(1).max(128),
  user_id: z.string().nullish().default('adminsh'),
  challan_number: z.string().min(1).max(64),
  pi_number: z.string().nullish(),
  document_type: z.enum(['challan', 'proforma_invoice', 'both']).nullish(),
  challan_date: z.string().min(1).max(32),
  customer_id: z.string().nullish().default(''),
  customer_name: z.string().nullish().default(''),
  customer_phone: z.string().nullish().default(''),
  customer_address: z.string().nullish().default(''),
  customer_gstin: z.string().nullish(),
  delivery_address: z.string().nullish(),
  site_id: z.string().nullish(),
  site_name: z.string().nullish(),
  site_incharge: z.string().nullish(),
  site_incharge_phone: z.string().nullish(),
  reference_number: z.string().nullish(),
  notes: z.string().nullish(),
  prepared_by: z.string().nullish(),
  created_by: z.string().nullish(),
  status: z
    .enum([
      'pending',
      'approved',
      'out_for_delivery',
      'delivered',
      'partially_delivered',
      'cancelled',
      'goods_returned',
      'signed_copy',
      'signed_copy_received',
      'draft',
      'final',
      'void',
    ])
    .nullish()
    .default('pending'),
  share_status: z
    .enum(['not_shared', 'share_initiated', 'user_marked_sent', 'failed'])
    .nullish()
    .default('not_shared'),
  is_delivered: z.boolean().nullish(),
  delivered_at: z.string().nullish(),
  delivered_by: z.string().nullish(),
  delivery_remarks: z.string().nullish(),
  proof_of_delivery: z.string().nullish(),
  approved_at: z.string().nullish(),
  approved_by: z.string().nullish(),
  total_quantity: z.coerce.number().nonnegative().default(0),
  discount_type: z.enum(['percent', 'amount']).nullish(),
  discount_value: z.coerce.number().nullish(),
  discount_amount: z.coerce.number().nullish(),
  advance_payment: z.coerce.number().nullish(),
  source_quotation_id: z.string().nullish(),
  total_amount: z.coerce.number().nullish(),
  subtotal_amount: z.coerce.number().nullish(),
  transportation_charges: z.coerce.number().nullish(),
  loading_charges: z.coerce.number().nullish(),
  apply_gst: z.boolean().nullish(),
  cgst_amount: z.coerce.number().nullish(),
  sgst_amount: z.coerce.number().nullish(),
  apply_additional_9: z.boolean().nullish(),
  additional_9_amount: z.coerce.number().nullish(),
  delivery_status: z.string().nullish(),
  is_approved: z.boolean().nullish(),
  signed_copy_received: z.boolean().nullish(),
  signed_copy_at: z.string().nullish(),
  is_cleared: z.boolean().nullish(),
  cleared_at: z.string().nullish(),
  payment_status: z.enum(['paid', 'partial', 'unpaid']).nullish(),
  paid_amount: z.coerce.number().nullish(),
  paid_at: z.string().nullish(),
  particulars: z.string().nullish(),
  is_deleted: z.boolean().nullish(),
  deleted_at: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  items: z.array(challanItemSchema).max(500).nullish(),
}).passthrough();

function createTimestampedBackup(data: any[]): void {
  try {
    ensureDirs();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFile = path.join(BACKUP_DIR, `challans-backup-${timestamp}.json`);
    fs.writeFileSync(backupFile, JSON.stringify(data, null, 2), 'utf-8');

    // Retain only latest 20 backups to avoid disk bloat
    const files = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith('challans-backup-') && f.endsWith('.json'))
      .sort();

    if (files.length > 20) {
      const toDelete = files.slice(0, files.length - 20);
      for (const f of toDelete) {
        try {
          fs.unlinkSync(path.join(BACKUP_DIR, f));
        } catch {}
      }
    }
  } catch (err) {
    console.error('Backup creation error:', err);
  }
}

function readDb(): any[] {
  return safeReadDataFile<any[]>('challans.json', []);
}

function writeDb(challans: any[]): void {
  safeWriteDataFile('challans.json', challans);
}

// Per-instance async mutex to serialize concurrent challan creation across simultaneous staff requests
let challanWriteQueue: Promise<any> = Promise.resolve();
function withChallanWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = challanWriteQueue.then(fn, fn);
  challanWriteQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function isValidChallanEntry(c: any): boolean {
  return Boolean(
    c &&
    c.id &&
    c.id !== 'all_challans' &&
    !String(c.id).startsWith('all_') &&
    !String(c.id).startsWith('seq_') &&
    (c.challan_number || c.customer_name)
  );
}

import {
  fetchDocFromSupabase,
  fetchCollectionDocsFromSupabase,
  saveDocToSupabase,
  claimSequenceNumberInSupabase,
  releaseSequenceNumberInSupabase,
} from '@/lib/server-supabase';

async function getDeletedChallanIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  try {
    const doc = await fetchDocFromSupabase('challans', 'deleted_ids');
    if (doc && Array.isArray(doc.ids)) {
      doc.ids.forEach((id: any) => {
        if (id) ids.add(String(id));
      });
    }
  } catch {}
  return ids;
}

async function addDeletedChallanId(id: string): Promise<void> {
  if (!id) return;
  try {
    const existing = await getDeletedChallanIds();
    existing.add(String(id));
    await saveDocToSupabase('challans', 'deleted_ids', {
      ids: Array.from(existing),
      updated_at: new Date().toISOString(),
    });
  } catch {}
}

async function syncSequenceCountersFromChallans(challans: any[]): Promise<void> {
  try {
    const counters: Record<string, number> = {};
    const issued: string[] = [];
    const seenIssued = new Set<string>();
    for (const c of challans) {
      if (!c || c.is_deleted || c.status === 'void' || !c.challan_number) continue;
      const norm = String(c.challan_number).trim().toLowerCase();
      if (norm && !seenIssued.has(norm)) {
        seenIssued.add(norm);
        issued.push(norm);
      }
      const parts = parseMonthlyChallanParts(c.challan_number, c.challan_date || c.created_at);
      const key = `${parts.prefix}${parts.monthStr}`.toLowerCase();
      if (parts.seq > (counters[key] || 0)) {
        counters[key] = parts.seq;
      }
    }
    const state = { counters, issued };
    safeWriteDataFile('challan_sequences.json', state);
    await saveDocToSupabase('challans', 'sequence_counters', {
      ...state,
      updated_at: new Date().toISOString(),
    });
  } catch {}
}

function invalidateChallansCache() {
  // No cross-request memory caching on multi-Lambda serverless (reads always fetch authoritative Supabase state)
}

async function mergeLocalAndRemoteChallans(
  includeDeleted = false,
  forceAuthoritative = false
): Promise<{ list: any[]; deletedIds: Set<string>; cloudSynced: boolean; bundleLoaded: boolean }> {
  const map = new Map<string, any>();
  let deletedIds = new Set<string>();
  let cloudSynced = false;
  let bundleLoaded = false;

  try {
    // Authoritative cloud read in parallel (Supabase + Firestore fallback) so old Git seed files never resurrect
    const [delIds, remoteMeta] = await Promise.all([
      getDeletedChallanIds(),
      fetchAllChallansWithMeta(true, forceAuthoritative),
    ]);
    const remote = remoteMeta.challans;
    bundleLoaded = remoteMeta.bundleLoaded;
    deletedIds = delIds;
    if (Array.isArray(remote) && remote.length > 0 && bundleLoaded) {
      cloudSynced = true;
    }
    for (const rc of remote) {
      if (!isValidChallanEntry(rc)) continue;
      if (rc.is_deleted || rc.status === 'void') {
        deletedIds.add(rc.id);
        if (!includeDeleted) {
          map.delete(rc.id);
          continue;
        }
      }
      if (deletedIds.has(rc.id) && !includeDeleted) continue;
      if (includeDeleted || !rc.is_deleted) {
        const existing = map.get(rc.id);
        if (!existing) {
          map.set(rc.id, rc);
        } else {
          const tLocal = new Date(existing.updated_at || existing.created_at || 0).getTime();
          const tRemote = new Date(rc.updated_at || rc.created_at || 0).getTime();
          if (tRemote >= tLocal) {
            const keepExistingItems =
              (!Array.isArray(rc.items) || rc.items.length === 0) &&
              Array.isArray(existing.items) &&
              existing.items.length > 0;
            map.set(rc.id, keepExistingItems ? { ...rc, items: existing.items } : rc);
          } else if (
            (!Array.isArray(existing.items) || existing.items.length === 0) &&
            Array.isArray(rc.items) &&
            rc.items.length > 0
          ) {
            map.set(rc.id, { ...existing, items: rc.items });
          }
        }
      }
    }
  } catch (err) {
    console.warn('mergeLocalAndRemoteChallans remote note:', err);
  }

  // Only fall back to Git-bundled data/challans.json if cloud returned zero records;
  // otherwise only overlay newer runtime writes from /tmp (never resurrect deleted Git test records).
  const localChallans = cloudSynced && bundleLoaded ? readRuntimeTmpDataFile<any[]>('challans.json', []) : readDb();
  for (const c of localChallans) {
    if (!isValidChallanEntry(c)) continue;
    if (!includeDeleted && (c.is_deleted || deletedIds.has(c.id))) continue;
    if (includeDeleted && deletedIds.has(c.id) && !c.is_deleted) continue;
    const existing = map.get(c.id);
    if (!existing) {
      if (!cloudSynced || !bundleLoaded) {
        map.set(c.id, c);
      } else {
        // Keep brand-new runtime write (<5m) in /tmp in case Supabase read lagged slightly
        const tLocal = new Date(c.updated_at || c.created_at || 0).getTime();
        if (Date.now() - tLocal < 300000) {
          map.set(c.id, c);
        }
      }
    } else {
      const tExisting = new Date(existing.updated_at || existing.created_at || 0).getTime();
      const tLocal = new Date(c.updated_at || c.created_at || 0).getTime();
      if (tLocal > tExisting) {
        const keepExistingItems =
          (!Array.isArray(c.items) || c.items.length === 0) &&
          Array.isArray(existing.items) &&
          existing.items.length > 0;
        map.set(c.id, keepExistingItems ? { ...c, items: existing.items } : c);
      } else if (
        (!Array.isArray(existing.items) || existing.items.length === 0) &&
        Array.isArray(c.items) &&
        c.items.length > 0
      ) {
        map.set(c.id, { ...existing, items: c.items });
      }
    }
  }

  const list = Array.from(map.values());
  return { list, deletedIds, cloudSynced, bundleLoaded };
}

function parseMonthlyChallanParts(challanNumber?: string | null, fallbackDate?: string | null) {
  const raw = (challanNumber || '').trim();
  const match = raw.match(/^(.*?\/)(\d{2})\/(\d+)$/);
  if (match) {
    return {
      prefix: match[1],
      monthStr: match[2],
      seq: parseInt(match[3], 10) || 0,
      padLen: Math.max(3, match[3].length),
    };
  }
  const d = fallbackDate ? new Date(fallbackDate) : new Date();
  const monthStr = String(!isNaN(d.getTime()) ? d.getMonth() + 1 : new Date().getMonth() + 1).padStart(2, '0');
  return { prefix: 'SH/', monthStr, seq: 0, padLen: 3 };
}

function getISTMonthStr(targetDate?: string | null): string {
  if (targetDate && /^\d{4}-\d{2}-\d{2}/.test(targetDate.trim())) {
    return targetDate.trim().slice(5, 7);
  }
  const baseMs = targetDate ? new Date(targetDate).getTime() : Date.now();
  const safeMs = !isNaN(baseMs) ? baseMs : Date.now();
  const ist = new Date(safeMs + 5.5 * 60 * 60 * 1000);
  return String(ist.getUTCMonth() + 1).padStart(2, '0');
}

function computeNextUniqueChallanNumber(
  existingChallans: any[],
  targetPrefix = 'SH/',
  targetDate?: string | null,
  startFromSeq?: number
): string {
  const monthStr = getISTMonthStr(targetDate);
  const cleanPrefix = targetPrefix.endsWith('/') ? targetPrefix : `${targetPrefix}/`;
  const escaped = cleanPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const monthPattern = new RegExp(`^${escaped}${monthStr}\\/(\\d+)$`, 'i');

  const usedNumbers = new Set<string>();
  let maxSeq = 0;

  for (const c of existingChallans) {
    if (!c || c.is_deleted || c.status === 'void' || !c.challan_number) continue;
    const norm = c.challan_number.trim().toLowerCase();
    usedNumbers.add(norm);
    const m = c.challan_number.trim().match(monthPattern);
    if (m && m[1]) {
      const n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxSeq) maxSeq = n;
    }
  }

  let nextSeq = Math.max(maxSeq + 1, startFromSeq && startFromSeq > 0 ? startFromSeq : 1);
  while (usedNumbers.has(`${cleanPrefix}${monthStr}/${String(nextSeq).padStart(3, '0')}`.toLowerCase())) {
    nextSeq++;
  }
  return `${cleanPrefix}${monthStr}/${String(nextSeq).padStart(3, '0')}`;
}

function computeNextUniquePINumber(existingChallans: any[], fallbackDate?: string | null): string {
  const d = fallbackDate ? new Date(fallbackDate) : new Date();
  const validD = !isNaN(d.getTime()) ? d : new Date();
  const month = validD.getMonth() + 1;
  const year = validD.getFullYear();
  const startYr = month >= 4 ? year : year - 1;
  const endYr = String((startYr + 1) % 100).padStart(2, '0');
  const fy = `${startYr}-${endYr}`;
  const prefix = 'PI';

  const usedPIs = new Set<string>();
  let maxSeq = 0;
  const fyPattern = new RegExp(`^${prefix}\\/${fy}\\/(\\d+)$`, 'i');

  for (const c of existingChallans) {
    if (!c || !c.pi_number) continue;
    usedPIs.add(c.pi_number.trim().toLowerCase());
    const m = c.pi_number.trim().match(fyPattern);
    if (m && m[1]) {
      const n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxSeq) maxSeq = n;
    }
  }

  let nextSeq = maxSeq + 1;
  while (usedPIs.has(`${prefix}/${fy}/${String(nextSeq).padStart(4, '0')}`.toLowerCase())) {
    nextSeq++;
  }
  return `${prefix}/${fy}/${String(nextSeq).padStart(4, '0')}`;
}

/**
 * Automatically detects and repairs duplicate active Challan Numbers / PI Numbers in chronological order.
 * Keeps the earliest created challan on the original number and assigns unique sequential numbers
 * to later duplicates (filling unused gaps or advancing after max), syncing repairs to DB & Firestore.
 */
async function deduplicateAndRepairChallanNumbers(challans: any[], persistRepairs = true): Promise<any[]> {
  const activeChronological = challans
    .filter((c) => c && !c.is_deleted && c.status !== 'void' && c.challan_number)
    .sort((a, b) => {
      const dA = new Date(a.challan_date || a.created_at || 0).getTime();
      const dB = new Date(b.challan_date || b.created_at || 0).getTime();
      if (dA !== dB) return dA - dB;
      const cA = new Date(a.created_at || 0).getTime();
      const cB = new Date(b.created_at || 0).getTime();
      if (cA !== cB) return cA - cB;
      return String(a.id).localeCompare(String(b.id));
    });

  // Pre-seed all existing unique numbers so repairs never collide with later existing numbers (e.g. 063, 064, 065)
  const reservedChallanNumbers = new Set<string>(
    activeChronological.map((c) => c.challan_number.trim().toLowerCase())
  );
  const seenChallanNumbers = new Set<string>();

  const reservedPINumbers = new Set<string>(
    activeChronological
      .filter((c) => c.pi_number)
      .map((c) => c.pi_number.trim().toLowerCase())
  );
  const seenPINumbers = new Set<string>();

  const repairedDocs: any[] = [];
  const now = new Date().toISOString();

  for (const c of activeChronological) {
    let modified = false;
    const normCh = c.challan_number.trim().toLowerCase();

    if (!seenChallanNumbers.has(normCh)) {
      seenChallanNumbers.add(normCh);
    } else {
      // Duplicate challan number! Assign the next free sequential number after its base sequence
      const parts = parseMonthlyChallanParts(c.challan_number, c.challan_date || c.created_at);
      let candidateSeq = Math.max(1, parts.seq + 1);
      let candidate = `${parts.prefix}${parts.monthStr}/${String(candidateSeq).padStart(parts.padLen, '0')}`;
      while (
        reservedChallanNumbers.has(candidate.toLowerCase()) ||
        seenChallanNumbers.has(candidate.toLowerCase())
      ) {
        candidateSeq++;
        candidate = `${parts.prefix}${parts.monthStr}/${String(candidateSeq).padStart(parts.padLen, '0')}`;
      }
      c.challan_number = candidate;
      c.updated_at = now;
      seenChallanNumbers.add(candidate.toLowerCase());
      reservedChallanNumbers.add(candidate.toLowerCase());
      modified = true;
    }

    if (c.pi_number) {
      const normPi = c.pi_number.trim().toLowerCase();
      if (!seenPINumbers.has(normPi)) {
        seenPINumbers.add(normPi);
      } else {
        const m = c.pi_number.trim().match(/^(.*?\/)([^\/]+)\/(\d+)$/);
        let candidatePi = '';
        if (m) {
          let piSeq = (parseInt(m[3], 10) || 0) + 1;
          const padLen = Math.max(4, m[3].length);
          candidatePi = `${m[1]}${m[2]}/${String(piSeq).padStart(padLen, '0')}`;
          while (
            reservedPINumbers.has(candidatePi.toLowerCase()) ||
            seenPINumbers.has(candidatePi.toLowerCase())
          ) {
            piSeq++;
            candidatePi = `${m[1]}${m[2]}/${String(piSeq).padStart(padLen, '0')}`;
          }
        } else {
          candidatePi = computeNextUniquePINumber(activeChronological, c.challan_date || c.created_at);
        }
        c.pi_number = candidatePi;
        c.updated_at = now;
        seenPINumbers.add(candidatePi.toLowerCase());
        reservedPINumbers.add(candidatePi.toLowerCase());
        modified = true;
      }
    }

    if (modified) {
      repairedDocs.push(c);
    }
  }

  if (repairedDocs.length > 0 && persistRepairs) {
    try {
      await safeWriteDataFileAsync('challans.json', challans);
    } catch {}
    try {
      await Promise.all(repairedDocs.map((rc) => saveChallanToFirestoreRest(rc as Challan)));
    } catch (err) {
      console.warn('deduplicateAndRepairChallanNumbers remote sync note:', err);
    }
  }

  return challans;
}

/**
 * GET /api/challans
 * Returns active challans or a single challan by ID for authenticated admin
 */
export async function GET(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id');
  const challanNumber = searchParams.get('challan_number');
  const includeDeleted = searchParams.get('include_deleted') === 'true';
  const customerId = searchParams.get('customerId') || searchParams.get('customer_id');
  const customerName = searchParams.get('customerName') || searchParams.get('customer_name');
  const hasPageParam = searchParams.has('page');
  const hasLimitParam = searchParams.has('limit');
  const shouldPaginate = hasPageParam || hasLimitParam;
  const page = shouldPaginate ? Math.max(1, parseInt(searchParams.get('page') || '1', 10)) : 1;
  const limit = shouldPaginate ? Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50', 10))) : Infinity;

  // Single challan lookup: check Cloud first so edits across Vercel Lambdas never return stale /tmp cache
  const targetId = id || challanNumber;
  if (targetId) {
    const localChallans = readDb();
    const foundLocal = localChallans.find(
      (c) => (c.id === targetId || c.challan_number === targetId) && (includeDeleted || !c.is_deleted)
    );

    let remote: Challan | null = null;
    try {
      remote = await fetchSingleChallanFromFirestore(foundLocal?.id || targetId);
    } catch (err) {
      console.warn('API GET single challan Firestore note:', err);
    }

    let resolved: Challan | null = null;
    if (remote && (includeDeleted || !remote.is_deleted)) {
      if (foundLocal) {
        const tLocal = new Date(foundLocal.updated_at || foundLocal.created_at || 0).getTime();
        const tRemote = new Date(remote.updated_at || remote.created_at || 0).getTime();
        const winner = tRemote >= tLocal ? remote : foundLocal;
        const loser = tRemote >= tLocal ? foundLocal : remote;
        const hasWinnerItems = Array.isArray(winner.items) && winner.items.length > 0;
        const hasLoserItems = Array.isArray(loser.items) && loser.items.length > 0;
        resolved =
          !hasWinnerItems && hasLoserItems
            ? { ...winner, items: loser.items }
            : winner;
      } else {
        resolved = remote;
      }
    } else if (foundLocal) {
      resolved = foundLocal;
    }

    if (resolved) {
      if (session?.role === 'employee') {
        const uName = (session.name || '').toLowerCase().trim();
        const uUser = (session.username || '').toLowerCase().trim();
        const prep = (resolved.prepared_by || '').toLowerCase().trim();
        const cr = (resolved.created_by || '').toLowerCase().trim();
        const uid = ((resolved as any).user_id || '').toLowerCase().trim();
        const belongs = (uName && (prep.includes(uName) || cr.includes(uName) || uid.includes(uName))) ||
                        (uUser && (prep === uUser || cr === uUser || uid === uUser));
        if (!belongs) {
          return NextResponse.json({ success: false, error: 'Access denied. Employees can only view their own challans.' }, { status: 403 });
        }
      }
      return NextResponse.json({ success: true, challan: resolved });
    }

    return NextResponse.json(
      { success: false, error: 'Challan not found' },
      { status: 404 }
    );
  }

  // All challans lookup: read-only GET (including next_number preview) uses version-checked snapshot cache
  // so 2.5MB bundles are never re-downloaded redundantly unless changed or explicit fresh=true is passed.
  const forceAuthoritative = searchParams.get('fresh') === 'true';
  const { list: mergedList, deletedIds, cloudSynced } = await mergeLocalAndRemoteChallans(
    includeDeleted,
    forceAuthoritative
  );
  let list = [...mergedList];
  const deletedChallans =
    includeDeleted && session?.role === 'admin'
      ? list
          .filter((c) => isValidChallanEntry(c) && Boolean(c.is_deleted))
          .sort(
            (a, b) =>
              new Date(b.deleted_at || b.updated_at || 0).getTime() -
              new Date(a.deleted_at || a.updated_at || 0).getTime()
          )
      : undefined;

  // Global next sequential number preview for all 10 concurrent users (derived from live active challans + active DB sequence locks)
  if (searchParams.get('next_number') === 'true') {
    const targetDate = searchParams.get('date') || undefined;
    const prefix = searchParams.get('prefix') || 'SH/';
    const activeList = list.filter((c) => isValidChallanEntry(c) && !c.is_deleted && c.status !== 'void');
    const recentLocksSince = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
    const [chLocks, piLocks] = await Promise.all([
      fetchCollectionDocsFromSupabase('challan_num_locks', [], recentLocksSince).catch(() => []),
      fetchCollectionDocsFromSupabase('pi_num_locks', [], recentLocksSince).catch(() => []),
    ]);
    const deletedSet = new Set(Array.from(deletedIds));
    const activeWithLocks = [...activeList];
    if (Array.isArray(chLocks)) {
      for (const lk of chLocks) {
        if (lk?.value && (!lk.challan_id || !deletedSet.has(String(lk.challan_id)))) {
          activeWithLocks.push({ challan_number: lk.value } as any);
        }
      }
    }
    if (Array.isArray(piLocks)) {
      for (const lk of piLocks) {
        if (lk?.value && (!lk.challan_id || !deletedSet.has(String(lk.challan_id)))) {
          activeWithLocks.push({ pi_number: lk.value } as any);
        }
      }
    }
    return NextResponse.json(
      {
        success: true,
        next_challan_number: computeNextUniqueChallanNumber(activeWithLocks, prefix, targetDate),
        next_pi_number: computeNextUniquePINumber(activeWithLocks, targetDate),
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          Pragma: 'no-cache',
          Expires: '0',
        },
      }
    );
  }

  list = sortChallansByNumber(
    list.filter((c) => isValidChallanEntry(c) && (includeDeleted || !c.is_deleted)),
    'desc'
  );

  // Filter by Customer ID or Name if requested (Party Challans Isolation)
  if (customerId || customerName) {
    const targetCustId = (customerId || '').trim().toLowerCase();
    const targetCustName = (customerName || '').trim().toLowerCase();

    list = list.filter((c) => {
      const cId = (c.customer_id || '').trim().toLowerCase();
      const cName = (c.customer_name || '').trim().toLowerCase();

      // Direct ID match
      if (targetCustId && cId === targetCustId) return true;

      // Direct name match or substring match
      if (targetCustName && (cName === targetCustName || cName.includes(targetCustName))) return true;

      // Match when targetCustId is passed as human name or vice-versa
      if (targetCustId && (cName === targetCustId || cName.includes(targetCustId))) return true;

      // Special handling for R K Sales
      if (
        (targetCustId === 'cust_rk_sales' || targetCustId.includes('rk') || targetCustName.includes('rk')) &&
        (cName.includes('r k') || cName.includes('rk sales'))
      ) {
        return true;
      }

      return false;
    });
  }

  // Strict Data Leakage Protection: Employees can ONLY view challans they created
  if (session?.role === 'employee') {
    const uName = (session.name || '').toLowerCase().trim();
    const uUser = (session.username || '').toLowerCase().trim();
    list = list.filter((c) => {
      const prep = (c.prepared_by || '').toLowerCase().trim();
      const cr = (c.created_by || '').toLowerCase().trim();
      const uid = ((c as any).user_id || '').toLowerCase().trim();
      return (uName && (prep.includes(uName) || cr.includes(uName) || uid.includes(uName))) ||
             (uUser && (prep === uUser || cr === uUser || uid === uUser));
    });
  }

  // Opt-in pagination only (preserves backward compatibility for existing callers)
  let responseChallans = list;
  let paginationMeta = undefined;
  if (shouldPaginate) {
    const total = list.length;
    const totalPages = Math.ceil(total / limit);
    responseChallans = list.slice((page - 1) * limit, page * limit);
    paginationMeta = {
      page,
      limit,
      total,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    };
  }

  return NextResponse.json(
    {
      success: true,
      challans: responseChallans,
      ...(deletedChallans ? { deleted_challans: deletedChallans } : {}),
      deleted_ids: Array.from(deletedIds),
      cloud_synced: cloudSynced,
      ...(paginationMeta ? { pagination: paginationMeta } : {}),
    },
    {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
      },
    }
  );
}

/**
 * POST /api/challans
 * Creates or updates a challan with dual-sync: local JSON database + Cloud Firestore
 */
export async function POST(req: NextRequest) {
  return withChallanWriteLock(async () => {
  invalidateChallansCache();
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const operatorName = session.name || session.username;
  const operatorUsername = session.username;
  const operatorRole = session.role;

  try {
    const body = await req.json();

    // Admin Recycle Bin Restore action
    if (body && body.action === 'restore' && body.id) {
      if (operatorRole !== 'admin') {
        return NextResponse.json(
          { success: false, error: 'Only Administrators can restore deleted challans.' },
          { status: 403 }
        );
      }
      const targetId = String(body.id).trim();
      const { list: allList } = await mergeLocalAndRemoteChallans(true, true);
      const tIdx = allList.findIndex((c) => c.id === targetId);
      if (tIdx < 0) {
        return NextResponse.json(
          { success: false, error: 'Deleted challan not found in archive.' },
          { status: 404 }
        );
      }
      const restoredRecord = {
        ...allList[tIdx],
        is_deleted: false,
        deleted_at: null,
        deleted_by: null,
        updated_at: new Date().toISOString(),
      };
      allList[tIdx] = restoredRecord;

      // Remove from permanent deleted_ids tombstone if present
      try {
        const existingDeleted = await getDeletedChallanIds();
        if (existingDeleted.has(targetId)) {
          existingDeleted.delete(targetId);
          await saveDocToSupabase('challans', 'deleted_ids', {
            ids: Array.from(existingDeleted),
            updated_at: new Date().toISOString(),
          });
        }
      } catch {}

      await safeWriteDataFileAsync('challans.json', allList);
      await saveChallanToFirestoreRest(restoredRecord as Challan).catch(() => {});
      recordAuditLog({
        entity_type: 'challan',
        entity_id: targetId,
        reference_no: restoredRecord.challan_number,
        user_id: operatorUsername,
        user_name: operatorName,
        action: 'ADMIN_RESTORE_CHALLAN',
        updated_values: restoredRecord,
        reason: 'Restored from Recycle Bin',
      });
      return NextResponse.json({ success: true, restored: true, challan: restoredRecord });
    }

    // Admin fast bulk-sync: non-destructively merges device challans into Supabase all_challans
    if (body && body.action === 'bulk_sync' && Array.isArray(body.challans)) {
      if (operatorRole !== 'admin') {
        return NextResponse.json(
          { success: false, error: 'Only Administrators can bulk-sync challans.' },
          { status: 403 }
        );
      }
      const { list: existingList, deletedIds, bundleLoaded } = await mergeLocalAndRemoteChallans(true, true);
      const map = new Map<string, any>();
      const usedNums = new Set<string>();
      for (const c of existingList) {
        if (c && c.id) {
          map.set(c.id, c);
          if (c.challan_number) usedNums.add(c.challan_number.trim().toLowerCase());
        }
      }
      let mergedCount = 0;
      for (const rawCh of body.challans) {
        if (!rawCh || !rawCh.id || !(rawCh.challan_number || rawCh.customer_name)) continue;
        if (deletedIds.has(rawCh.id) || rawCh.is_deleted) continue;
        const existing = map.get(rawCh.id);
        if (!existing) {
          let chCopy = { ...rawCh };
          const normNum = (chCopy.challan_number || '').trim().toLowerCase();
          if (!normNum || usedNums.has(normNum)) {
            const parts = parseMonthlyChallanParts(chCopy.challan_number, chCopy.challan_date || chCopy.created_at);
            chCopy.challan_number = computeNextUniqueChallanNumber(
              Array.from(map.values()),
              parts.prefix || 'SH/',
              chCopy.challan_date || chCopy.created_at
            );
          }
          if (chCopy.challan_number) usedNums.add(chCopy.challan_number.trim().toLowerCase());
          map.set(rawCh.id, chCopy);
          mergedCount++;
        } else {
          const tExist = new Date(existing.updated_at || existing.created_at || 0).getTime();
          const tInc = new Date(rawCh.updated_at || rawCh.created_at || 0).getTime();
          if (tInc > tExist) {
            // Preserve existing challan_number if it was repaired cleanly on server
            const keptNumber = existing.challan_number || rawCh.challan_number;
            map.set(rawCh.id, { ...rawCh, challan_number: keptNumber });
            mergedCount++;
          }
        }
      }
      const finalMerged = Array.from(map.values());
      if (bundleLoaded || finalMerged.length >= 300) {
        await safeWriteDataFileAsync('challans.json', finalMerged);
      }
      return NextResponse.json({ success: true, total: finalMerged.length, synced: mergedCount });
    }

    if (!body || !body.challan) {
      return NextResponse.json(
        { success: false, error: 'Request body must contain challan payload' },
        { status: 400 }
      );
    }

    const validationResult = challanSchema.safeParse(body.challan);
    if (!validationResult.success) {
      const issue = validationResult.error.issues[0];
      const errorMsg = `${issue.path.join('.') || 'field'}: ${issue.message}`;
      return NextResponse.json({ success: false, error: errorMsg }, { status: 422 });
    }

    const validChallan = validationResult.data;
    // Always merge Cloud DB + active recent atomic locks in parallel so all concurrent devices share exact global numbering fast
    const recentLocksSince = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
    const [{ list: mergedList, deletedIds, cloudSynced, bundleLoaded }, existingChLocks, existingPiLocks] = await Promise.all([
      mergeLocalAndRemoteChallans(true, true),
      fetchCollectionDocsFromSupabase('challan_num_locks', [], recentLocksSince).catch(() => []),
      fetchCollectionDocsFromSupabase('pi_num_locks', [], recentLocksSince).catch(() => []),
    ]);
    const challans = await deduplicateAndRepairChallanNumbers(mergedList, false);
    const idx = challans.findIndex((c) => c.id === validChallan.id);

    // Never issue a brand-new sequential number from stale Git fallback when BOTH Supabase & Firestore could not load the sequence
    if (idx < 0 && !cloudSynced && !bundleLoaded) {
      return NextResponse.json(
        {
          success: false,
          error: 'Cloud sequence database is temporarily unreachable — cannot safely assign a unique Challan No. right now. Please retry once DB reconnects.',
        },
        { status: 503 }
      );
    }

    // 1. Role-Based Permission Check: Employees CANNOT edit approved or delivered challans (Requirement 3)
    if (idx >= 0) {
      const existingStatus = challans[idx].status;
      const isApprovedOrDelivered =
        challans[idx].is_approved ||
        existingStatus === 'approved' ||
        existingStatus === 'delivered' ||
        existingStatus === 'final';

      if (isApprovedOrDelivered && operatorRole !== 'admin') {
        return NextResponse.json(
          {
            success: false,
            error:
              'Permission denied. Approved or delivered challans can only be edited or modified by an Administrator.',
          },
          { status: 403 }
        );
      }

      if (operatorRole === 'employee') {
        const uName = operatorName.toLowerCase();
        const uUser = operatorUsername.toLowerCase();
        const prep = (challans[idx].prepared_by || '').toLowerCase();
        const cr = (challans[idx].created_by || '').toLowerCase();
        const belongs = (uName && (prep.includes(uName) || cr.includes(uName))) ||
                        (uUser && (prep === uUser || cr === uUser));
        if (!belongs) {
          return NextResponse.json(
            { success: false, error: 'Permission denied. Employees can only edit their own challans.' },
            { status: 403 }
          );
        }

        // Staff members can only view delivery status and cannot modify it
        if (
          validChallan.status !== challans[idx].status ||
          (body.delivery_status && body.delivery_status !== (challans[idx] as any).delivery_status)
        ) {
          return NextResponse.json(
            {
              success: false,
              error: 'Permission denied. Staff members can only view delivery status and cannot change it.',
            },
            { status: 403 }
          );
        }
      }

      // If Admin edits an approved challan, record an audit log (Requirement 3)
      if (
        operatorRole === 'admin' &&
        isApprovedOrDelivered
      ) {
        recordAuditLog({
          entity_type: 'challan',
          entity_id: validChallan.id,
          reference_no: validChallan.challan_number,
          user_id: operatorUsername,
          user_name: operatorName,
          action: 'ADMIN_EDIT_APPROVED_CHALLAN',
          previous_values: challans[idx],
          updated_values: validChallan,
          reason: body.modification_reason || 'Administrative correction/adjustment',
        });
      }
    }

    // 2. 45-Day Payment Limit & Credit Control Check on new challan creation (Requirement 11)
    if (idx < 0 && validChallan.customer_id && operatorRole !== 'admin') {
      try {
        await Promise.all([
          syncFromFirestoreIfCold('credit_exceptions.json', [], true),
          syncFromFirestoreIfCold('customers.json', [], true),
          syncFromFirestoreIfCold('payments.json', [], false),
          syncFromFirestoreIfCold('goods_returns.json', [], false),
        ]);
        const customersList = safeReadDataFile<any[]>('customers.json', []);
        const matchedCust = customersList.find((c: any) => c.id === validChallan.customer_id);
        const custNameForException = matchedCust?.business_name || matchedCust?.name || validChallan.customer_name;
        const hasException = hasActiveCreditException(validChallan.customer_id, undefined, custNameForException);
        if (!hasException && matchedCust) {
          const creditStatus = checkCustomerCreditStatus(matchedCust, challans, { allCustomers: customersList });
          if (creditStatus.isBlocked) {
            return NextResponse.json(
              {
                success: false,
                error: `Customer is blocked from new challan creation: ${creditStatus.blockReason}. Only an Administrator can approve an exception.`,
              },
              { status: 403 }
            );
          }
        }
      } catch (creditErr) {
        console.warn('Credit check note:', creditErr);
      }
    }

    // 3. Concurrency Safety: PostgreSQL Atomic Number Claim + Conflict Prevention
    const now = new Date().toISOString();
    let assignedChallanNumber = (validChallan.challan_number || '').trim();
    let assignedPINumber = validChallan.pi_number ? validChallan.pi_number.trim() : null;
    let challanLockClaimed = false;

    if (idx < 0) {
      // Guard against stale offline device retries re-uploading a challan hours/days later when a live copy already exists
      const firstItemTs = validChallan.items?.[0]?.created_at
        ? new Date(validChallan.items[0].created_at).getTime()
        : 0;
      const isStaleOfflineRetry = Boolean(firstItemTs && Date.now() - firstItemTs > 2 * 3600 * 1000);
      if (isStaleOfflineRetry) {
        const firstDesc = String(validChallan.items?.[0]?.item_description || '').trim().toLowerCase();
        const alreadySavedMatch = challans.find((c) => {
          if (!c || c.is_deleted || c.status === 'void' || c.id === validChallan.id) return false;
          const sameCust =
            (validChallan.customer_id && c.customer_id === validChallan.customer_id) ||
            (validChallan.customer_name &&
              String(c.customer_name || '').trim().toLowerCase() ===
                String(validChallan.customer_name).trim().toLowerCase());
          if (!sameCust) return false;
          if (String(c.challan_date || '').slice(0, 10) !== String(validChallan.challan_date || '').slice(0, 10)) {
            return false;
          }
          if (Math.abs((Number(c.total_amount) || 0) - (Number(validChallan.total_amount) || 0)) > 0.01) {
            return false;
          }
          const cDesc = String(c.items?.[0]?.item_description || '').trim().toLowerCase();
          return !firstDesc || !cDesc || firstDesc === cDesc;
        });
        if (alreadySavedMatch) {
          return NextResponse.json({
            success: true,
            challan: alreadySavedMatch,
            deduplicatedRetry: true,
          });
        }
      }

      const activeOthers = challans.filter((c) => c.id !== validChallan.id && !c.is_deleted && c.status !== 'void');
      const parts = parseMonthlyChallanParts(assignedChallanNumber, validChallan.challan_date || now);
      const triedChallanNums: any[] = [...activeOthers];
      if (Array.isArray(existingChLocks)) {
        for (const lk of existingChLocks) {
          if (
            lk?.value &&
            lk.challan_id !== validChallan.id &&
            (!lk.challan_id || !deletedIds.has(String(lk.challan_id)))
          ) {
            triedChallanNums.push({ challan_number: lk.value });
          }
        }
      }

      let candidateCh = assignedChallanNumber;
      const isPlaceholderOrConflict =
        !candidateCh ||
        candidateCh === 'SH/2026-27/0001' ||
        triedChallanNums.some(
          (c) =>
            c.challan_number &&
            String(c.challan_number).trim().toLowerCase() === candidateCh.toLowerCase()
        );
      if (isPlaceholderOrConflict) {
        candidateCh = computeNextUniqueChallanNumber(
          triedChallanNums,
          parts.prefix || 'SH/',
          validChallan.challan_date || now
        );
      }

      // Atomically claim the challan number in PostgreSQL so first saver wins & second saver gets next number
      for (let attempt = 0; attempt < 30; attempt++) {
        const claimStatus = await claimSequenceNumberInSupabase(
          'challan_num_locks',
          candidateCh,
          validChallan.id
        );
        if (claimStatus === 'claimed') {
          challanLockClaimed = true;
          break;
        }
        if (claimStatus === 'unavailable') {
          break;
        }
        // Conflict: check if lock was left behind by an explicitly deleted/void challan
        const existingLock = await fetchDocFromSupabase(
          'challan_num_locks',
          candidateCh.trim().toLowerCase()
        ).catch(() => null);
        const lockedByDeleted =
          existingLock?.challan_id &&
          (deletedIds.has(String(existingLock.challan_id)) ||
            challans.some((c) => c.id === existingLock.challan_id && (c.is_deleted || c.status === 'void')));
        if (lockedByDeleted) {
          await releaseSequenceNumberInSupabase('challan_num_locks', candidateCh, existingLock.challan_id);
          const reclaim = await claimSequenceNumberInSupabase(
            'challan_num_locks',
            candidateCh,
            validChallan.id
          );
          if (reclaim === 'claimed') {
            challanLockClaimed = true;
            break;
          }
          if (reclaim === 'unavailable') break;
        }
        triedChallanNums.push({ challan_number: candidateCh });
        candidateCh = computeNextUniqueChallanNumber(
          triedChallanNums,
          parts.prefix || 'SH/',
          validChallan.challan_date || now
        );
      }
      assignedChallanNumber = candidateCh;

      // Atomically claim PI number as well
      const triedPiNums: any[] = [...activeOthers];
      if (Array.isArray(existingPiLocks)) {
        for (const lk of existingPiLocks) {
          if (
            lk?.value &&
            lk.challan_id !== validChallan.id &&
            (!lk.challan_id || !deletedIds.has(String(lk.challan_id)))
          ) {
            triedPiNums.push({ pi_number: lk.value });
          }
        }
      }
      let candidatePi = assignedPINumber || '';
      const isPiConflict =
        !candidatePi ||
        triedPiNums.some(
          (c) => c.pi_number && String(c.pi_number).trim().toLowerCase() === candidatePi.toLowerCase()
        );
      if (isPiConflict) {
        candidatePi = computeNextUniquePINumber(triedPiNums, validChallan.challan_date || now);
      }
      for (let attempt = 0; attempt < 30; attempt++) {
        const piClaimStatus = await claimSequenceNumberInSupabase(
          'pi_num_locks',
          candidatePi,
          validChallan.id
        );
        if (piClaimStatus === 'claimed' || piClaimStatus === 'unavailable') {
          break;
        }
        const existingPiLock = await fetchDocFromSupabase(
          'pi_num_locks',
          candidatePi.trim().toLowerCase()
        ).catch(() => null);
        const lockedByDeleted =
          existingPiLock?.challan_id &&
          (deletedIds.has(String(existingPiLock.challan_id)) ||
            challans.some((c) => c.id === existingPiLock.challan_id && (c.is_deleted || c.status === 'void')));
        if (lockedByDeleted) {
          await releaseSequenceNumberInSupabase('pi_num_locks', candidatePi, existingPiLock.challan_id);
          const reclaim = await claimSequenceNumberInSupabase('pi_num_locks', candidatePi, validChallan.id);
          if (reclaim === 'claimed' || reclaim === 'unavailable') break;
        }
        triedPiNums.push({ pi_number: candidatePi });
        candidatePi = computeNextUniquePINumber(triedPiNums, validChallan.challan_date || now);
      }
      assignedPINumber = candidatePi;
    } else if (challans[idx]?.challan_number) {
      // Existing challan number is immutable once locked unless an Admin explicitly renumbers to an unclaimed number
      const existingNum = challans[idx].challan_number.trim();
      const wantsRenumber =
        operatorRole === 'admin' &&
        Boolean(assignedChallanNumber) &&
        assignedChallanNumber.toLowerCase() !== existingNum.toLowerCase() &&
        !challans.some(
          (c) =>
            c.id !== validChallan.id &&
            !c.is_deleted &&
            c.status !== 'void' &&
            String(c.challan_number || '').trim().toLowerCase() === assignedChallanNumber.toLowerCase()
        );
      if (wantsRenumber) {
        const claimStatus = await claimSequenceNumberInSupabase(
          'challan_num_locks',
          assignedChallanNumber,
          validChallan.id
        );
        if (claimStatus === 'claimed' || claimStatus === 'unavailable') {
          await releaseSequenceNumberInSupabase('challan_num_locks', existingNum, validChallan.id);
        } else {
          assignedChallanNumber = existingNum;
        }
      } else {
        assignedChallanNumber = existingNum;
      }
    }
    const isNewCreation = idx < 0;
    const previousChallanNumber = idx >= 0 ? challans[idx]?.challan_number : null;
    const incomingItems = (validChallan.items || []).map((it, i) => {
      const codeVal = it.code || it.item_code || it.product_id || null;
      return {
        ...it,
        id: it.id || crypto.randomUUID(),
        challan_id: validChallan.id,
        serial_number: it.serial_number || i + 1,
        product_id: codeVal,
        code: codeVal,
        item_code: codeVal,
        unit: it.unit || 'sheets',
        quantity: Number(it.quantity) || 0,
        rate: it.rate != null ? Number(it.rate) : null,
        amount: it.amount != null ? Number(it.amount) : null,
        created_at: it.created_at || now,
      };
    });

    const existingItems = idx >= 0 && Array.isArray(challans[idx]?.items) ? challans[idx].items : [];
    const preserveExistingItems =
      idx >= 0 &&
      existingItems.length > 0 &&
      incomingItems.length === 0 &&
      body.allow_empty_items !== true;

    // Never allow a brand-new billed challan with total_quantity/total_amount > 0 to persist empty items
    if (
      isNewCreation &&
      incomingItems.length === 0 &&
      body.allow_empty_items !== true &&
      ((Number(validChallan.total_quantity) || 0) > 0 || (Number(validChallan.total_amount) || 0) > 0)
    ) {
      return NextResponse.json(
        {
          success: false,
          error: 'Challan items cannot be empty when quantity or amount is non-zero. Please re-enter items.',
        },
        { status: 422 }
      );
    }

    const cleanItems: any[] = preserveExistingItems ? existingItems : incomingItems;

    // Revision Tracking: Track exact changes when challan is edited
    let revisionHistory = Array.isArray(challans[idx]?.revision_history)
      ? [...challans[idx].revision_history]
      : [];

    if (idx >= 0) {
      const prev = challans[idx];
      const diffs: string[] = [];

      // Check total amount change
      if (Number(prev.total_amount) !== Number(validChallan.total_amount)) {
        diffs.push(
          `Grand Total changed from ₹${Number(prev.total_amount || 0).toLocaleString('en-IN')} to ₹${Number(validChallan.total_amount || 0).toLocaleString('en-IN')}`
        );
      }

      // Check total quantity change
      if (Number(prev.total_quantity) !== Number(validChallan.total_quantity)) {
        diffs.push(`Total Quantity changed from ${prev.total_quantity} to ${validChallan.total_quantity}`);
      }

      // Check items modifications only when incoming items were explicitly provided
      const prevItems = prev.items || [];
      if (!preserveExistingItems) {
        cleanItems.forEach((newItem: any, i: number) => {
          const oldItem = prevItems[i] || prevItems.find((o: any) => o.id === newItem.id || o.item_description === newItem.item_description);
          if (oldItem) {
            if (oldItem.rate !== newItem.rate) {
              diffs.push(
                `Item "${newItem.item_description || 'Item #' + (i + 1)}": Rate changed from ₹${oldItem.rate ?? 0} to ₹${newItem.rate ?? 0}`
              );
            }
            if (oldItem.quantity !== newItem.quantity) {
              diffs.push(
                `Item "${newItem.item_description || 'Item #' + (i + 1)}": Qty changed from ${oldItem.quantity} to ${newItem.quantity}`
              );
            }
          } else {
            diffs.push(`Added new item: "${newItem.item_description || 'Item #' + (i + 1)}" (Qty: ${newItem.quantity}, Rate: ₹${newItem.rate || 0})`);
          }
        });
      }

      // Check delivery address / site
      if ((prev.site_name || '') !== (validChallan.site_name || '')) {
        diffs.push(`Site changed to "${validChallan.site_name || 'General'}"`);
      }
      if ((prev.challan_date || '') !== (validChallan.challan_date || '')) {
        diffs.push(`Challan date changed from ${prev.challan_date} to ${validChallan.challan_date}`);
      }

      if (diffs.length > 0) {
        revisionHistory.push({
          timestamp: now,
          edited_by: operatorName,
          user_role: operatorRole,
          reason: body.modification_reason || 'Challan updated with modified rates/quantities',
          changes: diffs,
          previous_total: prev.total_amount,
          new_total: validChallan.total_amount,
        });
      }
    }

    const finalRecord = {
      ...validChallan,
      user_id:
        operatorRole === 'employee'
          ? operatorUsername
          : validChallan.user_id && validChallan.user_id !== 'adminsh'
          ? validChallan.user_id
          : operatorUsername,
      created_by:
        (validChallan.created_by && validChallan.created_by.trim()) ||
        (idx >= 0 ? challans[idx].created_by : null) ||
        (operatorRole === 'employee' ? operatorUsername : operatorName),
      prepared_by:
        (validChallan.prepared_by && validChallan.prepared_by.trim()) ||
        (idx >= 0 ? challans[idx].prepared_by : null) ||
        operatorName,
      challan_number: assignedChallanNumber,
      pi_number: assignedPINumber,
      customer_id: validChallan.customer_id || '',
      customer_name: validChallan.customer_name || 'Walk-in Customer',
      customer_phone: validChallan.customer_phone || '',
      customer_address: validChallan.customer_address || '',
      delivery_address: validChallan.delivery_address || validChallan.customer_address || '',
      items: cleanItems,
      total_amount: (() => {
        if (validChallan.total_amount != null && !isNaN(Number(validChallan.total_amount))) {
          return Number(validChallan.total_amount);
        }
        const itemsSum = cleanItems.reduce((s: number, it: any) => {
          if (it.amount != null && !isNaN(Number(it.amount))) return s + Number(it.amount);
          return s + Math.max(0, (Number(it.quantity) || 0) * (Number(it.rate) || 0) - (Number(it.discount_amount) || 0));
        }, 0);
        const rawSub = itemsSum + (Number(validChallan.transportation_charges) || 0) + (Number(validChallan.loading_charges) || 0);
        const disc = Number(validChallan.discount_amount) || (Number(validChallan.discount_percent) > 0 ? Math.round(((rawSub * Number(validChallan.discount_percent)) / 100) * 100) / 100 : 0);
        const sub = Math.max(0, rawSub - disc);
        const cgst = validChallan.apply_gst ? (Number(validChallan.cgst_amount) || (sub > 0 ? Math.round(sub * 0.09 * 100) / 100 : 0)) : 0;
        const sgst = validChallan.apply_gst ? (Number(validChallan.sgst_amount) || (sub > 0 ? Math.round(sub * 0.09 * 100) / 100 : 0)) : 0;
        const add9 = validChallan.apply_additional_9 ? (Number(validChallan.additional_9_amount) || (sub > 0 ? Math.round(sub * 0.09 * 100) / 100 : 0)) : 0;
        const computed = Math.round((sub + cgst + sgst + add9) * 100) / 100;
        return computed > 0 ? computed : null;
      })(),
      revision_history: revisionHistory,
      updated_at: now,
      created_at: idx >= 0 ? challans[idx].created_at || now : now,
      is_deleted: false,
    };

    if (idx >= 0) {
      challans[idx] = finalRecord;
    } else {
      challans.push(finalRecord);
    }

    // 1. Primary persistence + 2. Fast race guard (on new creations) or parallel bundle write (on updates)
    let individualSaved = false;
    let bundleSaved = false;
    let freshRemote: any[] = [];
    const shouldSyncSequences = isNewCreation || finalRecord.challan_number !== previousChallanNumber;
    const canWriteFullBundle = bundleLoaded;

    if (idx >= 0) {
      // Updating existing challan (e.g. Signed Copy Received / Delivered / Edit): run individual + bundle writes in parallel
      const [indRes, bundleRes] = await Promise.all([
        saveChallanToFirestoreRest(finalRecord as Challan).catch((remoteErr) => {
          console.warn('Cloud individual challan save note:', remoteErr);
          return false;
        }),
        canWriteFullBundle
          ? Promise.all([
              safeWriteDataFileAsync('challans.json', challans).catch((writeErr) => {
                console.warn('Async writeDb skipped:', writeErr);
                return false;
              }),
              shouldSyncSequences ? syncSequenceCountersFromChallans(challans) : Promise.resolve(),
            ]).then(([ok]) => ok)
          : Promise.resolve(false),
      ]);
      individualSaved = indRes;
      bundleSaved = bundleRes;
    } else {
      try {
        individualSaved = await saveChallanToFirestoreRest(finalRecord as Challan);
      } catch (remoteErr) {
        console.warn('Cloud individual challan save note:', remoteErr);
      }

      // Only run slow post-save scan fallback if atomic PostgreSQL lock was unavailable
      if (!challanLockClaimed) {
        try {
          await new Promise((r) => setTimeout(r, 40));
          const supaDocs = await fetchCollectionDocsFromSupabase('challans', [
            'all_challans',
            'deleted_ids',
            'sequence_counters',
          ]).catch(() => []);
          freshRemote = Array.isArray(supaDocs)
            ? supaDocs.filter((d: any) => d && d.id && d.id !== 'all_challans' && !String(d.id).startsWith('seq_') && d.challan_number)
            : [];
          const conflicting = freshRemote.filter(
            (rc: any) =>
              rc &&
              !rc.is_deleted &&
              rc.status !== 'void' &&
              rc.id !== finalRecord.id &&
              rc.challan_number &&
              String(rc.challan_number).trim().toLowerCase() === finalRecord.challan_number.trim().toLowerCase()
          );
          if (conflicting.length > 0) {
            const allContenders = [...conflicting, finalRecord].sort((a, b) => {
              const cA = new Date(a.created_at || 0).getTime();
              const cB = new Date(b.created_at || 0).getTime();
              if (cA !== cB) return cA - cB;
              return String(a.id).localeCompare(String(b.id));
            });
            if (allContenders[0]?.id !== finalRecord.id) {
              const parts = parseMonthlyChallanParts(finalRecord.challan_number, finalRecord.challan_date || now);
              const combinedMap = new Map<string, any>();
              for (const item of [...challans, ...freshRemote]) {
                if (item && item.id) combinedMap.set(item.id, item);
              }
              const combined = Array.from(combinedMap.values());
              finalRecord.challan_number = computeNextUniqueChallanNumber(
                combined,
                parts.prefix || 'SH/',
                finalRecord.challan_date || now
              );
              if (
                finalRecord.pi_number &&
                freshRemote.some(
                  (rc: any) =>
                    rc &&
                    !rc.is_deleted &&
                    rc.id !== finalRecord.id &&
                    rc.pi_number &&
                    String(rc.pi_number).trim().toLowerCase() === finalRecord.pi_number!.trim().toLowerCase()
                )
              ) {
                finalRecord.pi_number = computeNextUniquePINumber(combined, finalRecord.challan_date || now);
              }
              finalRecord.updated_at = new Date().toISOString();
              const rIdx = challans.findIndex((c) => c.id === finalRecord.id);
              if (rIdx >= 0) challans[rIdx] = finalRecord;
              individualSaved = (await saveChallanToFirestoreRest(finalRecord as Challan)) || individualSaved;
            }
          }
        } catch (raceErr) {
          console.warn('Cross-lambda race check note:', raceErr);
        }
      }

      // Sync local /tmp cache immediately, and offload heavy 1MB+ all_challans bundle write to Next.js after()
      // so 4 concurrent phones never block or timeout on PostgreSQL all_challans row lock contention!
      const fIdx = challans.findIndex((c: any) => c.id === finalRecord.id);
      if (fIdx >= 0) challans[fIdx] = finalRecord;
      else challans.push(finalRecord);

      if (canWriteFullBundle) {
        if (individualSaved) {
          after(async () => {
            try {
              const { list: latestMerged, bundleLoaded: bgBundleLoaded } = await mergeLocalAndRemoteChallans(true, true);
              if (!bgBundleLoaded) {
                console.warn('Skipping background challans bundle overwrite: authoritative bundle did not load cleanly.');
                return;
              }
              const mergedMap = new Map<string, any>();
              for (const item of latestMerged) {
                if (item?.id) mergedMap.set(item.id, item);
              }
              const cur = mergedMap.get(finalRecord.id);
              const tCur = cur ? new Date(cur.updated_at || cur.created_at || 0).getTime() : 0;
              const tFinal = new Date(finalRecord.updated_at || finalRecord.created_at || 0).getTime();
              if (!cur || tFinal >= tCur) {
                mergedMap.set(finalRecord.id, finalRecord);
              }
              const nextBundle = Array.from(mergedMap.values());
              // Guard against unexpected partial shrink dropping existing challans
              if (nextBundle.length + 5 < challans.length) {
                for (const c of challans) {
                  if (c?.id && !mergedMap.has(c.id)) {
                    mergedMap.set(c.id, c);
                  }
                }
              }
              const safeBundle = Array.from(mergedMap.values());
              await Promise.all([
                safeWriteDataFileAsync('challans.json', safeBundle),
                shouldSyncSequences ? syncSequenceCountersFromChallans(safeBundle) : Promise.resolve(),
              ]);
            } catch (bgErr) {
              console.warn('Background challans bundle refresh note:', bgErr);
            }
          });
        } else {
          try {
            const [writeOk] = await Promise.all([
              safeWriteDataFileAsync('challans.json', challans),
              shouldSyncSequences ? syncSequenceCountersFromChallans(challans) : Promise.resolve(),
            ]);
            bundleSaved = writeOk;
          } catch (writeErr) {
            console.warn('Fallback bundle write skipped:', writeErr);
          }
        }
      }
    }

    if (!individualSaved && !bundleSaved) {
      return NextResponse.json(
        { success: false, error: 'Failed to persist challan to cloud database. Please retry.' },
        { status: 503 }
      );
    }

    // Cascade-update linked manual ledger entries & payments when an existing challan is renumbered
    if (!isNewCreation && previousChallanNumber && finalRecord.challan_number !== previousChallanNumber) {
      try {
        await Promise.all([
          syncFromFirestoreIfCold('manual_ledger_entries.json', [], true),
          syncFromFirestoreIfCold('payments.json', [], true),
        ]);
        const {
          getManualLedgerEntries,
          saveManualLedgerEntries,
          getPayments,
          savePayments,
        } = await import('@/lib/server-accounting');

        const manualEntries = getManualLedgerEntries();
        let manualUpdated = false;
        const nextManual = manualEntries.map((mle) => {
          if (mle.challan_id !== finalRecord.id) return mle;
          const oldVch = (mle.voucher_no || '').trim();
          const newChNo = finalRecord.challan_number.trim();
          const updatedPart = mle.particulars && mle.particulars.includes(previousChallanNumber)
            ? mle.particulars.replace(previousChallanNumber, newChNo)
            : mle.particulars;
          const nextVch = oldVch.toLowerCase() === previousChallanNumber.trim().toLowerCase() ? newChNo : mle.voucher_no;
          if (nextVch !== mle.voucher_no || updatedPart !== mle.particulars) {
            manualUpdated = true;
            return { ...mle, voucher_no: nextVch, particulars: updatedPart, last_updated: new Date().toISOString() };
          }
          return mle;
        });
        if (manualUpdated) {
          saveManualLedgerEntries(nextManual);
          await safeWriteDataFileAsync('manual_ledger_entries.json', nextManual);
        }

        const allPayments = getPayments();
        let payUpdated = false;
        const nextPayments = allPayments.map((p) => {
          if (p.challan_id !== finalRecord.id) return p;
          if ((p.challan_number || '').trim().toLowerCase() === previousChallanNumber.trim().toLowerCase()) {
            payUpdated = true;
            return { ...p, challan_number: finalRecord.challan_number.trim() };
          }
          return p;
        });
        if (payUpdated) {
          savePayments(nextPayments);
          await safeWriteDataFileAsync('payments.json', nextPayments);
        }
      } catch (cascadeErr) {
        console.warn('Challan number cascade note:', cascadeErr);
      }
    }

    // Automatic zero-latency item-history backup whenever an existing challan's items change
    if (
      idx >= 0 &&
      existingItems.length > 0 &&
      !preserveExistingItems &&
      JSON.stringify(existingItems) !== JSON.stringify(cleanItems)
    ) {
      after(async () => {
        try {
          const prevBackup = await fetchDocFromSupabase('challan_item_backups', validChallan.id).catch(() => null);
          const historyList = Array.isArray(prevBackup?.snapshots) ? [...prevBackup.snapshots] : [];
          historyList.unshift({
            saved_at: now,
            saved_by: operatorName,
            challan_number: assignedChallanNumber,
            total_quantity: challans[idx]?.total_quantity ?? existingItems.reduce((s: number, it: any) => s + (Number(it.quantity) || 0), 0),
            total_amount: challans[idx]?.total_amount ?? null,
            items: existingItems,
          });
          await saveDocToSupabase('challan_item_backups', validChallan.id, {
            id: validChallan.id,
            challan_number: assignedChallanNumber,
            updated_at: now,
            snapshots: historyList.slice(0, 5),
          });
        } catch (bkErr) {
          console.warn('Challan item backup snapshot note:', bkErr);
        }
      });
    }

    // Offload heavy 2MB+ customer material/site sync to Next.js after() so POST /api/challans returns in ~1.5s instead of 12s+
    if (finalRecord.customer_id && !finalRecord.is_deleted && finalRecord.status !== 'void' && finalRecord.status !== 'cancelled') {
      after(async () => {
        try {
          invalidateDataCache('customers.json');
          await syncFromFirestoreIfCold('customers.json', [], true);
          const { getAllCustomers, saveCustomersAsync } = await import('@/lib/server-accounting');
          const allCusts = [...getAllCustomers()];
          const cIdx = allCusts.findIndex(
            (c) =>
              c.id === finalRecord.customer_id ||
              (finalRecord.customer_name &&
                (c.name?.trim().toLowerCase() === finalRecord.customer_name.trim().toLowerCase() ||
                  c.business_name?.trim().toLowerCase() === finalRecord.customer_name.trim().toLowerCase()))
          );
          if (cIdx >= 0) {
            const cust = allCusts[cIdx];
            const chAddr = (finalRecord.delivery_address || finalRecord.customer_address || '').trim();
            const chSiteName = (finalRecord.site_name || '').trim();
            const updatedSites =
              chSiteName && chSiteName !== 'All Sites'
                ? deduplicateCustomerSites([
                    ...(Array.isArray(cust.sites) ? cust.sites : []),
                    {
                      id: finalRecord.site_id || `site_${cust.id}_${Date.now()}`,
                      customer_id: cust.id,
                      site_name: chSiteName,
                      site_address: chAddr || cust.delivery_address || 'Thane (W)',
                      ...(finalRecord.site_incharge ? { contact_person: finalRecord.site_incharge, site_incharge: finalRecord.site_incharge } : {}),
                      ...(finalRecord.site_incharge_phone ? { phone: finalRecord.site_incharge_phone } : {}),
                      updated_at: now,
                      created_at: finalRecord.created_at || now,
                      is_active: true,
                    },
                  ])
                : cust.sites;

            const mergedRates = syncItemsIntoCustomerMaterialRates(cust.material_rates, finalRecord.items || [], {
              site_id: finalRecord.site_id || null,
              site_name: chSiteName || null,
              sites: updatedSites || cust.sites,
              deleted_rate_ids: cust.deleted_rate_ids,
              updated_at: now,
            });

            allCusts[cIdx] = {
              ...cust,
              ...(updatedSites ? { sites: updatedSites } : {}),
              material_rates: mergedRates,
              updated_at: now,
            };
            await saveCustomersAsync(allCusts);
            invalidateDataCache('customers.json');
          }
        } catch (custSyncErr) {
          console.warn('Challan -> customer material/site sync note:', custSyncErr);
        }
      });
    }

    return NextResponse.json({ success: true, challan: finalRecord });
  } catch (err: any) {
    console.error('Error saving challan:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Failed to save challan' },
      { status: 500 }
    );
  }
  });
}

export const PUT = POST;

/**
 * DELETE /api/challans?id=XYZ
 * Performs soft-delete or permanent delete with dual sync
 */
export async function DELETE(req: NextRequest) {
  return withChallanWriteLock(async () => {
  invalidateChallansCache();
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const operatorRole = session.role;
  const operatorUsername = session.username;
  const operatorName = session.name || session.username;

  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const permanent = searchParams.get('permanent') === 'true';

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Missing challan identifier (id required)' },
        { status: 400 }
      );
    }

    if (operatorRole !== 'admin') {
      return NextResponse.json(
        {
          success: false,
          error: 'Permission denied. Staff members cannot delete challan records. Please contact an Administrator.',
        },
        { status: 403 }
      );
    }

    // Only record permanent deletion tombstone when permanently purging;
    // soft-deleted challans remain restorable in Settings -> Recycle Bin
    if (permanent) {
      await addDeletedChallanId(id);
    }

    const { list: challans, bundleLoaded } = await mergeLocalAndRemoteChallans(true, true);
    const targetIdx = challans.findIndex((c) => c.id === id);

    let deletedItem: any = targetIdx >= 0 ? challans[targetIdx] : null;
    const deletedAt = new Date().toISOString();

    if (targetIdx >= 0) {
      if (permanent) {
        challans.splice(targetIdx, 1);
      } else {
        challans[targetIdx] = {
          ...challans[targetIdx],
          is_deleted: true,
          deleted_at: deletedAt,
          deleted_by: operatorName,
          updated_at: deletedAt,
        };
        deletedItem = challans[targetIdx];
      }

      if (bundleLoaded) {
        try {
          await safeWriteDataFileAsync('challans.json', challans);
        } catch (err) {
          console.warn('writeDb delete note:', err);
        }
      }
    }

    // Sync deletion to Cloud Firestore strictly for this document ID
    try {
      if (permanent) {
        await deleteChallanFromFirestoreRest(id);
      } else if (deletedItem) {
        await saveChallanToFirestoreRest({
          ...deletedItem,
          is_deleted: true,
          deleted_at: deletedAt,
          deleted_by: operatorName,
        });
      }
    } catch (remoteErr) {
      console.warn('Remote deletion sync note:', remoteErr);
    }

    if (deletedItem) {
      await Promise.all([
        deletedItem.challan_number
          ? releaseSequenceNumberInSupabase('challan_num_locks', deletedItem.challan_number, id).catch(() => false)
          : Promise.resolve(false),
        deletedItem.pi_number
          ? releaseSequenceNumberInSupabase('pi_num_locks', deletedItem.pi_number, id).catch(() => false)
          : Promise.resolve(false),
        syncSequenceCountersFromChallans(challans),
      ]);
      recordAuditLog({
        entity_type: 'challan',
        entity_id: id,
        reference_no: deletedItem.challan_number,
        user_id: operatorUsername,
        user_name: operatorName,
        action: permanent ? 'ADMIN_PERMANENT_DELETE_CHALLAN' : 'ADMIN_DELETE_CHALLAN',
        previous_values: deletedItem,
        reason: permanent ? 'Permanently purged from Recycle Bin' : 'Moved to Recycle Bin by Admin',
      });
    }

    return NextResponse.json({
      success: true,
      deleted: true,
      id,
      permanent,
    });
  } catch (err: any) {
    console.error('Error deleting challan:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Failed to delete challan' },
      { status: 500 }
    );
  }
  });
}
