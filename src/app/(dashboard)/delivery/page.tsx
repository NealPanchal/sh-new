'use client';

import React, { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Truck,
  CheckCircle2,
  Clock,
  Send,
  Eye,
  Search,
  Filter,
  BookOpen,
  AlertCircle,
  Phone,
  MapPin,
  Package,
  FileText,
  Check,
  X,
  RotateCcw,
  Calendar,
  ExternalLink,
  ChevronRight,
  ShieldAlert,
} from 'lucide-react';
import { useApp } from '@/lib/context';
import { getDeletedChallanIdentifiers } from '@/lib/demo-store';
import { Challan, ChallanStatus } from '@/types';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { formatDateIndian, formatCurrency, cn } from '@/lib/utils';
import {
  shareDeliveryConfirmationViaWhatsApp,
  generateDeliveryConfirmationMessage,
  resolveCustomerPhone,
  openWhatsApp,
} from '@/lib/whatsapp';
import { downloadChallanPDF } from '@/lib/pdf';
import { ensureChallanConfirmedBeforeOutput } from '@/lib/firebase-service';

export default function DeliveryManagementPage() {
  const router = useRouter();
  const {
    challans,
    customers,
    profile,
    updateChallan,
    updateChallanStatus,
    reloadAllData,
    showToast,
    dataVersion,
  } = useApp();

  const [mounted, setMounted] = useState(false);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [statusTab, setStatusTab] = useState<
    | 'all'
    | 'pending'
    | 'approved'
    | 'out_for_delivery'
    | 'delivered'
    | 'partially_delivered'
    | 'cancelled'
    | 'goods_returned'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('all');
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  // Phone Prompt Modal for Challans without a saved phone number
  const [phonePromptChallan, setPhonePromptChallan] = useState<Challan | null>(null);
  const [promptPhoneNumber, setPromptPhoneNumber] = useState('');
  const [deliveryWhatsAppModal, setDeliveryWhatsAppModal] = useState<{
    challan: Challan;
    phone: string;
    url: string;
    message: string;
  } | null>(null);

  useEffect(() => {
    setMounted(true);
    setCurrentUser(getCurrentUser());
    reloadAllData({ minStaleMs: 15000 }).catch(() => { });
  }, [reloadAllData]);

  // Filter valid, non-deleted challans (Strictly isolate to concerned employee if not admin)
  const activeChallans = useMemo(() => {
    if (!mounted) return [];
    const deletedIds = getDeletedChallanIdentifiers();
    let list = (challans || []).filter(
      (c) => c && !c.is_deleted && c.status !== 'void' && !deletedIds.has(c.id)
    );
    if (currentUser?.role === 'employee') {
      const uName = (currentUser.name || '').toLowerCase().trim();
      const uUser = (currentUser.username || '').toLowerCase().trim();
      list = list.filter((c) => {
        const prep = (c.prepared_by || '').toLowerCase().trim();
        const cr = (c.created_by || '').toLowerCase().trim();
        const uid = ((c as any).user_id || '').toLowerCase().trim();
        return (
          (uName && (prep.includes(uName) || cr.includes(uName) || uid.includes(uName))) ||
          (uUser && (prep === uUser || cr === uUser || uid === uUser))
        );
      });
    }
    return list;
  }, [challans, dataVersion, mounted, currentUser]);

  // Status counts for top stats
  const stats = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let outForDelivery = 0;
    let delivered = 0;
    let partiallyDelivered = 0;
    let cancelled = 0;
    let goodsReturned = 0;

    activeChallans.forEach((c) => {
      const dst = String((c as any).delivery_status || '').toLowerCase();
      const isApproved =
        c.status === 'approved' ||
        dst === 'approved' ||
        Boolean(c.is_approved || (c as any).signed_copy_received);
      const isDelivered =
        !isApproved &&
        (c.status === 'delivered' || dst === 'delivered' || Boolean(c.is_delivered));
      if (isApproved) {
        approved++;
      } else if (isDelivered) {
        delivered++;
      } else if (c.status === 'out_for_delivery') {
        outForDelivery++;
      } else if (c.status === 'partially_delivered') {
        partiallyDelivered++;
      } else if (c.status === 'cancelled') {
        cancelled++;
      } else if (c.status === 'goods_returned') {
        goodsReturned++;
      } else {
        pending++;
      }
    });

    return {
      total: activeChallans.length,
      pending,
      approved,
      outForDelivery,
      delivered,
      partiallyDelivered,
      cancelled,
      goodsReturned,
    };
  }, [activeChallans]);

  // Filtered challans based on active tab and search
  const filteredChallans = useMemo(() => {
    return activeChallans.filter((c) => {
      const dst = String((c as any).delivery_status || '').toLowerCase();
      const isApproved =
        c.status === 'approved' ||
        dst === 'approved' ||
        Boolean(c.is_approved || (c as any).signed_copy_received);
      const isDelivered =
        !isApproved &&
        (c.status === 'delivered' || dst === 'delivered' || Boolean(c.is_delivered));

      // Status tab filter
      if (statusTab !== 'all') {
        if (statusTab === 'approved' && !isApproved) return false;
        if (statusTab === 'delivered' && !isDelivered) return false;
        if (statusTab === 'out_for_delivery' && (isApproved || isDelivered || c.status !== 'out_for_delivery')) return false;
        if (
          statusTab === 'pending' &&
          (isApproved ||
            isDelivered ||
            c.status === 'out_for_delivery' ||
            c.status === 'partially_delivered' ||
            c.status === 'cancelled' ||
            c.status === 'goods_returned')
        ) {
          return false;
        }
        if (statusTab === 'partially_delivered' && c.status !== 'partially_delivered') return false;
        if (statusTab === 'cancelled' && c.status !== 'cancelled') return false;
        if (statusTab === 'goods_returned' && c.status !== 'goods_returned') return false;
      }

      // Customer filter
      if (selectedCustomerId !== 'all') {
        const cId = (c.customer_id || '').toLowerCase();
        const cName = (c.customer_name || '').toLowerCase();
        const target = selectedCustomerId.toLowerCase();
        if (cId !== target && cName !== target && !cName.includes(target)) return false;
      }

      // Search filter
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const num = (c.challan_number || '').toLowerCase();
        const ref = (c.reference_number || '').toLowerCase();
        const cust = (c.customer_name || '').toLowerCase();
        const phone = (c.customer_phone || '').toLowerCase();
        const site = (c.site_name || c.delivery_address || '').toLowerCase();
        if (
          !num.includes(q) &&
          !ref.includes(q) &&
          !cust.includes(q) &&
          !phone.includes(q) &&
          !site.includes(q)
        ) {
          return false;
        }
      }

      return true;
    });
  }, [activeChallans, statusTab, selectedCustomerId, searchQuery]);

  // Handler: 1-Click Mark as Approved (Admin Approval Gate)
  const handleMarkAsApproved = async (challan: Challan) => {
    if (currentUser?.role === 'employee') {
      showToast('Staff are not authorized to approve delivery status (View Only).', 'error');
      return;
    }
    try {
      setUpdatingId(challan.id);
      const approvedAt = new Date().toISOString();
      const approvedBy = currentUser?.name || currentUser?.username || 'Admin';

      const updated = await updateChallan(challan.id, {
        status: 'approved',
        delivery_status: 'approved',
        is_approved: true,
        signed_copy_received: true,
        signed_copy_at: approvedAt,
        is_delivered: true,
        delivered_at: challan.delivered_at || approvedAt,
        approved_at: approvedAt,
        approved_by: approvedBy,
      });

      if (!updated || !(updated as any).__serverSaved) {
        await reloadAllData().catch(() => { });
        showToast(`Failed to sync approval for ${challan.challan_number} to cloud database. Please retry.`, 'error');
        return;
      }

      showToast(`Challan ${challan.challan_number} APPROVED by Admin! Added to Party Ledger & Challans. ✓`, 'success');
    } catch (err: any) {
      console.error('Failed to approve challan:', err);
      showToast(err.message || 'Error approving challan', 'error');
    } finally {
      setUpdatingId(null);
    }
  };

  // Handler: 1-Click Mark as Delivered
  const handleMarkAsDelivered = async (challan: Challan) => {
    if (currentUser?.role === 'employee') {
      showToast('Staff are not authorized to change delivery status (View Only).', 'error');
      return;
    }
    try {
      setUpdatingId(challan.id);
      const targetPhone = resolveCustomerPhone(challan, customers, challans);

      // 1. Update Challan Status in Client context store & Server Database
      const deliveredAt = new Date().toISOString();
      const deliveredBy = currentUser?.name || currentUser?.username || 'Staff';

      // Single merged update & immediate authoritative server persistence
      const updated = await updateChallan(challan.id, {
        status: 'delivered',
        delivery_status: 'delivered',
        is_delivered: true,
        delivered_at: deliveredAt,
        delivered_by: deliveredBy,
        ...(targetPhone && !challan.customer_phone ? { customer_phone: targetPhone } : {}),
      });

      if (!updated || !(updated as any).__serverSaved) {
        await reloadAllData().catch(() => { });
        showToast(`Failed to sync delivery status for ${challan.challan_number} to cloud database. Please retry.`, 'error');
        return;
      }

      showToast(`Challan ${challan.challan_number} marked as DELIVERED & synced to Party Ledger! 🚚`, 'success');

      // 2. Open WhatsApp delivery notification (never silently skipped if profile is still hydrating)
      const effectiveProfile = profile || ({ business_name: 'Showhouse Decor Studio' } as any);
      const deliveredChallanSnapshot: Challan = {
        ...challan,
        status: 'delivered',
        customer_phone: targetPhone || challan.customer_phone,
        delivered_at: deliveredAt,
        delivered_by: deliveredBy,
      };

      if (targetPhone) {
        const sent = await shareDeliveryConfirmationViaWhatsApp({
          challan: deliveredChallanSnapshot,
          profile: effectiveProfile,
          phoneOverride: targetPhone,
          skipFallbackRedirect: true,
          onPopupBlocked: ({ phone, url, message }) => {
            setDeliveryWhatsAppModal({
              challan: deliveredChallanSnapshot,
              phone,
              url,
              message,
            });
          },
          onToast: showToast,
        });
        if (!sent) {
          setPhonePromptChallan(deliveredChallanSnapshot);
          setPromptPhoneNumber(targetPhone);
        }
      } else {
        // Open modal to prompt staff for WhatsApp number
        setPhonePromptChallan(deliveredChallanSnapshot);
        setPromptPhoneNumber('');
      }
    } catch (err: any) {
      console.error('Failed to mark delivery:', err);
      showToast(err.message || 'Error updating delivery status', 'error');
    } finally {
      setUpdatingId(null);
    }
  };

  // Handler: Mark Out for Delivery (In Transit)
  const handleMarkOutForDelivery = async (challan: Challan) => {
    if (currentUser?.role === 'employee') {
      showToast('Staff are not authorized to change delivery status (View Only).', 'error');
      return;
    }
    try {
      setUpdatingId(challan.id);
      await updateChallan(challan.id, {
        status: 'out_for_delivery',
        delivery_status: 'out_for_delivery',
        is_delivered: false,
      });
      showToast(`Challan ${challan.challan_number} is now OUT FOR DELIVERY (In Transit).`, 'info');
    } catch (err: any) {
      showToast(err.message || 'Failed to update status', 'error');
    } finally {
      setUpdatingId(null);
    }
  };

  // Handler: Update Delivery Status (Dropdown & Checkbox)
  const handleUpdateDeliveryStatus = async (
    challan: Challan,
    newStatus: ChallanStatus,
    confirmed?: boolean
  ) => {
    if (currentUser?.role === 'employee') {
      showToast('Staff are not authorized to change delivery status (View Only).', 'error');
      return;
    }
    try {
      setUpdatingId(challan.id);
      if (newStatus === 'approved' || confirmed === true) {
        await handleMarkAsApproved(challan);
        return;
      }
      if (newStatus === 'delivered') {
        await handleMarkAsDelivered(challan);
        return;
      }

      const now = new Date().toISOString();
      const updatedChallanData: Partial<Challan> = {
        status: newStatus,
        delivery_status: newStatus,
        is_delivered: newStatus === 'partially_delivered',
        is_approved: false,
        approved_at: null,
        approved_by: null,
        signed_copy_received: false,
        signed_copy_at: null,
        updated_at: now,
      };

      const updated = await updateChallan(challan.id, updatedChallanData);
      if (!updated || !(updated as any).__serverSaved) {
        await reloadAllData().catch(() => { });
        showToast(`Failed to update status for ${challan.challan_number} in cloud database. Please retry.`, 'error');
        return;
      }

      const statusLabels: Record<string, string> = {
        pending: 'Saved',
        out_for_delivery: 'Out for Delivery (In Transit)',
        delivered: 'Delivered',
        approved: 'Approve — Signed Copy Received',
        partially_delivered: 'Partially Delivered',
        cancelled: 'Cancelled',
        goods_returned: 'Goods Returned',
      };

      showToast(`Challan ${challan.challan_number} status updated to ${statusLabels[newStatus] || newStatus}`, 'info');
    } catch (err: any) {
      console.error('Failed to update status:', err);
      showToast(err.message || 'Error updating status', 'error');
    } finally {
      setUpdatingId(null);
    }
  };

  // Handler: Re-send WhatsApp Confirmation
  const handleResendWhatsApp = async (challan: Challan) => {
    const effectiveProfile = profile || ({ business_name: 'Showhouse Decor Studio' } as any);
    const targetPhone = resolveCustomerPhone(challan, customers, challans);
    if (!targetPhone) {
      setPhonePromptChallan(challan);
      setPromptPhoneNumber('');
      return;
    }

    const sent = await shareDeliveryConfirmationViaWhatsApp({
      challan,
      profile: effectiveProfile,
      phoneOverride: targetPhone,
      skipFallbackRedirect: true,
      onPopupBlocked: ({ phone, url, message }) => {
        setDeliveryWhatsAppModal({ challan, phone, url, message });
      },
      onToast: showToast,
    });
    if (!sent) {
      setPhonePromptChallan(challan);
      setPromptPhoneNumber(targetPhone);
    }
  };

  // Handler: Submit phone from prompt modal
  const handlePhonePromptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phonePromptChallan || !promptPhoneNumber.trim()) return;
    const phone = promptPhoneNumber.trim();
    const effectiveProfile = profile || ({ business_name: 'Showhouse Decor Studio' } as any);
    const targetChallan = { ...phonePromptChallan, customer_phone: phone };

    // Open WhatsApp immediately within user gesture submit handler
    const sent = await shareDeliveryConfirmationViaWhatsApp({
      challan: targetChallan,
      profile: effectiveProfile,
      phoneOverride: phone,
      skipFallbackRedirect: true,
      onPopupBlocked: ({ phone: p, url, message }) => {
        setDeliveryWhatsAppModal({ challan: targetChallan, phone: p, url, message });
      },
      onToast: showToast,
    });

    if (sent) {
      setPhonePromptChallan(null);
      setPromptPhoneNumber('');
    }

    // Save phone to challan in store in background
    updateChallan(phonePromptChallan.id, { customer_phone: phone }).catch(() => { });
  };

  // Handler: Undo Delivered Status (Admin only)
  const handleUndoDelivery = async (challan: Challan) => {
    if (!isAdmin()) {
      showToast('Only Admins can undo delivered status', 'error');
      return;
    }
    if (!confirm(`Reset Challan ${challan.challan_number} back to Pending Delivery? (It will be temporarily removed from the Ledger until delivered again)`)) {
      return;
    }

    try {
      setUpdatingId(challan.id);
      await updateChallanStatus(challan.id, 'pending');
      await updateChallan(challan.id, {
        status: 'pending',
        delivery_status: 'pending',
        is_delivered: false,
        delivered_at: null,
        delivered_by: null,
      });
      showToast(`Challan ${challan.challan_number} set back to Pending Delivery.`, 'info');
    } catch (err: any) {
      showToast(err.message || 'Failed to revert delivery', 'error');
    } finally {
      setUpdatingId(null);
    }
  };

  if (!mounted) {
    return null;
  }

  return (
    <div className="w-full space-y-4 pb-20">
      {/* ============================================================ */}
      {/* HEADER & TOP STATS BAR                                       */}
      {/* ============================================================ */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-orange-100 text-[#ea580c] flex items-center justify-center shadow-xs shrink-0">
              <Truck size={20} />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-2xl font-black text-surface-900 tracking-tight flex flex-wrap items-center gap-2">
                <span>Delivery Status &amp; Dispatch</span>
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 whitespace-nowrap">
                  Ledger Sync Active
                </span>
              </h1>
              <p className="text-xs text-surface-500">
                Mark challan deliveries, trigger customer WhatsApp notifications, and auto-sync into Party Ledgers.
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Link
            href="/bills"
            className="btn-secondary py-1.5 px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <FileText size={14} />
            <span>Delivery Bills</span>
          </Link>

          <Link
            href="/ledger"
            className="btn-primary py-1.5 px-3 text-xs font-semibold flex items-center gap-1.5 bg-[#ea580c] hover:bg-[#c2410c] text-white shadow-xs"
          >
            <BookOpen size={14} />
            <span>View Party Ledger</span>
          </Link>
        </div>
      </div>

      {/* Stats Counter Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {/* Pending Card */}
        <button
          type="button"
          onClick={() => setStatusTab('pending')}
          className={cn(
            'p-3.5 rounded-xl border text-left transition-all cursor-pointer bg-white shadow-2xs',
            statusTab === 'pending'
              ? 'border-amber-400 ring-2 ring-amber-100 bg-amber-50/20'
              : 'border-surface-200 hover:border-surface-300'
          )}
        >
          <div className="flex items-center justify-between text-amber-700 mb-1">
            <span className="text-[11px] font-bold uppercase tracking-wider">Saved Challans</span>
            <Clock size={16} />
          </div>
          <div className="text-2xl font-black text-surface-900">{stats.pending}</div>
          <div className="text-[10px] text-amber-600 font-medium mt-0.5">Saved & Awaiting dispatch</div>
        </button>

        {/* Out for Delivery Card */}
        <button
          type="button"
          onClick={() => setStatusTab('out_for_delivery')}
          className={cn(
            'p-3.5 rounded-xl border text-left transition-all cursor-pointer bg-white shadow-2xs',
            statusTab === 'out_for_delivery'
              ? 'border-blue-400 ring-2 ring-blue-100 bg-blue-50/20'
              : 'border-surface-200 hover:border-surface-300'
          )}
        >
          <div className="flex items-center justify-between text-blue-700 mb-1">
            <span className="text-[11px] font-bold uppercase tracking-wider">Out for Delivery</span>
            <Truck size={16} />
          </div>
          <div className="text-2xl font-black text-surface-900">{stats.outForDelivery}</div>
          <div className="text-[10px] text-blue-600 font-medium mt-0.5">In Transit to site</div>
        </button>

        {/* Delivered Card */}
        <button
          type="button"
          onClick={() => setStatusTab('delivered')}
          className={cn(
            'p-3.5 rounded-xl border text-left transition-all cursor-pointer bg-white shadow-2xs',
            statusTab === 'delivered'
              ? 'border-emerald-400 ring-2 ring-emerald-100 bg-emerald-50/20'
              : 'border-surface-200 hover:border-surface-300'
          )}
        >
          <div className="flex items-center justify-between text-emerald-700 mb-1">
            <span className="text-[11px] font-bold uppercase tracking-wider">Delivered</span>
            <CheckCircle2 size={16} />
          </div>
          <div className="text-2xl font-black text-emerald-700">{stats.delivered}</div>
          <div className="text-[10px] text-emerald-600 font-medium mt-0.5">Added to Party Ledger ✓</div>
        </button>

        {/* All Challans Card */}
        <button
          type="button"
          onClick={() => setStatusTab('all')}
          className={cn(
            'p-3.5 rounded-xl border text-left transition-all cursor-pointer bg-white shadow-2xs',
            statusTab === 'all'
              ? 'border-surface-400 ring-2 ring-surface-100 bg-surface-50'
              : 'border-surface-200 hover:border-surface-300'
          )}
        >
          <div className="flex items-center justify-between text-surface-600 mb-1">
            <span className="text-[11px] font-bold uppercase tracking-wider">Total Challans</span>
            <Package size={16} />
          </div>
          <div className="text-2xl font-black text-surface-900">{stats.total}</div>
          <div className="text-[10px] text-surface-500 font-medium mt-0.5">All active records</div>
        </button>
      </div>

      {/* ============================================================ */}
      {/* FILTER & SEARCH TOOLBAR (FULL-WIDTH, ZERO OVERFLOW)          */}
      {/* ============================================================ */}
      <div className="card p-3 sm:p-4 bg-white border border-surface-200 shadow-xs space-y-3">
        {/* Top Row: Search & Customer Filter */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-surface-400 pointer-events-none"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Challan No, Customer, Phone, Site..."
              className="input pl-9 pr-8 text-xs w-full py-2"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-surface-400 hover:text-surface-600"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <select
            value={selectedCustomerId}
            onChange={(e) => setSelectedCustomerId(e.target.value)}
            className="select text-xs py-2 w-full sm:w-60 shrink-0"
          >
            <option value="all">All Customers</option>
            {(() => {
              if (currentUser?.role !== 'employee') {
                return customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name || c.business_name}
                  </option>
                ));
              }
              const activeCustIds = new Set(
                activeChallans.map((c) => (c.customer_id || '').toLowerCase()).filter(Boolean)
              );
              const activeCustNames = new Set(
                activeChallans.map((c) => (c.customer_name || '').toLowerCase().trim()).filter(Boolean)
              );
              const uName = (currentUser.name || '').toLowerCase().trim();
              const uUser = (currentUser.username || '').toLowerCase().trim();
              return customers
                .filter((c) => {
                  const cId = (c.id || '').toLowerCase();
                  const cName = (c.name || c.business_name || '').toLowerCase().trim();
                  const cr = ((c as any).created_by || '').toLowerCase().trim();
                  const uid = ((c as any).user_id || '').toLowerCase().trim();
                  return (
                    activeCustIds.has(cId) ||
                    activeCustNames.has(cName) ||
                    (uUser && (cr === uUser || uid === uUser)) ||
                    (uName && (cr.includes(uName) || uid.includes(uName)))
                  );
                })
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name || c.business_name}
                  </option>
                ));
            })()}
          </select>
        </div>

        {/* Second Row: Wrapping Status Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5 bg-surface-100/80 p-1.5 rounded-xl">
          <button
            type="button"
            onClick={() => setStatusTab('all')}
            className={cn(
              'px-2.5 py-1 text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer',
              statusTab === 'all'
                ? 'bg-white text-surface-900 shadow-xs'
                : 'text-surface-600 hover:text-surface-900'
            )}
          >
            All ({stats.total})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('pending')}
            className={cn(
              'px-2.5 py-1 text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer',
              statusTab === 'pending'
                ? 'bg-white text-amber-800 shadow-xs'
                : 'text-surface-600 hover:text-surface-900'
            )}
          >
            Saved ({stats.pending})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('out_for_delivery')}
            className={cn(
              'px-2.5 py-1 text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer',
              statusTab === 'out_for_delivery'
                ? 'bg-white text-blue-700 shadow-xs'
                : 'text-surface-600 hover:text-surface-900'
            )}
          >
            Out for Delivery ({stats.outForDelivery})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('delivered')}
            className={cn(
              'px-2.5 py-1 text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer',
              statusTab === 'delivered'
                ? 'bg-white text-emerald-800 shadow-xs'
                : 'text-surface-600 hover:text-surface-900'
            )}
          >
            Delivered ({stats.delivered})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('approved')}
            className={cn(
              'px-2.5 py-1 text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer',
              statusTab === 'approved'
                ? 'bg-white text-indigo-800 shadow-xs'
                : 'text-surface-600 hover:text-surface-900'
            )}
          >
            Signed Copy Received ({stats.approved})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('partially_delivered')}
            className={cn(
              'px-2.5 py-1 text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer',
              statusTab === 'partially_delivered'
                ? 'bg-white text-teal-800 shadow-xs'
                : 'text-surface-600 hover:text-surface-900'
            )}
          >
            Partially Delivered ({stats.partiallyDelivered})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('cancelled')}
            className={cn(
              'px-2.5 py-1 text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer',
              statusTab === 'cancelled'
                ? 'bg-white text-rose-800 shadow-xs'
                : 'text-surface-600 hover:text-surface-900'
            )}
          >
            Cancelled ({stats.cancelled})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('goods_returned')}
            className={cn(
              'px-2.5 py-1 text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer',
              statusTab === 'goods_returned'
                ? 'bg-white text-purple-800 shadow-xs'
                : 'text-surface-600 hover:text-surface-900'
            )}
          >
            Goods Returned ({stats.goodsReturned})
          </button>
        </div>
      </div>

      {/* ============================================================ */}
      {/* CHALLANS TABLE / CARD LIST                                   */}
      {/* ============================================================ */}
      {filteredChallans.length === 0 ? (
        <div className="card p-12 text-center border border-dashed border-surface-300 bg-white space-y-3">
          <div className="w-12 h-12 rounded-full bg-surface-100 text-surface-400 flex items-center justify-center mx-auto">
            <Truck size={24} />
          </div>
          <h3 className="font-bold text-sm text-surface-800">No Challans Found</h3>
          <p className="text-xs text-surface-500 max-w-sm mx-auto">
            No challans match the current filter criteria for status: <b>{statusTab}</b>.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Desktop Table: Fixed Full-Width Layout with ZERO Horizontal Scroll */}
          <div className="hidden lg:block card bg-white border border-surface-200 overflow-hidden shadow-xs">
            <table className="w-full table-fixed text-left text-xs border-collapse">
              <thead>
                <tr className="bg-surface-50 border-b border-surface-200 text-surface-600 font-bold uppercase text-[10px] tracking-wider">
                  <th className="py-2.5 px-3 w-[13%]">Challan / PO</th>
                  <th className="py-2.5 px-3 w-[22%]">Customer &amp; Site</th>
                  <th className="py-2.5 px-3 w-[18%]">Items &amp; Qty</th>
                  <th className="py-2.5 px-3 w-[11%] text-right">Amount (₹)</th>
                  <th className="py-2.5 px-3 w-[21%] text-center">Delivery Status</th>
                  <th className="py-2.5 px-3 w-[15%] text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-100">
                {filteredChallans.map((c) => {
                  const isApproved = c.status === 'approved' || Boolean(c.is_approved);
                  const isDelivered =
                    c.status === 'delivered' ||
                    (c as any).delivery_status === 'delivered' ||
                    Boolean(c.is_delivered);
                  const isOut = c.status === 'out_for_delivery';
                  const isUpdating = updatingId === c.id;
                  const targetPhone = resolveCustomerPhone(c, customers, challans);

                  const itemsCount = Array.isArray(c.items) ? c.items.length : 0;
                  const firstItem = c.items?.[0]?.item_description || '';
                  const moreItems = itemsCount > 1 ? ` +${itemsCount - 1} more` : '';
                  const gstText =
                    c.apply_gst && c.apply_additional_9
                      ? 'Inc. 18%+9% GST'
                      : c.apply_gst
                        ? 'Inc. 18% GST'
                        : c.apply_additional_9
                          ? 'Inc. 9% GST'
                          : 'Non-GST';

                  return (
                    <tr
                      key={c.id}
                      className={cn(
                        'hover:bg-surface-50/70 transition-colors',
                        isDelivered && 'bg-emerald-50/20'
                      )}
                    >
                      {/* Challan & Date */}
                      <td className="py-3 px-3 align-top">
                        <div className="font-extrabold text-surface-900 truncate">
                          <Link
                            href={`/challans/${c.id}`}
                            className="hover:text-[#ea580c] transition-colors underline decoration-dotted"
                          >
                            {c.challan_number || c.reference_number}
                          </Link>
                        </div>
                        <div className="text-[10px] text-surface-500 mt-0.5 flex items-center gap-1">
                          <Calendar size={10} className="shrink-0" />
                          <span className="truncate">{formatDateIndian(c.challan_date || c.created_at)}</span>
                        </div>
                        {c.reference_number && c.reference_number !== c.challan_number && (
                          <div className="text-[10px] text-surface-400 mt-0.5 truncate" title={c.reference_number}>
                            PO: {c.reference_number}
                          </div>
                        )}
                      </td>

                      {/* Customer & Site */}
                      <td className="py-3 px-3 align-top">
                        <div className="font-bold text-surface-900 truncate" title={c.customer_name}>
                          {c.customer_name}
                        </div>
                        <div
                          className="text-[11px] text-surface-500 mt-0.5 flex items-center gap-1 min-w-0"
                          title={c.site_name || c.delivery_address || 'Main Address'}
                        >
                          <MapPin size={10} className="shrink-0 text-surface-400" />
                          <span className="truncate">
                            {c.site_name || c.delivery_address || 'Main Address'}
                          </span>
                        </div>
                        {targetPhone && (
                          <div className="text-[11px] text-emerald-700 mt-0.5 flex items-center gap-1 font-medium truncate">
                            <Phone size={10} className="shrink-0" />
                            <span className="truncate">{targetPhone}</span>
                          </div>
                        )}
                      </td>

                      {/* Items & Qty */}
                      <td className="py-3 px-3 align-top">
                        <div className="font-bold text-surface-800 truncate">
                          {c.total_quantity || 0} sheets / items
                        </div>
                        <div className="text-[11px] text-surface-500 truncate mt-0.5" title={firstItem}>
                          {firstItem ? `${firstItem}${moreItems}` : `${itemsCount} line items`}
                        </div>
                      </td>

                      {/* Amount */}
                      <td className="py-3 px-3 align-top text-right">
                        <div className="font-black text-surface-900 truncate">
                          ₹{Number(c.total_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                        </div>
                        <div className="text-[10px] text-surface-400 mt-0.5 truncate">
                          {gstText}
                        </div>
                      </td>

                      {/* Delivery Status & Dropdown (Checkbox + 7 Status Options) */}
                      <td className="py-3 px-3 align-top">
                        {currentUser?.role === 'employee' ? (
                          <div className="space-y-1 bg-surface-50 p-2 rounded-lg border border-surface-200">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={cn(
                                  "px-2 py-0.5 rounded-md border text-[11px] font-bold inline-block shadow-2xs",
                                  isApproved
                                    ? "bg-indigo-50 text-indigo-800 border-indigo-300"
                                    : isDelivered
                                      ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                                      : isOut
                                        ? "bg-blue-50 text-blue-800 border-blue-300"
                                        : c.status === 'partially_delivered'
                                          ? "bg-teal-50 text-teal-800 border-teal-300"
                                          : c.status === 'cancelled'
                                            ? "bg-rose-50 text-rose-800 border-rose-300"
                                            : c.status === 'goods_returned'
                                              ? "bg-purple-50 text-purple-800 border-purple-300"
                                              : "bg-amber-50 text-amber-800 border-amber-300"
                                )}
                              >
                                {isApproved
                                  ? 'Approve — Signed Copy'
                                  : isDelivered
                                    ? 'Delivered'
                                    : isOut
                                      ? 'Out for Delivery'
                                      : c.status === 'partially_delivered'
                                        ? 'Partially Delivered'
                                        : c.status === 'cancelled'
                                          ? 'Cancelled'
                                          : c.status === 'goods_returned'
                                            ? 'Goods Returned'
                                            : 'Saved'}
                              </span>
                            </div>
                            <div className="text-[10px] text-zinc-400 font-semibold italic">
                              🔒 View Only (Staff Access)
                            </div>
                            {(isApproved || isDelivered) && (
                              <div className="text-[10px] text-emerald-700 font-bold flex items-center gap-1 pt-0.5">
                                <CheckCircle2 size={11} className="text-emerald-600" />
                                <span>In Party Ledger ✓</span>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="space-y-1.5 bg-surface-50/80 p-2 rounded-lg border border-surface-200">
                            <label className="flex items-center gap-1.5 cursor-pointer font-bold text-zinc-900 select-none text-[11px]">
                              <input
                                type="checkbox"
                                checked={isApproved}
                                disabled={isUpdating}
                                onChange={(e) => {
                                  const isChecked = e.target.checked;
                                  handleUpdateDeliveryStatus(c, isChecked ? 'approved' : 'pending', isChecked);
                                }}
                                className="w-3.5 h-3.5 rounded text-emerald-600 focus:ring-emerald-400 cursor-pointer disabled:opacity-50 shrink-0"
                              />
                              <span className="truncate">Signed Copy Received</span>
                            </label>

                            <div className="flex items-center gap-1 min-w-0">
                              <select
                                value={c.status || 'pending'}
                                disabled={isUpdating}
                                onChange={(e) => {
                                  const newStatus = e.target.value as ChallanStatus;
                                  handleUpdateDeliveryStatus(c, newStatus, newStatus === 'approved');
                                }}
                                className={cn(
                                  "px-2 py-0.5 rounded-md border text-[11px] font-bold shadow-2xs cursor-pointer w-full min-w-0",
                                  isApproved
                                    ? "bg-indigo-50 text-indigo-800 border-indigo-300"
                                    : isDelivered
                                      ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                                      : isOut
                                        ? "bg-blue-50 text-blue-800 border-blue-300"
                                        : c.status === 'partially_delivered'
                                          ? "bg-teal-50 text-teal-800 border-teal-300"
                                          : c.status === 'cancelled'
                                            ? "bg-rose-50 text-rose-800 border-rose-300"
                                            : c.status === 'goods_returned'
                                              ? "bg-purple-50 text-purple-800 border-purple-300"
                                              : "bg-amber-50 text-amber-800 border-amber-300"
                                )}
                              >
                                <option value="pending">Saved</option>
                                <option value="out_for_delivery">Out for Delivery</option>
                                <option value="delivered">Delivered</option>
                                <option value="approved">Approve — Signed Copy Received</option>
                                <option value="partially_delivered">Partially Delivered</option>
                                <option value="cancelled">Cancelled</option>
                                <option value="goods_returned">Goods Returned</option>
                              </select>
                            </div>

                            {(isApproved || isDelivered) && (
                              <div className="text-[10px] text-emerald-700 font-bold flex items-center gap-1 truncate">
                                <CheckCircle2 size={10} className="text-emerald-600 shrink-0" />
                                <span className="truncate">
                                  In Ledger ✓ {(c.approved_at || c.delivered_at) ? `(${formatDateIndian((c.approved_at || c.delivered_at)!)})` : ''}
                                </span>
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Actions (Compact Wrapping Buttons, Always 100% Inside Card) */}
                      <td className="py-3 px-2.5 align-top text-right">
                        {currentUser?.role === 'employee' ? (
                          <div className="flex flex-wrap items-center justify-end gap-1">
                            <Link
                              href={`/challans/${c.id}`}
                              className="py-1 px-2 bg-surface-100 hover:bg-surface-200 text-surface-800 font-bold rounded-lg text-[11px] flex items-center gap-1 border border-surface-300 transition-colors"
                              title="View official challan details"
                            >
                              <Eye size={11} />
                              <span>View</span>
                            </Link>
                            {targetPhone && (
                              <button
                                type="button"
                                onClick={() => handleResendWhatsApp(c)}
                                className="py-1 px-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold rounded-lg text-[11px] flex items-center gap-1 border border-emerald-200 transition-colors cursor-pointer"
                                title="Share delivery confirmation on WhatsApp"
                              >
                                <Send size={11} />
                                <span>WA</span>
                              </button>
                            )}
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-end gap-1">
                            {!isApproved ? (
                              <>
                                <button
                                  type="button"
                                  disabled={isUpdating}
                                  onClick={() => handleMarkAsApproved(c)}
                                  className="py-1 px-2 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-bold rounded-lg text-[11px] flex items-center gap-1 shadow-xs transition-all cursor-pointer disabled:opacity-50"
                                  title="Admin: Mark Approved — Signed Copy Received and add to Party Ledger"
                                >
                                  {isUpdating ? (
                                    <span>Saving...</span>
                                  ) : (
                                    <>
                                      <CheckCircle2 size={11} />
                                      <span>Approve</span>
                                    </>
                                  )}
                                </button>

                                {!isOut && (
                                  <button
                                    type="button"
                                    disabled={isUpdating}
                                    onClick={() => handleMarkOutForDelivery(c)}
                                    className="py-1 px-2 bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold rounded-lg text-[11px] flex items-center gap-1 border border-blue-200 transition-colors cursor-pointer"
                                    title="Mark Out for Delivery (In Transit)"
                                  >
                                    <Truck size={11} />
                                    <span>Out</span>
                                  </button>
                                )}

                                {!isDelivered && (
                                  <button
                                    type="button"
                                    disabled={isUpdating}
                                    onClick={() => handleMarkAsDelivered(c)}
                                    className="py-1 px-2 bg-teal-50 hover:bg-teal-100 text-teal-800 font-semibold rounded-lg text-[11px] flex items-center gap-1 border border-teal-200 transition-colors cursor-pointer"
                                    title="Mark Delivered & send WhatsApp"
                                  >
                                    <Check size={11} />
                                    <span>Delivered</span>
                                  </button>
                                )}

                                {c.status === 'goods_returned' && (
                                  <Link
                                    href={`/returns`}
                                    className="py-1 px-2 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-lg text-[11px] flex items-center gap-1 shadow-2xs transition-colors"
                                    title="View Return Note & Issue Replacement Challan"
                                  >
                                    <RotateCcw size={11} />
                                    <span>Return</span>
                                  </Link>
                                )}
                              </>
                            ) : (
                              <>
                                {!isDelivered && (
                                  <button
                                    type="button"
                                    disabled={isUpdating}
                                    onClick={() => handleMarkAsDelivered(c)}
                                    className="py-1 px-2 bg-blue-50 hover:bg-blue-100 text-blue-700 font-bold rounded-lg text-[11px] flex items-center gap-1 border border-blue-200 transition-colors cursor-pointer"
                                    title="Mark Delivered & send customer WhatsApp notification"
                                  >
                                    <Truck size={11} />
                                    <span>Delivered</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => handleResendWhatsApp(c)}
                                  className="py-1 px-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold rounded-lg text-[11px] flex items-center gap-1 border border-emerald-200 transition-colors cursor-pointer"
                                  title="Re-send delivery confirmation message on WhatsApp"
                                >
                                  <Send size={11} />
                                  <span>WA</span>
                                </button>

                                <Link
                                  href={`/ledger?party=${encodeURIComponent(c.customer_id || c.customer_name)}`}
                                  className="py-1 px-2 bg-orange-50 hover:bg-orange-100 text-[#ea580c] font-bold rounded-lg text-[11px] flex items-center gap-1 border border-orange-200 transition-colors"
                                  title="View customer's Party Ledger"
                                >
                                  <BookOpen size={11} />
                                  <span>Ledger</span>
                                </Link>

                                {isAdmin() && (
                                  <button
                                    type="button"
                                    onClick={() => handleUndoDelivery(c)}
                                    className="p-1 text-surface-400 hover:text-rose-600 rounded-md transition-colors cursor-pointer"
                                    title="Admin: Revert approval status to Pending"
                                  >
                                    <RotateCcw size={12} />
                                  </button>
                                )}
                              </>
                            )}

                            <button
                              type="button"
                              onClick={async () => {
                                if (!profile) return;
                                const confirmed = await ensureChallanConfirmedBeforeOutput(c, {
                                  onToast: showToast,
                                  onUpdated: (res) => updateChallan(res.id, { challan_number: res.challan_number, pi_number: res.pi_number, status: res.status, updated_at: res.updated_at, skipServerSync: true }),
                                });
                                if (!confirmed) return;
                                downloadChallanPDF({
                                  challan: confirmed,
                                  items: confirmed.items || [],
                                  profile,
                                });
                              }}
                              className="p-1 text-surface-500 hover:text-surface-900 hover:bg-surface-100 rounded-lg transition-colors cursor-pointer"
                              title="Download / Print A5 Challan PDF"
                            >
                              <Eye size={13} />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile & Tablet Clean Card Layout (Zero Horizontal Scroll) */}
          <div className="lg:hidden space-y-2.5">
            {filteredChallans.map((c) => {
              const isApproved = c.status === 'approved' || Boolean(c.is_approved);
              const isDelivered =
                c.status === 'delivered' ||
                (c as any).delivery_status === 'delivered' ||
                Boolean(c.is_delivered);
              const isOut = c.status === 'out_for_delivery';
              const isUpdating = updatingId === c.id;
              const targetPhone = resolveCustomerPhone(c, customers, challans);
              const itemsCount = Array.isArray(c.items) ? c.items.length : 0;
              const firstItem = c.items?.[0]?.item_description || '';
              const moreItems = itemsCount > 1 ? ` +${itemsCount - 1} more` : '';

              return (
                <div
                  key={c.id}
                  className={cn(
                    'card p-3.5 bg-white border border-surface-200 shadow-xs space-y-2.5',
                    isDelivered && 'border-emerald-200 bg-emerald-50/15'
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link
                        href={`/challans/${c.id}`}
                        className="font-black text-sm text-surface-900 hover:text-[#ea580c] underline decoration-dotted"
                      >
                        {c.challan_number || c.reference_number}
                      </Link>
                      <div className="text-[11px] text-surface-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                        <span>{formatDateIndian(c.challan_date || c.created_at)}</span>
                        {c.reference_number && c.reference_number !== c.challan_number && (
                          <span>• PO: {c.reference_number}</span>
                        )}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-black text-sm text-surface-900">
                        ₹{Number(c.total_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                      </div>
                      <div className="text-[10px] text-surface-500">
                        {c.total_quantity || 0} items
                      </div>
                    </div>
                  </div>

                  <div className="text-xs border-t border-surface-100 pt-2 space-y-1">
                    <div className="font-bold text-surface-900 truncate">{c.customer_name}</div>
                    <div className="text-[11px] text-surface-500 truncate flex items-center gap-1">
                      <MapPin size={11} className="shrink-0" />
                      <span className="truncate">{c.site_name || c.delivery_address || 'Main Address'}</span>
                    </div>
                    {targetPhone && (
                      <div className="text-[11px] text-emerald-700 font-medium flex items-center gap-1">
                        <Phone size={10} />
                        <span>{targetPhone}</span>
                      </div>
                    )}
                    <div className="text-[11px] text-surface-500 truncate">
                      {firstItem ? `${firstItem}${moreItems}` : `${itemsCount} line items`}
                    </div>
                  </div>

                  {currentUser?.role !== 'employee' ? (
                    <div className="space-y-2 pt-2 border-t border-surface-100">
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-900">
                          <input
                            type="checkbox"
                            checked={isApproved}
                            disabled={isUpdating}
                            onChange={(e) => {
                              const isChecked = e.target.checked;
                              handleUpdateDeliveryStatus(c, isChecked ? 'approved' : 'pending', isChecked);
                            }}
                            className="w-4 h-4 rounded text-emerald-600"
                          />
                          <span>Signed Copy</span>
                        </label>
                        <select
                          value={c.status || 'pending'}
                          disabled={isUpdating}
                          onChange={(e) => {
                            const newStatus = e.target.value as ChallanStatus;
                            handleUpdateDeliveryStatus(c, newStatus, newStatus === 'approved');
                          }}
                          className="select py-1 px-2 text-xs font-bold flex-1 max-w-[200px]"
                        >
                          <option value="pending">Saved</option>
                          <option value="out_for_delivery">Out for Delivery</option>
                          <option value="delivered">Delivered</option>
                          <option value="approved">Approve — Signed Copy Received</option>
                          <option value="partially_delivered">Partially Delivered</option>
                          <option value="cancelled">Cancelled</option>
                          <option value="goods_returned">Goods Returned</option>
                        </select>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {!isApproved && (
                          <button
                            type="button"
                            disabled={isUpdating}
                            onClick={() => handleMarkAsApproved(c)}
                            className="flex-1 py-1.5 px-2.5 bg-emerald-600 text-white font-bold rounded-lg text-xs flex items-center justify-center gap-1"
                          >
                            <CheckCircle2 size={13} />
                            <span>{isUpdating ? 'Saving...' : 'Approve'}</span>
                          </button>
                        )}
                        {!isOut && !isApproved && (
                          <button
                            type="button"
                            disabled={isUpdating}
                            onClick={() => handleMarkOutForDelivery(c)}
                            className="py-1.5 px-2.5 bg-blue-50 text-blue-700 border border-blue-200 font-bold rounded-lg text-xs flex items-center gap-1"
                          >
                            <Truck size={13} />
                            <span>Out</span>
                          </button>
                        )}
                        {!isDelivered && (
                          <button
                            type="button"
                            disabled={isUpdating}
                            onClick={() => handleMarkAsDelivered(c)}
                            className="py-1.5 px-2.5 bg-teal-50 text-teal-800 border border-teal-200 font-bold rounded-lg text-xs flex items-center gap-1"
                          >
                            <Check size={13} />
                            <span>Delivered</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleResendWhatsApp(c)}
                          className="py-1.5 px-2.5 bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold rounded-lg text-xs flex items-center gap-1"
                        >
                          <Send size={12} />
                          <span>WA</span>
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (!profile) return;
                            const confirmed = await ensureChallanConfirmedBeforeOutput(c, {
                              onToast: showToast,
                              onUpdated: (res) => updateChallan(res.id, { challan_number: res.challan_number, pi_number: res.pi_number, status: res.status, updated_at: res.updated_at, skipServerSync: true }),
                            });
                            if (!confirmed) return;
                            downloadChallanPDF({ challan: confirmed, items: confirmed.items || [], profile });
                          }}
                          className="py-1.5 px-2.5 bg-surface-100 text-surface-700 rounded-lg text-xs font-bold flex items-center gap-1"
                        >
                          <Eye size={13} />
                          <span>PDF</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-surface-100">
                      <span className="text-[11px] font-bold text-surface-700 uppercase">
                        Status: {c.status || 'Saved'}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Link
                          href={`/challans/${c.id}`}
                          className="py-1 px-2.5 bg-surface-100 text-surface-800 rounded-lg text-xs font-bold"
                        >
                          View
                        </Link>
                        {targetPhone && (
                          <button
                            type="button"
                            onClick={() => handleResendWhatsApp(c)}
                            className="py-1 px-2.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg text-xs font-bold"
                          >
                            WhatsApp
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL: PROMPT FOR CUSTOMER WHATSAPP NUMBER                   */}
      {/* ============================================================ */}
      {phonePromptChallan && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full border border-surface-200 p-5 space-y-4 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-surface-100">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-emerald-100 text-emerald-700 rounded-xl">
                  <Truck size={18} />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-surface-900">
                    Send Delivery Confirmation
                  </h3>
                  <p className="text-[11px] text-surface-500">
                    Challan: {phonePromptChallan.challan_number}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPhonePromptChallan(null)}
                className="text-surface-400 hover:text-surface-600 p-1 rounded-lg"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handlePhonePromptSubmit} className="space-y-3">
              <p className="text-xs text-surface-600 leading-relaxed">
                Enter the customer&apos;s WhatsApp mobile number for{' '}
                <b>{phonePromptChallan.customer_name}</b> to send the delivery confirmation:
              </p>

              <div>
                <label className="block text-[11px] font-bold text-surface-700 mb-1">
                  Customer WhatsApp Number <span className="text-rose-500">*</span>
                </label>
                <input
                  type="tel"
                  required
                  autoFocus
                  value={promptPhoneNumber}
                  onChange={(e) => setPromptPhoneNumber(e.target.value)}
                  placeholder="e.g. 9876543210 or +91 9876543210"
                  className="input text-xs w-full"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-surface-100">
                <button
                  type="button"
                  onClick={() => setPhonePromptChallan(null)}
                  className="btn-secondary py-1.5 px-3 text-xs font-semibold"
                >
                  Skip WhatsApp
                </button>
                <button
                  type="submit"
                  className="btn-primary py-1.5 px-4 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5"
                >
                  <Send size={13} />
                  <span>Open WhatsApp</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL: 1-TAP WHATSAPP DELIVERY CONFIRMATION (POPUP-SAFE)     */}
      {/* ============================================================ */}
      {deliveryWhatsAppModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full border border-surface-200 p-5 space-y-4 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-surface-100">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-emerald-100 text-emerald-700 rounded-xl">
                  <Send size={18} />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-surface-900">
                    Send Delivery WhatsApp Message
                  </h3>
                  <p className="text-[11px] text-surface-500">
                    {deliveryWhatsAppModal.challan.challan_number} • {deliveryWhatsAppModal.phone}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDeliveryWhatsAppModal(null)}
                className="text-surface-400 hover:text-surface-600 p-1 rounded-lg"
              >
                <X size={16} />
              </button>
            </div>

            <div className="space-y-2">
              <p className="text-xs text-surface-600">
                Challan marked as <b>Delivered</b>. Tap below to open WhatsApp directly with the pre-filled delivery message for <b>{deliveryWhatsAppModal.challan.customer_name}</b>:
              </p>
              <pre className="text-[11px] leading-relaxed bg-surface-50 border border-surface-200 rounded-xl p-3 max-h-44 overflow-y-auto whitespace-pre-wrap font-sans text-surface-800">
                {deliveryWhatsAppModal.message}
              </pre>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-surface-100">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(deliveryWhatsAppModal.message);
                    showToast('Delivery message copied to clipboard!', 'success');
                  } catch {
                    showToast('Could not copy message', 'error');
                  }
                }}
                className="btn-secondary py-1.5 px-3 text-xs font-semibold"
              >
                Copy Message
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDeliveryWhatsAppModal(null)}
                  className="btn-secondary py-1.5 px-3 text-xs font-semibold"
                >
                  Close
                </button>
                <a
                  href={deliveryWhatsAppModal.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setTimeout(() => setDeliveryWhatsAppModal(null), 300)}
                  className="btn-primary py-1.5 px-4 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5"
                >
                  <ExternalLink size={13} />
                  <span>Open WhatsApp</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
