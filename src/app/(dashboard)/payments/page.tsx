'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import {
  WalletCards,
  Plus,
  Search,
  Filter,
  CheckCircle2,
  AlertCircle,
  FileText,
  Calendar,
  Building2,
  Printer,
  X,
  CreditCard,
  ArrowUpRight,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { PaymentRecord, Customer, CustomerSite, Challan, PaymentMode } from '@/types';
import { getClientAuthToken, getCurrentUser, canManageAccounting } from '@/lib/auth';
import { formatCurrency, formatDate } from '@/lib/utils';

interface UnifiedCollectionRecord {
  id: string;
  receipt_number: string;
  payment_date: string;
  customer_id: string;
  customer_name: string;
  site_id?: string | null;
  site_name?: string | null;
  challan_id?: string | null;
  challan_number?: string | null;
  amount: number;
  payment_mode: string;
  mode_label: string;
  reference_no?: string | null;
  notes?: string | null;
  source: 'payment' | 'challan_advance' | 'ledger_entry';
  is_advance: boolean;
  created_by?: string;
  created_at?: string;
}

export default function PaymentsPage() {
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [collections, setCollections] = useState<UnifiedCollectionRecord[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [sites, setSites] = useState<CustomerSite[]>([]);
  const [challans, setChallans] = useState<Challan[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [filterCustomer, setFilterCustomer] = useState('all');
  const [filterMode, setFilterMode] = useState('all');
  const [viewTab, setViewTab] = useState<'entries' | 'by_party'>('entries');
  const [filterMonth, setFilterMonth] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const m = new URLSearchParams(window.location.search).get('month');
      if (m && /^\d{4}-\d{2}$/.test(m)) return m;
    }
    return 'all';
  });

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [customerId, setCustomerId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [challanId, setChallanId] = useState('');
  const [amount, setAmount] = useState('');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('upi');
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [referenceNo, setReferenceNo] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  // Selected receipt for printing/viewing & delete confirmation
  const [viewPayment, setViewPayment] = useState<PaymentRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PaymentRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const currentUser = getCurrentUser();
  const canAddPayment = canManageAccounting();
  const canDeletePayment = currentUser?.role !== 'employee';

  const PAYMENTS_CACHE_KEY = `showhouse_payments_cache_v1_${currentUser?.username || 'default'}`;

  const fetchInitialData = async (forceFresh = false) => {
    // 1. Instant zero-latency paint from localStorage cache on first open
    if (!forceFresh && typeof window !== 'undefined') {
      try {
        const cachedRaw = localStorage.getItem(PAYMENTS_CACHE_KEY);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          if (Array.isArray(parsed?.collections) && parsed.collections.length > 0) {
            if (Array.isArray(parsed.payments)) setPayments(parsed.payments);
            setCollections(parsed.collections);
            setLoading(false);
          }
        }
      } catch {}
    }

    try {
      const token = getClientAuthToken();
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

      // Fetch primary collections/payments fast WITHOUT blocking UI on /api/customers, /api/sites, or 840-challan /api/challans
      const resPay = await fetch(
        `/api/payments?includeCollections=true${forceFresh ? '&fresh=true' : ''}`,
        { headers, cache: 'no-store', signal: AbortSignal.timeout(20000) }
      );

      if (resPay.ok) {
        const d = await resPay.json();
        const rawPays: PaymentRecord[] = d.payments || [];
        const resolvedCollections: UnifiedCollectionRecord[] = Array.isArray(d.collections)
          ? d.collections
          : rawPays.map((p) => ({
              id: p.id,
              receipt_number: p.receipt_number,
              payment_date: p.payment_date,
              customer_id: p.customer_id,
              customer_name: p.customer_name,
              site_id: p.site_id,
              site_name: p.site_name,
              challan_id: p.challan_id,
              challan_number: p.challan_number,
              amount: Number(p.amount) || 0,
              payment_mode: p.payment_mode,
              mode_label: String(p.payment_mode || 'RECEIPT').replace(/_/g, ' ').toUpperCase(),
              reference_no: p.reference_no,
              notes: p.notes,
              source: 'payment',
              is_advance: Boolean((p as any).is_advance || String(p.payment_mode) === 'advance' || /advance/i.test(p.notes || '')),
              created_by: p.created_by,
              created_at: p.created_at,
            }));

        setPayments(rawPays);
        setCollections(resolvedCollections);
        try {
          localStorage.setItem(
            PAYMENTS_CACHE_KEY,
            JSON.stringify({ payments: rawPays, collections: resolvedCollections, ts: Date.now() })
          );
        } catch {}
      }
      setLoading(false);

      // Load customers & sites in the background for Record Payment modal & filters (never block list render)
      Promise.all([
        fetch('/api/customers', { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('/api/sites', { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]).then(([cData, sData]) => {
        if (cData?.customers) setCustomers(cData.customers);
        if (sData?.sites) setSites(sData.sites);
      });
    } catch (err) {
      console.error('Failed to load payments data:', err);
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchInitialData(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Lazy-fetch only the selected customer's challans when opening Record Payment modal
  useEffect(() => {
    if (!isModalOpen || !customerId) return;
    const token = getClientAuthToken();
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    fetch(`/api/challans?customerId=${encodeURIComponent(customerId)}`, { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.challans) setChallans(d.challans);
      })
      .catch(() => {});
  }, [isModalOpen, customerId]);

  // Filtered sites based on customer selection in modal
  const customerSites = useMemo(() => {
    if (!customerId) return [];
    return sites.filter((s) => s.customer_id === customerId);
  }, [sites, customerId]);

  // Filtered challans based on customer selection in modal
  const customerChallans = useMemo(() => {
    if (!customerId) return [];
    return challans.filter((c) => c.customer_id === customerId && c.status !== 'cancelled');
  }, [challans, customerId]);

  const selectedCustomerObj = useMemo(() => {
    return customers.find((c) => c.id === customerId) || null;
  }, [customers, customerId]);

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomerObj) {
      setSubmitError('Please select a customer');
      return;
    }
    const numAmt = Number(amount);
    if (!numAmt || numAmt <= 0) {
      setSubmitError('Please enter a valid positive payment amount');
      return;
    }

    try {
      setSubmitting(true);
      setSubmitError('');
      const token = getClientAuthToken();

      const selectedSiteObj = sites.find((s) => s.id === siteId);
      const selectedChallanObj = challans.find((c) => c.id === challanId);

      const payload = {
        customer_id: selectedCustomerObj.id,
        customer_name: selectedCustomerObj.name,
        site_id: selectedSiteObj?.id || undefined,
        site_name: selectedSiteObj?.name || undefined,
        challan_id: selectedChallanObj?.id || undefined,
        challan_number: selectedChallanObj?.challan_number || undefined,
        amount: numAmt,
        payment_mode: paymentMode,
        payment_date: paymentDate,
        reference_no: referenceNo.trim() || undefined,
        notes: notes.trim() || undefined,
      };

      const res = await fetch('/api/payments', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setSubmitError(data.error || 'Failed to record payment');
        return;
      }

      setIsModalOpen(false);
      setCustomerId('');
      setSiteId('');
      setChallanId('');
      setAmount('');
      setReferenceNo('');
      setNotes('');
      await fetchInitialData(true);

      // Show receipt view modal immediately for the new payment
      if (data.payment) {
        setViewPayment(data.payment);
      }
    } catch (err: any) {
      setSubmitError(err.message || 'Error communicating with server');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeletePayment = async () => {
    if (!deleteTarget || deleting) return;
    try {
      setDeleting(true);
      const token = getClientAuthToken();
      const res = await fetch(`/api/payments?id=${encodeURIComponent(deleteTarget.id)}`, {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.success) {
        alert(d.error || 'Failed to delete payment receipt');
        return;
      }
      setDeleteTarget(null);
      await fetchInitialData(true);
    } catch (err: any) {
      alert(err.message || 'Network error deleting payment receipt');
    } finally {
      setDeleting(false);
    }
  };

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    const curYm = new Date().toISOString().slice(0, 7);
    set.add(curYm);
    if (filterMonth !== 'all') set.add(filterMonth);
    collections.forEach((c) => {
      const ym = (c.payment_date || c.created_at || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(ym)) set.add(ym);
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [collections, filterMonth]);

  const formatMonthOpt = (ym: string) => {
    const [y, m] = ym.split('-').map(Number);
    if (!y || !m) return ym;
    return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
  };

  // Filtered Collections (Payments + Challan Advances + Quotation Advances + Ledger Receipts)
  const filteredCollections = useMemo(() => {
    return collections.filter((p) => {
      const q = searchTerm.toLowerCase();
      const matchesSearch =
        !q ||
        (p.receipt_number || '').toLowerCase().includes(q) ||
        (p.customer_name || '').toLowerCase().includes(q) ||
        (p.reference_no && p.reference_no.toLowerCase().includes(q)) ||
        (p.notes && p.notes.toLowerCase().includes(q)) ||
        (p.challan_number && p.challan_number.toLowerCase().includes(q));

      const matchesCustomer = filterCustomer === 'all' || p.customer_name === filterCustomer;
      const matchesMonth =
        filterMonth === 'all' ||
        (p.payment_date || p.created_at || '').slice(0, 7) === filterMonth;
      const matchesMode =
        filterMode === 'all'
          ? true
          : filterMode === 'advance_only'
          ? Boolean(p.is_advance || p.payment_mode === 'advance')
          : filterMode === 'ledger_entry'
          ? p.source === 'ledger_entry'
          : p.payment_mode === filterMode;

      return matchesSearch && matchesCustomer && matchesMonth && matchesMode;
    });
  }, [collections, searchTerm, filterCustomer, filterMonth, filterMode]);

  // Overall KPI metrics (including Advances & Ledger Receipts)
  const totalCollected = useMemo(() => {
    return Math.round(collections.reduce((acc, p) => acc + (Number(p.amount) || 0), 0) * 100) / 100;
  }, [collections]);

  const activeSummaryMonth = filterMonth !== 'all' ? filterMonth : new Date().toISOString().substring(0, 7);

  const monthStats = useMemo(() => {
    const list = collections.filter((p) =>
      (p.payment_date || p.created_at || '').slice(0, 7) === activeSummaryMonth
    );
    const total = Math.round(list.reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100) / 100;
    const advList = list.filter((p) => p.is_advance || p.payment_mode === 'advance');
    const advTotal = Math.round(advList.reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100) / 100;
    return {
      total,
      count: list.length,
      advTotal,
      advCount: advList.length,
      recTotal: Math.round((total - advTotal) * 100) / 100,
      recCount: list.length - advList.length,
    };
  }, [collections, activeSummaryMonth]);

  const filteredSum = useMemo(() => {
    return Math.round(filteredCollections.reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100) / 100;
  }, [filteredCollections]);

  const modeBreakdown = useMemo(() => {
    const scope = collections.filter((p) =>
      filterMonth === 'all' ? true : (p.payment_date || p.created_at || '').slice(0, 7) === filterMonth
    );
    const sums = {
      advance: { amt: 0, count: 0 },
      upi: { amt: 0, count: 0 },
      bank_transfer: { amt: 0, count: 0 },
      cash: { amt: 0, count: 0 },
      cheque: { amt: 0, count: 0 },
    };
    scope.forEach((p) => {
      const a = Number(p.amount) || 0;
      if (p.is_advance || p.payment_mode === 'advance') {
        sums.advance.amt += a;
        sums.advance.count += 1;
      } else if (p.payment_mode === 'upi') {
        sums.upi.amt += a;
        sums.upi.count += 1;
      } else if (p.payment_mode === 'bank_transfer') {
        sums.bank_transfer.amt += a;
        sums.bank_transfer.count += 1;
      } else if (p.payment_mode === 'cash') {
        sums.cash.amt += a;
        sums.cash.count += 1;
      } else if (p.payment_mode === 'cheque') {
        sums.cheque.amt += a;
        sums.cheque.count += 1;
      }
    });
    return sums;
  }, [collections, filterMonth]);

  const partyWiseCollections = useMemo(() => {
    const map = new Map<
      string,
      {
        customer_id: string;
        customer_name: string;
        total: number;
        advanceTotal: number;
        receiptTotal: number;
        count: number;
        lastDate: string;
        modes: Set<string>;
        challans: Set<string>;
      }
    >();
    filteredCollections.forEach((p) => {
      const key = (p.customer_name || p.customer_id || 'Party').trim();
      const existing = map.get(key) || {
        customer_id: p.customer_id || '',
        customer_name: p.customer_name || 'Party',
        total: 0,
        advanceTotal: 0,
        receiptTotal: 0,
        count: 0,
        lastDate: '',
        modes: new Set<string>(),
        challans: new Set<string>(),
      };
      const amt = Number(p.amount) || 0;
      existing.total = Math.round((existing.total + amt) * 100) / 100;
      if (p.is_advance || p.payment_mode === 'advance') {
        existing.advanceTotal = Math.round((existing.advanceTotal + amt) * 100) / 100;
      } else {
        existing.receiptTotal = Math.round((existing.receiptTotal + amt) * 100) / 100;
      }
      existing.count += 1;
      const d = p.payment_date || (p.created_at || '').slice(0, 10);
      if (d && d > existing.lastDate) existing.lastDate = d;
      if (p.mode_label) existing.modes.add(p.mode_label);
      if (p.challan_number) existing.challans.add(p.challan_number);
      map.set(key, existing);
    });
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [filteredCollections]);

  const uniqueCustomers = useMemo(() => {
    return Array.from(new Set(collections.map((p) => p.customer_name).filter(Boolean))).sort();
  }, [collections]);

  const paymentMapById = useMemo(() => {
    const map = new Map<string, PaymentRecord>();
    payments.forEach((p) => {
      if (p?.id) map.set(p.id, p);
    });
    return map;
  }, [payments]);

  const getModeBadgeClass = (mode: string) => {
    switch (mode) {
      case 'advance':
        return 'bg-teal-50 text-teal-800 border-teal-300';
      case 'upi':
        return 'bg-purple-50 text-purple-700 border-purple-200';
      case 'bank_transfer':
        return 'bg-blue-50 text-blue-700 border-blue-200';
      case 'cheque':
        return 'bg-amber-50 text-amber-700 border-amber-200';
      case 'cash':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      default:
        return 'bg-zinc-50 text-zinc-700 border-zinc-200';
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-emerald-500/10 text-emerald-600 rounded-lg">
              <WalletCards className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-black tracking-tight text-zinc-900">
                Payment Collections & Receipts
              </h1>
              <p className="text-xs text-zinc-500 font-medium">
                Record party payments, generate official receipts, and credit site ledgers in real-time
              </p>
            </div>
          </div>
        </div>

        {canAddPayment && (
          <button
            onClick={() => {
              setIsModalOpen(true);
              setSubmitError('');
            }}
            className="btn-primary flex items-center justify-center gap-2 py-2.5 px-4 text-xs font-semibold shadow-xs"
          >
            <Plus className="w-4 h-4" />
            <span>Record Payment Received</span>
          </button>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-surface-200 rounded-xl p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-500 uppercase tracking-wider">
              {filterMonth !== 'all' || filterCustomer !== 'all' || filterMode !== 'all' || searchTerm
                ? 'Filtered Collections'
                : 'Total Collections (All Time)'}
            </span>
            <div className="p-1.5 bg-emerald-50 rounded-md text-emerald-600">
              <CheckCircle2 size={16} />
            </div>
          </div>
          <p className="text-2xl font-black text-emerald-600 mt-2">
            {formatCurrency(
              filterMonth !== 'all' || filterCustomer !== 'all' || filterMode !== 'all' || searchTerm
                ? filteredSum
                : totalCollected
            )}
          </p>
          <p className="text-[11px] text-zinc-500 mt-0.5">
            Across {filteredCollections.length} entries (Receipts + Advances)
          </p>
        </div>

        <div className="bg-white border border-surface-200 rounded-xl p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-500 uppercase tracking-wider">
              {formatMonthOpt(activeSummaryMonth)} Collection
            </span>
            <div className="p-1.5 bg-primary-50 rounded-md text-primary-600">
              <Calendar size={16} />
            </div>
          </div>
          <p className="text-2xl font-black text-zinc-900 mt-2">
            {formatCurrency(monthStats.total)}
          </p>
          <p className="text-[11px] text-teal-700 font-semibold mt-0.5">
            {monthStats.advTotal > 0
              ? `Incl. ${formatCurrency(monthStats.advTotal)} Advance (${monthStats.advCount}) + ${formatCurrency(monthStats.recTotal)} Receipts (${monthStats.recCount})`
              : `${monthStats.count} receipt entries this month`}
          </p>
        </div>

        <div className="bg-white border border-surface-200 rounded-xl p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-500 uppercase tracking-wider">
              Quick Filter by Mode
            </span>
            <div className="p-1.5 bg-purple-50 rounded-md text-purple-600">
              <CreditCard size={16} />
            </div>
          </div>
          <div className="flex items-center flex-wrap gap-1.5 mt-3 text-xs">
            <button
              type="button"
              onClick={() => setFilterMode(filterMode === 'advance_only' ? 'all' : 'advance_only')}
              className={`px-2 py-0.5 rounded font-bold text-[11px] border cursor-pointer ${
                filterMode === 'advance_only'
                  ? 'bg-teal-600 text-white border-teal-600'
                  : 'bg-teal-50 text-teal-800 border-teal-200'
              }`}
            >
              Advance: {formatCurrency(modeBreakdown.advance.amt)} ({modeBreakdown.advance.count})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode(filterMode === 'upi' ? 'all' : 'upi')}
              className={`px-2 py-0.5 rounded font-bold text-[11px] cursor-pointer ${
                filterMode === 'upi' ? 'bg-purple-600 text-white' : 'bg-purple-50 text-purple-700'
              }`}
            >
              UPI: {formatCurrency(modeBreakdown.upi.amt)} ({modeBreakdown.upi.count})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode(filterMode === 'bank_transfer' ? 'all' : 'bank_transfer')}
              className={`px-2 py-0.5 rounded font-bold text-[11px] cursor-pointer ${
                filterMode === 'bank_transfer' ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700'
              }`}
            >
              Bank: {formatCurrency(modeBreakdown.bank_transfer.amt)} ({modeBreakdown.bank_transfer.count})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode(filterMode === 'cash' ? 'all' : 'cash')}
              className={`px-2 py-0.5 rounded font-bold text-[11px] cursor-pointer ${
                filterMode === 'cash' ? 'bg-emerald-600 text-white' : 'bg-emerald-50 text-emerald-700'
              }`}
            >
              Cash: {formatCurrency(modeBreakdown.cash.amt)} ({modeBreakdown.cash.count})
            </button>
          </div>
          <p className="text-[11px] text-zinc-400 mt-2">Click any badge to view exact justification</p>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white p-3 rounded-xl border border-surface-200 shadow-2xs flex flex-col md:flex-row gap-3 items-center justify-between">
        <div className="relative flex-1 w-full">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-surface-400" />
          <input
            type="text"
            placeholder="Search receipt #, party, justification, challan #..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-9 pr-4 py-2 bg-surface-50 border border-surface-200 rounded-lg text-xs font-medium focus:outline-none focus:border-primary-500 focus:bg-white"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
          <select
            value={filterMonth}
            onChange={(e) => setFilterMonth(e.target.value)}
            className="bg-surface-50 border border-surface-200 px-3 py-2 rounded-lg text-xs font-medium text-zinc-700 cursor-pointer"
          >
            <option value="all">All Months</option>
            {availableMonths.map((ym) => (
              <option key={ym} value={ym}>
                {formatMonthOpt(ym)}
              </option>
            ))}
          </select>

          <select
            value={filterCustomer}
            onChange={(e) => setFilterCustomer(e.target.value)}
            className="bg-surface-50 border border-surface-200 px-3 py-2 rounded-lg text-xs font-medium text-zinc-700 cursor-pointer"
          >
            <option value="all">All Parties</option>
            {uniqueCustomers.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <select
            value={filterMode}
            onChange={(e) => setFilterMode(e.target.value)}
            className="bg-surface-50 border border-surface-200 px-3 py-2 rounded-lg text-xs font-medium text-zinc-700 cursor-pointer"
          >
            <option value="all">All Modes &amp; Advances</option>
            <option value="advance_only">Advance Payments Only</option>
            <option value="upi">UPI</option>
            <option value="bank_transfer">Bank Transfer</option>
            <option value="cheque">Cheque</option>
            <option value="cash">Cash</option>
            <option value="ledger_entry">Ledger Receipts</option>
            <option value="other">Other</option>
          </select>

          {(searchTerm || filterCustomer !== 'all' || filterMode !== 'all' || filterMonth !== 'all') && (
            <button
              onClick={() => {
                setSearchTerm('');
                setFilterCustomer('all');
                setFilterMode('all');
                setFilterMonth('all');
              }}
              className="text-xs text-red-600 hover:text-red-700 font-semibold px-2 py-1"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* View Toggle: Date-wise Entries vs Party-wise Summary */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex bg-white border border-surface-200 rounded-lg p-1 shadow-2xs">
          <button
            type="button"
            onClick={() => setViewTab('entries')}
            className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer ${
              viewTab === 'entries'
                ? 'bg-primary-600 text-white shadow-2xs'
                : 'text-surface-600 hover:text-surface-900'
            }`}
          >
            All Entries ({filteredCollections.length})
          </button>
          <button
            type="button"
            onClick={() => setViewTab('by_party')}
            className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer ${
              viewTab === 'by_party'
                ? 'bg-primary-600 text-white shadow-2xs'
                : 'text-surface-600 hover:text-surface-900'
            }`}
          >
            By Party ({partyWiseCollections.length})
          </button>
        </div>

        <span className="text-xs font-semibold text-zinc-500">
          Showing Total: <b className="text-emerald-700">{formatCurrency(filteredSum)}</b>
        </span>
      </div>

      {/* Party-wise Summary View OR Detailed Entries Table */}
      {viewTab === 'by_party' ? (
        <div className="bg-white border border-surface-200 rounded-xl overflow-hidden shadow-2xs">
          <div className="overflow-x-auto scrollbar-thin">
            <table className="w-full text-left text-xs min-w-[760px]">
              <thead className="bg-surface-50 border-b border-surface-200 text-surface-600 uppercase tracking-wider font-semibold">
                <tr>
                  <th className="px-4 py-3">Customer / Party</th>
                  <th className="px-4 py-3 text-center">Entries</th>
                  <th className="px-4 py-3">Last Date</th>
                  <th className="px-4 py-3 text-right">Advance (₹)</th>
                  <th className="px-4 py-3 text-right">Receipts / Other (₹)</th>
                  <th className="px-4 py-3 text-right">Total Collected</th>
                  <th className="px-4 py-3">Payment Types &amp; Challans</th>
                  <th className="px-4 py-3 text-center">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-100">
                {partyWiseCollections.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center py-10 text-surface-400">
                      No party collections found for selected filters.
                    </td>
                  </tr>
                ) : (
                  partyWiseCollections.map((party) => (
                    <tr key={party.customer_name} className="hover:bg-surface-50/70 transition-colors">
                      <td className="px-4 py-3">
                        <Link
                          href={party.customer_id ? `/ledger?customerId=${encodeURIComponent(party.customer_id)}` : '/ledger'}
                          className="font-bold text-zinc-900 hover:text-primary-600 hover:underline"
                        >
                          {party.customer_name}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-center font-semibold text-surface-700">{party.count}</td>
                      <td className="px-4 py-3 text-surface-600 whitespace-nowrap">
                        {party.lastDate ? formatDate(party.lastDate) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-teal-700 whitespace-nowrap">
                        {party.advanceTotal > 0 ? formatCurrency(party.advanceTotal) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-zinc-700 whitespace-nowrap">
                        {party.receiptTotal > 0 ? formatCurrency(party.receiptTotal) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-black text-emerald-600 text-sm whitespace-nowrap">
                        {formatCurrency(party.total)}
                      </td>
                      <td className="px-4 py-3 text-[11px] text-surface-600">
                        <div className="flex flex-wrap gap-1">
                          {Array.from(party.modes).map((m) => (
                            <span
                              key={m}
                              className="px-1.5 py-0.5 rounded bg-surface-100 border border-surface-200 text-[10px] font-semibold"
                            >
                              {m}
                            </span>
                          ))}
                          {Array.from(party.challans).map((cn) => (
                            <span
                              key={cn}
                              className="px-1.5 py-0.5 rounded bg-primary-50 border border-primary-200 text-primary-700 font-mono text-[10px] font-semibold"
                            >
                              {cn}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <button
                          type="button"
                          onClick={() => {
                            setFilterCustomer(party.customer_name);
                            setViewTab('entries');
                          }}
                          className="px-2.5 py-1 text-xs font-semibold text-primary-700 bg-primary-50 hover:bg-primary-100 rounded-md cursor-pointer"
                        >
                          View Entries
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
      /* Payments & Advances Table */
      <div className="bg-white border border-surface-200 rounded-xl overflow-hidden shadow-2xs">
        <div className="overflow-x-auto scrollbar-thin">
          <table className="w-full text-left text-xs min-w-[820px]">
            <thead className="bg-surface-50 border-b border-surface-200 text-surface-600 uppercase tracking-wider font-semibold">
              <tr>
                <th className="px-4 py-3">Receipt / Ref #</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Customer / Party</th>
                <th className="px-4 py-3">Site / Project</th>
                <th className="px-4 py-3 text-right">Amount Received</th>
                <th className="px-4 py-3">Mode / Type</th>
                <th className="px-4 py-3">Justification / Notes</th>
                <th className="px-4 py-3">Linked Challan</th>
                <th className="px-4 py-3 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-100">
              {loading ? (
                <tr>
                  <td colSpan={9} className="text-center py-10 text-surface-400">
                    Loading collections &amp; advance justification...
                  </td>
                </tr>
              ) : filteredCollections.length === 0 ? (
                <tr>
                  <td colSpan={9} className="text-center py-12">
                    <div className="flex flex-col items-center justify-center text-zinc-400">
                      <WalletCards className="w-10 h-10 mb-2 stroke-[1.5] text-zinc-300" />
                      <p className="font-semibold text-zinc-600">No payment or advance entries found</p>
                      <p className="text-[11px] mt-0.5">Try clearing filters or click &quot;Record Payment Received&quot;.</p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredCollections.map((p) => {
                  const fullReceipt = p.source === 'payment' ? paymentMapById.get(p.id) : undefined;
                  return (
                    <tr key={p.id} className="hover:bg-surface-50/70 transition-colors">
                      <td className="px-4 py-3 font-bold text-zinc-900 whitespace-nowrap">{p.receipt_number}</td>
                      <td className="px-4 py-3 text-surface-600 whitespace-nowrap">{formatDate(p.payment_date)}</td>
                      <td className="px-4 py-3">
                        <Link
                          href={p.customer_id ? `/ledger?customerId=${encodeURIComponent(p.customer_id)}` : '/ledger'}
                          className="font-bold text-zinc-900 hover:text-primary-600 hover:underline block"
                        >
                          {p.customer_name}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-surface-600">
                        {p.site_name ? (
                          <span className="inline-flex items-center gap-1 font-medium text-zinc-700">
                            <Building2 size={12} className="text-surface-400 shrink-0" />
                            <span>{p.site_name}</span>
                          </span>
                        ) : (
                          <span className="text-surface-400 italic">Party General</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-black text-emerald-600 text-sm whitespace-nowrap">
                        {formatCurrency(p.amount)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold border ${getModeBadgeClass(
                            p.payment_mode
                          )}`}
                        >
                          {p.mode_label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[11px] text-surface-700 max-w-xs">
                        <span className="block truncate" title={p.notes || p.reference_no || ''}>
                          {p.notes || p.reference_no || '—'}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {p.challan_number && p.challan_id ? (
                          <Link
                            href={`/challans/${p.challan_id}`}
                            className="font-semibold text-primary-600 hover:underline"
                          >
                            {p.challan_number}
                          </Link>
                        ) : p.challan_number ? (
                          <span className="font-semibold text-zinc-700">{p.challan_number}</span>
                        ) : (
                          <span className="text-surface-400 text-[11px]">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        {fullReceipt ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              onClick={() => setViewPayment(fullReceipt)}
                              className="px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-md transition-colors cursor-pointer"
                            >
                              Receipt
                            </button>
                            {canDeletePayment && (
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(fullReceipt)}
                                className="p-1 text-rose-600 hover:text-rose-700 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                                title={`Delete receipt ${fullReceipt.receipt_number}`}
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>
                        ) : p.challan_id ? (
                          <Link
                            href={`/challans/${p.challan_id}`}
                            className="px-2.5 py-1 text-xs font-semibold text-teal-700 hover:text-teal-800 bg-teal-50 hover:bg-teal-100 rounded-md transition-colors inline-block"
                          >
                            Challan
                          </Link>
                        ) : (
                          <Link
                            href={p.customer_id ? `/ledger?customerId=${encodeURIComponent(p.customer_id)}` : '/ledger'}
                            className="px-2.5 py-1 text-xs font-semibold text-primary-700 hover:text-primary-800 bg-primary-50 hover:bg-primary-100 rounded-md transition-colors inline-block"
                          >
                            Ledger
                          </Link>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* Record Payment Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-surface-200">
            <div className="flex items-center justify-between pb-3 border-b border-surface-100">
              <div className="flex items-center gap-2">
                <div className="p-1.5 bg-emerald-50 text-emerald-600 rounded-lg">
                  <WalletCards className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-base text-zinc-900">Record Payment Received</h3>
                  <p className="text-[11px] text-zinc-500">Record collection and instantly credit ledger</p>
                </div>
              </div>
              <button
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 text-surface-400 hover:text-surface-700 rounded-lg hover:bg-surface-100"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleRecordPayment} className="py-4 space-y-4">
              {submitError && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-center gap-2">
                  <AlertCircle size={16} className="shrink-0" />
                  <span>{submitError}</span>
                </div>
              )}

              {/* Customer Selector */}
              <div className="space-y-1">
                <label className="text-xs font-bold text-zinc-700 flex items-center gap-1">
                  <span>Customer / Party</span>
                  <span className="text-red-500">*</span>
                </label>
                <select
                  value={customerId}
                  onChange={(e) => {
                    setCustomerId(e.target.value);
                    setSiteId('');
                    setChallanId('');
                  }}
                  className="w-full px-3 py-2 bg-surface-50 border border-surface-200 rounded-lg text-xs font-semibold focus:outline-none focus:border-primary-500"
                  required
                >
                  <option value="">-- Select Customer --</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.company_name ? `(${c.company_name})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Site Selector (Optional) */}
              {customerId && customerSites.length > 0 && (
                <div className="space-y-1">
                  <label className="text-xs font-bold text-zinc-700 flex items-center justify-between">
                    <span>Target Site / Project (Optional)</span>
                    <span className="text-[10px] text-zinc-400">Allocates to specific site ledger</span>
                  </label>
                  <select
                    value={siteId}
                    onChange={(e) => setSiteId(e.target.value)}
                    className="w-full px-3 py-2 bg-surface-50 border border-surface-200 rounded-lg text-xs font-medium focus:outline-none focus:border-primary-500"
                  >
                    <option value="">-- Party General (All Sites) --</option>
                    {customerSites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} {s.location ? `— ${s.location}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Linked Challan (Optional) */}
              {customerId && customerChallans.length > 0 && (
                <div className="space-y-1">
                  <label className="text-xs font-bold text-zinc-700 flex items-center justify-between">
                    <span>Link to Specific Challan (Optional)</span>
                    <span className="text-[10px] text-zinc-400">Direct bill settlement</span>
                  </label>
                  <select
                    value={challanId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setChallanId(nextId);
                      const chosen = customerChallans.find((c) => c.id === nextId);
                      if (chosen && Number(chosen.total_amount) > 0) {
                        const settled = Math.max(Number(chosen.paid_amount) || 0, Number(chosen.advance_payment) || 0);
                        const rem = Math.max(0, Math.round((Number(chosen.total_amount) - settled) * 100) / 100);
                        if (rem > 0) setAmount(String(rem));
                      }
                    }}
                    className="w-full px-3 py-2 bg-surface-50 border border-surface-200 rounded-lg text-xs font-medium focus:outline-none focus:border-primary-500"
                  >
                    <option value="">-- General Account Settlement --</option>
                    {customerChallans.map((c) => {
                      const tot = Number(c.total_amount) || 0;
                      const settled = Math.max(Number(c.paid_amount) || 0, Number(c.advance_payment) || 0);
                      const rem = Math.max(0, Math.round((tot - settled) * 100) / 100);
                      return (
                        <option key={c.id} value={c.id}>
                          {c.challan_number} ({formatDate(c.challan_date)}) — Bill ₹{tot.toLocaleString('en-IN')}
                          {settled > 0 ? ` | Paid/Adv ₹${settled.toLocaleString('en-IN')} | Bal ₹${rem.toLocaleString('en-IN')}` : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

              {/* Amount & Mode */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-zinc-700 flex items-center gap-1">
                    <span>Amount Received (₹)</span>
                    <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    placeholder="e.g. 50000"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="w-full px-3 py-2 bg-surface-50 border border-surface-200 rounded-lg text-xs font-bold text-emerald-600 focus:outline-none focus:border-primary-500"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-zinc-700">Payment Mode</label>
                  <select
                    value={paymentMode}
                    onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}
                    className="w-full px-3 py-2 bg-surface-50 border border-surface-200 rounded-lg text-xs font-semibold focus:outline-none focus:border-primary-500"
                  >
                    <option value="upi">UPI (GPay / PhonePe / Paytm)</option>
                    <option value="bank_transfer">Bank Transfer (NEFT / RTGS / IMPS)</option>
                    <option value="cheque">Cheque</option>
                    <option value="cash">Cash</option>
                    <option value="other">Other Adjustment</option>
                  </select>
                </div>
              </div>

              {/* Payment Date & Reference */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-zinc-700">Payment Date</label>
                  <input
                    type="date"
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    className="w-full px-3 py-2 bg-surface-50 border border-surface-200 rounded-lg text-xs font-medium focus:outline-none focus:border-primary-500"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-zinc-700">
                    Reference / UTR / Cheque #
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. UTR12389472"
                    value={referenceNo}
                    onChange={(e) => setReferenceNo(e.target.value)}
                    className="w-full px-3 py-2 bg-surface-50 border border-surface-200 rounded-lg text-xs font-mono focus:outline-none focus:border-primary-500"
                  />
                </div>
              </div>

              {/* Notes */}
              <div className="space-y-1">
                <label className="text-xs font-bold text-zinc-700">Remarks / Memo</label>
                <input
                  type="text"
                  placeholder="e.g. Advance paid against order or site clearance"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3 py-2 bg-surface-50 border border-surface-200 rounded-lg text-xs font-medium focus:outline-none focus:border-primary-500"
                />
              </div>

              <div className="pt-3 border-t border-surface-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-surface-600 hover:bg-surface-100 rounded-lg transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-primary py-2 px-5 text-xs font-bold shadow-xs disabled:opacity-50"
                >
                  {submitting ? 'Recording...' : 'Generate Receipt & Update Ledger'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Official Payment Receipt Voucher Modal */}
      {viewPayment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-surface-200">
            <div className="flex items-center justify-between pb-3 border-b border-surface-100">
              <div>
                <span className="text-[10px] text-emerald-600 font-bold uppercase tracking-wider">
                  Official Payment Receipt
                </span>
                <h3 className="font-bold text-lg text-zinc-900">{viewPayment.receipt_number}</h3>
              </div>
              <button
                onClick={() => setViewPayment(null)}
                className="p-1.5 text-surface-400 hover:text-surface-700 rounded-lg hover:bg-surface-100"
              >
                <X size={18} />
              </button>
            </div>

            <div className="py-4 space-y-4 text-xs">
              <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-4 text-center">
                <span className="text-[11px] text-emerald-800 font-semibold block uppercase">Amount Received</span>
                <p className="text-3xl font-black text-emerald-700 mt-1">
                  {formatCurrency(viewPayment.amount)}
                </p>
                <span className="inline-block mt-2 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-white text-emerald-800 border border-emerald-300">
                  {viewPayment.payment_mode.replace('_', ' ').toUpperCase()}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 bg-surface-50 p-3 rounded-xl border border-surface-200">
                <div>
                  <span className="text-zinc-400 text-[10px] uppercase font-semibold block">Customer</span>
                  <span className="font-bold text-zinc-900">{viewPayment.customer_name}</span>
                  {viewPayment.site_name && (
                    <span className="text-zinc-500 block text-[11px]">Site: {viewPayment.site_name}</span>
                  )}
                </div>
                <div>
                  <span className="text-zinc-400 text-[10px] uppercase font-semibold block">Date Received</span>
                  <span className="font-bold text-zinc-900">{formatDate(viewPayment.payment_date)}</span>
                  {viewPayment.challan_number && (
                    <span className="text-primary-600 block text-[11px] font-semibold">
                      Challan: {viewPayment.challan_number}
                    </span>
                  )}
                </div>
              </div>

              {viewPayment.reference_no && (
                <div className="bg-surface-50 p-2.5 rounded-lg border border-surface-200 flex justify-between items-center">
                  <span className="text-zinc-500 font-semibold">Transaction / Ref:</span>
                  <span className="font-mono font-bold text-zinc-900">{viewPayment.reference_no}</span>
                </div>
              )}

              {viewPayment.notes && (
                <div className="text-zinc-600 text-[11px] italic bg-zinc-50 p-2.5 rounded-lg border border-surface-100">
                  "{viewPayment.notes}"
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-surface-100 flex justify-end gap-2">
              <button
                onClick={() => window.print()}
                className="px-4 py-2 text-xs font-semibold text-zinc-700 bg-surface-100 hover:bg-surface-200 rounded-lg flex items-center gap-1.5 transition-colors"
              >
                <Printer size={14} />
                <span>Print Receipt</span>
              </button>
              <button
                onClick={() => setViewPayment(null)}
                className="btn-primary py-2 px-4 text-xs font-bold"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Delete Payment Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl border border-surface-200 space-y-4">
            <div>
              <h3 className="font-bold text-base text-zinc-900">Delete Payment Receipt?</h3>
              <p className="text-xs text-zinc-600 mt-1">
                Permanently remove <b>{deleteTarget.receipt_number}</b> ({formatCurrency(deleteTarget.amount)} •{' '}
                {deleteTarget.payment_mode.toUpperCase()}) for <b>{deleteTarget.customer_name}</b> and update ledger/challan balance?
              </p>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-surface-100">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3 py-1.5 text-xs font-semibold text-surface-600 hover:bg-surface-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDeletePayment}
                className="px-4 py-1.5 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg disabled:opacity-50 cursor-pointer"
              >
                {deleting ? 'Deleting...' : 'Yes, Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

