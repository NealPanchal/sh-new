import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedSession } from '@/lib/server-auth';
import { cleanTallyParticulars, buildEmployeeCustomerActivitySets, isCustomerVisibleToEmployee } from '@/lib/utils';
import { syncFromFirestoreIfCold, safeWriteDataFileAsync, safeWriteDataFile, isDataFileHydrated, isDataFileDegraded, readRuntimeTmpDataFile } from '@/lib/server-storage';
import {
  deleteDocFromFirestoreRest,
  saveChallanToFirestoreRest,
  fetchAllChallansWithMeta,
} from '@/lib/server-firestore';
import { fetchDocFromSupabase, isSupabaseInCooldown } from '@/lib/server-supabase';
import {
  computeCustomerLedger,
  computeAllPartiesLedgerSummary,
  addManualLedgerEntry,
  getManualLedgerEntries,
  getGoodsReturns,
  deleteManualLedgerEntry,
  deleteLedgerEntry,
  deleteLedgerEntryAsync,
  clearCustomerLedgerAsync,
  clearAllLedgersAsync,
  recordAuditLog,
  ManualLedgerEntry,
} from '@/lib/server-accounting';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

let lastChallansLedgerSyncAt = 0;

/**
 * Hydrate challans.json for Ledger using BOTH all_challans bundle AND individual challans/* rows,
 * taking the newest updated_at per challan ID so Signed Copy Received / Delivered reflects immediately.
 */
async function syncAuthoritativeChallansForLedger(forceFresh = false): Promise<boolean> {
  if (!forceFresh && Date.now() - lastChallansLedgerSyncAt < 60000 && isDataFileHydrated('challans.json')) {
    const cached = readRuntimeTmpDataFile<any[]>('challans.json', []);
    if (Array.isArray(cached) && cached.length > 0) {
      return true;
    }
  }
  // When Supabase is in cooldown and runtime cache already has challans, avoid burning 300+ Firestore reads on every GET
  if (isSupabaseInCooldown() && isDataFileHydrated('challans.json')) {
    const cached = readRuntimeTmpDataFile<any[]>('challans.json', []);
    if (Array.isArray(cached) && cached.length > 0) {
      return true;
    }
  }
  try {
    const [remoteMeta, delDoc] = await Promise.all([
      fetchAllChallansWithMeta(true, forceFresh),
      fetchDocFromSupabase('challans', 'deleted_ids').catch(() => null),
    ]);
    const remote = remoteMeta.challans;
    const deletedIds = new Set<string>(Array.isArray(delDoc?.ids) ? delDoc.ids.map(String) : []);
    if (Array.isArray(remote) && remote.length > 0 && remoteMeta.bundleLoaded) {
      const filtered = remote.filter((c) => c && c.id && !(deletedIds.has(c.id) && !c.is_deleted));
      safeWriteDataFile('challans.json', filtered, true);
      lastChallansLedgerSyncAt = Date.now();
      return true;
    }
  } catch (err) {
    console.warn('[Ledger API] Authoritative challan sync fallback:', err);
  }
  const fallback = await syncFromFirestoreIfCold('challans.json', [], false);
  return Array.isArray(fallback) && fallback.length > 0 && !isDataFileDegraded('challans.json');
}

export async function GET(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  const customerId = searchParams.get('customerId');
  const summary = searchParams.get('summary');
  const customerName = searchParams.get('customerName') || undefined;
  const siteId = searchParams.get('siteId') || undefined;
  const siteName = searchParams.get('siteName') || undefined;
  const fromDate = searchParams.get('fromDate') || undefined;
  const toDate = searchParams.get('toDate') || undefined;
  const typeFilter = searchParams.get('type') || undefined;
  const includeEntries = searchParams.get('includeEntries') === 'true' || searchParams.get('includeEntries') === '1';
  const forceFresh = searchParams.get('fresh') === 'true' || searchParams.get('fresh') === '1';

  try {
    const [, , custSynced, chSynced] = await Promise.all([
      syncFromFirestoreIfCold('manual_ledger_entries.json', [], forceFresh),
      syncFromFirestoreIfCold('payments.json', [], forceFresh),
      syncFromFirestoreIfCold('customers.json', [], forceFresh),
      syncAuthoritativeChallansForLedger(forceFresh),
      syncFromFirestoreIfCold('quotations.json', [], forceFresh),
      syncFromFirestoreIfCold('goods_returns.json', [], forceFresh),
      syncFromFirestoreIfCold('site_adjustments.json', [], forceFresh),
      syncFromFirestoreIfCold('customer_sites.json', [], forceFresh),
    ]);

    const isEmployee = session.role === 'employee';

    const isLedgerCloudSynced = Boolean(
      chSynced &&
      !isDataFileDegraded('challans.json') &&
      !isDataFileDegraded('customers.json') &&
      !isDataFileDegraded('payments.json') &&
      !isDataFileDegraded('manual_ledger_entries.json')
    );

    // Strict employee customer segregation: employee sees created/assigned OR billed customers
    if (isEmployee) {
      const { getAllCustomers, getAllChallans, getAllQuotations } = await import('@/lib/server-accounting');
      await syncFromFirestoreIfCold('quotations.json', [], false).catch(() => []);
      const allCusts = getAllCustomers();
      const activitySets = buildEmployeeCustomerActivitySets(
        session.name,
        session.username,
        getAllChallans(),
        getAllQuotations(),
        (session as any).id
      );

      const myCustomers = allCusts.filter((c) =>
        isCustomerVisibleToEmployee(c, session.name, session.username, activitySets, (session as any).id)
      );

      // Employee overall ledger summary -> strictly filtered to their own customers
      if (summary === 'all' || customerId === 'all') {
        const myCustIds = new Set(myCustomers.map((c) => c.id));
        const myCustNames = new Set(myCustomers.map((c) => (c.name || c.business_name || '').toLowerCase().trim()));
        const fullSummary = computeAllPartiesLedgerSummary({ includeEntries });
        const filteredParties = (fullSummary.parties || []).filter((p: any) =>
          myCustIds.has(p.id) ||
          (p.name && myCustNames.has(p.name.toLowerCase().trim())) ||
          (p.business_name && myCustNames.has(p.business_name.toLowerCase().trim()))
        );
        const fDebit = filteredParties.reduce((sum: number, p: any) => sum + (Number(p.total_debit) || 0), 0);
        const fCredit = filteredParties.reduce((sum: number, p: any) => sum + (Number(p.total_credit) || 0), 0);
        const fOutstanding = fDebit - fCredit;

        const filteredSummary = {
          summary: {
            totalParties: filteredParties.length,
            totalDebit: fDebit,
            totalCredit: fCredit,
            totalOutstanding: fOutstanding,
            totalReceivable: filteredParties.reduce((sum: number, p: any) => sum + Math.max(0, Number(p.closing_balance) || 0), 0),
            totalPayable: filteredParties.reduce((sum: number, p: any) => sum + Math.abs(Math.min(0, Number(p.closing_balance) || 0)), 0),
          },
          parties: filteredParties,
        };
        return NextResponse.json(
          { success: true, allPartiesSummary: filteredSummary, goodsReturns: getGoodsReturns(), cloudSynced: isLedgerCloudSynced, degraded: !isLedgerCloudSynced },
          { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
        );
      }

      // Check if specific customer belongs to this employee
      if (customerId) {
        const belongs = myCustomers.some(
          (c) =>
            c.id === customerId ||
            (c.name && c.name.toLowerCase().trim() === customerId.toLowerCase().trim()) ||
            (c.business_name && c.business_name.toLowerCase().trim() === customerId.toLowerCase().trim())
        );
        if (!belongs) {
          return NextResponse.json(
            { success: false, error: 'Access denied: Employees can only view their own assigned customers ledger' },
            { status: 403 }
          );
        }
      }
    }

    // Admin Bin & Activity Audit Trail (Deleted items + Who Made Changes)
    if (searchParams.get('bin') === 'true') {
      if (isEmployee) {
        return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 403 });
      }
      const { getAllChallans, getAuditLogs } = await import('@/lib/server-accounting');
      const deletedChallans = getAllChallans()
        .filter((c) => c.is_deleted || c.status === 'void' || (c as any).is_cleared)
        .sort((a, b) => new Date(b.deleted_at || b.updated_at || 0).getTime() - new Date(a.deleted_at || a.updated_at || 0).getTime())
        .slice(0, 100);
      const auditLogs = getAuditLogs().slice(0, 150);
      return NextResponse.json(
        { success: true, deletedChallans, auditLogs },
        { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
      );
    }

    // Overall summary across all parties (Admin / Full access)
    if (summary === 'all' || customerId === 'all') {
      const summaryResult = computeAllPartiesLedgerSummary({ includeEntries });
      return NextResponse.json(
        { success: true, allPartiesSummary: summaryResult, goodsReturns: getGoodsReturns(), cloudSynced: isLedgerCloudSynced, degraded: !isLedgerCloudSynced },
        { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
      );
    }

    if (!customerId) {
      return NextResponse.json({ success: false, error: 'Customer ID is required' }, { status: 400 });
    }

    const result = computeCustomerLedger(customerId, {
      customerName,
      siteId,
      siteName,
      fromDate,
      toDate,
      typeFilter,
    });

    return NextResponse.json(
      { success: true, ledger: result, goodsReturns: getGoodsReturns() },
      { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
    );
  } catch (err: any) {
    console.error('Error computing ledger:', err);
    return NextResponse.json({ success: false, error: err.message || 'Server error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const operatorRole = session.role;
  const operatorName = session.name || session.username;

  if (operatorRole === 'employee') {
    return NextResponse.json(
      { success: false, error: 'Permission denied. Only Admins can add or record ledger entries.' },
      { status: 403 }
    );
  }

  try {
    await Promise.all([
      syncFromFirestoreIfCold('manual_ledger_entries.json', [], true),
      syncFromFirestoreIfCold('challans.json', [], false),
      syncFromFirestoreIfCold('customer_sites.json', [], false),
      syncFromFirestoreIfCold('customers.json', [], false),
    ]);
    const body = await req.json();

    // 1-Click Rebuild customer ledger with all challans
    if (body.action === 'rebuild' || body.action === 'rebuild_customer_ledger') {
      const { customer_id } = body;
      if (!customer_id) {
        return NextResponse.json({ success: false, error: 'Customer ID is required' }, { status: 400 });
      }
      const { rebuildCustomerLedgerFromChallans } = await import('@/lib/server-accounting');
      const result = rebuildCustomerLedgerFromChallans(customer_id, operatorName);
      return NextResponse.json(result);
    }

    const { id: clientEntryId, customer_id, customer_name, date, particulars, payment_type, voucher_no, debit, credit, site_name, challan_id } = body;

    if (!customer_id || !particulars || (!debit && !credit)) {
      return NextResponse.json(
        { success: false, error: 'Customer, Particulars, and Debit/Credit amount are required' },
        { status: 400 }
      );
    }

    const isDebit = (Number(debit) || 0) > 0;
    const cleanPart = cleanTallyParticulars(particulars, isDebit);
    const preferredId =
      typeof clientEntryId === 'string' && /^mle_[a-zA-Z0-9_-]{4,}$/.test(clientEntryId.trim())
        ? clientEntryId.trim()
        : `mle_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const entry: ManualLedgerEntry = {
      id: preferredId,
      customer_id,
      customer_name: customer_name ? customer_name.trim() : undefined,
      date: date || new Date().toISOString().slice(0, 10),
      particulars: cleanPart,
      payment_type: payment_type || (isDebit ? 'Sales GST' : 'Receipt'),
      voucher_no: voucher_no ? voucher_no.trim() : (isDebit ? `VCH-${Date.now().toString().slice(-4)}` : `REC-${Date.now().toString().slice(-4)}`),
      debit: isDebit ? Number(debit) || 0 : 0,
      credit: !isDebit ? Number(credit) || 0 : 0,
      site_name: site_name ? site_name.trim() : undefined,
      challan_id: challan_id ? challan_id.trim() : undefined,
      created_at: new Date().toISOString(),
      created_by: operatorName,
    };

    addManualLedgerEntry(entry);
    await safeWriteDataFileAsync('manual_ledger_entries.json', getManualLedgerEntries());

    // Auto-save site if provided
    if (site_name && site_name.trim() && customer_id) {
      try {
        const { getCustomerSites, addOrUpdateSite } = await import('@/lib/server-accounting');
        const sites = getCustomerSites();
        const cleanSite = site_name.trim();
        const existing = sites.find(
          (s) => (s.customer_id === customer_id || s.customer_id.toLowerCase() === customer_id.toLowerCase()) &&
                 s.site_name.toLowerCase() === cleanSite.toLowerCase()
        );
        if (!existing) {
          addOrUpdateSite({
            id: `site_${customer_id}_${cleanSite.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now()}`,
            customer_id,
            site_name: cleanSite,
            site_address: `${cleanSite} Site`,
            opening_balance: 0,
            credit_adjustment: 0,
            debit_adjustment: 0,
            current_balance: 0,
            order_index: sites.length,
            is_verified: true,
            verified_at: new Date().toISOString(),
            verified_by: operatorName,
            is_active: true,
            created_at: new Date().toISOString(),
          });
        }
      } catch (siteErr) {
        console.warn('Auto-save site from manual entry note:', siteErr);
      }
    }

    recordAuditLog({
      entity_type: 'site_adjustment',
      entity_id: entry.id,
      user_id: session?.username || 'adminsh',
      user_name: operatorName,
      action: 'ADD_LEDGER_ENTRY',
      updated_values: entry,
      reason: `Manual ledger entry [${entry.payment_type}] ${entry.voucher_no} - ₹${(entry.debit || entry.credit).toLocaleString('en-IN')}`,
    });

    return NextResponse.json({ success: true, entry });
  } catch (err: any) {
    console.error('Error adding ledger entry:', err);
    return NextResponse.json({ success: false, error: err.message || 'Server error' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const operatorName = session.name || session.username;
  const operatorRole = session.role;
  const operatorUsername = session.username;

  if (operatorRole === 'employee') {
    return NextResponse.json(
      { success: false, error: 'Permission denied. Only Admins can edit ledger data.' },
      { status: 403 }
    );
  }

  try {
    await Promise.all([
      syncFromFirestoreIfCold('manual_ledger_entries.json', [], true),
      syncFromFirestoreIfCold('challans.json', [], false),
      syncFromFirestoreIfCold('customer_sites.json', [], false),
      syncFromFirestoreIfCold('customers.json', [], false),
    ]);
    const body = await req.json();
    const {
      id,
      customer_id,
      date,
      particulars,
      payment_type,
      voucher_no,
      debit,
      credit,
      site_name,
      challan_id,
      manual_id,
      source_type,
      reason,
    } = body;

    const targetId = id || manual_id || challan_id;
    if (!targetId) {
      return NextResponse.json({ success: false, error: 'Entry ID is required for editing' }, { status: 400 });
    }

    const now = new Date().toISOString();
    const reasonText = (reason || '').trim() || 'Admin ledger adjustment / correction';

    const {
      getManualLedgerEntries,
      saveManualLedgerEntries,
      getAllChallans,
      saveAllChallans,
      addOrUpdateSite,
      getCustomerSites,
      recordAuditLog,
    } = await import('@/lib/server-accounting');

    let updatedRecord: any = null;
    const manualEntries = getManualLedgerEntries();
    const manualIdx = manualEntries.findIndex((m) => m.id === targetId || (manual_id && m.id === manual_id));

    if (manualIdx >= 0) {
      const prev = manualEntries[manualIdx];
      const diffs: string[] = [];
      if (Number(prev.debit) !== Number(debit)) diffs.push(`Debit: ₹${prev.debit} → ₹${debit}`);
      if (Number(prev.credit) !== Number(credit)) diffs.push(`Credit: ₹${prev.credit} → ₹${credit}`);
      if (prev.particulars !== particulars) diffs.push(`Particulars: "${prev.particulars}" → "${particulars}"`);
      if (prev.site_name !== site_name) diffs.push(`Site: "${prev.site_name || 'General'}" → "${site_name || 'General'}"`);

      const revisions = Array.isArray(prev.revision_history) ? [...prev.revision_history] : [];
      revisions.push({
        timestamp: now,
        edited_by: operatorName,
        reason: reasonText,
        changes: diffs,
      });

      const isDr = debit !== undefined ? Number(debit) > 0 : Number(prev.debit) > 0;
      const cleanPart = particulars ? cleanTallyParticulars(particulars, isDr) : cleanTallyParticulars(prev.particulars, isDr);

      manualEntries[manualIdx] = {
        ...prev,
        date: date || prev.date,
        particulars: cleanPart,
        payment_type: payment_type || (isDr ? 'Sales GST' : 'Receipt'),
        voucher_no: voucher_no ? voucher_no.trim() : prev.voucher_no,
        debit: isDr ? (debit !== undefined ? Number(debit) || 0 : prev.debit) : 0,
        credit: !isDr ? (credit !== undefined ? Number(credit) || 0 : prev.credit) : 0,
        site_name: site_name !== undefined ? (site_name ? site_name.trim() : undefined) : prev.site_name,
        last_updated: now,
        updated_by: operatorName,
        reason: reasonText,
        revision_history: revisions,
      };
      saveManualLedgerEntries(manualEntries);
      await safeWriteDataFileAsync('manual_ledger_entries.json', manualEntries);
      updatedRecord = manualEntries[manualIdx];
    } else {
      // Create manual entry override so changes to debit/credit, amounts, and sites persist in ledger
      const isDr = (Number(debit) || 0) > 0;
      const cleanPart = particulars ? cleanTallyParticulars(particulars, isDr) : (isDr ? 'To SALE GST 18%' : 'By Cash');
      const diffs: string[] = [];
      diffs.push(`Admin ledger update: ${isDr ? 'Debit ₹' + debit : 'Credit ₹' + credit}`);
      if (particulars) diffs.push(`Particulars: "${cleanPart}"`);
      if (site_name) diffs.push(`Site: "${site_name}"`);

      const newEntry = {
        id: targetId.startsWith('mle_') ? targetId : `mle_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        customer_id: customer_id || '',
        date: date || now.slice(0, 10),
        particulars: cleanPart,
        payment_type: payment_type || (isDr ? 'Sales GST' : 'Receipt'),
        voucher_no: voucher_no ? voucher_no.trim() : '',
        debit: isDr ? Number(debit) || 0 : 0,
        credit: !isDr ? Number(credit) || 0 : 0,
        site_name: site_name ? site_name.trim() : undefined,
        challan_id: challan_id || (source_type === 'challan' ? targetId : undefined),
        source_type: 'manual' as const,
        last_updated: now,
        updated_by: operatorName,
        reason: reasonText,
        revision_history: [
          {
            timestamp: now,
            edited_by: operatorName,
            reason: reasonText,
            changes: diffs,
          },
        ],
        created_at: now,
      };
      manualEntries.push(newEntry);
      saveManualLedgerEntries(manualEntries);
      await safeWriteDataFileAsync('manual_ledger_entries.json', manualEntries);
      if (!updatedRecord) updatedRecord = newEntry;
    }

    // Update linked challan ONLY when editing an actual sales challan debit row (never overwrite challan from receipt/payment edits)
    const isEditingActualChallan = manualIdx < 0 && source_type === 'challan';
    if (isEditingActualChallan && (challan_id || targetId)) {
      const challans = getAllChallans();
      const chIdx = challans.findIndex(
        (c) => c.id === (challan_id || targetId) || (c.challan_number && c.challan_number.toLowerCase() === (voucher_no || '').toLowerCase())
      );
      if (chIdx >= 0) {
        const prevCh = challans[chIdx];
        const diffs: string[] = [];
        if (Number(debit) > 0 && Number(prevCh.total_amount) !== Number(debit)) {
          diffs.push(`Challan Total: ₹${prevCh.total_amount} → ₹${debit}`);
        }
        if (site_name && prevCh.site_name !== site_name) {
          diffs.push(`Site: "${prevCh.site_name || 'General'}" → "${site_name}"`);
        }

        const revisions = Array.isArray(prevCh.revision_history) ? [...prevCh.revision_history] : [];
        revisions.push({
          timestamp: now,
          edited_by: operatorName,
          user_role: operatorRole,
          reason: reasonText,
          changes: diffs.length > 0 ? diffs : [`Ledger accounting effect updated to ${Number(debit) > 0 ? 'Debit' : 'Credit'}`],
          previous_total: prevCh.total_amount,
          new_total: Number(debit) > 0 ? Number(debit) : Number(credit),
        });

        challans[chIdx] = {
          ...prevCh,
          total_amount: Number(debit) > 0 ? Number(debit) : prevCh.total_amount,
          site_name: site_name ? site_name.trim() : prevCh.site_name,
          revision_history: revisions,
          updated_at: now,
        };
        saveAllChallans(challans);
        await safeWriteDataFileAsync('challans.json', challans);
        await saveChallanToFirestoreRest(challans[chIdx] as any).catch(() => {});
        if (!updatedRecord) updatedRecord = challans[chIdx];
      }
    }

    // Auto-save / update site if provided
    if (site_name && site_name.trim() && customer_id) {
      try {
        const cleanSite = site_name.trim();
        const sites = getCustomerSites();
        const existing = sites.find(
          (s) => (s.customer_id === customer_id || s.customer_id.toLowerCase() === customer_id.toLowerCase()) &&
                 s.site_name.toLowerCase() === cleanSite.toLowerCase()
        );
        if (!existing) {
          addOrUpdateSite({
            id: `site_${customer_id}_${cleanSite.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now()}`,
            customer_id,
            site_name: cleanSite,
            site_address: `${cleanSite} Site`,
            opening_balance: 0,
            credit_adjustment: 0,
            debit_adjustment: Number(debit) || 0,
            current_balance: Number(debit) || 0,
            order_index: sites.length,
            is_verified: true,
            verified_at: now,
            verified_by: operatorName,
            is_active: true,
            created_at: now,
          });
        }
      } catch (siteErr) {
        console.warn('Auto-save site note:', siteErr);
      }
    }

    recordAuditLog({
      entity_type: 'site_adjustment',
      entity_id: targetId,
      user_id: operatorUsername,
      user_name: operatorName,
      action: 'UPDATE_LEDGER_ENTRY',
      updated_values: { debit, credit, particulars, site_name, date, voucher_no },
      reason: `Ledger entry updated [${payment_type || 'Adjustment'}]: ${reasonText}`,
    });

    return NextResponse.json({
      success: true,
      entry: updatedRecord || { id: targetId, last_updated: now, updated_by: operatorName, reason: reasonText },
    });
  } catch (err: any) {
    console.error('Error updating ledger entry:', err);
    return NextResponse.json({ success: false, error: err.message || 'Server error' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const operatorRole = session.role;
  const operatorName = session.name || session.username;

  // Permission check: only admin and accountant can delete ledger records
  if (operatorRole === 'employee') {
    return NextResponse.json(
      { success: false, error: 'Permission denied. Only Admins and Accountants can delete ledger entries.' },
      { status: 403 }
    );
  }

  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id') || searchParams.get('entryId');
    const sourceType = searchParams.get('sourceType');
    const challanId = searchParams.get('challanId');
    const paymentId = searchParams.get('paymentId');
    const returnId = searchParams.get('returnId');
    const manualId = searchParams.get('manualId');
    const reference = searchParams.get('reference');

    // Also parse JSON body if sent via body
    let bodyData: any = {};
    if (req.headers.get('content-type')?.includes('application/json')) {
      bodyData = await req.json().catch(() => ({}));
    }

    const customerId = searchParams.get('customer_id') || bodyData.customer_id;
    const isClearAllParties =
      searchParams.get('clear_all_parties') === 'true' ||
      bodyData.clear_all_parties === true ||
      bodyData.action === 'clear_all_parties';
    const isClearAll =
      searchParams.get('clear_all') === 'true' ||
      searchParams.get('all') === 'true' ||
      bodyData.clear_all === true ||
      bodyData.action === 'clear_all';

    const targetId = id || bodyData.id || bodyData.entryId;
    const targetSourceType = sourceType || bodyData.sourceType;
    const targetChallanId = challanId || bodyData.challanId;
    const targetPaymentId = paymentId || bodyData.paymentId;
    const targetReturnId = returnId || bodyData.returnId;
    const targetManualId = manualId || bodyData.manualId;
    const targetReference = reference || bodyData.reference;

    const needsFullBundleSync =
      isClearAllParties ||
      isClearAll ||
      targetSourceType === 'challan' ||
      Boolean(targetChallanId) ||
      Boolean(targetId && String(targetId).startsWith('adv_'));

    await Promise.all([
      syncFromFirestoreIfCold('manual_ledger_entries.json', [], false),
      syncFromFirestoreIfCold('payments.json', [], false),
      syncFromFirestoreIfCold('goods_returns.json', [], false),
      syncFromFirestoreIfCold('site_adjustments.json', [], false),
      ...(needsFullBundleSync
        ? [
            syncFromFirestoreIfCold('customers.json', [], false),
            syncAuthoritativeChallansForLedger(),
            syncFromFirestoreIfCold('quotations.json', [], false),
            syncFromFirestoreIfCold('customer_sites.json', [], false),
          ]
        : []),
    ]);

    // Reset ALL customers ledgers to 0.00
    if (isClearAllParties || (isClearAll && (!customerId || customerId === 'all'))) {
      const clearAllRes = await clearAllLedgersAsync(operatorName);
      return NextResponse.json({ ...clearAllRes });
    }

    // Wipe / Delete entire ledger for a single customer
    if (isClearAll && customerId) {
      const clearRes = await clearCustomerLedgerAsync(customerId, operatorName);
      return NextResponse.json({ ...clearRes });
    }

    if (!targetId && !targetChallanId && !targetPaymentId && !targetReturnId && !targetManualId && !targetReference) {
      return NextResponse.json(
        { success: false, error: 'Entry identifier (id, challanId, paymentId, manualId, or reference) is required' },
        { status: 400 }
      );
    }

    const res = await deleteLedgerEntryAsync(
      {
        entryId: targetId,
        sourceType: targetSourceType,
        challanId: targetChallanId,
        paymentId: targetPaymentId,
        returnId: targetReturnId,
        manualId: targetManualId,
        reference: targetReference,
      },
      operatorName
    );

    const delTarget = targetManualId || targetId;
    if (delTarget) {
      await deleteDocFromFirestoreRest('manual_ledger_entries', String(delTarget).trim().toLowerCase()).catch(() => {});
    }

    if (!res.success) {
      return NextResponse.json(
        { success: false, error: 'Ledger entry could not be matched or was already removed.' },
        { status: 404 }
      );
    }

    if (res.deletedType === 'challan') {
      const deadChId = String(targetChallanId || (targetId ? targetId.replace(/^entry_ch_/, '') : '')).trim();
      if (deadChId) {
        try {
          const { fetchDocFromSupabase, saveDocToSupabase } = await import('@/lib/server-supabase');
          const doc = await fetchDocFromSupabase('challans', 'deleted_ids');
          const ids = new Set<string>(Array.isArray(doc?.ids) ? doc.ids.map(String) : []);
          ids.add(deadChId);
          await saveDocToSupabase('challans', 'deleted_ids', {
            ids: Array.from(ids),
            updated_at: new Date().toISOString(),
          });
        } catch {}
      }
    }

    return NextResponse.json({ success: true, deletedType: res.deletedType });
  } catch (err: any) {
    console.error('Error deleting ledger entry:', err);
    return NextResponse.json({ success: false, error: err.message || 'Server error' }, { status: 500 });
  }
}
