'use client';

import React, { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useApp } from '@/lib/context';
import {
  FileText,
  Plus,
  Search,
  Filter,
  Eye,
  Edit,
  Printer,
  Send,
  Download,
  Copy,
  X,
  Clock,
  CheckCircle2,
  Ban,
  ArrowRight,
  Receipt,
  Building2,
  UserCheck,
  ChevronDown,
  ChevronRight,
  LayoutList,
  Layers,
  Trash2,
  Truck,
  FileSpreadsheet,
  Lock,
} from 'lucide-react';
import { formatDateIndian, formatINR, cn, sortChallansByNumber } from '@/lib/utils';
import { Challan, ChallanStatus, ShareStatus } from '@/types';
import { getCurrentUser, isEmployee } from '@/lib/auth';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { downloadChallanPDF, printChallanPDF } from '@/lib/pdf';
import { ensureChallanConfirmedBeforeOutput } from '@/lib/firebase-service';
import { exportMonthSalesToExcel } from '@/lib/excel-export';
import {
  openWhatsApp,
  generateShareMessage,
  shareChallanViaWhatsApp,
  shareDeliveryConfirmationViaWhatsApp,
  resolveCustomerPhone,
} from '@/lib/whatsapp';
import { SwipeableChallanCard } from '@/components/challans/swipeable-challan-card';
import { DateFilter, DateFilterState, filterChallansByDate } from '@/components/challans/date-filter';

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

  const statusLabels: Partial<Record<ChallanStatus, string>> = {
    pending: '💾 Saved',
    approved: '✓ Signed Copy Received',
    out_for_delivery: '📦 Out for Delivery',
    delivered: '🚚 Delivered',
    partially_delivered: '🔄 Part. Delivered',
    goods_returned: '↩ Goods Returned',
    cancelled: '✕ Cancelled',
  };

  return (
    <span
      className={cn(
        'inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border gap-1',
        badgeClasses[status] || 'bg-surface-100 text-surface-600 border-surface-200'
      )}
    >
      {statusLabels[status] || status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}

export default function ChallansPage() {
  const router = useRouter();
  const {
    getChallans,
    profile,
    customers,
    showToast,
    updateChallan,
    updateChallanStatus,
    updateShareStatus,
    duplicateChallan,
    deleteChallan,
    isLoading,
    isCloudReady,
    challans: liveChallans,
    dataVersion,
  } = useApp();

  const [mounted, setMounted] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [companyFilter, setCompanyFilter] = useState<string>('all');
  const [creatorFilter, setCreatorFilter] = useState<string>('all');
  const [dateFilter, setDateFilter] = useState<DateFilterState>({
    preset: 'all',
    singleDate: '',
    fromDate: '',
    toDate: '',
  });
  const [viewMode, setViewMode] = useState<'list' | 'company' | 'creator'>('list');
  const [selectedChallanIds, setSelectedChallanIds] = useState<Set<string>>(new Set());
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [cancelModalChallan, setCancelModalChallan] = useState<Challan | null>(null);
  const [deleteModalChallan, setDeleteModalChallan] = useState<Challan | null>(null);
  const [phonePromptChallan, setPhonePromptChallan] = useState<Challan | null>(null);
  const [tempPhone, setTempPhone] = useState('');

  useEffect(() => {
    setMounted(true);
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const filterParam = params.get('filter');
      const monthParam = params.get('month');
      if (monthParam) {
        setDateFilter({
          preset: 'specific_month',
          selectedMonth: monthParam,
          singleDate: '',
          fromDate: '',
          toDate: '',
        });
      } else if (filterParam === 'previous_month' || filterParam === 'last_month') {
        setDateFilter({
          preset: 'previous_month',
          singleDate: '',
          fromDate: '',
          toDate: '',
        });
      } else if (filterParam === 'month' || filterParam === 'this_month') {
        setDateFilter({
          preset: 'month',
          singleDate: '',
          fromDate: '',
          toDate: '',
        });
      } else if (filterParam === 'today') {
        setDateFilter({
          preset: 'today',
          singleDate: '',
          fromDate: '',
          toDate: '',
        });
      }
    }
  }, []);

  const currentUser = useMemo(() => getCurrentUser(), []);
  const isEmp = currentUser?.role === 'employee';

  const allChallans = useMemo(() => {
    if (!mounted || isLoading) return [];
    try {
      let list = (getChallans() || []).filter(
        (c) => c && c.id && c.id !== 'all_challans' && !c.id.startsWith('all_') && (c.challan_number || c.customer_name)
      );
      if (isEmp && currentUser) {
        const uName = (currentUser.name || '').toLowerCase();
        const uUser = (currentUser.username || '').toLowerCase();
        list = list.filter((c) => {
          if (!c) return false;
          const prep = (c.prepared_by || '').toLowerCase();
          const cr = (c.created_by || '').toLowerCase();
          return (uName && (prep.includes(uName) || cr.includes(uName))) ||
                 (uUser && (prep === uUser || cr === uUser));
        });
      }
      return list;
    } catch (e) {
      console.error('Error computing allChallans:', e);
      return [];
    }
  }, [mounted, isLoading, getChallans, dataVersion, liveChallans, isEmp, currentUser]);

  const uniqueCompanies = useMemo(() => {
    try {
      const names = Array.from(new Set(allChallans.filter(Boolean).map((c) => c.customer_name).filter(Boolean)));
      return names.sort();
    } catch {
      return [];
    }
  }, [allChallans]);

  const uniqueCreators = useMemo(() => {
    try {
      const names = Array.from(
        new Set(
          allChallans.filter(Boolean).map((c) => c.created_by || c.prepared_by || 'Unassigned').filter(Boolean)
        )
      );
      return names.sort();
    } catch {
      return [];
    }
  }, [allChallans]);

  const challans = useMemo(() => {
    if (!mounted || isLoading) return [];
    try {
      let list = (getChallans({
        search: search || undefined,
        status:
          statusFilter !== 'all' && statusFilter !== 'final'
            ? (statusFilter as ChallanStatus)
            : undefined,
      }) || []).filter(
        (c) => c && c.id && c.id !== 'all_challans' && !c.id.startsWith('all_') && (c.challan_number || c.customer_name)
      );
      if (statusFilter === 'final') {
        list = list.filter((c) => c && c.status !== 'draft' && c.status !== 'cancelled' && c.status !== 'void');
      }
      if (isEmp && currentUser) {
        const uName = (currentUser.name || '').toLowerCase();
        const uUser = (currentUser.username || '').toLowerCase();
        list = list.filter((c) => {
          if (!c) return false;
          const prep = (c.prepared_by || '').toLowerCase();
          const cr = (c.created_by || '').toLowerCase();
          return (uName && (prep.includes(uName) || cr.includes(uName))) ||
                 (uUser && (prep === uUser || cr === uUser));
        });
      }
      if (companyFilter !== 'all') {
        list = list.filter((c) => (c?.customer_name || '').toLowerCase() === companyFilter.toLowerCase());
      }
      if (creatorFilter !== 'all') {
        list = list.filter((c) => {
          const creator = (c?.created_by || c?.prepared_by || 'Unassigned').toLowerCase();
          return creator === creatorFilter.toLowerCase();
        });
      }
      list = filterChallansByDate(list, dateFilter) || [];
      return sortChallansByNumber(
        list.filter((c) => c && c.id && c.id !== 'all_challans' && !c.id.startsWith('all_') && (c.challan_number || c.customer_name)),
        sortOrder
      );
    } catch (e) {
      console.error('Error filtering challans:', e);
      return [];
    }
  }, [mounted, isLoading, getChallans, search, statusFilter, companyFilter, creatorFilter, dateFilter, sortOrder, dataVersion, liveChallans, isEmp, currentUser]);

  const counts = useMemo(() => {
    try {
      const safe = (allChallans || []).filter(Boolean);
      const draftCount = safe.filter((c) => c?.status === 'draft').length;
      const cancelledCount = safe.filter((c) => c?.status === 'cancelled').length;
      const confirmedFinalCount = safe.filter(
        (c) => c && c.status !== 'draft' && c.status !== 'cancelled' && c.status !== 'void'
      ).length;
      return {
        all: safe.length,
        final: confirmedFinalCount,
        delivered: safe.filter((c) => c?.status === 'delivered').length,
        draft: draftCount,
        cancelled: cancelledCount,
      };
    } catch {
      return { all: 0, final: 0, delivered: 0, draft: 0, cancelled: 0 };
    }
  }, [allChallans]);

  // Grouped by Company
  const groupedByCompany = useMemo(() => {
    try {
      const map = new Map<string, { company: string; items: Challan[]; totalQty: number; totalAmount: number }>();
      (challans || []).filter(Boolean).forEach((c) => {
        const comp = c?.customer_name || 'Unknown Company';
        if (!map.has(comp)) {
          map.set(comp, { company: comp, items: [], totalQty: 0, totalAmount: 0 });
        }
        const group = map.get(comp)!;
        group.items.push(c);
        group.totalQty += c?.total_quantity || 0;
        group.totalAmount += c?.total_amount || 0;
      });
      return Array.from(map.values()).sort((a, b) => b.items.length - a.items.length);
    } catch {
      return [];
    }
  }, [challans]);

  // Grouped by Creator / Billed By
  const groupedByCreator = useMemo(() => {
    try {
      const map = new Map<string, { creator: string; items: Challan[]; totalQty: number; totalAmount: number }>();
      (challans || []).filter(Boolean).forEach((c) => {
        const creator = c?.created_by || c?.prepared_by || 'Unassigned';
        if (!map.has(creator)) {
          map.set(creator, { creator, items: [], totalQty: 0, totalAmount: 0 });
        }
        const group = map.get(creator)!;
        group.items.push(c);
        group.totalQty += c?.total_quantity || 0;
        group.totalAmount += c?.total_amount || 0;
      });
      return Array.from(map.values()).sort((a, b) => b.items.length - a.items.length);
    } catch {
      return [];
    }
  }, [challans]);

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const handlePrint = async (challan: Challan, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!profile) return;
    const confirmed = await ensureChallanConfirmedBeforeOutput(challan, {
      onToast: showToast,
      onUpdated: (res) => updateChallan(res.id, { challan_number: res.challan_number, pi_number: res.pi_number, status: res.status, updated_at: res.updated_at, skipServerSync: true }),
    });
    if (!confirmed) return;
    printChallanPDF({
      challan: confirmed,
      items: confirmed.items || [],
      profile,
    });
    showToast(`Print opened for ${confirmed.challan_number}`);
  };

  const handlePrintWithoutRate = async (challan: Challan, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!profile) return;
    const confirmed = await ensureChallanConfirmedBeforeOutput(challan, {
      onToast: showToast,
      onUpdated: (res) => updateChallan(res.id, { challan_number: res.challan_number, pi_number: res.pi_number, status: res.status, updated_at: res.updated_at, skipServerSync: true }),
    });
    if (!confirmed) return;
    printChallanPDF({
      challan: confirmed,
      items: confirmed.items || [],
      profile,
      hideRate: true,
    });
    showToast(`Print (No Rate) opened for ${confirmed.challan_number}`);
  };

  const handleDownload = async (challan: Challan, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!profile) return;
    const confirmed = await ensureChallanConfirmedBeforeOutput(challan, {
      onToast: showToast,
      onUpdated: (res) => updateChallan(res.id, { challan_number: res.challan_number, pi_number: res.pi_number, status: res.status, updated_at: res.updated_at, skipServerSync: true }),
    });
    if (!confirmed) return;
    downloadChallanPDF({
      challan: confirmed,
      items: confirmed.items || [],
      profile,
    });
    showToast(`PDF downloaded for ${confirmed.challan_number}`);
  };

  const handleWhatsApp = async (challan: Challan, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!profile) return;
    const confirmed = await ensureChallanConfirmedBeforeOutput(challan, {
      onToast: showToast,
      onUpdated: (res) => updateChallan(res.id, { challan_number: res.challan_number, pi_number: res.pi_number, status: res.status, updated_at: res.updated_at, skipServerSync: true }),
    });
    if (!confirmed) return;
    const targetPhone = resolveCustomerPhone(confirmed, customers, allChallans);
    if (!targetPhone) {
      setPhonePromptChallan(confirmed);
      setTempPhone('');
      return;
    }

    await shareChallanViaWhatsApp({
      challan: confirmed,
      phoneOverride: targetPhone,
      items: confirmed.items || [],
      profile,
      onToast: showToast,
    });
    updateShareStatus(confirmed.id, 'share_initiated');
    if (!confirmed.customer_phone?.trim()) {
      updateChallan(confirmed.id, { customer_phone: targetPhone });
    }
  };

  const handleMarkDeliveredFromList = async (challan: Challan, e: React.MouseEvent) => {
    e.stopPropagation();
    const effectiveProfile = profile || ({ business_name: 'Showhouse Decor Studio' } as any);
    const targetPhone = resolveCustomerPhone(challan, customers, allChallans);
    await updateChallanStatus(challan.id, 'delivered');
    showToast(`Challan ${challan.challan_number} marked as DELIVERED! 🚚`, 'success');

    if (targetPhone) {
      const sent = await shareDeliveryConfirmationViaWhatsApp({
        challan: { ...challan, status: 'delivered', customer_phone: targetPhone },
        profile: effectiveProfile,
        phoneOverride: targetPhone,
        onToast: showToast,
      });
      if (!sent) {
        setPhonePromptChallan(challan);
        setTempPhone(targetPhone);
      }
    } else {
      setPhonePromptChallan(challan);
      setTempPhone('');
    }
  };

  const handlePhonePromptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phonePromptChallan || !tempPhone.trim() || !profile) return;
    const phone = tempPhone.trim();
    const target = { ...phonePromptChallan, customer_phone: phone };
    setPhonePromptChallan(null);

    // Share immediately
    await shareChallanViaWhatsApp({
      challan: target,
      phoneOverride: phone,
      items: target.items || [],
      profile,
      onToast: showToast,
    });

    // Save phone to challan in background
    updateChallan(phonePromptChallan.id, { customer_phone: phone });
    updateShareStatus(target.id, 'share_initiated');
  };

  const handleDuplicate = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const dup = await duplicateChallan(id);
    if (dup) {
      showToast(`Duplicated: ${dup.challan_number}`);
      router.push(`/challans/${dup.id}`);
    }
  };

  const confirmCancel = async () => {
    if (!cancelModalChallan) return;
    await updateChallanStatus(cancelModalChallan.id, 'cancelled');
    showToast(`Challan ${cancelModalChallan.challan_number} marked as cancelled`);
    setCancelModalChallan(null);
  };

  const confirmDelete = async () => {
    if (!deleteModalChallan) return;
    const num = deleteModalChallan.challan_number;
    const id = deleteModalChallan.id;
    setDeleteModalChallan(null);
    setSelectedChallanIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    await deleteChallan(id);
    showToast(`Challan ${num} permanently deleted`, 'success');
  };

  const handleBulkDeleteChallans = async () => {
    if (isEmp || selectedChallanIds.size === 0) return;
    const ids = Array.from(selectedChallanIds);
    setIsBulkDeleting(true);
    setSelectedChallanIds(new Set());
    try {
      await Promise.allSettled(ids.map((id) => deleteChallan(id)));
      showToast(`Deleted ${ids.length} selected ${ids.length === 1 ? 'challan' : 'challans'} instantly`, 'success');
    } finally {
      setIsBulkDeleting(false);
    }
  };

  const handleExportExcel = () => {
    if (challans.length === 0) {
      showToast('No challans match the current filter to export', 'error');
      return;
    }

    let label = 'Sales';
    if (dateFilter.preset === 'previous_month') {
      const now = new Date();
      const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      label = prev.toLocaleString('en-IN', { month: 'long', year: 'numeric' });
    } else if (dateFilter.preset === 'month') {
      label = new Date().toLocaleString('en-IN', { month: 'long', year: 'numeric' });
    } else if (dateFilter.preset === 'specific_month' && dateFilter.selectedMonth) {
      const [y, m] = dateFilter.selectedMonth.split('-').map(Number);
      if (y && m) {
        label = new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
      }
    } else if (dateFilter.preset === 'today') {
      label = `Today_${new Date().toISOString().slice(0, 10)}`;
    } else if (dateFilter.preset === 'custom' && dateFilter.fromDate && dateFilter.toDate) {
      label = `${dateFilter.fromDate}_to_${dateFilter.toDate}`;
    } else if (dateFilter.preset === 'all') {
      label = 'All_Dates';
    }

    exportMonthSalesToExcel({
      challans,
      monthLabel: label,
      profile,
    });
    showToast(`Downloaded ${label} sales Excel (${challans.length} orders)!`, 'success');
  };

  if (!mounted || isLoading || !isCloudReady) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-3.5 pb-20 sm:pb-8 max-w-6xl mx-auto">
      {/* Top Header */}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-surface-900 tracking-tight">
            Delivery Challans
          </h1>
          <p className="text-xs text-surface-500 mt-0.5">
            Search, reprint, edit, or share customer challans
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportExcel}
            className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs py-2 px-3 sm:px-3.5 rounded-lg shadow-xs hover:shadow transition-all inline-flex items-center gap-1.5 cursor-pointer"
            title="Download sales report in Excel (.xlsx) format"
          >
            <FileSpreadsheet size={15} />
            <span className="hidden sm:inline">Export Month Excel</span>
            <span className="sm:hidden">Excel</span>
          </button>

          <Link
            href="/challans/new"
            className="btn-primary py-2 px-3.5 text-xs font-semibold shadow-xs flex items-center gap-1.5"
          >
            <Plus size={16} />
            <span>New Challan</span>
          </Link>
        </div>
      </div>

      {/* Search Bar, Segregation Filters & View Mode Tabs */}
      <div className="card p-2.5 sm:p-3 space-y-3">
        {/* Search Input */}
        <div className="relative">
          <Search
            size={16}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-surface-400 pointer-events-none"
          />
          <input
            type="text"
            placeholder="Search by challan #, customer / company, phone, item, creator..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="input pl-9 pr-8 text-xs py-2 w-full"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-surface-400 hover:text-surface-600 p-1"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Professional Date-wise Filter */}
        <div className="pt-1 border-t border-surface-100">
          <DateFilter
            value={dateFilter}
            onChange={setDateFilter}
            availableChallans={allChallans}
            filteredCount={challans.length}
            totalCount={allChallans.length}
          />
        </div>

        {/* Segregation Filters (Company + Creator Dropdowns) */}
        <div className={cn("grid gap-2 pt-1 border-t border-surface-100", isEmp ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2")}>
          {/* Company / Customer Segregation Filter */}
          <div className="flex items-center gap-1.5">
            <Building2 size={15} className="text-[#b8860b] shrink-0" />
            <select
              value={companyFilter}
              onChange={(e) => setCompanyFilter(e.target.value)}
              className="input text-xs py-1.5 flex-1 bg-surface-50/60 font-medium"
            >
              <option value="all">🏢 All Companies / Clients ({uniqueCompanies.length})</option>
              {uniqueCompanies.map((comp) => {
                const count = allChallans.filter(
                  (c) => (c.customer_name || '').toLowerCase() === comp.toLowerCase()
                ).length;
                return (
                  <option key={comp} value={comp}>
                    {comp} ({count} challans)
                  </option>
                );
              })}
            </select>
          </div>

          {/* Created By / Staff Segregation Filter (Admin & Accountant only) */}
          {!isEmp && (
            <div className="flex items-center gap-1.5">
              <UserCheck size={15} className="text-primary-600 shrink-0" />
              <select
                value={creatorFilter}
                onChange={(e) => setCreatorFilter(e.target.value)}
                className="input text-xs py-1.5 flex-1 bg-surface-50/60 font-medium"
              >
                <option value="all">👤 All Creators / Billed By ({uniqueCreators.length})</option>
                {uniqueCreators.map((creator) => {
                  const count = allChallans.filter(
                    (c) => (c.created_by || c.prepared_by || 'Unassigned').toLowerCase() === creator.toLowerCase()
                  ).length;
                  return (
                    <option key={creator} value={creator}>
                      Billed by {creator} ({count} challans)
                    </option>
                  );
                })}
              </select>
            </div>
          )}
        </div>

        {/* View Mode Switcher & Status Filter Pills */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 pt-1 border-t border-surface-100">
          {/* Status Filters */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
            {[
              { id: 'all', label: 'All', count: counts.all },
              { id: 'final', label: 'Final', count: counts.final },
              { id: 'draft', label: 'Drafts', count: counts.draft },
              { id: 'cancelled', label: 'Cancelled', count: counts.cancelled },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={cn(
                  'px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors flex items-center gap-1.5',
                  statusFilter === tab.id
                    ? 'bg-primary-500 text-white font-semibold'
                    : 'bg-surface-100 text-surface-600 hover:bg-surface-200'
                )}
              >
                <span>{tab.label}</span>
                <span
                  className={cn(
                    'text-[10px] px-1.5 py-0.2 rounded-full font-mono',
                    statusFilter === tab.id ? 'bg-primary-600 text-white' : 'bg-surface-200 text-surface-700'
                  )}
                >
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          {/* View Mode Segregation Buttons */}
          <div className="flex items-center gap-1 p-0.5 bg-surface-100 rounded-lg self-start sm:self-auto shrink-0">
            <button
              type="button"
              onClick={() => setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
              className="px-2.5 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1 transition-all cursor-pointer bg-white text-surface-700 hover:bg-surface-50 border border-surface-200 mr-1"
              title="Toggle Challan Number Sequence Order"
            >
              <span>{sortOrder === 'desc' ? 'No: High → Low' : 'No: Low → High'}</span>
            </button>
            <button
              onClick={() => setViewMode('list')}
              className={cn(
                'px-2.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors',
                viewMode === 'list'
                  ? 'bg-white text-surface-900 shadow-2xs'
                  : 'text-surface-600 hover:text-surface-900'
              )}
            >
              <LayoutList size={13} />
              <span>List</span>
            </button>
            <button
              onClick={() => setViewMode('company')}
              className={cn(
                'px-2.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors',
                viewMode === 'company'
                  ? 'bg-[#b8860b] text-white shadow-2xs'
                  : 'text-surface-600 hover:text-[#b8860b]'
              )}
            >
              <Building2 size={13} />
              <span>By Company</span>
            </button>
            <button
              onClick={() => setViewMode('creator')}
              className={cn(
                'px-2.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors',
                viewMode === 'creator'
                  ? 'bg-primary-600 text-white shadow-2xs'
                  : 'text-surface-600 hover:text-primary-600'
              )}
            >
              <UserCheck size={13} />
              <span>By Creator</span>
            </button>
          </div>
        </div>
      </div>

      {/* Challans List */}
      {challans.length === 0 ? (
        <div className="card p-8 sm:p-12 text-center">
          <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-surface-100 flex items-center justify-center text-surface-400">
            <FileText size={24} />
          </div>
          <h3 className="text-base font-bold text-surface-800 mb-1">No challans found</h3>
          <p className="text-xs text-surface-500 max-w-xs mx-auto mb-4">
            {search || statusFilter !== 'all'
              ? 'Try clearing the search or changing status filter.'
              : 'Create your first delivery challan to get started.'}
          </p>
          {search || statusFilter !== 'all' ? (
            <button
              onClick={() => {
                setSearch('');
                setStatusFilter('all');
              }}
              className="btn-secondary text-xs py-1.5 px-3"
            >
              Reset Filters
            </button>
          ) : (
            <Link href="/challans/new" className="btn-primary text-xs py-2 px-3.5 inline-flex items-center gap-1.5">
              <Plus size={15} />
              <span>Create Challan</span>
            </Link>
          )}
        </div>
      ) : viewMode === 'company' ? (
        /* ============================================================ */
        /* SEGREGATION VIEW: BY COMPANY / CLIENT                        */
        /* ============================================================ */
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1 text-xs text-surface-600">
            <span className="font-bold flex items-center gap-1.5 text-[#b8860b]">
              <Building2 size={15} />
              <span>Company-wise Segregation ({groupedByCompany.length} Companies)</span>
            </span>
            <span>Total: {challans.length} Challans</span>
          </div>

          {groupedByCompany.map((group) => {
            const isCollapsed = Boolean(collapsedGroups[group.company]);
            return (
              <div
                key={group.company}
                className="card overflow-hidden border border-surface-200 shadow-2xs"
              >
                {/* Company Header Banner */}
                <div
                  onClick={() => toggleGroup(group.company)}
                  className="p-3 bg-surface-100/70 hover:bg-surface-100 transition-colors flex items-center justify-between cursor-pointer border-b border-surface-200"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-[#b8860b]/15 text-[#b8860b] flex items-center justify-center font-bold text-sm shrink-0">
                      🏢
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2 className="font-bold text-sm text-surface-900 truncate">
                          {group.company}
                        </h2>
                        <span className="text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-white text-surface-700 border border-surface-200">
                          {group.items.length} {group.items.length === 1 ? 'challan' : 'challans'}
                        </span>
                      </div>
                      <span className="text-[11px] text-surface-500 block mt-0.5">
                        Total Quantity: <b>{group.totalQty}</b> sheets
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    {group.totalAmount > 0 && (
                      <div className="text-right">
                        <span className="text-[9px] uppercase tracking-wider text-surface-400 block">
                          Company Total
                        </span>
                        <span className="font-mono font-bold text-sm text-surface-900">
                          ₹{group.totalAmount.toLocaleString('en-IN')}
                        </span>
                      </div>
                    )}
                    <div className="p-1 text-surface-400">
                      {isCollapsed ? <ChevronRight size={18} /> : <ChevronDown size={18} />}
                    </div>
                  </div>
                </div>

                {/* Company Challans */}
                {!isCollapsed && (
                  <div className="p-2 sm:p-3 space-y-2 bg-surface-50/30">
                    {group.items.map((challan) => (
                      <SwipeableChallanCard
                        key={challan.id}
                        challan={challan}
                        resolvedPhone={resolveCustomerPhone(challan, customers, allChallans)}
                        canDelete={!isEmp}
                        onDelete={(c) => {
                          if (isEmp) {
                            showToast('Staff members cannot delete challan records', 'error');
                            return;
                          }
                          setDeleteModalChallan(c);
                        }}
                        onPrint={handlePrint}
                        onWhatsApp={handleWhatsApp}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : viewMode === 'creator' ? (
        /* ============================================================ */
        /* SEGREGATION VIEW: BY CREATOR / STAFF (BILLED BY)             */
        /* ============================================================ */
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1 text-xs text-surface-600">
            <span className="font-bold flex items-center gap-1.5 text-primary-600">
              <UserCheck size={15} />
              <span>Created-By / Staff Segregation ({groupedByCreator.length} Users)</span>
            </span>
            <span>Total: {challans.length} Challans</span>
          </div>

          {groupedByCreator.map((group) => {
            const isCollapsed = Boolean(collapsedGroups[group.creator]);
            return (
              <div
                key={group.creator}
                className="card overflow-hidden border border-surface-200 shadow-2xs"
              >
                {/* Creator Header Banner */}
                <div
                  onClick={() => toggleGroup(group.creator)}
                  className="p-3 bg-surface-100/70 hover:bg-surface-100 transition-colors flex items-center justify-between cursor-pointer border-b border-surface-200"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-primary-100 text-primary-700 flex items-center justify-center font-bold text-sm shrink-0">
                      👤
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2 className="font-bold text-sm text-surface-900 truncate">
                          Billed by: {group.creator}
                        </h2>
                        <span className="text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-white text-surface-700 border border-surface-200">
                          {group.items.length} {group.items.length === 1 ? 'challan' : 'challans'}
                        </span>
                      </div>
                      <span className="text-[11px] text-surface-500 block mt-0.5">
                        Total Quantity: <b>{group.totalQty}</b> sheets
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    {group.totalAmount > 0 && (
                      <div className="text-right">
                        <span className="text-[9px] uppercase tracking-wider text-surface-400 block">
                          Total Billed
                        </span>
                        <span className="font-mono font-bold text-sm text-primary-700">
                          ₹{group.totalAmount.toLocaleString('en-IN')}
                        </span>
                      </div>
                    )}
                    <div className="p-1 text-surface-400">
                      {isCollapsed ? <ChevronRight size={18} /> : <ChevronDown size={18} />}
                    </div>
                  </div>
                </div>

                {/* Creator Challans */}
                {!isCollapsed && (
                  <div className="p-2 sm:p-3 space-y-2 bg-surface-50/30">
                    {group.items.map((challan) => (
                      <SwipeableChallanCard
                        key={challan.id}
                        challan={challan}
                        resolvedPhone={resolveCustomerPhone(challan, customers, allChallans)}
                        canDelete={!isEmp}
                        onDelete={(c) => {
                          if (isEmp) {
                            showToast('Staff members cannot delete challan records', 'error');
                            return;
                          }
                          setDeleteModalChallan(c);
                        }}
                        onPrint={handlePrint}
                        onWhatsApp={handleWhatsApp}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <>
          {/* Mobile Card List (Apple Motion 60 FPS Swipe-to-Delete) */}
          <div className="md:hidden space-y-2.5">
            {challans.map((challan) => (
              <SwipeableChallanCard
                key={challan.id}
                challan={challan}
                resolvedPhone={resolveCustomerPhone(challan, customers, allChallans)}
                canDelete={!isEmp}
                onDelete={(c) => {
                  if (isEmp) {
                    showToast('Staff members cannot delete challan records', 'error');
                    return;
                  }
                  setDeleteModalChallan(c);
                }}
                onPrint={handlePrint}
                onWhatsApp={handleWhatsApp}
              />
            ))}
          </div>

          {!isEmp && selectedChallanIds.size > 0 && (
            <div className="mb-3 p-3 bg-rose-50 border border-rose-300 rounded-xl flex flex-wrap items-center justify-between gap-2 shadow-2xs">
              <div className="flex items-center gap-2 text-xs font-bold text-rose-900">
                <Trash2 size={15} className="text-rose-600" />
                <span>{selectedChallanIds.size} {selectedChallanIds.size === 1 ? 'challan' : 'challans'} selected</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedChallanIds(new Set())}
                  className="px-2.5 py-1 text-xs font-semibold text-surface-700 bg-white hover:bg-surface-100 border border-surface-300 rounded-lg cursor-pointer"
                >
                  Clear
                </button>
                <button
                  type="button"
                  disabled={isBulkDeleting}
                  onClick={handleBulkDeleteChallans}
                  className="px-3 py-1 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
                >
                  <Trash2 size={13} />
                  <span>{isBulkDeleting ? 'Deleting...' : `Delete Selected (${selectedChallanIds.size})`}</span>
                </button>
              </div>
            </div>
          )}

          {/* Desktop Table View */}
          <div className="card hidden md:block overflow-hidden shadow-xs">
            <div className="table-container">
              <table className="table">
                <thead>
                  <tr>
                    {!isEmp && (
                      <th className="w-8 text-center">
                        <input
                          type="checkbox"
                          checked={challans.length > 0 && challans.every((c) => selectedChallanIds.has(c.id))}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedChallanIds(new Set(challans.map((c) => c.id)));
                            } else {
                              setSelectedChallanIds(new Set());
                            }
                          }}
                          className="w-3.5 h-3.5 rounded accent-[#ea580c] cursor-pointer"
                          title="Select all challans"
                        />
                      </th>
                    )}
                    <th>Challan No.</th>
                    <th>Date</th>
                    <th>Customer Name</th>
                    <th>Items</th>
                    <th className="text-right">Total Qty</th>
                    <th className="text-right">Total Amount</th>
                    <th>Status</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-100">
                  {challans.map((challan) => (
                    <tr
                      key={challan.id}
                      onClick={() => router.push(`/challans/${challan.id}`)}
                      className="cursor-pointer hover:bg-surface-50 transition-colors"
                    >
                      {!isEmp && (
                        <td
                          className="w-8 text-center"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={selectedChallanIds.has(challan.id)}
                            onChange={() => {
                              setSelectedChallanIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(challan.id)) next.delete(challan.id);
                                else next.add(challan.id);
                                return next;
                              });
                            }}
                            className="w-3.5 h-3.5 rounded accent-[#ea580c] cursor-pointer"
                            title="Select challan for instant delete"
                          />
                        </td>
                      )}
                      <td className="font-mono font-bold text-primary-600 text-xs">
                        {challan.challan_number}
                      </td>
                      <td className="whitespace-nowrap text-xs text-surface-600">
                        {formatDateIndian(challan.challan_date)}
                      </td>
                      <td className="text-xs">
                        <div className="font-semibold text-surface-900">{challan.customer_name}</div>
                        {challan.customer_phone && (
                          <div className="text-[11px] text-surface-400">{challan.customer_phone}</div>
                        )}
                      </td>
                      <td className="max-w-xs truncate text-xs text-surface-600">
                        {challan.items?.[0]?.item_description || '—'}
                        {challan.items && challan.items.length > 1 && (
                          <span className="text-[10px] text-surface-400 ml-1">
                            (+{challan.items.length - 1})
                          </span>
                        )}
                      </td>
                      <td className="text-right font-bold text-xs text-surface-900 whitespace-nowrap">
                        {challan.total_quantity}{' '}
                        <span className="font-normal text-[10px] text-surface-400">
                          {challan.items?.[0]?.unit || 'sheets'}
                        </span>
                      </td>
                      <td className="text-right font-mono font-bold text-xs text-surface-900 whitespace-nowrap">
                        {challan.total_amount && challan.total_amount > 0 ? (
                          <div className="flex items-center justify-end gap-1.5">
                            {challan.apply_gst && (
                              <span className="text-[9px] uppercase font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1 py-0.2 rounded font-sans">
                                +18% GST
                              </span>
                            )}
                            {challan.apply_additional_9 && (
                              <span className="text-[9px] uppercase font-bold text-amber-800 bg-amber-50 border border-amber-200 px-1 py-0.2 rounded font-sans">
                                +9% Addl
                              </span>
                            )}
                            <span>₹{challan.total_amount.toLocaleString('en-IN')}</span>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        <StatusBadge status={challan.status} />
                        {(challan as any).returned_amount ? (
                          <div className="mt-0.5">
                            <Link
                              href="/returns"
                              className="text-[10px] font-bold text-purple-700 bg-purple-50 border border-purple-200 px-1.5 py-0.5 rounded inline-flex items-center gap-0.5 hover:bg-purple-100"
                              title="Goods Return recorded against this challan"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <span>↩ Return: -₹{Number((challan as any).returned_amount).toLocaleString('en-IN')}</span>
                            </Link>
                          </div>
                        ) : null}
                      </td>
                      <td className="text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1">
                          <button
                            title="View Challan"
                            onClick={() => router.push(`/challans/${challan.id}`)}
                            className="p-1.5 text-surface-500 hover:text-primary-600 hover:bg-surface-100 rounded-md transition-colors"
                          >
                            <Eye size={15} />
                          </button>
                          <button
                            title="Print Challan"
                            onClick={(e) => handlePrint(challan, e)}
                            className="p-1.5 text-surface-500 hover:text-primary-600 hover:bg-surface-100 rounded-md transition-colors"
                          >
                            <Printer size={15} />
                          </button>
                          <button
                            title="Print Without Rate (Delivery Slip - No Price)"
                            onClick={(e) => handlePrintWithoutRate(challan, e)}
                            className="p-1.5 text-amber-600 hover:text-amber-700 hover:bg-amber-50 rounded-md transition-colors"
                          >
                            <FileText size={15} />
                          </button>
                          <button
                            title="Download PDF"
                            onClick={(e) => handleDownload(challan, e)}
                            className="p-1.5 text-surface-500 hover:text-primary-600 hover:bg-surface-100 rounded-md transition-colors"
                          >
                            <Download size={15} />
                          </button>
                          {(() => {
                            const phone = resolveCustomerPhone(challan, customers, allChallans);
                            return (
                              <button
                                title={
                                  phone
                                    ? `Share WhatsApp (${phone})`
                                    : 'Enter Phone & Share WhatsApp'
                                }
                                onClick={(e) => handleWhatsApp(challan, e)}
                                className={cn(
                                  'p-1.5 rounded-md transition-colors',
                                  phone
                                    ? 'text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50'
                                    : 'text-amber-600 hover:text-amber-700 hover:bg-amber-50'
                                )}
                              >
                                <Send size={15} />
                              </button>
                            );
                          })()}
                          {(!isEmp || (!challan.is_approved && challan.status !== 'approved' && challan.status !== 'delivered' && challan.status !== 'final')) ? (
                            <button
                              title="Edit"
                              onClick={(e) => {
                                e.stopPropagation();
                                router.push(`/challans/${challan.id}/edit`);
                              }}
                              className="p-1.5 text-surface-500 hover:text-surface-800 hover:bg-surface-100 rounded-md transition-colors"
                            >
                              <Edit size={15} />
                            </button>
                          ) : (
                            <span
                              title="Locked for staff (Approved)"
                              className="p-1.5 text-surface-300 cursor-not-allowed"
                            >
                              <Lock size={14} />
                            </span>
                          )}
                          <button
                            title="Duplicate"
                            onClick={(e) => handleDuplicate(challan.id, e)}
                            className="p-1.5 text-surface-400 hover:text-surface-700 hover:bg-surface-100 rounded-md transition-colors"
                          >
                            <Copy size={15} />
                          </button>
                          {!isEmp && (
                            <button
                              title="Delete Challan"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDeleteModalChallan(challan);
                              }}
                              className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-md transition-colors"
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Results Count */}
          <div className="flex items-center justify-between text-[11px] text-surface-400 px-1">
            <span>Showing {challans.length} {challans.length === 1 ? 'challan' : 'challans'}</span>
            <span>Showhouse Challan System</span>
          </div>
        </>
      )}

      {/* Cancel Confirmation Dialog */}
      <ConfirmDialog
        isOpen={!!cancelModalChallan}
        title="Cancel Challan?"
        message={`Are you sure you want to cancel challan ${cancelModalChallan?.challan_number}?`}
        variant="danger"
        confirmLabel="Yes, Cancel"
        onConfirm={confirmCancel}
        onCancel={() => setCancelModalChallan(null)}
      />

      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        isOpen={!!deleteModalChallan}
        title="Delete Challan Permanently?"
        message={`Are you sure you want to permanently delete challan ${deleteModalChallan?.challan_number} for ${deleteModalChallan?.customer_name}? This will remove it from the system and cloud database.`}
        variant="danger"
        confirmLabel="Yes, Delete"
        onConfirm={confirmDelete}
        onCancel={() => setDeleteModalChallan(null)}
      />

      {/* Phone Number Prompt Modal for Instant WhatsApp Sharing */}
      {phonePromptChallan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="card max-w-sm w-full p-4 space-y-3 bg-white shadow-xl rounded-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-surface-900">
                Share via WhatsApp
              </h3>
              <button
                onClick={() => setPhonePromptChallan(null)}
                className="text-surface-400 hover:text-surface-700 p-1"
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-xs text-surface-600">
              Enter customer WhatsApp phone number for challan{' '}
              <b className="font-mono text-primary-600">
                {phonePromptChallan.challan_number}
              </b>:
            </p>
            <form onSubmit={handlePhonePromptSubmit} className="space-y-3">
              <div>
                <input
                  type="tel"
                  placeholder="e.g. 9820012345 or +91 98200 12345"
                  value={tempPhone}
                  onChange={(e) => setTempPhone(e.target.value)}
                  className="input text-xs w-full py-2"
                  autoFocus
                  required
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPhonePromptChallan(null)}
                  className="btn-secondary text-xs py-1.5 px-3"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary text-xs py-1.5 px-3.5 bg-emerald-600 hover:bg-emerald-700 border-emerald-600 flex items-center gap-1.5 text-white"
                >
                  <Send size={13} />
                  <span>Send WhatsApp</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
