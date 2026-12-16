'use client';

import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useApp } from '@/lib/context';
import {
  ArrowLeft,
  Plus,
  Trash2,
  Save,
  Send,
  Download,
  Building2,
  Calendar,
  Phone,
  MapPin,
  CheckCircle2,
  Sparkles,
  Layers,
  FileSpreadsheet,
  X,
  Search,
  ChevronDown,
  ArrowRight,
} from 'lucide-react';
import {
  cn,
  deduplicateMaterialRates,
  deduplicateCustomerSites,
  normalizeSiteKey,
  resolveSmartBackPath,
  setDescriptionRoomPrefix,
  extractRoomTagFromDescription,
  sortItemsRoomWise,
  STANDARD_ROOM_OPTIONS,
  NO_ROOM_VALUE,
  resolveRoomSelectValue,
  applyRoomSelectionToItem,
} from '@/lib/utils';
import { UNIT_OPTIONS } from '@/lib/validations';
import { Customer, CustomerSite, Quotation, QuotationItem, UnitType } from '@/types';
import { getCurrentUser } from '@/lib/auth';
import { exportQuotationToPDF } from '@/lib/pdf-quotation';
import { shareQuotationViaWhatsApp } from '@/lib/whatsapp';
import { SiteModal } from '@/components/customers/site-modal';

interface FormItem {
  id: string;
  item_description: string;
  brand?: string;
  colour_finish?: string;
  room?: string;
  code?: string;
  product_id?: string;
  unit: UnitType;
  quantity: string;
  rate: string;
  amount: number;
}

const emptyItem = (): FormItem => ({
  id: `it_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
  item_description: '',
  brand: '',
  unit: 'sheets',
  quantity: '1',
  rate: '',
  amount: 0,
});

function CreateQuotationContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const preselectedCustomerId = searchParams.get('customerId');
  const preselectedSite = searchParams.get('site');

  const {
    customers,
    getCustomer,
    peekNextQuotationNumber,
    createQuotation,
    createCustomer,
    updateCustomer,
    profile,
    showToast,
  } = useApp();

  const currentUser = useMemo(() => getCurrentUser(), []);

  // Form Basic Info
  const [quotationNumber, setQuotationNumber] = useState('');
  const [quotationDate, setQuotationDate] = useState(() => new Date().toISOString().slice(0, 10));

  // Customer State & Search
  const [customerName, setCustomerName] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState(false);
  const [customerSearchQuery, setCustomerSearchQuery] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Site Management State
  const [availableSites, setAvailableSites] = useState<CustomerSite[]>([]);
  const [selectedSiteId, setSelectedSiteId] = useState('');
  const [selectedSiteName, setSelectedSiteName] = useState('');
  const [siteIncharge, setSiteIncharge] = useState('');
  const [siteInchargePhone, setSiteInchargePhone] = useState('');
  const [showSiteModal, setShowSiteModal] = useState(false);

  // Charges, Discount & GST
  const [applyGst, setApplyGst] = useState(true);
  const [applyAdditional9, setApplyAdditional9] = useState(false);
  const [transportCharges, setTransportCharges] = useState('');
  const [loadingCharges, setLoadingCharges] = useState('');
  const [discountType, setDiscountType] = useState<'percent' | 'amount'>('percent');
  const [discountValue, setDiscountValue] = useState('');
  const [advancePayment, setAdvancePayment] = useState('');
  const [notes, setNotes] = useState('');
  const [preparedBy, setPreparedBy] = useState(currentUser?.name || 'Vrushank');

  // Items State
  const [items, setItems] = useState<FormItem[]>([emptyItem()]);
  const [isSaving, setIsSaving] = useState(false);

  const prefilledKeyRef = useRef<string | null>(null);
  const quotationNumDateRef = useRef<string | null>(null);

  // Initialize Next Quotation Number
  useEffect(() => {
    if (quotationNumDateRef.current === quotationDate) return;
    quotationNumDateRef.current = quotationDate;
    try {
      const nextNum = peekNextQuotationNumber ? peekNextQuotationNumber(quotationDate) : 'QT/2026-27/001';
      setQuotationNumber(nextNum);
    } catch {
      setQuotationNumber('QT/2026-27/001');
    }
  }, [peekNextQuotationNumber, quotationDate]);

  // Handle outside click for customer dropdown
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsCustomerDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  // Pre-fill if customerId is passed in URL (only once per customerId + site)
  useEffect(() => {
    if (preselectedCustomerId) {
      const prefillKey = `${preselectedCustomerId}:${preselectedSite || ''}`;
      if (prefilledKeyRef.current === prefillKey) return;
      const cust = getCustomer(preselectedCustomerId);
      if (cust) {
        prefilledKeyRef.current = prefillKey;
        setSelectedCustomerId(cust.id);
        setCustomerName(cust.business_name || cust.name || '');
        setCustomerPhone(cust.phone || '');
        setDeliveryAddress(cust.delivery_address || cust.billing_address || '');
        let initialSiteName = 'Site 1';
        let initialSiteId = '';
        if (cust.sites && cust.sites.length > 0) {
          setAvailableSites(cust.sites);
          if (preselectedSite) {
            const matched = cust.sites.find(
              (s) => s.site_name?.toLowerCase() === preselectedSite.toLowerCase()
            );
            if (matched) {
              initialSiteId = matched.id;
              initialSiteName = matched.site_name;
              setSelectedSiteId(matched.id);
              setSelectedSiteName(matched.site_name);
              if (matched.site_address) setDeliveryAddress(matched.site_address);
            }
          } else {
            initialSiteId = cust.sites[0].id;
            initialSiteName = cust.sites[0].site_name || 'Site 1';
            setSelectedSiteId(initialSiteId);
            setSelectedSiteName(initialSiteName);
            if (cust.sites[0].site_address) setDeliveryAddress(cust.sites[0].site_address);
          }
        }

        // Auto-load material rates if available (deduplicated)
        const dedupedCustRates = deduplicateMaterialRates(cust.material_rates, cust.sites);
        if (dedupedCustRates.length > 0) {
          const initSiteKey = normalizeSiteKey(initialSiteName);
          const siteFiltered = dedupedCustRates.filter(
            (mr) =>
              !initSiteKey ||
              initSiteKey === 'all sites' ||
              normalizeSiteKey(mr.site_name || mr.site_id) === initSiteKey ||
              (initialSiteId && mr.site_id === initialSiteId) ||
              (!mr.site_name && !mr.site_id)
          );
          const source = siteFiltered.length > 0 ? siteFiltered : dedupedCustRates;
          const fetched: FormItem[] = sortItemsRoomWise(
            source.map((mr, idx) => {
              const rawDesc = mr.particulars || mr.material || 'LAMINATE / FINISH';
              const cleanDesc = mr.room && !/^challan\s+selection$/i.test(mr.room.trim())
                ? setDescriptionRoomPrefix(rawDesc, mr.room)
                : rawDesc.trim();
              const r = Number(mr.rate) || 0;
              return {
                id: `it_af_${Date.now()}_${idx}`,
                item_description: cleanDesc,
                brand: mr.company_name || '',
                code: mr.code || '',
                product_id: mr.code || '',
                unit: ((mr as any).unit as UnitType) || 'sheets',
                quantity: '1',
                rate: String(r),
                amount: r,
              };
            }),
            dedupedCustRates
          );
          if (fetched.length > 0) {
            setItems(fetched);
          }
        }
      }
    }
  }, [preselectedCustomerId, preselectedSite, getCustomer]);

  // Filtered customer list for autocomplete
  const filteredCustomers = useMemo(() => {
    if (!customerSearchQuery.trim()) return customers.slice(0, 8);
    const q = customerSearchQuery.toLowerCase();
    return customers.filter(
      (c) =>
        (c.business_name && c.business_name.toLowerCase().includes(q)) ||
        (c.name && c.name.toLowerCase().includes(q)) ||
        (c.phone && c.phone.includes(q)) ||
        (c.contact_person && c.contact_person.toLowerCase().includes(q))
    ).slice(0, 10);
  }, [customers, customerSearchQuery]);

  const matchedCustomer = useMemo(() => {
    if (selectedCustomerId) {
      return customers.find((c) => c.id === selectedCustomerId);
    }
    const qName = customerName.trim().toLowerCase();
    if (!qName) return undefined;
    return customers.find(
      (c) =>
        (c.business_name && c.business_name.toLowerCase() === qName) ||
        (c.name && c.name.toLowerCase() === qName)
    );
  }, [customers, selectedCustomerId, customerName]);

  // Multiple Sites derivation (deduplicated strictly by normalized site name)
  const customerSites: CustomerSite[] = useMemo(() => {
    const rawCombined: CustomerSite[] = [];
    if (matchedCustomer?.sites && Array.isArray(matchedCustomer.sites)) {
      rawCombined.push(...matchedCustomer.sites);
    }
    if (availableSites.length > 0) {
      rawCombined.push(...availableSites);
    }

    const list = deduplicateCustomerSites(rawCombined);

    if (list.length === 0) {
      const addr = deliveryAddress || matchedCustomer?.delivery_address || '';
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
  }, [matchedCustomer?.sites, availableSites, deliveryAddress, matchedCustomer?.delivery_address, matchedCustomer?.id]);

  // Select customer from dropdown
  const handleSelectCustomer = (customer: Customer) => {
    setSelectedCustomerId(customer.id);
    const displayName = customer.business_name || customer.name || '';
    setCustomerName(displayName);
    setCustomerSearchQuery(displayName);
    setCustomerPhone(customer.phone || '');
    setIsCustomerDropdownOpen(false);

    let sId = '';
    let sName = 'Site 1';
    const dedupedSites = deduplicateCustomerSites(customer.sites);
    if (dedupedSites.length > 0) {
      setAvailableSites(dedupedSites);
      sId = dedupedSites[0].id;
      sName = dedupedSites[0].site_name || 'Site 1';
      setSelectedSiteId(sId);
      setSelectedSiteName(sName);
      setDeliveryAddress(dedupedSites[0].site_address || customer.delivery_address || customer.billing_address || '');
      setSiteIncharge(dedupedSites[0].contact_person || (dedupedSites[0] as any).site_incharge || '');
      setSiteInchargePhone(dedupedSites[0].phone || (dedupedSites[0] as any).incharge_phone || '');
    } else {
      setAvailableSites([]);
      setSelectedSiteId('');
      setSelectedSiteName('Site 1');
      setDeliveryAddress(customer.delivery_address || customer.billing_address || '');
      setSiteIncharge('');
      setSiteInchargePhone('');
    }

    // Auto-load material rates for selected site immediately using the clicked customer record
    populateItemsForSite(sName, sId, false, customer);
    showToast(`Loaded ${displayName} (${sName})`, 'info');
  };

  // Helper to filter materials strictly for the selected site (deduplicated, never mixing sites)
  const dedupedCustomerRates = useMemo(() => {
    return deduplicateMaterialRates(matchedCustomer?.material_rates, customerSites);
  }, [matchedCustomer?.material_rates, customerSites]);

  const getMaterialsForSite = (siteName?: string | null, siteId?: string | null, customerOverride?: Customer | null) => {
    const baseRates = customerOverride
      ? deduplicateMaterialRates(customerOverride.material_rates, customerOverride.sites)
      : dedupedCustomerRates;
    if (!baseRates || baseRates.length === 0) return [];

    const targetKey = normalizeSiteKey(siteName);
    const targetId = (siteId || '').trim();

    if (targetKey && targetKey !== 'all sites') {
      return baseRates.filter((mr) => {
        const mrSiteKey = normalizeSiteKey(mr.site_name || mr.site_id);
        const mrSiteId = (mr.site_id || '').trim();
        if (mrSiteKey && mrSiteKey === targetKey) return true;
        if (targetId && mrSiteId && mrSiteId === targetId) return true;
        if (!mrSiteKey && !mrSiteId && targetKey === 'site 1') return true;
        return false;
      });
    }

    return baseRates;
  };

  const populateItemsForSite = (siteName?: string | null, siteId?: string | null, notify = false, customerOverride?: Customer | null) => {
    const matchedRates = getMaterialsForSite(siteName, siteId, customerOverride);
    if (matchedRates.length === 0) {
      if (notify) {
        showToast(`No agreed rates found for ${siteName || 'selected site'}`, 'info');
      }
      return;
    }

    const rateSource = customerOverride?.material_rates || dedupedCustomerRates;
    const fetched: FormItem[] = sortItemsRoomWise(
      matchedRates.map((mr, idx) => {
        const rawDesc = mr.particulars || mr.material || 'LAMINATE / FINISH';
        const cleanDesc = mr.room && !/^challan\s+selection$/i.test(mr.room.trim())
          ? setDescriptionRoomPrefix(rawDesc, mr.room)
          : rawDesc.trim();
        const r = Number(mr.rate) || 0;
        return {
          id: `it_af_${Date.now()}_${idx}`,
          item_description: cleanDesc,
          brand: mr.company_name || (mr as any).brand || '',
          code: mr.code || '',
          product_id: mr.code || '',
          unit: ((mr as any).unit as UnitType) || 'sheets',
          quantity: '1',
          rate: String(r),
          amount: r,
        };
      }),
      rateSource
    );

    setItems(fetched);
    if (notify) {
      showToast(
        `⚡ Auto-fetched ${fetched.length} agreed materials for ${siteName || 'Site'} with locked rates!`,
        'success'
      );
    }
  };

  // Auto-Fetch Customer Agreed Materials
  const handleAutoFetchAgreedMaterials = () => {
    populateItemsForSite(selectedSiteName, selectedSiteId, true);
  };

  // Item row operations
  const handleItemChange = (index: number, field: keyof FormItem, value: any) => {
    let cleanValue = value;
    if (field === 'quantity' || field === 'rate') {
      const str = String(value ?? '');
      const sanitized = str.replace(/[^0-9.]/g, '');
      const dotParts = sanitized.split('.');
      cleanValue = dotParts.length > 2 ? `${dotParts[0]}.${dotParts.slice(1).join('')}` : sanitized;
    }
    setItems((prev) => {
      const next = [...prev];
      const cur = { ...next[index], [field]: cleanValue };
      if (field === 'room') {
        const applied = applyRoomSelectionToItem(next[index], String(value || ''));
        cur.item_description = applied.item_description;
        cur.room = applied.room;
        cur.colour_finish = applied.colour_finish;
      }
      const q = parseFloat(cur.quantity) || 0;
      const r = parseFloat(cur.rate) || 0;
      cur.amount = Math.round(q * r * 100) / 100;
      next[index] = cur;
      return next;
    });
  };

  const handleAddItem = () => {
    setItems((prev) => [...prev, emptyItem()]);
  };

  const handleRemoveItem = (index: number) => {
    if (items.length <= 1) return;
    setItems((prev) => prev.filter((_, i) => i !== index));
  };

  // Calculations
  const totalQuantity = items.reduce((sum, it) => sum + (parseFloat(it.quantity) || 0), 0);
  const subtotalAmount = items.reduce((sum, it) => sum + (it.amount || 0), 0);
  const parsedTransport = parseFloat(transportCharges) || 0;
  const parsedLoading = parseFloat(loadingCharges) || 0;
  const grossSubtotal = subtotalAmount + parsedTransport + parsedLoading;
  const parsedDiscountVal = parseFloat(discountValue) || 0;
  const discountAmount =
    parsedDiscountVal > 0 && grossSubtotal > 0
      ? discountType === 'percent'
        ? Math.round(((grossSubtotal * parsedDiscountVal) / 100) * 100) / 100
        : Math.min(grossSubtotal, parsedDiscountVal)
      : 0;
  const taxableBase = Math.max(0, Math.round((grossSubtotal - discountAmount) * 100) / 100);
  const cgstAmount = applyGst && taxableBase > 0 ? Math.round(taxableBase * 0.09 * 100) / 100 : 0;
  const sgstAmount = applyGst && taxableBase > 0 ? Math.round(taxableBase * 0.09 * 100) / 100 : 0;
  const additional9Amount = applyAdditional9 && taxableBase > 0 ? Math.round(taxableBase * 0.09 * 100) / 100 : 0;
  const totalAmount = Math.round((taxableBase + cgstAmount + sgstAmount + additional9Amount) * 100) / 100;

  // Validation
  const validateForm = (): boolean => {
    if (!customerName.trim()) {
      showToast('Please select or enter customer name', 'error');
      return false;
    }
    const validItems = items.filter((it) => it.item_description.trim() && (parseFloat(it.quantity) || 0) > 0);
    if (validItems.length === 0) {
      showToast('Please add at least one valid item with description and quantity', 'error');
      return false;
    }
    return true;
  };

  // Save Quotation Handler (Save only, Save + WhatsApp, Save + PDF)
  const handleSaveQuotation = async (action: 'save' | 'whatsapp' | 'pdf' | 'challan') => {
    if (isSaving) return;
    if (!validateForm()) return;

    try {
      setIsSaving(true);

      // 1. Ensure Customer exists and sites are retained
      let custId = selectedCustomerId;
      let targetCust = matchedCustomer;

      if (!targetCust && customerName.trim()) {
        const initialSites = selectedSiteName && selectedSiteName !== 'All Sites'
          ? [{
              id: selectedSiteId || `site_cust_${Date.now()}`,
              customer_id: '',
              site_name: selectedSiteName,
              site_address: deliveryAddress.trim() || 'Thane (W)',
              is_active: true,
              created_at: new Date().toISOString(),
            }]
          : [];
        const newCust = createCustomer({
          skipServerSync: true,
          name: customerName.trim(),
          business_name: customerName.trim(),
          phone: customerPhone.trim() || undefined,
          delivery_address: deliveryAddress.trim() || undefined,
          billing_address: deliveryAddress.trim() || undefined,
          sites: initialSites,
          created_by: currentUser?.username || preparedBy.trim() || 'admin',
          creator_name: currentUser?.name || preparedBy.trim() || 'Admin SH',
          user_id: currentUser?.username || 'admin',
        });
        custId = newCust.id;
        targetCust = newCust;
        setSelectedCustomerId(newCust.id);
        const { persistCustomerToServer } = await import('@/lib/demo-store');
        await persistCustomerToServer(newCust).catch(() => {});
      } else if (targetCust) {
        const existingSites = Array.isArray(targetCust.sites) ? [...targetCust.sites] : [];
        let updatedSites = existingSites;
        if (selectedSiteName && selectedSiteName !== 'All Sites') {
          const siteIdx = existingSites.findIndex(
            (s) =>
              (selectedSiteId && s.id === selectedSiteId) ||
              (s.site_name && normalizeSiteKey(s.site_name) === normalizeSiteKey(selectedSiteName))
          );
          if (siteIdx === -1) {
            updatedSites = [
              ...existingSites,
              {
                id: selectedSiteId || `site_${targetCust.id}_${Date.now()}`,
                customer_id: targetCust.id,
                site_name: selectedSiteName,
                site_address: deliveryAddress.trim() || targetCust.delivery_address || 'Thane (W)',
                contact_person: siteIncharge.trim() || undefined,
                site_incharge: siteIncharge.trim() || undefined,
                phone: siteInchargePhone.trim() || undefined,
                is_active: true,
                created_at: new Date().toISOString(),
              },
            ];
          } else {
            updatedSites = existingSites.map((s, idx) =>
              idx !== siteIdx
                ? s
                : {
                    ...s,
                    ...(deliveryAddress.trim() ? { site_address: deliveryAddress.trim(), location: deliveryAddress.trim() } : {}),
                    ...(siteIncharge.trim() ? { contact_person: siteIncharge.trim(), site_incharge: siteIncharge.trim() } : {}),
                    ...(siteInchargePhone.trim() ? { phone: siteInchargePhone.trim() } : {}),
                  }
            );
          }
        }
        const updatedCust = updateCustomer(targetCust.id, {
          skipServerSync: true,
          phone: customerPhone.trim() || targetCust.phone,
          delivery_address: deliveryAddress.trim() || targetCust.delivery_address,
          sites: deduplicateCustomerSites(updatedSites),
        });
        if (updatedCust) {
          const { persistCustomerToServer } = await import('@/lib/demo-store');
          await persistCustomerToServer(updatedCust).catch(() => {});
        }
      }

      // 2. Build Quotation Payload
      const validItems = sortItemsRoomWise(
        items.filter((it) => it.item_description.trim()),
        matchedCustomer?.material_rates
      );
      const quotationData: Partial<Quotation> = {
        quotation_number: quotationNumber.trim() || `QT/${Date.now().toString().slice(-4)}`,
        quotation_date: quotationDate,
        customer_id: custId || targetCust?.id || `cust_${Date.now()}`,
        customer_name: customerName.trim(),
        customer_phone: customerPhone.trim() || undefined,
        customer_address: deliveryAddress.trim() || undefined,
        site_id: selectedSiteId || undefined,
        site_name: selectedSiteName || undefined,
        site_incharge: siteIncharge.trim() || undefined,
        site_incharge_phone: siteInchargePhone.trim() || undefined,
        delivery_address: deliveryAddress.trim() || undefined,
        status: 'saved',
        total_quantity: totalQuantity,
        subtotal_amount: taxableBase,
        transportation_charges: parsedTransport,
        selection_charges: parsedLoading,
        discount_type: discountAmount > 0 ? discountType : null,
        discount_value: discountAmount > 0 ? parsedDiscountVal : null,
        discount_amount: discountAmount > 0 ? discountAmount : null,
        advance_payment: (parseFloat(advancePayment) || 0) > 0 ? parseFloat(advancePayment) : null,
        apply_gst: applyGst,
        cgst_amount: cgstAmount,
        sgst_amount: sgstAmount,
        apply_additional_9: applyAdditional9,
        additional_9_amount: additional9Amount,
        total_amount: totalAmount,
        notes: notes.trim() || null,
        prepared_by: currentUser?.role === 'employee' ? (currentUser.name || currentUser.username || preparedBy) : (preparedBy.trim() || 'Vrushank'),
        created_by: currentUser?.username || 'admin',
      };

      const quotationItems: Partial<QuotationItem>[] = validItems.map((it, idx) => ({
        serial_number: idx + 1,
        item_description: it.item_description.trim(),
        brand: it.brand?.trim() || null,
        colour_finish: it.colour_finish || null,
        room: it.room || null,
        code: it.code?.trim() || it.product_id?.trim() || null,
        product_id: it.product_id?.trim() || it.code?.trim() || null,
        unit: it.unit,
        quantity: parseFloat(it.quantity) || 1,
        rate: parseFloat(it.rate) || 0,
        amount: it.amount,
      }));

      const saved = createQuotation({ ...quotationData, skipServerSync: true }, quotationItems);
      const { persistQuotationToServer } = await import('@/lib/demo-store');
      const syncRes = await persistQuotationToServer(saved).catch(() => ({ success: false }));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('app-reload-data'));
      }
      if (!syncRes.success) {
        showToast(`Quotation ${saved.quotation_number} saved locally; cloud sync retrying...`, 'info');
      } else {
        showToast(`Quotation ${saved.quotation_number} saved to Quotations & Customer Profile!`, 'success');
      }

      if (action === 'whatsapp') {
        shareQuotationViaWhatsApp({
          quotation: saved,
          profile,
          onToast: showToast,
        });
      } else if (action === 'pdf') {
        exportQuotationToPDF(saved, profile, 'a4');
        showToast('Downloaded Quotation PDF!', 'success');
      } else if (action === 'challan') {
        router.push(
          `/challans/new?customerId=${encodeURIComponent(saved.customer_id)}&quotationId=${encodeURIComponent(saved.id)}&site=${encodeURIComponent(saved.site_name || '')}&siteId=${encodeURIComponent(saved.site_id || '')}`
        );
        return;
      }

      // If just saved or shared, replace route so Back doesn't bounce into form
      setTimeout(() => {
        if (saved.customer_id) {
          router.replace(`/customers/${saved.customer_id}`);
        } else {
          router.replace('/customers');
        }
      }, 700);
    } catch (err: any) {
      console.error('Error saving quotation:', err);
      showToast(err?.message || 'Failed to generate quotation', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-4 pb-20 max-w-5xl mx-auto">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-surface-200">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => router.push(resolveSmartBackPath('/quotations/new', '/quotations'))}
            className="p-1.5 rounded-lg text-surface-500 hover:text-surface-900 hover:bg-surface-100 transition-colors cursor-pointer"
            title="Back to previous page"
          >
            <ArrowLeft size={18} />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <span className="p-1.5 rounded-lg bg-blue-100 text-blue-700">
                <FileSpreadsheet size={16} />
              </span>
              <h1 className="text-lg sm:text-xl font-black text-surface-950 tracking-tight">
                New Fast Quotation / Estimate
              </h1>
            </div>
            <p className="text-xs text-surface-500 mt-0.5">
              Select party, add materials &amp; locked rates, and send directly via WhatsApp.
            </p>
          </div>
        </div>

        {/* Action Header Buttons */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* ⚡ Send WhatsApp (Primary Quick Action) */}
          <button
            type="button"
            disabled={isSaving}
            onClick={() => handleSaveQuotation('whatsapp')}
            className="px-3.5 py-2 text-xs font-black text-white bg-emerald-600 hover:bg-emerald-700 active:scale-95 rounded-lg flex items-center gap-1.5 shadow-xs cursor-pointer transition-all disabled:opacity-50"
            title="Save and instantly open WhatsApp to send quotation"
          >
            <Send size={14} />
            <span>⚡ Save &amp; Send WhatsApp</span>
          </button>

          {/* Download PDF */}
          <button
            type="button"
            disabled={isSaving}
            onClick={() => handleSaveQuotation('pdf')}
            className="px-3 py-2 text-xs font-bold text-surface-700 bg-surface-100 hover:bg-surface-200 active:scale-95 rounded-lg flex items-center gap-1.5 border border-surface-300 cursor-pointer transition-all disabled:opacity-50"
            title="Save & Download official A4 PDF"
          >
            <Download size={14} />
            <span className="hidden sm:inline">PDF</span>
          </button>

          {/* Save Draft */}
          <button
            type="button"
            disabled={isSaving}
            onClick={() => handleSaveQuotation('save')}
            className="px-3.5 py-2 text-xs font-bold text-white bg-zinc-900 hover:bg-zinc-800 active:scale-95 rounded-lg flex items-center gap-1.5 shadow-xs cursor-pointer transition-all disabled:opacity-50"
          >
            <Save size={14} />
            <span>Save</span>
          </button>
        </div>
      </div>

      {/* Main Form Body */}
      <div className="space-y-4">
        {/* Card 1: Quotation Header & Customer Selection */}
        <div className="card p-4 sm:p-5 space-y-4 bg-white border border-surface-200 shadow-2xs">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {/* Quotation Number */}
            <div>
              <label className="label text-[11px] font-bold text-surface-700">Quotation No.</label>
              <input
                type="text"
                className="input text-xs font-mono font-bold bg-surface-50 text-blue-700 border-surface-300"
                value={quotationNumber}
                onChange={(e) => setQuotationNumber(e.target.value)}
                placeholder="QT/2026-27/001"
              />
            </div>

            {/* Quotation Date */}
            <div>
              <label className="label text-[11px] font-bold text-surface-700">Date</label>
              <div className="relative">
                <input
                  type="date"
                  className="input text-xs font-bold pl-8 border-surface-300"
                  value={quotationDate}
                  onChange={(e) => setQuotationDate(e.target.value)}
                />
                <Calendar size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-surface-400" />
              </div>
            </div>

            {/* Prepared By */}
            <div>
              <label className="label text-[11px] font-bold text-surface-700">Prepared By</label>
              {currentUser?.role === 'employee' ? (
                <div className="input text-xs font-semibold text-surface-800 bg-surface-100 border-surface-200 flex items-center px-3 cursor-not-allowed select-none">
                  {currentUser.name || currentUser.username}
                </div>
              ) : (
                <input
                  type="text"
                  className="input text-xs font-semibold border-surface-300"
                  value={preparedBy}
                  onChange={(e) => setPreparedBy(e.target.value)}
                  placeholder="Staff name"
                />
              )}
            </div>
          </div>

          <div className="w-full h-px bg-surface-200" />

          {/* Customer Search & Name Selection */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-start">
            {/* Customer Search / Name Autocomplete */}
            <div className="md:col-span-6 relative" ref={dropdownRef}>
              <label className="label text-[11px] font-bold text-surface-700 flex items-center justify-between">
                <span>Select Party / Customer Name *</span>
                {matchedCustomer && (
                  <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-200">
                    ✓ Registered Party
                  </span>
                )}
              </label>
              <div className="relative">
                <input
                  type="text"
                  className="input text-xs font-bold pl-8 pr-8 border-surface-300 text-surface-900"
                  placeholder="Type or select customer / architect name..."
                  value={customerName}
                  onFocus={() => setIsCustomerDropdownOpen(true)}
                  onChange={(e) => {
                    setCustomerName(e.target.value);
                    setCustomerSearchQuery(e.target.value);
                    setIsCustomerDropdownOpen(true);
                    if (selectedCustomerId && e.target.value !== matchedCustomer?.business_name) {
                      setSelectedCustomerId('');
                    }
                  }}
                />
                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-surface-400" />
                <button
                  type="button"
                  onClick={() => setIsCustomerDropdownOpen(!isCustomerDropdownOpen)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-surface-400 hover:text-surface-700 cursor-pointer"
                >
                  <ChevronDown size={14} />
                </button>
              </div>

              {/* Autocomplete Dropdown List */}
              {isCustomerDropdownOpen && (
                <div className="absolute z-30 left-0 right-0 mt-1 bg-white border border-surface-200 rounded-xl shadow-lg max-h-56 overflow-y-auto">
                  {filteredCustomers.length === 0 ? (
                    <div className="p-3 text-xs text-surface-500 text-center">
                      No matching party found. You can enter &quot;{customerName}&quot; as a new party.
                    </div>
                  ) : (
                    filteredCustomers.map((c) => (
                      <div
                        key={c.id}
                        onClick={() => handleSelectCustomer(c)}
                        className="p-2.5 hover:bg-blue-50/70 border-b border-surface-100 last:border-none cursor-pointer flex items-center justify-between transition-colors"
                      >
                        <div>
                          <div className="text-xs font-extrabold text-surface-900">
                            {c.business_name || c.name}
                          </div>
                          <div className="text-[11px] text-surface-500 flex items-center gap-2">
                            {c.contact_person && <span>{c.contact_person}</span>}
                            {c.phone && <span>📞 {c.phone}</span>}
                          </div>
                        </div>
                        {Array.isArray(c.sites) && c.sites.length > 0 && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-orange-50 text-[#ea580c] border border-orange-200">
                            {c.sites.length} site(s)
                          </span>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Customer Phone (For WhatsApp Send) */}
            <div className="md:col-span-3">
              <label className="label text-[11px] font-bold text-surface-700">
                WhatsApp / Phone Number
              </label>
              <div className="relative">
                <input
                  type="tel"
                  className="input text-xs font-bold pl-8 border-surface-300"
                  placeholder="e.g. 98203 31717"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                />
                <Phone size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-surface-400" />
              </div>
            </div>

            {/* Delivery / Site Address */}
            <div className="md:col-span-3">
              <label className="label text-[11px] font-bold text-surface-700">
                Site / Delivery Address
              </label>
              <div className="relative">
                <input
                  type="text"
                  className="input text-xs font-medium pl-8 border-surface-300"
                  placeholder="e.g. Kalpataru Paramount, Thane"
                  value={deliveryAddress}
                  onChange={(e) => setDeliveryAddress(e.target.value)}
                />
                <MapPin size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-surface-400" />
              </div>
            </div>
          </div>

          {/* Multiple Site Selector Pills */}
          {customerSites.length > 0 && (
            <div className="pt-2 border-t border-surface-100 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-surface-800 flex items-center gap-1.5">
                  <Building2 size={13} className="text-[#ea580c]" />
                  <span>Target Delivery Site ({customerSites.length} Configured)</span>
                </span>
                <button
                  type="button"
                  onClick={() => setShowSiteModal(true)}
                  className="text-[11px] font-bold text-[#ea580c] hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <Plus size={11} />
                  <span>+ Add Another Site</span>
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                {customerSites.map((s, idx) => {
                  const sName = s.site_name || s.name || `Site ${idx + 1}`;
                  const isSelected = selectedSiteId
                    ? selectedSiteId === s.id
                    : normalizeSiteKey(selectedSiteName) === normalizeSiteKey(sName);
                  const sIncharge = (s.contact_person || (s as any).site_incharge || '').trim();
                  const sPhone = (s.phone || (s as any).incharge_phone || '').trim();
                  return (
                    <button
                      key={s.id || idx}
                      type="button"
                      onClick={() => {
                        setSelectedSiteId(s.id);
                        setSelectedSiteName(sName);
                        if (s.site_address) setDeliveryAddress(s.site_address);
                        setSiteIncharge(sIncharge);
                        setSiteInchargePhone(sPhone);
                        populateItemsForSite(sName, s.id, true);
                      }}
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-xs font-bold transition-all border flex items-center gap-1.5 cursor-pointer',
                        isSelected
                          ? 'bg-[#ea580c] text-white border-[#ea580c] shadow-xs'
                          : 'bg-surface-50 text-surface-700 border-surface-200 hover:bg-surface-100'
                      )}
                    >
                      <Building2 size={12} />
                      <span>{sName}</span>
                      {s.site_address && (
                        <span className="text-[10px] opacity-75 truncate max-w-[120px]">
                          ({s.site_address})
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
                <div>
                  <label className="block text-[10px] font-bold text-surface-700 uppercase tracking-wider mb-0.5">
                    Site Contact Person / Incharge
                  </label>
                  <input
                    type="text"
                    value={siteIncharge}
                    onChange={(e) => setSiteIncharge(e.target.value)}
                    placeholder="Site Contact Person Name"
                    className="input text-xs py-1 px-2 bg-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-surface-700 uppercase tracking-wider mb-0.5">
                    Site Contact Number
                  </label>
                  <input
                    type="text"
                    value={siteInchargePhone}
                    onChange={(e) => setSiteInchargePhone(e.target.value)}
                    placeholder="Site Incharge Phone Number"
                    className="input text-xs py-1 px-2 font-mono bg-white"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Quick Auto-Fill Agreed Materials if Customer has Material Rates */}
          {matchedCustomer?.material_rates && matchedCustomer.material_rates.length > 0 && (
            <div className="p-3 rounded-xl bg-orange-50/80 border border-orange-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Sparkles size={16} className="text-[#ea580c]" />
                <div className="text-xs">
                  <span className="font-bold text-orange-950">
                    {getMaterialsForSite(selectedSiteName, selectedSiteId).length} Agreed Material Rates found for {selectedSiteName || 'Customer'}!
                  </span>
                  <span className="text-orange-800/80 block text-[11px]">
                    Pre-fill descriptions, internal finishes, and agreed contract rates with 1-Click.
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={handleAutoFetchAgreedMaterials}
                className="py-1 px-2.5 text-xs font-bold bg-[#ea580c] hover:bg-[#c2410c] text-white rounded-lg shadow-2xs shrink-0 cursor-pointer"
              >
                ⚡ Auto-Fill {selectedSiteName ? `${selectedSiteName} Rates` : 'Agreed Rates'} ({getMaterialsForSite(selectedSiteName, selectedSiteId).length})
              </button>
            </div>
          )}
        </div>

        {/* Card 2: Itemized Particulars, Quantity, Rate & Amount */}
        <div className="card p-4 sm:p-5 space-y-3 bg-white border border-surface-200 shadow-2xs">
          <div className="flex items-center justify-between pb-2 border-b border-surface-100">
            <div className="flex items-center gap-2">
              <Layers size={16} className="text-blue-600" />
              <h3 className="text-xs font-black uppercase tracking-wider text-surface-800">
                Quotation Items ({items.length})
              </h3>
            </div>
            <button
              type="button"
              onClick={handleAddItem}
              className="py-1 px-2.5 text-xs font-bold bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 rounded-lg flex items-center gap-1 cursor-pointer transition-colors"
            >
              <Plus size={12} />
              <span>Add Row</span>
            </button>
          </div>

          {/* Desktop Items Table */}
          <div className="overflow-x-auto border border-surface-200 rounded-xl">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-surface-50 border-b border-surface-200 text-surface-700 font-bold uppercase text-[10px]">
                <tr>
                  <th className="py-2.5 px-2 text-center w-10">#</th>
                  <th className="py-2.5 px-3">Item Description / Particulars *</th>
                  <th className="py-2.5 px-2 w-32">Brand / Finish</th>
                  <th className="py-2.5 px-2 w-24">Unit</th>
                  <th className="py-2.5 px-2 w-20 text-right">Qty *</th>
                  <th className="py-2.5 px-2.5 w-28 text-right">Rate (₹)</th>
                  <th className="py-2.5 px-3 w-28 text-right">Amount (₹)</th>
                  <th className="py-2.5 px-2 text-center w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-100">
                {items.map((it, idx) => (
                  <tr key={it.id || idx} className="hover:bg-surface-50/50">
                    <td className="p-2 text-center font-bold text-surface-500">
                      {idx + 1}
                    </td>
                    <td className="p-2">
                      <div className="flex flex-col sm:flex-row gap-1.5">
                        <select
                          value={resolveRoomSelectValue(it)}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === '__current_custom__') return;
                            handleItemChange(idx, 'room', val);
                          }}
                          className="input text-[11px] py-1.5 px-1.5 font-bold text-orange-800 bg-orange-50/70 border-orange-200 sm:w-32 shrink-0"
                          title="Room / Area"
                        >
                          <option value="">Room...</option>
                          <option value={NO_ROOM_VALUE}>No Room (Plain)</option>
                          {extractRoomTagFromDescription(it.item_description) &&
                            !STANDARD_ROOM_OPTIONS.some(
                              (opt) => opt.toLowerCase() === extractRoomTagFromDescription(it.item_description).toLowerCase()
                            ) && (
                              <option value="__current_custom__">
                                {extractRoomTagFromDescription(it.item_description)}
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
                          className="input text-xs py-1.5 px-2 font-semibold text-surface-900 border-surface-300 w-full"
                          placeholder="e.g. [ LIVING ROOM ] High Gloss Acrylic Laminate 1mm"
                          value={it.item_description}
                          onChange={(e) => handleItemChange(idx, 'item_description', e.target.value)}
                        />
                      </div>
                    </td>
                    <td className="p-2">
                      <input
                        type="text"
                        className="input text-xs py-1.5 px-2 text-surface-700 border-surface-300 w-full"
                        placeholder="e.g. SHOWHOUSE"
                        value={it.brand || ''}
                        onChange={(e) => handleItemChange(idx, 'brand', e.target.value)}
                      />
                    </td>
                    <td className="p-2">
                      <select
                        className="select text-xs py-1.5 px-1.5 border-surface-300 w-full"
                        value={it.unit}
                        onChange={(e) => handleItemChange(idx, 'unit', e.target.value as UnitType)}
                      >
                        {UNIT_OPTIONS.map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="p-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        className="input text-xs py-1.5 px-2 font-bold text-right border-surface-300 w-full"
                        placeholder="1"
                        value={it.quantity}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => handleItemChange(idx, 'quantity', e.target.value)}
                      />
                    </td>
                    <td className="p-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        className="input text-xs py-1.5 px-2 font-mono font-bold text-right border-surface-300 w-full"
                        placeholder="0.00"
                        value={it.rate}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => handleItemChange(idx, 'rate', e.target.value)}
                      />
                    </td>
                    <td className="p-2 text-right font-mono font-bold text-surface-900 text-xs">
                      ₹{it.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                    <td className="p-2 text-center">
                      <button
                        type="button"
                        onClick={() => handleRemoveItem(idx)}
                        disabled={items.length <= 1}
                        className="p-1 text-surface-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                        title="Remove row"
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <button
            type="button"
            onClick={handleAddItem}
            className="text-xs font-bold text-blue-600 hover:text-blue-700 flex items-center gap-1 cursor-pointer pt-1"
          >
            <Plus size={13} />
            <span>+ Add Another Item Row</span>
          </button>
        </div>

        {/* Card 3: Charges, GST & Total Calculation */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          {/* Notes & Terms */}
          <div className="md:col-span-7 card p-4 space-y-3 bg-white border border-surface-200">
            <label className="label text-[11px] font-bold text-surface-700">Terms &amp; Notes</label>
            <textarea
              className="textarea text-xs border-surface-300 font-sans"
              rows={4}
              placeholder="1. Interest @ 21% will be charged if the payment of bill not made with 7 days&#10;2. 100% Advance Payment&#10;3. Goods once sold will not be taken back or exchanged"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
            <div className="text-[11px] text-surface-500 space-y-0.5">
              <p>• Interest @ 21% will be charged if payment not made within 7 days</p>
              <p>• 100% Advance Payment</p>
              <p>• Goods once sold will not be taken back or exchanged</p>
            </div>
          </div>

          {/* Charges and Totals Summary */}
          <div className="md:col-span-5 card p-4 space-y-2.5 bg-surface-50 border border-surface-200">
            <div className="text-xs font-black uppercase tracking-wider text-surface-800 pb-1 border-b border-surface-200">
              Quotation Summary
            </div>

            <div className="flex justify-between items-center text-xs text-surface-700">
              <span>Total Quantity:</span>
              <span className="font-bold text-surface-900">{totalQuantity} sheets / units</span>
            </div>

            <div className="flex justify-between items-center text-xs text-surface-700">
              <span>Items Subtotal:</span>
              <span className="font-mono font-bold text-surface-900">
                ₹{subtotalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </span>
            </div>

            {/* Transport Charges */}
            <div className="flex justify-between items-center text-xs text-surface-700 gap-2">
              <span>Transport Charges (₹):</span>
              <input
                type="number"
                min="0"
                className="input text-xs py-1 px-2 font-mono font-bold text-right w-24 border-surface-300"
                placeholder="0"
                value={transportCharges}
                onChange={(e) => setTransportCharges(e.target.value)}
              />
            </div>

            {/* Loading / Selection Charges */}
            <div className="flex justify-between items-center text-xs text-surface-700 gap-2">
              <span>Loading / Selection (₹):</span>
              <input
                type="number"
                min="0"
                className="input text-xs py-1 px-2 font-mono font-bold text-right w-24 border-surface-300"
                placeholder="0"
                value={loadingCharges}
                onChange={(e) => setLoadingCharges(e.target.value)}
              />
            </div>

            {/* Quotation Discount */}
            <div className="p-2 rounded-lg bg-amber-50/70 border border-amber-200/80 space-y-1.5">
              <div className="flex justify-between items-center text-xs gap-2">
                <span className="font-bold text-amber-900">Discount:</span>
                <div className="flex items-center gap-1">
                  <div className="flex items-center rounded border border-surface-300 bg-white overflow-hidden text-[11px]">
                    <button
                      type="button"
                      onClick={() => setDiscountType('percent')}
                      className={`px-2 py-0.5 font-bold cursor-pointer ${
                        discountType === 'percent' ? 'bg-[#ea580c] text-white' : 'text-surface-600 hover:bg-surface-100'
                      }`}
                    >
                      %
                    </button>
                    <button
                      type="button"
                      onClick={() => setDiscountType('amount')}
                      className={`px-2 py-0.5 font-bold cursor-pointer ${
                        discountType === 'amount' ? 'bg-[#ea580c] text-white' : 'text-surface-600 hover:bg-surface-100'
                      }`}
                    >
                      ₹
                    </button>
                  </div>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className="input text-xs py-1 px-2 font-mono font-bold text-right w-20 border-surface-300 bg-white"
                    placeholder="0"
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                  />
                </div>
              </div>
              {discountAmount > 0 && (
                <div className="flex justify-between text-[11px] font-bold text-amber-800">
                  <span>Discount Applied{discountType === 'percent' && parsedDiscountVal > 0 ? ` (${parsedDiscountVal}%)` : ''}:</span>
                  <span className="font-mono">-₹{discountAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                </div>
              )}
            </div>

            {/* Advance Payment */}
            <div className="p-2 rounded-lg bg-emerald-50/80 border border-emerald-200/90 space-y-1">
              <div className="flex justify-between items-center text-xs gap-2">
                <span className="font-bold text-emerald-900">Advance Payment (₹):</span>
                <input
                  type="text"
                  inputMode="decimal"
                  className="input text-xs py-1 px-2 font-mono font-bold text-right w-28 border-emerald-300 bg-white text-emerald-800"
                  placeholder="0"
                  value={advancePayment}
                  onChange={(e) => setAdvancePayment(e.target.value.replace(/[^0-9.]/g, ''))}
                />
              </div>
              {(parseFloat(advancePayment) || 0) > 0 && (
                <div className="flex justify-between text-[11px] font-bold text-emerald-700">
                  <span>Advance Paid (Ledger Credit):</span>
                  <span className="font-mono">+₹{(parseFloat(advancePayment) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                </div>
              )}
            </div>

            {/* GST 18% & 9% Toggles */}
            <div className="pt-1 border-t border-surface-200 space-y-2">
              <label className="text-xs font-bold text-surface-800 flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyGst}
                  onChange={(e) => setApplyGst(e.target.checked)}
                  className="rounded border-surface-300 text-blue-600 focus:ring-blue-500"
                />
                <span>Apply 18% GST (9% CGST + 9% SGST)</span>
              </label>

              <label className="text-xs font-bold text-surface-800 flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyAdditional9}
                  onChange={(e) => setApplyAdditional9(e.target.checked)}
                  className="rounded border-surface-300 text-amber-600 focus:ring-amber-500"
                />
                <span>Apply 9% GST</span>
                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                  9%
                </span>
              </label>
            </div>

            {(applyGst || applyAdditional9) && (
              <div className="text-xs text-surface-600 space-y-1 pl-4">
                {applyGst && (
                  <>
                    <div className="flex justify-between">
                      <span>CGST (9%):</span>
                      <span className="font-mono font-bold text-surface-800">
                        ₹{cgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>SGST (9%):</span>
                      <span className="font-mono font-bold text-surface-800">
                        ₹{sgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                      </span>
                    </div>
                  </>
                )}
                {applyAdditional9 && (
                  <div className="flex justify-between text-amber-800">
                    <span>{applyGst ? 'Additional GST (9%):' : 'GST (9%):'}</span>
                    <span className="font-mono font-bold">
                      ₹{additional9Amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Net Total Amount */}
            <div className="pt-2 border-t border-surface-300 flex justify-between items-center">
              <span className="text-sm font-black text-surface-950">Grand Total:</span>
              <span className="text-base font-black font-mono text-blue-700">
                ₹{totalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </span>
            </div>

            {(parseFloat(advancePayment) || 0) > 0 && (
              <div className="space-y-1 pt-1 border-t border-dashed border-surface-300 text-xs">
                <div className="flex justify-between text-emerald-700 font-bold">
                  <span>Advance Paid:</span>
                  <span className="font-mono">-₹{(parseFloat(advancePayment) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between text-surface-900 font-extrabold">
                  <span>Balance Payable:</span>
                  <span className="font-mono">
                    ₹{Math.max(0, totalAmount - (parseFloat(advancePayment) || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </span>
                </div>
              </div>
            )}

            {/* Quick Action Footer inside Card */}
            <div className="pt-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => handleSaveQuotation('whatsapp')}
                className="w-full py-2.5 px-3 text-xs font-black text-white bg-emerald-600 hover:bg-emerald-700 active:scale-98 rounded-lg flex items-center justify-center gap-2 shadow-xs cursor-pointer transition-all disabled:opacity-50"
              >
                <Send size={15} />
                <span>⚡ Save &amp; Send to WhatsApp</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Quick Add Site Modal */}
      {showSiteModal && matchedCustomer && (
        <SiteModal
          customer={matchedCustomer}
          onClose={() => setShowSiteModal(false)}
          onSaved={(newSite) => {
            setSelectedSiteId(newSite.id);
            setSelectedSiteName(newSite.site_name);
            if (newSite.site_address) setDeliveryAddress(newSite.site_address);
            setAvailableSites((prev) => [...prev, newSite]);
            setShowSiteModal(false);
          }}
        />
      )}
    </div>
  );
}

export default function NewQuotationPage() {
  return (
    <React.Suspense
      fallback={
        <div className="flex items-center justify-center min-h-[300px]">
          <div className="w-8 h-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <CreateQuotationContent />
    </React.Suspense>
  );
}
