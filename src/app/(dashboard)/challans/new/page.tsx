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
  Printer,
  Send,
  X,
  Search,
  ChevronDown,
  Building2,
  Calendar,
  Layers,
  Phone,
  MapPin,
  CheckCircle2,
  Sparkles,
  AlertTriangle,
  Tag,
  Percent,
  FileSpreadsheet,
  RotateCcw,
} from 'lucide-react';
import {
  getTodayISO,
  cn,
  formatCurrency,
  formatDate,
  deduplicateMaterialRates,
  deduplicateCustomerSites,
  normalizeSiteKey,
  DIMENSION_UNIT_OPTIONS,
  getEditableChallanItemCode,
  computeDimensionBasedLineTotals,
  resolveSmartBackPath,
  extractRoomTagFromDescription,
  setDescriptionRoomPrefix,
  sortItemsRoomWise,
  STANDARD_ROOM_OPTIONS,
  NO_ROOM_VALUE,
  resolveRoomSelectValue,
  applyRoomSelectionToItem,
  buildEmployeeCustomerActivitySets,
  isCustomerVisibleToEmployee,
} from '@/lib/utils';
import { UNIT_OPTIONS } from '@/lib/validations';
import { ChallanItemFormData, UnitType, Customer, Product, CustomerSite, CustomerCreditStatus, Challan, Quotation, CustomerMaterialRate } from '@/types';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { downloadChallanPDF, printChallanPDF } from '@/lib/pdf';
import { openWhatsApp, generateShareMessage, shareChallanViaWhatsApp, resolveCustomerPhone } from '@/lib/whatsapp';
import { SiteModal } from '@/components/customers/site-modal';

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
  discount_type: 'percent',
  discount_value: '',
  discount_amount: '',
  amount: '',
  length: '',
  width: '',
  dimension_unit: 'ft',
  calculated_sqft: '',
});

function CreateChallanContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const preselectedCustomerId = searchParams.get('customerId');
  const preselectedQuotationId = searchParams.get('quotationId');
  const preselectedReturnId = searchParams.get('returnId');
  const preselectedSite = searchParams.get('site');
  const preselectedSiteId = searchParams.get('siteId');
  const {
    customers,
    products,
    getCustomer,
    quotations,
    getQuotation,
    updateQuotation,
    peekNextChallanNumber,
    getNextChallanNumber,
    peekNextPINumber,
    getNextStaffPONumber,
    createChallan,
    createCustomer,
    updateCustomer,
    profile,
    currentUser,
    isEmployee,
    showToast,
    updateShareStatus,
    challans: liveChallans,
  } = useApp();

  // Core Form State (Speed & Simplicity)
  const [challanDate, setChallanDate] = useState('');
  const [challanNumberPreview, setChallanNumberPreview] = useState('');
  const [piNumberPreview, setPiNumberPreview] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState(preselectedCustomerId || '');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [isPoManual, setIsPoManual] = useState(false);
  const [createdBy, setCreatedBy] = useState('');
  const [showExtraDetails, setShowExtraDetails] = useState(false);
  const [sourceQuotation, setSourceQuotation] = useState<Quotation | null>(null);
  const [sourceReturn, setSourceReturn] = useState<any | null>(null);
  const [showSiteModal, setShowSiteModal] = useState(false);

  // Site Management State
  const [availableSites, setAvailableSites] = useState<CustomerSite[]>([]);
  const [selectedSiteId, setSelectedSiteId] = useState('');
  const [selectedSiteName, setSelectedSiteName] = useState('');
  const [siteIncharge, setSiteIncharge] = useState('');
  const [siteInchargePhone, setSiteInchargePhone] = useState('');
  const [showAllSitesMaterials, setShowAllSitesMaterials] = useState(false);

  // Credit Control & 45-Day Block State
  const [creditStatus, setCreditStatus] = useState<CustomerCreditStatus | null>(null);

  // Intelligent Previous Order Detection
  const [previousChallan, setPreviousChallan] = useState<Challan | null>(null);

  // Items
  const [items, setItems] = useState<ChallanItemFormData[]>([emptyItem()]);

  // Overall Challan Discount State
  const [overallDiscountType, setOverallDiscountType] = useState<'percent' | 'amount'>('percent');
  const [overallDiscountValue, setOverallDiscountValue] = useState('');
  const [advancePayment, setAdvancePayment] = useState('');

  // Additional Charges & GST
  const [transportCharges, setTransportCharges] = useState('');
  const [loadingCharges, setLoadingCharges] = useState('');
  const [applyGst, setApplyGst] = useState(false);
  const [showAgreedRatesMatrix, setShowAgreedRatesMatrix] = useState(true);
  const [applyAdditional9, setApplyAdditional9] = useState(false);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const fetchLatestCreditStatus = useCallback(async (custId: string): Promise<CustomerCreditStatus | null> => {
    if (!custId) return null;
    try {
      const token = typeof window !== 'undefined'
        ? (localStorage.getItem('showhouse_admin_token') || localStorage.getItem('showhouse_auth_token'))
        : null;
      const res = await fetch(`/api/credit-control?customerId=${encodeURIComponent(custId)}&_t=${Date.now()}`, {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) return null;
      const d = await res.json();
      if (d?.success && d.status) {
        setCreditStatus(d.status);
        return d.status;
      }
    } catch {}
    return null;
  }, []);

  const hydratedCustIdRef = useRef<string>('');

  // Fetch sites and credit control whenever customer changes
  useEffect(() => {
    const custId =
      selectedCustomerId ||
      customers.find(
        (c) => c.business_name.toLowerCase() === customerName.trim().toLowerCase()
      )?.id;

    if (custId) {
      // 1. Fetch Sites (with auth headers)
      const siteToken =
        typeof window !== 'undefined'
          ? localStorage.getItem('showhouse_admin_token') || localStorage.getItem('showhouse_auth_token')
          : null;
      fetch(`/api/sites?customerId=${custId}`, {
        credentials: 'same-origin',
        headers: siteToken ? { Authorization: `Bearer ${siteToken}` } : {},
      })
        .then((r) => r.json())
        .then((d) => {
          if (d.success && d.sites) {
            setAvailableSites(d.sites);
          } else {
            setAvailableSites([]);
          }
        })
        .catch(() => setAvailableSites([]));

      // 2. Fetch fresh Credit Status
      fetchLatestCreditStatus(custId);

      // 3. Once per customer selection, hydrate freshest live customer rates & site addresses from server DB
      if (hydratedCustIdRef.current !== custId) {
        hydratedCustIdRef.current = custId;
        fetch(`/api/customers?id=${encodeURIComponent(custId)}&_t=${Date.now()}`, {
          cache: 'no-store',
          credentials: 'same-origin',
          headers: siteToken ? { Authorization: `Bearer ${siteToken}` } : {},
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            if (d?.success && d.customer?.id) {
              updateCustomer(d.customer.id, { ...d.customer, skipServerSync: true });
            }
          })
          .catch(() => {});
      }
    } else {
      hydratedCustIdRef.current = '';
      setAvailableSites([]);
      setCreditStatus(null);
      setSelectedSiteId('');
      setSelectedSiteName('');
    }

    // 3. Find Previous Order for this Customer
    if (custId || customerName.trim()) {
      const prev = liveChallans
        .filter(
          (c) =>
            (c.customer_id === custId ||
              c.customer_name?.toLowerCase() === customerName.trim().toLowerCase()) &&
            c.status !== 'cancelled' &&
            c.status !== 'void'
        )
        .sort((a, b) => new Date(b.challan_date).getTime() - new Date(a.challan_date).getTime())[0];

      setPreviousChallan(prev || null);
    } else {
      setPreviousChallan(null);
    }
  }, [selectedCustomerId, customerName, customers, liveChallans, fetchLatestCreditStatus]);

  // Auto-refresh credit status on focus / every 8s while blocked for an employee
  // so Admin Unblock takes effect immediately without requiring a page reload
  useEffect(() => {
    const custId =
      selectedCustomerId ||
      customers.find(
        (c) => c.business_name.toLowerCase() === customerName.trim().toLowerCase()
      )?.id;
    if (!custId || !creditStatus?.isBlocked) return;

    const recheck = () => {
      if (typeof document === 'undefined' || !document.hidden) {
        fetchLatestCreditStatus(custId);
      }
    };
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    const interval = setInterval(recheck, 8000);
    return () => {
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
      clearInterval(interval);
    };
  }, [selectedCustomerId, customerName, customers, creditStatus?.isBlocked, fetchLatestCreditStatus]);

  const handleUsePreviousItems = () => {
    if (!previousChallan || !previousChallan.items || previousChallan.items.length === 0) return;
    const cloned: ChallanItemFormData[] = previousChallan.items.map((it) => ({
      product_id: it.product_id || '',
      item_description: it.item_description,
      brand: it.brand || '',
      colour_finish: it.colour_finish || '',
      room: it.room || '',
      size: it.size || '',
      unit: it.unit || 'sheets',
      quantity: String(it.quantity || '1'),
      rate: it.rate != null ? String(it.rate) : '',
      discount_type: 'percent',
      discount_value: '',
      discount_amount: '',
      amount: it.amount != null ? String(it.amount) : '',
      length: '',
      width: '',
      dimension_unit: 'ft',
      calculated_sqft: '',
    }));
    setItems(cloned);
    showToast(
      `Loaded ${cloned.length} item(s) from previous order ${previousChallan.challan_number} with last rates!`,
      'success'
    );
  };

  const matchedCustomer = useMemo(() => {
    const qName = customerName.trim().toLowerCase();
    return (
      customers.find(
        (c) =>
          (selectedCustomerId && c.id === selectedCustomerId) ||
          (qName && (
            (c.business_name && c.business_name.toLowerCase() === qName) ||
            (c.name && c.name.toLowerCase() === qName) ||
            (c.contact_person && c.contact_person.toLowerCase() === qName) ||
            (c.phone && customerPhone && c.phone.replace(/\D/g, '') === customerPhone.replace(/\D/g, ''))
          ))
      ) || null
    );
  }, [customers, selectedCustomerId, customerName, customerPhone]);

  // Customer Previous Closing Balance Engine
  const [customerClosingBalance, setCustomerClosingBalance] = useState<number | null>(null);
  const [loadingClosingBalance, setLoadingClosingBalance] = useState(false);

  useEffect(() => {
    const custId = matchedCustomer?.id || selectedCustomerId;
    const custName = (matchedCustomer?.business_name || customerName || '').trim();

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
          // If no server ledger, calculate from local matching delivered challans
          const pastDebits = liveChallans
            .filter((c) => {
              const matchesCust =
                (c.customer_id && custId && c.customer_id === custId) ||
                (c.customer_name && custName && c.customer_name.trim().toLowerCase() === custName.toLowerCase());
              return matchesCust && !c.is_deleted && c.status !== 'void';
            })
            .reduce(
              (sum, c) =>
                sum +
                (c.payment_status === 'paid'
                  ? 0
                  : (Number(c.total_amount) || 0) - (Number(c.paid_amount) || 0)),
              0
            );
          setCustomerClosingBalance(pastDebits);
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
  }, [matchedCustomer?.id, matchedCustomer?.business_name, selectedCustomerId, customerName, liveChallans]);

  const customerSites: CustomerSite[] = useMemo(() => {
    const rawCombined: CustomerSite[] = [];
    if (matchedCustomer?.sites && Array.isArray(matchedCustomer.sites)) {
      rawCombined.push(...matchedCustomer.sites);
    }
    if (availableSites.length > 0) {
      rawCombined.push(...availableSites);
    }

    const list = deduplicateCustomerSites(rawCombined);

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
  }, [matchedCustomer?.sites, matchedCustomer?.delivery_address, availableSites, deliveryAddress, matchedCustomer?.id]);

  const customerAgreedRates = useMemo(() => {
    const baseRates = deduplicateMaterialRates(matchedCustomer?.material_rates, customerSites);
    if (!matchedCustomer?.id) return baseRates;

    // Also include any billed challan items for this customer not yet in baseRates as instant fallback
    const derivedFromChallans: CustomerMaterialRate[] = [];
    const custNameLower = (matchedCustomer.business_name || matchedCustomer.name || '').trim().toLowerCase();
    liveChallans.forEach((c) => {
      if (c.is_deleted || c.status === 'void' || c.status === 'cancelled') return;
      const matchesCust =
        c.customer_id === matchedCustomer.id ||
        (custNameLower && (c.customer_name || '').trim().toLowerCase() === custNameLower);
      if (!matchesCust) return;

      (c.items || []).forEach((it, idx) => {
        const rawDesc = (it.item_description || '').trim();
        const rate = Number(it.rate) || 0;
        if (!rawDesc || rate <= 0) return;
        const bracketMatch = rawDesc.match(/^\s*\[\s*([^\]]+?)\s*\]\s*/);
        const cleanDesc = rawDesc.replace(/^\s*\[\s*([^\]]+?)\s*\]\s*/, '').trim();
        if (!cleanDesc) return;
        const codeStr = ((it as any).code || (it as any).item_code || it.product_id || '').trim();
        const cleanCode = codeStr && !/^(prod_|p_|it_)/.test(codeStr) ? codeStr : '';
        derivedFromChallans.push({
          id: `chfallback_${c.id}_${it.id || idx}`,
          site_id: c.site_id || null,
          site_name: (c.site_name || '').trim() || null,
          material: cleanDesc,
          particulars: cleanDesc,
          room: bracketMatch ? bracketMatch[1].trim() : 'General',
          code: cleanCode,
          company_name: (it.brand || '').trim() || 'Showhouse',
          rate,
        });
      });
    });

    return deduplicateMaterialRates([...baseRates, ...derivedFromChallans], customerSites);
  }, [matchedCustomer?.id, matchedCustomer?.business_name, matchedCustomer?.name, matchedCustomer?.material_rates, customerSites, liveChallans]);

  // Strict site-wise material filter so Site 3 never mixes Site 1 / Site 2 materials
  const siteFilteredAgreedRates = useMemo(() => {
    if (showAllSitesMaterials || (!selectedSiteName && !selectedSiteId)) {
      return customerAgreedRates;
    }
    const selSiteKey = normalizeSiteKey(selectedSiteName);
    if (!selSiteKey || selSiteKey === 'all sites') {
      return customerAgreedRates;
    }
    return customerAgreedRates.filter((m) => {
      const mSiteKey = normalizeSiteKey(m.site_name || m.site_id);
      if (m.site_id && selectedSiteId && m.site_id === selectedSiteId) return true;
      if (selSiteKey && mSiteKey && mSiteKey === selSiteKey) return true;
      if (!mSiteKey && !m.site_id && selSiteKey === 'site 1') return true;
      return false;
    });
  }, [customerAgreedRates, selectedSiteId, selectedSiteName, showAllSitesMaterials]);

  const handleLoadCustomerAgreedMaterials = () => {
    const targetRates = siteFilteredAgreedRates;
    if (targetRates.length === 0) {
      showToast(
        `No saved materials found for ${selectedSiteName || 'this site'}. Add materials for this site or click "Show All Sites".`,
        'info'
      );
      return;
    }

    const newItems: ChallanItemFormData[] = sortItemsRoomWise(
      targetRates.map((m) => {
        const partStr = m.particulars?.trim() || m.material?.trim() || 'Laminate Finish';
        const validRoom = m.room && !/^(?:genral|challan\s+selection)$/i.test(m.room.trim()) ? m.room.trim() : '';
        const desc = validRoom ? setDescriptionRoomPrefix(partStr, validRoom) : partStr;
        const codeVal = m.code ? m.code.trim() : '';

        return {
          product_id: codeVal,
          code: codeVal,
          item_code: codeVal,
          item_description: desc,
          brand: m.company_name ? m.company_name.trim() : '',
          colour_finish: validRoom,
          room: validRoom,
          size: '',
          unit: 'sheets',
          quantity: '', // blank for user to add quantity
          rate: m.rate ? String(m.rate) : '',
          discount_type: 'percent',
          discount_value: '',
          discount_amount: '',
          amount: '',
          length: '',
          width: '',
          dimension_unit: 'ft',
          calculated_sqft: '',
        };
      }),
      customerAgreedRates
    );
    setItems(newItems);
    showToast(
      `Loaded ${newItems.length} agreed material(s) for ${selectedSiteName ? `${matchedCustomer?.business_name || customerName} (${selectedSiteName})` : (matchedCustomer?.business_name || customerName)} with pre-agreed rates. Enter quantities to proceed!`,
      'success'
    );
  };

  const handleAddSingleAgreedMaterial = (m: CustomerMaterialRate) => {
    const partStr = m.particulars?.trim() || m.material?.trim() || 'Laminate Finish';
    const validRoom = m.room && !/^(?:genral|challan\s+selection)$/i.test(m.room.trim()) ? m.room.trim() : '';
    const desc = validRoom ? setDescriptionRoomPrefix(partStr, validRoom) : partStr;
    const codeVal = m.code ? m.code.trim() : '';

    const newItem: ChallanItemFormData = {
      product_id: codeVal,
      code: codeVal,
      item_code: codeVal,
      item_description: desc,
      brand: m.company_name ? m.company_name.trim() : '',
      colour_finish: validRoom,
      room: validRoom,
      size: '',
      unit: 'sheets',
      quantity: '1',
      rate: m.rate ? String(m.rate) : '',
      discount_type: 'percent',
      discount_value: '',
      discount_amount: '',
      amount: m.rate ? String(m.rate) : '',
      length: '',
      width: '',
      dimension_unit: 'ft',
      calculated_sqft: '',
    };

    setItems((prev) => {
      if (prev.length === 1 && !prev[0].item_description.trim() && !prev[0].rate) {
        return [newItem];
      }
      return [...prev, newItem];
    });

    showToast(`Added ${m.particulars || m.code || 'agreed material'} @ ₹${m.rate}`, 'success');
  };

  const findCustomerMaterialRateEntry = (desc: string, prodId?: string, brand?: string | null): CustomerMaterialRate | null => {
    const qDesc = (desc || '').trim().toLowerCase();
    const qBrand = (brand || '').trim().toLowerCase();
    if (!qDesc && !prodId) return null;

    if (matchedCustomer?.material_rates && matchedCustomer.material_rates.length > 0) {
      const foundMat = matchedCustomer.material_rates.find((mr) => {
        const cCode = (mr.code || '').trim().toLowerCase();
        const cComp = (mr.company_name || '').trim().toLowerCase();
        const cRoom = (mr.room || '').trim().toLowerCase();
        const cPart = (mr.particulars || '').trim().toLowerCase();

        if (cPart && (qDesc.includes(cPart) || cPart.includes(qDesc))) return true;
        if (cCode && (qDesc.includes(cCode) || cCode.includes(qDesc))) return true;
        if (cComp && qBrand && (cComp === qBrand || qDesc.includes(cComp))) return true;
        if (cComp && qDesc.includes(cComp)) return true;
        if (cRoom && qDesc.includes(cRoom)) return true;
        return false;
      });
      return foundMat || null;
    }
    return null;
  };

  const findCustomerMaterialRate = (desc: string, prodId?: string, brand?: string | null): number | null => {
    const qDesc = (desc || '').trim().toLowerCase();
    const qBrand = (brand || '').trim().toLowerCase();
    if (!qDesc && !prodId) return null;

    // 1. Check customer's agreed material rates matrix (Particulars, Code, Company, Room)
    if (matchedCustomer?.material_rates && matchedCustomer.material_rates.length > 0) {
      const foundMat = matchedCustomer.material_rates.find((mr) => {
        const cCode = (mr.code || '').trim().toLowerCase();
        const cComp = (mr.company_name || '').trim().toLowerCase();
        const cRoom = (mr.room || '').trim().toLowerCase();
        const cPart = (mr.particulars || '').trim().toLowerCase();

        if (cPart && (qDesc.includes(cPart) || cPart.includes(qDesc))) return true;
        if (cCode && (qDesc.includes(cCode) || cCode.includes(qDesc))) return true;
        if (cComp && qBrand && (cComp === qBrand || qDesc.includes(cComp))) return true;
        if (cComp && qDesc.includes(cComp)) return true;
        if (cRoom && qDesc.includes(cRoom)) return true;
        return false;
      });
      if (foundMat && Number(foundMat.rate) > 0) {
        return Number(foundMat.rate);
      }
    }

    // 2. Price Memory Engine: Check prior challans for this customer
    const custId = matchedCustomer?.id || selectedCustomerId;
    const custName = (matchedCustomer?.business_name || customerName || '').trim().toLowerCase();

    const customerPastChallans = liveChallans.filter(
      (c) =>
        (c.customer_id === custId ||
          (c.customer_name && c.customer_name.trim().toLowerCase() === custName)) &&
        c.status !== 'cancelled' &&
        c.status !== 'void'
    );

    for (const ch of customerPastChallans) {
      if (!ch.items) continue;
      const matchedItem = ch.items.find((it) => {
        if (prodId && it.product_id && it.product_id === prodId) return true;
        const itDesc = (it.item_description || '').trim().toLowerCase();
        if (itDesc && (itDesc === qDesc || itDesc.includes(qDesc) || qDesc.includes(itDesc))) {
          return true;
        }
        return false;
      });
      if (matchedItem && matchedItem.rate != null && Number(matchedItem.rate) > 0) {
        return Number(matchedItem.rate);
      }
    }

    return null;
  };

  const employeeList: string[] = useMemo(() => {
    if (profile?.employees && profile.employees.length > 0) {
      return profile.employees;
    }
    return ['Neal', 'Vrushank'];
  }, [profile?.employees]);

  // Auto-set staff creator on initial load (with employee identity support)
  useEffect(() => {
    if (currentUser?.name) {
      const match = employeeList.find(
        (e) => e.toLowerCase() === currentUser.name.toLowerCase()
      );
      if (match && createdBy !== match) {
        setCreatedBy(match);
        return;
      }
    }
    if (employeeList.length > 0 && (!createdBy || !employeeList.includes(createdBy))) {
      setCreatedBy(employeeList[0]);
    }
  }, [employeeList, createdBy, currentUser]);

  // Auto-populate staff-specific continuous PO sequence (e.g. Vrushank: PO VS 001, Bhavin: PO BH 001, etc.)
  useEffect(() => {
    if (createdBy && (!referenceNumber || !isPoManual)) {
      try {
        const nextPO = getNextStaffPONumber(createdBy);
        setReferenceNumber(nextPO);
      } catch (err) {
        console.warn('Could not auto-generate staff PO:', err);
      }
    }
  }, [createdBy, liveChallans, getNextStaffPONumber, isPoManual]);

  const handleCreatorChange = (newCreator: string) => {
    setCreatedBy(newCreator);
    try {
      const nextPO = getNextStaffPONumber(newCreator);
      setReferenceNumber(nextPO);
      setIsPoManual(false);
    } catch {
      // Keep previous
    }
  };

  const [showCancel, setShowCancel] = useState(false);

  // Autocomplete UI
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

  const [activeProductRow, setActiveProductRow] = useState<number | null>(null);
  const [productSearch, setProductSearch] = useState('');

  useEffect(() => {
    let active = true;
    setChallanDate(getTodayISO());
    try {
      setChallanNumberPreview(peekNextChallanNumber());
    } catch {
      setChallanNumberPreview('SH/2026-27/0001');
    }
    try {
      setPiNumberPreview(peekNextPINumber());
    } catch {
      setPiNumberPreview('PI/2026-27/0001');
    }

    // Fetch authoritative global next sequential number across ALL concurrent users
    let lastPreviewFetchAt = Date.now();
    const refreshGlobalNumbers = () => {
      import('@/lib/firebase-service')
        .then(({ fetchNextGlobalChallanNumbers }) => fetchNextGlobalChallanNumbers(challanDate || getTodayISO()))
        .then((globalNums) => {
          if (!active || !globalNums) return;
          if (globalNums.challanNumber) setChallanNumberPreview(globalNums.challanNumber);
          if (globalNums.piNumber) setPiNumberPreview(globalNums.piNumber);
        })
        .catch(() => {});
    };

    refreshGlobalNumbers();

    const intervalId = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        lastPreviewFetchAt = Date.now();
        refreshGlobalNumbers();
      }
    }, 45000);

    const handleFocusRefresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (Date.now() - lastPreviewFetchAt < 5000) return;
      lastPreviewFetchAt = Date.now();
      refreshGlobalNumbers();
    };
    window.addEventListener('focus', handleFocusRefresh);

    return () => {
      active = false;
      clearInterval(intervalId);
      window.removeEventListener('focus', handleFocusRefresh);
    };
  }, [peekNextChallanNumber, peekNextPINumber, liveChallans, challanDate]);

  // Pre-select customer if passed in URL
  useEffect(() => {
    if (preselectedCustomerId) {
      const c = getCustomer(preselectedCustomerId);
      if (c) {
        selectCustomer(c);
        if (preselectedSite) {
          setSelectedSiteName(preselectedSite);
          if (preselectedSiteId) setSelectedSiteId(preselectedSiteId);
          const foundSite = c.sites?.find(
            (s) =>
              (preselectedSiteId && s.id === preselectedSiteId) ||
              (s.site_name && s.site_name.toLowerCase() === preselectedSite.toLowerCase())
          );
          if (foundSite?.site_address) setDeliveryAddress(foundSite.site_address);
          setSiteIncharge(foundSite?.contact_person || (foundSite as any)?.site_incharge || '');
          setSiteInchargePhone(foundSite?.phone || (foundSite as any)?.incharge_phone || '');
        }
      }
    }
  }, [preselectedCustomerId, preselectedSite, preselectedSiteId, getCustomer]);

  // Pre-load from quotation if quotationId is passed in URL
  useEffect(() => {
    if (!preselectedQuotationId) return;

    const applyQuotation = (q: Quotation) => {
      setSourceQuotation(q);
      if (q.customer_id) {
        const c = getCustomer(q.customer_id);
        if (c) {
          selectCustomer(c);
        } else {
          setSelectedCustomerId(q.customer_id);
          setCustomerName(q.customer_name);
          setCustomerPhone(q.customer_phone || '');
        }
      } else if (q.customer_name) {
        setCustomerName(q.customer_name);
        if (q.customer_phone) setCustomerPhone(q.customer_phone);
      }

      if (q.site_id) setSelectedSiteId(q.site_id);
      if (q.site_name) setSelectedSiteName(q.site_name);
      if (q.delivery_address) {
        setDeliveryAddress(q.delivery_address);
      } else if (q.customer_address) {
        setDeliveryAddress(q.customer_address);
      }
      if ((q as any).site_incharge) setSiteIncharge((q as any).site_incharge);
      if ((q as any).site_incharge_phone) setSiteInchargePhone((q as any).site_incharge_phone);

      // Auto-fetch transportation and loading charges
      if (q.transportation_charges != null && Number(q.transportation_charges) > 0) {
        setTransportCharges(String(q.transportation_charges));
      }
      const loadingAmt = (q as any).loading_charges ?? (q as any).loading_unloading_charges ?? (q as any).selection_charges;
      if (loadingAmt != null && Number(loadingAmt) > 0) {
        setLoadingCharges(String(loadingAmt));
      }

      // Auto-fetch overall discounts & advance payment
      if (q.discount_value != null && Number(q.discount_value) > 0) {
        setOverallDiscountType(q.discount_type === 'amount' ? 'amount' : 'percent');
        setOverallDiscountValue(String(q.discount_value));
      }
      if (q.advance_payment != null && Number(q.advance_payment) > 0) {
        setAdvancePayment(String(q.advance_payment));
      }

      // Auto-fetch GST & additional tax settings
      if (q.apply_gst !== undefined) {
        setApplyGst(Boolean(q.apply_gst));
      }
      if (q.apply_additional_9) {
        setApplyAdditional9(true);
      }

      // Auto-fetch prepared_by / created_by
      if (q.prepared_by || q.created_by) {
        setCreatedBy(q.prepared_by || q.created_by || '');
      }

      // Auto-fetch all items with exact rates, quantities, descriptions, brands, finishes, and amounts
      if (q.items && q.items.length > 0) {
        const linkedCustomer = q.customer_id ? getCustomer(q.customer_id) : undefined;
        setItems(
          sortItemsRoomWise(
            q.items.map((it) => ({
              product_id: it.product_id || '',
              code: (it as any).code || it.product_id || '',
              item_code: (it as any).item_code || (it as any).code || it.product_id || '',
              item_description: it.item_description,
              brand: it.brand || '',
              colour_finish: it.colour_finish || '',
              size: it.size || '',
              unit: it.unit || 'sheets',
              quantity: String(it.quantity || '1'),
              rate: it.rate != null ? String(it.rate) : '',
              discount_type: 'percent',
              discount_value: '',
              discount_amount: '',
              amount: it.amount != null ? String(it.amount) : '',
              length: '',
              width: '',
              dimension_unit: 'ft',
              calculated_sqft: '',
            })),
            linkedCustomer?.material_rates
          )
        );
      }
      showToast(`⚡ Pre-filled items, rates, transport & loading from Quotation ${q.quotation_number}`, 'info');
    };

    const q = getQuotation(preselectedQuotationId);
    if (q) {
      applyQuotation(q);
    } else {
      fetch('/api/quotations')
        .then((r) => r.json())
        .then((data) => {
          if (data.success && Array.isArray(data.quotations)) {
            const found = data.quotations.find((item: Quotation) => item.id === preselectedQuotationId);
            if (found) applyQuotation(found);
          }
        })
        .catch(() => {});
    }
  }, [preselectedQuotationId, getQuotation, getCustomer, quotations]);

  // Pre-load from goods return if returnId is passed in URL
  useEffect(() => {
    if (preselectedReturnId) {
      import('@/lib/auth')
        .then(({ getClientAuthToken }) => {
          const token = getClientAuthToken();
          return fetch(`/api/goods-returns?_t=${Date.now()}`, {
            cache: 'no-store',
            credentials: 'same-origin',
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
        })
        .then((r) => r.json())
        .then((data) => {
          if (data.success && Array.isArray(data.returns)) {
            const ret = data.returns.find((r: any) => r.id === preselectedReturnId);
            if (ret) {
              setSourceReturn(ret);
              if (ret.customer_id) {
                const c = getCustomer(ret.customer_id);
                if (c) {
                  selectCustomer(c);
                } else {
                  setSelectedCustomerId(ret.customer_id);
                  setCustomerName(ret.customer_name);
                }
              }
              if (ret.site_id) setSelectedSiteId(ret.site_id);
              if (ret.site_name) setSelectedSiteName(ret.site_name);
              setReferenceNumber(`REPL/${ret.challan_number}`);

              if (Array.isArray(ret.items) && ret.items.length > 0) {
                setItems(
                  ret.items.map((it: any) => ({
                    product_id: '',
                    item_description: it.description || it.item_description || '',
                    brand: '',
                    colour_finish: '',
                    size: '',
                    unit: (it.unit as UnitType) || 'sheets',
                    quantity: String(it.return_quantity || 1),
                    rate: it.rate != null ? String(it.rate) : '',
                    discount_type: 'percent',
                    discount_value: '',
                    discount_amount: '',
                    amount: it.rate != null && it.return_quantity ? String(Math.round(it.rate * it.return_quantity * 100) / 100) : '',
                    length: '',
                    width: '',
                    dimension_unit: 'ft',
                    calculated_sqft: '',
                  }))
                );
              }
              showToast(`⚡ Loaded replacement items from Goods Return ${ret.return_number}`, 'success');
            }
          }
        })
        .catch((e) => console.error('Failed to load return for replacement challan:', e));
    }
  }, [preselectedReturnId, getCustomer]);

  const filteredCustomers = useMemo(() => {
    let list = customers;
    if (currentUser?.role === 'employee') {
      const activitySets = buildEmployeeCustomerActivitySets(
        currentUser.name,
        currentUser.username,
        liveChallans,
        quotations,
        (currentUser as any).id
      );
      list = list.filter((c) =>
        isCustomerVisibleToEmployee(
          c,
          currentUser.name,
          currentUser.username,
          activitySets,
          (currentUser as any).id
        )
      );
    }
    if (!customerSearch.trim()) return list.slice(0, 6);
    const q = customerSearch.toLowerCase();
    return list.filter(
      (c) =>
        c.business_name.toLowerCase().includes(q) ||
        (c.phone && c.phone.includes(q))
    ).slice(0, 8);
  }, [customers, liveChallans, quotations, customerSearch, currentUser]);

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

  const selectCustomer = (customer: Customer) => {
    setSelectedCustomerId(customer.id);
    setCustomerName(customer.business_name);
    setCustomerPhone(customer.phone || '');
    setShowAllSitesMaterials(false);
    const dedupedSites = deduplicateCustomerSites(customer.sites);
    if (dedupedSites.length > 0) {
      const firstSite = dedupedSites[0];
      setSelectedSiteId(firstSite.id);
      setSelectedSiteName(firstSite.site_name || 'Site 1');
      setDeliveryAddress(firstSite.site_address || customer.delivery_address || customer.billing_address || '');
      setSiteIncharge(firstSite.contact_person || (firstSite as any).site_incharge || '');
      setSiteInchargePhone(firstSite.phone || (firstSite as any).incharge_phone || '');
    } else {
      setSelectedSiteId('');
      setSelectedSiteName('Site 1');
      setDeliveryAddress(customer.delivery_address || customer.billing_address || '');
      setSiteIncharge('');
      setSiteInchargePhone('');
    }
    setCustomerSearch('');
    setShowCustomerDropdown(false);
  };

  const selectProduct = (rowIndex: number, product: Product) => {
    const newItems = [...items];
    const customerSavedRate = findCustomerMaterialRate(product.name, product.id, product.brand);
    const effectiveRate = customerSavedRate != null ? customerSavedRate : (product.default_rate || 0);

    const prodCode = product.sku || '';
    newItems[rowIndex] = {
      ...newItems[rowIndex],
      product_id: product.id,
      code: prodCode,
      item_code: prodCode,
      item_description: product.name,
      brand: product.brand || '',
      colour_finish: product.colour_design || '',
      size: product.size_thickness || '',
      unit: product.unit,
      rate: effectiveRate ? String(effectiveRate) : '',
    };
    if (newItems[rowIndex].quantity && effectiveRate) {
      newItems[rowIndex].amount = String(Number(newItems[rowIndex].quantity) * effectiveRate);
    }
    setItems(newItems);
    setActiveProductRow(null);
    setProductSearch('');

    if (customerSavedRate != null) {
      showToast(`⚡ Price Memory: Auto-applied party rate ₹${customerSavedRate} for "${product.name}"`, 'info');
    }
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

      if (field === 'item_description') {
        const matchedEntry = findCustomerMaterialRateEntry(value);
        if (matchedEntry) {
          if (matchedEntry.room && !/^(?:genral|challan\s+selection)$/i.test(matchedEntry.room.trim()) && it.room !== NO_ROOM_VALUE && !extractRoomTagFromDescription(it.item_description)) {
            it.item_description = setDescriptionRoomPrefix(it.item_description, matchedEntry.room);
            if (!it.colour_finish) it.colour_finish = matchedEntry.room.trim();
          }
          if ((!it.rate || it.rate === '0') && Number(matchedEntry.rate) > 0) {
            it.rate = String(matchedEntry.rate);
            showToast(`⚡ Price Memory: Auto-applied saved party rate ₹${matchedEntry.rate}`, 'info');
          }
          if (!it.brand && matchedEntry.company_name) {
            it.brand = matchedEntry.company_name;
          }
          if (!it.code && !it.item_code && !it.product_id && matchedEntry.code) {
            it.code = matchedEntry.code;
            it.item_code = matchedEntry.code;
            it.product_id = matchedEntry.code;
          }
        } else if (!it.rate || it.rate === '0') {
          const memoryRate = findCustomerMaterialRate(value);
          if (memoryRate != null) {
            it.rate = String(memoryRate);
            showToast(`⚡ Price Memory: Auto-applied saved party rate ₹${memoryRate}`, 'info');
          }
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
      it.discount_value = '';
      it.discount_amount = '';
      it.amount = baseAmount > 0 ? String(baseAmount) : '';

      newItems[index] = it;
      return newItems;
    });
  };

  // Calculations
  const totalQuantity = useMemo(() => {
    return items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  }, [items]);

  const itemsSubtotal = useMemo(() => {
    return items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  }, [items]);

  const transport = Number(transportCharges) || 0;
  const loading = Number(loadingCharges) || 0;
  const grossSubtotal = itemsSubtotal + transport + loading;

  const overallDiscountAmount = useMemo(() => {
    const val = Number(overallDiscountValue) || 0;
    if (val <= 0 || grossSubtotal <= 0) return 0;
    if (overallDiscountType === 'percent') {
      return Math.round(((grossSubtotal * val) / 100) * 100) / 100;
    }
    return Math.min(grossSubtotal, val);
  }, [grossSubtotal, overallDiscountValue, overallDiscountType]);

  const taxableSubtotal = Math.max(0, grossSubtotal - overallDiscountAmount);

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
    if (!customerName.trim()) errs.customer = 'Please enter or select a customer name';
    if (!challanDate) errs.date = 'Date is required';

    const hasValidItem = items.some(
      (item) => item.item_description.trim() && Number(item.quantity) > 0
    );
    if (!hasValidItem) {
      errs.items = 'Please enter at least one item description and quantity';
    }

    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSave = async (status: 'final' | 'draft', action?: 'print' | 'whatsapp') => {
    if (saving) return;
    if (!validate()) {
      showToast('Please enter customer name and item quantity', 'error');
      return;
    }

    // 45-day overdue / credit limit company-wide guard for employees (live re-check before blocking!)
    if (creditStatus?.isBlocked && isEmployee) {
      const checkId =
        selectedCustomerId ||
        customers.find((c) => c.business_name.toLowerCase() === customerName.trim().toLowerCase())?.id ||
        '';
      const liveStatus = checkId ? await fetchLatestCreditStatus(checkId) : null;
      if (!liveStatus || liveStatus.isBlocked) {
        showToast(
          'BILLING RESTRICTED: Customer has invoices overdue for >45 days or credit limit exceeded. Staff cannot create challans.',
          'error'
        );
        return;
      }
    }

    setSaving(true);
    try {
      // Auto-save customer if new name was entered
      let finalCustomerId = selectedCustomerId;
      if (!finalCustomerId && customerName.trim()) {
        const existing = customers.find(
          (c) => c.business_name.toLowerCase() === customerName.trim().toLowerCase()
        );
        if (existing) {
          finalCustomerId = existing.id;
          if (selectedSiteName && selectedSiteName !== 'All Sites') {
            const existingSites = Array.isArray(existing.sites) ? [...existing.sites] : [];
            const siteExists = existingSites.some(
              (s) =>
                (selectedSiteId && s.id === selectedSiteId) ||
                (s.site_name && s.site_name.toLowerCase() === selectedSiteName.toLowerCase())
            );
            if (!siteExists) {
              const updatedCust = updateCustomer(existing.id, {
                skipServerSync: true,
                sites: [
                  ...existingSites,
                  {
                    id: selectedSiteId || `site_${existing.id}_${Date.now()}`,
                    customer_id: existing.id,
                    site_name: selectedSiteName,
                    site_address: deliveryAddress.trim() || existing.delivery_address || 'Thane (W)',
                    contact_person: siteIncharge.trim() || undefined,
                    site_incharge: siteIncharge.trim() || undefined,
                    phone: siteInchargePhone.trim() || undefined,
                    is_active: true,
                    created_at: new Date().toISOString(),
                  },
                ],
              });
              if (updatedCust) {
                const { persistCustomerToServer } = await import('@/lib/demo-store');
                await persistCustomerToServer(updatedCust).catch(() => {});
              }
            }
          }
        } else {
          try {
            const initialSites =
              selectedSiteName && selectedSiteName !== 'All Sites'
                ? [
                    {
                      id: selectedSiteId || `site_cust_${Date.now()}`,
                      customer_id: '',
                      site_name: selectedSiteName,
                      site_address: deliveryAddress.trim() || 'Thane (W)',
                      contact_person: siteIncharge.trim() || undefined,
                      site_incharge: siteIncharge.trim() || undefined,
                      phone: siteInchargePhone.trim() || undefined,
                      is_active: true,
                      created_at: new Date().toISOString(),
                    },
                  ]
                : [];
            const newCust = createCustomer({
              skipServerSync: true,
              business_name: customerName.trim(),
              contact_person: siteIncharge.trim() || customerName.trim(),
              phone: customerPhone.trim(),
              delivery_address: deliveryAddress.trim(),
              billing_address: deliveryAddress.trim(),
              sites: initialSites,
              created_by: currentUser?.username || createdBy || 'admin',
              creator_name: currentUser?.name || createdBy || 'Admin SH',
              user_id: currentUser?.username || 'admin',
            });
            finalCustomerId = newCust.id;
            const { persistCustomerToServer } = await import('@/lib/demo-store');
            await persistCustomerToServer(newCust).catch(() => {});
          } catch {
            // Non-blocking fallback
          }
        }
      } else if (finalCustomerId && selectedSiteName && selectedSiteName !== 'All Sites') {
        const cust = customers.find((c) => c.id === finalCustomerId);
        if (cust) {
          const existingSites = deduplicateCustomerSites(Array.isArray(cust.sites) ? [...cust.sites] : []);
          const siteIdx = existingSites.findIndex(
            (s) =>
              (selectedSiteId && s.id === selectedSiteId) ||
              (s.site_name && normalizeSiteKey(s.site_name) === normalizeSiteKey(selectedSiteName))
          );
          if (siteIdx === -1) {
            const updatedCust = updateCustomer(cust.id, {
              skipServerSync: true,
              delivery_address: deliveryAddress.trim() || cust.delivery_address,
              sites: deduplicateCustomerSites([
                ...existingSites,
                {
                  id: selectedSiteId || `site_${cust.id}_${Date.now()}`,
                  customer_id: cust.id,
                  site_name: selectedSiteName,
                  site_address: deliveryAddress.trim() || cust.delivery_address || 'Thane (W)',
                  contact_person: siteIncharge.trim() || undefined,
                  site_incharge: siteIncharge.trim() || undefined,
                  phone: siteInchargePhone.trim() || undefined,
                  is_active: true,
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                },
              ]),
            });
            if (updatedCust) {
              const { persistCustomerToServer } = await import('@/lib/demo-store');
              await persistCustomerToServer(updatedCust).catch(() => {});
            }
          } else if (
            (deliveryAddress.trim() && deliveryAddress.trim() !== (existingSites[siteIdx].site_address || '').trim()) ||
            (siteIncharge.trim() && siteIncharge.trim() !== (existingSites[siteIdx].contact_person || '').trim()) ||
            (siteInchargePhone.trim() && siteInchargePhone.trim() !== (existingSites[siteIdx].phone || '').trim())
          ) {
            const updatedSites = existingSites.map((s, idx) =>
              idx !== siteIdx
                ? s
                : {
                    ...s,
                    ...(deliveryAddress.trim() ? { site_address: deliveryAddress.trim(), location: deliveryAddress.trim() } : {}),
                    ...(siteIncharge.trim() ? { contact_person: siteIncharge.trim(), site_incharge: siteIncharge.trim() } : {}),
                    ...(siteInchargePhone.trim() ? { phone: siteInchargePhone.trim() } : {}),
                    updated_at: new Date().toISOString(),
                  }
            );
            const updatedCust = updateCustomer(cust.id, {
              skipServerSync: true,
              ...(siteIdx === 0 && deliveryAddress.trim() ? { delivery_address: deliveryAddress.trim() } : {}),
              sites: updatedSites,
            });
            if (updatedCust) {
              const { persistCustomerToServer } = await import('@/lib/demo-store');
              await persistCustomerToServer(updatedCust).catch(() => {});
            }
          }
        }
      }

      const validItems = sortItemsRoomWise(
        items.filter((it) => it.item_description.trim() && Number(it.quantity) > 0),
        matchedCustomer?.material_rates
      );

      // Auto-resolve customer phone if not typed
      let finalPhone = customerPhone.trim();
      if (!finalPhone && customerName.trim()) {
        finalPhone = resolveCustomerPhone(
          { customer_id: finalCustomerId || '', customer_name: customerName.trim(), customer_phone: '' } as any,
          customers,
          liveChallans
        );
      }

      const previewBeforeSave = challanNumberPreview;
      const challan = await createChallan(
        {
          challan_date: challanDate,
          challan_number: challanNumberPreview,
          pi_number: piNumberPreview,
          document_type: 'both',
          customer_id: finalCustomerId || '',
          customer_name: customerName.trim(),
          customer_phone: finalPhone,
          customer_address: deliveryAddress.trim(),
          delivery_address: deliveryAddress.trim(),
          site_id: selectedSiteId || undefined,
          site_name: selectedSiteName || undefined,
          site_incharge: siteIncharge.trim() || undefined,
          site_incharge_phone: siteInchargePhone.trim() || undefined,
          reference_number: referenceNumber.trim() || getNextStaffPONumber(createdBy),
          prepared_by: currentUser?.role === 'employee' ? (currentUser.name || currentUser.username || createdBy) : (createdBy.trim() || employeeList[0] || 'Neal'),
          created_by: currentUser?.role === 'employee' ? (currentUser.name || currentUser.username || createdBy) : (createdBy.trim() || employeeList[0] || 'Neal'),
          status,
          total_quantity: totalQuantity,
          discount_percent: overallDiscountType === 'percent' && Number(overallDiscountValue) > 0 ? Number(overallDiscountValue) : null,
          discount_amount: overallDiscountAmount > 0 ? overallDiscountAmount : null,
          advance_payment: Number(advancePayment) > 0 ? Number(advancePayment) : null,
          source_quotation_id: sourceQuotation?.id || null,
          subtotal_amount: taxableSubtotal > 0 ? taxableSubtotal : null,
          transportation_charges: transport > 0 ? transport : null,
          loading_charges: loading > 0 ? loading : null,
          apply_gst: applyGst,
          cgst_amount: cgstAmount > 0 ? cgstAmount : null,
          sgst_amount: sgstAmount > 0 ? sgstAmount : null,
          apply_additional_9: applyAdditional9,
          additional_9_amount: additional9Amount > 0 ? additional9Amount : null,
          total_amount: totalAmount > 0 ? totalAmount : null,
        },
        validItems.map((it) => {
          let derivedSize = it.size || null;
          if (!derivedSize && it.length) {
            derivedSize = it.width
              ? `${it.length}×${it.width} ${it.dimension_unit || 'ft'}`
              : `${it.length} ${it.dimension_unit || 'ft'}`;
          }
          const itemCode = (it.code || it.item_code || it.product_id || '').trim();
          return {
            product_id: itemCode || null,
            code: itemCode || null,
            item_code: itemCode || null,
            item_description: it.item_description.trim(),
            brand: it.brand || null,
            colour_finish: it.colour_finish || null,
            room: it.room || null,
            size: derivedSize,
            unit: it.unit as UnitType,
            quantity: Number(it.quantity),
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

      const serverConfirmed = (challan as any).__serverSaved === true;
      const serverErrMsg = String((challan as any).__serverError || '').trim();

      if (!serverConfirmed && (action === 'print' || action === 'whatsapp')) {
        showToast(
          serverErrMsg
            ? `Server error: ${serverErrMsg}`
            : `Challan saved locally, but cloud server is unreachable — sync & confirm unique Challan No. before printing/sharing.`,
          'error'
        );
        router.replace(`/challans/${challan.id}`);
        return;
      }

      if (action === 'print' && profile) {
        printChallanPDF({
          challan,
          items: challan.items || [],
          profile,
        });
      }

      if (action === 'whatsapp' && profile) {
        const phoneToUse = finalPhone || (challan.customer_phone || '').trim();
        if (phoneToUse) {
          await shareChallanViaWhatsApp({
            challan,
            phoneOverride: phoneToUse,
            items: challan.items || [],
            profile,
            onToast: showToast,
          });
          updateShareStatus(challan.id, 'share_initiated');
        } else {
          showToast('Challan saved, but no customer phone was found for WhatsApp', 'info');
        }
      }

      if (sourceQuotation) {
        updateQuotation(sourceQuotation.id, {
          status: 'converted',
          converted_challan_id: challan.id,
          converted_challan_number: challan.challan_number,
        });
      }

      if (!serverConfirmed) {
        showToast(
          serverErrMsg
            ? `Cloud save failed: ${serverErrMsg}`
            : `Challan ${challan.challan_number} saved locally ONLY — cloud server has NOT confirmed its Challan No. yet. Do NOT print/share until cloud sync completes.`,
          'error'
        );
      } else if (previewBeforeSave && challan.challan_number !== previewBeforeSave) {
        setChallanNumberPreview(challan.challan_number);
        showToast(
          `Assigned #${challan.challan_number} (${previewBeforeSave} was already saved by another user)!`,
          'info'
        );
      } else {
        showToast(`Challan ${challan.challan_number} saved successfully!`);
      }
      router.replace(`/challans/${challan.id}`);
    } catch (err) {
      showToast('Error saving challan', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4 pb-28 sm:pb-16 max-w-4xl mx-auto">
      {/* Top Header */}
      <div className="flex items-center justify-between pb-2 border-b border-surface-200">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => router.push(resolveSmartBackPath('/challans/new', '/challans'))}
            className="p-1.5 rounded-lg text-surface-500 hover:text-surface-900 hover:bg-surface-100 transition-colors cursor-pointer"
            title="Back to previous page"
          >
            <ArrowLeft size={18} />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg sm:text-xl font-bold text-surface-900 tracking-tight">
                New Delivery Challan
              </h1>
              {challanNumberPreview && (
                <span className="hidden sm:inline-block font-mono text-xs font-semibold px-2 py-0.5 rounded bg-primary-50 text-primary-700 border border-primary-200">
                  {challanNumberPreview}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Desktop Quick Actions */}
        <div className="hidden sm:flex items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave('draft')}
            className="btn-secondary text-xs py-2 px-3"
          >
            Draft
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave('final', 'print')}
            className="btn-secondary text-xs py-2 px-3"
          >
            <Printer size={14} />
            <span>Save & Print</span>
          </button>
          {customerPhone && (
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSave('final', 'whatsapp')}
              className="btn-primary py-2 px-3.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs"
              title="Save & Share WhatsApp"
            >
              <Send size={14} />
              <span>Save & WhatsApp</span>
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave('final')}
            className="btn-primary text-xs py-2 px-4 font-semibold"
          >
            <Save size={14} />
            <span>Save Challan</span>
          </button>
        </div>
      </div>

      {/* Customer & Date Card (Fast Entry) */}
      <div className="card p-3.5 sm:p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          {/* Customer Name Search / Input */}
          <div className="sm:col-span-6 relative" ref={customerDropdownRef}>
            <div className="flex items-center justify-between mb-1">
              <label className="label text-xs mb-0">Customer Name *</label>
              {(customerName.trim() || matchedCustomer) && (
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
                  if (selectedCustomerId) setSelectedCustomerId('');
                }}
                onFocus={() => setShowCustomerDropdown(true)}
                placeholder="Type customer or contractor name..."
                className={cn(
                  'input text-sm pr-8 font-medium',
                  errors.customer && 'input-error'
                )}
              />
              {customerName ? (
                <button
                  type="button"
                  onClick={() => {
                    setCustomerName('');
                    setSelectedCustomerId('');
                    setCustomerPhone('');
                    setDeliveryAddress('');
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-surface-400 hover:text-surface-600 p-1"
                >
                  <X size={14} />
                </button>
              ) : (
                <Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-surface-400 pointer-events-none" />
              )}
            </div>

            {/* Suggestions dropdown */}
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
                    {c.delivery_address && (
                      <span className="text-[10px] text-surface-400 truncate max-w-[120px]">
                        {c.delivery_address}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {errors.customer && <p className="error-text text-xs mt-1">{errors.customer}</p>}
          </div>

          {/* Pre-filled Goods Return Linked Banner */}
          {sourceReturn && (
            <div className="sm:col-span-12 p-3 bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-300 rounded-xl flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-lg bg-amber-600 text-white shrink-0">
                  <RotateCcw size={16} />
                </div>
                <div>
                  <span className="font-bold text-amber-950">
                    🔄 Replacement Challan for Goods Return #{sourceReturn.return_number}
                  </span>
                  <p className="text-[11px] text-amber-800 mt-0.5">
                    Pre-filled {sourceReturn.items?.length || 0} returned item(s) from original Challan #{sourceReturn.challan_number}. Saving will generate a brand new Challan Number.
                  </p>
                </div>
              </div>
              <span className="px-2 py-0.5 rounded-full bg-amber-200 text-amber-950 font-black text-[10px] uppercase shrink-0">
                Goods Return
              </span>
            </div>
          )}

          {/* Pre-filled Quotation Linked Banner */}
          {sourceQuotation && (
            <div className="sm:col-span-12 p-3 bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-300 rounded-xl flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-lg bg-blue-600 text-white shrink-0">
                  <FileSpreadsheet size={16} />
                </div>
                <div>
                  <span className="font-bold text-blue-950">
                    ⚡ Pre-filled from Quotation {sourceQuotation.quotation_number}
                  </span>
                  <p className="text-[11px] text-blue-800 mt-0.5">
                    Imported {sourceQuotation.items?.length || 0} items ({sourceQuotation.total_quantity} sheets) · Quotation Amount: ₹{Number(sourceQuotation.total_amount || 0).toLocaleString('en-IN')}. Review quantities &amp; save to issue Delivery Challan.
                  </p>
                </div>
              </div>
              <span className="px-2 py-0.5 rounded-full bg-blue-200 text-blue-950 font-black text-[10px] uppercase shrink-0">
                Quotation Linked
              </span>
            </div>
          )}

          {/* Multiple Site Selector for Customer */}
          {(matchedCustomer || customerSites.length > 0) && (
            <div className="sm:col-span-12 p-3 bg-amber-50/70 rounded-xl border border-amber-200 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-surface-900 flex items-center gap-1.5">
                  <Building2 size={14} className="text-[#ea580c]" />
                  <span>Target Delivery Site ({customerSites.length} Configured)</span>
                </label>
                {matchedCustomer && (
                  <button
                    type="button"
                    onClick={() => setShowSiteModal(true)}
                    className="py-1 px-2.5 text-[11px] font-bold bg-white text-[#ea580c] hover:bg-orange-50 border border-orange-300 rounded-lg flex items-center gap-1 shadow-2xs cursor-pointer"
                  >
                    <Plus size={12} />
                    <span>+ Add Site ({`Site ${customerSites.length + 1}`})</span>
                  </button>
                )}
              </div>

              {/* Site Selection Pills */}
              <div className="flex flex-wrap items-center gap-2">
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
                        setShowAllSitesMaterials(false);
                        const addr = s.site_address || s.location || '';
                        if (addr) setDeliveryAddress(addr);
                        setSiteIncharge(sIncharge);
                        setSiteInchargePhone(sPhone);
                        showToast(`📍 Selected ${sName}`, 'info');
                      }}
                      className={cn(
                        'py-1.5 px-3 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer border',
                        isSelected
                          ? 'bg-[#ea580c] text-white border-[#ea580c] shadow-sm'
                          : 'bg-white text-surface-700 hover:bg-surface-100 border-surface-200'
                      )}
                    >
                      <MapPin size={12} className={isSelected ? 'text-amber-200' : 'text-[#ea580c]'} />
                      <span>{sName}</span>
                      {s.site_address && (
                        <span className={cn('text-[10px] font-normal truncate max-w-[140px]', isSelected ? 'text-white/80' : 'text-surface-400')}>
                          ({s.site_address})
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Selected site active address & Site Contact Person / Incharge details */}
              {deliveryAddress && (
                <div className="text-[11px] text-surface-600 flex items-center gap-1.5 pt-1 border-t border-amber-200/50">
                  <span className="font-semibold text-surface-700 shrink-0">Delivery Address:</span>
                  <span className="truncate">{deliveryAddress}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-amber-200/50">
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

          {/* Credit Block Warning Banner */}
          {creditStatus?.isBlocked && (
            <div className="sm:col-span-12 p-3 bg-red-50 border border-red-300 rounded-xl text-xs text-red-800 flex items-start gap-2.5">
              <AlertTriangle size={18} className="text-red-600 shrink-0 mt-0.5" />
              <div className="flex-1">
                <span className="font-extrabold block text-sm">
                  ⚠️ BILLING RESTRICTED: Customer Credit Block
                </span>
                <p className="mt-0.5">
                  {creditStatus.isOverdue
                    ? `Payment overdue for more than ${creditStatus.creditDays || 45} days (${creditStatus.daysOverdue} days past due).`
                    : creditStatus.isOverLimit
                    ? 'Customer outstanding balance exceeds credit limit.'
                    : creditStatus.blockReason || 'Customer billing is currently restricted by Credit Control.'}{' '}
                  Total Outstanding: <strong>₹{creditStatus.totalOutstanding.toLocaleString('en-IN')}</strong>.
                  {isEmployee
                    ? ' Staff cannot create challans for this customer.'
                    : ' Admin override authority active.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  const checkId =
                    selectedCustomerId ||
                    customers.find((c) => c.business_name.toLowerCase() === customerName.trim().toLowerCase())?.id ||
                    '';
                  if (checkId) {
                    fetchLatestCreditStatus(checkId).then((st) => {
                      if (st && !st.isBlocked) {
                        showToast('Party unblocked! You can create challans now.', 'success');
                      } else {
                        showToast('Still blocked by Admin credit control.', 'info');
                      }
                    });
                  }
                }}
                className="px-2.5 py-1 text-[11px] font-bold bg-white hover:bg-red-100 text-red-700 border border-red-300 rounded-lg shrink-0 cursor-pointer"
              >
                Re-check Status
              </button>
            </div>
          )}

          {/* Previous Order Suggestion Banner */}
          {previousChallan && (
            <div className="sm:col-span-12 p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
              <div className="flex items-start gap-2">
                <Sparkles size={16} className="text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold text-zinc-900">
                    Previous Order Detected: {previousChallan.challan_number} ({formatDate(previousChallan.challan_date)})
                  </span>
                  <p className="text-[11px] text-zinc-600 mt-0.5">
                    Last used items:{' '}
                    <span className="font-medium text-zinc-800">
                      {(previousChallan.items || [])
                        .map((it) => `${it.item_description} @ ₹${it.rate || '—'}`)
                        .slice(0, 3)
                        .join(', ')}
                      {(previousChallan.items || []).length > 3 ? '...' : ''}
                    </span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleUsePreviousItems}
                className="btn-secondary py-1.5 px-3 text-xs font-bold bg-white text-amber-800 border-amber-300 hover:bg-amber-50 shrink-0 self-start sm:self-auto shadow-2xs"
              >
                <Sparkles size={13} className="text-amber-600" />
                <span>Use Previous Challan Items</span>
              </button>
            </div>
          )}

          {/* Customer Agreed Materials Matrix Auto-Fetch Banner (Strictly Site-Wise) */}
          {customerAgreedRates.length > 0 && (
            <div className="sm:col-span-12 p-3 bg-blue-50/90 border border-blue-200 rounded-xl space-y-2.5 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-start gap-2">
                  <Layers size={16} className="text-blue-600 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold text-blue-950 flex items-center gap-1.5 flex-wrap">
                      <span>
                        Agreed Materials for {matchedCustomer?.business_name}
                        {!showAllSitesMaterials && selectedSiteName ? ` — ${selectedSiteName}` : ''}
                      </span>
                      <span className="px-1.5 py-0.2 bg-blue-200 text-blue-800 rounded font-black text-[10px]">
                        {siteFilteredAgreedRates.length} {siteFilteredAgreedRates.length === 1 ? 'Rate' : 'Rates'}
                      </span>
                    </span>
                    <p className="text-[11px] text-blue-800 mt-0.5">
                      {siteFilteredAgreedRates.length > 0
                        ? `Showing materials for ${showAllSitesMaterials ? 'all sites' : (selectedSiteName || 'selected site')}. Click "+ Add" or Auto-Fill.`
                        : `No saved materials for ${selectedSiteName || 'this site'} (${customerAgreedRates.length} in other sites).`}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap self-start sm:self-auto">
                  {selectedSiteName && customerAgreedRates.length > siteFilteredAgreedRates.length && (
                    <button
                      type="button"
                      onClick={() => setShowAllSitesMaterials((prev) => !prev)}
                      className="py-1 px-2.5 rounded-lg border border-blue-200 bg-blue-100/70 hover:bg-blue-100 text-blue-900 text-[11px] font-semibold transition-colors cursor-pointer"
                    >
                      {showAllSitesMaterials ? `Only ${selectedSiteName}` : `Show All (${customerAgreedRates.length})`}
                    </button>
                  )}

                  {siteFilteredAgreedRates.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setShowAgreedRatesMatrix((prev) => !prev)}
                        className="py-1 px-2.5 rounded-lg border border-blue-300 bg-white hover:bg-blue-100 text-blue-800 text-[11px] font-bold transition-colors cursor-pointer"
                      >
                        {showAgreedRatesMatrix ? 'Hide Table ▲' : `View ${siteFilteredAgreedRates.length} Rates ▼`}
                      </button>

                      <button
                        type="button"
                        onClick={handleLoadCustomerAgreedMaterials}
                        className="btn-primary py-1.5 px-3 text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white shrink-0 shadow-sm inline-flex items-center gap-1.5 cursor-pointer"
                        title="Auto-fill items for the selected site with locked rates"
                      >
                        <Layers size={13} />
                        <span>
                          {selectedSiteName && !showAllSitesMaterials
                            ? `⚡ Auto-Fill ${selectedSiteName} Items`
                            : '⚡ Auto-Fill Agreed Items'}
                        </span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Collapsible Interactive Materials Matrix Table */}
              {showAgreedRatesMatrix && siteFilteredAgreedRates.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-blue-200 bg-white shadow-2xs mt-1 max-h-56 overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-blue-100/70 text-[10px] font-bold text-blue-900 uppercase border-b border-blue-200 sticky top-0 z-10">
                      <tr>
                        <th className="px-3 py-1.5">Site</th>
                        <th className="px-3 py-1.5">Room / Area</th>
                        <th className="px-3 py-1.5">Material / Description</th>
                        <th className="px-3 py-1.5">Code</th>
                        <th className="px-3 py-1.5">Company / Brand</th>
                        <th className="px-3 py-1.5 text-right">Agreed Rate</th>
                        <th className="px-3 py-1.5 text-center w-20">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-blue-100 font-medium">
                      {siteFilteredAgreedRates.map((m, mIdx) => (
                        <tr key={m.id || mIdx} className="hover:bg-blue-50/60 transition-colors">
                          <td className="px-3 py-1.5 text-[11px] font-semibold text-blue-700">
                            {m.site_name || 'Site 1'}
                          </td>
                          <td className="px-3 py-1.5 font-bold text-surface-800">
                            {m.room || 'General'}
                          </td>
                          <td className="px-3 py-1.5 text-surface-900 font-semibold">
                            {m.particulars || m.material || 'Laminate Finish'}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-blue-900 font-bold">
                            {m.code ? <span className="bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded text-[11px]">{m.code}</span> : '—'}
                          </td>
                          <td className="px-3 py-1.5 text-surface-700">
                            {m.company_name ? <span className="text-[11px] font-semibold">{m.company_name}</span> : '—'}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono font-black text-[#ea580c]">
                            ₹{Number(m.rate).toLocaleString('en-IN')}
                          </td>
                          <td className="px-3 py-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => handleAddSingleAgreedMaterial(m)}
                              className="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold shadow-2xs inline-flex items-center gap-1 cursor-pointer transition-transform active:scale-95"
                              title="Add this material to challan"
                            >
                              <Plus size={11} />
                              <span>Add</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Challan Date */}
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
              {currentUser?.role !== 'employee' && (
                <Link
                  href="/settings"
                  className="text-[11px] text-primary-600 hover:text-primary-700 font-medium hover:underline"
                  title="Configure employees in settings"
                >
                  Settings ↗
                </Link>
              )}
            </div>
            {currentUser?.role === 'employee' ? (
              <div className="input text-xs font-semibold text-surface-800 bg-surface-100 border-surface-200 h-9 w-full flex items-center px-3 cursor-not-allowed select-none">
                {currentUser.name || currentUser.username}
              </div>
            ) : (
              <select
                value={createdBy}
                onChange={(e) => handleCreatorChange(e.target.value)}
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
              <span className="font-mono font-bold text-primary-700 bg-white px-2 py-0.5 rounded border border-primary-200 text-xs shadow-2xs inline-block">
                {challanNumberPreview || 'SH/2026-27/0001'}
              </span>
            </div>

            {/* PI No */}
            <div>
              <span className="text-[10px] uppercase font-bold text-surface-500 tracking-wider block">
                PI # (Proforma Invoice)
              </span>
              <span className="font-mono font-bold text-blue-700 bg-white px-2 py-0.5 rounded border border-blue-200 text-xs shadow-2xs inline-block">
                {piNumberPreview || 'PI/2026-27/0001'}
              </span>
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
                    setIsPoManual(false);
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
                  onChange={(e) => {
                    setReferenceNumber(e.target.value);
                    setIsPoManual(true);
                  }}
                  placeholder="e.g. PO VS 001"
                  className="input text-xs font-mono font-bold bg-white text-surface-900 h-7 max-w-[150px]"
                />
                <span className="text-[10px] text-surface-500">
                  {isPoManual ? '(Manual)' : '(Auto-incrementing)'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Optional Collapsible Details: Phone, Delivery Site, Ref */}
        <div>
          <button
            type="button"
            onClick={() => setShowExtraDetails(!showExtraDetails)}
            className="text-[11px] font-medium text-primary-600 hover:text-primary-700 flex items-center gap-1 mt-1"
          >
            <ChevronDown size={14} className={cn('transition-transform', showExtraDetails && 'rotate-180')} />
            <span>{showExtraDetails ? 'Hide Site & Phone Details' : '+ Add Phone, Site Address, or Ref #'}</span>
          </button>

          {showExtraDetails && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 mt-2 border-t border-surface-100 animate-fade-in">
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
                <label className="label text-[11px]">Delivery Site / Destination</label>
                <input
                  type="text"
                  value={deliveryAddress}
                  onChange={(e) => setDeliveryAddress(e.target.value)}
                  placeholder="Site address or project location"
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

      {/* Items List (Fast Line Items Entry) */}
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

                {/* Room & Item description */}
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

                  {/* Product suggestions */}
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

                {/* Remove row */}
                {items.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeItem(idx)}
                    className="p-1.5 text-surface-400 hover:text-red-500 rounded hover:bg-surface-100 transition-colors"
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
                    Rate (₹)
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

        {/* Add item row button */}
        <button
          type="button"
          onClick={addItem}
          className="w-full py-2.5 border border-dashed border-surface-300 rounded-lg text-xs font-medium text-surface-600 hover:text-primary-600 hover:border-primary-400 hover:bg-primary-50/50 transition-colors flex items-center justify-center gap-1.5"
        >
          <Plus size={15} />
          <span>Add Another Item Row</span>
        </button>
      </div>

      {/* Transportation, Loading & GST Charges Section */}
      <div className="card p-3 sm:p-4 bg-white border border-surface-200 space-y-3">
        <div className="flex items-center justify-between pb-1 border-b border-surface-100">
          <span className="text-xs font-bold uppercase tracking-wider text-surface-800">
            Transportation, Loading & Tax Charges
          </span>
          <span className="text-[11px] text-surface-400 font-medium">Optional Rows</span>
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
        <div className="pt-2 border-t border-surface-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-amber-50/30 p-2.5 rounded-lg border border-amber-200/60">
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
                className={`px-2.5 py-1 font-bold ${
                  overallDiscountType === 'percent' ? 'bg-primary-500 text-white' : 'text-zinc-600 hover:bg-zinc-100'
                }`}
              >
                %
              </button>
              <button
                type="button"
                onClick={() => setOverallDiscountType('amount')}
                className={`px-2.5 py-1 font-bold ${
                  overallDiscountType === 'amount' ? 'bg-primary-500 text-white' : 'text-zinc-600 hover:bg-zinc-100'
                }`}
              >
                ₹
              </button>
            </div>
            <input
              type="number"
              min="0"
              value={overallDiscountValue}
              onChange={(e) => setOverallDiscountValue(e.target.value)}
              placeholder={overallDiscountType === 'percent' ? 'e.g. 10%' : 'e.g. 1000'}
              className="input text-xs py-1.5 font-mono w-28 bg-white"
            />
            {overallDiscountAmount > 0 && (
              <span className="text-xs font-bold text-amber-700 font-mono whitespace-nowrap bg-amber-100/80 px-2 py-1 rounded">
                - ₹{overallDiscountAmount.toLocaleString('en-IN')}
              </span>
            )}
          </div>
        </div>

        {/* Advance Payment Received (below Discount) */}
        <div className="pt-2 border-t border-surface-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-emerald-50/50 p-2.5 rounded-lg border border-emerald-200/80">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="text-emerald-600" />
            <div>
              <span className="text-xs font-bold text-emerald-950 block">Advance Payment Received (₹)</span>
              <span className="text-[10px] text-emerald-700">If customer paid advance, it automatically enters Ledger Credit in green</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              inputMode="decimal"
              value={advancePayment}
              onChange={(e) => setAdvancePayment(e.target.value.replace(/[^0-9.]/g, ''))}
              placeholder="e.g. 5000"
              className="input text-xs py-1.5 font-mono w-32 bg-white border-emerald-300 text-emerald-800 font-bold"
            />
            {(Number(advancePayment) || 0) > 0 && (
              <span className="text-xs font-bold text-emerald-700 font-mono whitespace-nowrap bg-emerald-100/80 px-2 py-1 rounded">
                + ₹{(Number(advancePayment) || 0).toLocaleString('en-IN')} Cr
              </span>
            )}
          </div>
        </div>

        {/* GST Toggle Option */}
        <div className="pt-2 border-t border-surface-100">
          <label className="flex items-start gap-2.5 cursor-pointer p-2 rounded-lg hover:bg-surface-50 transition-colors border border-surface-200">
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
            <div className="mt-2.5 p-3 rounded-lg bg-surface-50 border border-surface-200 text-xs space-y-1.5 font-mono">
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
              {overallDiscountAmount > 0 && (
                <div className="flex justify-between text-amber-700 font-semibold">
                  <span>Challan Discount ({overallDiscountType === 'percent' ? `${overallDiscountValue}%` : 'Cash'}):</span>
                  <span>- ₹{overallDiscountAmount.toLocaleString('en-IN')}</span>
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
              {totalQuantity}{' '}
              <span className="text-xs text-white font-normal">
                {items[0]?.unit || 'sheets'}
              </span>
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
            disabled={saving}
            onClick={() => handleSave('final')}
            className="btn-primary py-2 px-5 text-xs font-semibold shadow-md"
          >
            <Save size={15} />
            <span>Save Challan</span>
          </button>
        </div>
      </div>

      {/* Sticky Bottom Action Bar for Mobile Devices */}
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
            {applyGst ? 'Grand Total with 18% GST' : totalAmount > 0 ? 'Live Rate Total' : 'Total Quantity'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {customerPhone && (
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSave('final', 'whatsapp')}
              className="p-2 bg-emerald-50 text-emerald-700 rounded-lg hover:bg-emerald-100 text-xs flex items-center gap-1 font-semibold"
              title="Save & Share WhatsApp"
            >
              <Send size={15} />
            </button>
          )}

          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave('final', 'print')}
            className="p-2 bg-surface-100 text-surface-700 rounded-lg hover:bg-surface-200 text-xs"
            title="Save & Print"
          >
            <Printer size={15} />
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave('final')}
            className="btn-primary py-2 px-4 text-xs font-bold rounded-lg shadow-sm"
          >
            <Save size={14} />
            <span>Save</span>
          </button>
        </div>
      </div>

      {/* Discard Dialog */}
      <ConfirmDialog
        isOpen={showCancel}
        title="Discard Challan?"
        message="Are you sure you want to discard this challan? Any entered data will be lost."
        variant="warning"
        confirmLabel="Discard"
        onConfirm={() => router.push('/challans')}
        onCancel={() => setShowCancel(false)}
      />

      {/* Quick Add Site Modal */}
      {showSiteModal && matchedCustomer && (
        <SiteModal
          customer={matchedCustomer}
          onClose={() => setShowSiteModal(false)}
          onSaved={(newSite) => {
            setSelectedSiteId(newSite.id);
            setSelectedSiteName(newSite.site_name);
            setShowAllSitesMaterials(false);
            if (newSite.site_address) setDeliveryAddress(newSite.site_address);
            setSiteIncharge(newSite.contact_person || (newSite as any).site_incharge || '');
            setSiteInchargePhone(newSite.phone || (newSite as any).incharge_phone || '');
          }}
        />
      )}
    </div>
  );
}

export default function CreateChallanPage() {
  return (
    <React.Suspense
      fallback={
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <CreateChallanContent />
    </React.Suspense>
  );
}
