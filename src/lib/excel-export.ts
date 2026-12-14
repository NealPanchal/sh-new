/**
 * Executive-Grade Excel (.xlsx) Export Utility for Showhouse
 * Uses ExcelJS for full cell styling, currency formatting, freeze panes,
 * dynamic column auto-sizing, Excel SUM formulas, and multi-sheet audit structure.
 */

import ExcelJS from 'exceljs';
import { Challan, BusinessProfile } from '@/types';
import { formatDateIndian, sortChallansByNumber, formatChallanQtyUnit, resolveCompanyGstin } from '@/lib/utils';

export interface ExportSalesExcelOptions {
  challans: Challan[];
  monthLabel?: string;
  profile?: BusinessProfile | null;
  customFilename?: string;
}

export interface ExportLedgerExcelOptions {
  customerName: string;
  openingBalance: number;
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
  entries: Array<{
    date: string;
    particulars: string;
    reference: string;
    site_name?: string;
    debit: number;
    credit: number;
    running_balance: number;
  }>;
  dateRangeLabel?: string;
  customFilename?: string;
}

export interface AllPartiesLedgerPartyData {
  id: string;
  name: string;
  business_name?: string;
  contact_person?: string;
  phone?: string;
  is_architect?: boolean;
  sites?: string[];
  opening_balance: number;
  total_debit: number;
  total_credit: number;
  closing_balance: number;
  last_activity_date?: string;
  entries?: Array<{
    date: string;
    particulars: string;
    reference: string;
    voucher_type?: string;
    source_type?: string;
    site_name?: string;
    debit: number;
    credit: number;
    running_balance: number;
  }>;
}

export interface ExportAllPartiesLedgerExcelOptions {
  summary: {
    totalParties: number;
    totalDebit: number;
    totalCredit: number;
    totalOutstanding: number;
    totalReceivable: number;
    totalPayable: number;
  };
  parties: AllPartiesLedgerPartyData[];
  dateRangeLabel?: string;
  customFilename?: string;
}

const CURRENCY_FMT = '"₹"#,##0.00';
const QTY_FMT = '#,##0.##';

const BORDER_THIN: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: 'FFE2E8F0' },
};

const CELL_BORDERS: Partial<ExcelJS.Borders> = {
  top: BORDER_THIN,
  left: BORDER_THIN,
  bottom: BORDER_THIN,
  right: BORDER_THIN,
};

const TOTALS_BORDERS: Partial<ExcelJS.Borders> = {
  top: { style: 'medium', color: { argb: 'FF0F172A' } },
  bottom: { style: 'double', color: { argb: 'FF0F172A' } },
  left: BORDER_THIN,
  right: BORDER_THIN,
};

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function getColumnLetter(colNum: number): string {
  let n = colNum;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function applyBannerAndHeaders(
  ws: ExcelJS.Worksheet,
  title: string,
  metaParts: string[],
  headers: string[],
  rightAlignedCols: Set<number>,
  centerAlignedCols: Set<number>
): void {
  const totalCols = headers.length;
  const lastColLetter = getColumnLetter(totalCols);

  // Row 1: Brand Title Banner
  const titleRow = ws.addRow([title]);
  titleRow.height = 34;
  ws.mergeCells(`A1:${lastColLetter}1`);
  const titleCell = titleRow.getCell(1);
  titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  // Row 2: Metadata Sub-banner
  const metaText = metaParts.filter(Boolean).join('   |   ');
  const metaRow = ws.addRow([metaText]);
  metaRow.height = 22;
  ws.mergeCells(`A2:${lastColLetter}2`);
  const metaCell = metaRow.getCell(1);
  metaCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF334155' } };
  metaCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFBEB' } };
  metaCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  metaCell.border = {
    bottom: { style: 'thin', color: { argb: 'FFFDE68A' } },
  };

  // Row 3: Spacer
  const spacerRow = ws.addRow([]);
  spacerRow.height = 8;

  // Row 4: Table Column Headers
  const headerRow = ws.addRow(headers);
  headerRow.height = 28;
  headerRow.eachCell((cell, colIdx) => {
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: rightAlignedCols.has(colIdx)
        ? 'right'
        : centerAlignedCols.has(colIdx)
        ? 'center'
        : 'left',
      wrapText: true,
    };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF334155' } },
      bottom: { style: 'medium', color: { argb: 'FFD97706' } },
      left: { style: 'thin', color: { argb: 'FF334155' } },
      right: { style: 'thin', color: { argb: 'FF334155' } },
    };
  });

  ws.views = [{ state: 'frozen', ySplit: 4 }];
  ws.autoFilter = `A4:${lastColLetter}4`;
}

function styleDataRow(
  row: ExcelJS.Row,
  isAlt: boolean,
  currencyCols: Set<number>,
  qtyCols: Set<number>,
  centerCols: Set<number>,
  wrapCols: Set<number>
): void {
  let maxLines = 1;
  row.eachCell({ includeEmpty: true }, (cell, colIdx) => {
    const valStr = cell.value != null ? String(cell.value) : '';
    if (wrapCols.has(colIdx) && valStr.length > 36) {
      maxLines = Math.max(maxLines, Math.ceil(valStr.length / 36));
    }

    cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: isAlt ? 'FFF8FAFC' : 'FFFFFFFF' },
    };
    cell.border = CELL_BORDERS;

    if (currencyCols.has(colIdx)) {
      cell.numFmt = CURRENCY_FMT;
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    } else if (qtyCols.has(colIdx)) {
      cell.numFmt = QTY_FMT;
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    } else if (centerCols.has(colIdx)) {
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    } else {
      cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: wrapCols.has(colIdx) };
    }
  });
  row.height = Math.min(90, Math.max(21, maxLines * 15));
}

function applyStatusBadgeStyle(cell: ExcelJS.Cell, statusText: string): void {
  const s = statusText.trim().toUpperCase();
  const palette: Record<string, { bg: string; fg: string }> = {
    APPROVED: { bg: 'FFDCFCE7', fg: 'FF166534' },
    DELIVERED: { bg: 'FFCCFBF1', fg: 'FF0F766E' },
    FINAL: { bg: 'FFDBEAFE', fg: 'FF1E40AF' },
    DRAFT: { bg: 'FFF1F5F9', fg: 'FF475569' },
    CANCELLED: { bg: 'FFFEE2E2', fg: 'FF991B1B' },
    VOID: { bg: 'FFFEE2E2', fg: 'FF991B1B' },
  };
  const colors = palette[s] || { bg: 'FFF1F5F9', fg: 'FF334155' };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.bg } };
  cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: colors.fg } };
  cell.alignment = { vertical: 'middle', horizontal: 'center' };
}

function styleTotalsRow(
  row: ExcelJS.Row,
  currencyCols: Set<number>,
  qtyCols: Set<number>,
  centerCols: Set<number>
): void {
  row.height = 25;
  row.eachCell({ includeEmpty: true }, (cell, colIdx) => {
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
    cell.border = TOTALS_BORDERS;
    if (currencyCols.has(colIdx)) {
      cell.numFmt = CURRENCY_FMT;
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    } else if (qtyCols.has(colIdx)) {
      cell.numFmt = QTY_FMT;
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    } else if (centerCols.has(colIdx)) {
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    } else {
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    }
  });
}

function setAutoColumnWidths(
  ws: ExcelJS.Worksheet,
  minWidths: number[],
  maxWidths: number[],
  skipRows = 3
): void {
  const widths = [...minWidths];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber <= skipRows) return;
    row.eachCell({ includeEmpty: false }, (cell, colIdx) => {
      const idx = colIdx - 1;
      if (idx < 0 || idx >= widths.length) return;
      const val = cell.value;
      if (val && typeof val === 'object' && 'formula' in val) return;
      const text = val != null ? String(val) : '';
      const longestLine = text.split('\n').reduce((m, l) => Math.max(m, l.length), 0);
      const padded = longestLine + 4;
      if (padded > widths[idx]) {
        widths[idx] = Math.min(maxWidths[idx] ?? 42, padded);
      }
    });
  });
  widths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });
}

function triggerWorkbookDownload(wb: ExcelJS.Workbook, filename: string): Promise<void> {
  return wb.xlsx.writeBuffer().then((buffer) => {
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });
}

function computeChallanFinancials(c: Challan) {
  const itemsList = c.items || [];
  const itemsSub = itemsList.reduce((s, it) => {
    if (it.amount != null && !isNaN(Number(it.amount))) return s + Number(it.amount);
    const q = Number(it.quantity) || 0;
    const r = Number(it.rate) || 0;
    const d =
      Number(it.discount_amount) ||
      (Number(it.discount_percent) > 0 ? round2((q * r * Number(it.discount_percent)) / 100) : 0);
    return s + Math.max(0, q * r - d);
  }, 0);

  const qty = round2(Number(c.total_quantity) || itemsList.reduce((s, it) => s + (Number(it.quantity) || 0), 0));
  const transport = round2(Number(c.transportation_charges) || 0);
  const loading = round2(Number(c.loading_charges) || 0);
  const rawGross = round2(itemsSub + transport + loading);
  const discount = round2(
    Number(c.discount_amount) ||
      (Number(c.discount_percent) > 0 ? round2((rawGross * Number(c.discount_percent)) / 100) : 0)
  );
  const subtotal = round2(
    c.subtotal_amount != null && Number(c.subtotal_amount) >= 0
      ? Number(c.subtotal_amount)
      : Math.max(0, rawGross - discount)
  );
  const cgst = round2(
    c.cgst_amount != null ? Number(c.cgst_amount) : c.apply_gst && subtotal > 0 ? round2(subtotal * 0.09) : 0
  );
  const sgst = round2(
    c.sgst_amount != null ? Number(c.sgst_amount) : c.apply_gst && subtotal > 0 ? round2(subtotal * 0.09) : 0
  );
  const addl = round2(
    c.additional_9_amount != null
      ? Number(c.additional_9_amount)
      : c.apply_additional_9 && subtotal > 0
      ? round2(subtotal * 0.09)
      : 0
  );
  const grandTotal = round2(
    c.total_amount != null && Number(c.total_amount) >= 0
      ? Number(c.total_amount)
      : subtotal + cgst + sgst + addl
  );
  const advancePaid = round2(Math.max(0, Number(c.advance_payment) || 0));
  const balanceDue = round2(Math.max(0, grandTotal - advancePaid));

  return { qty, rawGross, discount, subtotal, transport, loading, cgst, sgst, addl, grandTotal, advancePaid, balanceDue };
}

/**
 * Builds an executive multi-sheet ExcelJS Workbook for Monthly / Complete Sales Backup.
 */
export function buildMonthSalesWorkbook({
  challans,
  monthLabel = 'All Dates',
  profile,
}: Omit<ExportSalesExcelOptions, 'customFilename'>): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  const companyTitle = (profile?.legal_name || profile?.business_name || 'SHOWHOUSE CONCEPT & DESIGN LLP').toUpperCase();
  wb.creator = companyTitle;
  wb.created = new Date();

  const activeChallans = challans.filter((c) => c && !c.is_deleted && c.status !== 'void');
  const sortedChallans = sortChallansByNumber(activeChallans, 'asc');

  // ====================================================
  // SHEET 1: SALES SUMMARY
  // ====================================================
  const ws1 = wb.addWorksheet('Sales Summary', {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  const s1Headers = [
    'S.No.',
    'Challan No.',
    'PI No.',
    'Date',
    'Staff PO #',
    'Billed By',
    'Customer / Party',
    'Phone',
    'Site Name',
    'Delivery Address',
    'Items Summary',
    'Qty',
    'Gross Value (₹)',
    'Discount (₹)',
    'Taxable Value (₹)',
    'Transport (₹)',
    'Loading (₹)',
    'CGST 9% (₹)',
    'SGST 9% (₹)',
    'Addl 9% (₹)',
    'Grand Total (₹)',
    'Advance Paid (₹)',
    'Balance Due (₹)',
    'Status',
    'Delivery Date',
  ];

  const s1CenterCols = new Set([1, 2, 3, 4, 5, 8, 24, 25]);
  const s1QtyCols = new Set([12]);
  const s1CurrencyCols = new Set([13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
  const s1RightCols = new Set([...s1QtyCols, ...s1CurrencyCols]);
  const s1WrapCols = new Set([10, 11]);

  applyBannerAndHeaders(
    ws1,
    `${companyTitle} — OFFICIAL SALES & CHALLAN REGISTER`,
    [
      `Period: ${monthLabel}`,
      `Active Challans: ${sortedChallans.length}`,
      `Generated: ${formatDateIndian(new Date().toISOString())}`,
      `GSTIN: ${resolveCompanyGstin(profile)}`,
      profile?.address || 'Near Makhmali Talao, LBS Marg, Thane (W)',
    ],
    s1Headers,
    s1RightCols,
    s1CenterCols
  );

  let sumQty = 0;
  let sumGross = 0;
  let sumDiscount = 0;
  let sumSubtotal = 0;
  let sumTransport = 0;
  let sumLoading = 0;
  let sumCGST = 0;
  let sumSGST = 0;
  let sumAddl = 0;
  let sumGrandTotal = 0;
  let sumAdvance = 0;
  let sumBalance = 0;

  const partyMap = new Map<
    string,
    {
      name: string;
      phone: string;
      count: number;
      qty: number;
      taxable: number;
      tax: number;
      grandTotal: number;
      advance: number;
      balance: number;
    }
  >();

  const firstDataRow = 5;
  sortedChallans.forEach((c, idx) => {
    const itemsList = c.items || [];
    const itemsText = itemsList
      .map((it) => `${it.item_description} (${it.quantity} ${formatChallanQtyUnit(it.unit)})`)
      .join(', ');
    const fin = computeChallanFinancials(c);
    const statusUpper = (c.status || 'draft').toUpperCase();

    sumQty = round2(sumQty + fin.qty);
    sumGross = round2(sumGross + fin.rawGross);
    sumDiscount = round2(sumDiscount + fin.discount);
    sumSubtotal = round2(sumSubtotal + fin.subtotal);
    sumTransport = round2(sumTransport + fin.transport);
    sumLoading = round2(sumLoading + fin.loading);
    sumCGST = round2(sumCGST + fin.cgst);
    sumSGST = round2(sumSGST + fin.sgst);
    sumAddl = round2(sumAddl + fin.addl);
    sumGrandTotal = round2(sumGrandTotal + fin.grandTotal);
    sumAdvance = round2(sumAdvance + fin.advancePaid);
    sumBalance = round2(sumBalance + fin.balanceDue);

    const custKey = (c.customer_id || c.customer_name || 'Walk-in').trim().toLowerCase();
    const existingParty = partyMap.get(custKey) || {
      name: c.customer_name || 'Walk-in Customer',
      phone: c.customer_phone || '',
      count: 0,
      qty: 0,
      taxable: 0,
      tax: 0,
      grandTotal: 0,
      advance: 0,
      balance: 0,
    };
    existingParty.count += 1;
    existingParty.qty = round2(existingParty.qty + fin.qty);
    existingParty.taxable = round2(existingParty.taxable + fin.subtotal);
    existingParty.tax = round2(existingParty.tax + fin.cgst + fin.sgst + fin.addl);
    existingParty.grandTotal = round2(existingParty.grandTotal + fin.grandTotal);
    existingParty.advance = round2(existingParty.advance + fin.advancePaid);
    existingParty.balance = round2(existingParty.balance + fin.balanceDue);
    if (!existingParty.phone && c.customer_phone) existingParty.phone = c.customer_phone;
    partyMap.set(custKey, existingParty);

    const row = ws1.addRow([
      idx + 1,
      c.challan_number || '',
      c.pi_number || '',
      formatDateIndian(c.challan_date),
      c.reference_number || '',
      c.created_by || c.prepared_by || '',
      c.customer_name || 'Walk-in Customer',
      c.customer_phone || '',
      c.site_name || '',
      c.delivery_address || c.customer_address || '',
      itemsText,
      fin.qty,
      fin.rawGross,
      fin.discount,
      fin.subtotal,
      fin.transport,
      fin.loading,
      fin.cgst,
      fin.sgst,
      fin.addl,
      fin.grandTotal,
      fin.advancePaid,
      fin.balanceDue,
      statusUpper,
      c.delivered_at ? formatDateIndian(c.delivered_at) : '',
    ]);

    styleDataRow(row, idx % 2 === 1, s1CurrencyCols, s1QtyCols, s1CenterCols, s1WrapCols);
    applyStatusBadgeStyle(row.getCell(24), statusUpper);
  });

  const lastDataRow = firstDataRow + sortedChallans.length - 1;
  const sumFormula = (colNum: number, fallbackVal: number) => {
    if (sortedChallans.length === 0) return fallbackVal;
    const col = getColumnLetter(colNum);
    return { formula: `SUM(${col}${firstDataRow}:${col}${lastDataRow})`, result: fallbackVal };
  };

  const totalsRow1 = ws1.addRow([
    '',
    'TOTALS',
    '',
    '',
    '',
    '',
    `${sortedChallans.length} Challans`,
    '',
    '',
    '',
    '',
    sumFormula(12, sumQty),
    sumFormula(13, sumGross),
    sumFormula(14, sumDiscount),
    sumFormula(15, sumSubtotal),
    sumFormula(16, sumTransport),
    sumFormula(17, sumLoading),
    sumFormula(18, sumCGST),
    sumFormula(19, sumSGST),
    sumFormula(20, sumAddl),
    sumFormula(21, sumGrandTotal),
    sumFormula(22, sumAdvance),
    sumFormula(23, sumBalance),
    '',
    '',
  ]);
  styleTotalsRow(totalsRow1, s1CurrencyCols, s1QtyCols, s1CenterCols);

  // Executive KPI Summary Card
  ws1.addRow([]);
  const kpiHeader = ws1.addRow(['', 'EXECUTIVE FINANCIAL SUMMARY']);
  kpiHeader.height = 24;
  ws1.mergeCells(`B${kpiHeader.number}:G${kpiHeader.number}`);
  ws1.mergeCells(`H${kpiHeader.number}:I${kpiHeader.number}`);
  for (let c = 2; c <= 9; c++) {
    const cell = kpiHeader.getCell(c);
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    cell.alignment = { vertical: 'middle', horizontal: c >= 8 ? 'right' : 'left', indent: c === 2 ? 1 : 0 };
  }

  const totalTaxes = round2(sumCGST + sumSGST + sumAddl);
  const kpiRows: Array<{ label: string; value: number; fmt: string; bg: string; bold?: boolean }> = [
    { label: 'Total Active Challans / Invoices', value: sortedChallans.length, fmt: '#,##0', bg: 'FFF8FAFC' },
    { label: 'Total Material Quantity Dispatched', value: sumQty, fmt: QTY_FMT, bg: 'FFFFFFFF' },
    { label: 'Gross Sales Value (Before Discount)', value: sumGross, fmt: CURRENCY_FMT, bg: 'FFF8FAFC' },
    { label: 'Total Overall Discounts Applied', value: sumDiscount, fmt: CURRENCY_FMT, bg: 'FFFFFFFF' },
    { label: 'Net Taxable Sales Value', value: sumSubtotal, fmt: CURRENCY_FMT, bg: 'FFF8FAFC', bold: true },
    { label: 'Total Transport & Loading Charges', value: round2(sumTransport + sumLoading), fmt: CURRENCY_FMT, bg: 'FFFFFFFF' },
    { label: 'Total GST & Taxes (CGST + SGST + Addl 9%)', value: totalTaxes, fmt: CURRENCY_FMT, bg: 'FFF8FAFC' },
    { label: 'TOTAL INVOICE REVENUE (GRAND TOTAL)', value: sumGrandTotal, fmt: CURRENCY_FMT, bg: 'FFDCFCE7', bold: true },
    { label: 'Total Advance Paid on Challans', value: sumAdvance, fmt: CURRENCY_FMT, bg: 'FFFFFFFF' },
    { label: 'NET BALANCE AFTER CHALLAN ADVANCES', value: sumBalance, fmt: CURRENCY_FMT, bg: 'FFFEF3C7', bold: true },
  ];

  kpiRows.forEach((kr) => {
    const r = ws1.addRow(['', kr.label, '', '', '', '', '', kr.value]);
    r.height = 22;
    ws1.mergeCells(`B${r.number}:G${r.number}`);
    ws1.mergeCells(`H${r.number}:I${r.number}`);
    for (let col = 2; col <= 9; col++) {
      const cell = r.getCell(col);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: kr.bg } };
      cell.border = CELL_BORDERS;
      cell.font = {
        name: 'Calibri',
        size: 10,
        bold: Boolean(kr.bold),
        color: { argb: 'FF0F172A' },
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: col >= 8 ? 'right' : 'left',
        indent: col === 2 ? 1 : 0,
      };
    }
    r.getCell(8).numFmt = kr.fmt;
  });

  setAutoColumnWidths(
    ws1,
    [7, 14, 17, 13, 13, 13, 22, 14, 15, 24, 34, 10, 15, 14, 16, 14, 13, 14, 14, 13, 16, 15, 15, 13, 13],
    [8, 18, 20, 14, 15, 16, 30, 16, 22, 34, 46, 13, 18, 16, 19, 16, 15, 16, 16, 15, 19, 18, 18, 15, 14]
  );

  // ====================================================
  // SHEET 2: ITEMIZED ITEMS
  // ====================================================
  const ws2 = wb.addWorksheet('Itemized Items', {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  const s2Headers = [
    'S.No.',
    'Challan No.',
    'Date',
    'Customer / Party',
    'Site',
    'Item Description',
    'Brand / Company',
    'Item Code / Shade',
    'Size / Specs',
    'Qty',
    'Unit',
    'Rate (₹)',
    'Discount (₹)',
    'Amount (₹)',
    'Billed By',
  ];

  const s2CenterCols = new Set([1, 2, 3, 8, 11]);
  const s2QtyCols = new Set([10]);
  const s2CurrencyCols = new Set([12, 13, 14]);
  const s2RightCols = new Set([...s2QtyCols, ...s2CurrencyCols]);
  const s2WrapCols = new Set([6, 9]);

  applyBannerAndHeaders(
    ws2,
    `${companyTitle} — ITEMIZED MATERIALS DISPATCHED`,
    [`Period: ${monthLabel}`, `Invoices Included: ${sortedChallans.length}`, `Generated: ${formatDateIndian(new Date().toISOString())}`],
    s2Headers,
    s2RightCols,
    s2CenterCols
  );

  let itemSerial = 1;
  let itemSumQty = 0;
  let itemSumDiscount = 0;
  let itemSumAmount = 0;

  sortedChallans.forEach((c) => {
    const items = c.items || [];
    items.forEach((it) => {
      const q = round2(Number(it.quantity) || 0);
      const rate = round2(Number(it.rate) || 0);
      const disc = round2(
        Number(it.discount_amount) ||
          (Number(it.discount_percent) > 0 ? round2((q * rate * Number(it.discount_percent)) / 100) : 0)
      );
      const amt = round2(
        it.amount != null && !isNaN(Number(it.amount))
          ? Number(it.amount)
          : Math.max(0, q * rate - disc)
      );
      const rawCode = it.code || it.item_code || (it.product_id && !/^(prod_|p_|it_)/i.test(it.product_id) ? it.product_id : '') || '';

      itemSumQty = round2(itemSumQty + q);
      itemSumDiscount = round2(itemSumDiscount + disc);
      itemSumAmount = round2(itemSumAmount + amt);

      const row = ws2.addRow([
        itemSerial,
        c.challan_number || '',
        formatDateIndian(c.challan_date),
        c.customer_name || '',
        c.site_name || '',
        it.item_description || '',
        it.brand || '',
        rawCode,
        it.size || '',
        q,
        formatChallanQtyUnit(it.unit),
        rate > 0 ? rate : 0,
        disc,
        amt,
        c.created_by || c.prepared_by || '',
      ]);
      styleDataRow(row, itemSerial % 2 === 0, s2CurrencyCols, s2QtyCols, s2CenterCols, s2WrapCols);
      itemSerial++;
    });
  });

  const itemCount = itemSerial - 1;
  const s2LastRow = 4 + itemCount;
  const s2Formula = (colNum: number, fallbackVal: number) => {
    if (itemCount === 0) return fallbackVal;
    const col = getColumnLetter(colNum);
    return { formula: `SUM(${col}5:${col}${s2LastRow})`, result: fallbackVal };
  };
  const totalsRow2 = ws2.addRow([
    '',
    'TOTALS',
    '',
    `${itemCount} Line Items`,
    '',
    '',
    '',
    '',
    '',
    s2Formula(10, itemSumQty),
    '',
    '',
    s2Formula(13, itemSumDiscount),
    s2Formula(14, itemSumAmount),
    '',
  ]);
  styleTotalsRow(totalsRow2, s2CurrencyCols, s2QtyCols, s2CenterCols);

  setAutoColumnWidths(
    ws2,
    [7, 14, 13, 22, 15, 30, 16, 16, 15, 10, 12, 14, 13, 15, 13],
    [8, 18, 14, 30, 22, 42, 22, 22, 22, 13, 14, 16, 15, 18, 16]
  );

  // ====================================================
  // SHEET 3: PARTY-WISE SUMMARY
  // ====================================================
  const ws3 = wb.addWorksheet('Party-Wise Summary', {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  const s3Headers = [
    'S.No.',
    'Customer / Party',
    'Phone',
    'Challans',
    'Total Qty',
    'Taxable Sales (₹)',
    'Total GST / Taxes (₹)',
    'Grand Total (₹)',
    'Advance Paid (₹)',
    'Balance Due (₹)',
  ];
  const s3CenterCols = new Set([1, 3, 4]);
  const s3QtyCols = new Set([5]);
  const s3CurrencyCols = new Set([6, 7, 8, 9, 10]);
  const s3RightCols = new Set([4, ...s3QtyCols, ...s3CurrencyCols]);

  const partiesSorted = Array.from(partyMap.values()).sort((a, b) => b.grandTotal - a.grandTotal);
  applyBannerAndHeaders(
    ws3,
    `${companyTitle} — PARTY-WISE SALES SUMMARY`,
    [`Period: ${monthLabel}`, `Active Parties: ${partiesSorted.length}`, `Generated: ${formatDateIndian(new Date().toISOString())}`],
    s3Headers,
    s3RightCols,
    s3CenterCols
  );

  partiesSorted.forEach((p, idx) => {
    const row = ws3.addRow([
      idx + 1,
      p.name,
      p.phone || '',
      p.count,
      p.qty,
      p.taxable,
      p.tax,
      p.grandTotal,
      p.advance,
      p.balance,
    ]);
    styleDataRow(row, idx % 2 === 1, s3CurrencyCols, s3QtyCols, s3CenterCols, new Set());
    row.getCell(4).numFmt = '#,##0';
  });

  const s3LastRow = 4 + partiesSorted.length;
  const s3Formula = (colNum: number, fallbackVal: number) => {
    if (partiesSorted.length === 0) return fallbackVal;
    const col = getColumnLetter(colNum);
    return { formula: `SUM(${col}5:${col}${s3LastRow})`, result: fallbackVal };
  };
  const totalsRow3 = ws3.addRow([
    '',
    'TOTALS',
    '',
    s3Formula(4, sortedChallans.length),
    s3Formula(5, sumQty),
    s3Formula(6, sumSubtotal),
    s3Formula(7, totalTaxes),
    s3Formula(8, sumGrandTotal),
    s3Formula(9, sumAdvance),
    s3Formula(10, sumBalance),
  ]);
  styleTotalsRow(totalsRow3, s3CurrencyCols, s3QtyCols, s3CenterCols);
  totalsRow3.getCell(4).numFmt = '#,##0';

  setAutoColumnWidths(
    ws3,
    [7, 26, 15, 11, 12, 18, 18, 18, 17, 17],
    [8, 36, 18, 13, 14, 22, 22, 22, 20, 20]
  );

  return wb;
}

export function exportMonthSalesToExcel({
  challans,
  monthLabel = 'All Dates',
  profile,
  customFilename,
}: ExportSalesExcelOptions): Promise<void> {
  const wb = buildMonthSalesWorkbook({ challans, monthLabel, profile });
  const cleanMonth = (monthLabel || 'Sales')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'Sales';
  const filename = customFilename || `Showhouse_Sales_${cleanMonth}.xlsx`;
  return triggerWorkbookDownload(wb, filename);
}

/**
 * Builds an executive ExcelJS Workbook for a Party Ledger Statement.
 */
export function buildCustomerLedgerWorkbook(opts: ExportLedgerExcelOptions): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SHOWHOUSE DECOR STUDIO';
  wb.created = new Date();

  const ws = wb.addWorksheet('Party Ledger', {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  const headers = [
    'S.No.',
    'Date',
    'Particulars',
    'Site / Project',
    'Voucher / Ref No.',
    'Debit (₹)',
    'Credit (₹)',
    'Balance (₹)',
  ];
  const centerCols = new Set([1, 2, 5]);
  const currencyCols = new Set([6, 7, 8]);
  const rightCols = new Set(currencyCols);
  const wrapCols = new Set([3]);

  applyBannerAndHeaders(
    ws,
    'SHOWHOUSE DECOR STUDIO — OFFICIAL PARTY STATEMENT OF ACCOUNT',
    [
      `Party: ${opts.customerName}`,
      `Period: ${opts.dateRangeLabel || 'All Transactions'}`,
      `Generated: ${formatDateIndian(new Date().toISOString())}`,
    ],
    headers,
    rightCols,
    centerCols
  );

  // Opening Balance row
  const ob = round2(opts.openingBalance);
  const obRow = ws.addRow([
    1,
    '',
    'Opening Balance b/f',
    '',
    '—',
    ob > 0 ? ob : 0,
    ob < 0 ? Math.abs(ob) : 0,
    ob,
  ]);
  styleDataRow(obRow, false, currencyCols, new Set(), centerCols, wrapCols);
  obRow.getCell(3).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } };

  opts.entries.forEach((entry, idx) => {
    const dr = round2(Number(entry.debit) || 0);
    const cr = round2(Number(entry.credit) || 0);
    const bal = round2(Number(entry.running_balance) || 0);
    const row = ws.addRow([
      idx + 2,
      formatDateIndian(entry.date),
      entry.particulars,
      entry.site_name || 'General',
      entry.reference || '',
      dr > 0 ? dr : 0,
      cr > 0 ? cr : 0,
      bal,
    ]);
    styleDataRow(row, idx % 2 === 0, currencyCols, new Set(), centerCols, wrapCols);

    const partLower = (entry.particulars || '').toLowerCase();
    if (partLower.includes('goods return')) {
      row.getCell(3).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFB91C1C' } };
      row.getCell(7).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFB91C1C' } };
    } else if (partLower.includes('advance payment')) {
      row.getCell(3).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF047857' } };
      row.getCell(7).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF047857' } };
    }
  });

  const lastRow = 5 + opts.entries.length;
  const drCol = getColumnLetter(6);
  const crCol = getColumnLetter(7);

  const totalsRow = ws.addRow([
    '',
    '',
    'SUBTOTAL (DEBIT / CREDIT)',
    '',
    '',
    { formula: `SUM(${drCol}5:${drCol}${lastRow})`, result: round2(opts.totalDebit) },
    { formula: `SUM(${crCol}5:${crCol}${lastRow})`, result: round2(opts.totalCredit) },
    round2(opts.closingBalance),
  ]);
  styleTotalsRow(totalsRow, currencyCols, new Set(), centerCols);

  const cb = round2(opts.closingBalance);
  const closingRow = ws.addRow([
    '',
    '',
    cb > 0.01 ? 'CLOSING BALANCE RECEIVABLE' : cb < -0.01 ? 'CLOSING ADVANCE BALANCE (CR)' : 'ACCOUNT SETTLED / PAID IN FULL',
    '',
    '',
    '',
    '',
    cb,
  ]);
  closingRow.height = 25;
  closingRow.eachCell({ includeEmpty: true }, (cell, colIdx) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: cb > 0.01 ? 'FFFEF3C7' : 'FFDCFCE7' },
    };
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
    cell.border = TOTALS_BORDERS;
    if (colIdx === 8) {
      cell.numFmt = CURRENCY_FMT;
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    } else {
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    }
  });

  setAutoColumnWidths(ws, [7, 13, 38, 18, 18, 16, 16, 18], [8, 14, 52, 26, 22, 20, 20, 22]);
  return wb;
}

export function exportCustomerLedgerToExcel(opts: ExportLedgerExcelOptions): Promise<void> {
  const wb = buildCustomerLedgerWorkbook(opts);
  const safeName = opts.customerName.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Party';
  const filename = opts.customFilename || `Ledger_${safeName}_${new Date().toISOString().substring(0, 10)}.xlsx`;
  return triggerWorkbookDownload(wb, filename);
}

/**
 * Builds an executive multi-sheet ExcelJS Workbook containing:
 *  Sheet 1: Parties Ledger Summary (Opening, Debit, Credit, Closing Balance per Party)
 *  Sheet 2: All Ledger Entries (Complete transaction-level ledger rows across all parties)
 */
export function buildAllPartiesLedgerWorkbook(opts: ExportAllPartiesLedgerExcelOptions): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SHOWHOUSE DECOR STUDIO';
  wb.created = new Date();

  const sortedParties = [...(opts.parties || [])].sort((a, b) =>
    (a.business_name || a.name || '').localeCompare(b.business_name || b.name || '', 'en', { sensitivity: 'base' })
  );

  // ================================================================
  // SHEET 1: Parties Ledger Summary
  // ================================================================
  const wsSummary = wb.addWorksheet('Parties Ledger Summary', {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  const summaryHeaders = [
    'S.No.',
    'Party / Business Name',
    'Contact Person',
    'Phone',
    'Type',
    'Sites',
    'Opening Balance (₹)',
    'Total Debit (₹)',
    'Total Credit (₹)',
    'Closing Balance (₹)',
    'Status',
    'Last Activity',
  ];
  const sCenterCols = new Set([1, 5, 11, 12]);
  const sCurrencyCols = new Set([7, 8, 9, 10]);
  const sRightCols = new Set(sCurrencyCols);
  const sWrapCols = new Set([2, 6]);

  applyBannerAndHeaders(
    wsSummary,
    'SHOWHOUSE DECOR STUDIO — ALL PARTIES LEDGER SUMMARY & AUDIT',
    [
      `Period: ${opts.dateRangeLabel || 'All Transactions'}`,
      `Total Parties: ${sortedParties.length}`,
      `Total Receivable: ₹${round2(opts.summary.totalReceivable).toLocaleString('en-IN')}`,
      `Generated: ${formatDateIndian(new Date().toISOString())}`,
    ],
    summaryHeaders,
    sRightCols,
    sCenterCols
  );

  let sumOpening = 0;
  let sumDebit = 0;
  let sumCredit = 0;
  let sumClosing = 0;

  sortedParties.forEach((p, idx) => {
    const ob = round2(p.opening_balance);
    const dr = round2(p.total_debit);
    const cr = round2(p.total_credit);
    const cb = round2(p.closing_balance);
    sumOpening += ob;
    sumDebit += dr;
    sumCredit += cr;
    sumClosing += cb;

    const statusText = cb > 0.01 ? 'Receivable' : cb < -0.01 ? 'Advance (Cr)' : 'Settled';
    const row = wsSummary.addRow([
      idx + 1,
      p.business_name || p.name || 'Party',
      p.contact_person || '',
      p.phone || '',
      p.is_architect ? 'Architect' : 'Client',
      Array.isArray(p.sites) && p.sites.length > 0 ? p.sites.join(', ') : 'General',
      ob,
      dr,
      cr,
      cb,
      statusText,
      p.last_activity_date ? formatDateIndian(p.last_activity_date) : '—',
    ]);
    styleDataRow(row, idx % 2 === 1, sCurrencyCols, new Set(), sCenterCols, sWrapCols);
    row.getCell(2).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
    const statusCell = row.getCell(11);
    if (cb > 0.01) {
      statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
      statusCell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF92400E' } };
    } else if (cb < -0.01) {
      statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDBEAFE' } };
      statusCell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF1E40AF' } };
    } else {
      statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
      statusCell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF166534' } };
    }
  });

  const sDataStart = 5;
  const sDataEnd = 4 + sortedParties.length;
  const sTotalsRow = wsSummary.addRow([
    '',
    'GRAND TOTALS',
    '',
    '',
    '',
    `${sortedParties.length} Parties`,
    sDataEnd >= sDataStart
      ? { formula: `SUM(G${sDataStart}:G${sDataEnd})`, result: round2(sumOpening) }
      : round2(sumOpening),
    sDataEnd >= sDataStart
      ? { formula: `SUM(H${sDataStart}:H${sDataEnd})`, result: round2(sumDebit) }
      : round2(sumDebit),
    sDataEnd >= sDataStart
      ? { formula: `SUM(I${sDataStart}:I${sDataEnd})`, result: round2(sumCredit) }
      : round2(sumCredit),
    sDataEnd >= sDataStart
      ? { formula: `SUM(J${sDataStart}:J${sDataEnd})`, result: round2(sumClosing) }
      : round2(sumClosing),
    '',
    '',
  ]);
  styleTotalsRow(sTotalsRow, sCurrencyCols, new Set(), sCenterCols);

  setAutoColumnWidths(
    wsSummary,
    [7, 24, 18, 14, 11, 20, 16, 16, 16, 16, 14, 14],
    [8, 36, 26, 20, 14, 34, 20, 20, 20, 20, 16, 16]
  );

  // ================================================================
  // SHEET 2: All Ledger Entries (Complete Transactions Data)
  // ================================================================
  const wsEntries = wb.addWorksheet('All Ledger Entries', {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  const entryHeaders = [
    'S.No.',
    'Party / Business Name',
    'Date',
    'Particulars',
    'Site / Project',
    'Voucher / Ref No.',
    'Entry Type',
    'Debit (₹)',
    'Credit (₹)',
    'Running Balance (₹)',
  ];
  const eCenterCols = new Set([1, 3, 6, 7]);
  const eCurrencyCols = new Set([8, 9, 10]);
  const eRightCols = new Set(eCurrencyCols);
  const eWrapCols = new Set([2, 4, 5]);

  let totalEntryRows = 0;
  let totalEntriesDebit = 0;
  let totalEntriesCredit = 0;

  const flatRows: Array<Array<string | number>> = [];
  sortedParties.forEach((p) => {
    const pName = p.business_name || p.name || 'Party';
    const ob = round2(p.opening_balance);
    const entries = Array.isArray(p.entries) ? p.entries : [];

    if (ob !== 0) {
      const obDr = ob > 0 ? ob : 0;
      const obCr = ob < 0 ? Math.abs(ob) : 0;
      totalEntriesDebit += obDr;
      totalEntriesCredit += obCr;
      flatRows.push([
        flatRows.length + 1,
        pName,
        '—',
        'Opening Balance b/f',
        'General',
        '—',
        'Opening',
        obDr,
        obCr,
        ob,
      ]);
    }

    entries.forEach((entry) => {
      const dr = round2(Number(entry.debit) || 0);
      const cr = round2(Number(entry.credit) || 0);
      const bal = round2(Number(entry.running_balance) || 0);
      totalEntriesDebit += dr;
      totalEntriesCredit += cr;
      const rawType = entry.source_type || entry.voucher_type || (dr > 0 ? 'Challan' : 'Receipt');
      const labelType = String(rawType).replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
      flatRows.push([
        flatRows.length + 1,
        pName,
        entry.date ? formatDateIndian(entry.date) : '—',
        entry.particulars || '',
        entry.site_name || 'General',
        entry.reference || '—',
        labelType,
        dr,
        cr,
        bal,
      ]);
    });
  });
  totalEntryRows = flatRows.length;

  applyBannerAndHeaders(
    wsEntries,
    'SHOWHOUSE DECOR STUDIO — COMPLETE PARTY LEDGER TRANSACTIONS',
    [
      `Period: ${opts.dateRangeLabel || 'All Transactions'}`,
      `Total Transactions: ${totalEntryRows}`,
      `Generated: ${formatDateIndian(new Date().toISOString())}`,
    ],
    entryHeaders,
    eRightCols,
    eCenterCols
  );

  flatRows.forEach((rowVals, idx) => {
    const row = wsEntries.addRow(rowVals);
    styleDataRow(row, idx % 2 === 1, eCurrencyCols, new Set(), eCenterCols, eWrapCols);
    const partLower = String(rowVals[3] || '').toLowerCase();
    if (partLower.includes('goods return')) {
      row.getCell(4).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFB91C1C' } };
      row.getCell(9).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFB91C1C' } };
    } else if (partLower.includes('advance payment') || String(rowVals[6]).toLowerCase() === 'receipt') {
      row.getCell(4).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF047857' } };
      row.getCell(9).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF047857' } };
    }
  });

  const eDataStart = 5;
  const eDataEnd = 4 + totalEntryRows;
  const eTotalsRow = wsEntries.addRow([
    '',
    'TOTAL LEDGER TRANSACTIONS',
    '',
    `${totalEntryRows} Entries`,
    '',
    '',
    '',
    eDataEnd >= eDataStart
      ? { formula: `SUM(H${eDataStart}:H${eDataEnd})`, result: round2(totalEntriesDebit) }
      : round2(totalEntriesDebit),
    eDataEnd >= eDataStart
      ? { formula: `SUM(I${eDataStart}:I${eDataEnd})`, result: round2(totalEntriesCredit) }
      : round2(totalEntriesCredit),
    round2(sumClosing),
  ]);
  styleTotalsRow(eTotalsRow, eCurrencyCols, new Set(), eCenterCols);

  setAutoColumnWidths(
    wsEntries,
    [7, 24, 13, 38, 18, 18, 14, 16, 16, 18],
    [8, 34, 15, 52, 26, 22, 18, 20, 20, 22]
  );

  return wb;
}

export function exportAllPartiesLedgerToExcel(opts: ExportAllPartiesLedgerExcelOptions): Promise<void> {
  const wb = buildAllPartiesLedgerWorkbook(opts);
  const cleanLabel = (opts.dateRangeLabel || 'All_Parties')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'All_Parties';
  const filename =
    opts.customFilename ||
    `Showhouse_Ledger_${cleanLabel}_${new Date().toISOString().substring(0, 10)}.xlsx`;
  return triggerWorkbookDownload(wb, filename);
}
