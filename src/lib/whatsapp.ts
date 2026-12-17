/**
 * WhatsApp sharing module for Showhouse Delivery Challans & Memo Bills
 * Shares directly to customer's WhatsApp phone number along with PDF download & live document link
 */

import { Challan, BusinessProfile, ChallanItem, CustomerMaterialRate, Quotation } from '@/types';
import { getWhatsAppNumber, formatDateIndian, formatChallanClientDescription, sortItemsRoomWise, resolveSiteInchargeDetails } from '@/lib/utils';
import { downloadChallanPDF, getChallanPDFBlob } from '@/lib/pdf';
import { ensureChallanConfirmedBeforeOutput } from '@/lib/firebase-service';

function getCachedCustomerRates(customerId?: string | null, customerName?: string | null): CustomerMaterialRate[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem('showhouse_customers_cache') || localStorage.getItem('showhouse_state');
    if (raw) {
      const parsed = JSON.parse(raw);
      const custList = Array.isArray(parsed) ? parsed : (parsed.customers || []);
      const found = custList.find((c: any) =>
        (customerId && c.id === customerId) ||
        (customerName && c.business_name && c.business_name.toLowerCase() === customerName.toLowerCase()) ||
        (customerName && c.name && c.name.toLowerCase() === customerName.toLowerCase())
      );
      if (found && Array.isArray(found.material_rates)) return found.material_rates;
    }
  } catch {}
  return [];
}

interface ShareOptions {
  challan: Challan;
  items: ChallanItem[];
  profile: BusinessProfile;
}

function getShowhouseContact(creator?: string | null): string {
  if (typeof window !== 'undefined' && creator) {
    try {
      const raw = localStorage.getItem('showhouse_employee_cache');
      if (raw) {
        const list = JSON.parse(raw);
        if (Array.isArray(list)) {
          const clean = creator.trim().toLowerCase();
          const match = list.find(
            (e: any) =>
              (e.name && e.name.trim().toLowerCase() === clean) ||
              (e.username && e.username.trim().toLowerCase() === clean)
          );
          if (match?.phone && match.phone.trim() && match.phone.trim() !== '+91 93248 69306') {
            return `— Thane (W) | +91 93248 69306 / ${match.phone.trim()}`;
          }
        }
      }
    } catch {}
  }
  return `— Thane (W) | +91 93248 69306`;
}

/**
 * Generate WhatsApp share message for Delivery Challan
 */
export function generateShareMessage(
  challan: Challan,
  profile: BusinessProfile,
  viewUrl?: string
): string {
  const businessName = profile.business_name || 'Showhouse';
  let message =
    `Hello ${challan.customer_name},\n\n` +
    `Please find your *${businessName} Delivery Challan* details below:\n` +
    `*Challan No:* ${challan.challan_number}\n` +
    `*Date:* ${formatDateIndian(challan.challan_date)}\n`;

  if (challan.reference_number) {
    message += `*PO No:* ${challan.reference_number}\n`;
  }
  if (challan.pi_number && challan.pi_number !== challan.challan_number) {
    message += `*PI Ref:* ${challan.pi_number}\n`;
  }

  if (challan.items && challan.items.length > 0) {
    const cRates = getCachedCustomerRates(challan.customer_id, challan.customer_name);
    const sortedItems = sortItemsRoomWise(challan.items, cRates);
    message += `\n*Particulars:*\n`;
    sortedItems.forEach((item, idx) => {
      const lineRate = item.rate ? Number(item.rate) : null;
      const lineAmt = item.amount ? Number(item.amount) : (lineRate ? lineRate * item.quantity : null);
      const rateInfo = lineRate ? ` @ ₹${lineRate.toLocaleString('en-IN')}` : '';
      const amtInfo = lineAmt ? ` = ₹${lineAmt.toLocaleString('en-IN')}` : '';
      const cleanDesc = formatChallanClientDescription(item, cRates, { uppercase: false });
      message += `${idx + 1}. ${cleanDesc} (${item.quantity} ${item.unit})${rateInfo}${amtInfo}\n`;
    });
  }

  message += `\n*Total Qty:* ${challan.total_quantity} items\n`;

  const itemsSubtotal =
    challan.items?.reduce(
      (sum, it) => sum + (Number(it.amount) || ((Number(it.rate) || 0) * (Number(it.quantity) || 0))),
      0
    ) || 0;

  const transport = Number(challan.transportation_charges) || 0;
  const loading = Number(challan.loading_charges) || 0;

  if (transport > 0) {
    message += `*Transportation:* ₹${transport.toLocaleString('en-IN')}\n`;
  }
  if (loading > 0) {
    message += `*Loading Charges:* ₹${loading.toLocaleString('en-IN')}\n`;
  }

  const taxableSubtotal = challan.subtotal_amount || (itemsSubtotal + transport + loading);

  if (challan.apply_gst) {
    const cgst = challan.cgst_amount ?? (taxableSubtotal > 0 ? Math.round(taxableSubtotal * 0.09 * 100) / 100 : 0);
    const sgst = challan.sgst_amount ?? (taxableSubtotal > 0 ? Math.round(taxableSubtotal * 0.09 * 100) / 100 : 0);
    if (transport > 0 || loading > 0) {
      message += `*Taxable Subtotal:* ₹${taxableSubtotal.toLocaleString('en-IN')}\n`;
    }
    message += `*CGST (9%):* ₹${cgst.toLocaleString('en-IN')}\n`;
    message += `*SGST (9%):* ₹${sgst.toLocaleString('en-IN')}\n`;
  }

  if (challan.apply_additional_9) {
    const addl9 = challan.additional_9_amount ?? (taxableSubtotal > 0 ? Math.round(taxableSubtotal * 0.09 * 100) / 100 : 0);
    message += `*Additional Tax (9%):* ₹${addl9.toLocaleString('en-IN')}\n`;
  }

  const totalAmt =
    challan.total_amount ||
    (taxableSubtotal +
      (challan.apply_gst
        ? (challan.cgst_amount ?? Math.round(taxableSubtotal * 0.09 * 100) / 100) +
          (challan.sgst_amount ?? Math.round(taxableSubtotal * 0.09 * 100) / 100)
        : 0) +
      (challan.apply_additional_9
        ? (challan.additional_9_amount ?? Math.round(taxableSubtotal * 0.09 * 100) / 100)
        : 0));

  if (totalAmt && totalAmt > 0) {
    const taxLabel = challan.apply_gst && challan.apply_additional_9
      ? 'Grand Total (Inc. 18% GST + 9% Addl)'
      : challan.apply_gst
      ? 'Grand Total (Inc. 18% GST)'
      : challan.apply_additional_9
      ? 'Grand Total (Inc. 9% Addl)'
      : 'Total Amount';
    message += `*${taxLabel}:* ₹${Number(totalAmt).toLocaleString('en-IN')}\n`;
  }
  if (challan.advance_payment && Number(challan.advance_payment) > 0) {
    message += `*Advance Paid:* ₹${Number(challan.advance_payment).toLocaleString('en-IN')}\n`;
    if (totalAmt > 0) {
      message += `*Balance Due:* ₹${Math.max(0, Number(totalAmt) - Number(challan.advance_payment)).toLocaleString('en-IN')}\n`;
    }
  }

  const creator = challan.created_by || challan.prepared_by;
  message += `\nThank you for choosing ${businessName} Decor Studio!\n${getShowhouseContact(creator)}`;
  return message;
}

/**
 * Generate WhatsApp share message for Proforma Invoice (PI)
 */
export function generatePIShareMessage(
  challan: Challan,
  profile: BusinessProfile,
  viewUrl?: string
): string {
  const businessName = profile.business_name || 'Showhouse';
  const piNum = challan.pi_number || challan.challan_number.replace(/^SH\//, 'PI/');
  let message =
    `Hello ${challan.customer_name},\n\n` +
    `Please find your *${businessName} Proforma Invoice (PI)* details below:\n` +
    `*PI No:* ${piNum}\n` +
    `*Date:* ${formatDateIndian(challan.challan_date)}\n`;

  if (challan.reference_number) {
    message += `*PO No:* ${challan.reference_number}\n`;
  }
  if (challan.challan_number && challan.challan_number !== piNum) {
    message += `*Challan Ref:* ${challan.challan_number}\n`;
  }

  if (challan.items && challan.items.length > 0) {
    const cRates = getCachedCustomerRates(challan.customer_id, challan.customer_name);
    const sortedItems = sortItemsRoomWise(challan.items, cRates);
    message += `\n*Particulars:*\n`;
    sortedItems.forEach((item, idx) => {
      const lineRate = item.rate ? Number(item.rate) : null;
      const lineAmt = item.amount ? Number(item.amount) : (lineRate ? lineRate * item.quantity : null);
      const rateInfo = lineRate ? ` @ ₹${lineRate.toLocaleString('en-IN')}` : '';
      const amtInfo = lineAmt ? ` = ₹${lineAmt.toLocaleString('en-IN')}` : '';
      const cleanDesc = formatChallanClientDescription(item, cRates, { uppercase: false });
      message += `${idx + 1}. ${cleanDesc} (${item.quantity} ${item.unit})${rateInfo}${amtInfo}\n`;
    });
  }

  message += `\n*Total Qty:* ${challan.total_quantity} items\n`;

  const itemsSubtotal =
    challan.items?.reduce(
      (sum, it) => sum + (Number(it.amount) || ((Number(it.rate) || 0) * (Number(it.quantity) || 0))),
      0
    ) || 0;

  const transport = Number(challan.transportation_charges) || 0;
  const loading = Number(challan.loading_charges) || 0;

  if (transport > 0) {
    message += `*Transportation:* ₹${transport.toLocaleString('en-IN')}\n`;
  }
  if (loading > 0) {
    message += `*Loading Charges:* ₹${loading.toLocaleString('en-IN')}\n`;
  }

  const taxableSubtotal = challan.subtotal_amount || (itemsSubtotal + transport + loading);

  if (challan.apply_gst) {
    const cgst = challan.cgst_amount ?? (taxableSubtotal > 0 ? Math.round(taxableSubtotal * 0.09 * 100) / 100 : 0);
    const sgst = challan.sgst_amount ?? (taxableSubtotal > 0 ? Math.round(taxableSubtotal * 0.09 * 100) / 100 : 0);
    if (transport > 0 || loading > 0) {
      message += `*Taxable Subtotal:* ₹${taxableSubtotal.toLocaleString('en-IN')}\n`;
    }
    message += `*CGST (9%):* ₹${cgst.toLocaleString('en-IN')}\n`;
    message += `*SGST (9%):* ₹${sgst.toLocaleString('en-IN')}\n`;
  }

  if (challan.apply_additional_9) {
    const addl9 = challan.additional_9_amount ?? (taxableSubtotal > 0 ? Math.round(taxableSubtotal * 0.09 * 100) / 100 : 0);
    message += `*Additional Tax (9%):* ₹${addl9.toLocaleString('en-IN')}\n`;
  }

  const totalAmt =
    challan.total_amount ||
    (taxableSubtotal +
      (challan.apply_gst
        ? (challan.cgst_amount ?? Math.round(taxableSubtotal * 0.09 * 100) / 100) +
          (challan.sgst_amount ?? Math.round(taxableSubtotal * 0.09 * 100) / 100)
        : 0) +
      (challan.apply_additional_9
        ? (challan.additional_9_amount ?? Math.round(taxableSubtotal * 0.09 * 100) / 100)
        : 0));

  if (totalAmt && totalAmt > 0) {
    const taxLabel = challan.apply_gst && challan.apply_additional_9
      ? 'Grand Total (Inc. 18% GST + 9% Addl)'
      : challan.apply_gst
      ? 'Grand Total (Inc. 18% GST)'
      : challan.apply_additional_9
      ? 'Grand Total (Inc. 9% Addl)'
      : 'Total Amount';
    message += `*${taxLabel}:* ₹${Number(totalAmt).toLocaleString('en-IN')}\n`;
  }
  if (challan.advance_payment && Number(challan.advance_payment) > 0) {
    message += `*Advance Paid:* ₹${Number(challan.advance_payment).toLocaleString('en-IN')}\n`;
    if (totalAmt > 0) {
      message += `*Balance Due:* ₹${Math.max(0, Number(totalAmt) - Number(challan.advance_payment)).toLocaleString('en-IN')}\n`;
    }
  }

  const creator = challan.created_by || challan.prepared_by;
  message += `\nThank you for choosing ${businessName} Decor Studio!\n${getShowhouseContact(creator)}`;
  return message;
}

/**
 * Generate WhatsApp share message for Delivery Bill / Memo Slip
 */
export function generateBillShareMessage(
  challan: Challan,
  profile: BusinessProfile,
  memoNoOverride?: string,
  confirmByOverride?: string,
  viewUrl?: string
): string {
  const businessName = profile.business_name || 'Showhouse';
  const memoNo =
    memoNoOverride ||
    challan.reference_number ||
    challan.challan_number.split('/').pop() ||
    '0120';
  const confirmBy =
    confirmByOverride ||
    challan.notes ||
    (challan.created_by || challan.prepared_by
      ? `Confirm By ${challan.created_by || challan.prepared_by}`
      : '');

  const totalAmt =
    challan.total_amount ||
    (challan.items || []).reduce(
      (sum, it) => sum + (Number(it.amount) || ((Number(it.rate) || 0) * (Number(it.quantity) || 0))),
      0
    );

  let msg =
    `Hello ${challan.customer_name},\n\n` +
    `Here is your *${businessName} Decor Studio Delivery Bill / Memo*.\n` +
    `*Memo No:* ${memoNo}\n` +
    `*Date:* ${formatDateIndian(challan.challan_date)}\n`;

  const siteDetails = resolveSiteInchargeDetails(challan);
  if (siteDetails.siteName) {
    msg += `*Delivery Site:* ${siteDetails.siteName}\n`;
  }
  if (siteDetails.inchargeName || siteDetails.inchargePhone) {
    msg += `*Site Incharge:* ${siteDetails.inchargeName || ''}${siteDetails.inchargePhone ? ` (${siteDetails.inchargePhone})` : ''}\n`;
  }

  if (challan.items && challan.items.length > 0) {
    const cRates = getCachedCustomerRates(challan.customer_id, challan.customer_name);
    const sortedItems = sortItemsRoomWise(challan.items, cRates);
    msg += `\n*Particulars:*\n`;
    sortedItems.forEach((it, idx) => {
      const lineRate = it.rate ? Number(it.rate) : null;
      const rateInfo = lineRate ? ` @ ₹${lineRate.toLocaleString('en-IN')}` : '';
      const cleanDesc = formatChallanClientDescription(it, cRates, { uppercase: false });
      msg += `${idx + 1}. ${cleanDesc} (${it.quantity} ${it.unit})${rateInfo}\n`;
    });
  }

  msg += `\n*GRAND TOTAL:* ₹${Number(totalAmt).toLocaleString('en-IN')}\n`;

  if (confirmBy) {
    msg += `*Note:* ${confirmBy}\n`;
  }

  msg +=
    `\nThank you for choosing ${businessName} Decor Studio!\n` +
    `${getShowhouseContact(challan.created_by || challan.prepared_by)}`;

  return msg;
}

/**
 * Generate Delivery Confirmation WhatsApp message for customer
 */
export function generateDeliveryConfirmationMessage(
  challan: Challan,
  profile?: BusinessProfile | null,
  viewUrl?: string
): string {
  const businessName = profile?.business_name || 'Showhouse';
  const deliveryDate = challan.delivered_at
    ? formatDateIndian(challan.delivered_at)
    : formatDateIndian(new Date().toISOString());

  let msg =
    `Hello ${challan.customer_name},\n\n` +
    `*GOOD NEWS! ORDER DELIVERED*\n` +
    `Your goods for *${businessName} Delivery Challan* have been successfully *DELIVERED* to your address.\n\n` +
    `*Challan No:* ${challan.challan_number}\n` +
    `*Delivery Date:* ${deliveryDate}\n`;

  if (challan.reference_number) {
    msg += `*Ref / Order No:* ${challan.reference_number}\n`;
  }

  if (challan.delivery_address) {
    msg += `*Delivery Address:* ${challan.delivery_address}\n`;
  }

  if (challan.items && challan.items.length > 0) {
    const cRates = getCachedCustomerRates(challan.customer_id, challan.customer_name);
    const sortedItems = sortItemsRoomWise(challan.items, cRates);
    msg += `\n*Items Delivered:*\n`;
    sortedItems.forEach((item, idx) => {
      const cleanDesc = formatChallanClientDescription(item, cRates, { uppercase: false });
      msg += `${idx + 1}. ${cleanDesc} (${item.quantity} ${item.unit})\n`;
    });
  }

  msg += `\n*Total Delivered Qty:* ${challan.total_quantity} items\n`;

  msg +=
    `\nKindly inspect and check all items delivered.\n` +
    `If you have any questions or discrepancies, please inform us within 24 hours.\n\n` +
    `Thank you for choosing ${businessName} Decor Studio!\n` +
    `${getShowhouseContact(challan.created_by || challan.prepared_by)}`;

  return msg;
}

/**
 * Automatically resolve customer phone number:
 * 1. Checks challan.customer_phone
 * 2. Checks customer table by id or exact/fuzzy name
 * 3. Checks other challans by customer name
 */
export function resolveCustomerPhone(
  challan: Challan,
  customers?: any[],
  allChallans?: Challan[]
): string {
  if (challan.customer_phone && challan.customer_phone.trim()) {
    return challan.customer_phone.trim();
  }
  if (challan.customer_id && customers && customers.length > 0) {
    const c = customers.find((cust: any) => cust.id === challan.customer_id);
    if (c?.phone && c.phone.trim()) return c.phone.trim();
  }
  if (challan.customer_name && customers && customers.length > 0) {
    const cName = challan.customer_name.toLowerCase().trim();
    // Exact match
    let c = customers.find(
      (cust: any) =>
        (cust.business_name && cust.business_name.toLowerCase().trim() === cName) ||
        (cust.name && cust.name.toLowerCase().trim() === cName) ||
        (cust.contact_person && cust.contact_person.toLowerCase().trim() === cName)
    );
    if (c?.phone && c.phone.trim()) return c.phone.trim();

    // Partial/fuzzy match
    c = customers.find(
      (cust: any) =>
        cust.phone &&
        cust.phone.trim() &&
        ((cust.business_name &&
          (cName.includes(cust.business_name.toLowerCase().trim()) ||
            cust.business_name.toLowerCase().trim().includes(cName))) ||
          (cust.contact_person &&
            (cName.includes(cust.contact_person.toLowerCase().trim()) ||
              cust.contact_person.toLowerCase().trim().includes(cName))))
    );
    if (c?.phone && c.phone.trim()) return c.phone.trim();
  }
  if (challan.customer_name && allChallans && allChallans.length > 0) {
    const cName = challan.customer_name.toLowerCase().trim();
    const other = allChallans.find(
      (c) =>
        c.customer_name &&
        (c.customer_name.toLowerCase().trim() === cName ||
          cName.includes(c.customer_name.toLowerCase().trim()) ||
          c.customer_name.toLowerCase().trim().includes(cName)) &&
        c.customer_phone &&
        c.customer_phone.trim()
    );
    if (other?.customer_phone && other.customer_phone.trim()) {
      return other.customer_phone.trim();
    }
  }
  return '';
}

export function getWhatsAppUrl(phone: string, message: string): string | null {
  const waNumber = getWhatsAppNumber(phone);
  if (!waNumber) return null;
  return `https://wa.me/${waNumber}?text=${encodeURIComponent(message)}`;
}

/**
 * Open WhatsApp with the customer's phone and pre-filled message
 * Works seamlessly on Mobile (native WhatsApp app via wa.me) and Desktop (WhatsApp Web / App)
 */
export function openWhatsApp(phone: string, message: string): boolean {
  const url = getWhatsAppUrl(phone, message);
  if (!url) return false;

  if (typeof window !== 'undefined') {
    const isMobile =
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

    if (isMobile) {
      window.location.href = url;
      return true;
    } else {
      // Desktop: Attempt standard window.open first
      const win = window.open(url, '_blank', 'noopener,noreferrer');
      // If popup blocker blocked the new window, navigate current tab as foolproof fallback
      if (!win || win.closed || typeof win.closed === 'undefined') {
        window.location.href = url;
      } else {
        try {
          win.focus();
        } catch {}
      }
      return true;
    }
  }
  return false;
}

export interface ShareWhatsAppOptions {
  challan: Challan;
  items?: ChallanItem[];
  profile: BusinessProfile;
  customMessage?: string;
  phoneOverride?: string;
  documentType?: 'PROFORMA INVOICE' | 'DELIVERY CHALLAN';
  isBillMemo?: boolean;
  memoNo?: string;
  confirmBy?: string;
  autoDownloadPDF?: boolean;
  onToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

/**
 * Universal WhatsApp sharing function:
 * 1. Directly opens WhatsApp to the customer's phone number without popup blocker delay
 * 2. Safely handles PDF download so it never aborts mobile app redirection
 */
export async function shareChallanViaWhatsApp(options: ShareWhatsAppOptions): Promise<{
  success: boolean;
  method: 'whatsapp_direct';
}> {
  const confirmed = await ensureChallanConfirmedBeforeOutput(options.challan, {
    onToast: options.onToast,
  });
  if (!confirmed) {
    return { success: false, method: 'whatsapp_direct' };
  }
  const challan = confirmed;
  const { profile } = options;
  const items = options.items || challan.items || [];
  const targetPhone = (options.phoneOverride || challan.customer_phone || '').trim();

  if (!targetPhone) {
    options.onToast?.('Customer phone number not available to share on WhatsApp', 'error');
    return { success: false, method: 'whatsapp_direct' };
  }

  const isPI = options.documentType === 'PROFORMA INVOICE';
  const fileDocNum = (isPI ? (challan.pi_number || challan.challan_number.replace(/^SH\//, 'PI/')) : challan.challan_number).replace(/[\/\\]/g, '-');
  const fileName = `Showhouse_${isPI ? 'PI_' : 'Challan_'}${fileDocNum}.pdf`;

  // Clean, professional WhatsApp message WITHOUT ANY WEBSITE LINK
  const message =
    options.customMessage ||
    (options.isBillMemo
      ? generateBillShareMessage(challan, profile, options.memoNo, options.confirmBy)
      : isPI
      ? generatePIShareMessage(challan, profile)
      : generateShareMessage(challan, profile));

  // 1. Mobile devices: share the downloaded PDF file directly into WhatsApp!
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function'
  ) {
    try {
      const blob = getChallanPDFBlob({
        challan,
        items,
        profile,
        documentType: options.documentType,
      });
      const file = new File([blob], fileName, { type: 'application/pdf' });

      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: `Showhouse - ${challan.challan_number}`,
          text: message,
          files: [file],
        });
        options.onToast?.(`Challan PDF shared successfully!`, 'success');
        return { success: true, method: 'whatsapp_direct' };
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        // User cancelled native share drawer
        return { success: false, method: 'whatsapp_direct' };
      }
      console.warn('Native PDF share error:', err);
    }
  }

  // 2. Desktop / fallback: automatically download the PDF file directly!
  if (options.autoDownloadPDF !== false) {
    try {
      downloadChallanPDF({
        challan,
        items,
        profile,
        documentType: options.documentType,
      });
    } catch (err) {
      console.warn('PDF auto-download note:', err);
    }
  }

  // 3. Open WhatsApp to customer's chat with clean text summary (no website link)
  openWhatsApp(targetPhone, message);

  options.onToast?.(
    `PDF downloaded! Attach ${fileName} in WhatsApp chat.`,
    'success'
  );

  return { success: true, method: 'whatsapp_direct' };
}

/**
 * Native file sharing (for sharing raw PDF file directly via OS share drawer on mobile)
 */
export async function sharePDFFileNative(options: ShareWhatsAppOptions): Promise<boolean> {
  const { challan, profile } = options;
  const items = options.items || challan.items || [];
  const isPI = options.documentType === 'PROFORMA INVOICE';
  const fileDocNum = (isPI ? (challan.pi_number || challan.challan_number.replace(/^SH\//, 'PI/')) : challan.challan_number).replace(/[\/\\]/g, '-');
  const fileName = `Showhouse_${isPI ? 'PI_' : 'Challan_'}${fileDocNum}.pdf`;

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const blob = getChallanPDFBlob({
        challan,
        items,
        profile,
        documentType: options.documentType,
      });
      const file = new File([blob], fileName, { type: 'application/pdf' });

      if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
        const message = isPI
          ? generatePIShareMessage(challan, profile)
          : generateShareMessage(challan, profile);
        await navigator.share({
          title: `Showhouse - ${challan.challan_number}`,
          text: message,
          files: [file],
        });
        options.onToast?.(`Challan PDF shared successfully!`, 'success');
        return true;
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.warn('Native share failed:', err);
      }
    }
  }

  // Fallback to regular WhatsApp share
  await shareChallanViaWhatsApp(options);
  return true;
}

/**
 * Try native Web Share API with PDF file
 */
export async function tryNativeShare(options: ShareOptions): Promise<boolean> {
  return sharePDFFileNative({
    challan: options.challan,
    items: options.items,
    profile: options.profile,
  });
}

/**
 * Copy share message to clipboard
 */
export async function copyShareMessage(
  challan: Challan,
  profile: BusinessProfile
): Promise<boolean> {
  const message = generateShareMessage(challan, profile);
  try {
    await navigator.clipboard.writeText(message);
    return true;
  } catch {
    const textArea = document.createElement('textarea');
    textArea.value = message;
    document.body.appendChild(textArea);
    textArea.select();
    document.execCommand('copy');
    document.body.removeChild(textArea);
    return true;
  }
}

/**
 * Build WhatsApp deep-link URL & message payload for delivery confirmation
 */
export function getDeliveryConfirmationWhatsAppData(options: {
  challan: Challan;
  profile?: BusinessProfile | null;
  phoneOverride?: string;
}): { phone: string; waNumber: string; url: string | null; message: string } {
  const { challan, profile } = options;
  const targetPhone = (options.phoneOverride || challan.customer_phone || '').trim();
  const waNumber = getWhatsAppNumber(targetPhone);
  const message = generateDeliveryConfirmationMessage(challan, profile);
  const url = waNumber ? `https://wa.me/${waNumber}?text=${encodeURIComponent(message)}` : null;
  return { phone: targetPhone, waNumber, url, message };
}

/**
 * Send WhatsApp Delivery Confirmation directly to customer
 */
export async function shareDeliveryConfirmationViaWhatsApp(options: {
  challan: Challan;
  profile?: BusinessProfile | null;
  phoneOverride?: string;
  skipFallbackRedirect?: boolean;
  onPopupBlocked?: (data: { phone: string; url: string; message: string }) => void;
  onToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}): Promise<boolean> {
  const { challan, profile } = options;
  const { phone: targetPhone, waNumber, url, message } = getDeliveryConfirmationWhatsAppData({
    challan,
    profile,
    phoneOverride: options.phoneOverride,
  });

  if (!targetPhone || !waNumber || !url) {
    options.onToast?.('Valid customer WhatsApp number (10+ digits) is required for delivery notification', 'error');
    return false;
  }

  // Copy message to clipboard silently as an immediate backup
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(message).catch(() => {});
    }
  } catch {}

  if (typeof window !== 'undefined') {
    const isMobile =
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

    if (isMobile) {
      // Do NOT trigger PDF download right before wa.me redirect on mobile — it aborts navigation on iOS/Android PWA
      window.location.href = url;
      options.onToast?.(`Opening WhatsApp Delivery Confirmation for ${challan.customer_name}!`, 'success');
      return true;
    }

    // Desktop: open WhatsApp in new tab first
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (!win || win.closed || typeof win.closed === 'undefined') {
      if (options.onPopupBlocked) {
        options.onPopupBlocked({ phone: targetPhone, url, message });
      } else if (!options.skipFallbackRedirect) {
        window.location.href = url;
      }
      return true;
    }

    try {
      win.focus();
    } catch {}
    options.onToast?.(`WhatsApp opened with Delivery Confirmation for ${challan.customer_name}!`, 'success');
    return true;
  }

  return false;
}

/**
 * Generate customer-facing WhatsApp message for Agreed Material Rates / Selection
 * Format matches the requested format:
 * SHOWHOUSE DECOR STUDIO
 * SELECTION
 * 
 * Client: <CLIENT>
 * Attendee: <ATTENDEE>
 * Date: <DD/MM/YYYY>
 * 
 * Selected Materials & Rates:
 * 1. Master Bedroom
 *    • Particulars: LIGHT
 *    • Agreed Rate: ₹900.00
 * 
 * Note: Quantities will be finalized & billed upon delivery challan dispatch.
 * 
 * — SHOWHOUSE DECOR STUDIO
 * Vishram Baug, Near Makhmali Talao, LBS Marg, Thane (W)
 * 📞 +91 93248 69306 / 022 - 2538 7683
 */
export function generateCustomerRatesWhatsAppMessage(
  customerName: string,
  selectedRates: Array<{
    room: string;
    particulars?: string;
    rate: number;
  }>,
  attendee?: string | null,
  dateStr?: string | null,
  transportationCharges?: number | null,
  selectionCharges?: number | null
): string {
  const cleanClient = (customerName || 'RONAK').toUpperCase();
  const cleanAttendee = (attendee || 'VRUSHANK').toUpperCase();

  let formattedDate = dateStr;
  if (!formattedDate) {
    const now = new Date();
    const d = String(now.getDate()).padStart(2, '0');
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const y = now.getFullYear();
    formattedDate = `${d}/${m}/${y}`;
  }

  let msg = `SHOWHOUSE DECOR STUDIO\n`;
  msg += `SELECTION\n\n`;
  msg += `Client: ${cleanClient}\n`;
  msg += `Attendee: ${cleanAttendee}\n`;
  msg += `Date: ${formattedDate}\n\n`;
  msg += `Selected Materials & Rates:\n`;

  const sortedRates = sortItemsRoomWise(
    (selectedRates || []).map((mr) => ({ ...mr, item_description: mr.particulars || '' }))
  );
  sortedRates.forEach((mr, idx) => {
    const roomStr = (mr.room || 'General Area').trim();
    const desc = (mr.particulars || 'Material Specification').trim();
    const rateStr = `₹${Number(mr.rate || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    msg += `${idx + 1}. ${roomStr}\n`;
    msg += `   • Particulars: ${desc}\n`;
    msg += `   • Agreed Rate: ${rateStr}\n\n`;
  });

  if (transportationCharges && Number(transportationCharges) > 0) {
    msg += `🚚 Delivery / Transportation Charges: ₹${Number(transportationCharges).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\n`;
  }
  if (selectionCharges && Number(selectionCharges) > 0) {
    msg += `📦 Loading / Unloading Charges: ₹${Number(selectionCharges).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\n`;
  }
  if ((transportationCharges && Number(transportationCharges) > 0) || (selectionCharges && Number(selectionCharges) > 0)) {
    msg += `\n`;
  }

  msg += `Note: Quantities will be finalized & billed upon delivery challan dispatch.\n\n`;
  msg += `— SHOWHOUSE DECOR STUDIO\n`;
  msg += `Vishram Baug, Near Makhmali Talao, LBS Marg, Thane (W)\n`;
  msg += `📞 +91 93248 69306 / 022 - 2538 7683`;
  return msg;
}

/**
 * Open WhatsApp with customer-facing agreed rate quotation / selection
 */
export function shareCustomerRatesViaWhatsApp(options: {
  customerName: string;
  phone?: string | null;
  attendee?: string | null;
  dateStr?: string | null;
  selectedRates: Array<{
    room: string;
    particulars?: string;
    rate: number;
  }>;
  transportationCharges?: number | null;
  selectionCharges?: number | null;
  onToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}): boolean {
  const { customerName, phone, attendee, dateStr, selectedRates, transportationCharges, selectionCharges, onToast } = options;
  if (!selectedRates || selectedRates.length === 0) {
    onToast?.('Please select at least one material rate to share', 'error');
    return false;
  }

  const message = generateCustomerRatesWhatsAppMessage(customerName, selectedRates, attendee, dateStr, transportationCharges, selectionCharges);
  const targetPhone = phone ? phone.replace(/[^0-9]/g, '') : '';
  openWhatsApp(targetPhone, message);
  onToast?.(`WhatsApp opened with Selection message for ${customerName}!`, 'success');
  return true;
}

/**
 * Generate WhatsApp estimate message for a formal customer quotation
 */
export function generateQuotationWhatsAppMessage(
  quotation: Quotation,
  profile?: BusinessProfile | null,
  creatorPhone?: string
): string {
  const businessName = profile?.business_name || 'Showhouse Decor Studio';
  const attendee = quotation.prepared_by || 'Showhouse Sales';
  const formattedDate = formatDateIndian(quotation.quotation_date);

  let msg = `*${businessName.toUpperCase()}*\n`;
  msg += `*ESTIMATE / MATERIAL QUOTATION*\n`;
  msg += `────────────────────────────\n`;
  msg += `*Quotation No:* ${quotation.quotation_number}\n`;
  msg += `*Date:* ${formattedDate}\n`;
  msg += `*Client Name:* ${quotation.customer_name}\n`;
  if (quotation.site_name || quotation.delivery_address) {
    const siteLabel = quotation.site_name ? `${quotation.site_name}` : 'Target Site';
    const siteAddr = quotation.delivery_address ? ` (${quotation.delivery_address})` : '';
    msg += `*Site:* ${siteLabel}${siteAddr}\n`;
  }
  const quoteSiteDetails = resolveSiteInchargeDetails(quotation);
  if (quoteSiteDetails.inchargeName || quoteSiteDetails.inchargePhone) {
    msg += `*Site Incharge:* ${quoteSiteDetails.inchargeName || ''}${quoteSiteDetails.inchargePhone ? ` (${quoteSiteDetails.inchargePhone})` : ''}\n`;
  }
  msg += `*Prepared By:* ${attendee}\n`;
  msg += `────────────────────────────\n\n`;

  msg += `*ESTIMATED ITEMS & RATES:*\n`;
  const qRates = getCachedCustomerRates(quotation.customer_id, quotation.customer_name);
  const sortedQItems = sortItemsRoomWise(quotation.items, qRates);
  sortedQItems.forEach((item, idx) => {
    const qtyStr = `${item.quantity} ${item.unit || 'sheets'}`;
    const rateStr = `₹${Number(item.rate || 0).toLocaleString('en-IN')}`;
    const amtStr = `₹${Number(item.amount || (item.quantity * item.rate) || 0).toLocaleString('en-IN')}`;
    const cleanDesc = formatChallanClientDescription(item, qRates, { uppercase: false });
    msg += `${idx + 1}. *${cleanDesc}*\n`;
    msg += `   • Qty: ${qtyStr}  |  Rate: ${rateStr}\n`;
    msg += `   • Amount: *${amtStr}*\n\n`;
  });

  msg += `────────────────────────────\n`;
  msg += `*Total Quantity:* ${quotation.total_quantity} items\n`;
  if (quotation.transportation_charges && Number(quotation.transportation_charges) > 0) {
    msg += `*Transportation Charges:* ₹${Number(quotation.transportation_charges).toLocaleString('en-IN', { minimumFractionDigits: 2 })}\n`;
  }
  if (quotation.selection_charges && Number(quotation.selection_charges) > 0) {
    msg += `*Loading / Unloading Charges:* ₹${Number(quotation.selection_charges).toLocaleString('en-IN', { minimumFractionDigits: 2 })}\n`;
  }
  if (quotation.discount_amount && Number(quotation.discount_amount) > 0) {
    const discPct = quotation.discount_type === 'percent' && quotation.discount_value ? ` (${quotation.discount_value}%)` : '';
    msg += `*Discount${discPct}:* -₹${Number(quotation.discount_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}\n`;
  }
  msg += `*Subtotal:* ₹${Number(quotation.subtotal_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}\n`;

  if (quotation.apply_gst) {
    const cgst = quotation.cgst_amount ?? Math.round(quotation.subtotal_amount * 0.09 * 100) / 100;
    const sgst = quotation.sgst_amount ?? Math.round(quotation.subtotal_amount * 0.09 * 100) / 100;
    msg += `*CGST (9%):* ₹${Number(cgst).toLocaleString('en-IN', { minimumFractionDigits: 2 })}\n`;
    msg += `*SGST (9%):* ₹${Number(sgst).toLocaleString('en-IN', { minimumFractionDigits: 2 })}\n`;
  }
  if (quotation.apply_additional_9) {
    const add9 = quotation.additional_9_amount ?? Math.round(quotation.subtotal_amount * 0.09 * 100) / 100;
    msg += `*${quotation.apply_gst ? 'Additional GST (9%)' : 'GST (9%)'}:* ₹${Number(add9).toLocaleString('en-IN', { minimumFractionDigits: 2 })}\n`;
  }

  msg += `*GRAND TOTAL: ₹${Number(quotation.total_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}*\n`;
  if (quotation.advance_payment && Number(quotation.advance_payment) > 0) {
    const balDue = Math.max(0, Number(quotation.total_amount || 0) - Number(quotation.advance_payment));
    msg += `*Advance Payment Paid:* ₹${Number(quotation.advance_payment).toLocaleString('en-IN', { minimumFractionDigits: 2 })}\n`;
    msg += `*Balance Payable:* ₹${balDue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}\n`;
  }
  msg += `────────────────────────────\n\n`;

  // Bank Info for Advance
  msg += `*BANKING & PAYMENT DETAILS:*\n`;
  msg += `Name: Showhouse Concepts & Design LLP\n`;
  msg += `A/C No: 50200003880041\n`;
  msg += `RTGS / IFSC: HDFC0000146\n`;
  msg += `Bank: HDFC Bank Ltd, Thane\n\n`;

  // Terms
  msg += `*TERMS & CONDITIONS:*\n`;
  msg += `• Interest @ 21% will be charged if payment not made within 7 days\n`;
  msg += `• 100% Advance Payment\n`;
  msg += `• Goods once sold will not be taken back or exchanged\n\n`;

  msg += `_" YOUR CONCEPTS, OUR DESIGNS "_\n`;
  msg += `📞 +91 93248 69306 / 022 - 2538 7683`;

  return msg;
}

export function shareQuotationViaWhatsApp(options: {
  quotation: Quotation;
  profile?: BusinessProfile | null;
  onToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}): boolean {
  const { quotation, profile, onToast } = options;
  if (!quotation.items || quotation.items.length === 0) {
    onToast?.('Cannot share quotation with 0 items', 'error');
    return false;
  }

  const message = generateQuotationWhatsAppMessage(quotation, profile);
  const targetPhone = quotation.customer_phone ? quotation.customer_phone.replace(/[^0-9]/g, '') : '';
  openWhatsApp(targetPhone, message);
  onToast?.(`WhatsApp opened with Quotation ${quotation.quotation_number}!`, 'success');
  return true;
}
