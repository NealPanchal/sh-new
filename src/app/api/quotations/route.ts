import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedSession } from '@/lib/server-auth';
import { getAllQuotations, saveQuotationsAsync, getAllCustomers } from '@/lib/server-accounting';
import { syncFromFirestoreIfCold, invalidateDataCache } from '@/lib/server-storage';
import { saveDocToFirestoreRest, deleteDocFromFirestoreRest } from '@/lib/server-firestore';
import { Quotation } from '@/types';
import { deduplicateCustomerSites, syncItemsIntoCustomerMaterialRates } from '@/lib/utils';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  invalidateDataCache('quotations.json');
  await syncFromFirestoreIfCold<Quotation[]>('quotations.json', [], true);

  const customerId = searchParams.get('customerId');
  const customerName = (searchParams.get('customerName') || '').toLowerCase().trim();
  const siteId = searchParams.get('siteId');
  const search = (searchParams.get('search') || '').toLowerCase().trim();

  let list = getAllQuotations();

  // Employee data visibility:
  // Employee sees quotations belonging to their assigned/created customers + any they prepared/created.
  // Admin sees all company quotations without restriction.
  if (session && session.role === 'employee') {
    const uName = (session.name || '').toLowerCase().trim();
    const uUser = (session.username || '').toLowerCase().trim();
    const allCusts = getAllCustomers();
    const empCustIds = new Set<string>();
    const empCustNames = new Set<string>();

    allCusts.forEach((c) => {
      const cr = (c.created_by || '').toLowerCase().trim();
      const crN = (c.creator_name || '').toLowerCase().trim();
      const uId = (c.user_id || '').toLowerCase().trim();
      const assId = ((c as any).assigned_staff_id || '').toLowerCase().trim();
      const assName = ((c as any).assigned_staff_name || '').toLowerCase().trim();
      const matches =
        (uUser && (cr === uUser || uId === uUser || assId === uUser)) ||
        (uName && (cr.includes(uName) || crN.includes(uName) || uId.includes(uName) || assName.includes(uName)));
      if (matches) {
        if (c.id) empCustIds.add(c.id);
        if (c.name) empCustNames.add(c.name.toLowerCase().trim());
        if (c.business_name) empCustNames.add(c.business_name.toLowerCase().trim());
      }
    });

    list = list.filter((q) => {
      // 1. Belongs to employee's customer
      if (q.customer_id && empCustIds.has(q.customer_id)) return true;
      const cName = (q.customer_name || '').toLowerCase().trim();
      if (cName && empCustNames.has(cName)) return true;

      // 2. Created or prepared by this employee
      const pb = (q.prepared_by || '').toLowerCase().trim();
      const cb = (q.created_by || '').toLowerCase().trim();
      if (uUser && (cb === uUser || pb === uUser || pb.includes(uUser))) return true;
      if (uName && (pb.includes(uName) || cb.includes(uName))) return true;

      return false;
    });
  }

  if (customerId || customerName) {
    const cidL = (customerId || '').trim().toLowerCase();
    list = list.filter((q) => {
      const qCid = (q.customer_id || '').trim().toLowerCase();
      const qName = (q.customer_name || '').trim().toLowerCase();
      if (cidL && qCid === cidL) return true;
      if (customerName && qName && (qName === customerName || qName.includes(customerName) || customerName.includes(qName))) {
        return true;
      }
      return false;
    });
  }

  if (siteId && siteId !== 'all') {
    list = list.filter((q) => q.site_id === siteId || q.site_name === siteId);
  }

  if (search) {
    list = list.filter(
      (q) =>
        q.quotation_number.toLowerCase().includes(search) ||
        q.customer_name.toLowerCase().includes(search) ||
        (q.site_name && q.site_name.toLowerCase().includes(search))
    );
  }

  return NextResponse.json(
    { success: true, quotations: list },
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
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const operatorUsername = session.username;

  try {
    // Hydrate quotations and customers BEFORE reading so cold containers never overwrite recent records
    await Promise.all([
      syncFromFirestoreIfCold<Quotation[]>('quotations.json', [], true),
      syncFromFirestoreIfCold('customers.json', [], true),
    ]).catch(() => {});

    const body = await req.json();
    const incoming: Quotation | Quotation[] = body.quotation || body.quotations || body;

    let current = getAllQuotations();

    if (Array.isArray(incoming)) {
      const map = new Map<string, Quotation>();
      current.forEach((q) => map.set(q.id, q));
      incoming.forEach((q) => {
        if (q && q.id) map.set(q.id, q);
      });
      current = Array.from(map.values());
    } else if (incoming && typeof incoming === 'object' && incoming.id) {
      const idx = current.findIndex((q) => q.id === incoming.id);
      if (idx !== -1) {
        current[idx] = {
          ...current[idx],
          ...incoming,
          updated_at: new Date().toISOString(),
        };
      } else {
        current.unshift({
          ...incoming,
          created_at: incoming.created_at || new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
      }
    } else {
      return NextResponse.json({ success: false, error: 'Invalid quotation payload' }, { status: 400 });
    }

    await saveQuotationsAsync(current);
    invalidateDataCache('quotations.json');

    // Sync individual quotation doc to Firestore non-blockingly
    const savedQuoteList: Quotation[] = Array.isArray(incoming) ? incoming : [incoming];
    savedQuoteList.forEach((sq) => {
      if (sq?.id) saveDocToFirestoreRest('quotations', sq.id, sq).catch(() => {});
    });

    // Auto-sync quoted items AND quotation reference onto customer's profile
    try {
      const qList: Quotation[] = savedQuoteList;
      invalidateDataCache('customers.json');
      await syncFromFirestoreIfCold('customers.json', [], true);
      const { getAllCustomers, saveCustomersAsync } = await import('@/lib/server-accounting');
      const allCusts = [...getAllCustomers()];
      let custsChanged = false;

      qList.forEach((q) => {
        const cIdx = allCusts.findIndex(
          (c) =>
            (q.customer_id && c.id === q.customer_id) ||
            (q.customer_name &&
              (c.name?.trim().toLowerCase() === q.customer_name.trim().toLowerCase() ||
               c.business_name?.trim().toLowerCase() === q.customer_name.trim().toLowerCase()))
        );
        if (cIdx === -1) return;

        const cust = allCusts[cIdx];
        const existingProfileQuotes = Array.isArray(cust.quotations) ? [...cust.quotations] : [];
        const profileQuoteSummary = {
          id: q.id,
          quotation_number: q.quotation_number,
          quotation_date: q.quotation_date,
          site_id: q.site_id || null,
          site_name: q.site_name || null,
          total_amount: Number(q.total_amount) || 0,
          total_quantity: Number(q.total_quantity) || 0,
          status: q.status || 'draft',
          updated_at: q.updated_at || new Date().toISOString(),
        };
        const qProfileIdx = existingProfileQuotes.findIndex(
          (pq) => pq.id === q.id || pq.quotation_number === q.quotation_number
        );
        if (qProfileIdx >= 0) {
          existingProfileQuotes[qProfileIdx] = profileQuoteSummary;
        } else {
          existingProfileQuotes.unshift(profileQuoteSummary);
        }

        const mergedRates =
          Array.isArray(q.items) && q.items.length > 0
            ? syncItemsIntoCustomerMaterialRates(cust.material_rates, q.items, {
                site_id: q.site_id || null,
                site_name: q.site_name || null,
                sites: cust.sites,
                deleted_rate_ids: cust.deleted_rate_ids,
              })
            : cust.material_rates;

        const updatedSites =
          q.site_name && q.site_name !== 'All Sites'
            ? deduplicateCustomerSites([
                ...(Array.isArray(cust.sites) ? cust.sites : []),
                {
                  id: q.site_id || `site_${cust.id}_${Date.now()}`,
                  customer_id: cust.id,
                  site_name: q.site_name,
                  site_address: cust.delivery_address || 'Thane (W)',
                  is_active: true,
                  created_at: q.created_at || new Date().toISOString(),
                },
              ])
            : cust.sites;

        allCusts[cIdx] = {
          ...cust,
          quotations: existingProfileQuotes,
          ...(mergedRates ? { material_rates: mergedRates } : {}),
          ...(updatedSites ? { sites: updatedSites } : {}),
          updated_at: new Date().toISOString(),
        };
        custsChanged = true;
      });

      if (custsChanged) {
        await saveCustomersAsync(allCusts);
        invalidateDataCache('customers.json');
      }
    } catch (e) {
      console.warn('Quotation material sync error:', e);
    }

    return NextResponse.json({
      success: true,
      quotation: Array.isArray(incoming) ? incoming[0] : incoming,
      quotations: current,
    });
  } catch (err: any) {
    console.error('Error saving quotation:', err);
    return NextResponse.json({ success: false, error: err.message || 'Failed to save quotation' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  // Employees cannot delete quotations; quotations must be preserved
  if (session.role === 'employee') {
    return NextResponse.json({ success: false, error: 'Employees cannot delete quotations. Quotations must be preserved.' }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id');

  if (!id) {
    return NextResponse.json({ success: false, error: 'Quotation ID required' }, { status: 400 });
  }

  await Promise.all([
    syncFromFirestoreIfCold<Quotation[]>('quotations.json', []),
    syncFromFirestoreIfCold('customers.json', []),
  ]).catch(() => {});

  const current = getAllQuotations();
  const targetQuote = current.find((q) => q.id === id);
  const filtered = current.filter((q) => q.id !== id);

  await saveQuotationsAsync(filtered);
  invalidateDataCache('quotations.json');
  deleteDocFromFirestoreRest('quotations', id).catch(() => {});

  if (targetQuote?.customer_id) {
    try {
      const { getAllCustomers, saveCustomersAsync } = await import('@/lib/server-accounting');
      const allCusts = getAllCustomers();
      const cIdx = allCusts.findIndex((c) => c.id === targetQuote.customer_id);
      if (cIdx !== -1 && Array.isArray(allCusts[cIdx].quotations)) {
        allCusts[cIdx] = {
          ...allCusts[cIdx],
          quotations: allCusts[cIdx].quotations!.filter((pq) => pq.id !== id),
          updated_at: new Date().toISOString(),
        };
        await saveCustomersAsync(allCusts);
        invalidateDataCache('customers.json');
      }
    } catch {}
  }

  return NextResponse.json({ success: true, remaining: filtered.length });
}
