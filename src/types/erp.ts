export type UserRole = 'Owner' | 'Staff';

export interface UserSession {
  uid: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  monthlyTarget: number;
  previewAsStaff?: boolean;
}

export interface StaffInviteRecord {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  active: boolean;
}

export interface CreatedAccountResult {
  uid: string;
  username: string;
  email: string;
  name: string;
  role: UserRole;
  monthlyTarget: number;
}

export type LabelCodeType = 'barcode' | 'qr';

export interface StoreConfig {
  name: string;
  tagline: string;
  address: string;
  phone: string;
  instagram: string;
  instagramHandle: string;
  mapsUrl: string;
  gstin: string;
  exchangeDays: number;
  invoiceFooter: string;
  taxInclusive: boolean;
  loyaltyEarnPer100: number;
  loyaltyPointValue: number;
  goldTierSpend: number;
  vipTierSpend: number;
  waBridgeUrl?: string;
}

export interface Product {
  id: string;
  brand?: string;
  name: string;
  shadeVariant?: string;
  materialSkinType?: string;
  rackLocation?: string;
  barcodeEan?: string;
  batchNo?: string;
  hsnCode?: string;
  gstRate?: number;
  taxInclusive?: boolean;
  cat: string;
  unit: string;
  purchasePrice: number;
  price: number;
  minPrice: number;
  mrp: number;
  stock: number;
  alert: number;
  vendor?: string;
  expiry?: string;
  notes?: string;
  image?: string;
  labelCodeType?: LabelCodeType;
}

export interface CartLine {
  itemId: string;
  id: string;
  name: string;
  cat: string;
  unit: string;
  qty: number;
  price: number;
  minPrice: number;
  stock: number | null;
  costEach?: number;
  hsnCode?: string;
  gstRate?: number;
  taxInclusive?: boolean;
}

export interface SaleRecord {
  id: string;
  lineId: string;
  billNo: string;
  date: string;
  time: string;
  itemId: string;
  itemName: string;
  category: string;
  qty: number;
  priceEach: number;
  costEach?: number;
  hsnCode?: string;
  gstRate?: number;
  gstAmount?: number;
  total: number;
  cashPaid: number;
  upiPaid: number;
  discount: number;
  loyaltyRedeemed?: number;
  loyaltyDiscount?: number;
  couponCode: string;
  creditNoteUsed?: string;
  soldBy: string;
  customerName: string;
  customerPhone: string;
  voided?: boolean;
  voidReason?: string;
  voidedBy?: string;
  voidedAt?: string;
}

export interface SalePayload {
  billNo: string;
  customerName: string;
  customerPhone: string;
  lines: Array<{
    itemId: string;
    name: string;
    cat: string;
    qty: number;
    price: number;
    costEach?: number;
    hsnCode?: string;
    gstRate?: number;
    gstAmount?: number;
  }>;
  cash: number;
  upi: number;
  discount?: number;
  loyaltyRedeemed?: number;
  loyaltyDiscount?: number;
  loyaltyPointsPer100?: number;
  couponCode?: string;
  couponId?: string;
  creditNoteId?: string;
  creditNoteNo?: string;
  creditNoteAmount?: number;
}

export interface ParkedBill {
  id: string;
  customerName: string;
  customerPhone?: string;
  time: string;
  items: CartLine[];
  createdBy?: string;
}

export interface TagQueueItem {
  id: string;
  brand: string;
  name: string;
  shadeVariant: string;
  cat: string;
  price: number;
  mrp: number;
  copies: number;
  codeType: LabelCodeType;
}

export interface BridalBooking {
  id: string;
  name: string;
  phone: string;
  bookingType: 'Order' | 'Rental';
  eventDate: string;
  pickupDate: string;
  returnDate: string;
  trialDate?: string;
  measurements?: string;
  items: string;
  linkedSkuIds?: string[];
  status: string;
  total: number;
  advance: number;
  securityDeposit: number;
  depositReturned: boolean;
  notes: string;
  createdAt?: unknown;
}

export interface CustomerProfile {
  id: string;
  name: string;
  phone: string;
  dob?: string;
  anniversary?: string;
  preference?: string;
  segment?: string;
  visits: number;
  spent: number;
  points: number;
}

export interface ReturnRecord {
  id: string;
  creditNoteNo: string;
  date: string;
  time: string;
  billNo: string;
  itemId: string;
  itemName: string;
  qty: number;
  refundAmount: number;
  reason: string;
  condition: 'Resalable' | 'Damaged';
  refundMode: 'Cash Drawer' | 'UPI' | 'Store Credit';
  customerName: string;
  customerPhone: string;
  processedBy: string;
  creditRedeemed: boolean;
  redeemedBillNo?: string;
  loyaltyClawedBack?: number;
}

export interface PromoCoupon {
  id: string;
  code: string;
  title: string;
  type: 'percent' | 'flat';
  value: number;
  minBill: number;
  expiry: string;
  active: boolean;
  usedCount: number;
}

export interface PurchaseLineItem {
  productId: string;
  name: string;
  qty: number;
  unitCost: number;
  totalCost: number;
  batchNo?: string;
  expiry?: string;
}

export interface PurchaseEntry {
  id: string;
  supplier: string;
  invoice: string;
  date: string;
  status: string;
  amount: number;
  paid: number;
  notes: string;
  paymentMode?: string;
  items?: PurchaseLineItem[];
}

export interface SupplierRecord {
  id: string;
  name: string;
  contact: string;
  phone: string;
  city: string;
  terms: string;
  notes: string;
}

export interface StockAuditEntry {
  id: string;
  productId: string;
  name: string;
  system: number;
  actual: number;
  date: string;
  auditedBy: string;
}

export type FinanceAccountKey = 'drawer' | 'bank' | 'upi' | 'vault';

export interface FinanceOpening {
  date: string;
  drawer: number;
  bank: number;
  upi: number;
  vault: number;
}

export interface FinanceBudgetConfig {
  monthlyLimit: number;
  categoryLimits: Record<string, number>;
}

export interface FinanceTx {
  id: string;
  date: string;
  category: string;
  from: string;
  to: string;
  amount: number;
  party: string;
  personId: string;
  reference: string;
  note: string;
  createdBy: string;
}

export interface OwnerProfile {
  name: string;
  phone: string;
  email: string;
  address: string;
  pan: string;
  notes: string;
}

export interface PersonRecord {
  id: string;
  name: string;
  phone: string;
  email: string;
  designation: string;
  ownershipShare: number | '';
  isPartner: boolean;
  isStaff: boolean;
  notes: string;
  active: boolean;
}

export interface FundingEntry {
  id: string;
  date: string;
  type: string;
  personId: string;
  personName: string;
  amount: number;
  reference: string;
  note: string;
  createdBy: string;
}

export interface DayEndReport {
  id: string;
  date: string;
  closedBy: string;
  openingCash: number;
  expectedCash: number;
  closingCash: number;
  cashDiff: number;
  openingUpi: number;
  expectedUpi: number;
  closingUpi: number;
  upiDiff: number;
  openingVault: number;
  closingVault: number;
  sales: number;
  cashSales: number;
  upiSales: number;
  bills: number;
  returns: number;
  expenses: number;
  counts: Record<string, number>;
  closedAt: string;
}

export interface DayEndStatus {
  date: string;
  closed: boolean;
  openingDrawer: number;
  expectedCash: number;
  closingDrawer?: number;
  openingUpi: number;
  expectedUpi: number;
  closingUpi?: number;
  openingVault: number;
  closingVault?: number;
  todaySales: number;
  todayCashSales: number;
  todayUpiSales: number;
  todayBillsCount: number;
  todayReturnsQty: number;
  todayReturnsVal: number;
  todayExpenses: number;
  closing?: DayEndReport;
}

export interface ActivityRecord {
  id: string;
  who: string;
  action: string;
  details: string;
  time: string;
}

export type TabId =
  | 'home'
  | 'sell'
  | 'salesHistory'
  | 'returns'
  | 'offers'
  | 'items'
  | 'suppliers'
  | 'purchases'
  | 'stockAudit'
  | 'bookings'
  | 'customers'
  | 'add'
  | 'dash'
  | 'reports'
  | 'dayend'
  | 'payments'
  | 'capital'
  | 'vault'
  | 'whatsapp'
  | 'staffMgmt'
  | 'activity'
  | 'dbViewer'
  | 'settings';
