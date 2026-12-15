import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

import { fetchSingleChallanFromFirestore } from '@/lib/server-firestore';
import { syncFromFirestoreIfCold } from '@/lib/server-storage';
import { getEmployeeAccountsAsync } from '@/lib/employee-accounts';

const DATA_DIR = path.join(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'challans.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

/**
 * GET /api/public/challan?id=XYZ
 * Public read-only endpoint for customers to view their Delivery Challan / Memo Bill
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Challan ID required' },
        { status: 400 }
      );
    }

    let challan: any = null;

    // 1. Try local data file
    if (fs.existsSync(DATA_FILE)) {
      try {
        const raw = fs.readFileSync(DATA_FILE, 'utf-8');
        if (raw.trim()) {
          const challans: any[] = JSON.parse(raw);
          challan = challans.find(
            (c) => (c.id === id || c.challan_number === id) && !c.is_deleted
          );
        }
      } catch {}
    }

    // 2. Fallback to Cloud Firestore REST API (if missing OR cached local bundle lacks items)
    if (!challan || !Array.isArray(challan.items) || challan.items.length === 0) {
      try {
        const lookupId = challan?.id || id;
        const remote = await fetchSingleChallanFromFirestore(lookupId);
        if (remote && !remote.is_deleted) {
          challan =
            challan && (!Array.isArray(remote.items) || remote.items.length === 0)
              ? { ...remote, ...challan }
              : remote;
        }
      } catch (remoteErr) {
        console.warn('Public challan Firestore fetch note:', remoteErr);
      }
    }

    if (!challan) {
      return NextResponse.json(
        { success: false, error: 'Challan not found or expired' },
        { status: 404 }
      );
    }

    if (!challan.customer) {
      try {
        const CUSTOMERS_FILE = path.join(DATA_DIR, 'customers.json');
        if (fs.existsSync(CUSTOMERS_FILE)) {
          const rawCust = fs.readFileSync(CUSTOMERS_FILE, 'utf-8');
          if (rawCust.trim()) {
            const custList = JSON.parse(rawCust);
            if (Array.isArray(custList)) {
              const foundCust = custList.find(
                (c: any) =>
                  (c.id && c.id === challan.customer_id) ||
                  (c.business_name && c.business_name.toLowerCase() === (challan.customer_name || '').toLowerCase()) ||
                  (c.name && c.name.toLowerCase() === (challan.customer_name || '').toLowerCase())
              );
              if (foundCust) {
                challan.customer = foundCust;
              }
            }
          }
        }
      } catch {}
    }

    let profile: any = null;
    try {
      profile = await syncFromFirestoreIfCold('settings.json', null, true);
    } catch {}

    if (!profile) {
      try {
        if (fs.existsSync(SETTINGS_FILE)) {
          const raw = fs.readFileSync(SETTINGS_FILE, 'utf-8');
          if (raw.trim()) profile = JSON.parse(raw);
        }
      } catch {}
    }

    // Resolve prepared_by phone cleanly server-side so public view doesn't need /api/employees
    let preparedByPhone: string | null = null;
    try {
      const creatorRaw = String(challan.prepared_by || challan.created_by || '').trim().toLowerCase();
      if (creatorRaw) {
        const emps = await getEmployeeAccountsAsync().catch(() => []);
        const matchedEmp = emps.find((e) => {
          const n = (e.name || '').trim().toLowerCase();
          const u = (e.username || '').trim().toLowerCase();
          return n === creatorRaw || u === creatorRaw || (n && creatorRaw.includes(n)) || (n && n.includes(creatorRaw));
        });
        if (matchedEmp?.phone) preparedByPhone = matchedEmp.phone;
      }
    } catch {}

    // Sanitize internal-only fields before returning to unauthenticated public customers
    const {
      revision_history: _rev,
      deleted_by: _delBy,
      user_id: _uid,
      ...safeChallanBase
    } = challan;

    const safeCustomer = challan.customer
      ? {
          id: challan.customer.id,
          name: challan.customer.name,
          business_name: challan.customer.business_name,
          phone: challan.customer.phone,
          billing_address: challan.customer.billing_address,
          delivery_address: challan.customer.delivery_address,
          gstin: challan.customer.gstin,
          sites: challan.customer.sites,
          material_rates: challan.customer.material_rates,
        }
      : undefined;

    const safeChallan = {
      ...safeChallanBase,
      ...(preparedByPhone ? { prepared_by_phone: preparedByPhone } : {}),
      ...(safeCustomer ? { customer: safeCustomer } : {}),
    };

    const safeProfile = profile
      ? (() => {
          const { employees: _emps, ...restProf } = profile;
          return restProf;
        })()
      : null;

    return NextResponse.json({
      success: true,
      challan: safeChallan,
      profile: safeProfile,
    });
  } catch (err: any) {
    console.error('Public challan fetch error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to retrieve challan details' },
      { status: 500 }
    );
  }
}
