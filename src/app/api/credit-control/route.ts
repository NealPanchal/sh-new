import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedSession } from '@/lib/server-auth';
import {
  checkCustomerCreditStatus,
  computeAllCreditStatuses,
  getCreditExceptions,
  saveCreditExceptionsAsync,
  saveCustomersAsync,
  getAllChallans,
  getAllCustomers,
  recordAuditLog,
} from '@/lib/server-accounting';
import { CreditException, Customer } from '@/types';
import { syncFromFirestoreIfCold, isDataFileDegraded, syncAuthoritativeChallansSnapshot } from '@/lib/server-storage';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const customerId = searchParams.get('customerId');

  if (customerId) {
    // Always fetch fresh credit_exceptions & customers on single-customer checks
    // so an admin Unblock / Override / Limit change applies to all employees immediately across Lambdas.
    await Promise.all([
      syncFromFirestoreIfCold('customers.json', [], true),
      syncFromFirestoreIfCold('credit_exceptions.json', [], true),
      syncFromFirestoreIfCold('challans.json', [], false),
      syncFromFirestoreIfCold('payments.json', [], false),
      syncFromFirestoreIfCold('goods_returns.json', [], false),
      syncFromFirestoreIfCold('manual_ledger_entries.json', [], false),
      syncFromFirestoreIfCold('site_adjustments.json', [], false),
    ]);

    const customers = getAllCustomers();
    const allChallans = getAllChallans();
    const exceptions = getCreditExceptions();
    const customer = customers.find((c) => c.id === customerId);

    if (!customer) {
      return NextResponse.json(
        {
          success: true,
          status: {
            customerId,
            customerName: 'Unknown',
            creditDays: 45,
            creditLimit: 200000,
            totalOutstanding: 0,
            isOverdue: false,
            daysOverdue: 0,
            isOverLimit: false,
            isBlocked: false,
            hasException: false,
            canCreateChallan: true,
          },
        },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const status = checkCustomerCreditStatus(customer, allChallans, {
      exceptions,
      allCustomers: customers,
    });
    return NextResponse.json(
      { success: true, status },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // Evaluate status for all unique parties in one fast O(N) pass
  const [, , chSynced] = await Promise.all([
    syncFromFirestoreIfCold('customers.json', [], false),
    syncFromFirestoreIfCold('credit_exceptions.json', [], true),
    syncAuthoritativeChallansSnapshot(false),
    syncFromFirestoreIfCold('payments.json', [], false),
    syncFromFirestoreIfCold('goods_returns.json', [], false),
    syncFromFirestoreIfCold('manual_ledger_entries.json', [], false),
    syncFromFirestoreIfCold('site_adjustments.json', [], false),
    syncFromFirestoreIfCold('customer_sites.json', [], false),
  ]);

  const { statuses, exceptions } = computeAllCreditStatuses();
  const cloudSynced = Boolean(
    chSynced &&
    !isDataFileDegraded('customers.json') &&
    !isDataFileDegraded('challans.json') &&
    !isDataFileDegraded('payments.json') &&
    !isDataFileDegraded('manual_ledger_entries.json')
  );

  return NextResponse.json(
    {
      success: true,
      statuses,
      exceptions,
      cloudSynced,
      degraded: !cloudSynced,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  // Only Admin can manage credit exceptions and blocks
  if (session.role !== 'admin') {
    return NextResponse.json(
      { success: false, error: 'Permission denied. Only Administrators can manage credit limits and exceptions.' },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const { action } = body;

    await Promise.all([
      syncFromFirestoreIfCold('customers.json', [], true),
      syncFromFirestoreIfCold('credit_exceptions.json', [], true),
    ]);

    const customers = getAllCustomers();
    const exceptions = getCreditExceptions();
    const now = new Date().toISOString();

    const findMatchingCustomerIndices = (targetId?: string, targetName?: string): number[] => {
      const idx = targetId ? customers.findIndex((c) => c.id === targetId) : -1;
      const baseName = (
        (idx >= 0 ? (customers[idx].business_name || customers[idx].name) : targetName) || ''
      )
        .trim()
        .toLowerCase();

      const indices: number[] = [];
      customers.forEach((c, i) => {
        const cName = (c.business_name || c.name || '').trim().toLowerCase();
        if (i === idx || (baseName && cName === baseName)) {
          indices.push(i);
        }
      });
      return indices;
    };

    if (action === 'grant_exception') {
      const { customer_id, customer_name, reason, expiry_days, valid_until, max_additional_amount, max_additional_challans } = body;
      if (!customer_id || !reason) {
        return NextResponse.json({ success: false, error: 'Customer ID and reason are required' }, { status: 400 });
      }

      const matchIndices = findMatchingCustomerIndices(customer_id, customer_name);
      const primaryCustomer = matchIndices.length > 0 ? customers[matchIndices[0]] : null;
      const resolvedName = (customer_name || primaryCustomer?.business_name || primaryCustomer?.name || 'Customer').trim();

      let expiresAt: string;
      if (valid_until && !isNaN(Date.parse(String(valid_until)))) {
        const endOfDay = new Date(`${String(valid_until).slice(0, 10)}T23:59:59.999Z`);
        expiresAt = endOfDay.toISOString();
      } else {
        const days = Number(expiry_days) || 7;
        expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
      }

      const targetIds = matchIndices.length > 0
        ? Array.from(new Set(matchIndices.map((i) => customers[i].id)))
        : [customer_id];

      const createdExceptions: CreditException[] = targetIds.map((cid, k) => {
        const exc: CreditException & { max_additional_amount?: number; max_additional_challans?: number } = {
          id: `crex_${Date.now()}_${k}_${Math.random().toString(36).substring(2, 7)}`,
          customer_id: cid,
          customer_name: resolvedName,
          authorized_by: session.name || session.username,
          reason: String(reason).trim(),
          expires_at: expiresAt,
          is_active: true,
          created_at: now,
          ...(max_additional_amount ? { max_additional_amount: Number(max_additional_amount) } : {}),
          ...(max_additional_challans ? { max_additional_challans: Number(max_additional_challans) } : {}),
        };
        exceptions.push(exc);
        return exc;
      });

      // Clear manual credit block so the override takes effect immediately
      matchIndices.forEach((i) => {
        customers[i] = {
          ...customers[i],
          is_credit_blocked: false,
          credit_block_reason: undefined,
          credit_status: 'credit',
          updated_at: now,
        };
      });

      await Promise.all([
        saveCreditExceptionsAsync(exceptions),
        matchIndices.length > 0 ? saveCustomersAsync(customers) : Promise.resolve(true),
      ]);

      recordAuditLog({
        entity_type: 'credit_control',
        entity_id: customer_id,
        user_id: session.username,
        user_name: session.name,
        action: 'GRANT_CREDIT_EXCEPTION',
        updated_values: createdExceptions[0],
        reason: `Granted credit exception for ${resolvedName}: ${reason}`,
      });

      return NextResponse.json({
        success: true,
        exception: createdExceptions[0],
        status: primaryCustomer
          ? checkCustomerCreditStatus(customers[matchIndices[0]], getAllChallans(), { exceptions, allCustomers: customers })
          : undefined,
      });
    }

    if (action === 'toggle_block') {
      const { customer_id, reason } = body;
      const shouldBlock = Boolean(body.is_blocked ?? body.blocked);
      const matchIndices = findMatchingCustomerIndices(customer_id);

      if (matchIndices.length === 0) {
        return NextResponse.json({ success: false, error: 'Customer not found' }, { status: 404 });
      }

      const primaryCustomer = customers[matchIndices[0]];
      const resolvedName = (primaryCustomer.business_name || primaryCustomer.name || 'Customer').trim();
      const targetIds = Array.from(new Set(matchIndices.map((i) => customers[i].id)));

      matchIndices.forEach((i) => {
        customers[i] = {
          ...customers[i],
          is_credit_blocked: shouldBlock,
          credit_block_reason: shouldBlock ? (reason || 'Administrative block') : undefined,
          ...(!shouldBlock ? { credit_status: 'credit' } : {}),
          updated_at: now,
        };
      });

      if (!shouldBlock) {
        // When Admin unblocks an auto-blocked customer (overdue or over-limit),
        // grant an active Admin Unblock Override so employees can create challans immediately.
        const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
        targetIds.forEach((cid, k) => {
          const alreadyActive = exceptions.some(
            (e) => e.customer_id === cid && e.is_active !== false && (!e.expires_at || e.expires_at > now)
          );
          if (!alreadyActive) {
            exceptions.push({
              id: `crex_unblock_${Date.now()}_${k}_${Math.random().toString(36).substring(2, 6)}`,
              customer_id: cid,
              customer_name: resolvedName,
              authorized_by: session.name || session.username,
              reason: reason ? String(reason).trim() : `Unblocked by ${session.name || session.username}`,
              expires_at: expiresAt,
              is_active: true,
              created_at: now,
            });
          }
        });
      } else {
        // Deactivate any active exceptions when explicitly blocking a party
        for (let i = 0; i < exceptions.length; i++) {
          const exc = exceptions[i];
          if (
            exc &&
            (targetIds.includes(exc.customer_id) ||
              (exc.customer_name || '').trim().toLowerCase() === resolvedName.toLowerCase())
          ) {
            exceptions[i] = { ...exc, is_active: false };
          }
        }
      }

      await Promise.all([
        saveCustomersAsync(customers),
        saveCreditExceptionsAsync(exceptions),
      ]);

      recordAuditLog({
        entity_type: 'credit_control',
        entity_id: customer_id,
        user_id: session.username,
        user_name: session.name,
        action: shouldBlock ? 'MANUAL_BLOCK_CUSTOMER' : 'MANUAL_UNBLOCK_CUSTOMER',
        reason: shouldBlock ? `Blocked ${resolvedName}: ${reason || 'Manual block'}` : `Unblocked ${resolvedName}`,
      });

      const status = checkCustomerCreditStatus(customers[matchIndices[0]], getAllChallans(), {
        exceptions,
        allCustomers: customers,
      });

      return NextResponse.json({
        success: true,
        customer: customers[matchIndices[0]],
        status,
      });
    }

    if (action === 'update_limits' || action === 'update_credit_limits') {
      const { customer_id, credit_days, credit_limit } = body;
      const matchIndices = findMatchingCustomerIndices(customer_id);
      if (matchIndices.length === 0) {
        return NextResponse.json({ success: false, error: 'Customer not found' }, { status: 404 });
      }

      matchIndices.forEach((i) => {
        const nextDays = credit_days !== undefined ? Number(credit_days) : customers[i].credit_days;
        const nextLimit = credit_limit !== undefined ? Number(credit_limit) : customers[i].credit_limit;
        customers[i] = {
          ...customers[i],
          ...(credit_days !== undefined ? { credit_days: nextDays } : {}),
          ...(credit_limit !== undefined ? { credit_limit: nextLimit } : {}),
          ...(nextDays && nextDays > 0 && nextLimit && nextLimit > 0 ? { credit_status: 'credit' } : {}),
          updated_at: now,
        };
      });

      await saveCustomersAsync(customers);

      recordAuditLog({
        entity_type: 'credit_control',
        entity_id: customer_id,
        user_id: session.username,
        user_name: session.name,
        action: 'UPDATE_CREDIT_LIMITS',
        updated_values: { credit_days, credit_limit },
        reason: `Updated credit terms: ${credit_days} days, limit ₹${Number(credit_limit).toLocaleString('en-IN')}`,
      });

      const status = checkCustomerCreditStatus(customers[matchIndices[0]], getAllChallans(), {
        exceptions,
        allCustomers: customers,
      });

      return NextResponse.json({
        success: true,
        customer: customers[matchIndices[0]],
        status,
      });
    }

    return NextResponse.json({ success: false, error: 'Unknown action' }, { status: 400 });
  } catch (err: any) {
    console.error('Error in credit control:', err);
    return NextResponse.json({ success: false, error: err.message || 'Server error' }, { status: 500 });
  }
}

