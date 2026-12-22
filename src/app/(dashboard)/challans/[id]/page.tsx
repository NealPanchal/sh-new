'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useApp } from '@/lib/context';
import {
  ArrowLeft,
  Printer,
  Download,
  Send,
  Edit,
  Copy,
  Ban,
  CheckCircle2,
  Clock,
  Phone,
  MapPin,
  FileText,
  AlertCircle,
  Share2,
  Receipt,
  Trash2,
  Truck,
  WalletCards,
  RotateCcw,
  CheckSquare,
  Square,
  Building2,
  Lock,
  X,
} from 'lucide-react';
import { formatDateIndian, formatINR, formatPhone, amountToWords, cn, resolveSmartBackPath } from '@/lib/utils';
import { Challan, ChallanStatus, PaymentMode } from '@/types';
import { getCurrentUser, isEmployee, isAdmin } from '@/lib/auth';
import {
  downloadChallanPDF,
  printChallanPDF,
  downloadInternalChallanPDF,
  printInternalChallanPDF,
} from '@/lib/pdf';
import { ChallanGoodsReturnModal } from '@/components/challans/challan-goods-return-modal';
import {
  getPendingSyncChallanIds,
  ensureChallanConfirmedBeforeOutput,
  isChallanServerConfirmedForOutput,
  markServerConfirmedChallan,
} from '@/lib/firebase-service';
import {
  openWhatsApp,
  generateShareMessage,
  tryNativeShare,
  shareChallanViaWhatsApp,
  shareDeliveryConfirmationViaWhatsApp,
  resolveCustomerPhone,
} from '@/lib/whatsapp';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DeliveryMemoBill } from '@/components/challans/delivery-memo-bill';
import { PaidRubberStamp } from '@/components/accounting/paid-rubber-stamp';
import { OfficialChallanDocument } from '@/components/challan/official-challan-document';

export default function ChallanDetailPage() {
  const params = useParams();
  const router = useRouter();
  const challanId = params.id as string;

  const {
    getChallan,
    profile,
    customers,
    updateChallan,
    updateChallanStatus,
    updateShareStatus,
    duplicateChallan,
    deleteChallan,
    showToast,
    isLoading,
    challans: liveChallans,
    dataVersion,
  } = useApp();

  const [mounted, setMounted] = useState(false);
  const [pageLoading, setPageLoading] = useState(true);
  const [challan, setChallan] = useState<Challan | null>(null);
  const [cloudVerifyChecked, setCloudVerifyChecked] = useState(false);
  const [confirmingCloud, setConfirmingCloud] = useState(false);
  const [confirmTick, setConfirmTick] = useState(0);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showPhoneModal, setShowPhoneModal] = useState(false);
  const [phoneInput, setPhoneInput] = useState('');
  const [viewMode, setViewMode] = useState<'challan' | 'pi' | 'office'>('challan');
  const [activeDocType, setActiveDocType] = useState<'DELIVERY CHALLAN' | 'PROFORMA INVOICE'>('DELIVERY CHALLAN');
  const [showGoodsReturnModal, setShowGoodsReturnModal] = useState(false);

  // Payment Received Modal State
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMode, setPayMode] = useState<PaymentMode>('upi');
  const [payRef, setPayRef] = useState('');
  const [payDate, setPayDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [payNotes, setPayNotes] = useState('');
  const [recordingPay, setRecordingPay] = useState(false);

  // Delivery status management
  const [deliveryRemarks, setDeliveryRemarks] = useState('');
  const [updatingDelivery, setUpdatingDelivery] = useState(false);

  const currentUser = getCurrentUser();
  const isEmp = currentUser?.role === 'employee';
  const isApproved = Boolean(
    challan?.is_approved ||
    challan?.status === 'approved' ||
    challan?.status === 'delivered' ||
    challan?.status === 'final'
  );
  const challanSettlement = useMemo(() => {
    const total = Math.max(0, Number(challan?.total_amount) || 0);
    const adv = Math.max(0, Number(challan?.advance_payment) || 0);
    const paidRecorded = Math.max(0, Number(challan?.paid_amount) || 0);
    const settled = Math.max(paidRecorded, adv);
    const remaining = Math.max(0, Math.round((total - settled) * 100) / 100);
    const paid = Boolean(
      challan?.payment_status === 'paid' ||
      (total > 0 && settled + 0.01 >= total)
    );
    return { total, adv, paidRecorded, settled, remaining, paid };
  }, [challan]);

  const isChallanPaid = challanSettlement.paid;
  // Only Administrator can edit or delete challan data
  const canEdit = !isEmp;

  const matchedCustomer = useMemo(() => {
    if (!challan) return null;
    return (
      (customers || []).find(
        (c) =>
          c.id === challan.customer_id ||
          c.name?.toLowerCase() === challan.customer_name?.toLowerCase() ||
          c.business_name?.toLowerCase() === challan.customer_name?.toLowerCase()
      ) || challan.customer || null
    );
  }, [challan, customers]);

  const handleUpdateDeliveryStatus = async (
    newStatus: ChallanStatus,
    confirmed?: boolean,
    remarks?: string
  ) => {
    if (!challan) return;
    if (isEmp) {
      showToast('Staff can only view delivery status and cannot change it.', 'error');
      return;
    }
    try {
      setUpdatingDelivery(true);
      const now = new Date().toISOString();
      const confirmedBy = currentUser?.name || challan.prepared_by || 'Staff';

      const updatePayload: Partial<Challan> = {
        status: newStatus,
        delivery_status: newStatus,
        updated_at: now,
      };

      if (newStatus === 'delivered' || confirmed) {
        updatePayload.is_delivered = true;
        updatePayload.delivered_at = now;
        updatePayload.delivery_confirmed_at = now;
        updatePayload.delivery_confirmed_by = confirmedBy;
        updatePayload.delivered_by = confirmedBy;
        if (remarks) updatePayload.delivery_remarks = remarks;
      }

      const updated = await updateChallan(challan.id, updatePayload);
      if (updated) {
        setChallan({ ...challan, ...updated });
        showToast(`Delivery status updated to ${newStatus.replace('_', ' ').toUpperCase()}!`, 'success');
      }
    } catch (err: any) {
      showToast('Error updating delivery status', 'error');
    } finally {
      setUpdatingDelivery(false);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challan) return;
    const numAmt = Number(payAmount);
    if (!numAmt || numAmt <= 0) {
      showToast('Please enter a valid positive payment amount', 'error');
      return;
    }

    try {
      setRecordingPay(true);
      const { getClientAuthToken } = await import('@/lib/auth');
      const token = getClientAuthToken();

      const payload = {
        customer_id: challan.customer_id,
        customer_name: challan.customer_name,
        site_id: challan.site_id || undefined,
        site_name: challan.site_name || undefined,
        challan_id: challan.id,
        challan_number: challan.challan_number,
        amount: numAmt,
        payment_mode: payMode,
        payment_date: payDate,
        reference_no: payRef.trim() || undefined,
        notes: payNotes.trim() || undefined,
      };

      const res = await fetch('/api/payments', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      });

      const d = await res.json();
      if (!res.ok || !d.success) {
        showToast(d.error || 'Failed to record payment', 'error');
        return;
      }

      showToast(`Payment of ₹${numAmt.toLocaleString('en-IN')} recorded & credited to ledger!`, 'success');
      setIsPaymentModalOpen(false);
      setPayAmount('');
      setPayRef('');
      setPayNotes('');

      // Immediately update local state with payment status & paid amount so the big PAID stamp appears instantly
      if (d.challan) {
        setChallan({ ...challan, ...d.challan });
        try {
          updateChallan(challan.id, d.challan);
        } catch {}
      } else {
        const newPaid = (challan.paid_amount || 0) + numAmt;
        const total = Number(challan.total_amount) || 0;
        const isPaid = total > 0 && newPaid >= total;
        const updatedPartial = {
          ...challan,
          paid_amount: newPaid,
          payment_status: isPaid ? ('paid' as const) : ('partial' as const),
          paid_at: payDate,
        };
        setChallan(updatedPartial);
        try {
          updateChallan(challan.id, updatedPartial);
        } catch {}
      }
    } catch (err: any) {
      showToast(err.message || 'Network error recording payment', 'error');
    } finally {
      setRecordingPay(false);
    }
  };

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    let isCancelled = false;

    async function loadChallan() {
      // 1. Try local cache first
      const local = getChallan(challanId);
      const localTs = local ? new Date(local.updated_at || local.created_at || 0).getTime() : 0;
      if (local && !isCancelled) {
        setChallan(local);
        setPageLoading(false);
      }

      const applyIfNewer = async (remote: Challan | null): Promise<boolean> => {
        if (!remote || isCancelled) return false;
        const { syncFromFirebase } = await import('@/lib/demo-store');
        syncFromFirebase([remote]);
        const remoteTs = new Date(remote.updated_at || remote.created_at || 0).getTime();
        const localMissingItems = !Array.isArray(local?.items) || local.items.length === 0;
        const remoteHasItems = Array.isArray(remote.items) && remote.items.length > 0;
        const mergedView =
          remoteHasItems || !localMissingItems || !local
            ? remote
            : { ...remote, items: local.items };
        if (!local || remoteTs > localTs || (localMissingItems && remoteHasItems)) {
          setChallan(mergedView);
          setPageLoading(false);
        }
        return true;
      };

      // 2. Fetch authoritative Server API /api/challans?id=... FIRST (never overwrite fresh edit with stale Firestore)
      try {
        const { getClientAuthToken } = await import('@/lib/auth');
        const token = getClientAuthToken();
        const headers: Record<string, string> = {};
        if (token) headers['Authorization'] = `Bearer ${token}`;

        const res = await fetch(`/api/challans?id=${encodeURIComponent(challanId)}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          headers,
        });
        if (res.ok) {
          const json = await res.json();
          if (json.success && json.challan) {
            markServerConfirmedChallan(json.challan);
            (json.challan as any).__serverSaved = true;
            await applyIfNewer(json.challan);
            if (!isCancelled) {
              setChallan((prev) =>
                prev
                  ? ({ ...prev, ...(json.challan as Challan), __serverSaved: true } as Challan)
                  : ({ ...json.challan, __serverSaved: true } as Challan)
              );
              setCloudVerifyChecked(true);
              setConfirmTick((t) => t + 1);
            }
            return;
          }
        }
      } catch (err) {
        console.warn('API challans fetch attempt note:', err);
      }

      // 3. Fallback to Cloud Firestore ONLY if Server API didn't return it (and respect timestamp order)
      try {
        const { fetchSingleChallanFromFirebase } = await import('@/lib/firebase-service');
        const remote = await fetchSingleChallanFromFirebase(challanId);
        if (await applyIfNewer(remote)) {
          if (!isCancelled) setCloudVerifyChecked(true);
          return;
        }
      } catch (err) {
        console.warn('Direct Firestore fetch attempt note:', err);
      }

      // 4. Fallback to public endpoint /api/public/challan?id=...
      try {
        const res = await fetch(`/api/public/challan?id=${encodeURIComponent(challanId)}`, {
          cache: 'no-store',
        });
        if (res.ok) {
          const json = await res.json();
          if (json.success && json.challan) {
            markServerConfirmedChallan(json.challan);
            (json.challan as any).__serverSaved = true;
            await applyIfNewer(json.challan);
            if (!isCancelled) {
              setChallan((prev) =>
                prev
                  ? ({ ...prev, ...(json.challan as Challan), __serverSaved: true } as Challan)
                  : ({ ...json.challan, __serverSaved: true } as Challan)
              );
              setCloudVerifyChecked(true);
              setConfirmTick((t) => t + 1);
            }
            return;
          }
        }
      } catch (err) {
        console.warn('Public API challans fetch attempt note:', err);
      }

      // 5. If not found in any store/remote/API (or still local-only pending sync)
      if (!isCancelled) {
        setCloudVerifyChecked(true);
        if (!local) {
          setChallan(null);
          setPageLoading(false);
        }
      }
    }

    if (mounted && challanId) {
      loadChallan();
    }

    return () => {
      isCancelled = true;
    };
  }, [mounted, challanId, getChallan, dataVersion, liveChallans]);

  const itemsSubtotal = useMemo(() => {
    if (!challan?.items) return 0;
    return challan.items.reduce((sum, item) => {
      const amt = Number(item.amount) || ((Number(item.quantity) || 0) * (Number(item.rate) || 0));
      return sum + amt;
    }, 0);
  }, [challan]);

  const transportCharges = Number(challan?.transportation_charges) || 0;
  const loadingCharges = Number(challan?.loading_charges) || 0;
  const rawSubtotal = itemsSubtotal + transportCharges + loadingCharges;
  const discountAmount =
    Number(challan?.discount_amount) ||
    (Number(challan?.discount_percent) > 0
      ? Math.round(((rawSubtotal * Number(challan?.discount_percent)) / 100) * 100) / 100
      : 0);
  const taxableSubtotal =
    challan?.subtotal_amount != null
      ? Number(challan.subtotal_amount)
      : Math.max(0, Math.round((rawSubtotal - discountAmount) * 100) / 100);
  const applyGst = Boolean(challan?.apply_gst);
  const applyAdditional9 = Boolean(challan?.apply_additional_9);
  const cgstAmount = challan?.cgst_amount ?? (applyGst && taxableSubtotal > 0 ? Math.round(taxableSubtotal * 0.09 * 100) / 100 : 0);
  const sgstAmount = challan?.sgst_amount ?? (applyGst && taxableSubtotal > 0 ? Math.round(taxableSubtotal * 0.09 * 100) / 100 : 0);
  const additional9Amount = challan?.additional_9_amount ?? (applyAdditional9 && taxableSubtotal > 0 ? Math.round(taxableSubtotal * 0.09 * 100) / 100 : 0);

  const totalAmount = useMemo(() => {
    if (challan?.total_amount && challan.total_amount > 0) return challan.total_amount;
    if (taxableSubtotal <= 0) return 0;
    return taxableSubtotal + cgstAmount + sgstAmount + additional9Amount;
  }, [challan, taxableSubtotal, cgstAmount, sgstAmount, additional9Amount]);

  if (!mounted || isLoading || (pageLoading && !challan)) {
    return (
      <div className="flex flex-col items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary-500 border-t-transparent rounded-full animate-spin mb-2" />
        <p className="text-xs text-surface-500">Loading challan details...</p>
      </div>
    );
  }

  if (!challan) {
    return (
      <div className="card p-8 sm:p-12 text-center max-w-lg mx-auto">
        <AlertCircle size={36} className="mx-auto text-surface-400 mb-2" />
        <h2 className="text-lg font-bold text-surface-900 mb-1">Challan Not Found</h2>
        <p className="text-xs text-surface-500 mb-4">
          This challan does not exist or may have been deleted.
        </p>
        <Link href="/challans" className="btn-secondary text-xs py-2 px-3.5 inline-flex items-center gap-1.5">
          <ArrowLeft size={15} />
          Back to Challans
        </Link>
      </div>
    );
  }

  const ensureServerConfirmedForOutput = async (): Promise<Challan | null> => {
    if (!challan) return null;
    const confirmed = await ensureChallanConfirmedBeforeOutput(challan, {
      onToast: showToast,
      onUpdated: (resolved) => {
        updateChallan(challan.id, {
          challan_number: resolved.challan_number,
          pi_number: resolved.pi_number,
          status: resolved.status,
          updated_at: resolved.updated_at,
          skipServerSync: true,
        });
        setChallan(resolved);
      },
    });
    if (confirmed) {
      setChallan((prev) => (prev ? ({ ...prev, ...confirmed, __serverSaved: true } as Challan) : confirmed));
      setConfirmTick((t) => t + 1);
      setCloudVerifyChecked(true);
    }
    return confirmed;
  };

  const isServerConfirmed = isChallanServerConfirmedForOutput(challan);

  const handleRetryCloudConfirm = async () => {
    if (!challan || confirmingCloud) return;
    setConfirmingCloud(true);
    try {
      const confirmed = await ensureServerConfirmedForOutput();
      if (confirmed) {
        showToast(`Cloud confirmed Challan No: ${confirmed.challan_number}`, 'success');
      }
    } finally {
      setConfirmingCloud(false);
    }
  };

  const handlePrint = async (typeOverride?: 'DELIVERY CHALLAN' | 'PROFORMA INVOICE') => {
    if (!profile) return;
    const verified = await ensureServerConfirmedForOutput();
    if (!verified) return;
    if (viewMode === 'office') {
      await handlePrintOfficeCopy();
      return;
    }
    const docType = typeOverride || activeDocType;
    printChallanPDF({
      challan: verified,
      customer: matchedCustomer || undefined,
      items: verified.items || [],
      profile,
      documentType: docType,
    });
    const label = docType === 'PROFORMA INVOICE'
      ? (verified.pi_number || 'PI')
      : verified.challan_number;
    showToast(`Print opened for ${label}`);
  };

  const handleDownload = async (typeOverride?: 'DELIVERY CHALLAN' | 'PROFORMA INVOICE') => {
    if (!profile) return;
    const verified = await ensureServerConfirmedForOutput();
    if (!verified) return;
    if (viewMode === 'office') {
      await handleDownloadOfficeCopy();
      return;
    }
    const docType = typeOverride || activeDocType;
    downloadChallanPDF({
      challan: verified,
      customer: matchedCustomer || undefined,
      items: verified.items || [],
      profile,
      documentType: docType,
    });
    const label = docType === 'PROFORMA INVOICE'
      ? (verified.pi_number || 'PI')
      : verified.challan_number;
    showToast(`PDF downloaded: ${label}`);
  };

  const handlePrintWithoutRate = async () => {
    if (!profile || !challan) return;
    const verified = await ensureServerConfirmedForOutput();
    if (!verified) return;
    printChallanPDF({
      challan: verified,
      customer: matchedCustomer || undefined,
      items: verified.items || [],
      profile,
      documentType: 'DELIVERY CHALLAN',
      hideRate: true,
    });
    showToast(`Print opened (Without Rate) for ${verified.challan_number}`);
  };

  const handleDownloadWithoutRate = async () => {
    if (!profile || !challan) return;
    const verified = await ensureServerConfirmedForOutput();
    if (!verified) return;
    downloadChallanPDF({
      challan: verified,
      customer: matchedCustomer || undefined,
      items: verified.items || [],
      profile,
      documentType: 'DELIVERY CHALLAN',
      hideRate: true,
    });
    showToast(`PDF downloaded (Without Rate): ${verified.challan_number}`);
  };

  const handlePrintOfficeCopy = async () => {
    if (!profile || !challan) return;
    const verified = await ensureServerConfirmedForOutput();
    if (!verified) return;
    printInternalChallanPDF({
      challan: verified,
      customer: matchedCustomer || undefined,
      items: verified.items || [],
      profile,
      documentType: 'DELIVERY CHALLAN',
    });
    showToast(`Print opened (Office Copy with Brand & Code) for ${verified.challan_number}`);
  };

  const handleDownloadOfficeCopy = async () => {
    if (!profile || !challan) return;
    const verified = await ensureServerConfirmedForOutput();
    if (!verified) return;
    downloadInternalChallanPDF({
      challan: verified,
      customer: matchedCustomer || undefined,
      items: verified.items || [],
      profile,
      documentType: 'DELIVERY CHALLAN',
    });
    showToast(`PDF downloaded (Office Copy): ${verified.challan_number}`);
  };

  const handleWhatsApp = async (typeOverride?: 'DELIVERY CHALLAN' | 'PROFORMA INVOICE') => {
    if (!profile || !challan) return;
    const verified = await ensureServerConfirmedForOutput();
    if (!verified) return;
    const docType = typeOverride || activeDocType;
    const targetPhone = resolveCustomerPhone(verified, customers, liveChallans);
    if (!targetPhone) {
      setPhoneInput('');
      setShowPhoneModal(true);
      return;
    }

    await shareChallanViaWhatsApp({
      challan: verified,
      phoneOverride: targetPhone,
      items: verified.items || [],
      profile,
      documentType: docType,
      onToast: showToast,
    });

    updateShareStatus(verified.id, 'user_marked_sent');
    if (!verified.customer_phone?.trim()) {
      updateChallan(verified.id, { customer_phone: targetPhone });
      setChallan({ ...verified, customer_phone: targetPhone });
    }
  };

  const handlePhoneSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challan || !phoneInput.trim() || !profile) {
      showToast('Please enter a phone number', 'error');
      return;
    }
    const cleanNum = phoneInput.trim();
    setShowPhoneModal(false);
    const targetChallan = { ...challan, customer_phone: cleanNum };
    setChallan(targetChallan);

    await shareChallanViaWhatsApp({
      challan: targetChallan,
      phoneOverride: cleanNum,
      items: targetChallan.items || [],
      profile,
      onToast: showToast,
    });

    updateChallan(challan.id, { customer_phone: cleanNum });
    updateShareStatus(challan.id, 'user_marked_sent');
  };

  const handleDuplicate = async () => {
    const dup = await duplicateChallan(challan.id);
    if (dup) {
      showToast(`Duplicated to ${dup.challan_number}`);
      router.push(`/challans/${dup.id}`);
    }
  };

  const handleMarkDelivered = async () => {
    if (!challan || !profile) return;
    const targetPhone = resolveCustomerPhone(challan, customers, liveChallans);
    if (!targetPhone) {
      setPhoneInput('');
      setShowPhoneModal(true);
      return;
    }

    const updated = await updateChallanStatus(challan.id, 'delivered');
    if (updated) {
      setChallan({
        ...challan,
        ...updated,
        status: 'delivered',
        is_delivered: true,
        delivered_at: new Date().toISOString(),
      });
    }
    showToast(`Challan ${challan.challan_number} marked as DELIVERED! 🚚`, 'success');

    // Trigger WhatsApp Delivery Notification
    await shareDeliveryConfirmationViaWhatsApp({
      challan: { ...challan, status: 'delivered', customer_phone: targetPhone },
      profile: profile || ({ business_name: 'Showhouse Decor Studio' } as any),
      phoneOverride: targetPhone,
      onToast: showToast,
    });
  };

  const confirmCancel = async () => {
    await updateChallanStatus(challan.id, 'cancelled');
    const refreshed = getChallan(challan.id);
    if (refreshed) setChallan(refreshed);
    setShowCancelModal(false);
    showToast(`Challan ${challan.challan_number} marked as cancelled`);
  };

  const confirmDelete = async () => {
    await deleteChallan(challan.id);
    showToast(`Challan ${challan.challan_number} permanently deleted`, 'success');
    setShowDeleteModal(false);
    router.push('/challans');
  };

  return (
    <div className="space-y-4 pb-20 sm:pb-8 max-w-4xl mx-auto">
      {/* Top Header & Fast Action Bar */}
      <div className="card p-3 sm:p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const target = resolveSmartBackPath(`/challans/${challanId}`, '/challans', [
                  new RegExp(`^/challans/${challanId}/(edit|bill)$`),
                  /^\/challans\/new$/,
                ]);
                router.push(target);
              }}
              className="p-1.5 rounded-lg text-surface-500 hover:text-surface-900 hover:bg-surface-100 transition-colors cursor-pointer"
              title="Back to previous page"
            >
              <ArrowLeft size={18} />
            </button>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-mono font-extrabold text-base sm:text-lg text-primary-600">
                  {challan.challan_number}
                </span>
                {challan.pi_number && (
                  <span className="font-mono font-bold text-xs text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-200" title="Proforma Invoice ID">
                    PI: {challan.pi_number}
                  </span>
                )}
                {challan.reference_number && (
                  <span className="font-mono font-bold text-xs text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200" title="Staff Purchase / Work Order">
                    PO: {challan.reference_number}
                  </span>
                )}
                <span
                  className={cn(
                    'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider',
                    challan.status === 'delivered'
                      ? 'bg-blue-50 text-blue-700 border border-blue-300'
                      : challan.status === 'final'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : challan.status === 'draft'
                      ? 'bg-amber-50 text-amber-700 border border-amber-200'
                      : 'bg-red-50 text-red-700 border border-red-200'
                  )}
                >
                  {challan.status === 'delivered' ? '🚚 Delivered' : challan.status}
                </span>

                {isChallanPaid && (
                  <PaidRubberStamp size="xs" title="PAID" color="emerald" angle={0} />
                )}
              </div>
              <p className="text-[11px] text-surface-500 mt-0.5">
                Date: {formatDateIndian(challan.challan_date)}
                {challan.reference_number && ` • Staff PO: ${challan.reference_number}`}
                {challan.pi_number && ` • PI No: ${challan.pi_number}`}
                {challan.delivered_at && ` • Delivered on: ${formatDateIndian(challan.delivered_at)}`}
                {typeof window !== 'undefined' && getPendingSyncChallanIds().includes(challan.id) && (
                  <span className="ml-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[10px]">
                    Pending Cloud Confirm
                  </span>
                )}
              </p>
            </div>
          </div>

          {/* Quick Action Buttons */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
            {/* Record Payment Received Button */}
            <button
              onClick={() => {
                const defaultAmt = challanSettlement.remaining > 0 ? String(challanSettlement.remaining) : '';
                setPayAmount(defaultAmt);
                setIsPaymentModalOpen(true);
              }}
              className="btn-primary py-1.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs whitespace-nowrap cursor-pointer"
              title="Record Payment Received against this challan"
            >
              <WalletCards size={14} />
              <span>{isChallanPaid ? 'Payment Settled ✓' : 'Payment Received'}</span>
            </button>

            {/* Goods Return Modal Trigger */}
            <button
              type="button"
              onClick={() => setShowGoodsReturnModal(true)}
              className="btn-secondary py-1.5 px-3 text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-2xs"
              title="Record Goods Return against this challan"
            >
              <RotateCcw size={14} />
              <span>Goods Return</span>
            </button>



            {(() => {
              const targetPhone = challan ? resolveCustomerPhone(challan, customers, liveChallans) : '';
              const docLabel = viewMode === 'office' ? 'Office Copy' : viewMode === 'pi' ? 'PI' : 'Challan';
              return (
                <button
                  onClick={() => handleWhatsApp(viewMode === 'pi' ? 'PROFORMA INVOICE' : 'DELIVERY CHALLAN')}
                  className="btn-primary py-1.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs cursor-pointer whitespace-nowrap"
                  title={targetPhone ? `Share ${docLabel} via WhatsApp (${targetPhone})` : `Share ${docLabel} via WhatsApp`}
                >
                  <Send size={14} />
                  <span>WhatsApp ({docLabel})</span>
                </button>
              );
            })()}

            <button
              onClick={() => handlePrint(viewMode === 'pi' ? 'PROFORMA INVOICE' : 'DELIVERY CHALLAN')}
              className="btn-secondary py-1.5 px-3 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
              title={`Print ${viewMode === 'office' ? 'Office Copy' : viewMode === 'pi' ? 'Proforma Invoice' : 'Delivery Challan'}`}
            >
              <Printer size={14} />
              <span>Print {viewMode === 'office' ? 'Office Copy' : viewMode === 'pi' ? 'PI' : 'Challan'}</span>
            </button>

            {/* Print Without Rate Option */}
            <button
              onClick={handlePrintWithoutRate}
              className="btn-secondary py-1.5 px-3 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300 shadow-2xs"
              title="Print Delivery Slip without Rate or Prices (A4 format - Description, Quantity & Unit only)"
            >
              <Printer size={14} className="text-amber-700" />
              <span>Print (No Rate)</span>
            </button>

            {/* Print Office Copy (Brand & Code) */}
            <button
              onClick={handlePrintOfficeCopy}
              className="btn-secondary py-1.5 px-3 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap bg-purple-50 hover:bg-purple-100 text-purple-900 border-purple-300 shadow-2xs"
              title="Print Warehouse & Office Copy (Includes Supplier Brand & Product Codes)"
            >
              <Building2 size={14} className="text-purple-700" />
              <span>Print (Office Copy)</span>
            </button>

            <button
              onClick={() => handleDownload(viewMode === 'pi' ? 'PROFORMA INVOICE' : 'DELIVERY CHALLAN')}
              className="btn-secondary py-1.5 px-3 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
              title={`Download ${viewMode === 'office' ? 'Office Copy' : viewMode === 'pi' ? 'Proforma Invoice' : 'Delivery Challan'} PDF`}
            >
              <Download size={14} />
              <span>PDF ({viewMode === 'office' ? 'Office Copy' : viewMode === 'pi' ? 'PI' : 'Challan'})</span>
            </button>

            {/* Download Office Copy PDF */}
            <button
              onClick={handleDownloadOfficeCopy}
              className="btn-secondary py-1.5 px-3 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap bg-purple-50 hover:bg-purple-100 text-purple-900 border-purple-300 shadow-2xs"
              title="Download Warehouse & Office Copy PDF (Includes Supplier Brand & Product Codes)"
            >
              <Download size={14} className="text-purple-700" />
              <span>PDF (Office Copy)</span>
            </button>

            {canEdit ? (
              <Link
                href={`/challans/${challan.id}/edit`}
                className="btn-secondary py-1.5 px-3 text-xs font-medium flex items-center gap-1.5"
              >
                <Edit size={14} />
                <span>Edit</span>
              </Link>
            ) : (
              <span
                className="py-1.5 px-3 text-xs font-medium flex items-center gap-1.5 text-surface-400 bg-surface-100 rounded-lg cursor-not-allowed border border-surface-200 select-none"
                title="Approved records are locked. Only an Administrator can edit."
              >
                <Lock size={13} />
                <span>Locked</span>
              </span>
            )}

            <button
              onClick={handleDuplicate}
              className="btn-secondary py-1.5 px-2.5 text-xs font-medium text-surface-600"
              title="Duplicate"
            >
              <Copy size={14} />
            </button>

            {(!isEmp || !isApproved) && challan.status !== 'cancelled' && (
              <button
                onClick={() => setShowCancelModal(true)}
                className="btn-ghost py-1.5 px-2 text-xs font-medium text-amber-600 hover:bg-amber-50"
                title="Cancel Challan"
              >
                <Ban size={14} />
              </button>
            )}

            {!isEmp && (
              <button
                onClick={() => setShowDeleteModal(true)}
                className="btn-ghost py-1.5 px-2 text-xs font-medium text-rose-600 hover:bg-rose-50"
                title="Delete Challan Permanently"
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Format Toggle Tabs */}
      <div className="flex items-center gap-2 border-b border-surface-200 pb-2 flex-wrap">
        <button
          onClick={() => {
            setViewMode('challan');
            setActiveDocType('DELIVERY CHALLAN');
          }}
          className={cn(
            'px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer',
            viewMode === 'challan'
              ? 'bg-surface-900 text-white shadow-xs'
              : 'bg-surface-100 text-surface-600 hover:bg-surface-200'
          )}
        >
          <FileText size={14} />
          <span>Delivery Challan (A4 Client)</span>
        </button>

        <button
          onClick={() => {
            setViewMode('pi');
            setActiveDocType('PROFORMA INVOICE');
          }}
          className={cn(
            'px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer',
            viewMode === 'pi'
              ? 'bg-[#2B5EA7] text-white shadow-xs'
              : 'bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200'
          )}
        >
          <FileText size={14} />
          <span>Proforma Invoice PI (A4)</span>
        </button>

        <button
          onClick={() => {
            setViewMode('office');
            setActiveDocType('DELIVERY CHALLAN');
          }}
          className={cn(
            'px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer',
            viewMode === 'office'
              ? 'bg-purple-800 text-white shadow-xs'
              : 'bg-purple-50 text-purple-800 hover:bg-purple-100 border border-purple-200'
          )}
          title="Internal warehouse/office copy with supplier company name & code (Staff view only)"
        >
          <Building2 size={14} />
          <span>Office Copy (Brand & Code)</span>
        </button>
      </div>

      {/* Goods Return Recorded Banner */}
      {Boolean((challan as any).returned_amount) && (
        <div className="p-3 bg-purple-50 border border-purple-200 rounded-xl flex items-center justify-between gap-3 text-xs print:hidden shadow-2xs">
          <div className="flex items-center gap-2">
            <span className="p-1.5 bg-purple-600 text-white rounded-lg font-bold">↩ Goods Return</span>
            <div>
              <span className="font-bold text-purple-900">
                Goods Return recorded: -₹{Number((challan as any).returned_amount).toLocaleString('en-IN')}
              </span>
              <span className="text-purple-700 ml-2 font-medium">
                (Credited to Party Ledger balance)
              </span>
            </div>
          </div>
          <Link
            href="/returns"
            className="px-2.5 py-1 bg-white hover:bg-purple-100 text-purple-700 font-bold border border-purple-300 rounded-lg shadow-2xs transition-colors"
          >
            View in Goods Returns →
          </Link>
        </div>
      )}

      {/* Challan Revision & Modification Audit Trail (Shown on Challan, NOT in Ledger) */}
      {challan.revision_history && challan.revision_history.length > 0 && (
        <div className="card p-3.5 bg-amber-50/80 border border-amber-300 text-xs space-y-2 rounded-xl print:hidden">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-600 text-white inline-flex items-center gap-1 shadow-xs">
                <span>✎</span>
                <span>EDITED / REVISED ({challan.revision_history.length} {challan.revision_history.length === 1 ? 'Revision' : 'Revisions'})</span>
              </span>
              <span className="font-bold text-amber-950 text-xs">
                Challan has been edited and updated
              </span>
            </div>
            <span className="text-[11px] text-amber-800 font-semibold">
              Latest Edit: {new Date(challan.revision_history[challan.revision_history.length - 1].timestamp).toLocaleString('en-IN')}
            </span>
          </div>

          <div className="space-y-1.5 pt-1 border-t border-amber-200">
            {challan.revision_history.map((rev, rIdx) => (
              <div key={rIdx} className="bg-white/90 p-2.5 rounded-lg border border-amber-200/80 text-[11px] space-y-1 shadow-2xs">
                <div className="flex items-center justify-between font-bold text-surface-900">
                  <span className="flex items-center gap-1.5 text-amber-900 font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    <span>Revision #{rIdx + 1} by {rev.edited_by || 'Admin'}</span>
                  </span>
                  <span className="text-surface-500 font-normal">{new Date(rev.timestamp).toLocaleString('en-IN')}</span>
                </div>
                <ul className="list-disc list-inside space-y-0.5 text-surface-800 pl-1 font-medium">
                  {rev.changes.map((ch, cIdx) => (
                    <li key={cIdx} className="text-surface-700">
                      {ch}
                    </li>
                  ))}
                </ul>
                {rev.reason && (
                  <p className="text-[10px] text-surface-500 italic pl-1">
                    Reason: {rev.reason}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Unconfirmed Local Challan Warning (Blocks print/PDF/WhatsApp & Cmd+P until server locks number) */}
      {cloudVerifyChecked && !isServerConfirmed && (
        <div className="p-3.5 bg-rose-50 border-2 border-rose-400 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs print:hidden shadow-xs">
          <div className="flex items-start gap-2.5">
            <AlertCircle size={18} className="text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-extrabold text-rose-950">
                Unconfirmed Local Challan — Waiting for Cloud Server Number Lock
              </p>
              <p className="text-[11px] text-rose-800 mt-0.5">
                {challan.challan_number} is saved on this device only and has NOT been locked on Supabase yet. Printing, PDF, and WhatsApp sharing are disabled until the server confirms the final unique Challan No. (prevents mismatched slips).
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={confirmingCloud}
            onClick={handleRetryCloudConfirm}
            className="btn-primary py-2 px-3.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shrink-0 cursor-pointer"
          >
            {confirmingCloud ? 'Confirming...' : 'Confirm Number on Server'}
          </button>
        </div>
      )}

      {/* Official Showhouse Print Challan / Proforma Invoice Preview Document */}
      <div className={!isServerConfirmed ? 'print:hidden relative' : undefined}>
        {cloudVerifyChecked && !isServerConfirmed && (
          <div className="pointer-events-none select-none absolute inset-x-0 top-4 z-10 flex justify-center">
            <span className="px-3 py-1 rounded-full bg-rose-600/90 text-white font-black text-[11px] tracking-wider uppercase shadow-md">
              Unconfirmed Preview — Do Not Print Until Confirmed
            </span>
          </div>
        )}
        <OfficialChallanDocument
          challan={challan}
          customer={matchedCustomer}
          profile={profile}
          viewMode={viewMode === 'office' ? 'office' : viewMode === 'pi' ? 'pi' : 'challan'}
          showBrandAndCode={viewMode === 'office'}
          hideRate={false}
        />
      </div>

      {/* Cancel Confirmation Dialog */}
      <ConfirmDialog
        isOpen={showCancelModal}
        title="Cancel Challan?"
        message={`Are you sure you want to mark challan ${challan.challan_number} as cancelled?`}
        variant="warning"
        confirmLabel="Yes, Cancel"
        onConfirm={confirmCancel}
        onCancel={() => setShowCancelModal(false)}
      />

      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        isOpen={showDeleteModal}
        title="Delete Challan Permanently?"
        message={`Are you sure you want to permanently delete challan ${challan.challan_number}? This cannot be undone and will delete it from all databases.`}
        variant="danger"
        confirmLabel="Yes, Delete Permanently"
        onConfirm={confirmDelete}
        onCancel={() => setShowDeleteModal(false)}
      />

      {/* Customer WhatsApp Phone Prompt Modal */}
      {showPhoneModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full border border-surface-200 shadow-2xl space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                <Send size={18} />
              </div>
              <div>
                <h3 className="font-bold text-sm text-surface-900">Share on WhatsApp</h3>
                <p className="text-xs text-surface-500">Customer: {challan.customer_name}</p>
              </div>
            </div>

            <form onSubmit={handlePhoneSubmit} className="space-y-3.5">
              <div>
                <label className="text-xs font-semibold text-surface-700 block mb-1">
                  Customer WhatsApp Number *
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-surface-400 font-mono text-xs">
                    +91
                  </span>
                  <input
                    type="tel"
                    autoFocus
                    placeholder="Enter 10-digit mobile number"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    className="input pl-11 text-sm font-mono"
                  />
                </div>
                <p className="text-[11px] text-surface-400 mt-1">
                  The PDF will auto-download and WhatsApp chat will open with the customer.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowPhoneModal(false)}
                  className="btn-secondary text-xs py-2 px-3"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary py-2 px-4 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm"
                >
                  <Send size={13} />
                  <span>Share Now</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Payment Received Modal */}
      {isPaymentModalOpen && challan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-surface-200 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-surface-100">
              <div className="flex items-center gap-2">
                <div className="p-1.5 bg-emerald-50 text-emerald-600 rounded-lg">
                  <WalletCards size={18} />
                </div>
                <div>
                  <h3 className="font-bold text-base text-zinc-900">Record Payment Received</h3>
                  <p className="text-[11px] text-zinc-500">Challan: {challan.challan_number}</p>
                </div>
              </div>
              <button
                onClick={() => setIsPaymentModalOpen(false)}
                className="p-1 text-surface-400 hover:text-surface-700 rounded-md"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleRecordPayment} className="py-4 space-y-3.5">
              <div className="p-3 bg-surface-50 rounded-xl border border-surface-200 space-y-2">
                <div>
                  <span className="text-[10px] text-zinc-400 font-semibold uppercase block">Customer / Party</span>
                  <span className="font-bold text-zinc-900 text-sm block">{challan.customer_name}</span>
                  {challan.site_name && (
                    <span className="text-[11px] text-zinc-500 block mt-0.5">Site: {challan.site_name}</span>
                  )}
                </div>
                {challanSettlement.total > 0 && (
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-surface-200 text-[11px]">
                    <div>
                      <span className="text-zinc-400 block">Bill Total</span>
                      <span className="font-bold text-zinc-900">₹{challanSettlement.total.toLocaleString('en-IN')}</span>
                    </div>
                    <div>
                      <span className="text-zinc-400 block">Advance / Paid</span>
                      <span className="font-bold text-teal-700">₹{challanSettlement.settled.toLocaleString('en-IN')}</span>
                    </div>
                    <div>
                      <span className="text-zinc-400 block">Balance Due</span>
                      <span className={`font-bold ${challanSettlement.remaining > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                        ₹{challanSettlement.remaining.toLocaleString('en-IN')}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {isChallanPaid && (
                <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-[11px] font-semibold">
                  This challan is already fully settled (Advance + Receipts cover ₹{challanSettlement.total.toLocaleString('en-IN')}). Check Collections &amp; Payments before adding another entry.
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-zinc-700">Amount Received (₹) *</label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    placeholder="e.g. 25000"
                    className="input text-xs font-bold text-emerald-600 w-full"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-zinc-700">Payment Mode</label>
                  <select
                    value={payMode}
                    onChange={(e) => setPayMode(e.target.value as PaymentMode)}
                    className="input text-xs font-medium w-full"
                  >
                    <option value="upi">UPI</option>
                    <option value="bank_transfer">Bank Transfer (NEFT)</option>
                    <option value="cash">Cash</option>
                    <option value="cheque">Cheque</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-zinc-700">Payment Date</label>
                  <input
                    type="date"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="input text-xs font-medium w-full"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-zinc-700">Ref / UTR / Cheque #</label>
                  <input
                    type="text"
                    value={payRef}
                    onChange={(e) => setPayRef(e.target.value)}
                    placeholder="e.g. UTR12345"
                    className="input text-xs font-mono w-full"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-zinc-700">Notes / Remarks</label>
                <input
                  type="text"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  placeholder="e.g. Received via PhonePe"
                  className="input text-xs font-medium w-full"
                />
              </div>

              <div className="pt-3 border-t border-surface-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsPaymentModalOpen(false)}
                  className="btn-secondary py-1.5 px-3 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={recordingPay}
                  className="btn-primary py-1.5 px-4 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
                >
                  {recordingPay ? 'Recording...' : 'Record Payment & Credit Ledger'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Goods Return Modal */}
      {showGoodsReturnModal && challan && (
        <ChallanGoodsReturnModal
          challan={challan}
          onClose={() => setShowGoodsReturnModal(false)}
        />
      )}
    </div>
  );
}
