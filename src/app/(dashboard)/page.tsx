'use client';

import React, { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { useApp } from '@/lib/context';
import {
  FileText,
  Plus,
  CalendarDays,
  TrendingUp,
  Search,
  Eye,
  Printer,
  Send,
  Users,
  Package,
  ArrowRight,
  X,
  Receipt,
  RotateCcw,
  WalletCards,
  BookOpen,
  Building2,
  ShieldAlert,
  ArrowLeftRight,
  AlertTriangle,
  Lock,
} from 'lucide-react';
import { formatDateIndian, formatINR, formatCurrency, cn } from '@/lib/utils';
import { Challan, ChallanStatus, PaymentRecord, CustomerCreditStatus } from '@/types';
import { printChallanPDF } from '@/lib/pdf';
import { ensureChallanConfirmedBeforeOutput } from '@/lib/firebase-service';
import { openWhatsApp, generateShareMessage, shareChallanViaWhatsApp, resolveCustomerPhone } from '@/lib/whatsapp';
import { getCurrentUser, isEmployee } from '@/lib/auth';

function StatusBadge({ status }: { status: ChallanStatus }) {
  const badgeClasses: Record<ChallanStatus, string> = {
    pending: 'bg-amber-50 text-amber-700 border-amber-200',
    approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    out_for_delivery: 'bg-purple-50 text-purple-700 border-purple-200',
    delivered: 'bg-blue-50 text-blue-700 border-blue-200',
    partially_delivered: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    goods_returned: 'bg-orange-50 text-orange-700 border-orange-200',
    final: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    draft: 'bg-amber-50 text-amber-700 border-amber-200',
    cancelled: 'bg-red-50 text-red-700 border-red-200',
    void: 'bg-surface-100 text-surface-500 border-surface-200',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border',
        badgeClasses[status] || 'bg-surface-100 text-surface-600 border-surface-200'
      )}
    >
      {status.replace(/_/g, ' ')}
    </span>
  );
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function getISTNow(): Date {
  const now = new Date();
  const istOffsetMs = (5 * 60 + 30) * 60 * 1000;
  return new Date(now.getTime() + now.getTimezoneOffset() * 60000 + istOffsetMs);
}

function formatMonthLabel(ym: string, short = false): string {
  const [y, m] = ym.split('-');
  const idx = parseInt(m, 10) - 1;
  const name = MONTH_NAMES[idx] || m;
  return `${short ? name.slice(0, 3) : name} ${y}`;
}

interface DashboardAccountingSnapshot {
  totalCollections: number;
  totalOutstanding: number;
  overdueCount: number;
  blockedCount: number;
  payments: PaymentRecord[];
  monthlyCollections?: Record<string, number>;
  monthlyAdvanceCollections?: Record<string, number>;
}

const DASHBOARD_ACCOUNTING_CACHE_KEY = 'showhouse_dashboard_accounting_v2';
let cachedDashboardAccounting: DashboardAccountingSnapshot | null = null;

function readSavedAccountingSnapshot(): DashboardAccountingSnapshot | null {
  if (cachedDashboardAccounting) return cachedDashboardAccounting;
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(DASHBOARD_ACCOUNTING_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.totalOutstanding === 'number') {
      cachedDashboardAccounting = {
        totalCollections: Number(parsed.totalCollections) || 0,
        totalOutstanding: Number(parsed.totalOutstanding) || 0,
        overdueCount: Number(parsed.overdueCount) || 0,
        blockedCount: Number(parsed.blockedCount) || 0,
        payments: [],
        monthlyCollections: parsed.monthlyCollections || undefined,
        monthlyAdvanceCollections: parsed.monthlyAdvanceCollections || undefined,
      };
      return cachedDashboardAccounting;
    }
  } catch {}
  return null;
}

export default function DashboardPage() {
  const {
    getDashboardStats,
    getChallans,
    profile,
    customers,
    updateChallan,
    showToast,
    updateShareStatus,
    isLoading,
    isCloudReady,
    challans: liveChallans,
    dataVersion,
  } = useApp();
  const [mounted, setMounted] = useState(false);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [search, setSearch] = useState('');
  const [salesPeriod, setSalesPeriod] = useState<'today' | 'week' | 'month' | 'year' | 'all' | 'custom'>('today');
  const [selectedSalesMonth, setSelectedSalesMonth] = useState(() => {
    const istNow = getISTNow();
    return `${istNow.getFullYear()}-${String(istNow.getMonth() + 1).padStart(2, '0')}`;
  });
  const [customSalesDate, setCustomSalesDate] = useState(() => {
    const istNow = getISTNow();
    return `${istNow.getFullYear()}-${String(istNow.getMonth() + 1).padStart(2, '0')}-${String(istNow.getDate()).padStart(2, '0')}`;
  });

  const isEmp = currentUser?.role === 'employee';

  // Accounting Overview State (initialized from session/localStorage snapshot to avoid zero-flash)
  const [accountingStats, setAccountingStats] = useState<DashboardAccountingSnapshot>(() =>
    readSavedAccountingSnapshot() || {
      totalCollections: 0,
      totalOutstanding: 0,
      overdueCount: 0,
      blockedCount: 0,
      payments: [],
    }
  );
  const [accountingReady, setAccountingReady] = useState(() => Boolean(readSavedAccountingSnapshot()));
  const isMountedRef = React.useRef(true);
  const accountingInFlightRef = React.useRef(false);
  const accountingQueuedRef = React.useRef(false);
  const accountingRetryCountRef = React.useRef(0);
  const accountingRetryTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const accountingStatsRef = React.useRef(accountingStats);
  accountingStatsRef.current = accountingStats;
  const lastAccountingJsonRef = React.useRef('');

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (accountingRetryTimerRef.current) clearTimeout(accountingRetryTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setMounted(true);
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem('showhouse_dashboard_accounting_v1');
      } catch {}
    }
    const user = getCurrentUser();
    setCurrentUser(user);

    // Fetch accounting metrics immediately if admin/accountant (never stall Dashboard behind quotations/employees sync)
    if (user?.role === 'employee') {
      setAccountingReady(true);
      return;
    }

    const fetchAccounting = async () => {
      if (accountingInFlightRef.current) {
        accountingQueuedRef.current = true;
        return;
      }
      accountingInFlightRef.current = true;
      try {
        const { getClientAuthToken } = await import('@/lib/auth');
        const token = getClientAuthToken();
        const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

        const [resPay, resCredit, resLedger] = await Promise.all([
          fetch('/api/payments', { credentials: 'same-origin', headers, cache: 'no-store', signal: AbortSignal.timeout(35000) }).catch(() => null),
          fetch('/api/credit-control', { credentials: 'same-origin', headers, cache: 'no-store', signal: AbortSignal.timeout(35000) }).catch(() => null),
          fetch('/api/ledger?summary=all', { credentials: 'same-origin', headers, cache: 'no-store', signal: AbortSignal.timeout(35000) }).catch(() => null),
        ]);

        if (!isMountedRef.current) return;

        const prev = accountingStatsRef.current;
        let colTotal = prev.totalCollections;
        let pays: PaymentRecord[] = prev.payments;

        if (resPay && resPay.ok) {
          const pd = await resPay.json();
          if (pd?.cloudSynced !== false) {
            pays = (pd.payments || []).filter((p: any) => !p.is_cleared && !p.is_deleted);
            if (!prev.monthlyCollections) {
              colTotal = Math.round(pays.reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100) / 100;
            }
          }
        }

        let outTotal = prev.totalOutstanding;
        let odCount = prev.overdueCount;
        let blCount = prev.blockedCount;
        let monthlyCols = prev.monthlyCollections;
        let monthlyAdvCols = prev.monthlyAdvanceCollections;
        let creditLoaded = false;
        let ledgerLoaded = false;

        if (resCredit && resCredit.ok) {
          const cd = await resCredit.json();
          if (cd?.cloudSynced !== false && Array.isArray(cd?.statuses)) {
            creditLoaded = true;
            const stList: CustomerCreditStatus[] = cd.statuses;
            const creditOut = stList.reduce((s, c) => s + (c.totalOutstanding || 0), 0);
            if (outTotal <= 0 && creditOut > 0) outTotal = creditOut;
            odCount = stList.filter((c) => c.isOverdue).length;
            blCount = stList.filter((c) => c.isBlocked).length;
          }
        }

        if (resLedger && resLedger.ok) {
          const ld = await resLedger.json();
          const sumObj = ld?.allPartiesSummary?.summary;
          if (sumObj && ld?.cloudSynced === true) {
            ledgerLoaded = true;
            const netOut = sumObj.totalOutstanding ?? sumObj.totalReceivable;
            if (typeof netOut === 'number' && !isNaN(netOut)) {
              outTotal = netOut;
            }
            if (sumObj.monthlyCollections) {
              monthlyCols = sumObj.monthlyCollections;
              colTotal = Object.values(monthlyCols!).reduce((s, v) => s + (Number(v) || 0), 0);
            }
            if (sumObj.monthlyAdvanceCollections) {
              monthlyAdvCols = sumObj.monthlyAdvanceCollections;
            }
          }
        }

        const nextSnapshot: DashboardAccountingSnapshot = {
          totalCollections: Math.round(colTotal * 100) / 100,
          totalOutstanding: outTotal,
          overdueCount: odCount,
          blockedCount: blCount,
          payments: pays,
          monthlyCollections: monthlyCols,
          monthlyAdvanceCollections: monthlyAdvCols,
        };
        const serialized = JSON.stringify({
          totalCollections: nextSnapshot.totalCollections,
          totalOutstanding: nextSnapshot.totalOutstanding,
          overdueCount: nextSnapshot.overdueCount,
          blockedCount: nextSnapshot.blockedCount,
          payLen: pays.length,
          payHead: pays[0]?.id || '',
          monthlyCols: monthlyCols || null,
          monthlyAdvCols: monthlyAdvCols || null,
        });
        if (ledgerLoaded && (creditLoaded || prev.overdueCount === 0)) {
          cachedDashboardAccounting = nextSnapshot;
          try {
            localStorage.setItem(
              DASHBOARD_ACCOUNTING_CACHE_KEY,
              JSON.stringify({
                totalCollections: nextSnapshot.totalCollections,
                totalOutstanding: nextSnapshot.totalOutstanding,
                overdueCount: nextSnapshot.overdueCount,
                blockedCount: nextSnapshot.blockedCount,
                monthlyCollections: nextSnapshot.monthlyCollections,
                monthlyAdvanceCollections: nextSnapshot.monthlyAdvanceCollections,
              })
            );
          } catch {}
        } else if (ledgerLoaded) {
          cachedDashboardAccounting = nextSnapshot;
        }
        if (serialized !== lastAccountingJsonRef.current) {
          lastAccountingJsonRef.current = serialized;
          setAccountingStats(nextSnapshot);
        }
        setAccountingReady(true);

        if ((!ledgerLoaded || !creditLoaded) && accountingRetryCountRef.current < 2) {
          accountingRetryCountRef.current += 1;
          if (accountingRetryTimerRef.current) clearTimeout(accountingRetryTimerRef.current);
          accountingRetryTimerRef.current = setTimeout(() => {
            if (isMountedRef.current) fetchAccounting();
          }, 3000);
        } else if (ledgerLoaded && creditLoaded) {
          accountingRetryCountRef.current = 0;
        }
      } catch (err) {
        console.warn('Accounting dashboard fetch note:', err);
        setAccountingReady(true);
      } finally {
        accountingInFlightRef.current = false;
        if (accountingQueuedRef.current && isMountedRef.current) {
          accountingQueuedRef.current = false;
          fetchAccounting();
        }
      }
    };

    fetchAccounting();
  }, [dataVersion, isCloudReady]);

  const accessibleChallans = useMemo(() => {
    if (!mounted || isLoading) return [];
    let list = (liveChallans || []).filter((c) => c.status !== 'void' && !c.is_deleted);
    if (isEmp && currentUser) {
      const myName = (currentUser.name || '').trim().toLowerCase();
      const myUser = (currentUser.username || '').trim().toLowerCase();
      const myId = (currentUser.id || '').trim().toLowerCase();
      list = list.filter((c) => {
        const creator = (c.created_by || '').trim().toLowerCase();
        const prep = (c.prepared_by || '').trim().toLowerCase();
        const uid = ((c as any).user_id || '').trim().toLowerCase();
        return (
          creator === myName ||
          creator === myUser ||
          prep === myName ||
          prep === myUser ||
          (myName && (creator.includes(myName) || prep.includes(myName))) ||
          (myUser && (creator.includes(myUser) || prep.includes(myUser))) ||
          (myId && uid === myId)
        );
      });
    }
    return list;
  }, [mounted, isLoading, isCloudReady, liveChallans, isEmp, currentUser]);

  const stats = useMemo(() => {
    if (!mounted || isLoading) {
      return { totalChallans: 0, challansToday: 0, challansThisMonth: 0, challansLastMonth: 0, recentChallans: [] };
    }
    if (isEmp) {
      const istNow = getISTNow();
      const today = `${istNow.getFullYear()}-${String(istNow.getMonth() + 1).padStart(2, '0')}-${String(istNow.getDate()).padStart(2, '0')}`;
      const thisMonthStart = today.slice(0, 7);
      const prevDate = new Date(istNow.getFullYear(), istNow.getMonth() - 1, 1);
      const prevMonthStart = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;
      return {
        totalChallans: accessibleChallans.length,
        challansToday: accessibleChallans.filter((c) => (c.challan_date || c.created_at || '').slice(0, 10) === today).length,
        challansThisMonth: accessibleChallans.filter((c) => (c.challan_date || c.created_at || '').slice(0, 7) === thisMonthStart).length,
        challansLastMonth: accessibleChallans.filter((c) => (c.challan_date || c.created_at || '').slice(0, 7) === prevMonthStart).length,
        thisMonthName: MONTH_NAMES[istNow.getMonth()],
        lastMonthName: MONTH_NAMES[prevDate.getMonth()],
        recentChallans: accessibleChallans.slice(0, 10),
      };
    }
    return getDashboardStats();
  }, [mounted, isLoading, isEmp, accessibleChallans, getDashboardStats, dataVersion]);

  const recentChallans = useMemo(() => {
    if (!mounted || isLoading) return [];
    let list = accessibleChallans;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter((c) =>
        c.challan_number.toLowerCase().includes(q) ||
        c.customer_name.toLowerCase().includes(q) ||
        (c.reference_number && c.reference_number.toLowerCase().includes(q))
      );
    }
    return list.slice(0, 10);
  }, [mounted, isLoading, isCloudReady, accessibleChallans, search]);

  // Exact invoice/net challan amount helper — shared across Billed This Month, Period Sales & Employee Sales
  const getActualChallanAmount = useMemo(() => {
    return (c: Challan): number => {
      if (c.total_amount != null && !isNaN(Number(c.total_amount))) {
        return Math.max(0, Number(c.total_amount));
      }
      const itemsSum = (c.items || []).reduce((s, it) => {
        if (it.amount != null && !isNaN(Number(it.amount))) return s + Number(it.amount);
        const qty = Number(it.quantity) || 0;
        const rate = Number(it.rate) || 0;
        const itemDisc =
          Number(it.discount_amount) ||
          (Number(it.discount_percent) > 0 ? Math.round(((qty * rate * Number(it.discount_percent)) / 100) * 100) / 100 : 0);
        return s + Math.max(0, qty * rate - itemDisc);
      }, 0);
      const rawSub = itemsSum + (Number(c.transportation_charges) || 0) + (Number(c.loading_charges) || 0);
      const overallDisc =
        Number(c.discount_amount) ||
        (Number(c.discount_percent) > 0 ? Math.round(((rawSub * Number(c.discount_percent)) / 100) * 100) / 100 : 0);
      const sub = Math.max(0, rawSub - overallDisc);
      const cgst = c.apply_gst ? (Number(c.cgst_amount) || (sub > 0 ? Math.round(sub * 0.09 * 100) / 100 : 0)) : 0;
      const sgst = c.apply_gst ? (Number(c.sgst_amount) || (sub > 0 ? Math.round(sub * 0.09 * 100) / 100 : 0)) : 0;
      const add9 = c.apply_additional_9 ? (Number(c.additional_9_amount) || (sub > 0 ? Math.round(sub * 0.09 * 100) / 100 : 0)) : 0;
      return Math.round((sub + cgst + sgst + add9) * 100) / 100;
    };
  }, []);

  const availableSalesMonths = useMemo(() => {
    const istNow = getISTNow();
    const curYm = `${istNow.getFullYear()}-${String(istNow.getMonth() + 1).padStart(2, '0')}`;
    const prevDate = new Date(istNow.getFullYear(), istNow.getMonth() - 1, 1);
    const prevYm = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;
    const set = new Set<string>([curYm, prevYm]);
    accessibleChallans.forEach((c) => {
      if (c.status === 'cancelled' || c.status === 'void' || c.is_deleted) return;
      const ym = (c.challan_date || c.created_at || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(ym)) set.add(ym);
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [accessibleChallans]);

  const activeControlMonth = useMemo(() => {
    if (salesPeriod === 'month') return selectedSalesMonth;
    const istNow = getISTNow();
    return `${istNow.getFullYear()}-${String(istNow.getMonth() + 1).padStart(2, '0')}`;
  }, [salesPeriod, selectedSalesMonth]);

  const monthBilledAmount = useMemo(() => {
    return Math.round(
      accessibleChallans
        .filter((c) => (c.challan_date || c.created_at || '').slice(0, 7) === activeControlMonth && c.status !== 'cancelled' && c.status !== 'void' && !c.is_deleted)
        .reduce((sum, c) => sum + getActualChallanAmount(c), 0) * 100
    ) / 100;
  }, [accessibleChallans, getActualChallanAmount, activeControlMonth]);

  const { activeMonthCollections, activeMonthAdvances } = useMemo(() => {
    const serverMonthly = accountingStats.monthlyCollections?.[activeControlMonth];
    const serverAdv = accountingStats.monthlyAdvanceCollections?.[activeControlMonth];
    if (typeof serverMonthly === 'number' && !isNaN(serverMonthly)) {
      return {
        activeMonthCollections: Math.round(serverMonthly * 100) / 100,
        activeMonthAdvances: Math.round((Number(serverAdv) || 0) * 100) / 100,
      };
    }

    const paySum = (accountingStats.payments || [])
      .filter((p) => (p.payment_date || p.created_at || '').slice(0, 7) === activeControlMonth)
      .reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const advSum = accessibleChallans
      .filter(
        (c) =>
          c.status !== 'cancelled' &&
          c.status !== 'void' &&
          !c.is_deleted &&
          !(c as any).is_cleared &&
          (c.challan_date || c.created_at || '').slice(0, 7) === activeControlMonth
      )
      .reduce((s, c) => s + (Number(c.advance_payment) || 0), 0);

    return {
      activeMonthCollections: Math.round((paySum + advSum) * 100) / 100,
      activeMonthAdvances: Math.round(advSum * 100) / 100,
    };
  }, [
    accountingStats.monthlyCollections,
    accountingStats.monthlyAdvanceCollections,
    accountingStats.payments,
    accessibleChallans,
    activeControlMonth,
  ]);

  // Employee Personal Sales (Total amount across all challans created/prepared by the employee)
  const employeeTotalSales = useMemo(() => {
    return Math.round(
      accessibleChallans
        .filter((c) => c.status !== 'cancelled' && c.status !== 'void' && !c.is_deleted)
        .reduce((sum, c) => sum + getActualChallanAmount(c), 0) * 100
    ) / 100;
  }, [accessibleChallans, getActualChallanAmount]);

  const employeeMonthSales = useMemo(() => {
    const istNow = getISTNow();
    const curYearMonth = `${istNow.getFullYear()}-${String(istNow.getMonth() + 1).padStart(2, '0')}`;
    return Math.round(
      accessibleChallans
        .filter((c) => (c.challan_date || c.created_at || '').slice(0, 7) === curYearMonth && c.status !== 'cancelled' && c.status !== 'void' && !c.is_deleted)
        .reduce((sum, c) => sum + getActualChallanAmount(c), 0) * 100
    ) / 100;
  }, [accessibleChallans, getActualChallanAmount]);

  const { todaySales, todaySalesCount, periodSalesStats } = useMemo(() => {
    const istNow = getISTNow();
    const todayStr = `${istNow.getFullYear()}-${String(istNow.getMonth() + 1).padStart(2, '0')}-${String(istNow.getDate()).padStart(2, '0')}`;
    const curMonthStr = todayStr.slice(0, 7);
    const monthStartStr = `${curMonthStr}-01`;
    const curYearStr = todayStr.slice(0, 4);

    // Start of current week (Monday) in IST, clamped to current month start so Week never exceeds Current Month
    const dayOfWeek = istNow.getDay();
    const diffToMon = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const weekStartDate = new Date(istNow);
    weekStartDate.setDate(istNow.getDate() - diffToMon);
    const rawWeekStartStr = `${weekStartDate.getFullYear()}-${String(weekStartDate.getMonth() + 1).padStart(2, '0')}-${String(weekStartDate.getDate()).padStart(2, '0')}`;
    const weekStartStr = rawWeekStartStr < monthStartStr ? monthStartStr : rawWeekStartStr;

    const active = accessibleChallans.filter((c) => c.status !== 'cancelled' && c.status !== 'void' && !c.is_deleted);

    const todayList = active.filter((c) => (c.challan_date || c.created_at || '').slice(0, 10) === todayStr);
    const weekList = active.filter((c) => {
      const d = (c.challan_date || c.created_at || '').slice(0, 10);
      return d >= weekStartStr && d <= todayStr;
    });
    const monthList = active.filter((c) => (c.challan_date || c.created_at || '').slice(0, 7) === selectedSalesMonth);
    const yearList = active.filter((c) => (c.challan_date || c.created_at || '').slice(0, 4) === curYearStr);
    const customList = active.filter((c) => (c.challan_date || c.created_at || '').slice(0, 10) === customSalesDate);

    const sumList = (arr: Challan[]) => Math.round(arr.reduce((s, c) => s + getActualChallanAmount(c), 0) * 100) / 100;

    return {
      todaySales: sumList(todayList),
      todaySalesCount: todayList.length,
      periodSalesStats: {
        today: { amount: sumList(todayList), count: todayList.length, label: 'Today' },
        week: { amount: sumList(weekList), count: weekList.length, label: 'This Week' },
        month: { amount: sumList(monthList), count: monthList.length, label: formatMonthLabel(selectedSalesMonth, true) },
        year: { amount: sumList(yearList), count: yearList.length, label: 'This Year' },
        all: { amount: sumList(active), count: active.length, label: 'All Time' },
        custom: { amount: sumList(customList), count: customList.length, label: customSalesDate },
      },
    };
  }, [accessibleChallans, customSalesDate, selectedSalesMonth, getActualChallanAmount]);

  const handlePrint = async (challan: Challan, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!profile) return;
    const confirmed = await ensureChallanConfirmedBeforeOutput(challan, { onToast: showToast });
    if (!confirmed) return;
    printChallanPDF({
      challan: confirmed,
      items: confirmed.items || [],
      profile,
    });
    showToast(`Print opened for ${confirmed.challan_number}`);
  };

  const handleWhatsApp = async (challan: Challan, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!profile) return;
    const targetPhone = resolveCustomerPhone(challan, customers, liveChallans);
    if (!targetPhone) {
      showToast('No customer phone recorded for ' + challan.customer_name, 'error');
      return;
    }
    await shareChallanViaWhatsApp({
      challan,
      phoneOverride: targetPhone,
      items: challan.items || [],
      profile,
      onToast: showToast,
    });
    updateShareStatus(challan.id, 'share_initiated');
    if (!challan.customer_phone?.trim()) {
      updateChallan(challan.id, { customer_phone: targetPhone });
    }
  };

  if (!mounted || isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-3.5 pb-20 sm:pb-8 max-w-6xl mx-auto">
      {/* Top Banner / Shop Info */}
      <div className="flex items-center justify-between gap-3 pb-1">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-white border border-[#b8860b]/30 p-1.5 shadow-2xs shrink-0 flex items-center justify-center">
            <img
              src="/logo-emblem.png"
              alt="Showhouse"
              className="w-full h-full object-contain"
            />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-surface-900 tracking-tight flex items-center gap-2">
              <span>{profile?.business_name || 'SHOWHOUSE'}</span>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-[#b8860b] border border-amber-200/60 uppercase tracking-widest hidden sm:inline-block">
                Decor Studio
              </span>
            </h1>
            <p className="text-xs text-surface-500 mt-0.5 flex items-center gap-2">
              <span>Laminates Delivery Challan System</span>
              {!isCloudReady && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                  Syncing cloud...
                </span>
              )}
            </p>
          </div>
        </div>

        <Link
          href="/challans/new"
          className="btn-primary py-2 px-3.5 text-xs font-semibold shadow-xs flex items-center gap-1.5"
        >
          <Plus size={16} />
          <span>New Challan</span>
        </Link>
      </div>

      {/* Compact Stat Cards (Clickable Direct Filters) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-4">
        {isEmp ? (
          <Link
            href="/challans"
            className="card p-3 sm:p-4 bg-emerald-50/70 border border-emerald-300 shadow-xs hover:border-emerald-500 transition-colors block"
            title="My total sales generated"
          >
            <div className="text-[10px] sm:text-xs font-bold text-emerald-800 uppercase tracking-wider truncate flex items-center justify-between">
              <span>My Total Sales</span>
              <span className="text-[9px] bg-emerald-200 text-emerald-900 px-1 py-0.2 rounded font-bold">All Time</span>
            </div>
            <div className="text-lg sm:text-2xl font-black text-emerald-700 mt-1 truncate">
              {formatCurrency(employeeTotalSales)}
            </div>
            <div className="text-[10px] text-emerald-700 font-semibold mt-0.5 truncate">
              {stats.totalChallans} challans total
            </div>
          </Link>
        ) : (
          <Link
            href="/challans"
            className="card p-3 sm:p-4 bg-white border border-surface-200 shadow-xs hover:border-surface-400 transition-colors block"
            title="View all challans"
          >
            <div className="text-[10px] sm:text-xs font-semibold text-surface-500 uppercase tracking-wider truncate">
              Total Challans
            </div>
            <div className="text-xl sm:text-3xl font-extrabold text-surface-900 mt-1">
              {stats.totalChallans}
            </div>
          </Link>
        )}

        <Link
          href="/challans?filter=today"
          className="card p-3 sm:p-4 bg-white border border-surface-200 shadow-xs hover:border-emerald-400 transition-colors block"
          title="View today's challans & sales"
        >
          <div className="text-[10px] sm:text-xs font-semibold text-surface-500 uppercase tracking-wider truncate">
            Today&apos;s Sales
          </div>
          <div className="text-lg sm:text-2xl font-black text-emerald-600 mt-1 truncate">
            {formatCurrency(todaySales)}
          </div>
          <div className="text-[10px] text-surface-500 font-medium mt-0.5">
            {todaySalesCount} challan{todaySalesCount === 1 ? '' : 's'} today
          </div>
        </Link>

        <Link
          href="/challans?filter=month"
          className="card p-3 sm:p-4 bg-white border border-surface-200 shadow-xs hover:border-primary-400 transition-colors block"
          title={`View this month (${stats.thisMonthName || 'Current'}) challans`}
        >
          <div className="text-[10px] sm:text-xs font-semibold text-surface-500 uppercase tracking-wider truncate">
            {isEmp ? `This Month Sales (${stats.thisMonthName ? stats.thisMonthName.slice(0, 3) : 'Nov'})` : `This Month (${stats.thisMonthName ? stats.thisMonthName.slice(0, 3) : 'Nov'})`}
          </div>
          <div className="text-lg sm:text-2xl font-black text-primary-600 mt-1 truncate">
            {isEmp ? formatCurrency(employeeMonthSales) : stats.challansThisMonth}
          </div>
          {isEmp && (
            <div className="text-[10px] text-surface-500 font-medium mt-0.5">
              {stats.challansThisMonth} challan{stats.challansThisMonth === 1 ? '' : 's'}
            </div>
          )}
        </Link>

        <Link
          href={isEmp ? "/challans" : "/challans?filter=previous_month"}
          className="card p-3 sm:p-4 bg-blue-50/40 border border-blue-200 shadow-xs hover:border-blue-400 transition-colors block"
          title={isEmp ? "View all my challans" : `View previous month (${stats.lastMonthName || 'October'}) challans`}
        >
          <div className="text-[10px] sm:text-xs font-bold text-blue-800 uppercase tracking-wider truncate flex items-center justify-between">
            <span>{isEmp ? "My Challans" : `Last Month (${stats.lastMonthName ? stats.lastMonthName.slice(0, 3) : 'Oct'})`}</span>
            <span className="text-[9px] bg-blue-100 text-blue-700 px-1 py-0.2 rounded font-bold">{isEmp ? "Active" : "Prev"}</span>
          </div>
          <div className="text-xl sm:text-3xl font-extrabold text-blue-700 mt-1">
            {isEmp ? stats.totalChallans : (stats.challansLastMonth ?? 0)}
          </div>
          {isEmp && (
            <div className="text-[10px] text-blue-700 font-medium mt-0.5">
              Total created
            </div>
          )}
        </Link>
      </div>

      {/* Employee Personal Sales Summary */}
      {isEmp && (
        <div className="card p-4 bg-gradient-to-r from-emerald-50/70 via-white to-primary-50/50 border border-emerald-200/80 shadow-2xs space-y-3">
          <div className="flex items-center justify-between pb-2 border-b border-surface-100">
            <div className="flex items-center gap-2">
              <div className="p-1.5 bg-emerald-600 text-white rounded-lg shadow-xs">
                <TrendingUp size={16} />
              </div>
              <div>
                <h2 className="text-sm font-black text-zinc-900 tracking-tight flex items-center gap-2">
                  <span>My Sales Performance</span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300">
                    {currentUser?.name || currentUser?.username}
                  </span>
                </h2>
                <span className="text-[10px] text-zinc-500">Live total of all delivery challans created by you</span>
              </div>
            </div>
            <Link
              href="/challans"
              className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 flex items-center gap-1"
            >
              <span>View My Challans</span>
              <ArrowRight size={13} />
            </Link>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="bg-white p-3.5 rounded-xl border border-emerald-200/90 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-zinc-500 font-bold uppercase tracking-wider">Total Sales (All Time)</span>
                <span className="text-[9px] bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded-md font-bold">
                  {accessibleChallans.length} Challans
                </span>
              </div>
              <p className="text-xl sm:text-2xl font-black text-emerald-700 mt-1.5">
                {formatCurrency(employeeTotalSales)}
              </p>
              <span className="text-[10px] text-zinc-500">Sum of all challans generated by you</span>
            </div>

            <div className="bg-white p-3.5 rounded-xl border border-surface-200 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-zinc-500 font-bold uppercase tracking-wider">This Month Sales</span>
                <span className="text-[9px] bg-primary-100 text-primary-800 px-1.5 py-0.5 rounded-md font-bold">
                  {stats.challansThisMonth} Challans
                </span>
              </div>
              <p className="text-xl sm:text-2xl font-black text-zinc-900 mt-1.5">
                {formatCurrency(employeeMonthSales)}
              </p>
              <span className="text-[10px] text-zinc-500">Current calendar month billings</span>
            </div>

            <div className="bg-white p-3.5 rounded-xl border border-surface-200 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-zinc-500 font-bold uppercase tracking-wider">Today's Sales</span>
                <span className="text-[9px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded-md font-bold">
                  {stats.challansToday} Challans
                </span>
              </div>
              <p className="text-xl sm:text-2xl font-black text-zinc-900 mt-1.5">
                {formatCurrency(todaySales)}
              </p>
              <span className="text-[10px] text-zinc-500">Dispatches recorded today</span>
            </div>
          </div>
        </div>
      )}

      {/* Showhouse ERP Financial & Accounting Overview (Admin & Accountant Only) */}
      {!isEmp && (
        <div className="card p-4 bg-white border border-surface-200 shadow-2xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-surface-100">
            <div className="flex items-center gap-2">
              <div className="p-1.5 bg-amber-500/10 text-amber-600 rounded-lg">
                <WalletCards size={16} />
              </div>
              <div>
                <h2 className="text-sm font-black text-zinc-900 tracking-tight">
                  Financial & Accounting Control
                </h2>
                <span className="text-[10px] text-zinc-500">Live ledger balances, sales filter, billing &amp; credit limits</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(['today', 'week', 'month', 'year', 'all'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setSalesPeriod(p)}
                  className={cn(
                    'px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wide border transition-colors cursor-pointer',
                    salesPeriod === p
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-surface-50 text-surface-600 border-surface-200 hover:bg-surface-100'
                  )}
                >
                  {p === 'today' ? 'Day' : p === 'week' ? 'Week' : p === 'month' ? 'Month' : p === 'year' ? 'Year' : 'All'}
                </button>
              ))}
              <select
                value={selectedSalesMonth}
                onChange={(e) => {
                  setSelectedSalesMonth(e.target.value);
                  setSalesPeriod('month');
                }}
                className={cn(
                  'input text-[10px] font-bold h-6 px-1.5 py-0 border bg-white cursor-pointer',
                  salesPeriod === 'month' ? 'border-emerald-500 text-emerald-800 bg-emerald-50/40' : 'border-surface-200 text-surface-700'
                )}
                title="Select month to view that month's total sales"
              >
                {availableSalesMonths.map((ym) => (
                  <option key={ym} value={ym}>
                    {formatMonthLabel(ym)}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={customSalesDate}
                onChange={(e) => {
                  setCustomSalesDate(e.target.value);
                  setSalesPeriod('custom');
                }}
                className="input text-[10px] font-mono h-6 px-1.5 py-0 border-surface-200 bg-white w-[112px]"
                title="Filter sales for a specific date"
              />
              <Link
                href="/ledger"
                className="text-[11px] font-bold text-primary-600 hover:text-primary-700 flex items-center gap-1 ml-1"
              >
                <span>Party Ledger</span>
                <ArrowRight size={13} />
              </Link>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
            <Link
              href={
                salesPeriod === 'today'
                  ? '/challans?filter=today'
                  : salesPeriod === 'month'
                  ? `/challans?month=${encodeURIComponent(selectedSalesMonth)}`
                  : '/challans'
              }
              className="bg-emerald-50/70 p-3 rounded-xl border border-emerald-200 hover:bg-emerald-50 transition-colors block"
            >
              <span className="text-[10px] text-emerald-800 font-bold uppercase block">
                {periodSalesStats[salesPeriod].label} Sales
              </span>
              <p className="text-lg font-black text-emerald-700 mt-1">
                {formatCurrency(periodSalesStats[salesPeriod].amount)}
              </p>
              <span className="text-[10px] text-emerald-700 font-medium">
                {periodSalesStats[salesPeriod].count} challan{periodSalesStats[salesPeriod].count === 1 ? '' : 's'}
              </span>
            </Link>

            <div className="bg-surface-50 p-3 rounded-xl border border-surface-200">
              <span className="text-[10px] text-zinc-500 font-semibold uppercase block">
                Billed ({formatMonthLabel(activeControlMonth, true)})
              </span>
              <p className="text-lg font-black text-zinc-900 mt-1">{formatCurrency(monthBilledAmount)}</p>
              <span className="text-[10px] text-zinc-400">Total invoice value</span>
            </div>

            <Link
              href={`/payments?month=${encodeURIComponent(activeControlMonth)}`}
              className="bg-emerald-50/50 p-3 rounded-xl border border-emerald-200/60 hover:bg-emerald-50 transition-colors block"
              title="View full monthly collection & advance breakdown"
            >
              <span className="text-[10px] text-emerald-800 font-semibold uppercase block">
                Collections ({formatMonthLabel(activeControlMonth, true)})
              </span>
              <p className="text-lg font-black text-emerald-600 mt-1">{formatCurrency(activeMonthCollections)}</p>
              <span className="text-[10px] text-emerald-700 block truncate">
                {activeMonthAdvances > 0
                  ? `Incl. ${formatCurrency(activeMonthAdvances)} Advance • View details →`
                  : 'UPI, Bank, Cash, Cheque, Advance →'}
              </span>
            </Link>

            <div className="bg-surface-50 p-3 rounded-xl border border-surface-200">
              <span className="text-[10px] text-zinc-500 font-semibold uppercase block">Gross Receivables</span>
              <p className="text-lg font-black text-zinc-900 mt-1">{formatCurrency(accountingStats.totalOutstanding)}</p>
              <span className="text-[10px] text-zinc-400">Net outstanding balance</span>
            </div>

            <Link
              href="/ledger?tab=credit"
              className="bg-red-50/50 p-3 rounded-xl border border-red-200/60 hover:bg-red-50 transition-colors block"
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-red-800 font-bold uppercase">Overdue (&gt;45 Days)</span>
                <AlertTriangle size={13} className="text-red-600" />
              </div>
              <p className="text-lg font-black text-red-600 mt-1">{accountingStats.overdueCount} parties</p>
              <span className="text-[10px] text-red-700 font-semibold">
                {accountingStats.blockedCount} dispatch blocked →
              </span>
            </Link>
          </div>
        </div>
      )}

      {/* Fast Navigation Shortcuts */}
      {isEmp ? (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <Link
            href="/challans/new"
            className="p-2.5 rounded-lg border border-primary-200 bg-primary-50/60 hover:bg-primary-100/70 transition-colors flex items-center gap-2"
          >
            <div className="w-8 h-8 rounded-md bg-primary-500 text-white flex items-center justify-center shrink-0">
              <Plus size={16} />
            </div>
            <div className="truncate">
              <span className="font-bold text-xs text-primary-900 block leading-tight">New Challan</span>
              <span className="text-[10px] text-primary-700">Quick dispatch</span>
            </div>
          </Link>

          <Link
            href="/challans"
            className="p-2.5 rounded-lg border border-surface-200 bg-white hover:bg-surface-50 transition-colors flex items-center gap-2"
          >
            <div className="w-8 h-8 rounded-md bg-surface-100 text-surface-700 flex items-center justify-center shrink-0">
              <FileText size={16} />
            </div>
            <div className="truncate">
              <span className="font-bold text-xs text-surface-900 block leading-tight">All Challans</span>
              <span className="text-[10px] text-surface-400">My dispatches</span>
            </div>
          </Link>

          <Link
            href="/bills"
            className="p-2.5 rounded-lg border border-surface-200 bg-white hover:bg-surface-50 transition-colors flex items-center gap-2"
          >
            <div className="w-8 h-8 rounded-md bg-surface-100 text-surface-700 flex items-center justify-center shrink-0">
              <Receipt size={16} />
            </div>
            <div className="truncate">
              <span className="font-bold text-xs text-surface-900 block leading-tight">Delivery Bills</span>
              <span className="text-[10px] text-surface-400">Billed memos</span>
            </div>
          </Link>

          <Link
            href="/customers"
            className="p-2.5 rounded-lg border border-surface-200 bg-white hover:bg-surface-50 transition-colors flex items-center gap-2"
          >
            <div className="w-8 h-8 rounded-md bg-surface-100 text-surface-700 flex items-center justify-center shrink-0">
              <Users size={16} />
            </div>
            <div className="truncate">
              <span className="font-bold text-xs text-surface-900 block leading-tight">Customers</span>
              <span className="text-[10px] text-surface-400">Directory</span>
            </div>
          </Link>

          <Link
            href="/products"
            className="p-2.5 rounded-lg border border-surface-200 bg-white hover:bg-surface-50 transition-colors flex items-center gap-2"
          >
            <div className="w-8 h-8 rounded-md bg-surface-100 text-surface-700 flex items-center justify-center shrink-0">
              <Package size={16} />
            </div>
            <div className="truncate">
              <span className="font-bold text-xs text-surface-900 block leading-tight">Products</span>
              <span className="text-[10px] text-surface-400">Catalog items</span>
            </div>
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
          <Link
            href="/challans/new"
            className="p-2.5 rounded-lg border border-primary-200 bg-primary-50/60 hover:bg-primary-100/70 transition-colors flex items-center gap-2"
          >
            <div className="w-8 h-8 rounded-md bg-primary-500 text-white flex items-center justify-center shrink-0">
              <Plus size={16} />
            </div>
            <div className="truncate">
              <span className="font-bold text-xs text-primary-900 block leading-tight">New Challan</span>
              <span className="text-[10px] text-primary-700">Quick dispatch</span>
            </div>
          </Link>

          <Link
            href="/payments"
            className="p-2.5 rounded-lg border border-emerald-200 bg-emerald-50/60 hover:bg-emerald-100/70 transition-colors flex items-center gap-2"
          >
            <div className="w-8 h-8 rounded-md bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <WalletCards size={16} />
            </div>
            <div className="truncate">
              <span className="font-bold text-xs text-emerald-900 block leading-tight">Collections</span>
              <span className="text-[10px] text-emerald-700">Advances &amp; receipts</span>
            </div>
          </Link>

          <Link
            href="/returns"
            className="p-2.5 rounded-lg border border-amber-200 bg-amber-50/60 hover:bg-amber-100/70 transition-colors flex items-center gap-2"
          >
            <div className="w-8 h-8 rounded-md bg-amber-600 text-white flex items-center justify-center shrink-0">
              <RotateCcw size={16} />
            </div>
            <div className="truncate">
              <span className="font-bold text-xs text-amber-900 block leading-tight">Goods Return</span>
              <span className="text-[10px] text-amber-700">Credit memo</span>
            </div>
          </Link>

          <Link
            href="/ledger"
            className="p-2.5 rounded-lg border border-surface-200 bg-white hover:bg-surface-50 transition-colors flex items-center gap-2"
          >
            <div className="w-8 h-8 rounded-md bg-surface-100 text-surface-700 flex items-center justify-center shrink-0">
              <BookOpen size={16} />
            </div>
            <div className="truncate">
              <span className="font-bold text-xs text-surface-900 block leading-tight">Party Ledger</span>
              <span className="text-[10px] text-surface-400">Tally statement</span>
            </div>
          </Link>

          <Link
            href="/ledger?tab=sites"
            className="p-2.5 rounded-lg border border-surface-200 bg-white hover:bg-surface-50 transition-colors flex items-center gap-2"
          >
            <div className="w-8 h-8 rounded-md bg-surface-100 text-surface-700 flex items-center justify-center shrink-0">
              <Building2 size={16} />
            </div>
            <div className="truncate">
              <span className="font-bold text-xs text-surface-900 block leading-tight">Site Ledger</span>
              <span className="text-[10px] text-surface-400">Plus / Minus (+/-)</span>
            </div>
          </Link>

          <Link
            href="/ledger?tab=tally"
            className="p-2.5 rounded-lg border border-zinc-300 bg-zinc-900 text-white hover:bg-zinc-800 transition-colors flex items-center gap-2"
          >
            <div className="w-8 h-8 rounded-md bg-amber-500 text-zinc-950 flex items-center justify-center shrink-0 font-black text-xs">
              XML
            </div>
            <div className="truncate">
              <span className="font-bold text-xs text-white block leading-tight">Tally Sync</span>
              <span className="text-[10px] text-zinc-400">Admin prime push</span>
            </div>
          </Link>
        </div>
      )}

      {/* Recent Challans Card */}
      <div className="card p-3 sm:p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileText size={16} className="text-primary-600" />
            <h2 className="text-sm font-bold text-surface-900">Recent Delivery Challans</h2>
          </div>

          <Link
            href="/challans"
            className="text-xs font-semibold text-primary-600 hover:text-primary-700 flex items-center gap-1"
          >
            <span>View All</span>
            <ArrowRight size={13} />
          </Link>
        </div>

        {/* Quick Search inside Dashboard */}
        <div className="relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-surface-400 pointer-events-none" />
          <input
            type="text"
            placeholder="Quick search recent challans..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="input pl-9 text-xs py-2 w-full"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-surface-400 hover:text-surface-600 p-1"
            >
              <X size={13} />
            </button>
          )}
        </div>

        {/* Recent Challans Mobile Cards */}
        <div className="md:hidden space-y-2">
          {recentChallans.length === 0 ? (
            <div className="py-6 text-center text-xs text-surface-400">No recent challans found</div>
          ) : (
            recentChallans.map((c) => (
              <Link
                key={c.id}
                href={`/challans/${c.id}`}
                className="p-2.5 rounded-lg border border-surface-200 bg-surface-50/50 hover:bg-white block transition-colors shadow-2xs"
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-mono font-bold text-xs text-primary-600">{c.challan_number}</span>
                  <StatusBadge status={c.status} />
                </div>
                <div className="font-semibold text-xs text-surface-900 truncate">{c.customer_name}</div>
                <div className="flex items-center justify-between text-[11px] text-surface-500 mt-1 pt-1 border-t border-surface-100">
                  <span>{formatDateIndian(c.challan_date)}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-surface-800">{c.total_quantity} sheets</span>
                    {c.total_amount && c.total_amount > 0 ? (
                      <span className="font-mono text-primary-700 font-bold bg-primary-50 px-1 rounded text-[10px]">
                        ₹{c.total_amount.toLocaleString('en-IN')}
                      </span>
                    ) : null}
                  </div>
                </div>
              </Link>
            ))
          )}
        </div>

        {/* Desktop Table View */}
        <div className="hidden md:block overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Challan No.</th>
                <th>Date</th>
                <th>Customer</th>
                <th className="text-right">Qty</th>
                <th className="text-right">Total Amount</th>
                <th>Status</th>
                <th className="text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-100">
              {recentChallans.length === 0 ? (
                <tr>
                  <td colSpan={7} className="text-center py-6 text-xs text-surface-400">
                    No challans recorded yet
                  </td>
                </tr>
              ) : (
                recentChallans.map((c) => (
                  <tr key={c.id} className="hover:bg-surface-50 transition-colors">
                    <td>
                      <Link href={`/challans/${c.id}`} className="font-mono font-bold text-xs text-primary-600 hover:underline">
                        {c.challan_number}
                      </Link>
                    </td>
                    <td className="text-xs text-surface-600">{formatDateIndian(c.challan_date)}</td>
                    <td className="text-xs font-semibold text-surface-900">{c.customer_name}</td>
                    <td className="text-xs text-right font-bold text-surface-900">{c.total_quantity}</td>
                    <td className="text-xs text-right font-mono font-bold text-surface-900">
                      {c.total_amount && c.total_amount > 0 ? `₹${c.total_amount.toLocaleString('en-IN')}` : '—'}
                    </td>
                    <td>
                      <StatusBadge status={c.status} />
                    </td>
                    <td className="text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1">
                        <Link
                          href={`/challans/${c.id}`}
                          className="p-1 text-surface-500 hover:text-primary-600 rounded"
                          title="View"
                        >
                          <Eye size={15} />
                        </Link>
                        <button
                          onClick={(e) => handlePrint(c, e)}
                          className="p-1 text-surface-500 hover:text-primary-600 rounded"
                          title="Print"
                        >
                          <Printer size={15} />
                        </button>
                        {(() => {
                          const phone = resolveCustomerPhone(c, customers, liveChallans);
                          return (
                            <button
                              onClick={(e) => handleWhatsApp(c, e)}
                              className={cn(
                                'p-1 rounded transition-colors',
                                phone
                                  ? 'text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50'
                                  : 'text-amber-600 hover:text-amber-700 hover:bg-amber-50'
                              )}
                              title={phone ? `WhatsApp (${phone})` : 'Enter Phone & Share WhatsApp'}
                            >
                              <Send size={15} />
                            </button>
                          );
                        })()}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
