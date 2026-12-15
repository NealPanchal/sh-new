import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedSession } from '@/lib/server-auth';
import { getAllCustomers, saveCustomers, saveCustomersAsync, recordAuditLog } from '@/lib/server-accounting';
import { syncFromFirestoreIfCold } from '@/lib/server-storage';
import { fetchDocFromSupabase } from '@/lib/server-supabase';
import { Customer } from '@/types';
import { deduplicateMaterialRates, deduplicateCustomerSites } from '@/lib/utils';

export const dynamic = 'force-dynamic';

// Per-instance async mutex to prevent concurrent customer saves from dropping selections
let customerWriteQueue: Promise<any> = Promise.resolve();
function withCustomerWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = customerWriteQueue.then(fn, fn);
  customerWriteQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export async function GET(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  await syncFromFirestoreIfCold('customers.json', [], true);
  const { searchParams } = new URL(req.url);
  const search = (searchParams.get('search') || '').toLowerCase().trim();
  const creator = (searchParams.get('creator') || '').toLowerCase().trim();
  const type = (searchParams.get('type') || '').toLowerCase().trim();

  let list = getAllCustomers();

  // Strict employee data isolation
  if (session && session.role === 'employee') {
    const uName = (session.name || '').toLowerCase().trim();
    const uUser = (session.username || '').toLowerCase().trim();
    list = list.filter((c) => {
      const cr = (c.created_by || '').toLowerCase().trim();
      const crN = (c.creator_name || '').toLowerCase().trim();
      const uId = (c.user_id || '').toLowerCase().trim();
      const assId = ((c as any).assigned_staff_id || '').toLowerCase().trim();
      const assName = ((c as any).assigned_staff_name || '').toLowerCase().trim();
      return (
        (uUser && (cr === uUser || uId === uUser || assId === uUser)) ||
        (uName && (cr.includes(uName) || crN.includes(uName) || uId.includes(uName) || assName.includes(uName)))
      );
    });
  } else if (creator && creator !== 'all') {
    list = list.filter((c) => {
      const cr = (c.created_by || '').toLowerCase().trim();
      const crN = (c.creator_name || '').toLowerCase().trim();
      return cr === creator || crN === creator || crN.includes(creator);
    });
  }

  // Filter by customer type (e.g. 'architect' or 'client')
  if (type && type !== 'all') {
    if (type === 'architect') {
      list = list.filter((c) => c.customer_type === 'architect' || c.is_architect === true);
    } else if (type === 'client') {
      list = list.filter((c) => c.customer_type !== 'architect' && !c.is_architect);
    }
  }

  if (search) {
    list = list.filter(
      (c) =>
        (c.name && c.name.toLowerCase().includes(search)) ||
        (c.business_name && c.business_name.toLowerCase().includes(search)) ||
        (c.contact_person && c.contact_person.toLowerCase().includes(search)) ||
        (c.phone && c.phone.includes(search)) ||
        (c.billing_address && c.billing_address.toLowerCase().includes(search)) ||
        (c.architect_firm && c.architect_firm.toLowerCase().includes(search))
    );
  }

  return NextResponse.json(
    { success: true, customers: list },
    {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
      },
    }
  );
}

export async function POST(req: NextRequest) {
  return withCustomerWriteLock(async () => {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const operatorName = session.name || session.username;
  const operatorUsername = session.username;

  try {
    await syncFromFirestoreIfCold('customers.json', [], true);
    const body = await req.json();

    // Fast non-destructive bulk merge from a device/backup into server DB
    if (body && body.action === 'bulk_sync' && Array.isArray(body.customers)) {
      if (session.role !== 'admin') {
        return NextResponse.json({ success: false, error: 'Only Admins can bulk-sync customers.' }, { status: 403 });
      }
      const customers = getAllCustomers();
      const map = new Map<string, Customer>();
      for (const c of customers) {
        if (c && c.id) map.set(c.id, c);
      }
      let addedOrUpdated = 0;
      for (const incoming of body.customers) {
        if (!incoming || !incoming.id || !(incoming.name || incoming.business_name)) continue;
        const existing = map.get(incoming.id);
        if (!existing) {
          map.set(incoming.id, incoming);
          addedOrUpdated++;
        } else {
          const tExist = new Date(existing.updated_at || existing.created_at || 0).getTime();
          const tInc = new Date(incoming.updated_at || incoming.created_at || 0).getTime();
          // Preserve richer material_rates & sites non-destructively
          const mergedRates = deduplicateMaterialRates(
            [...(existing.material_rates || []), ...(incoming.material_rates || [])],
            [...(existing.sites || []), ...(incoming.sites || [])]
          );
          const mergedSites = deduplicateCustomerSites([...(existing.sites || []), ...(incoming.sites || [])]);
          const newer = tInc > tExist ? incoming : existing;
          map.set(incoming.id, {
            ...newer,
            ...(mergedSites.length > 0 ? { sites: mergedSites } : {}),
            ...(mergedRates.length > 0 ? { material_rates: mergedRates } : {}),
          });
          if (tInc > tExist || mergedRates.length > (existing.material_rates?.length || 0)) {
            addedOrUpdated++;
          }
        }
      }
      const mergedList = Array.from(map.values());
      await saveCustomersAsync(mergedList);
      return NextResponse.json({ success: true, total: mergedList.length, synced: addedOrUpdated });
    }

    const {
      id,
      name,
      business_name,
      company_name,
      contact_person,
      phone,
      email,
      customer_type,
      is_architect,
      architect_firm,
      created_by,
      creator_name,
      billing_address,
      delivery_address,
      gstin,
      opening_balance,
      credit_limit,
      credit_days,
      credit_status,
      is_credit_blocked,
      notes,
      material_rates,
      sites,
      transportation_charges,
      selection_charges,
    } = body;

    const custName = (name || business_name || company_name || contact_person || '').trim();
    if (!custName) {
      return NextResponse.json(
        { success: false, error: 'Contact person or customer name is required' },
        { status: 400 }
      );
    }

    const customers = getAllCustomers();
    const custId =
      id || `cust_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const now = new Date().toISOString();

    const existingIdx = customers.findIndex((c) => c.id === custId);
    const prevRecord = existingIdx >= 0 ? customers[existingIdx] : null;

    const assignedCreator = (
      (created_by && created_by !== 'admin' && created_by !== 'demo-user' ? created_by : null) ||
      (prevRecord?.created_by && prevRecord.created_by !== 'admin' && prevRecord.created_by !== 'demo-user' ? prevRecord.created_by : null) ||
      (session?.role === 'employee' ? operatorUsername : null) ||
      created_by ||
      prevRecord?.created_by ||
      operatorUsername
    ).trim();
    const assignedCreatorName = (
      (creator_name && creator_name !== 'Admin SH' ? creator_name : null) ||
      (prevRecord?.creator_name && prevRecord.creator_name !== 'Admin SH' ? prevRecord.creator_name : null) ||
      (session?.role === 'employee' ? operatorName : null) ||
      creator_name ||
      prevRecord?.creator_name ||
      operatorName
    ).trim();
    const isArch = Boolean(is_architect || customer_type === 'architect');

    const incomingBilling = billing_address !== undefined ? (billing_address || '').trim() : (prevRecord?.billing_address || '').trim();
    const incomingDelivery = delivery_address !== undefined ? (delivery_address || '').trim() : (prevRecord?.delivery_address || '').trim();

    const resolvedSites = Array.isArray(sites)
      ? deduplicateCustomerSites(
          sites.map((s: any, idx: number) => ({
            ...s,
            id: s.id || `site_${custId}_${idx + 1}`,
            customer_id: custId,
            site_name: s.site_name || s.name || `Site ${idx + 1}`,
            site_address: s.site_address || s.location || incomingDelivery || incomingBilling || 'Thane (W)',
            contact_person: s.contact_person || s.site_incharge || undefined,
            phone: s.phone || s.incharge_phone || undefined,
            is_active: s.is_active !== false,
          }))
        )
      : prevRecord && Array.isArray(prevRecord.sites) && prevRecord.sites.length > 0
      ? deduplicateCustomerSites(prevRecord.sites)
      : undefined;

    const primarySiteAddress = resolvedSites?.[0]?.site_address?.trim() || '';
    const finalDeliveryAddress = incomingDelivery || primarySiteAddress || incomingBilling;
    const finalBillingAddress =
      (incomingBilling && incomingBilling !== 'Showhouse Site' ? incomingBilling : '') ||
      primarySiteAddress ||
      incomingDelivery ||
      incomingBilling;

    const record: Customer = {
      id: custId,
      user_id: assignedCreator,
      created_by: assignedCreator,
      creator_name: assignedCreatorName,
      name: custName,
      business_name: custName,
      company_name: company_name !== undefined ? (company_name ? company_name.trim() : custName) : (prevRecord?.company_name || custName),
      contact_person: contact_person !== undefined ? (contact_person ? contact_person.trim() : custName) : (prevRecord?.contact_person || custName),
      phone: phone !== undefined ? (phone || '').trim() : (prevRecord?.phone || ''),
      email: email !== undefined ? (email ? email.trim() : null) : (prevRecord?.email ?? null),
      customer_type: isArch ? 'architect' : 'client',
      is_architect: isArch,
      architect_firm: isArch ? (architect_firm?.trim() || prevRecord?.architect_firm || custName) : null,
      billing_address: finalBillingAddress,
      delivery_address: finalDeliveryAddress,
      gstin: gstin !== undefined ? (gstin ? gstin.trim().toUpperCase() : null) : (prevRecord?.gstin ?? null),
      opening_balance: opening_balance !== undefined ? (Number(opening_balance) || 0) : (prevRecord?.opening_balance ?? 0),
      credit_limit: credit_limit !== undefined ? (Number(credit_limit) || 200000) : (prevRecord?.credit_limit ?? 200000),
      credit_days: credit_days !== undefined ? (Number(credit_days) || 45) : (prevRecord?.credit_days ?? 45),
      credit_status: credit_status !== undefined ? credit_status : (prevRecord?.credit_status ?? 'credit'),
      is_credit_blocked: !prevRecord
        ? false
        : is_credit_blocked !== undefined
        ? Boolean(is_credit_blocked && (body.credit_block_reason || credit_status !== 'no_credit'))
        : (prevRecord?.is_credit_blocked ?? false),
      notes: notes !== undefined ? (notes ? notes.trim() : null) : (prevRecord?.notes ?? null),
      transportation_charges: transportation_charges !== undefined ? transportation_charges : prevRecord?.transportation_charges ?? null,
      selection_charges: selection_charges !== undefined ? selection_charges : prevRecord?.selection_charges ?? null,
      sites: resolvedSites,
      material_rates: (() => {
        const prevRates = existingIdx >= 0 && Array.isArray(customers[existingIdx].material_rates)
          ? customers[existingIdx].material_rates!
          : [];
        if (body.replace_material_rates === true && Array.isArray(material_rates)) {
          return deduplicateMaterialRates(material_rates, resolvedSites);
        }
        if (!Array.isArray(material_rates)) return deduplicateMaterialRates(prevRates, resolvedSites);
        if (material_rates.length === 0) return deduplicateMaterialRates(prevRates, resolvedSites);

        return deduplicateMaterialRates([...prevRates, ...material_rates], resolvedSites);
      })(),
      is_active: true,
      created_at: existingIdx >= 0 ? customers[existingIdx].created_at : now,
      updated_at: now,
    };

    if (existingIdx >= 0) {
      customers[existingIdx] = record;
    } else {
      customers.push(record);
    }

    // Non-destructively merge latest cloud all_customers before saving so concurrent Lambdas never drop customers
    try {
      const supaDoc = await fetchDocFromSupabase('customers', 'all_customers').catch(() => null);
      if (supaDoc && Array.isArray(supaDoc.list)) {
        const currentIds = new Set(customers.map((c) => c.id));
        for (const existingC of supaDoc.list) {
          if (existingC?.id && existingC.id !== record.id && !currentIds.has(existingC.id)) {
            customers.push(existingC);
            currentIds.add(existingC.id);
          }
        }
      }
    } catch {}

    await saveCustomersAsync(customers);

    recordAuditLog({
      entity_type: 'customer',
      entity_id: record.id,
      user_id: operatorUsername,
      user_name: operatorName,
      action: existingIdx >= 0 ? 'UPDATE_CUSTOMER' : 'CREATE_CUSTOMER',
      updated_values: record,
      reason: `Customer "${custName}" ${existingIdx >= 0 ? 'updated' : 'created'} in party master`,
    });

    return NextResponse.json({ success: true, customer: record });
  } catch (err: any) {
    console.error('Error saving customer:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Server error' },
      { status: 500 }
    );
  }
  });
}
