import { format, parse, isValid } from 'date-fns';

/**
 * Format a date string to DD/MM/YYYY (Indian format)
 */
export function formatDateIndian(dateStr: string): string {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (!isValid(date)) return dateStr;
  return format(date, 'dd/MM/yyyy');
}

export function formatDate(dateStr: string | null | undefined): string {
  if (!dateStr) return '—';
  return formatDateIndian(dateStr);
}

/**
 * Format a date for display with time
 */
export function formatDateTimeIndian(dateStr: string): string {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (!isValid(date)) return dateStr;
  return format(date, 'dd/MM/yyyy, hh:mm a');
}

/**
 * Get today's date in YYYY-MM-DD format (IST timezone) for input fields & stats
 */
export function getTodayISO(): string {
  const now = new Date();
  const istOffsetMs = (5 * 60 + 30) * 60 * 1000;
  const istNow = new Date(now.getTime() + now.getTimezoneOffset() * 60000 + istOffsetMs);
  return `${istNow.getFullYear()}-${String(istNow.getMonth() + 1).padStart(2, '0')}-${String(istNow.getDate()).padStart(2, '0')}`;
}

/**
 * Format INR currency
 */
export function formatINR(amount: number | null | undefined): string {
  if (amount == null || amount === 0) return '';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function formatCurrency(amount: number | null | undefined): string {
  if (amount == null || isNaN(Number(amount))) return '₹0';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(Number(amount));
}

/**
 * Format Indian phone number
 */
export function formatPhone(phone: string): string {
  if (!phone) return '';
  const cleaned = phone.replace(/\D/g, '');
  if (cleaned.length === 10) {
    return `+91 ${cleaned.slice(0, 5)} ${cleaned.slice(5)}`;
  }
  if (cleaned.length === 12 && cleaned.startsWith('91')) {
    return `+91 ${cleaned.slice(2, 7)} ${cleaned.slice(7)}`;
  }
  return phone;
}

/**
 * Get phone number for WhatsApp (without + prefix, with country code)
 */
export function getWhatsAppNumber(phone: string): string {
  if (!phone) return '';
  let digits = phone.replace(/\D/g, '');
  if (digits.startsWith('0')) digits = digits.slice(1);
  if (digits.startsWith('91') && digits.length === 12) return digits;
  if (digits.length === 10) return `91${digits}`;
  if (digits.startsWith('910') && digits.length === 13) return `91${digits.slice(3)}`;
  return digits;
}

/**
 * Generate a financial year string (e.g. 2026-27)
 */
export function getFinancialYear(date: Date = new Date(), startMonth: number = 4): string {
  const year = date.getFullYear();
  const month = date.getMonth() + 1; // 1-indexed
  const fyStartYear = month >= startMonth ? year : year - 1;
  const fyEndYear = fyStartYear + 1;
  return `${fyStartYear}-${String(fyEndYear).slice(2)}`;
}

/**
 * Generate monthly challan number in format: [PREFIX][MM]/[001]
 * e.g., SH/11/001, SH/12/001
 */
export function generateChallanNumber(
  prefix: string = 'SH/',
  dateOrFy: string | Date = new Date(),
  sequenceNumber: number = 1
): string {
  const cleanPrefix = (prefix || 'SH/').endsWith('/') ? (prefix || 'SH/') : `${prefix}/`;
  let monthPadded = String(new Date().getMonth() + 1).padStart(2, '0');

  if (dateOrFy instanceof Date) {
    monthPadded = String(dateOrFy.getMonth() + 1).padStart(2, '0');
  } else if (typeof dateOrFy === 'string' && dateOrFy.includes('-')) {
    const d = new Date(dateOrFy);
    if (!isNaN(d.getTime())) {
      monthPadded = String(d.getMonth() + 1).padStart(2, '0');
    }
  }

  const paddedSeq = String(sequenceNumber).padStart(3, '0');
  return `${cleanPrefix}${monthPadded}/${paddedSeq}`;
}

/**
 * Debounce function
 */
export function debounce<T extends (...args: unknown[]) => unknown>(
  fn: T,
  delay: number
): (...args: Parameters<T>) => void {
  let timeoutId: ReturnType<typeof setTimeout>;
  return (...args: Parameters<T>) => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), delay);
  };
}

/**
 * Generate a UUID (browser-safe)
 */
export function generateId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Truncate text
 */
export function truncate(str: string, length: number): string {
  if (!str) return '';
  return str.length > length ? str.slice(0, length) + '...' : str;
}

/**
 * Validate Indian phone number
 */
export function isValidIndianPhone(phone: string): boolean {
  const cleaned = phone.replace(/\D/g, '');
  if (cleaned.length === 10) return /^[6-9]\d{9}$/.test(cleaned);
  if (cleaned.length === 12 && cleaned.startsWith('91')) {
    return /^91[6-9]\d{9}$/.test(cleaned);
  }
  return false;
}

/**
 * Validate GSTIN
 */
export function isValidGSTIN(gstin: string): boolean {
  if (!gstin) return true; // Optional field
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(gstin.toUpperCase());
}

/**
 * Classname helper
 */
export function cn(...classes: (string | boolean | undefined | null)[]): string {
  return classes.filter(Boolean).join(' ');
}

/**
 * Convert number to Indian currency words
 */
export function amountToWords(num: number): string {
  if (!num || isNaN(num)) return 'Zero Rupees Only';

  const a = [
    '',
    'One ',
    'Two ',
    'Three ',
    'Four ',
    'Five ',
    'Six ',
    'Seven ',
    'Eight ',
    'Nine ',
    'Ten ',
    'Eleven ',
    'Twelve ',
    'Thirteen ',
    'Fourteen ',
    'Fifteen ',
    'Sixteen ',
    'Seventeen ',
    'Eighteen ',
    'Nineteen ',
  ];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const n = Math.floor(num);
  if (n === 0) return 'Zero Rupees Only';

  function convert(val: number): string {
    if (val === 0) return '';
    if (val < 20) return a[val];
    if (val < 100) return b[Math.floor(val / 10)] + ' ' + a[val % 10];
    if (val < 1000) return a[Math.floor(val / 100)] + 'Hundred ' + convert(val % 100);
    if (val < 100000) return convert(Math.floor(val / 1000)) + 'Thousand ' + convert(val % 1000);
    if (val < 10000000) return convert(Math.floor(val / 100000)) + 'Lakh ' + convert(val % 100000);
    return convert(Math.floor(val / 10000000)) + 'Crore ' + convert(val % 10000000);
  }

  const integerPart = Math.floor(num);
  const words = convert(integerPart).trim();
  return `${words} Rupees Only`;
}

/**
 * Normalizes ledger entry particulars according to standard Tally ERP conventions:
 * - Sales / Receivables (Debit): "To ..." (e.g. "To SALE GST 18%", "To PVC Panel")
 * - Receipts / Payments (Credit): "By ..." (e.g. "By Cash", "By HDFC BANK", "By UPI")
 * Prevents and cleans corrupted prefixes like "To By Cash" or "By To Sale".
 */
export function cleanTallyParticulars(text: string | null | undefined, isDebit: boolean): string {
  let clean = (text || '').trim();
  // Strip any combination of "To", "By", "To By", "By To" from start (case-insensitive)
  clean = clean.replace(/^(to\s+by\s+|by\s+to\s+|to\s+|by\s+)+/i, '').trim();
  if (!clean) {
    return isDebit ? 'To SALE GST 18%' : 'By Cash';
  }
  return isDebit ? `To ${clean}` : `By ${clean}`;
}

export const STANDARD_ROOM_OPTIONS = [
  'Living Room',
  'Master Bedroom',
  'Bed Room 1',
  'Bed Room 2',
  'Kids Room',
  'Parents Room',
  'Guest Bedroom',
  'Kitchen',
  'Dining Area',
  'Office / Study',
  'Balcony',
  'Common / Inner',
  'Safety Door',
  'Ceiling',
  'Passage / Lobby',
  'Pooja Room',
  'Bathroom',
  'General',
] as const;

const KNOWN_INTERNAL_SUPPLIERS = [
  'SHIV\\s*SHAKTI',
  'SHARNAM',
  'ZURICH',
  'ROYAL\\s*OAK',
  'CENTURY',
  'GREENLAM',
  'MERINO',
  'ROYALE\\s*TOUCHE',
  'SUNDEK',
];

const ROOM_REGEX = /\b(?:LIVING(?:\s*ROOM)?|BED(?:ROOM)?|MASTER(?:\s*BEDROOM)?|KITCHEN|BATH(?:ROOM)?|BALCONY|DINING|FOYER|LOBBY|PASSAGE|COMMON(?:\s*INNER)?|PARENTS?(?:\s*ROOM)?|GUEST(?:\s*ROOM)?|KIDS?(?:\s*ROOM)?|STUDY|POOJA|DRESS(?:ING)?|SAFETY\s*DOOR|CEILING|TV\s*UNIT)\b/i;

function isNonRoomBracketTag(tag: string): boolean {
  const clean = (tag || '').trim();
  if (!clean) return true;
  if (/^(?:disc|discount|qty|unit)\b[:\s]/i.test(clean)) return true;
  if (/^(?:genral|challan\s+selection)$/i.test(clean)) return true;
  if (/^[\d\s*xX×./-]+$/.test(clean)) return true;
  return KNOWN_INTERNAL_SUPPLIERS.some((sup) => new RegExp(`^${sup}$`, 'i').test(clean));
}

/**
 * Extracts a room/area tag from a line item description (e.g. "[ LIVING ROOM ] ...").
 */
export function extractRoomTagFromDescription(rawDesc?: string | null): string {
  const text = (rawDesc || '').trim();
  if (!text) return '';
  const lead = text.match(/^\s*\[\s*([^\]]+?)\s*\]/);
  if (lead && !isNonRoomBracketTag(lead[1])) {
    return lead[1].trim();
  }
  const trail = text.match(/\[\s*([^\]]+?)\s*\]\s*$/);
  if (trail && !isNonRoomBracketTag(trail[1]) && ROOM_REGEX.test(trail[1])) {
    return trail[1].trim();
  }
  return '';
}

export const NO_ROOM_VALUE = '__NONE__';

function isRoomNameString(val?: string | null): boolean {
  const s = (val || '').trim();
  if (!s) return false;
  if (ROOM_REGEX.test(s)) return true;
  if (/^(?:general|genral|challan\s+selection)$/i.test(s)) return true;
  return STANDARD_ROOM_OPTIONS.some((opt) => opt.toLowerCase() === s.toLowerCase());
}

/**
 * Resolves the UI <select> value for an item's room/area selector.
 */
export function resolveRoomSelectValue(item: {
  item_description?: string | null;
  room?: string | null;
}): string {
  if (item.room === NO_ROOM_VALUE || item.room === 'NONE') return NO_ROOM_VALUE;
  const r = extractRoomTagFromDescription(item.item_description) || (item.room || '').trim();
  if (!r) return '';
  const stdMatch = STANDARD_ROOM_OPTIONS.find((opt) => opt.toLowerCase() === r.toLowerCase());
  return stdMatch || '__current_custom__';
}

/**
 * Computes updated description, room, and sanitized colour_finish when the user changes
 * the room dropdown to a specific room, General, or No Room (Plain).
 */
export function applyRoomSelectionToItem(
  item: {
    item_description?: string | null;
    colour_finish?: string | null;
    room?: string | null;
  },
  selectedValue: string
): { item_description: string; room: string; colour_finish: string } {
  const prevDesc = item.item_description || '';
  const prevTag = extractRoomTagFromDescription(prevDesc);
  const nextDesc =
    selectedValue === NO_ROOM_VALUE
      ? setDescriptionRoomPrefix(prevDesc, '')
      : setDescriptionRoomPrefix(prevDesc, selectedValue);

  let nextFinish = (item.colour_finish || '').trim();
  if (
    nextFinish &&
    (isRoomNameString(nextFinish) ||
      (prevTag && nextFinish.toLowerCase() === prevTag.toLowerCase()) ||
      (item.room && nextFinish.toLowerCase() === String(item.room).trim().toLowerCase()))
  ) {
    nextFinish = '';
  }

  return {
    item_description: nextDesc,
    room: selectedValue,
    colour_finish: nextFinish,
  };
}

/**
 * Sets or replaces the leading [ ROOM ] prefix on an item description.
 */
export function setDescriptionRoomPrefix(rawDesc: string, room?: string | null): string {
  let clean = (rawDesc || '').trim();
  while (/^\s*\[\s*([^\]]+?)\s*\]\s*/.test(clean)) {
    const m = clean.match(/^\s*\[\s*([^\]]+?)\s*\]\s*/);
    if (!m || isNonRoomBracketTag(m[1])) break;
    clean = clean.slice(m[0].length).trim();
  }
  const r = (room || '').trim();
  if (!r || r === NO_ROOM_VALUE || r === 'NONE' || /^(?:genral|challan\s+selection)$/i.test(r)) {
    return clean;
  }
  return clean ? `[ ${r.toUpperCase()} ] ${clean}` : `[ ${r.toUpperCase()} ] `;
}

/**
 * Strips internal supplier / vendor / company names from challan line item descriptions
 * (e.g. "[ SHIV SHAKTI ]", "[ SHARNAM ]", "[ ZURICH ]", "(SHIV SHAKTI)")
 * while preserving valid room names, discounts, and item specifications.
 */
export function cleanChallanItemDescription(rawDesc?: string | null, brand?: string | null): string {
  if (!rawDesc) return '';
  let cleaned = rawDesc.trim();

  // If a specific brand is passed, remove variations like [BRAND], [ BRAND ], (BRAND), ( BRAND )
  if (brand && brand.trim()) {
    const escapedBrand = brand.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(`\\[\\s*${escapedBrand}\\s*\\]`, 'gi'), '');
    cleaned = cleaned.replace(new RegExp(`\\(\\s*${escapedBrand}\\s*\\)`, 'gi'), '');
    cleaned = cleaned.replace(new RegExp(`\\s*[-|/]\\s*${escapedBrand}\\s*[-|/]?\\s*`, 'gi'), ' ');
  }

  // Strip typo/synthetic sentinel tags while preserving explicit [ GENERAL ] room tags
  cleaned = cleaned.replace(/\[\s*(?:genral|challan\s+selection)\s*\]/gi, '');

  // Strip known internal suppliers if bracketed or separated by hyphens/pipes (never strip room brackets!)
  for (const sup of KNOWN_INTERNAL_SUPPLIERS) {
    cleaned = cleaned.replace(new RegExp(`\\[\\s*${sup}\\s*\\]`, 'gi'), '');
    cleaned = cleaned.replace(new RegExp(`\\(\\s*${sup}\\s*\\)`, 'gi'), '');
    cleaned = cleaned.replace(new RegExp(`\\s*[-|]\\s*${sup}\\s*[-|]\\s*`, 'gi'), ' - ');
  }

  // Clean up punctuation artifacts: double hyphens, trailing/leading hyphens, extra whitespace
  cleaned = cleaned
    .replace(/\s+-\s+-\s+/g, ' - ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^\s*[-|/]\s*/, '')
    .replace(/\s*[-|/]\s*$/, '')
    .trim();

  return cleaned;
}

/**
 * Resolves the canonical room name for a challan/quotation line item from its description,
 * finish metadata, or customer's saved material selection.
 */
export function resolveItemRoomName(
  item: {
    item_description?: string | null;
    brand?: string | null;
    code?: string | null;
    item_code?: string | null;
    product_id?: string | null;
    colour_finish?: string | null;
    room?: string | null;
  },
  customerMaterialRates?: Array<{
    particulars?: string | null;
    material?: string | null;
    room?: string | null;
    code?: string | null;
  }> | null
): string {
  if (item.room === NO_ROOM_VALUE || item.room === 'NONE') {
    return '';
  }

  const explicitRoom = (item.room || '').trim();
  if (explicitRoom && !/^(?:genral|challan\s+selection)$/i.test(explicitRoom)) {
    return explicitRoom;
  }

  const fromDesc = extractRoomTagFromDescription(item.item_description);
  if (fromDesc && !/^(?:genral|challan\s+selection)$/i.test(fromDesc)) {
    return /^general$/i.test(fromDesc) ? 'General' : fromDesc;
  }

  const cf = (item.colour_finish || '').trim();
  if (cf && !/^(?:general|genral|challan\s+selection)$/i.test(cf)) {
    if (
      ROOM_REGEX.test(cf) ||
      /\b(?:room|cabin|area|door|unit|panel|w[ao]drobe|wardrobe|kitchen|passage|lobby|pooja|foyer|balcony|ceiling|boss|shoerack|store|lounge|dining|pantry|partition|bath)\b/i.test(cf)
    ) {
      return cf;
    }
    if (Array.isArray(customerMaterialRates)) {
      const cfLower = cf.toLowerCase();
      if (customerMaterialRates.some((mr) => (mr.room || '').trim().toLowerCase() === cfLower)) {
        return cf;
      }
    }
  }

  if (Array.isArray(customerMaterialRates) && customerMaterialRates.length > 0) {
    const cleanCode = (item.code || item.item_code || (!/^(prod_|p_|it_)/.test(item.product_id || '') ? item.product_id : '') || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    const cleanPart = cleanChallanItemDescription(item.item_description, item.brand)
      .replace(/^\s*\[\s*[^\]]+\s*\]\s*/, '')
      .trim()
      .toLowerCase();

    const meaningfulRooms = new Set<string>();
    for (const mr of customerMaterialRates) {
      const mrRoom = (mr.room || '').trim();
      if (!mrRoom || /^(general|genral|challan selection)$/i.test(mrRoom)) continue;
      const mrCode = (mr.code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const mrPart = (mr.particulars || mr.material || '').trim().toLowerCase();
      const matchedByCode = Boolean(cleanCode && mrCode && cleanCode === mrCode);
      const matchedByDesc = Boolean(cleanPart && mrPart && mrPart === cleanPart);
      if (matchedByCode || matchedByDesc) {
        meaningfulRooms.add(mrRoom);
      }
    }
    if (meaningfulRooms.size === 1) {
      return Array.from(meaningfulRooms)[0];
    }
  }

  if (/^general$/i.test(fromDesc)) return 'General';
  if (/^general$/i.test(explicitRoom)) return 'General';
  return '';
}

/**
 * Formats a challan/quotation line item description for client-facing views, PDFs, and WhatsApp:
 * strips supplier brand names while preserving/attaching the room name and finish.
 */
export function formatChallanClientDescription(
  item: {
    item_description?: string | null;
    brand?: string | null;
    code?: string | null;
    item_code?: string | null;
    product_id?: string | null;
    colour_finish?: string | null;
    size?: string | null;
    room?: string | null;
  },
  customerMaterialRates?: Array<{
    particulars?: string | null;
    material?: string | null;
    room?: string | null;
    code?: string | null;
  }> | null,
  options?: { uppercase?: boolean; includeSize?: boolean }
): string {
  const uppercase = options?.uppercase !== false;
  const includeSize = options?.includeSize !== false;

  const isExplicitNoRoom = item.room === NO_ROOM_VALUE || item.room === 'NONE';
  let desc = cleanChallanItemDescription(item.item_description, item.brand);
  if (isExplicitNoRoom) {
    desc = setDescriptionRoomPrefix(desc, '');
  } else {
    const existingRoomTag = extractRoomTagFromDescription(desc);
    if (!existingRoomTag) {
      const resolvedRoom = resolveItemRoomName(item, customerMaterialRates);
      if (resolvedRoom) {
        desc = setDescriptionRoomPrefix(desc, resolvedRoom);
      }
    }
  }

  if (uppercase) desc = desc.toUpperCase();
  const upperCheck = desc.toUpperCase();

  if (item.colour_finish) {
    const cleanFinish = cleanChallanItemDescription(item.colour_finish, item.brand).trim();
    if (
      cleanFinish &&
      !(isExplicitNoRoom && isRoomNameString(cleanFinish)) &&
      !/^(general|genral|challan selection)$/i.test(cleanFinish) &&
      !upperCheck.includes(cleanFinish.toUpperCase())
    ) {
      desc += ` - ${uppercase ? cleanFinish.toUpperCase() : cleanFinish}`;
    }
  }

  if (includeSize && item.size && !upperCheck.includes(item.size.trim().toUpperCase())) {
    desc += ` ( ${item.size} )`;
  }

  return desc;
}

/**
 * Groups items room-wise while preserving the order in which each named room
 * first appears and keeping unassigned / General items at the end.
 */
export function sortItemsRoomWise<T extends {
  item_description?: string | null;
  brand?: string | null;
  code?: string | null;
  item_code?: string | null;
  product_id?: string | null;
  colour_finish?: string | null;
  room?: string | null;
}>(
  items: T[],
  customerMaterialRates?: Array<{
    particulars?: string | null;
    material?: string | null;
    room?: string | null;
    code?: string | null;
  }> | null
): T[] {
  if (!Array.isArray(items) || items.length <= 1) return items || [];

  const roomOrder: string[] = [];
  const buckets = new Map<string, T[]>();
  const trailing: T[] = [];

  for (const it of items) {
    const room = resolveItemRoomName(it, customerMaterialRates);
    const key = room.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!key || key === 'general' || key === 'challan selection') {
      trailing.push(it);
      continue;
    }
    if (!buckets.has(key)) {
      buckets.set(key, []);
      roomOrder.push(key);
    }
    buckets.get(key)!.push(it);
  }

  const sorted: T[] = [];
  for (const key of roomOrder) {
    sorted.push(...(buckets.get(key) || []));
  }
  sorted.push(...trailing);
  return sorted;
}

export interface ItemOfficeDetails {
  description: string;
  brand: string;
  code: string;
}

/**
 * Extracts clean material specification, supplier brand, and product code
 * for internal office / warehouse copies.
 * Completely strips room tags (e.g. [ LIVING ROOM 1 ], [ MASTER ROOM 2 ]) from description.
 */
export function extractItemOfficeDetails(
  item: {
    item_description?: string | null;
    brand?: string | null;
    product_id?: string | null;
    code?: string | null;
    item_code?: string | null;
    colour_finish?: string | null;
    size?: string | null;
  },
  customerMaterialRates?: Array<{
    particulars?: string | null;
    material?: string | null;
    room?: string | null;
    code?: string | null;
    company_name?: string | null;
    rate?: number | string | null;
  }> | null
): ItemOfficeDetails {
  let cleanDesc = (item.item_description || '').trim();

  // Strip all leading bracketed rooms: e.g. [ LIVING ROOM 1 ], [ MASTER ROOM 2 ]
  while (/^\s*\[\s*([^\]]+?)\s*\]\s*/.test(cleanDesc)) {
    cleanDesc = cleanDesc.replace(/^\s*\[\s*([^\]]+?)\s*\]\s*/, '').trim();
  }

  // Strip trailing bracket if it is a room: e.g. [ LIVING ROOM ]
  const trailingRoomMatch = cleanDesc.match(/\[\s*([^\]]+?)\s*\]\s*$/);
  if (trailingRoomMatch && ROOM_REGEX.test(trailingRoomMatch[1])) {
    cleanDesc = cleanDesc.substring(0, cleanDesc.lastIndexOf(trailingRoomMatch[0])).trim();
  }

  // Also strip trailing room suffix without brackets: e.g. ' - LIVING ROOM'
  cleanDesc = cleanDesc.replace(new RegExp('\\s*[-|/]?\\s*' + ROOM_REGEX.source + '\\s*$', 'i'), '').trim();

  // Extract / resolve brand
  let brand = (item.brand || '').trim();
  if (brand) {
    const brandRegex = new RegExp('\\s*\\[?\\s*' + brand.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&') + '\\s*\\]?\\s*', 'gi');
    cleanDesc = cleanDesc.replace(brandRegex, ' ').trim();
  } else {
    // Check trailing bracket for brand (if not a room)
    const trailingBracketMatch = cleanDesc.match(/\[\s*([^\]]+?)\s*\]\s*$/);
    if (trailingBracketMatch && !ROOM_REGEX.test(trailingBracketMatch[1])) {
      brand = trailingBracketMatch[1].trim();
      cleanDesc = cleanDesc.substring(0, cleanDesc.lastIndexOf(trailingBracketMatch[0])).trim();
    }
  }

  // Extract / resolve code: Check item properties first
  let code = (item.code || item.item_code || item.product_id || '').trim();
  if (code.startsWith('prod_') || code.startsWith('p_') || code.startsWith('it_')) {
    code = '';
  }

  // Check code badge in cleanDesc: e.g. [ CODE: 9571 szm ] or [ SHADE: 1001 ]
  const codeBadgeMatch = cleanDesc.match(/\[\s*(?:CODE|SHADE)[:\s]+([^\]]+?)\s*\]/i);
  if (codeBadgeMatch) {
    if (!code) code = codeBadgeMatch[1].trim();
    cleanDesc = cleanDesc.replace(codeBadgeMatch[0], ' ').trim();
  }

  // Auto-resolve code & brand from customer's agreed material rates / selection
  if (!code && Array.isArray(customerMaterialRates) && customerMaterialRates.length > 0) {
    const norm = (s?: string | null) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const cleanDescNorm = norm(cleanDesc);
    const itemDescNorm = norm(item.item_description);
    const brandNorm = norm(brand);
    const finishNorm = norm(item.colour_finish);

    let bestMatch: (typeof customerMaterialRates)[0] | null = null;
    let bestScore = 0;

    for (const mr of customerMaterialRates) {
      if (!mr) continue;
      const partNorm = norm(mr.particulars || mr.material);
      const mrBrandNorm = norm(mr.company_name);
      const mrRoomNorm = norm(mr.room);

      let score = 0;
      if (partNorm) {
        if (cleanDescNorm === partNorm || itemDescNorm === partNorm) {
          score += 10;
        } else if (cleanDescNorm.includes(partNorm) || itemDescNorm.includes(partNorm)) {
          score += 6;
        } else if (partNorm.includes(cleanDescNorm) && cleanDescNorm.length >= 3) {
          score += 5;
        }
      }

      if (mrBrandNorm && brandNorm && (mrBrandNorm === brandNorm || brandNorm.includes(mrBrandNorm) || mrBrandNorm.includes(brandNorm))) {
        score += 4;
      }

      if (mrRoomNorm && (finishNorm === mrRoomNorm || cleanDescNorm.includes(mrRoomNorm) || itemDescNorm.includes(mrRoomNorm))) {
        score += 3;
      }

      if (score > bestScore && score >= 4) {
        bestScore = score;
        bestMatch = mr;
      }
    }

    if (bestMatch) {
      if (bestMatch.code) {
        code = bestMatch.code.trim();
      }
      if ((!brand || brand === '—') && bestMatch.company_name) {
        brand = bestMatch.company_name.trim();
      }
    }
  }

  // Regex fallback: extract code patterns from trailing description
  if (!code) {
    const fullCodeMatch = cleanDesc.match(/^([A-Za-z]{1,4}\s*[-/]?\s*\d+[A-Za-z0-9\s\-/()]*)$/i);
    if (fullCodeMatch) {
      code = fullCodeMatch[1].trim();
    } else {
      const codeMatch = cleanDesc.match(/\s+([A-Za-z]{0,4}\s*[-/]?\s*\d+[A-Za-z0-9\s\-/()]*|[A-Za-z]{1,4}\s*[-]\s*[A-Za-z0-9]+)$/i);
      if (codeMatch) {
        code = codeMatch[1].trim();
        cleanDesc = cleanDesc.substring(0, cleanDesc.length - codeMatch[0].length).trim();
      }
    }
  }

  if (/^LAM(?:INATE)?\s+/i.test(code)) {
    code = code.replace(/^LAM(?:INATE)?\s+/i, '').trim();
    cleanDesc = `${cleanDesc} LAM`.trim();
  }
  if (/^LAM(?:INATE)?$/i.test(code)) {
    code = '';
    cleanDesc = `${cleanDesc} LAM`.trim();
  }
  cleanDesc = cleanDesc.replace(/\s*[-/:]\s*$/, '').trim();

  if (item.colour_finish) {
    const finish = item.colour_finish.trim();
    if (finish && !cleanDesc.toLowerCase().includes(finish.toLowerCase())) {
      cleanDesc += ` - ${finish}`;
    }
  }
  if (item.size) {
    cleanDesc += ` ( ${item.size} )`;
  }

  return {
    description: cleanDesc.toUpperCase(),
    brand: (brand || '—').toUpperCase(),
    code: (code || '—').toUpperCase(),
  };
}

/**
 * Resolves site incharge name, phone, and canonical site name for a challan or quotation.
 * Handles embedded phone numbers like "SANDEEP C - 9930388381" or "Sandeep (9930388381)".
 */
export function resolveSiteInchargeDetails(
  challan: any,
  customers?: any[] | null
): { siteName?: string; inchargeName?: string; inchargePhone?: string } {
  if (!challan) return {};

  let inchargeName = (challan.site_incharge || challan.site_contact_person || challan.contact_person || '').trim();
  let inchargePhone = (challan.site_incharge_phone || challan.site_contact_phone || challan.contact_phone || '').trim();
  let siteName = (challan.site_name || '').trim();

  if (customers && customers.length > 0) {
    const cust = customers.find(
      (c) =>
        c.id === challan.customer_id ||
        (c.name && challan.customer_name && c.name.trim().toLowerCase() === challan.customer_name.trim().toLowerCase()) ||
        (c.business_name && challan.customer_name && c.business_name.trim().toLowerCase() === challan.customer_name.trim().toLowerCase())
    );

    if (cust && Array.isArray(cust.sites) && cust.sites.length > 0) {
      const norm = (s?: string | null) => (s || '').toLowerCase().replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim();
      const targetSiteNorm = norm(challan.site_name);
      const targetAddrNorm = norm(challan.delivery_address);

      const matchedSite =
        cust.sites.find((s: any) => s.id && challan.site_id && s.id === challan.site_id) ||
        cust.sites.find((s: any) => s.site_name && targetSiteNorm && norm(s.site_name) === targetSiteNorm) ||
        cust.sites.find((s: any) => s.site_address && targetAddrNorm && norm(s.site_address) === targetAddrNorm) ||
        (cust.sites.length === 1 ? cust.sites[0] : undefined);

      if (matchedSite) {
        if (!siteName && matchedSite.site_name) {
          siteName = matchedSite.site_name;
        }
        if (!inchargeName) {
          inchargeName = (matchedSite.contact_person || matchedSite.site_incharge || matchedSite.incharge || '').trim();
        }
        if (!inchargePhone) {
          inchargePhone = (matchedSite.phone || matchedSite.contact_phone || matchedSite.incharge_phone || '').trim();
        }
      }
    }
  }

  // Extract phone if embedded in inchargeName: e.g. "SANDEEP C - 9930388381" or "Sandeep chandrakant (9930388381)"
  if (inchargeName && !inchargePhone) {
    const phoneMatch = inchargeName.match(/(?:\+?91[\s-]?)?[6-9]\d{9}/);
    if (phoneMatch) {
      inchargePhone = phoneMatch[0].trim();
      const cleaned = inchargeName
        .replace(phoneMatch[0], '')
        .replace(/[()\-–—:]/g, '')
        .trim();
      if (cleaned) {
        inchargeName = cleaned;
      }
    }
  }

  return {
    siteName: siteName || undefined,
    inchargeName: inchargeName || undefined,
    inchargePhone: inchargePhone || undefined,
  };
}

export function normalizeSiteKey(s?: string | null): string {
  return (s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Deduplicates customer delivery sites by normalized site name while merging non-empty
 * address, contact_person / site_incharge, and phone fields so Site 2 / Site 3 never repeat.
 */
export function deduplicateCustomerSites<T extends {
  id?: string;
  customer_id?: string;
  site_name?: string;
  name?: string;
  site_address?: string;
  location?: string;
  contact_person?: string;
  site_incharge?: string;
  incharge?: string;
  phone?: string;
  contact_phone?: string;
  incharge_phone?: string;
  updated_at?: string | null;
  created_at?: string | null;
}>(sites: T[] | null | undefined): T[] {
  if (!Array.isArray(sites) || sites.length === 0) return [];
  const distinctCustomerIds = new Set(
    sites
      .map((s) => (s?.customer_id || '').trim().toLowerCase())
      .filter(Boolean)
  );
  // Scope deduplication per customer whenever multiple customers share the array (e.g. GET /api/sites)
  const scopeByCustomer = distinctCustomerIds.size > 1;
  const byKey = new Map<string, T>();
  const order: string[] = [];

  const isGenericSiteAddress = (addr: string) => {
    const clean = (addr || '').trim().toLowerCase();
    if (!clean) return true;
    return clean === 'thane (w)' || clean === 'thane' || clean === 'showhouse site' || clean.endsWith(' site, thane');
  };

  for (const s of sites) {
    if (!s) continue;
    const rawName = (s.site_name || s.name || '').trim();
    const rawAddr = (s.site_address || s.location || '').trim();
    if (!rawName && !rawAddr) continue;

    const nameKey = normalizeSiteKey(rawName) || normalizeSiteKey(rawAddr) || (s.id || '');
    const custKey = scopeByCustomer ? (s.customer_id || '').trim().toLowerCase() : '';
    const dedupeKey = custKey ? `${custKey}::${nameKey}` : nameKey;
    const existing = byKey.get(dedupeKey);
    const sContact = (s.contact_person || s.site_incharge || s.incharge || '').trim();
    const sPhone = (s.phone || s.contact_phone || s.incharge_phone || '').trim();

    if (!existing) {
      order.push(dedupeKey);
      byKey.set(dedupeKey, {
        ...s,
        site_name: rawName || 'Site 1',
        name: rawName || s.name || 'Site 1',
        site_address: rawAddr,
        location: rawAddr || s.location || '',
        contact_person: sContact || undefined,
        phone: sPhone || undefined,
      });
    } else {
      const eAddr = (existing.site_address || existing.location || '').trim();
      const eContact = (existing.contact_person || existing.site_incharge || existing.incharge || '').trim();
      const ePhone = (existing.phone || existing.contact_phone || existing.incharge_phone || '').trim();
      const tExist = existing.updated_at ? new Date(String(existing.updated_at)).getTime() : 0;
      const tCur = s.updated_at ? new Date(String(s.updated_at)).getTime() : 0;

      // Prefer non-generic address over default placeholder; if both meaningful, let newer (or later in merge order) win
      let resolvedAddr = eAddr;
      if (rawAddr) {
        if (isGenericSiteAddress(eAddr) && !isGenericSiteAddress(rawAddr)) {
          resolvedAddr = rawAddr;
        } else if (!isGenericSiteAddress(rawAddr) && tCur >= tExist) {
          resolvedAddr = rawAddr;
        } else if (!eAddr) {
          resolvedAddr = rawAddr;
        }
      }

      const resolvedUpdatedAt = tCur >= tExist ? (s.updated_at || existing.updated_at) : existing.updated_at;
      byKey.set(dedupeKey, {
        ...existing,
        ...s,
        id: existing.id || s.id,
        site_name: (s.site_name || existing.site_name || existing.name || rawName || 'Site 1').trim(),
        name: (s.name || existing.name || existing.site_name || rawName || 'Site 1').trim(),
        site_address: resolvedAddr,
        location: resolvedAddr,
        contact_person: sContact || eContact || undefined,
        site_incharge: sContact || eContact || undefined,
        phone: sPhone || ePhone || undefined,
        ...(resolvedUpdatedAt ? { updated_at: resolvedUpdatedAt } : {}),
      });
    }
  }

  return order.map((k) => byKey.get(k)!);
}

/**
 * Deduplicates customer material rates ONLY when they represent the exact same item
 * (same site + room + particulars AND compatible code/company), while preserving
 * distinct selections in the same room/site that have different codes, companies, or particulars,
 * and guaranteeing every surviving row has a unique ID.
 */
export function deduplicateMaterialRates<T extends {
  id?: string;
  site_id?: string | null;
  site_name?: string | null;
  room?: string | null;
  particulars?: string | null;
  material?: string | null;
  code?: string | null;
  company_name?: string | null;
  rate?: number | string | null;
  updated_at?: string | null;
}>(rates: T[] | null | undefined, sites?: Array<{ id?: string; site_name?: string; name?: string }> | null): T[] {
  if (!Array.isArray(rates) || rates.length === 0) return [];

  const normCode = (s?: string | null) => {
    const cleaned = (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!cleaned || cleaned === 'na' || cleaned === 'none' || cleaned === 'nil' || cleaned === 'general' || cleaned === 'gen') return '';
    return cleaned;
  };
  const normCompany = (s?: string | null) => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const normRoom = (s?: string | null) => (s || 'general').toLowerCase().replace(/\s+/g, ' ').trim() || 'general';
  const normPart = (s?: string | null) => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const isGenericRoom = (rk: string) => !rk || rk === 'general' || rk === 'challan selection';
  const isGenericCompany = (ck: string) => !ck || ck === 'showhouse';

  const result: T[] = [];
  const usedIds = new Set<string>();

  for (let i = 0; i < rates.length; i++) {
    const mr = rates[i];
    if (!mr) continue;

    // Resolve canonical site
    let canonicalSiteName = (mr.site_name || '').trim();
    let canonicalSiteId = mr.site_id || null;
    let siteKey = normalizeSiteKey(mr.site_name || mr.site_id);
    if (sites && sites.length > 0) {
      let matched =
        sites.find((s) => s.id && mr.site_id && s.id === mr.site_id) ||
        sites.find((s) => {
          const sName = s.site_name || s.name;
          return sName && normalizeSiteKey(sName) === siteKey;
        });
      if (!matched && !canonicalSiteName && !canonicalSiteId && sites.length === 1) {
        matched = sites[0];
      }
      if (matched) {
        const sName = matched.site_name || matched.name;
        if (sName) {
          canonicalSiteName = sName;
          siteKey = normalizeSiteKey(sName);
        }
        if (matched.id) {
          canonicalSiteId = matched.id;
        }
      }
    }
    const effectiveSiteKey = siteKey || 'site_1';

    // Room & clean particulars
    let room = (mr.room || '').trim();
    const rawPart = (mr.particulars || mr.material || '').trim();
    if (!room || room.toLowerCase() === 'general') {
      const bracketMatch = rawPart.match(/^\s*\[\s*([^\]]+?)\s*\]\s*/);
      if (bracketMatch) {
        room = bracketMatch[1].trim();
      }
    }
    const roomKey = normRoom(room);

    let cleanParticulars = rawPart.replace(/^\s*\[\s*([^\]]+?)\s*\]\s*/, '').trim();
    const codeKey = normCode(mr.code);
    if (codeKey && cleanParticulars) {
      const dashIdx = cleanParticulars.lastIndexOf(' - ');
      if (dashIdx > 0 && normCode(cleanParticulars.slice(dashIdx + 3)) === codeKey) {
        cleanParticulars = cleanParticulars.slice(0, dashIdx).trim();
      }
    }
    const partKey = normPart(cleanParticulars);
    const compKey = normCompany(mr.company_name);
    const rateVal = Number(mr.rate) || 0;

    // Skip totally empty rows
    if (!partKey && !codeKey && !compKey && !(rateVal > 0)) continue;

    // Strictly merge ONLY true duplicates; never collapse distinct items with different codes or companies
    // (unless both rows share the exact same persistent row ID, meaning an in-place edit of that row)
    const matchIdx = result.findIndex((existing) => {
      const eSiteKey = normalizeSiteKey(existing.site_name || existing.site_id) || 'site_1';
      if (eSiteKey !== effectiveSiteKey) return false;

      if (
        mr.id &&
        existing.id &&
        String(mr.id) === String(existing.id) &&
        !String(mr.id).startsWith('chrate_') &&
        !String(mr.id).startsWith('qrate_')
      ) {
        return true;
      }

      const eRoomKey = normRoom(existing.room);
      const roomCompatible = eRoomKey === roomKey || isGenericRoom(eRoomKey) || isGenericRoom(roomKey);
      if (!roomCompatible) return false;

      const eCodeKey = normCode(existing.code);
      const eCompKey = normCompany(existing.company_name);
      const ePartKey = normPart(existing.particulars || existing.material);

      // Different non-empty codes OR different non-generic companies => distinct materials!
      if (codeKey && eCodeKey && codeKey !== eCodeKey) return false;
      if (!isGenericCompany(compKey) && !isGenericCompany(eCompKey) && compKey !== eCompKey) return false;

      // Exact same code (both non-empty) + compatible particulars => same item
      if (codeKey && eCodeKey && codeKey === eCodeKey) {
        return !partKey || !ePartKey || partKey === ePartKey;
      }

      // Same particulars + no conflicting code/company
      if (partKey && ePartKey && partKey === ePartKey) {
        if (eRoomKey === roomKey) {
          // Exact same site, room, particulars, and non-conflicting code/company -> merge (prevent double rows)
          return true;
        }
        // One room is generic ("General"/"Challan Selection") and the other is named:
        // merge if rates match or either rate is 0 (avoid merging distinct named-room items with different rates)
        const eRate = Number(existing.rate) || 0;
        return !rateVal || !eRate || rateVal === eRate || (!codeKey && !eCodeKey && isGenericCompany(compKey) && isGenericCompany(eCompKey));
      }

      // Blank particulars rows with identical site, room, company, code, and rate
      if (!partKey && !ePartKey && eRoomKey === roomKey && compKey === eCompKey && rateVal === (Number(existing.rate) || 0)) {
        return true;
      }

      return false;
    });

    if (matchIdx === -1) {
      let rowId = (mr.id || '').trim() || `mr_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`;
      while (usedIds.has(rowId)) {
        rowId = `mr_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`;
      }
      usedIds.add(rowId);

      const cleanedCodeStr =
        mr.code && mr.code !== '—' && mr.code !== '-' && mr.code.trim().toLowerCase() !== 'general'
          ? mr.code.trim()
          : '';

      result.push({
        ...mr,
        id: rowId,
        site_id: canonicalSiteId ?? mr.site_id,
        site_name: canonicalSiteName || mr.site_name,
        room: room || 'General',
        particulars: cleanParticulars || mr.particulars || mr.material || '',
        material: cleanParticulars || mr.material || mr.particulars || '',
        code: cleanedCodeStr,
      });
    } else {
      const existing = result[matchIdx];
      const existingRoomKey = normRoom(existing.room);
      const tExist = existing.updated_at ? new Date(String(existing.updated_at)).getTime() : 0;
      const tMr = mr.updated_at ? new Date(String(mr.updated_at)).getTime() : 0;
      const preferIncoming = tMr > tExist;

      const preferredRoom =
        preferIncoming && room && !isGenericRoom(roomKey)
          ? room
          : existing.room && !isGenericRoom(existingRoomKey)
          ? existing.room
          : room && !isGenericRoom(roomKey)
          ? room
          : existing.room || room || 'General';
      const cleanExistingCode = normCode(existing.code) ? existing.code!.trim() : '';
      const cleanIncomingCode = codeKey ? mr.code!.trim() : '';
      const preferredCode = preferIncoming ? (cleanIncomingCode || cleanExistingCode) : (cleanExistingCode || cleanIncomingCode);
      const existingCompClean = (existing.company_name || '').trim();
      const mrCompClean = (mr.company_name || '').trim();
      const preferredCompany = preferIncoming
        ? ((!isGenericCompany(normCompany(mrCompClean)) ? mrCompClean : '') ||
            (!isGenericCompany(normCompany(existingCompClean)) ? existingCompClean : '') ||
            mrCompClean ||
            existingCompClean)
        : ((!isGenericCompany(normCompany(existingCompClean)) ? existingCompClean : '') ||
            (!isGenericCompany(normCompany(mrCompClean)) ? mrCompClean : '') ||
            existingCompClean ||
            mrCompClean);
      const preferredRate = preferIncoming && rateVal > 0
        ? rateVal
        : (Number(existing.rate) || rateVal || 0);
      const preferredPart = preferIncoming && (cleanParticulars || mr.particulars)
        ? (cleanParticulars || mr.particulars || mr.material || '')
        : (existing.particulars || existing.material || cleanParticulars || mr.particulars || '');
      const preferredId =
        existing.id && !String(existing.id).startsWith('chrate_')
          ? existing.id
          : (mr.id && !String(mr.id).startsWith('chrate_') ? mr.id : (existing.id || mr.id));
      const preferredUpdatedAt = tMr >= tExist ? (mr.updated_at || existing.updated_at) : existing.updated_at;

      result[matchIdx] = {
        ...mr,
        ...existing,
        id: preferredId,
        site_id: canonicalSiteId ?? existing.site_id ?? mr.site_id,
        site_name: canonicalSiteName || existing.site_name || mr.site_name,
        room: preferredRoom,
        particulars: preferredPart,
        material: preferredPart,
        company_name: preferredCompany,
        code: preferredCode,
        rate: preferredRate as any,
        ...(preferredUpdatedAt ? { updated_at: preferredUpdatedAt } : {}),
      };
    }
  }

  return result;
}

/**
 * Shared helper that non-destructively merges challan or quotation line items
 * into a customer's saved `material_rates`, preserving existing selections across employees.
 */
export function syncItemsIntoCustomerMaterialRates<T extends {
  id?: string;
  site_id?: string | null;
  site_name?: string | null;
  room?: string | null;
  particulars?: string | null;
  material?: string | null;
  code?: string | null;
  company_name?: string | null;
  rate?: number | string | null;
  updated_at?: string | null;
}>(
  existingRates: T[] | null | undefined,
  items: Array<{
    item_description?: string | null;
    brand?: string | null;
    code?: string | null;
    item_code?: string | null;
    product_id?: string | null;
    colour_finish?: string | null;
    room?: string | null;
    rate?: number | string | null;
  }>,
  options?: {
    site_id?: string | null;
    site_name?: string | null;
    sites?: Array<{ id?: string; site_name?: string; name?: string }> | null;
    deleted_rate_ids?: string[];
    updated_at?: string;
  }
): T[] {
  const now = options?.updated_at || new Date().toISOString();
  const deletedSet = new Set(
    Array.isArray(options?.deleted_rate_ids)
      ? options!.deleted_rate_ids.filter((id) => typeof id === 'string' && id.trim())
      : []
  );

  const safeExisting = Array.isArray(existingRates)
    ? existingRates.filter((r) => r && (!r.id || !deletedSet.has(String(r.id))))
    : [];

  const incoming: T[] = [];
  for (let idx = 0; idx < (items || []).length; idx++) {
    const it = items[idx];
    if (!it) continue;
    let rawDesc = (it.item_description || '').trim();
    if (!rawDesc) continue;
    const rate = Number(it.rate) || 0;
    if (rate <= 0) continue;

    let extractedRoom: string | null = (it.room || '').trim() || null;
    const roomMatch = rawDesc.match(/^\s*\[\s*([^\]]+?)\s*\]\s*/);
    if (roomMatch) {
      if (!extractedRoom) extractedRoom = roomMatch[1].trim();
      rawDesc = rawDesc.replace(/^\s*\[\s*([^\]]+?)\s*\]\s*/, '').trim();
    }
    if (!rawDesc) continue;

    const resolvedRoom =
      extractedRoom ||
      (it.colour_finish &&
      /^(?:living|bed|master|kitchen|bath|balcony|dining|foyer|lobby|passage|common|parents|guest|kids|study|pooja|dress|safety|ceiling|tv)/i.test(
        it.colour_finish.trim()
      )
        ? it.colour_finish.trim()
        : '') ||
      'General';

    const brand = (it.brand || '').trim();
    const rawPid = (it.product_id || '').trim();
    const cleanPid = rawPid && !/^(prod_|p_|it_)/.test(rawPid) ? rawPid : '';
    const rawCode = (it.code || it.item_code || cleanPid || '').trim();
    const itemCode =
      rawCode && rawCode !== '—' && rawCode !== '-' && rawCode.toLowerCase() !== 'general'
        ? rawCode
        : '';

    incoming.push({
      id: `mr_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
      site_id: options?.site_id || null,
      site_name: options?.site_name || null,
      material: rawDesc,
      particulars: rawDesc,
      room: resolvedRoom,
      code: itemCode,
      company_name: brand || 'Showhouse',
      rate,
      updated_at: now,
    } as T);
  }

  return deduplicateMaterialRates([...safeExisting, ...incoming], options?.sites);
}

/**
 * Parse a Challan Number into numeric period & sequence keys for exact number-wise sorting.
 * Handles monthly format (e.g. SH/12/080), FY format (e.g. SH/2026-27/0010), and custom formats.
 */
export function getChallanSortTuple(challan: {
  challan_number?: string | null;
  challan_date?: string | null;
  created_at?: string | null;
}): { year: number; month: number; seq: number; rawNum: string } {
  const rawNum = (challan?.challan_number || '').trim();
  const dateStr = challan?.challan_date || challan?.created_at || '';
  const parsedDate = dateStr ? new Date(dateStr) : null;
  const fallbackYear =
    parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate.getFullYear() : new Date().getFullYear();
  const fallbackMonth =
    parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate.getMonth() + 1 : 0;

  // Monthly pattern: SH/12/080 or PREFIX/MM/SEQ
  const monthlyMatch = rawNum.match(/^(?:.*?\/)?(\d{2})\/(\d+)$/);
  if (monthlyMatch) {
    const month = parseInt(monthlyMatch[1], 10) || fallbackMonth;
    const seq = parseInt(monthlyMatch[2], 10) || 0;
    return { year: fallbackYear, month, seq, rawNum };
  }

  // Financial Year pattern: SH/2026-27/0010
  const fyMatch = rawNum.match(/^(?:.*?\/)?(\d{4})-\d{2}\/(\d+)$/);
  if (fyMatch) {
    const fyYear = parseInt(fyMatch[1], 10) || fallbackYear;
    const seq = parseInt(fyMatch[2], 10) || 0;
    return { year: fyYear, month: fallbackMonth, seq, rawNum };
  }

  // Generic trailing number fallback
  const numMatch = rawNum.match(/(\d+)\s*$/);
  const seq = numMatch ? parseInt(numMatch[1], 10) || 0 : 0;
  return { year: fallbackYear, month: fallbackMonth, seq, rawNum };
}

export function sortChallansByNumber<
  T extends { challan_number?: string | null; challan_date?: string | null; created_at?: string | null }
>(challans: T[], direction: 'desc' | 'asc' = 'desc'): T[] {
  const mult = direction === 'asc' ? 1 : -1;
  return [...challans].sort((a, b) => {
    const tA = getChallanSortTuple(a);
    const tB = getChallanSortTuple(b);

    if (tA.year !== tB.year) return (tA.year - tB.year) * mult;
    if (tA.month !== tB.month) return (tA.month - tB.month) * mult;
    if (tA.seq !== tB.seq) return (tA.seq - tB.seq) * mult;

    const cmp = tA.rawNum.localeCompare(tB.rawNum);
    if (cmp !== 0) return cmp * mult;

    const dA = new Date(a?.created_at || a?.challan_date || 0).getTime();
    const dB = new Date(b?.created_at || b?.challan_date || 0).getTime();
    return (dA - dB) * mult;
  });
}

export const DIMENSION_UNIT_OPTIONS = [
  { value: 'ft', label: 'Feet (ft)' },
  { value: 'in', label: 'Inches (in)' },
  { value: 'm', label: 'Meters (m)' },
] as const;

/**
 * Resolves the editable Item Code / Shade string for challan line items.
 * Preserves explicit empty strings so clearing the input does not snap back to stale fields.
 */
export function getEditableChallanItemCode(item: {
  code?: string | null;
  item_code?: string | null;
  product_id?: string | null;
}): string {
  if (item.code != null) return item.code;
  if (item.item_code != null) return item.item_code;
  const pid = item.product_id || '';
  if (pid && !/^(prod_|p_|it_)/i.test(pid)) return pid;
  return '';
}

const METERS_TO_FEET = 1 / 0.3048;
const FEET_TO_METERS = 0.3048;
const INCHES_TO_METERS = 0.0254;

/**
 * Computes total converted area/length and line amount across Feet (ft), Inches (in), and Meters (m).
 */
export function computeDimensionBasedLineTotals(params: {
  unit: string;
  quantity: number;
  rate: number;
  length: number;
  width: number;
  dimensionUnit?: string | null;
}): { calculatedMeasure: string; baseAmount: number } {
  const { unit, quantity, rate, length, width } = params;
  const dimUnit = (params.dimensionUnit || 'ft').toLowerCase();

  if (unit === 'sq.ft' && length > 0 && width > 0) {
    let lengthFt = length;
    let widthFt = width;
    if (dimUnit === 'in') {
      lengthFt = length / 12;
      widthFt = width / 12;
    } else if (dimUnit === 'm') {
      lengthFt = length * METERS_TO_FEET;
      widthFt = width * METERS_TO_FEET;
    }
    const totalSqft = Math.round(quantity * lengthFt * widthFt * 100) / 100;
    const baseAmount = rate > 0 ? Math.round(totalSqft * rate) : 0;
    return { calculatedMeasure: String(totalSqft), baseAmount };
  }

  if ((unit === 'running ft' || unit === 'running meter') && length > 0) {
    let perPcMeasure = length;
    if (unit === 'running ft') {
      if (dimUnit === 'in') perPcMeasure = length / 12;
      else if (dimUnit === 'm') perPcMeasure = length * METERS_TO_FEET;
    } else {
      if (dimUnit === 'ft') perPcMeasure = length * FEET_TO_METERS;
      else if (dimUnit === 'in') perPcMeasure = length * INCHES_TO_METERS;
    }
    const totalLength = Math.round(quantity * perPcMeasure * 100) / 100;
    const baseAmount = rate > 0 ? Math.round(totalLength * rate) : 0;
    return { calculatedMeasure: String(totalLength), baseAmount };
  }

  const baseAmount = rate > 0 && quantity > 0 ? Math.round(quantity * rate * 100) / 100 : 0;
  return { calculatedMeasure: '', baseAmount };
}

const NAV_HISTORY_KEY = 'showhouse_nav_stack';

/**
 * Records an in-app route visit into sessionStorage for deterministic Back navigation.
 */
export function recordNavigationVisit(fullRoute: string): void {
  if (typeof window === 'undefined' || !fullRoute) return;
  try {
    const cleanPath = fullRoute.split('?')[0];
    if (!cleanPath || cleanPath === '/login') return;
    const raw = sessionStorage.getItem(NAV_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const stack: string[] = Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
    if (stack[stack.length - 1] === fullRoute) return;
    stack.push(fullRoute);
    if (stack.length > 30) stack.splice(0, stack.length - 30);
    sessionStorage.setItem(NAV_HISTORY_KEY, JSON.stringify(stack));
  } catch {}
}

/**
 * Resolves the true prior in-app route while skipping transient forms/subpages (/new, /edit, /bill, /login).
 */
export function resolveSmartBackPath(
  currentPathname: string,
  fallbackPath: string,
  ignorePatterns: RegExp[] = []
): string {
  if (typeof window === 'undefined') return fallbackPath;
  try {
    const raw = sessionStorage.getItem(NAV_HISTORY_KEY);
    const stack: string[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(stack) || stack.length === 0) return fallbackPath;

    const cleanCurrent = (currentPathname || '').split('?')[0];
    for (let i = stack.length - 1; i >= 0; i--) {
      const candidate = stack[i];
      if (!candidate) continue;
      const candPath = candidate.split('?')[0];
      if (!candPath || candPath === '/login' || candPath === cleanCurrent) continue;
      if (ignorePatterns.some((re) => re.test(candPath))) continue;
      sessionStorage.setItem(NAV_HISTORY_KEY, JSON.stringify(stack.slice(0, i + 1)));
      return candidate;
    }
  } catch {}
  return fallbackPath;
}

/**
 * Formats item quantity unit for display across challans, PDFs, ledgers, and exports.
 * Preserves the exact unit selected by the employee (e.g. `sq.ft`, `sheets`, `pieces`), defaulting to `sheets` when empty.
 */
export function formatChallanQtyUnit(unit?: string | null): string {
  const raw = String(unit || '').trim();
  if (!raw) return 'sheets';
  return raw;
}

/**
 * Uppercase display badge for QTY column (`running ft` -> `RFT`, `sq.ft` -> `SQ.FT`).
 */
export function formatChallanDisplayUnit(unit?: string | null): string {
  const normalized = formatChallanQtyUnit(unit);
  return normalized.toLowerCase() === 'running ft' ? 'RFT' : normalized.toUpperCase();
}

/**
 * Resolves the active company GSTIN from the provided BusinessProfile or browser
 * cached app state (`showhouse_challan_app_state`), falling back only if unavailable.
 */
export function resolveCompanyGstin(profile?: { gstin?: string | null } | null): string {
  const direct = typeof profile?.gstin === 'string' ? profile.gstin.trim() : '';
  if (direct) return direct.toUpperCase();

  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem('showhouse_challan_app_state');
      if (raw) {
        const parsed = JSON.parse(raw);
        const stored = typeof parsed?.profile?.gstin === 'string' ? parsed.profile.gstin.trim() : '';
        if (stored) return stored.toUpperCase();
      }
    } catch {}
  }

  return '27ACMFS3838C1ZY';
}

export interface EmployeeActivityCustomerSets {
  custIds: Set<string>;
  custNames: Set<string>;
}

function matchesEmployeeField(
  rawField: unknown,
  uName: string,
  uUser: string,
  uId = ''
): boolean {
  const f = String(rawField || '').toLowerCase().trim();
  if (!f) return false;
  if (uUser && f === uUser) return true;
  if (uId && f === uId) return true;
  if (uName.length >= 3 && (f === uName || f.includes(uName) || (f.length >= 4 && uName.includes(f)))) {
    return true;
  }
  return false;
}

/**
 * Collects customer IDs and lowercase names from non-deleted challans and quotations
 * created/prepared by the specified employee so office-created parties they bill remain visible.
 */
export function buildEmployeeCustomerActivitySets(
  employeeName: string | undefined | null,
  employeeUsername: string | undefined | null,
  challans: any[] = [],
  quotations: any[] = [],
  employeeId?: string | null
): EmployeeActivityCustomerSets {
  const uName = (employeeName || '').toLowerCase().trim();
  const uUser = (employeeUsername || '').toLowerCase().trim();
  const uId = (employeeId || '').toLowerCase().trim();
  const custIds = new Set<string>();
  const custNames = new Set<string>();

  const scan = (items: any[]) => {
    for (const item of items) {
      if (!item || item.is_deleted || item.is_cleared || item.cleared_at) continue;
      if (
        matchesEmployeeField(item.created_by, uName, uUser, uId) ||
        matchesEmployeeField(item.prepared_by, uName, uUser, uId) ||
        matchesEmployeeField(item.user_id, uName, uUser, uId)
      ) {
        const cid = String(item.customer_id || '').trim().toLowerCase();
        if (cid) custIds.add(cid);
        const cname = String(item.customer_name || item.business_name || '').trim().toLowerCase();
        if (cname) custNames.add(cname);
      }
    }
  };

  scan(Array.isArray(challans) ? challans : []);
  scan(Array.isArray(quotations) ? quotations : []);
  return { custIds, custNames };
}

/**
 * Returns true if the customer belongs to the employee (created/assigned) OR has
 * non-deleted challans/quotations billed by that employee.
 */
export function isCustomerVisibleToEmployee(
  c: any,
  employeeName: string | undefined | null,
  employeeUsername: string | undefined | null,
  activitySets?: EmployeeActivityCustomerSets,
  employeeId?: string | null
): boolean {
  if (!c) return false;
  const uName = (employeeName || '').toLowerCase().trim();
  const uUser = (employeeUsername || '').toLowerCase().trim();
  const uId = (employeeId || '').toLowerCase().trim();

  if (
    matchesEmployeeField(c.created_by, uName, uUser, uId) ||
    matchesEmployeeField(c.creator_name, uName, uUser, uId) ||
    matchesEmployeeField(c.user_id, uName, uUser, uId) ||
    matchesEmployeeField(c.assigned_staff_id, uName, uUser, uId) ||
    matchesEmployeeField(c.assigned_staff_name, uName, uUser, uId)
  ) {
    return true;
  }

  if (activitySets) {
    const cid = String(c.id || '').trim().toLowerCase();
    if (cid && activitySets.custIds.has(cid)) return true;
    const bname = String(c.business_name || '').trim().toLowerCase();
    if (bname && activitySets.custNames.has(bname)) return true;
    const name = String(c.name || '').trim().toLowerCase();
    if (name && activitySets.custNames.has(name)) return true;
  }

  return false;
}





