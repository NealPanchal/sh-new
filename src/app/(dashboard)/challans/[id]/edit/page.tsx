'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useApp } from '@/lib/context';
import {
  ArrowLeft,
  Plus,
  Trash2,
  Save,
  X,
  Search,
  ChevronDown,
  Layers,
  AlertCircle,
  Lock,
  ShieldAlert,
  Building2,
  Tag,
  Clock,
  MapPin,
  CheckCircle2,
} from 'lucide-react';
import {
  cn,
  DIMENSION_UNIT_OPTIONS,
  getEditableChallanItemCode,
  computeDimensionBasedLineTotals,
  extractRoomTagFromDescription,
  setDescriptionRoomPrefix,
  sortItemsRoomWise,
  STANDARD_ROOM_OPTIONS,
  NO_ROOM_VALUE,
  resolveRoomSelectValue,
  applyRoomSelectionToItem,
} from '@/lib/utils';
import { getCurrentUser, isEmployee, isAdmin, getClientAuthToken } from '@/lib/auth';
import { UNIT_OPTIONS } from '@/lib/validations';
import { ChallanItemFormData, UnitType, Customer, Product, CustomerSite } from '@/types';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { resolveCustomerPhone } from '@/lib/whatsapp';

const emptyItem = (): ChallanItemFormData => ({
  product_id: '',
  code: '',
  item_code: '',
  item_description: '',
  brand: '',
  colour_finish: '',
  room: '',
  size: '',
  unit: 'sheets',
  quantity: '',
  rate: '',
  amount: '',
  length: '',
  width: '',
  dimension_unit: 'ft',
  calculated_sqft: '',
});

export default function EditChallanPage() {
  const params = useParams();
  const router = useRouter();
  const challanId = params.id as string;

  const {
    getChallan,
    updateChallan,
    customers,
    products,
    profile,
    showToast,
    isLoading,
    getNextStaffPONumber,
    challans: liveChallans,
  } = useApp();

  const [mounted, setMounted] = useState(false);
  const [challanLoaded, setChallanLoaded] = useState(false);
  const [pageLoading, setPageLoading] = useState(true);
  const [challanNumber, setChallanNumber] = useState('');
  const [piNumber, setPiNumber] = useState('');
  const isDirtyRef = useRef(false);

  // Raw Challan & Role Restriction State
  const [rawChallan, setRawChallan] = useState<any>(null);
  const [isEmployeeUser, setIsEmployeeUser] = useState(false);
  const [isReasonModalOpen, setIsReasonModalOpen] = useState(false);
  const [modificationReason, setModificationReason] = useState('');

  // Site state
  const [siteId, setSiteId] = useState('');
  const [siteName, setSiteName] = useState('');

  // Form state
  const [challanDate, setChallanDate] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const customerDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleCustomerOutsideClick(event: MouseEvent | TouchEvent) {
      if (
        customerDropdownRef.current &&
        !customerDropdownRef.current.contains(event.target as Node)
      ) {
        setShowCustomerDropdown(false);
      }
    }

    document.addEventListener('mousedown', handleCustomerOutsideClick);
    document.addEventListener('touchstart', handleCustomerOutsideClick);
    return () => {
      document.removeEventListener('mousedown', handleCustomerOutsideClick);
      document.removeEventListener('touchstart', handleCustomerOutsideClick);
    };
  }, []);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [createdBy, setCreatedBy] = useState('');
  const [showExtraDetails, setShowExtraDetails] = useState(false);

  // Overall Discount & Advance Payment state
  const [overallDiscountType, setOverallDiscountType] = useState<'percent' | 'amount'>('percent');
  const [overallDiscountValue, setOverallDiscountValue] = useState('');
  const [advancePayment, setAdvancePayment] = useState('');

  const [items, setItems] = useState<ChallanItemFormData[]>([emptyItem()]);

  // Additional Charges & GST
  const [transportCharges, setTransportCharges] = useState('');
  const [loadingCharges, setLoadingCharges] = useState('');
  const [applyGst, setApplyGst] = useState(false);
  const [applyAdditional9, setApplyAdditional9] = useState(false);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [activeProductRow, setActiveProductRow] = useState<number | null>(null);
  const [productSearch, setProductSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [showCancel, setShowCancel] = useState(false);

  // Customer Previous Closing Balance Engine
  const [customerClosingBalance, setCustomerClosingBalance] = useState<number | null>(null);
  const [loadingClosingBalance, setLoadingClosingBalance] = useState(false);

  useEffect(() => {
    const custId = selectedCustomerId;
    const custName = (customerName || '').trim();

    if (!custId && !custName) {
      setCustomerClosingBalance(null);
      return;
    }

    let isCancelled = false;
    setLoadingClosingBalance(true);

    const token = typeof window !== 'undefined' ? localStorage.getItem('showhouse_admin_token') : null;
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

    const url = `/api/ledger?customerId=${encodeURIComponent(custId || custName)}&customerName=${encodeURIComponent(custName)}`;

    fetch(url, { headers })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!isCancelled && data?.success && data?.ledger) {
          const bal =
            data.ledger.closingBalance ??
            (data.ledger.totalDebit || 0) - (data.ledger.totalCredit || 0);
          setCustomerClosingBalance(typeof bal === 'number' ? bal : 0);
        } else if (!isCancelled) {
          setCustomerClosingBalance(null);
        }
      })
      .catch(() => {
        if (!isCancelled) setCustomerClosingBalance(null);
      })
      .finally(() => {
        if (!isCancelled) setLoadingClosingBalance(false);
      });

    return () => {
      isCancelled = true;
    };
  }, [selectedCustomerId, customerName]);

  useEffect(() => {
    setIsEmployeeUser(isEmployee());
  }, []);

  const employeeList: string[] = useMemo(() => {
    const list: string[] =
      profile?.employees && profile.employees.length > 0
        ? profile.employees
        : ['Neal', 'Vrushank'];
    if (createdBy && !list.includes(createdBy)) {
      return [...list, createdBy];
    }
    return list;
  }, [profile?.employees, createdBy]);

  const populateChallan = (c: any) => {
    setRawChallan(c);
    setChallanNumber(c.challan_number);
    setPiNumber(c.pi_number || c.challan_number?.replace(/^SH\//, 'PI/') || '');
    setChallanDate(c.challan_date);
    setSelectedCustomerId(c.customer_id || '');
    setSiteId(c.site_id || '');
    setSiteName(c.site_name || '');
    setCustomerName(c.customer_name);
    const resolved = c.customer_phone || resolveCustomerPhone(c, customers, liveChallans);
    setCustomerPhone(resolved || '');
    setDeliveryAddress(c.delivery_address || c.customer_address || '');
    setReferenceNumber(c.reference_number || '');
    setCreatedBy(c.created_by || c.prepared_by || (profile?.employees && profile.employees[0]) || 'Neal');
    setTransportCharges(c.transportation_charges ? String(c.transportation_charges) : '');
    setLoadingCharges(c.loading_charges ? String(c.loading_charges) : '');
    setApplyGst(Boolean(c.apply_gst));
    setApplyAdditional9(Boolean(c.apply_additional_9));

    if (c.discount_percent) {
      setOverallDiscountType('percent');
      setOverallDiscountValue(String(c.discount_percent));
    } else if (c.discount_amount) {
      setOverallDiscountType('amount');
      setOverallDiscountValue(String(c.discount_amount));
    }
    setAdvancePayment(c.advance_payment ? String(c.advance_payment) : '');

    if (c.customer_phone || c.delivery_address || c.reference_number || c.transportation_charges || c.loading_charges || c.apply_gst || c.apply_additional_9 || c.created_by) {
      setShowExtraDetails(true);
    }

    if (c.items && c.items.length > 0) {
      setItems(
        c.items.map((it: any) => ({
          product_id: it.product_id || it.code || '',
          code: it.code || it.item_code || it.product_id || '',
          item_code: it.item_code || it.code || it.product_id || '',
          item_description: it.item_description,
          brand: it.brand || '',
          colour_finish: it.colour_finish || '',
          room: it.room || '',
          size: it.size || '',
          unit: it.unit,
          quantity: it.quantity,
          rate: it.rate ? String(it.rate) : '',
          discount_type: it.discount_percent ? 'percent' : 'amount',
          discount_value: it.discount_percent ? String(it.discount_percent) : it.discount_amount ? String(it.discount_amount) : '',
          discount_amount: it.discount_amount ? String(it.discount_amount) : '',
          amount: it.amount ? String(it.amount) : '',
          length: it.length ? String(it.length) : '',
          width: it.width ? String(it.width) : '',
          dimension_unit: it.dimension_unit || 'ft',
          calculated_sqft: it.calculated_sqft ? String(it.calculated_sqft) : '',
        }))
      );
    }
    setChallanLoaded(true);
    setPageLoading(false);
  };

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    let isCancelled = false;

    async function loadChallan() {
      // 1. Local check for instant initial render, but NEVER stop before checking authoritative cloud copy
      const local = getChallan(challanId);
      const localTs = local ? new Date(local.updated_at || local.created_at || 0).getTime() : 0;
      const localHasItems = Array.isArray(local?.items) && local.items.length > 0;
      if (local && !isCancelled) {
        populateChallan(local);
      }

      const applyRemoteIfAuthoritative = async (remote: any): Promise<boolean> => {
        if (!remote || isCancelled) return false;
        const { syncFromFirebase } = await import('@/lib/demo-store');
        syncFromFirebase([remote]);
        const remoteTs = new Date(remote.updated_at || remote.created_at || 0).getTime();
        const remoteHasItems = Array.isArray(remote.items) && remote.items.length > 0;
        const shouldApply =
          !local ||
          (!isDirtyRef.current && (remoteTs > localTs || (!localHasItems && remoteHasItems)));
        if (shouldApply) {
          populateChallan(remote);
        }
        return true;
      };

      // 2. Server API FIRST (authoritative & up-to-date)
      try {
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
          if (json.success && json.challan && (await applyRemoteIfAuthoritative(json.challan))) {
            return;
          }
        }
      } catch (err) {
        console.warn('Edit page server API fetch note:', err);
      }

      // 3. Direct Firestore fallback
      try {
        const { fetchSingleChallanFromFirebase } = await import('@/lib/firebase-service');
        const remote = await fetchSingleChallanFromFirebase(challanId);
        if (await applyRemoteIfAuthoritative(remote)) {
          return;
        }
      } catch (err) {
        console.warn('Edit page direct Firestore fetch note:', err);
      }

      if (!isCancelled && !local) {
        setPageLoading(false);
      }
    }

    if (mounted && challanId) {
      loadChallan();
    }

    return () => {
      isCancelled = true;
    };
  }, [mounted, challanId, getChallan]);

  const filteredCustomers = useMemo(() => {
    if (!customerSearch.trim()) return customers.slice(0, 6);
    const q = customerSearch.toLowerCase();
    return customers.filter(
      (c) =>
        c.business_name.toLowerCase().includes(q) ||
        (c.phone && c.phone.includes(q))
    ).slice(0, 8);
  }, [customers, customerSearch]);

  const filteredProducts = useMemo(() => {
    if (!productSearch.trim()) return products.slice(0, 6);
    const q = productSearch.toLowerCase();
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.brand && p.brand.toLowerCase().includes(q)) ||
        (p.colour_design && p.colour_design.toLowerCase().includes(q))
    ).slice(0, 8);
  }, [products, productSearch]);

  const matchedCustomer = useMemo(() => {
    return (
      customers.find(
        (c) =>
          (selectedCustomerId && c.id === selectedCustomerId) ||
          c.business_name.toLowerCase() === customerName.trim().toLowerCase()
      ) || null
    );
  }, [customers, selectedCustomerId, customerName]);

  const customerSites: CustomerSite[] = useMemo(() => {
    const list: CustomerSite[] = [];
    const seen = new Set<string>();

    if (matchedCustomer?.sites && Array.isArray(matchedCustomer.sites)) {
      matchedCustomer.sites.forEach((s) => {
        if (s.id && !seen.has(s.id)) {
          seen.add(s.id);
          list.push(s);
        }
      });
    }

    if (list.length === 0 && (matchedCustomer?.delivery_address || deliveryAddress)) {
      const addr = matchedCustomer?.delivery_address || deliveryAddress;
      list.push({
        id: `site_1_${matchedCustomer?.id || 'default'}`,
        customer_id: matchedCustomer?.id || '',
        site_name: 'Site 1',
        name: 'Site 1',
        site_address: addr,
        location: addr,
        created_at: new Date().toISOString(),
      });
    }
    return list;
  }, [matchedCustomer?.sites, matchedCustomer?.delivery_address, deliveryAddress, matchedCustomer?.id]);

  const selectCustomer = (c: Customer) => {
    setSelectedCustomerId(c.id);
    setCustomerName(c.business_name);
    setCustomerPhone(c.phone || '');
    if (c.sites && c.sites.length > 0) {
      setSiteId(c.sites[0].id);
      setSiteName(c.sites[0].site_name || 'Site 1');
      setDeliveryAddress(c.sites[0].site_address || c.delivery_address || c.billing_address || '');
    } else {
      setSiteId('');
      setSiteName('Site 1');
      setDeliveryAddress(c.delivery_address || c.billing_address || '');
    }
    setShowCustomerDropdown(false);
    setCustomerSearch('');
  };

  const selectProduct = (index: number, p: Product) => {
    const newItems = [...items];
    const rateVal = p.default_rate ?? p.rate;
    const prodCode = p.sku || '';
    newItems[index] = {
      ...newItems[index],
      product_id: p.id,
      code: prodCode,
      item_code: prodCode,
      item_description: p.name,
      brand: p.brand || '',
      colour_finish: p.colour_design || p.colour_finish || '',
      size: p.size_thickness || p.size || '',
      unit: p.unit,
      rate: rateVal ? String(rateVal) : '',
    };
    if (newItems[index].quantity && rateVal) {
      newItems[index].amount = String(Number(newItems[index].quantity) * rateVal);
    }
    setItems(newItems);
    setActiveProductRow(null);
    setProductSearch('');
  };

  const addItem = () => {
    setItems([...items, emptyItem()]);
  };

  const removeItem = (index: number) => {
    if (items.length <= 1) return;
    setItems(items.filter((_, i) => i !== index));
  };

  const updateItem = (index: number, field: keyof ChallanItemFormData, value: string) => {
    setItems((prev) => {
      const newItems = [...prev];
      const current = newItems[index];
      if (!current) return prev;

      const it: ChallanItemFormData = {
        ...current,
        [field]: value,
      };

      if (field === 'room') {
        const applied = applyRoomSelectionToItem(current, value);
        it.item_description = applied.item_description;
        it.room = applied.room;
        it.colour_finish = applied.colour_finish;
      }

      if (field === 'code' || field === 'item_code' || field === 'product_id') {
        it.code = value;
        it.item_code = value;
        it.product_id = value;
      }

      if (field === 'unit' && !it.length && !it.width) {
        if (value === 'running meter') {
          it.dimension_unit = 'm';
        } else if (value === 'running ft' || value === 'sq.ft') {
          it.dimension_unit = 'ft';
        }
      }

      const qty = Number(it.quantity) || 0;
      const rate = it.rate ? Number(it.rate) : 0;
      const len = Number(it.length) || 0;
      const wid = Number(it.width) || 0;
      const { calculatedMeasure, baseAmount } = computeDimensionBasedLineTotals({
        unit: it.unit,
        quantity: qty,
        rate,
        length: len,
        width: wid,
        dimensionUnit: it.dimension_unit,
      });

      it.calculated_sqft = calculatedMeasure;
      it.amount = baseAmount > 0 ? String(baseAmount) : '';

      newItems[index] = it;
      return newItems;
    });
  };

  const totalQuantity = useMemo(() => {
    return items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  }, [items]);

  const itemsSubtotal = useMemo(() => {
    return items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  }, [items]);

  const transport = useMemo(() => Number(transportCharges) || 0, [transportCharges]);
  const loading = useMemo(() => Number(loadingCharges) || 0, [loadingCharges]);

  const overallDiscountAmount = useMemo(() => {
    const val = Number(overallDiscountValue) || 0;
    if (val <= 0) return 0;
    if (overallDiscountType === 'percent') {
      return Math.round((itemsSubtotal * (val / 100)) * 100) / 100;
    }
    return Math.min(val, itemsSubtotal);
  }, [itemsSubtotal, overallDiscountType, overallDiscountValue]);

  const taxableSubtotal = useMemo(() => {
    return Math.max(0, itemsSubtotal - overallDiscountAmount) + transport + loading;
  }, [itemsSubtotal, overallDiscountAmount, transport, loading]);

  const cgstAmount = useMemo(() => {
    return applyGst && taxableSubtotal > 0
      ? Math.round(taxableSubtotal * 0.09 * 100) / 100
      : 0;
  }, [applyGst, taxableSubtotal]);

  const sgstAmount = useMemo(() => {
    return applyGst && taxableSubtotal > 0
      ? Math.round(taxableSubtotal * 0.09 * 100) / 100
      : 0;
  }, [applyGst, taxableSubtotal]);

  const additional9Amount = useMemo(() => {
    return applyAdditional9 && taxableSubtotal > 0
      ? Math.round(taxableSubtotal * 0.09 * 100) / 100
      : 0;
  }, [applyAdditional9, taxableSubtotal]);

  const totalAmount = useMemo(() => {
    if (taxableSubtotal <= 0) return 0;
    return taxableSubtotal + cgstAmount + sgstAmount + additional9Amount;
  }, [taxableSubtotal, cgstAmount, sgstAmount, additional9Amount]);

  const validate = (): boolean => {
    const errs: Record<string, string> = {};
    if (!customerName.trim()) errs.customer = 'Customer name is required';
    if (!challanDate) errs.date = 'Date is required';

    const hasValidItem = items.some(
      (item) => item.item_description.trim() && Number(item.quantity) > 0
    );
    if (!hasValidItem) errs.items = 'Add at least one item description and quantity';

    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSave = async () => {
    if (!validate()) {
      showToast('Please fix the errors in the form', 'error');
      return;
    }

    const isApprovedOrDelivered = Boolean(
      rawChallan?.is_approved ||
      rawChallan?.status === 'approved' ||
      rawChallan?.status === 'delivered' ||
      rawChallan?.status === 'final'
    );

    if (isEmployeeUser && isApprovedOrDelivered) {
      showToast(
        'Permission denied. Approved or delivered challans can only be edited by an Administrator.',
        'error'
      );
      return;
    }

    if (isApprovedOrDelivered && !modificationReason.trim()) {
      setIsReasonModalOpen(true);
      return;
    }

    await executeSave(modificationReason);
  };

  const executeSave = async (reason?: string) => {
    setSaving(true);
    try {
      const validItems = items.filter(
        (it) => it.item_description.trim() && Number(it.quantity) > 0
      );

      let finalPhone = customerPhone.trim();
      if (!finalPhone && customerName.trim()) {
        finalPhone = resolveCustomerPhone(
          { customer_id: selectedCustomerId, customer_name: customerName.trim(), customer_phone: '' } as any,
          customers,
          liveChallans
        );
      }

      const sortedValidItems = sortItemsRoomWise(validItems, matchedCustomer?.material_rates);
      const updated = await updateChallan(
        challanId,
        {
          challan_number: !isEmployeeUser && challanNumber.trim() ? challanNumber.trim() : undefined,
          challan_date: challanDate,
          pi_number: piNumber.trim() || undefined,
          customer_id: selectedCustomerId || undefined,
          customer_name: customerName.trim(),
          customer_phone: finalPhone,
          customer_address: deliveryAddress.trim(),
          delivery_address: deliveryAddress.trim(),
          site_id: siteId || undefined,
          site_name: siteName || undefined,
          reference_number: referenceNumber.trim(),
          prepared_by: isEmployeeUser ? (getCurrentUser()?.name || getCurrentUser()?.username || createdBy) : (createdBy.trim() || employeeList[0] || 'Neal'),
          created_by: isEmployeeUser ? (getCurrentUser()?.name || getCurrentUser()?.username || createdBy) : (createdBy.trim() || employeeList[0] || 'Neal'),
          total_quantity: totalQuantity,
          discount_percent: overallDiscountType === 'percent' && Number(overallDiscountValue) > 0 ? Number(overallDiscountValue) : null,
          discount_amount: overallDiscountAmount > 0 ? overallDiscountAmount : null,
          advance_payment: Number(advancePayment) > 0 ? Number(advancePayment) : null,
          transportation_charges: transport > 0 ? transport : null,
          loading_charges: loading > 0 ? loading : null,
          apply_gst: applyGst,
          cgst_amount: cgstAmount > 0 ? cgstAmount : null,
          sgst_amount: sgstAmount > 0 ? sgstAmount : null,
          apply_additional_9: applyAdditional9,
          additional_9_amount: additional9Amount > 0 ? additional9Amount : null,
          subtotal_amount: taxableSubtotal > 0 ? taxableSubtotal : null,
          total_amount: totalAmount > 0 ? totalAmount : null,
        },
        sortedValidItems.map((it) => {
          let derivedSize = it.size || undefined;
          if (!derivedSize && it.length) {
            derivedSize = it.width
              ? `${it.length}×${it.width} ${it.dimension_unit || 'ft'}`
              : `${it.length} ${it.dimension_unit || 'ft'}`;
          }
          const itemCode = (it.code || it.item_code || it.product_id || '').trim();
          return {
            product_id: itemCode || undefined,
            code: itemCode || undefined,
            item_code: itemCode || undefined,
            item_description: it.item_description.trim(),
            brand: it.brand || undefined,
            colour_finish: it.colour_finish || undefined,
            room: it.room || undefined,
            size: derivedSize,
            unit: it.unit,
            quantity: Number(it.quantity) || 0,
            rate: it.rate ? Number(it.rate) : null,
            discount_percent: it.discount_type === 'percent' && Number(it.discount_value) > 0 ? Number(it.discount_value) : null,
            discount_amount: it.discount_amount ? Number(it.discount_amount) : null,
            amount: it.amount ? Number(it.amount) : null,
            length: it.length ? Number(it.length) : null,
            width: it.width ? Number(it.width) : null,
            dimension_unit: it.dimension_unit || 'ft',
            calculated_sqft: it.calculated_sqft ? Number(it.calculated_sqft) : null,
          };
        })
      );

      if (updated) {
        if ((updated as any).__serverSaved === false) {
          showToast(`Challan ${challanNumber} updated locally — cloud sync retrying automatically`, 'info');
        } else {
          showToast(`Challan ${challanNumber} updated successfully`);
        }
        router.replace(`/challans/${challanId}`);
      } else {
        showToast('Failed to update challan', 'error');
      }
    } catch {
      showToast('Error saving changes', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!mounted || isLoading || (pageLoading && !challanLoaded)) {
    return (
      <div className="flex flex-col items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary-500 border-t-transparent rounded-full animate-spin mb-2" />
        <p className="text-xs text-surface-500">Loading challan details...</p>
      </div>
    );
  }

  if (isEmployeeUser) {
    return (
      <div className="card p-8 sm:p-12 text-center max-w-lg mx-auto my-12 space-y-3 shadow-sm border border-surface-200">
        <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto border border-rose-200">
          <ShieldAlert size={26} />
        </div>
        <h2 className="text-lg font-bold text-surface-900">Editing Restricted to Admin</h2>
        <p className="text-xs text-surface-500 leading-relaxed">
          Staff members have no permission to edit finalized challan records. Only Showhouse Administrators can edit data.
        </p>
        <Link
          href={`/challans/${challanId}`}
          className="btn-primary inline-flex items-center gap-1.5 text-xs py-2 px-4 shadow-xs mt-2"
        >
          View Challan
        </Link>
      </div>
    );
  }

  if (!challanLoaded) {
    return (
      <div className="card p-8 sm:p-12 text-center max-w-lg mx-auto">
        <AlertCircle size={36} className="mx-auto text-surface-400 mb-2" />
        <h2 className="text-lg font-bold text-surface-900 mb-1">Challan Not Found</h2>
        <p className="text-xs text-surface-500 mb-4">Cannot edit a non-existent challan.</p>
        <Link href="/challans" className="btn-secondary text-xs py-2 px-3.5 inline-flex items-center gap-1.5">
          <ArrowLeft size={15} />
          Back to Challans
        </Link>
      </div>
    );
  }

  const isApprovedRecord = Boolean(
    rawChallan?.is_approved ||
    rawChallan?.status === 'approved' ||
    rawChallan?.status === 'delivered' ||
    rawChallan?.status === 'final'
  );
  const isLockedForEmployee = isEmployeeUser && isApprovedRecord;

  return (
    <div
      className="space-y-4 pb-28 sm:pb-16 max-w-4xl mx-auto"
      onChangeCapture={() => {
        isDirtyRef.current = true;
      }}
    >
      {/* Locked Notice for Staff Members */}
      {isLockedForEmployee && (
        <div className="p-4 bg-red-50 border border-red-300 rounded-xl text-xs text-red-900 flex items-start gap-3">
          <Lock size={18} className="text-red-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold text-sm block">Accounting Control: Record Locked for Staff</span>
            <p className="mt-0.5">
              This challan is marked as <strong>{(rawChallan?.status || 'APPROVED').toUpperCase()}</strong>. In accordance with strict accounting and data leakage prevention controls, approved records cannot be modified by staff accounts. Please ask an Administrator to apply corrections.
            </p>
          </div>
        </div>
      )}

      {/* Top Header */}
      <div className="flex items-center justify-between pb-2 border-b border-surface-200">
        <div className="flex items-center gap-2">
          <Link
            href={`/challans/${challanId}`}
            replace
            className="p-1.5 rounded-lg text-surface-500 hover:text-surface-900 hover:bg-surface-100 transition-colors"
          >
            <ArrowLeft size={18} />
          </Link>
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-surface-900 tracking-tight">
              Edit Challan: <span className="font-mono text-primary-600">{challanNumber}</span>
            </h1>
          </div>
        </div>

        <div className="hidden sm:flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCancel(true)}
            className="btn-secondary text-xs py-2 px-3"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || isLockedForEmployee}
            className="btn-primary text-xs py-2 px-4 font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isLockedForEmployee ? (
              <>
                <Lock size={14} />
                <span>Locked</span>
              </>
            ) : (
              <>
                <Save size={14} />
                <span>{saving ? 'Saving...' : 'Save Changes'}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Customer & Date */}
      <div className="card p-3.5 sm:p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-6 relative" ref={customerDropdownRef}>
            <div className="flex items-center justify-between mb-1">
              <label className="label text-xs mb-0">Customer Name *</label>
              {customerName.trim() && (
                <div className="flex items-center gap-1.5">
                  {loadingClosingBalance ? (
                    <span className="text-[10px] text-surface-400 font-medium animate-pulse">
                      Checking balance...
                    </span>
                  ) : customerClosingBalance !== null ? (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold border shadow-2xs transition-all',
                        customerClosingBalance > 0
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : customerClosingBalance < 0
                          ? 'bg-blue-50 text-blue-700 border-blue-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      )}
                      title="Customer's previous ledger balance across all delivery challans & payments"
                    >
                      <span className="font-normal text-[10px] text-surface-500">Closing Balance:</span>
                      <span className="font-mono">
                        ₹{Math.abs(customerClosingBalance).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                        {customerClosingBalance > 0 ? ' (Dr)' : customerClosingBalance < 0 ? ' (Cr)' : ' (Nil)'}
                      </span>
                    </span>
                  ) : null}
                </div>
              )}
            </div>
            <div className="relative">
              <input
                type="text"
                value={customerName}
                onChange={(e) => {
                  setCustomerName(e.target.value);
                  setCustomerSearch(e.target.value);
                  setShowCustomerDropdown(true);
                }}
                onFocus={() => setShowCustomerDropdown(true)}
                placeholder="Type customer or contractor name..."
                className={cn('input text-sm font-medium', errors.customer && 'input-error')}
              />
            </div>

            {showCustomerDropdown && filteredCustomers.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 bg-white rounded-lg shadow-xl border border-surface-200 z-30 max-h-52 overflow-y-auto">
                {filteredCustomers.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => selectCustomer(c)}
                    className="w-full text-left px-3.5 py-2 hover:bg-surface-50 border-b border-surface-100 last:border-0 flex items-center justify-between"
                  >
                    <div>
                      <div className="font-semibold text-xs text-surface-900">{c.business_name}</div>
                      {c.phone && <div className="text-[11px] text-surface-400">{c.phone}</div>}
                    </div>
                  </button>
                ))}
              </div>
            )}
            {errors.customer && <p className="error-text text-xs mt-1">{errors.customer}</p>}
          </div>

          {/* Multiple Site Selector for Customer */}
          {(matchedCustomer || customerSites.length > 0) && (
            <div className="sm:col-span-12 p-3 bg-amber-50/70 rounded-xl border border-amber-200 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-surface-900 flex items-center gap-1.5">
                  <Building2 size={14} className="text-[#ea580c]" />
                  <span>Target Delivery Site ({customerSites.length} Configured)</span>
                </label>
              </div>

              {/* Site Selection Pills */}
              <div className="flex flex-wrap items-center gap-2">
                {customerSites.map((s, idx) => {
                  const isSelected = siteId === s.id || siteName === s.site_name;
                  return (
                    <button
                      key={s.id || idx}
                      type="button"
                      onClick={() => {
                        setSiteId(s.id);
                        setSiteName(s.site_name || s.name || `Site ${idx + 1}`);
                        const addr = s.site_address || s.location || '';
                        if (addr) setDeliveryAddress(addr);
                        showToast(`📍 Selected ${s.site_name || `Site ${idx + 1}`}`, 'info');
                      }}
                      className={cn(
                        'py-1.5 px-3 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer border',
                        isSelected
                          ? 'bg-[#ea580c] text-white border-[#ea580c] shadow-sm'
                          : 'bg-white text-surface-700 hover:bg-surface-100 border-surface-200'
                      )}
                    >
                      <MapPin size={12} className={isSelected ? 'text-amber-200' : 'text-[#ea580c]'} />
                      <span>{s.site_name || s.name || `Site ${idx + 1}`}</span>
                      {s.site_address && (
                        <span className={cn('text-[10px] font-normal truncate max-w-[140px]', isSelected ? 'text-white/80' : 'text-surface-400')}>
                          ({s.site_address})
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Selected site active address confirmation */}
              {deliveryAddress && (
                <div className="text-[11px] text-surface-600 flex items-center gap-1.5 pt-1 border-t border-amber-200/50">
                  <span className="font-semibold text-surface-700">Delivery Address:</span>
                  <span className="truncate">{deliveryAddress}</span>
                </div>
              )}
            </div>
          )}

          <div className="sm:col-span-3">
            <label className="label text-xs">Date *</label>
            <input
              type="date"
              value={challanDate}
              onChange={(e) => setChallanDate(e.target.value)}
              className="input text-xs"
            />
          </div>

          {/* Billed By / Created By */}
          <div className="sm:col-span-3">
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-surface-700">Billed / Created By</label>
              {!isEmployeeUser && (
                <Link
                  href="/settings"
                  className="text-[11px] text-primary-600 hover:text-primary-700 font-medium hover:underline"
                  title="Configure employees in settings"
                >
                  Settings ↗
                </Link>
              )}
            </div>
            {isEmployeeUser ? (
              <div className="input text-xs font-semibold text-surface-800 bg-surface-100 border-surface-200 h-9 w-full flex items-center px-3 cursor-not-allowed select-none">
                {getCurrentUser()?.name || getCurrentUser()?.username || createdBy}
              </div>
            ) : (
              <select
                value={createdBy}
                onChange={(e) => {
                  const newC = e.target.value;
                  setCreatedBy(newC);
                  if (!referenceNumber) {
                    try {
                      const next = getNextStaffPONumber(newC);
                      setReferenceNumber(next);
                    } catch {}
                  }
                }}
                className="input text-xs font-semibold text-surface-900 bg-white cursor-pointer h-9 w-full"
              >
                {employeeList.map((emp) => (
                <option key={emp} value={emp}>
                  {emp}
                </option>
              ))}
            </select>
            )}
          </div>
        </div>

        {/* Document Series & Staff PO Auto-Sequence Bar */}
        <div className="bg-gradient-to-r from-surface-50 to-amber-50/50 p-2.5 sm:p-3 rounded-lg border border-surface-200/80 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-3 sm:gap-6 flex-wrap">
            {/* Challan No */}
            <div>
              <span className="text-[10px] uppercase font-bold text-surface-500 tracking-wider block">
                Challan # (Delivery)
              </span>
              {!isEmployeeUser ? (
                <input
                  type="text"
                  value={challanNumber}
                  onChange={(e) => setChallanNumber(e.target.value)}
                  placeholder="e.g. SH/12/001"
                  className="input text-xs font-mono font-bold bg-white text-primary-700 h-7 max-w-[170px]"
                />
              ) : (
                <span className="font-mono font-bold text-primary-700 bg-white px-2 py-0.5 rounded border border-primary-200 text-xs shadow-2xs inline-block">
                  {challanNumber || 'SH/2026-27/0001'}
                </span>
              )}
            </div>

            {/* PI No */}
            <div>
              <span className="text-[10px] uppercase font-bold text-surface-500 tracking-wider block">
                PI # (Proforma Invoice)
              </span>
              <input
                type="text"
                value={piNumber}
                onChange={(e) => setPiNumber(e.target.value)}
                placeholder="e.g. PI/2026-27/0001"
                className="input text-xs font-mono font-bold bg-white text-blue-700 h-7 max-w-[170px]"
              />
            </div>

            {/* Staff PO Sequence */}
            <div>
              <div className="flex items-center gap-1.5 mb-0.5">
                <span className="text-[10px] uppercase font-bold text-surface-700 tracking-wider">
                  Staff PO # ({createdBy || 'Staff'} Sequence)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const next = getNextStaffPONumber(createdBy);
                    setReferenceNumber(next);
                    showToast(`PO auto-sequenced for ${createdBy}: ${next}`);
                  }}
                  className="text-[10px] text-primary-600 hover:text-primary-800 font-semibold cursor-pointer underline"
                  title="Auto-calculate next sequential PO for this staff"
                >
                  Auto-Next
                </button>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="e.g. PO VS 001"
                  className="input text-xs font-mono font-bold bg-white text-surface-900 h-7 max-w-[150px]"
                />
              </div>
            </div>
          </div>
        </div>

        <div>
          <button
            type="button"
            onClick={() => setShowExtraDetails(!showExtraDetails)}
            className="text-[11px] font-medium text-primary-600 hover:text-primary-700 flex items-center gap-1 mt-1"
          >
            <ChevronDown size={14} className={cn('transition-transform', showExtraDetails && 'rotate-180')} />
            <span>{showExtraDetails ? 'Hide Site & Phone Details' : '+ Edit Phone, Site Address, or Ref #'}</span>
          </button>

          {showExtraDetails && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 mt-2 border-t border-surface-100">
              <div>
                <label className="label text-[11px]">Phone / WhatsApp</label>
                <input
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="10-digit mobile"
                  className="input text-xs"
                />
              </div>
              <div>
                <label className="label text-[11px]">Delivery Site / Address</label>
                <input
                  type="text"
                  value={deliveryAddress}
                  onChange={(e) => setDeliveryAddress(e.target.value)}
                  placeholder="Site location"
                  className="input text-xs"
                />
              </div>
              <div>
                <label className="label text-[11px]">Reference / PO #</label>
                <input
                  type="text"
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="e.g. PO-102"
                  className="input text-xs"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Items List */}
      <div className="card p-3.5 sm:p-4 space-y-3">
        <div className="flex items-center justify-between pb-1 border-b border-surface-100">
          <div className="flex items-center gap-1.5">
            <Layers size={16} className="text-primary-600" />
            <h2 className="text-sm font-bold text-surface-900">Items & Quantities *</h2>
          </div>
          <button
            type="button"
            onClick={addItem}
            className="text-xs font-semibold text-primary-600 hover:text-primary-700 flex items-center gap-1 py-1 px-2 rounded hover:bg-primary-50"
          >
            <Plus size={14} />
            <span>Add Row</span>
          </button>
        </div>

        {errors.items && (
          <div className="p-2 bg-red-50 text-red-600 text-xs rounded border border-red-200">
            {errors.items}
          </div>
        )}

        <div className="space-y-2.5">
          {items.map((item, idx) => (
            <div
              key={idx}
              className="p-2.5 sm:p-3 rounded-lg border border-surface-200 bg-surface-50/50 hover:bg-white transition-colors space-y-2"
            >
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-surface-400 w-5">#{idx + 1}</span>

                <div className="flex-1 flex flex-col sm:flex-row gap-1.5 relative">
                  <select
                    value={resolveRoomSelectValue(item)}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '__current_custom__') return;
                      updateItem(idx, 'room', val);
                    }}
                    className="input text-[11px] py-2 px-1.5 font-bold text-orange-800 bg-orange-50/70 border-orange-200 sm:w-36 shrink-0"
                    title="Room / Area"
                  >
                    <option value="">Room...</option>
                    <option value={NO_ROOM_VALUE}>No Room (Plain)</option>
                    {extractRoomTagFromDescription(item.item_description) &&
                      !STANDARD_ROOM_OPTIONS.some(
                        (opt) => opt.toLowerCase() === extractRoomTagFromDescription(item.item_description).toLowerCase()
                      ) && (
                        <option value="__current_custom__">
                          {extractRoomTagFromDescription(item.item_description)}
                        </option>
                      )}
                    {STANDARD_ROOM_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={item.item_description}
                    onChange={(e) => {
                      updateItem(idx, 'item_description', e.target.value);
                      setActiveProductRow(idx);
                      setProductSearch(e.target.value);
                    }}
                    onFocus={() => {
                      setActiveProductRow(idx);
                      setProductSearch(item.item_description);
                    }}
                    placeholder="e.g. 1mm Gloss Laminate - Oak Wood"
                    className="input text-xs py-2 w-full font-medium"
                  />

                  {activeProductRow === idx && filteredProducts.length > 0 && (
                    <div className="absolute left-0 right-0 top-full mt-1 bg-white rounded-lg shadow-xl border border-surface-200 z-30 max-h-44 overflow-y-auto">
                      {filteredProducts.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onMouseDown={() => selectProduct(idx, p)}
                          className="w-full text-left px-3 py-1.5 hover:bg-surface-50 border-b border-surface-100 last:border-0 flex justify-between items-center text-xs"
                        >
                          <span className="font-semibold text-surface-900">{p.name}</span>
                          <span className="text-[11px] text-surface-400">
                            {[p.brand, p.colour_design].filter(Boolean).join(' · ')}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {items.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeItem(idx)}
                    className="p-1.5 text-surface-400 hover:text-red-500 rounded hover:bg-surface-100"
                    title="Remove Item"
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>

              {/* Quantity, Unit, Rate, and Amount */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pl-7">
                <div>
                  <label className="text-[10px] font-semibold text-surface-500 uppercase block mb-1">
                    Qty *
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={item.quantity}
                    onChange={(e) => updateItem(idx, 'quantity', e.target.value)}
                    placeholder="0"
                    className="input text-xs py-1.5 font-bold text-surface-900 text-center"
                  />
                </div>

                <div>
                  <label className="text-[10px] font-semibold text-surface-500 uppercase block mb-1">
                    Unit
                  </label>
                  <select
                    value={item.unit}
                    onChange={(e) => updateItem(idx, 'unit', e.target.value as UnitType)}
                    className="input text-xs py-1.5 capitalize"
                  >
                    {UNIT_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-semibold text-surface-500 uppercase block mb-1">
                    Rate (₹) <span className="text-[9px] text-surface-400 font-normal lowercase">(optional)</span>
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={item.rate}
                    onChange={(e) => updateItem(idx, 'rate', e.target.value)}
                    placeholder="Rate ₹"
                    className="input text-xs py-1.5 font-mono"
                  />
                </div>

                <div>
                  <label className="text-[10px] font-semibold text-surface-500 uppercase block mb-1">
                    Amount (₹)
                  </label>
                  <div className="text-xs font-mono font-bold text-surface-800 bg-surface-100/70 border border-surface-200 rounded px-2.5 py-1.5 h-[34px] flex items-center">
                    {item.amount ? `₹${Number(item.amount).toLocaleString('en-IN')}` : '—'}
                  </div>
                </div>
              </div>

              {/* Brand and Item Code fields for Office Copy */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pl-7 pt-1 border-t border-surface-200/60">
                <div>
                  <label className="text-[10px] font-semibold text-surface-500 uppercase block mb-0.5">
                    Brand / Company (Office Copy)
                  </label>
                  <input
                    type="text"
                    value={item.brand || ''}
                    onChange={(e) => updateItem(idx, 'brand', e.target.value)}
                    placeholder="e.g. Hitanshi, Red Bell, Showhouse"
                    className="input text-xs py-1.5 bg-white w-full"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-surface-500 uppercase block mb-0.5">
                    Item Code / Shade (Office Copy)
                  </label>
                  <input
                    type="text"
                    value={getEditableChallanItemCode(item)}
                    onChange={(e) => updateItem(idx, 'code', e.target.value)}
                    placeholder="e.g. 9571 szm, PLM 1001"
                    className="input text-xs py-1.5 font-mono font-bold text-blue-700 bg-white w-full"
                  />
                </div>
              </div>

              {/* Dimensions Section for Sq.Ft & Running Ft */}
              {(item.unit === 'sq.ft' || item.unit === 'running ft' || (item.unit as string) === 'running meter' || item.length) && (
                <div className="pl-7 pt-1">
                  <div className="p-2 rounded-md bg-amber-50/70 border border-amber-200/80 flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-[10px] font-bold text-amber-900 uppercase tracking-wider flex items-center gap-1">
                      📐 Dimensions:
                    </span>
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] text-surface-600 font-medium">Length:</span>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        placeholder="L"
                        value={item.length || ''}
                        onChange={(e) => updateItem(idx, 'length', e.target.value)}
                        className="input text-xs py-1 px-1.5 w-16 bg-white font-mono text-center"
                      />
                    </div>

                    {item.unit === 'sq.ft' && (
                      <div className="flex items-center gap-1">
                        <span className="text-[10px] text-surface-600 font-medium">Width:</span>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          placeholder="W"
                          value={item.width || ''}
                          onChange={(e) => updateItem(idx, 'width', e.target.value)}
                          className="input text-xs py-1 px-1.5 w-16 bg-white font-mono text-center"
                        />
                      </div>
                    )}

                    <select
                      value={item.dimension_unit || 'ft'}
                      onChange={(e) => updateItem(idx, 'dimension_unit', e.target.value)}
                      className="input text-xs py-1 px-1.5 bg-white text-[11px]"
                    >
                      {DIMENSION_UNIT_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>

                    {item.calculated_sqft && Number(item.calculated_sqft) > 0 && (
                      <div className="ml-auto text-[11px] font-semibold text-amber-900 bg-amber-100/90 px-2 py-0.5 rounded border border-amber-300">
                        Total {item.unit === 'sq.ft' ? 'Area' : 'Length'}:{' '}
                        <span className="font-bold">{item.calculated_sqft}</span>{' '}
                        {item.unit === 'sq.ft' ? 'Sq.Ft' : (item.unit as string) === 'running meter' ? 'R.Mtr' : 'R.Ft'}
                        {item.rate && Number(item.rate) > 0 ? ` @ ₹${item.rate}` : ''}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={addItem}
          className="w-full py-2.5 border border-dashed border-surface-300 rounded-lg text-xs font-medium text-surface-600 hover:text-primary-600 hover:border-primary-400 hover:bg-primary-50/50 transition-colors flex items-center justify-center gap-1.5"
        >
          <Plus size={15} />
          <span>Add Another Item Row</span>
        </button>
      </div>

      {/* Additional Charges: Transportation, Loading & GST */}
      <div className="card p-3 sm:p-4 space-y-3 bg-surface-50/70 border border-surface-200">
        <div className="flex items-center justify-between border-b border-surface-200 pb-2">
          <div>
            <h3 className="text-xs font-bold text-surface-900 uppercase tracking-wider">
              Transportation, Loading & GST
            </h3>
            <p className="text-[11px] text-surface-500">
              Add separate charges and toggle optional 9% CGST + 9% SGST
            </p>
          </div>
          {itemsSubtotal > 0 && (
            <span className="text-xs font-mono font-bold text-surface-700 bg-white px-2 py-0.5 rounded border border-surface-200">
              Items: ₹{itemsSubtotal.toLocaleString('en-IN')}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-[11px] font-semibold text-surface-600 block mb-1">
              Transportation / Cartage Charges (₹)
            </label>
            <input
              type="number"
              min="0"
              value={transportCharges}
              onChange={(e) => setTransportCharges(e.target.value)}
              placeholder="e.g. 500"
              className="input text-xs py-1.5 font-mono"
            />
          </div>

          <div>
            <label className="text-[11px] font-semibold text-surface-600 block mb-1">
              Loading / Unloading Charges (₹)
            </label>
            <input
              type="number"
              min="0"
              value={loadingCharges}
              onChange={(e) => setLoadingCharges(e.target.value)}
              placeholder="e.g. 300"
              className="input text-xs py-1.5 font-mono"
            />
          </div>
        </div>

        {/* Overall Challan Level Discount */}
        <div className="pt-2 border-t border-surface-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-amber-50/40 p-2.5 rounded-lg border border-amber-200/80">
          <div className="flex items-center gap-2">
            <Tag size={16} className="text-amber-600" />
            <div>
              <span className="text-xs font-bold text-zinc-900 block">Overall Challan Discount</span>
              <span className="text-[10px] text-zinc-500">Apply cash (₹) or percentage (%) discount on entire challan</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-lg border border-surface-300 bg-white overflow-hidden text-xs">
              <button
                type="button"
                onClick={() => setOverallDiscountType('percent')}
                className={cn(
                  'px-2.5 py-1.5 font-bold transition-colors cursor-pointer',
                  overallDiscountType === 'percent'
                    ? 'bg-[#ea580c] text-white'
                    : 'text-surface-600 hover:bg-surface-100'
                )}
              >
                % Percent
              </button>
              <button
                type="button"
                onClick={() => setOverallDiscountType('amount')}
                className={cn(
                  'px-2.5 py-1.5 font-bold transition-colors cursor-pointer',
                  overallDiscountType === 'amount'
                    ? 'bg-[#ea580c] text-white'
                    : 'text-surface-600 hover:bg-surface-100'
                )}
              >
                ₹ Cash (Flat)
              </button>
            </div>
            <input
              type="number"
              min="0"
              value={overallDiscountValue}
              onChange={(e) => setOverallDiscountValue(e.target.value)}
              placeholder={overallDiscountType === 'percent' ? 'e.g. 5%' : 'e.g. 1000'}
              className="input text-xs py-1.5 w-28 font-mono bg-white"
            />
          </div>
        </div>

        {/* Advance Payment Received (below Discount) */}
        <div className="pt-2 border-t border-surface-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-emerald-50/50 p-2.5 rounded-lg border border-emerald-200/80">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="text-emerald-600" />
            <div>
              <span className="text-xs font-bold text-emerald-950 block">Advance Payment Received (₹)</span>
              <span className="text-[10px] text-emerald-700">Recorded automatically in Ledger Credit (green) mentioning Advance Payment</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              inputMode="decimal"
              value={advancePayment}
              onChange={(e) => setAdvancePayment(e.target.value.replace(/[^0-9.]/g, ''))}
              placeholder="e.g. 5000"
              className="input text-xs py-1.5 w-32 font-mono bg-white border-emerald-300 text-emerald-800 font-bold"
            />
            {(Number(advancePayment) || 0) > 0 && (
              <span className="text-xs font-bold text-emerald-700 font-mono whitespace-nowrap bg-emerald-100/80 px-2 py-1 rounded">
                + ₹{(Number(advancePayment) || 0).toLocaleString('en-IN')} Cr
              </span>
            )}
          </div>
        </div>

        {/* GST Toggle Option */}
        <div className="pt-2 border-t border-surface-200">
          <label className="flex items-start gap-2.5 cursor-pointer p-2 rounded-lg bg-white hover:bg-surface-100/60 transition-colors border border-surface-200">
            <input
              type="checkbox"
              checked={applyGst}
              onChange={(e) => setApplyGst(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded text-primary-600 focus:ring-primary-400 cursor-pointer"
            />
            <div className="flex-1 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-bold text-surface-900">
                  Apply GST (18%) — 9% CGST + 9% SGST
                </span>
                <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                  Auto Calculated
                </span>
              </div>
              <span className="text-[11px] text-surface-500 block mt-0.5">
                Auto-calculate 9% CGST + 9% SGST on subtotal. Leave unchecked if non-tax/estimate billing.
              </span>
            </div>
          </label>
        </div>

        {/* Additional 9% Toggle Option (Right after GST) */}
        <div className="pt-1">
          <label className="flex items-start gap-2.5 cursor-pointer p-2 rounded-lg hover:bg-amber-50/40 transition-colors border border-amber-200/80 bg-amber-50/20">
            <input
              type="checkbox"
              checked={applyAdditional9}
              onChange={(e) => setApplyAdditional9(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded text-amber-600 focus:ring-amber-400 cursor-pointer"
            />
            <div className="flex-1 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-bold text-surface-900">
                  Additional 9% Tax
                </span>
                <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 border border-amber-300">
                  +9% Extra
                </span>
              </div>
              <span className="text-[11px] text-surface-600 block mt-0.5">
                Auto-calculate extra 9% tax on taxable subtotal. Toggle on to include in calculation.
              </span>
            </div>
          </label>

          {/* Live Tax Calculation Breakdown if either GST or Additional 9% is applied */}
          {(applyGst || applyAdditional9) && taxableSubtotal > 0 && (
            <div className="mt-2.5 p-3 rounded-lg bg-white border border-surface-200 text-xs space-y-1.5 font-mono">
              <div className="flex justify-between text-surface-600">
                <span>Items Subtotal:</span>
                <span>₹{itemsSubtotal.toLocaleString('en-IN')}</span>
              </div>
              {transport > 0 && (
                <div className="flex justify-between text-surface-600">
                  <span>Transportation Charges:</span>
                  <span>+ ₹{transport.toLocaleString('en-IN')}</span>
                </div>
              )}
              {loading > 0 && (
                <div className="flex justify-between text-surface-600">
                  <span>Loading Charges:</span>
                  <span>+ ₹{loading.toLocaleString('en-IN')}</span>
                </div>
              )}
              <div className="flex justify-between font-semibold text-surface-800 pt-1 border-t border-surface-200">
                <span>Taxable Value:</span>
                <span>₹{taxableSubtotal.toLocaleString('en-IN')}</span>
              </div>
              {applyGst && (
                <>
                  <div className="flex justify-between text-emerald-700 font-semibold">
                    <span>CGST (9%):</span>
                    <span>+ ₹{cgstAmount.toLocaleString('en-IN')}</span>
                  </div>
                  <div className="flex justify-between text-emerald-700 font-semibold">
                    <span>SGST (9%):</span>
                    <span>+ ₹{sgstAmount.toLocaleString('en-IN')}</span>
                  </div>
                </>
              )}
              {applyAdditional9 && (
                <div className="flex justify-between text-amber-700 font-semibold">
                  <span>Additional 9% Tax:</span>
                  <span>+ ₹{additional9Amount.toLocaleString('en-IN')}</span>
                </div>
              )}
              <div className="flex justify-between font-extrabold text-surface-900 pt-1.5 border-t-2 border-surface-300 text-sm">
                <span>
                  Final Grand Total {applyGst && applyAdditional9 ? '(with 18% GST + 9% Addl)' : applyGst ? '(with 18% GST)' : '(with 9% Addl)'}:
                </span>
                <span className="text-primary-600">₹{totalAmount.toLocaleString('en-IN')}</span>
              </div>
              {(Number(advancePayment) || 0) > 0 && (
                <>
                  <div className="flex justify-between text-emerald-700 font-bold">
                    <span>Advance Payment Paid:</span>
                    <span>- ₹{(Number(advancePayment) || 0).toLocaleString('en-IN')}</span>
                  </div>
                  <div className="flex justify-between font-extrabold text-surface-900 pt-1 border-t border-dashed border-surface-300">
                    <span>Balance Payable:</span>
                    <span>₹{Math.max(0, totalAmount - (Number(advancePayment) || 0)).toLocaleString('en-IN')}</span>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Summary Footer Bar on Mobile & Desktop */}
      <div className="card p-3.5 sm:p-4 bg-surface-900 text-white flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div>
            <span className="text-[10px] text-surface-400 uppercase tracking-wider block">
              Total Quantity
            </span>
            <span className="text-lg sm:text-xl font-extrabold text-primary-400">
              {totalQuantity} <span className="text-xs text-white font-normal">{items[0]?.unit || 'sheets'}</span>
            </span>
          </div>
          {totalAmount > 0 && (
            <div className="pl-3 border-l border-surface-700">
              <span className="text-[10px] text-surface-400 uppercase tracking-wider block">
                Total Amount {applyGst || applyAdditional9 ? '(Incl. Tax)' : ''}
              </span>
              <span className="text-base sm:text-lg font-bold font-mono text-white">
                ₹{totalAmount.toLocaleString('en-IN')}
              </span>
            </div>
          )}
        </div>

        <div className="hidden sm:flex items-center gap-2">
          <button
            type="button"
            disabled={saving || isLockedForEmployee}
            onClick={handleSave}
            className="btn-primary py-2 px-5 text-xs font-semibold shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isLockedForEmployee ? (
              <>
                <Lock size={15} />
                <span>Locked (Admin Only)</span>
              </>
            ) : (
              <>
                <Save size={15} />
                <span>Save Changes</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Sticky Bottom Action Bar for Mobile */}
      <div className="sm:hidden fixed bottom-14 left-0 right-0 bg-white border-t border-surface-200 px-3 py-2 z-40 flex items-center justify-between gap-2 shadow-lg">
        <div className="flex flex-col">
          <div className="flex items-center gap-1.5">
            <span className="font-extrabold text-sm text-surface-900">
              {totalQuantity} {items[0]?.unit || 'sheets'}
            </span>
            {totalAmount > 0 && (
              <span className="text-xs font-bold text-primary-700 bg-primary-50 border border-primary-200 px-1.5 py-0.5 rounded font-mono">
                ₹{totalAmount.toLocaleString('en-IN')}
              </span>
            )}
          </div>
          <span className="text-[9px] text-surface-400 font-medium">
            {applyGst ? 'Total (Inc. 18% GST)' : totalAmount > 0 ? 'Total Amount' : 'Total Quantity'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowCancel(true)}
            className="btn-secondary py-2 px-3 text-xs"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || isLockedForEmployee}
            onClick={handleSave}
            className="btn-primary py-2 px-4 text-xs font-bold rounded-lg shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isLockedForEmployee ? (
              <>
                <Lock size={14} />
                <span>Locked</span>
              </>
            ) : (
              <>
                <Save size={14} />
                <span>Save</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Admin Modification Audit Reason Modal */}
      {isReasonModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-surface-200 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-surface-100">
              <div className="flex items-center gap-2">
                <div className="p-1.5 bg-amber-50 text-amber-600 rounded-lg">
                  <ShieldAlert size={18} />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-zinc-900">Admin Modification Audit Log</h3>
                  <p className="text-[11px] text-zinc-500">Challan: {challanNumber}</p>
                </div>
              </div>
              <button
                onClick={() => setIsReasonModalOpen(false)}
                className="p-1 text-surface-400 hover:text-surface-700 rounded-md"
              >
                <X size={16} />
              </button>
            </div>

            <div className="py-4 space-y-3">
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-[11px]">
                Modifications to approved or delivered delivery records are tracked permanently with your admin credentials.
              </div>

              <div className="space-y-1">
                <label className="font-bold text-zinc-700">Reason for Modification *</label>
                <textarea
                  rows={3}
                  value={modificationReason}
                  onChange={(e) => setModificationReason(e.target.value)}
                  placeholder="e.g. Corrected rate as per revised party quotation / adjusted delivered quantity"
                  className="input text-xs w-full py-2"
                  required
                />
              </div>
            </div>

            <div className="pt-3 border-t border-surface-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsReasonModalOpen(false)}
                className="btn-secondary py-1.5 px-3 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!modificationReason.trim() || saving}
                onClick={() => {
                  setIsReasonModalOpen(false);
                  executeSave(modificationReason);
                }}
                className="btn-primary py-1.5 px-4 text-xs font-bold disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Authorize & Save Edit'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={showCancel}
        title="Discard Changes?"
        message="Discard unsaved edits and return to challan view?"
        variant="warning"
        confirmLabel="Discard"
        onConfirm={() => router.replace(`/challans/${challanId}`)}
        onCancel={() => setShowCancel(false)}
      />
    </div>
  );
}
