import { NextRequest, NextResponse, after } from 'next/server';
import { getAuthenticatedSession } from '@/lib/server-auth';
import { getAllCustomers, getAllChallans, getAllQuotations, saveCustomers, saveCustomersAsync, getCustomerSites, saveCustomerSites, recordAuditLog } from '@/lib/server-accounting';
import { syncFromFirestoreIfCold, safeWriteDataFileAsync, mergeCustomerRecords, isGenericCreator, isDataFileHydrated, isDataFileDegraded } from '@/lib/server-storage';
import { fetchDocFromSupabase, saveDocToSupabase, isSupabaseInCooldown } from '@/lib/server-supabase';
import { fetchDocFromFirestoreRest, saveDocToFirestoreRest, deleteDocFromFirestoreRest } from '@/lib/server-firestore';
import { Customer, CustomerSite } from '@/types';
import {
  deduplicateMaterialRates,
  deduplicateCustomerSites,
  normalizeSiteKey,
  buildEmployeeCustomerActivitySets,
  isCustomerVisibleToEmployee,
} from '@/lib/utils';

export const maxDuration = 60;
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
  const { searchParams } = new URL(req.url);
  const singleId = (searchParams.get('id') || '').trim();
  const forceFresh = searchParams.get('fresh') === 'true' || Boolean(singleId);
  const search = (searchParams.get('search') || '').toLowerCase().trim();
  const creator = (searchParams.get('creator') || '').toLowerCase().trim();
  const type = (searchParams.get('type') || '').toLowerCase().trim();

  const isEmployee = session && session.role === 'employee';
  if (isEmployee) {
    await Promise.all([
      syncFromFirestoreIfCold('customers.json', [], forceFresh).catch(() => []),
      syncFromFirestoreIfCold('challans.json', [], false).catch(() => []),
      syncFromFirestoreIfCold('quotations.json', [], false).catch(() => []),
    ]);
  } else {
    await syncFromFirestoreIfCold('customers.json', [], forceFresh).catch(() => []);
  }

  let employeeActivitySets: ReturnType<typeof buildEmployeeCustomerActivitySets> | undefined;
  if (isEmployee) {
    employeeActivitySets = buildEmployeeCustomerActivitySets(
      session.name,
      session.username,
      getAllChallans(),
      getAllQuotations(),
      (session as any).id
    );
  }

  if (singleId) {
    let pool = getAllCustomers();
    const [supaBundle, fsSingle, supaSingle] = await Promise.all([
      isSupabaseInCooldown() ? Promise.resolve(null) : fetchDocFromSupabase('customers', 'all_customers').catch(() => null),
      fetchDocFromFirestoreRest('customers', singleId).catch(() => null),
      isSupabaseInCooldown() ? Promise.resolve(null) : fetchDocFromSupabase('customers', singleId).catch(() => null),
    ]);
    if (supaBundle && Array.isArray(supaBundle.list) && supaBundle.list.length > 0) {
      pool = supaBundle.list;
    }
    let found = pool.find((c) => c.id === singleId) || null;
    if (fsSingle && fsSingle.id) {
      found = found ? mergeCustomerRecords(found, fsSingle) : (fsSingle as Customer);
    }
    if (supaSingle && supaSingle.id) {
      found = found ? mergeCustomerRecords(found, supaSingle) : (supaSingle as Customer);
    }
    if (found && isEmployee) {
      const belongs = isCustomerVisibleToEmployee(
        found,
        session.name,
        session.username,
        employeeActivitySets,
        (session as any).id
      );
      if (!belongs) found = null;
    }
    const singleCloudSynced = Boolean(
      (supaBundle && Array.isArray(supaBundle.list) && supaBundle.list.length > 0) ||
      (supaSingle && supaSingle.id) ||
      (fsSingle && fsSingle.id) ||
      !isDataFileDegraded('customers.json')
    );
    return NextResponse.json(
      { success: Boolean(found), customer: found, cloudSynced: singleCloudSynced },
      {
        status: found ? 200 : 404,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          Pragma: 'no-cache',
          Expires: '0',
        },
      }
    );
  }

  let list = getAllCustomers();

  // Strict employee data isolation (keeps clients created/assigned OR billed via employee's challans/quotations)
  if (isEmployee) {
    list = list.filter((c) =>
      isCustomerVisibleToEmployee(
        c,
        session.name,
        session.username,
        employeeActivitySets,
        (session as any).id
      )
    );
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
    { success: true, customers: list, cloudSynced: !isDataFileDegraded('customers.json') },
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
    await syncFromFirestoreIfCold('customers.json', [], !isSupabaseInCooldown());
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

    const customers = [...getAllCustomers()];

    // Non-destructively hydrate latest cloud all_customers only if cold/degraded (syncFromFirestoreIfCold already hydrated above)
    if (!isDataFileHydrated('customers.json')) {
      try {
        const supaDoc = await fetchDocFromSupabase('customers', 'all_customers').catch(() => null);
        if (supaDoc && Array.isArray(supaDoc.list) && supaDoc.list.length > 0) {
          const byId = new Map<string, Customer>();
          for (const c of customers) {
            if (c && c.id) byId.set(c.id, c);
          }
          for (const rc of supaDoc.list as Customer[]) {
            if (!rc || !rc.id || rc.id === 'all_customers') continue;
            const existingC = byId.get(rc.id);
            byId.set(rc.id, existingC ? mergeCustomerRecords(existingC, rc) : rc);
          }
          customers.length = 0;
          customers.push(...Array.from(byId.values()));
        }
      } catch {}
    }

    // Merge any newer individual Firestore/Supabase doc for this customer ID so offline/failover edits are preserved
    if (id) {
      const fsCust = await fetchDocFromFirestoreRest('customers', id).catch(() => null);
      if (fsCust && fsCust.id) {
        const iIdx = customers.findIndex((c) => c.id === id);
        if (iIdx >= 0) {
          customers[iIdx] = mergeCustomerRecords(customers[iIdx], fsCust);
        } else {
          customers.push(fsCust as Customer);
        }
      }
    }

    const now = new Date().toISOString();
    let custId =
      id || `cust_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    let existingIdx = customers.findIndex((c) => c.id === custId);
    // When creating a brand-new customer without explicit id, prevent accidental duplicate party records
    if (existingIdx === -1 && !id) {
      const normNewName = custName.toLowerCase().replace(/\s+/g, ' ').trim();
      const normNewPhone = (phone || '').replace(/\D/g, '');
      const dupIdx = customers.findIndex((c) => {
        if (!c || c.is_active === false) return false;
        const cName = (c.business_name || c.name || '').toLowerCase().replace(/\s+/g, ' ').trim();
        if (!cName || cName !== normNewName) return false;
        const cPhone = (c.phone || '').replace(/\D/g, '');
        if (normNewPhone && cPhone) return normNewPhone === cPhone;
        const cCreator = (c.created_by || '').toLowerCase().trim();
        return Boolean(cCreator && cCreator === operatorUsername.toLowerCase().trim());
      });
      if (dupIdx >= 0) {
        existingIdx = dupIdx;
        custId = customers[dupIdx].id;
      }
    }

    const prevRecord = existingIdx >= 0 ? customers[existingIdx] : null;

    const assignedCreator = (
      (!isGenericCreator(created_by) ? created_by : null) ||
      (!isGenericCreator(prevRecord?.created_by) ? prevRecord?.created_by : null) ||
      (!isGenericCreator(prevRecord?.user_id) ? prevRecord?.user_id : null) ||
      (session?.role === 'employee' ? operatorUsername : null) ||
      created_by ||
      prevRecord?.created_by ||
      operatorUsername
    ).trim();
    const assignedCreatorName = (
      (!isGenericCreator(creator_name) ? creator_name : null) ||
      (!isGenericCreator(prevRecord?.creator_name) ? prevRecord?.creator_name : null) ||
      (session?.role === 'employee' ? operatorName : null) ||
      creator_name ||
      prevRecord?.creator_name ||
      operatorName
    ).trim();
    const isArch = Boolean(is_architect || customer_type === 'architect');

    const incomingBilling = billing_address !== undefined ? (billing_address || '').trim() : (prevRecord?.billing_address || '').trim();
    const incomingDelivery = delivery_address !== undefined ? (delivery_address || '').trim() : (prevRecord?.delivery_address || '').trim();

    const prevSites: CustomerSite[] = Array.isArray(prevRecord?.sites) ? prevRecord.sites : [];
    const normalizedIncomingSites: CustomerSite[] = Array.isArray(sites)
      ? sites.map((s: any, idx: number) => {
          const sName = (s.site_name || s.name || `Site ${idx + 1}`).trim();
          const sAddr = (s.site_address || s.location || incomingDelivery || incomingBilling || 'Thane (W)').trim();
          const sContact = (s.contact_person || s.site_incharge || '').trim() || undefined;
          const sPhone = (s.phone || s.incharge_phone || '').trim() || undefined;
          const prevMatch = prevSites.find(
            (ps) =>
              (s.id && ps.id === s.id) ||
              (normalizeSiteKey(ps.site_name || ps.name) && normalizeSiteKey(ps.site_name || ps.name) === normalizeSiteKey(sName))
          );
          const changed =
            !prevMatch ||
            (prevMatch.site_address || '').trim() !== sAddr ||
            (prevMatch.contact_person || '').trim() !== (sContact || '') ||
            (prevMatch.phone || '').trim() !== (sPhone || '');
          return {
            ...s,
            id: prevMatch?.id || s.id || `site_${custId}_${idx + 1}`,
            customer_id: custId,
            site_name: sName,
            name: sName,
            site_address: sAddr,
            location: sAddr,
            contact_person: sContact,
            site_incharge: sContact,
            phone: sPhone,
            updated_at: changed ? now : (s.updated_at || prevMatch?.updated_at || now),
            is_active: s.is_active !== false,
          } as CustomerSite;
        })
      : [];

    const resolvedSites = Array.isArray(sites)
      ? deduplicateCustomerSites(
          body.replace_sites === true
            ? normalizedIncomingSites
            : [...prevSites, ...normalizedIncomingSites]
        )
      : prevSites.length > 0
      ? deduplicateCustomerSites(prevSites)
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
      quotations: prevRecord?.quotations || body.quotations,
      ...(() => {
        const deletedIdSet = new Set<string>([
          ...(Array.isArray(prevRecord?.deleted_rate_ids) ? prevRecord.deleted_rate_ids : []),
          ...(Array.isArray(body.deleted_rate_ids) ? body.deleted_rate_ids : []),
        ].filter((x) => typeof x === 'string' && x.trim()));
        const deletedIdsBounded = Array.from(deletedIdSet).slice(-50);

        const prevRates = (Array.isArray(prevRecord?.material_rates) ? prevRecord.material_rates : []).filter(
          (r) => r && (!r.id || !deletedIdSet.has(String(r.id)))
        );
        const incomingRates = (Array.isArray(material_rates) ? material_rates : []).filter(
          (r: any) => r && (!r.id || !deletedIdSet.has(String(r.id)))
        );

        return {
          material_rates: deduplicateMaterialRates([...prevRates, ...incomingRates], resolvedSites),
          ...(deletedIdsBounded.length > 0 ? { deleted_rate_ids: deletedIdsBounded } : {}),
        };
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

    // Update runtime memory + save individual customer doc (~3-15KB) to Firestore in ~550ms
    // AND attempt Supabase bundle save so Supabase outages never block customer/site/rate saves.
    saveCustomers(customers);
    const [fsDocSaved, fsMarkerSaved, supaBundleSaved] = await Promise.all([
      saveDocToFirestoreRest('customers', record.id, record).catch(() => false),
      saveDocToFirestoreRest('customer_sync_markers', record.id, { id: record.id, updated_at: now }).catch(() => false),
      saveCustomersAsync(customers).catch(() => false),
    ]);

    if (!supaBundleSaved && !fsDocSaved) {
      return NextResponse.json(
        { success: false, error: 'Failed to save customer to cloud database. Please retry.' },
        { status: 503 }
      );
    }

    if (supaBundleSaved) {
      after(async () => {
        await Promise.all([
          saveDocToSupabase('customers', record.id, record).catch(() => false),
          fsMarkerSaved ? deleteDocFromFirestoreRest('customer_sync_markers', record.id).catch(() => false) : Promise.resolve(false),
        ]);
      });
    }

    // Offload secondary customer_sites.json sync to Next.js after() so party creation/save returns fast (~1s)
    if (Array.isArray(resolvedSites) && resolvedSites.length > 0) {
      after(async () => {
        try {
          await syncFromFirestoreIfCold('customer_sites.json', [], true);
          const existingGlobalSites = getCustomerSites();
          const custOtherSites = existingGlobalSites.filter((s) => s.customer_id !== record.id);
          const custUpdatedSites = body.replace_sites === true
            ? resolvedSites.map((rs) => ({ ...rs, customer_id: record.id }))
            : deduplicateCustomerSites([
                ...existingGlobalSites.filter((s) => s.customer_id === record.id),
                ...resolvedSites.map((rs) => ({ ...rs, customer_id: record.id })),
              ]);
          const nextAllSites = [...custOtherSites, ...custUpdatedSites];
          saveCustomerSites(nextAllSites);
          await safeWriteDataFileAsync('customer_sites.json', nextAllSites).catch(() => {});
        } catch (siteSyncErr) {
          console.warn('Customer sites sync note:', siteSyncErr);
        }
      });
    }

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
