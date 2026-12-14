'use client';

import React, { useState, useEffect } from 'react';
import { Customer, CustomerSite, Quotation, QuotationItem, UnitType } from '@/types';
import { useApp } from '@/lib/context';
import { getCurrentUser } from '@/lib/auth';
import { X, Plus, Trash2, Layers, Send, Save, Download, Building2, Calendar, FileText, Tag } from 'lucide-react';
import { shareQuotationViaWhatsApp } from '@/lib/whatsapp';
import { exportQuotationToPDF } from '@/lib/pdf-quotation';
import {
  deduplicateMaterialRates,
  normalizeSiteKey,
  setDescriptionRoomPrefix,
  extractRoomTagFromDescription,
  sortItemsRoomWise,
  STANDARD_ROOM_OPTIONS,
  NO_ROOM_VALUE,
  resolveRoomSelectValue,
  applyRoomSelectionToItem,
} from '@/lib/utils';

interface QuotationModalProps {
  customer: Customer;
  editQuotation?: Quotation | null;
  initialSiteName?: string | null;
  onClose: () => void;
  onSaved?: (quotation: Quotation) => void;
}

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

export function QuotationModal({ customer, editQuotation, initialSiteName, onClose, onSaved }: QuotationModalProps) {
  const { createQuotation, updateQuotation, peekNextQuotationNumber, products, profile, showToast } = useApp();
  const currentUser = getCurrentUser();

  const [quotationNumber, setQuotationNumber] = useState('');
  const [quotationDate, setQuotationDate] = useState(new Date().toISOString().slice(0, 10));
  const [selectedSiteId, setSelectedSiteId] = useState('');
  const [selectedSiteName, setSelectedSiteName] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [applyGst, setApplyGst] = useState(true);
  const [applyAdditional9, setApplyAdditional9] = useState(false);
  const [transportCharges, setTransportCharges] = useState(
    editQuotation?.transportation_charges ? String(editQuotation.transportation_charges) : ''
  );
  const [selectionCharges, setSelectionCharges] = useState(
    editQuotation?.selection_charges ? String(editQuotation.selection_charges) : ''
  );
  const [discountType, setDiscountType] = useState<'percent' | 'amount'>(
    editQuotation?.discount_type === 'amount' ? 'amount' : 'percent'
  );
  const [discountValue, setDiscountValue] = useState(
    editQuotation?.discount_value
      ? String(editQuotation.discount_value)
      : editQuotation?.discount_amount
      ? String(editQuotation.discount_amount)
      : ''
  );
  const [advancePayment, setAdvancePayment] = useState(
    editQuotation?.advance_payment ? String(editQuotation.advance_payment) : ''
  );
  const [preparedBy, setPreparedBy] = useState(currentUser?.name || 'Vrushank');
  const [notes, setNotes] = useState('');

  // Customer Sites - de-duplicated by name to prevent duplicate options like Site 4
  const rawSites: CustomerSite[] = Array.isArray(customer.sites) && customer.sites.length > 0
    ? customer.sites
    : customer.delivery_address
    ? [
        {
          id: `site_1_${customer.id}`,
          customer_id: customer.id,
          site_name: 'Site 1',
          site_address: customer.delivery_address,
          created_at: new Date().toISOString(),
        },
      ]
    : [];

  const sites = React.useMemo(() => {
    const seen = new Set<string>();
    const list: CustomerSite[] = [];
    rawSites.forEach((s) => {
      const key = (s.site_name || '').trim().toLowerCase();
      if (key && !seen.has(key)) {
        seen.add(key);
        list.push(s);
      } else if (!key && !seen.has(s.id)) {
        seen.add(s.id);
        list.push(s);
      }
    });

    // Also include any sites referenced in customer.material_rates
    if (customer.material_rates) {
      customer.material_rates.forEach((mr) => {
        const sName = mr.site_name?.trim();
        if (sName && sName.toLowerCase() !== 'all sites' && !seen.has(sName.toLowerCase())) {
          seen.add(sName.toLowerCase());
          list.push({
            id: mr.site_id || `site_${sName.replace(/\s+/g, '_').toLowerCase()}`,
            customer_id: customer.id,
            site_name: sName,
            site_address: customer.delivery_address || '',
            created_at: new Date().toISOString(),
          });
        }
      });
    }

    return list;
  }, [customer.sites, customer.delivery_address, customer.id, customer.material_rates]);

  const [items, setItems] = useState<FormItem[]>([
    {
      id: `it_${Date.now()}_1`,
      item_description: '',
      brand: '',
      unit: 'sheets',
      quantity: '1',
      rate: '',
      amount: 0,
    },
  ]);

  // Helper to filter materials strictly for the selected site (deduplicated)
  const customerRates = React.useMemo(() => {
    return deduplicateMaterialRates(customer.material_rates, customer.sites);
  }, [customer.material_rates, customer.sites]);

  const getMaterialsForSite = (siteName?: string | null, siteId?: string | null) => {
    if (!customerRates || customerRates.length === 0) return [];

    const targetKey = normalizeSiteKey(siteName);
    const targetId = (siteId || '').trim();

    if (targetKey && targetKey !== 'all sites') {
      // 1. Strict match by site_name or site_id
      const strictMatches = customerRates.filter((mr) => {
        const mrSiteKey = normalizeSiteKey(mr.site_name);
        const mrSiteId = (mr.site_id || '').trim();
        return (mrSiteKey && mrSiteKey === targetKey) || (targetId && mrSiteId && mrSiteId === targetId);
      });

      if (strictMatches.length > 0) {
        return strictMatches;
      }

      // 2. If no rates are tagged strictly for this site, fall back to unassigned / "All Sites"
      const generalMatches = customerRates.filter((mr) => {
        const mrSiteKey = normalizeSiteKey(mr.site_name);
        return !mrSiteKey || mrSiteKey === 'all sites';
      });
      if (generalMatches.length > 0) {
        return generalMatches;
      }
    }

    return customerRates;
  };

  // Helper to populate items for a site
  const populateItemsForSite = (siteName?: string | null, siteId?: string | null, notify = false) => {
    const matchedRates = getMaterialsForSite(siteName, siteId);
    if (matchedRates.length === 0) {
      if (notify) {
        showToast(`No agreed rates found for ${siteName || 'selected site'}`, 'info');
      }
      return;
    }

    const fetched: FormItem[] = sortItemsRoomWise(
      matchedRates.map((mr, idx) => {
        const rawDesc = mr.particulars || mr.material || 'LAMINATE / FINISH';
        const desc = mr.room && !/^challan\s+selection$/i.test(mr.room.trim())
          ? setDescriptionRoomPrefix(rawDesc, mr.room)
          : rawDesc.trim();
        const r = Number(mr.rate) || 0;
        return {
          id: `it_af_${Date.now()}_${idx}`,
          item_description: desc,
          brand: mr.company_name || (mr as any).brand || '',
          code: mr.code || '',
          product_id: mr.code || '',
          unit: ((mr as any).unit as UnitType) || 'sheets',
          quantity: '1',
          rate: String(r),
          amount: r,
        };
      }),
      customerRates
    );

    setItems(fetched);
    if (notify) {
      showToast(
        `⚡ Auto-fetched ${fetched.length} agreed materials for ${siteName || 'Site'} with locked rates!`,
        'success'
      );
    }
  };

  const initializedKeyRef = React.useRef<string | null>(null);

  useEffect(() => {
    const initKey = editQuotation ? `edit:${editQuotation.id}` : `new:${customer.id}:${initialSiteName || ''}`;
    if (initializedKeyRef.current === initKey) {
      return;
    }
    initializedKeyRef.current = initKey;

    if (editQuotation) {
      setQuotationNumber(editQuotation.quotation_number);
      setQuotationDate(editQuotation.quotation_date);
      setSelectedSiteId(editQuotation.site_id || '');
      setSelectedSiteName(editQuotation.site_name || '');
      setDeliveryAddress(editQuotation.delivery_address || '');
      setApplyGst(Boolean(editQuotation.apply_gst));
      setApplyAdditional9(Boolean(editQuotation.apply_additional_9));
      setTransportCharges(editQuotation.transportation_charges ? String(editQuotation.transportation_charges) : '');
      setSelectionCharges(editQuotation.selection_charges ? String(editQuotation.selection_charges) : '');
      if (editQuotation.discount_value != null && Number(editQuotation.discount_value) > 0) {
        setDiscountType(editQuotation.discount_type === 'amount' ? 'amount' : 'percent');
        setDiscountValue(String(editQuotation.discount_value));
      } else if (editQuotation.discount_amount != null && Number(editQuotation.discount_amount) > 0) {
        setDiscountType('amount');
        setDiscountValue(String(editQuotation.discount_amount));
      } else {
        setDiscountType('percent');
        setDiscountValue('');
      }
      setAdvancePayment(editQuotation.advance_payment ? String(editQuotation.advance_payment) : '');
      setPreparedBy(editQuotation.prepared_by || currentUser?.name || 'Vrushank');
      setNotes(editQuotation.notes || '');

      if (editQuotation.items && editQuotation.items.length > 0) {
        setItems(
          editQuotation.items.map((it) => ({
            id: it.id,
            item_description: it.item_description,
            brand: it.brand || '',
            code: (it as any).code || it.product_id || '',
            product_id: it.product_id || (it as any).code || '',
            unit: it.unit || 'sheets',
            quantity: String(it.quantity),
            rate: String(it.rate),
            amount: Number(it.amount),
          }))
        );
      }
    } else {
      setQuotationNumber(peekNextQuotationNumber());
      let initSite: CustomerSite | undefined;
      if (initialSiteName) {
        initSite = sites.find(
          (s) => s.site_name.trim().toLowerCase() === initialSiteName.trim().toLowerCase()
        );
      }
      if (!initSite && sites.length > 0) {
        initSite = sites[0];
      }

      if (initSite) {
        setSelectedSiteId(initSite.id);
        setSelectedSiteName(initSite.site_name);
        setDeliveryAddress(initSite.site_address);
        populateItemsForSite(initSite.site_name, initSite.id, false);
      } else {
        setSelectedSiteId('');
        setSelectedSiteName('Site 1');
        setDeliveryAddress(customer.delivery_address || customer.billing_address || '');
        populateItemsForSite('Site 1', '', false);
      }
    }
  }, [editQuotation, peekNextQuotationNumber, initialSiteName, sites]);

  const handleSiteChange = (siteId: string) => {
    setSelectedSiteId(siteId);
    const found = sites.find((s) => s.id === siteId);
    const targetSiteName = found ? found.site_name : '';
    if (found) {
      setSelectedSiteName(found.site_name);
      setDeliveryAddress(found.site_address);
    } else {
      setSelectedSiteName('');
      setDeliveryAddress(customer.delivery_address || customer.billing_address || '');
    }
    // Auto-fetch agreed materials strictly for the selected site
    populateItemsForSite(targetSiteName, siteId, true);
  };

  const handleItemChange = (index: number, field: keyof FormItem, value: any) => {
    let cleanValue = value;
    if (field === 'quantity' || field === 'rate') {
      const str = String(value ?? '');
      // Allow digits and at most one decimal point while typing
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
    setItems((prev) => [
      ...prev,
      {
        id: `it_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        item_description: '',
        brand: '',
        unit: 'sheets',
        quantity: '1',
        rate: '',
        amount: 0,
      },
    ]);
  };

  const handleRemoveItem = (index: number) => {
    if (items.length <= 1) return;
    setItems((prev) => prev.filter((_, i) => i !== index));
  };

  // Auto-Fetch Customer Agreed Materials
  const handleAutoFetchAgreedMaterials = () => {
    populateItemsForSite(selectedSiteName, selectedSiteId, true);
  };

  // Computations
  const currentSiteMaterials = getMaterialsForSite(selectedSiteName, selectedSiteId);
  const totalQuantity = items.reduce((sum, it) => sum + (parseFloat(it.quantity) || 0), 0);
  const itemsSubtotal = items.reduce((sum, it) => sum + (it.amount || 0), 0);
  const parsedTransport = parseFloat(transportCharges) || 0;
  const parsedSelection = parseFloat(selectionCharges) || 0;
  const grossSubtotal = itemsSubtotal + parsedTransport + parsedSelection;
  const parsedDiscountVal = parseFloat(discountValue) || 0;
  const discountAmount =
    parsedDiscountVal > 0 && grossSubtotal > 0
      ? discountType === 'percent'
        ? Math.round(((grossSubtotal * parsedDiscountVal) / 100) * 100) / 100
        : Math.min(grossSubtotal, parsedDiscountVal)
      : 0;
  const subtotal = Math.max(0, Math.round((grossSubtotal - discountAmount) * 100) / 100);
  const cgstAmount = applyGst && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const sgstAmount = applyGst && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const additional9Amount = applyAdditional9 && subtotal > 0 ? Math.round(subtotal * 0.09 * 100) / 100 : 0;
  const totalAmount = Math.round((subtotal + cgstAmount + sgstAmount + additional9Amount) * 100) / 100;
  const parsedAdvance = parseFloat(advancePayment) || 0;
  const balanceDue = Math.max(0, Math.round((totalAmount - parsedAdvance) * 100) / 100);

  const handleSave = async (andShareWhatsApp = false, andDownloadPDF = false) => {
    const validItems = sortItemsRoomWise(
      items.filter((it) => it.item_description.trim() && parseFloat(it.quantity) > 0),
      customerRates
    );
    if (validItems.length === 0) {
      showToast('Please add at least one item with description and quantity', 'error');
      return;
    }

    const quotationData: Partial<Quotation> = {
      quotation_number: quotationNumber.trim() || peekNextQuotationNumber(),
      quotation_date: quotationDate,
      customer_id: customer.id,
      customer_name: customer.business_name || customer.contact_person || 'Client',
      customer_phone: customer.phone,
      customer_address: customer.billing_address,
      site_id: selectedSiteId || null,
      site_name: selectedSiteName || null,
      delivery_address: deliveryAddress || null,
      status: andShareWhatsApp ? 'sent' : 'saved',
      total_quantity: totalQuantity,
      subtotal_amount: subtotal,
      transportation_charges: parsedTransport,
      selection_charges: parsedSelection,
      discount_type: discountAmount > 0 ? discountType : null,
      discount_value: discountAmount > 0 ? parsedDiscountVal : null,
      discount_amount: discountAmount > 0 ? discountAmount : null,
      advance_payment: parsedAdvance > 0 ? parsedAdvance : null,
      apply_gst: applyGst,
      cgst_amount: cgstAmount,
      sgst_amount: sgstAmount,
      apply_additional_9: applyAdditional9,
      additional_9_amount: additional9Amount,
      total_amount: totalAmount,
      notes: notes.trim() || null,
      prepared_by: preparedBy.trim() || 'Vrushank',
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

    let saved: Quotation | null = null;
    if (editQuotation) {
      saved = updateQuotation(editQuotation.id, { ...quotationData, skipServerSync: true }, quotationItems);
      if (saved) {
        const { persistQuotationToServer } = await import('@/lib/demo-store');
        await persistQuotationToServer(saved).catch(() => {});
        if (typeof window !== 'undefined') window.dispatchEvent(new Event('app-reload-data'));
      }
      showToast(`Quotation ${quotationData.quotation_number} updated & saved to profile!`, 'success');
    } else {
      saved = createQuotation({ ...quotationData, skipServerSync: true }, quotationItems);
      if (saved) {
        const { persistQuotationToServer } = await import('@/lib/demo-store');
        await persistQuotationToServer(saved).catch(() => {});
        if (typeof window !== 'undefined') window.dispatchEvent(new Event('app-reload-data'));
      }
      showToast(`Quotation ${saved.quotation_number} saved to Quotations & Profile!`, 'success');
    }

    if (saved && andShareWhatsApp) {
      shareQuotationViaWhatsApp({
        quotation: saved,
        profile,
        onToast: showToast,
      });
    }

    if (saved && andDownloadPDF) {
      exportQuotationToPDF(saved, profile, 'a4');
      showToast('Downloaded Quotation PDF!', 'success');
    }

    if (saved && onSaved) onSaved(saved);
    onClose();
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content animate-slide-up max-w-4xl w-full max-h-[92vh] flex flex-col p-0 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between p-4 bg-surface-50 border-b border-surface-200">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-blue-100 text-blue-700">
              <FileText size={18} />
            </div>
            <div>
              <h2 className="text-base font-bold text-surface-900">
                {editQuotation ? 'Edit Quotation' : 'Create Pre-Challan Quotation'}
              </h2>
              <p className="text-[11px] text-surface-500">
                Customer: <strong className="text-surface-800">{customer.business_name}</strong> · Phone: {customer.phone}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-surface-200 text-surface-400">
            <X size={18} />
          </button>
        </div>

        {/* Modal Scrollable Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1 text-xs">
          {/* Top Metadata Row: QTN No, Date, Site Selection, Prepared By */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 bg-surface-50 p-3 rounded-xl border border-surface-200">
            <div>
              <label className="label text-[11px] font-semibold text-surface-600">Quotation No.</label>
              <input
                type="text"
                value={quotationNumber}
                onChange={(e) => setQuotationNumber(e.target.value)}
                className="input text-xs font-mono font-bold text-blue-700 bg-white"
                placeholder="QT/11/001"
              />
            </div>

            <div>
              <label className="label text-[11px] font-semibold text-surface-600">Date</label>
              <input
                type="date"
                value={quotationDate}
                onChange={(e) => setQuotationDate(e.target.value)}
                className="input text-xs bg-white"
              />
            </div>

            {/* Multiple Site Selector */}
            <div>
              <label className="label text-[11px] font-semibold text-surface-600 flex items-center gap-1">
                <Building2 size={12} className="text-blue-600" />
                <span>Target Site ({sites.length || 1})</span>
              </label>
              <select
                value={selectedSiteId}
                onChange={(e) => handleSiteChange(e.target.value)}
                className="input text-xs font-semibold text-surface-900 bg-white"
              >
                {sites.map((s, idx) => (
                  <option key={s.id || idx} value={s.id}>
                    {s.site_name || `Site ${idx + 1}`}
                  </option>
                ))}
                {sites.length === 0 && <option value="">Default Site</option>}
              </select>
            </div>

            <div>
              <label className="label text-[11px] font-semibold text-surface-600">Prepared By</label>
              <input
                type="text"
                value={preparedBy}
                onChange={(e) => setPreparedBy(e.target.value)}
                className="input text-xs font-medium bg-white"
                placeholder="Vrushank / Staff"
              />
            </div>

            {/* Delivery Site Address details */}
            <div className="sm:col-span-4 flex items-center gap-2 pt-1 border-t border-surface-200/60">
              <span className="text-[10px] uppercase font-bold text-surface-400">Site Location:</span>
              <input
                type="text"
                value={deliveryAddress}
                onChange={(e) => setDeliveryAddress(e.target.value)}
                className="input text-xs bg-white flex-1 py-1 h-7"
                placeholder="Delivery address for this site"
              />
            </div>
          </div>

          {/* Action Toolbar above items table */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-surface-900 uppercase tracking-wider">
                Quotation Items ({items.length})
              </h3>
              <p className="text-[11px] text-surface-400">Enter item description, quantity, rate &amp; amount</p>
            </div>

            <div className="flex items-center gap-2">
              {currentSiteMaterials.length > 0 && (
                <button
                  type="button"
                  onClick={handleAutoFetchAgreedMaterials}
                  className="py-1 px-2.5 text-xs font-bold bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 rounded-lg flex items-center gap-1.5 shadow-2xs cursor-pointer transition-colors"
                  title="Auto-fill items with locked customer rates for this site"
                >
                  <Layers size={13} />
                  <span>
                    ⚡ Auto-Fetch {selectedSiteName ? `${selectedSiteName} Materials` : 'Agreed Rates'} ({currentSiteMaterials.length})
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={handleAddItem}
                className="py-1 px-2.5 text-xs font-bold bg-[#ea580c] hover:bg-[#c2410c] text-white rounded-lg flex items-center gap-1 shadow-2xs cursor-pointer"
              >
                <Plus size={13} />
                <span>+ Add Item</span>
              </button>
            </div>
          </div>

          {/* Items Table */}
          <div className="border border-surface-200 rounded-xl overflow-hidden overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse min-w-[580px]">
              <thead className="bg-surface-100 border-b border-surface-200 font-bold uppercase text-[10px] text-surface-700">
                <tr>
                  <th className="py-2 px-2 w-8 text-center">#</th>
                  <th className="py-2 px-3">Item Description *</th>
                  <th className="py-2 px-2 w-24">Unit</th>
                  <th className="py-2 px-2 w-20 text-center">Qty *</th>
                  <th className="py-2 px-2 w-24 text-right">Rate (₹)</th>
                  <th className="py-2 px-3 w-28 text-right">Amount (₹)</th>
                  <th className="py-2 px-2 w-8 text-center"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-100 bg-white">
                {items.map((it, idx) => (
                  <tr key={it.id || idx} className="hover:bg-surface-50/70">
                    <td className="p-2 text-center font-mono text-surface-400 text-[11px]">{idx + 1}</td>
                    <td className="p-1.5">
                      <div className="flex flex-col sm:flex-row gap-1">
                        <select
                          value={resolveRoomSelectValue(it)}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === '__current_custom__') return;
                            handleItemChange(idx, 'room', val);
                          }}
                          className="input text-[11px] py-1 px-1.5 font-bold text-orange-800 bg-orange-50/70 border-orange-200 sm:w-28 shrink-0"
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
                          value={it.item_description}
                          onChange={(e) => handleItemChange(idx, 'item_description', e.target.value)}
                          placeholder="e.g. [ LIVING ROOM ] MATT LAM [ SHADES ]"
                          className="input text-xs py-1 px-2 w-full font-medium"
                        />
                      </div>
                    </td>
                    <td className="p-1.5">
                      <select
                        value={it.unit}
                        onChange={(e) => handleItemChange(idx, 'unit', e.target.value as UnitType)}
                        className="input text-xs py-1 px-2 w-full"
                      >
                        <option value="sheets">sheets</option>
                        <option value="pieces">pieces</option>
                        <option value="boxes">boxes</option>
                        <option value="sq.ft">sq.ft</option>
                        <option value="running ft">running ft</option>
                        <option value="running meter">running meter</option>
                        <option value="bundles">bundles</option>
                        <option value="kilos">kilos</option>
                        <option value="nos">nos</option>
                      </select>
                    </td>
                    <td className="p-1.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={it.quantity}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => handleItemChange(idx, 'quantity', e.target.value)}
                        placeholder="1"
                        className="input text-xs py-1 px-2 text-center font-bold"
                      />
                    </td>
                    <td className="p-1.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={it.rate}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => handleItemChange(idx, 'rate', e.target.value)}
                        placeholder="0"
                        className="input text-xs py-1 px-2 text-right font-mono"
                      />
                    </td>
                    <td className="p-1.5 text-right font-mono font-bold text-surface-900 pr-3">
                      ₹{it.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                    <td className="p-1.5 text-center">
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

          {/* Financial Calculation Summary Card */}
          <div className="flex flex-col sm:flex-row justify-between items-start gap-4 p-3 bg-surface-50 rounded-xl border border-surface-200">
            <div className="space-y-2 max-w-sm w-full">
              <label className="text-[11px] font-semibold text-surface-600 block">Terms &amp; Notes</label>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={2}
                placeholder="1. Interest @ 21% will be charged if payment not made within 7 days&#10;2. 100% Advance Payment&#10;3. Goods once sold will not be taken back or exchanged"
                className="input text-xs w-full py-1.5 bg-white"
              />

              {/* Extra Charges Section: Transport & Selection */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div>
                  <label className="text-[10px] font-bold text-surface-700 block mb-0.5">
                    Transportation Charges (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={transportCharges}
                    onChange={(e) => setTransportCharges(e.target.value)}
                    placeholder="0"
                    className="input text-xs w-full py-1 bg-white font-mono"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold text-surface-700 block mb-0.5">
                    Loading / Unloading Charges (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={selectionCharges}
                    onChange={(e) => setSelectionCharges(e.target.value)}
                    placeholder="0"
                    className="input text-xs w-full py-1 bg-white font-mono"
                  />
                </div>
              </div>

              {/* Discount Section */}
              <div className="p-2 rounded-lg bg-amber-50/70 border border-amber-200/80 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[10px] font-bold text-amber-900 flex items-center gap-1">
                    <Tag size={12} className="text-amber-600" />
                    <span>Quotation Discount</span>
                  </label>
                  {discountAmount > 0 && (
                    <span className="text-[10px] font-bold text-amber-800 font-mono bg-amber-100 px-1.5 py-0.5 rounded">
                      - ₹{discountAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="flex items-center rounded-lg border border-surface-300 bg-white overflow-hidden text-[11px] shrink-0">
                    <button
                      type="button"
                      onClick={() => setDiscountType('percent')}
                      className={`px-2 py-1 font-bold cursor-pointer ${
                        discountType === 'percent' ? 'bg-[#ea580c] text-white' : 'text-surface-600 hover:bg-surface-100'
                      }`}
                    >
                      %
                    </button>
                    <button
                      type="button"
                      onClick={() => setDiscountType('amount')}
                      className={`px-2 py-1 font-bold cursor-pointer ${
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
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                    placeholder={discountType === 'percent' ? 'e.g. 10%' : 'e.g. 1000'}
                    className="input text-xs py-1 bg-white font-mono flex-1"
                  />
                </div>
              </div>

              {/* Advance Payment Section */}
              <div className="p-2 rounded-lg bg-emerald-50/80 border border-emerald-200/90 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[10px] font-bold text-emerald-900">
                    Advance Payment Received (₹)
                  </label>
                  {parsedAdvance > 0 && (
                    <span className="text-[10px] font-bold text-emerald-800 font-mono bg-emerald-100 px-1.5 py-0.5 rounded">
                      Credit: +₹{parsedAdvance.toLocaleString('en-IN')}
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  inputMode="decimal"
                  value={advancePayment}
                  onChange={(e) => setAdvancePayment(e.target.value.replace(/[^0-9.]/g, ''))}
                  placeholder="Enter advance amount received (optional)"
                  className="input text-xs py-1 bg-white font-mono w-full"
                />
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="applyGstToggle"
                    checked={applyGst}
                    onChange={(e) => setApplyGst(e.target.checked)}
                    className="rounded border-surface-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                  />
                  <label htmlFor="applyGstToggle" className="text-xs font-semibold text-surface-800 cursor-pointer select-none">
                    Apply 18% GST (CGST 9% + SGST 9%)
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="applyAdditional9Toggle"
                    checked={applyAdditional9}
                    onChange={(e) => setApplyAdditional9(e.target.checked)}
                    className="rounded border-surface-300 text-amber-600 focus:ring-amber-500 cursor-pointer"
                  />
                  <label htmlFor="applyAdditional9Toggle" className="text-xs font-semibold text-surface-800 cursor-pointer select-none flex items-center gap-1.5">
                    <span>Apply 9% GST</span>
                    <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-amber-100 text-amber-800">
                      9%
                    </span>
                  </label>
                </div>
              </div>
            </div>

            <div className="w-full sm:w-64 space-y-1.5 text-xs">
              <div className="flex justify-between text-surface-600">
                <span>Total Quantity:</span>
                <span className="font-bold text-surface-900">{totalQuantity} sheets</span>
              </div>
              <div className="flex justify-between text-surface-600">
                <span>Items Subtotal:</span>
                <span className="font-mono font-semibold text-surface-900">
                  ₹{itemsSubtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
              </div>
              {parsedTransport > 0 && (
                <div className="flex justify-between text-surface-600 text-[11px]">
                  <span>Transportation:</span>
                  <span className="font-mono text-surface-800">+₹{parsedTransport.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                </div>
              )}
              {parsedSelection > 0 && (
                <div className="flex justify-between text-surface-600 text-[11px]">
                  <span>Loading / Unloading:</span>
                  <span className="font-mono text-surface-800">+₹{parsedSelection.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                </div>
              )}
              {discountAmount > 0 && (
                <div className="flex justify-between text-amber-800 font-semibold text-[11px]">
                  <span>Discount{discountType === 'percent' && parsedDiscountVal > 0 ? ` (${parsedDiscountVal}%)` : ''}:</span>
                  <span className="font-mono">-₹{discountAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                </div>
              )}
              <div className="flex justify-between text-surface-700 font-semibold pt-1 border-t border-surface-200">
                <span>Net Subtotal:</span>
                <span className="font-mono font-bold text-surface-900">
                  ₹{subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
              </div>
              {applyGst && (
                <>
                  <div className="flex justify-between text-surface-600 text-[11px]">
                    <span>CGST (9%):</span>
                    <span className="font-mono">₹{cgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                  </div>
                  <div className="flex justify-between text-surface-600 text-[11px]">
                    <span>SGST (9%):</span>
                    <span className="font-mono">₹{sgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                  </div>
                </>
              )}
              {applyAdditional9 && (
                <div className="flex justify-between text-amber-800 text-[11px]">
                  <span>{applyGst ? 'Additional GST (9%):' : 'GST (9%):'}</span>
                  <span className="font-mono font-semibold">₹{additional9Amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                </div>
              )}
              <div className="flex justify-between text-sm font-bold text-blue-900 pt-2 border-t border-surface-200">
                <span>Estimated Total:</span>
                <span className="font-mono">
                  ₹{totalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
              </div>
              {parsedAdvance > 0 && (
                <>
                  <div className="flex justify-between text-emerald-700 font-bold text-xs">
                    <span>Advance Paid:</span>
                    <span className="font-mono">-₹{parsedAdvance.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                  </div>
                  <div className="flex justify-between text-surface-900 font-bold text-xs pt-1 border-t border-dashed border-surface-300">
                    <span>Balance Payable:</span>
                    <span className="font-mono">₹{balanceDue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="p-3 sm:p-4 bg-surface-50 border-t border-surface-200 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary py-2 sm:py-1.5 px-3 text-xs order-last sm:order-first"
          >
            Cancel
          </button>

          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2">
            <button
              type="button"
              onClick={() => handleSave(false, false)}
              className="btn-secondary py-2 sm:py-1.5 px-3 text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <Save size={13} />
              <span>Save Quotation</span>
            </button>

            <button
              type="button"
              onClick={() => handleSave(false, true)}
              className="py-2 sm:py-1.5 px-3 text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white rounded-lg flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
              title="Save quotation and download PDF"
            >
              <Download size={13} />
              <span>PDF</span>
            </button>

            <button
              type="button"
              onClick={() => handleSave(true, false)}
              className="col-span-2 sm:col-span-1 py-2 sm:py-1.5 px-3.5 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
            >
              <Send size={13} />
              <span>Save &amp; WhatsApp 📲</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
