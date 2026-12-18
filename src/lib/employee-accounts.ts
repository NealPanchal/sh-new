import fs from 'fs';
import path from 'path';
import { EmployeeAccount } from '@/types';
import {
  safeWriteDataFile,
  safeWriteDataFileAsync,
  safeReadDataFile,
  syncFromFirestoreIfCold,
} from '@/lib/server-storage';
import { fetchDocFromFirestoreRest, saveDocToFirestoreRest } from '@/lib/server-firestore';

const DATA_DIR = path.join(process.cwd(), 'data');
const EMPLOYEES_FILE = path.join(DATA_DIR, 'employees.json');

export const DEFAULT_EMPLOYEES: EmployeeAccount[] = [
  {
    id: 'emp_1',
    username: 'vrushank',
    name: 'Vrushank',
    phone: '+91 81692 14522',
    password: 'vrushank@sh26',
    role: 'employee',
    is_active: true,
    po_prefix: 'PO VS',
  },
  {
    id: 'emp_2',
    username: 'bhavin',
    name: 'Bhavin',
    phone: '+91 93248 69306',
    password: 'bhavin@sh26',
    role: 'employee',
    is_active: true,
    po_prefix: 'PO BH',
  },
  {
    id: 'emp_3',
    username: 'neal',
    name: 'Neal',
    phone: '+91 93248 69306',
    password: 'neal@sh26',
    role: 'employee',
    is_active: true,
    po_prefix: 'PO NP',
  },
  {
    id: 'emp_4',
    username: 'rishi',
    name: 'Rishi',
    phone: '',
    password: 'rishi@sh26',
    role: 'employee',
    is_active: true,
    po_prefix: 'PO RS',
  },
  {
    id: 'emp_5',
    username: 'deepak',
    name: 'Deepak',
    phone: '',
    password: 'deepak@sh26',
    role: 'employee',
    is_active: true,
    po_prefix: 'PO DP',
  },
  {
    id: 'emp_6',
    username: 'umang',
    name: 'Umang',
    phone: '',
    password: 'umang@sh26',
    role: 'employee',
    is_active: true,
    po_prefix: 'PO UM',
  },
  {
    id: 'emp_7',
    username: 'kenil',
    name: 'Kenil',
    phone: '',
    password: 'kenil@sh26',
    role: 'employee',
    is_active: true,
    po_prefix: 'PO KN',
  },
  {
    id: 'emp_8',
    username: 'ronaksir',
    name: 'Ronak sir',
    phone: '',
    password: 'ronak@sh26',
    role: 'employee',
    is_active: true,
    po_prefix: 'PO RN',
  },
  {
    id: 'emp_9',
    username: 'staff1',
    name: 'Staff 1',
    phone: '',
    password: 'staff1@sh26',
    role: 'employee',
    is_active: true,
    po_prefix: 'PO ST1',
  },
  {
    id: 'emp_10',
    username: 'staff2',
    name: 'Staff 2',
    phone: '',
    password: 'staff2@sh26',
    role: 'employee',
    is_active: true,
    po_prefix: 'PO ST2',
  },
];

const VERIFIED_STAFF_SEED: EmployeeAccount[] = [
  {
    id: 'emp_1',
    name: 'Vrushank',
    role: 'employee',
    phone: '+91 81692 14522',
    password: 'vrushank@sh17',
    username: 'vrushank',
    is_active: true,
    is_banned: false,
    po_prefix: 'PO VS',
  },
  {
    id: 'emp_2',
    name: 'Bhavin',
    role: 'employee',
    phone: '+91 98203 31717',
    password: 'bhavin@sh26',
    username: 'bhavin',
    is_active: true,
    is_banned: false,
    po_prefix: 'PO BH',
  },
  {
    id: 'emp_3',
    name: 'Neal',
    role: 'employee',
    phone: '+91 79773 95952',
    password: 'show@nov2026',
    username: 'neal',
    is_active: true,
    is_banned: false,
    po_prefix: 'PO NP',
  },
  {
    id: 'emp_4',
    name: 'Umang',
    role: 'employee',
    phone: '+91 84510 78170',
    password: 'umang@sh26',
    username: 'umang',
    is_active: true,
    is_banned: false,
    po_prefix: 'PO UM',
  },
  {
    id: 'emp_5',
    name: 'Rishi',
    role: 'employee',
    phone: '+91 77000 03183',
    password: 'rishi@sh26',
    username: 'rishi',
    is_active: true,
    is_banned: false,
    po_prefix: 'PO RS',
  },
  {
    id: 'emp_6',
    name: 'Ronak sir',
    role: 'employee',
    phone: '+91 99202 91446',
    password: 'ronak@sh26',
    username: 'ronak',
    is_active: true,
    is_banned: false,
    po_prefix: 'PO RN',
  },
  {
    id: 'emp_7',
    name: 'Divya',
    role: 'employee',
    phone: '+91 91674 03210',
    password: 'divya@25',
    username: 'divya',
    is_active: true,
    is_banned: false,
    po_prefix: 'PO DK',
  },
  {
    id: 'emp_8',
    name: 'Deepak',
    role: 'employee',
    phone: '+91 98670 65600',
    password: 'deepak@sh26',
    username: 'deepak',
    is_active: true,
    is_banned: false,
    po_prefix: 'PO DP',
  },
  {
    id: 'emp_9',
    name: 'Ketan',
    role: 'employee',
    phone: '+91 93248 69306',
    password: 'ketan@sh26',
    username: 'ketan',
    is_active: true,
    is_banned: false,
    po_prefix: 'PO KK',
  },
  {
    id: 'emp_10',
    name: 'Kenil',
    role: 'employee',
    phone: '+91 93248 69306',
    password: 'kenil@sh26',
    username: 'kenil',
    is_active: true,
    is_banned: false,
    po_prefix: 'PO KN',
  },
  {
    id: 'emp_11',
    name: 'Jignesh',
    role: 'employee',
    phone: '+91 93248 69306',
    password: 'jignesh@sh26',
    username: 'jignesh',
    is_active: true,
    is_banned: false,
    po_prefix: 'PO JG',
  },
];

function filterValidEmployees(list: unknown): EmployeeAccount[] {
  if (!Array.isArray(list)) return [];
  return list.filter(
    (a): a is EmployeeAccount =>
      Boolean(a && typeof a === 'object' && typeof (a as EmployeeAccount).username === 'string' && (a as EmployeeAccount).username.trim())
  );
}

export function getEmployeeAccounts(): EmployeeAccount[] {
  const accounts = safeReadDataFile<EmployeeAccount[]>('employees.json', VERIFIED_STAFF_SEED);
  const valid = filterValidEmployees(accounts);
  if (valid.length > 0) {
    return valid;
  }
  return VERIFIED_STAFF_SEED;
}

export async function getEmployeeAccountsAsync(): Promise<EmployeeAccount[]> {
  try {
    const accounts = await syncFromFirestoreIfCold<EmployeeAccount[]>('employees.json', VERIFIED_STAFF_SEED);
    const valid = filterValidEmployees(accounts);
    if (valid.length > 0) {
      return valid;
    }
  } catch (err) {
    console.warn('[employee-accounts] Async fetch error:', err);
  }
  return getEmployeeAccounts();
}

export function saveEmployeeAccounts(accounts: EmployeeAccount[]): boolean {
  if (!Array.isArray(accounts)) return false;
  return safeWriteDataFile('employees.json', accounts);
}

export async function saveEmployeeAccountsAsync(accounts: EmployeeAccount[]): Promise<boolean> {
  if (!Array.isArray(accounts)) return false;
  return safeWriteDataFileAsync('employees.json', accounts);
}

export function updateEmployeePassword(
  usernameOrId: string,
  newPassword: string
): { success: boolean; employee?: EmployeeAccount; error?: string } {
  if (!usernameOrId || !newPassword || newPassword.trim().length < 6) {
    return { success: false, error: 'Password must be at least 6 characters long' };
  }

  const current = getEmployeeAccounts();
  const clean = usernameOrId.trim().toLowerCase();
  let found = false;

  const updated = current.map((emp) => {
    if (emp.id === usernameOrId || emp.username.trim().toLowerCase() === clean) {
      found = true;
      return {
        ...emp,
        password: newPassword.trim(),
      };
    }
    return emp;
  });

  if (!found) {
    return { success: false, error: `Employee "${usernameOrId}" not found` };
  }

  const saved = saveEmployeeAccounts(updated);
  if (!saved) {
    return { success: false, error: 'Failed to save updated password to database file' };
  }

  const updatedEmp = updated.find(
    (e) => e.id === usernameOrId || e.username.trim().toLowerCase() === clean
  );

  return { success: true, employee: updatedEmp };
}

export async function updateEmployeePasswordAsync(
  usernameOrId: string,
  newPassword: string
): Promise<{ success: boolean; employee?: EmployeeAccount; error?: string }> {
  if (!usernameOrId || !newPassword || newPassword.trim().length < 6) {
    return { success: false, error: 'Password must be at least 6 characters long' };
  }

  const current = await getEmployeeAccountsAsync();
  const clean = usernameOrId.trim().toLowerCase();
  let found = false;

  const updated = current.map((emp) => {
    if (emp.id === usernameOrId || emp.username.trim().toLowerCase() === clean) {
      found = true;
      return {
        ...emp,
        password: newPassword.trim(),
      };
    }
    return emp;
  });

  if (!found) {
    return { success: false, error: `Employee "${usernameOrId}" not found` };
  }

  const saved = await saveEmployeeAccountsAsync(updated);
  if (!saved) {
    return { success: false, error: 'Failed to save updated password to database' };
  }

  const updatedEmp = updated.find(
    (e) => e.id === usernameOrId || e.username.trim().toLowerCase() === clean
  );

  if (updatedEmp) {
    // Explicitly update individual Firestore doc in employees collection
    try {
      await saveDocToFirestoreRest('employees', clean, updatedEmp);
    } catch {}
  }

  return { success: true, employee: updatedEmp };
}

export async function findEmployeeByUsernameAsync(username: string): Promise<EmployeeAccount | null> {
  const clean = username.trim().toLowerCase();
  if (!clean) return null;

  // 1. Race synced store (2s cap) with direct Firestore lookups so logins never hang 22s when Supabase is throttled
  const [syncedList, directDoc, firestoreBundle] = await Promise.all([
    Promise.race<EmployeeAccount[] | null>([
      getEmployeeAccountsAsync(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
    ]).catch(() => null),
    fetchDocFromFirestoreRest('employees', clean).catch(() => null),
    fetchDocFromFirestoreRest('auth_config', 'employees').catch(() => null),
  ]);

  if (Array.isArray(syncedList)) {
    const found = syncedList.find((a) => a.username.trim().toLowerCase() === clean);
    if (found) return found;
  }

  // 2. Direct individual doc lookup in Firestore 'employees' collection (updated on every password/phone change)
  if (directDoc && directDoc.username) {
    return directDoc as EmployeeAccount;
  }

  // 3. Firestore auth_config/employees bundle fallback (handles Supabase timeouts in <300ms)
  const bundleList = filterValidEmployees((firestoreBundle as any)?.list);
  const foundInBundle = bundleList.find((a) => a.username.trim().toLowerCase() === clean);
  if (foundInBundle) return foundInBundle;

  // 4. Local cache / verified staff seed fallback
  const localMatch = findEmployeeByUsername(clean);
  if (localMatch) return localMatch;

  const seeded = VERIFIED_STAFF_SEED.find((a) => a.username.trim().toLowerCase() === clean);
  if (seeded) return seeded;

  return null;
}

export function isEmployeeBanned(usernameOrId: string): boolean {
  const accounts = getEmployeeAccounts();
  const clean = usernameOrId.trim().toLowerCase();
  const emp = accounts.find(
    (a) => a.id === usernameOrId || a.username.trim().toLowerCase() === clean
  );
  if (!emp) return false;
  return emp.is_active === false || Boolean(emp.is_banned);
}

export function findEmployeeByUsername(username: string): EmployeeAccount | undefined {
  const accounts = getEmployeeAccounts();
  const clean = username.trim().toLowerCase();
  return accounts.find((a) => a.username.trim().toLowerCase() === clean);
}

export function findEmployeeByName(name: string): EmployeeAccount | undefined {
  const accounts = getEmployeeAccounts();
  const clean = name.trim().toLowerCase();
  return accounts.find(
    (a) => a.name.trim().toLowerCase() === clean || a.username.trim().toLowerCase() === clean
  );
}

export function getEmployeePhone(nameOrUsername?: string | null): string | undefined {
  if (!nameOrUsername) return undefined;
  const emp = findEmployeeByName(nameOrUsername);
  return emp?.phone?.trim() || undefined;
}

/**
 * Update a staff member's contact number in Supabase, Firestore, and local cache.
 */
export async function updateEmployeePhoneAsync(
  usernameOrId: string,
  newPhone: string
): Promise<{ success: boolean; employee?: EmployeeAccount; employees?: EmployeeAccount[]; error?: string }> {
  const cleanPhone = String(newPhone || '').trim();
  const digits = cleanPhone.replace(/[^0-9]/g, '');
  if (cleanPhone && (digits.length < 10 || digits.length > 15)) {
    return { success: false, error: 'Please enter a valid 10-digit mobile number' };
  }

  let formattedPhone = cleanPhone;
  if (digits.length === 10) {
    formattedPhone = `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  } else if (digits.length === 12 && digits.startsWith('91')) {
    const ten = digits.slice(2);
    formattedPhone = `+91 ${ten.slice(0, 5)} ${ten.slice(5)}`;
  }

  const current = await getEmployeeAccountsAsync();
  const cleanKey = usernameOrId.trim().toLowerCase();
  let found = false;

  const updated = current.map((emp) => {
    if (
      emp.id === usernameOrId ||
      emp.username.trim().toLowerCase() === cleanKey ||
      emp.name.trim().toLowerCase() === cleanKey
    ) {
      found = true;
      return {
        ...emp,
        phone: formattedPhone,
      };
    }
    return emp;
  });

  if (!found) {
    return { success: false, error: `Employee "${usernameOrId}" not found` };
  }

  const saved = await saveEmployeeAccountsAsync(updated);
  if (!saved) {
    return { success: false, error: 'Failed to save updated phone number to database' };
  }

  const updatedEmp = updated.find(
    (e) =>
      e.id === usernameOrId ||
      e.username.trim().toLowerCase() === cleanKey ||
      e.name.trim().toLowerCase() === cleanKey
  );

  if (updatedEmp) {
    try {
      await saveDocToFirestoreRest('employees', updatedEmp.username.trim().toLowerCase(), updatedEmp);
    } catch {}
  }

  return { success: true, employee: updatedEmp, employees: updated };
}
