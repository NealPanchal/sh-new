
import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedSession } from '@/lib/server-auth';
import {
  getPayments,
  addPayment,
  deletePayment,
  getAllChallans,
  computeChallanPaidBreakdown,
  recordAuditLog,
  updateChallanPayment,
  computeAllPartiesLedgerSummary,
} from '@/lib/server-accounting';
import { syncFromFirestoreIfCold, safeWriteDataFileAsync, safeWriteDataFile, isDataFileDegraded } from '@/lib/server-storage';
import {
  fetchAllChallansFromFirestore,
  saveChallanToFirestoreRest,
  deleteDocFromFirestoreRest,
} from '@/lib/server-firestore';
import { deleteDocFromSupabase } from '@/lib/server-supabase';
import { PaymentRecord, PaymentMode } from '@/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Short-lived cached collections summary so /payments opens instantaneously without recomputing 400+ ledgers every hit
let cachedCollectionsPayload: {
  ts: number;
  collections: any[];
  monthlyCollections: Record<string, number>;
  monthlyAdvanceCollections: Record<string, number>;
} | null = null;
const COLLECTIONS_CACHE_TTL_MS = 12000;

export async function GET(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const customerId = searchParams.get('customerId');
  const siteId = searchParams.get('siteId');
  const includeCollections = searchParams.get('includeCollections') === 'true';
  const forceFresh = searchParams.get('fresh') === 'true';

  await syncFromFirestoreIfCold('payments.json', [], forceFresh);

  let list = getPayments();
  if (customerId) {
    list = list.filter((p) => p.customer_id === customerId);
  }
  if (siteId) {
    list = list.filter((p) => p.site_id === siteId);
  }

  // Sort newest first
  list.sort((a, b) => new Date(b.payment_date || b.created_at).getTime() - new Date(a.payment_date || a.created_at).getTime());

  if (includeCollections) {
    if (!forceFresh && cachedCollectionsPayload && Date.now() - cachedCollectionsPayload.ts < COLLECTIONS_CACHE_TTL_MS) {
      let collections = cachedCollectionsPayload.collections;
      if (customerId) {
        collections = collections.filter((c) => c.customer_id === customerId);
      }
      if (siteId) {
        collections = collections.filter((c) => c.site_id === siteId);
      }
      return NextResponse.json(
        {
          success: true,
          payments: list,
          collections,
          monthlyCollections: cachedCollectionsPayload.monthlyCollections,
          monthlyAdvanceCollections: cachedCollectionsPayload.monthlyAdvanceCollections,
        },
        { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
      );
    }

    await Promise.all([
      syncFromFirestoreIfCold('manual_ledger_entries.json', [], forceFresh),
      syncFromFirestoreIfCold('customers.json', [], false),
      syncFromFirestoreIfCold('quotations.json', [], false),
      syncFromFirestoreIfCold('goods_returns.json', [], false),
      syncFromFirestoreIfCold('customer_sites.json', [], false),
      syncFromFirestoreIfCold('challans.json', [], false),
    ]);
    const summaryRes = computeAllPartiesLedgerSummary({ includeCollectionsList: true });
    const allCollections = summaryRes.collections || [];
    cachedCollectionsPayload = {
      ts: Date.now(),
      collections: allCollections,
      monthlyCollections: summaryRes.summary.monthlyCollections,
      monthlyAdvanceCollections: summaryRes.summary.monthlyAdvanceCollections,
    };

    let collections = allCollections;
    if (customerId) {
      collections = collections.filter((c) => c.customer_id === customerId);
    }
    if (siteId) {
      collections = collections.filter((c) => c.site_id === siteId);
    }
    return NextResponse.json(
      {
        success: true,
        payments: list,
        collections,
        monthlyCollections: summaryRes.summary.monthlyCollections,
        monthlyAdvanceCollections: summaryRes.summary.monthlyAdvanceCollections,
        cloudSynced: Boolean(!isDataFileDegraded('payments.json') && !isDataFileDegraded('challans.json') && !isDataFileDegraded('customers.json')),
      },
      { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
    );
  }

  return NextResponse.json({ success: true, payments: list, cloudSynced: !isDataFileDegraded('payments.json') });
}

export async function POST(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  // Check roles: Employees cannot record payments without permission
  if (session.role === 'employee') {
    return NextResponse.json(
      { success: false, error: 'Permission denied. Staff members cannot record payments without authorization.' },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const {
      customer_id,
      customer_name,
      site_id,
      site_name,
      challan_id,
      challan_number,
      amount,
      payment_mode,
      payment_date,
      reference_no,
      notes,
      allow_overpayment,
    } = body;

    const numAmt = Number(amount);
    if (!numAmt || numAmt <= 0) {
      return NextResponse.json({ success: false, error: 'Valid payment amount is required' }, { status: 400 });
    }
    if (!customer_id || !customer_name) {
      return NextResponse.json({ success: false, error: 'Customer party is required' }, { status: 400 });
    }

    await syncFromFirestoreIfCold('payments.json', [], true);
    if (challan_id || challan_number) {
      await fetchAllChallansFromFirestore(false)
        .then((remoteCh) => {
          if (Array.isArray(remoteCh) && remoteCh.length > 0) {
            safeWriteDataFile('challans.json', remoteCh, true);
          }
        })
        .catch(() => syncFromFirestoreIfCold('challans.json', [], false));
    }

    const payments = getPayments();
    const year = new Date().getFullYear();
    const maxSeq = payments.reduce((max, p) => {
      const m = String(p.receipt_number || '').match(/(\d+)$/);
      return m ? Math.max(max, Number(m[1]) || 0) : max;
    }, payments.length);
    const seq = String(maxSeq + 1).padStart(4, '0');
    const receipt_number = `BO/REC/${year}/${seq}`;
    const targetDate = payment_date || new Date().toISOString().slice(0, 10);
    const targetMode = (payment_mode as PaymentMode) || 'cash';

    // Prevent duplicate payment entry by reference number if provided
    if (reference_no && reference_no.trim()) {
      const dup = payments.find(
        (p) =>
          !(p as any).is_deleted &&
          !(p as any).is_cleared &&
          p.reference_no &&
          p.reference_no.trim().toLowerCase() === reference_no.trim().toLowerCase() &&
          p.customer_id === customer_id
      );
      if (dup) {
        return NextResponse.json(
          { success: false, error: `Duplicate payment detected with reference "${reference_no}"` },
          { status: 409 }
        );
      }
    }

    // Prevent rapid double-click duplicate submissions of identical amount/mode/date for the same party/challan
    const nowMs = Date.now();
    const rapidDup = payments.find((p) => {
      if ((p as any).is_deleted || (p as any).is_cleared) return false;
      const createdMs = new Date(p.created_at || 0).getTime();
      if (!createdMs || nowMs - createdMs > 120000) return false;
      return (
        p.customer_id === customer_id &&
        Math.abs((Number(p.amount) || 0) - numAmt) < 0.01 &&
        String(p.payment_mode) === String(targetMode) &&
        String(p.payment_date || '').slice(0, 10) === targetDate &&
        (p.challan_id || '') === (challan_id || '')
      );
    });
    if (rapidDup) {
      return NextResponse.json(
        {
          success: false,
          error: `Duplicate entry blocked: ₹${numAmt.toLocaleString('en-IN')} (${targetMode.toUpperCase()}) was already recorded just now (${rapidDup.receipt_number}).`,
        },
        { status: 409 }
      );
    }

    // Prevent over-collecting against challans that already have an advance or full settlement
    if ((challan_id || challan_number) && !allow_overpayment) {
      const chLower = String(challan_number || '').trim().toLowerCase();
      const linkedChallan = getAllChallans().find(
        (c) =>
          !c.is_deleted &&
          ((challan_id && c.id === challan_id) ||
            (chLower && c.challan_number && c.challan_number.trim().toLowerCase() === chLower))
      );
      if (linkedChallan && (Number(linkedChallan.total_amount) || 0) > 0) {
        const bd = computeChallanPaidBreakdown(linkedChallan, payments);
        if (bd.remainingBalance <= 0.01) {
          return NextResponse.json(
            {
              success: false,
              error: `Challan ${linkedChallan.challan_number} (₹${bd.totalAmount.toLocaleString('en-IN')}) is already fully settled (Advance ₹${bd.advanceAmount.toLocaleString('en-IN')} + Receipts ₹${bd.receiptsAmount.toLocaleString('en-IN')}). Balance due is ₹0.`,
            },
            { status: 409 }
          );
        }
        if (numAmt > bd.remainingBalance + 0.01) {
          return NextResponse.json(
            {
              success: false,
              error: `Challan ${linkedChallan.challan_number} already has ₹${bd.totalPaid.toLocaleString('en-IN')} settled (Advance ₹${bd.advanceAmount.toLocaleString('en-IN')} + Receipts ₹${bd.receiptsAmount.toLocaleString('en-IN')}). Remaining balance is ₹${bd.remainingBalance.toLocaleString('en-IN')}.`,
            },
            { status: 409 }
          );
        }
      }
    }

    const newPayment: PaymentRecord = {
      id: `pay_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      receipt_number,
      customer_id,
      customer_name,
      site_id: site_id || null,
      site_name: site_name || null,
      challan_id: challan_id || null,
      challan_number: challan_number || null,
      amount: numAmt,
      payment_mode: targetMode,
      payment_date: targetDate,
      reference_no: reference_no || null,
      notes: notes || null,
      created_by: session.name || session.username,
      created_at: new Date().toISOString(),
    };

    cachedCollectionsPayload = null;
    addPayment(newPayment);
    await safeWriteDataFileAsync('payments.json', getPayments());

    // If payment is linked to a challan, update challan payment status & persist challan row
    let updatedChallan = null;
    if (newPayment.challan_id || newPayment.challan_number) {
      updatedChallan = updateChallanPayment(
        newPayment.challan_id || newPayment.challan_number!,
        newPayment.amount,
        newPayment.payment_date
      );
      if (updatedChallan) {
        await Promise.all([
          safeWriteDataFileAsync('challans.json', getAllChallans()).catch(() => false),
          saveChallanToFirestoreRest(updatedChallan).catch(() => false),
        ]);
      }
    }

    // Record Audit Log
    recordAuditLog({
      entity_type: 'payment',
      entity_id: newPayment.id,
      reference_no: newPayment.receipt_number,
      user_id: session.username,
      user_name: session.name,
      action: 'RECORD_PAYMENT',
      updated_values: newPayment,
      reason: `Recorded payment of ₹${numAmt.toLocaleString('en-IN')} via ${payment_mode} for ${customer_name}`,
    });

    return NextResponse.json({
      success: true,
      payment: newPayment,
      challan: updatedChallan,
      is_challan_paid: updatedChallan?.payment_status === 'paid',
    });
  } catch (err: any) {
    console.error('Error creating payment:', err);
    return NextResponse.json({ success: false, error: err.message || 'Server error' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  if (session.role === 'employee') {
    return NextResponse.json(
      { success: false, error: 'Permission denied. Only Administrators can delete payment receipts.' },
      { status: 403 }
    );
  }

  try {
    const { searchParams } = new URL(req.url);
    const id = (searchParams.get('id') || '').trim();
    if (!id) {
      return NextResponse.json({ success: false, error: 'Payment receipt id is required' }, { status: 400 });
    }

    await syncFromFirestoreIfCold('payments.json', [], true);
    const target = getPayments().find(
      (p) => p.id === id || (p.receipt_number && p.receipt_number.trim().toLowerCase() === id.toLowerCase())
    );
    if (!target) {
      return NextResponse.json({ success: false, error: 'Payment receipt not found' }, { status: 404 });
    }

    cachedCollectionsPayload = null;
    const ok = deletePayment(target.id, target.receipt_number);
    if (!ok) {
      return NextResponse.json({ success: false, error: 'Failed to delete payment receipt' }, { status: 500 });
    }

    await Promise.all([
      safeWriteDataFileAsync('payments.json', getPayments()),
      deleteDocFromSupabase('payments', target.id).catch(() => false),
      deleteDocFromFirestoreRest('payments', target.id).catch(() => false),
    ]);

    // Recalculate linked challan paid status if this receipt was linked to a challan
    if (target.challan_id || target.challan_number) {
      await fetchAllChallansFromFirestore(false)
        .then((remoteCh) => {
          if (Array.isArray(remoteCh) && remoteCh.length > 0) {
            safeWriteDataFile('challans.json', remoteCh, true);
          }
        })
        .catch(() => syncFromFirestoreIfCold('challans.json', [], false));

      const recalculated = updateChallanPayment(
        target.challan_id || target.challan_number!,
        0
      );
      if (recalculated) {
        await Promise.all([
          safeWriteDataFileAsync('challans.json', getAllChallans()).catch(() => false),
          saveChallanToFirestoreRest(recalculated).catch(() => false),
        ]);
      }
    }

    recordAuditLog({
      entity_type: 'payment',
      entity_id: target.id,
      reference_no: target.receipt_number,
      user_id: session.username,
      user_name: session.name,
      action: 'DELETE_PAYMENT',
      reason: `Deleted payment receipt ${target.receipt_number} (₹${Number(target.amount).toLocaleString('en-IN')}) for ${target.customer_name}`,
    });

    return NextResponse.json({ success: true, deletedId: target.id });
  } catch (err: any) {
    console.error('Error deleting payment:', err);
    return NextResponse.json({ success: false, error: err.message || 'Server error' }, { status: 500 });
  }
}

