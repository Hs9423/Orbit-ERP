import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Chart from 'chart.js/auto';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  ArrowRight,
  Ban,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  IndianRupee,
  KeyRound,
  MessageCircle,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Store,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  ActivityRecord,
  BridalBooking,
  CreatedAccountResult,
  CustomerProfile,
  DayEndReport,
  Product,
  PurchaseEntry,
  PurchaseLineItem,
  ReturnRecord,
  SaleRecord,
  StaffInviteRecord,
  StockAuditEntry,
  StoreConfig,
  SupplierRecord,
  TabId,
  UserRole,
  UserSession,
} from '../types/erp';
import {
  DEFAULT_STORE_CONFIG,
  STORE_CONFIG,
  downloadCsv,
  downloadJson,
  localISODate,
  localISOFromDate,
  money,
  sum,
} from '../lib/storage';
import {
  buildWaMeUrl,
  cleanWhatsAppDigits,
  fetchWaStatus,
  formatPosReceiptMessage,
  sendWaDirectMessage,
} from '../lib/whatsapp';
import { formatAccountHandle, resolveAuthEmail } from '../lib/firebase';
import {
  adjustCustomerPointsDb,
  createStaffAccountByOwnerDb,
  deleteCollectionDocDb,
  saveCollectionDocDb,
  deleteBookingDb,
  deletePurchaseDb,
  deleteSupplierDb,
  effectiveUserRole,
  fetchOwnerCollectionOnce,
  fetchStaffDirectoryDb,
  fetchStoreCollectionOnce,
  inviteStaffDb,
  isBootstrapEmail,
  isPrimaryOwnerSession,
  recordBookingPaymentDb,
  recordPurchasePaymentDb,
  removeUserProfileDb,
  saveBookingDb,
  saveCustomerDb,
  savePurchaseDb,
  saveStockAuditDb,
  saveStoreConfigDb,
  saveSupplierDb,
  seedSampleStoreData,
  subscribeOwnerCollection,
  subscribeStoreCollection,
  syncAccessEmailsAcrossStoreDb,
  toggleStaffInviteDb,
  updateBookingDb,
  updateProductDb,
  updateUserAccessDb,
  voidSaleBillDb,
} from '../lib/db';
import { printBookingSlip, printCustomerReceipt, printDayEndSummary } from '../lib/print';

interface OpsProps {
  user: UserSession;
  storeConfig?: StoreConfig;
  onNavigate: (tab: TabId) => void;
  onToast: (msg: string) => void;
}

export function SalesHistoryView({
  user,
  storeConfig = DEFAULT_STORE_CONFIG,
  onToast,
}: OpsProps) {
  const isOwner = effectiveUserRole(user) === 'Owner';
  const [rows, setRows] = useState<SaleRecord[]>([]);
  const [q, setQ] = useState('');
  const [viewMode, setViewMode] = useState<'bill' | 'line'>('bill');
  const [showVoided, setShowVoided] = useState(false);
  const [voidingBill, setVoidingBill] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [waConnected, setWaConnected] = useState(false);
  const [sendingBillNo, setSendingBillNo] = useState<string | null>(null);

  useEffect(() => {
    fetchWaStatus()
      .then((s) => setWaConnected(s.status === 'connected'))
      .catch(() => setWaConnected(false));
    setLoading(true);
    const unsub = subscribeStoreCollection<SaleRecord>('sales', user, (data) => {
      setRows(
        data.sort((a, b) => (b.date + ' ' + b.time).localeCompare(a.date + ' ' + a.time))
      );
      setLoading(false);
    });
    return unsub;
  }, [user]);

  const filtered = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return rows.filter(
      (x) =>
        (showVoided || x.voided !== true) &&
        (!ql ||
          [x.billNo, x.itemName, x.customerName, x.customerPhone, x.couponCode].some((v) =>
            String(v || '').toLowerCase().includes(ql)
          ))
    );
  }, [rows, q, showVoided]);

  const bills = useMemo(() => {
    const map = new Map<
      string,
      {
        billNo: string;
        date: string;
        time: string;
        customerName: string;
        customerPhone: string;
        soldBy: string;
        cashPaid: number;
        upiPaid: number;
        discount: number;
        loyaltyDiscount: number;
        couponCode: string;
        creditNoteUsed: string;
        voided: boolean;
        voidReason: string;
        lines: SaleRecord[];
        netTotal: number;
      }
    >();
    filtered.forEach((line, idx) => {
      const key = line.billNo || line.lineId || `row-${idx}`;
      const existing = map.get(key);
      if (existing) {
        existing.lines.push(line);
        existing.cashPaid += Number(line.cashPaid) || 0;
        existing.upiPaid += Number(line.upiPaid) || 0;
        existing.discount += Number(line.discount) || 0;
        existing.loyaltyDiscount += Number(line.loyaltyDiscount) || 0;
        existing.netTotal += Number(line.total) || 0;
        if (line.voided) existing.voided = true;
      } else {
        map.set(key, {
          billNo: line.billNo || key,
          date: line.date,
          time: line.time,
          customerName: line.customerName || 'Walk-in',
          customerPhone: line.customerPhone || '',
          soldBy: line.soldBy || '',
          cashPaid: Number(line.cashPaid) || 0,
          upiPaid: Number(line.upiPaid) || 0,
          discount: Number(line.discount) || 0,
          loyaltyDiscount: Number(line.loyaltyDiscount) || 0,
          couponCode: line.couponCode || '',
          creditNoteUsed: line.creditNoteUsed || '',
          voided: line.voided === true,
          voidReason: line.voidReason || '',
          lines: [line],
          netTotal: Number(line.total) || 0,
        });
      }
    });
    return [...map.values()];
  }, [filtered]);

  const printBill = (b: (typeof bills)[number], format: 'thermal' | 'a4') => {
    const subtotal = sum(b.lines, (l) => Number(l.qty) * Number(l.priceEach));
    printCustomerReceipt({
      billNo: b.billNo,
      date: b.date,
      time: b.time,
      customerName: b.customerName,
      customerPhone: b.customerPhone,
      soldBy: b.soldBy,
      lines: b.lines.map((l) => ({
        name: l.itemName,
        qty: l.qty,
        price: l.priceEach,
        hsnCode: l.hsnCode,
        gstRate: l.gstRate,
        gstAmount: l.gstAmount,
      })),
      subtotal,
      discount: b.discount,
      loyaltyDiscount: b.loyaltyDiscount,
      couponCode: b.couponCode,
      creditNoteUsed: b.creditNoteUsed,
      total: b.netTotal,
      cash: b.cashPaid,
      upi: b.upiPaid,
      format,
      storeConfig,
    });
  };

  const waMessageForBill = (b: (typeof bills)[number]) =>
    formatPosReceiptMessage({
      store: storeConfig || STORE_CONFIG,
      billNo: b.billNo,
      date: b.date,
      customerName: b.customerName,
      lines: b.lines.map((l) => ({
        name: l.itemName,
        qty: l.qty,
        total: Number(l.total) || 0,
      })),
      discount: b.discount,
      totalPaid: b.netTotal,
      cashPaid: b.cashPaid,
      upiPaid: b.upiPaid,
    });

  const waUrl = (b: (typeof bills)[number]) =>
    buildWaMeUrl(b.customerPhone, waMessageForBill(b)) ||
    `https://wa.me/?text=${encodeURIComponent(waMessageForBill(b))}`;

  const handleExportGstCsv = () => {
    const activeLines = filtered.filter((x) => x.voided !== true);
    if (!activeLines.length) return onToast('No active sale lines to export');
    downloadCsv(`ladli-gst-sales-${localISODate()}.csv`, [
      [
        'Bill No',
        'Date',
        'Time',
        'Customer',
        'Mobile',
        'Item',
        'HSN',
        'Qty',
        'Rate',
        'Discount',
        'Net Total',
        'GST %',
        'GST Amount',
        'Cash Paid',
        'UPI Paid',
        'Sold By',
      ],
      ...activeLines.map((l) => [
        l.billNo,
        l.date,
        l.time,
        l.customerName,
        l.customerPhone,
        l.itemName,
        l.hsnCode || '',
        l.qty,
        l.priceEach,
        l.discount,
        l.total,
        l.gstRate || 0,
        l.gstAmount || 0,
        l.cashPaid,
        l.upiPaid,
        l.soldBy,
      ]),
    ]);
    onToast('GST Sales CSV exported');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
            Completed Sales & Bills
          </h1>
          <p className="text-xs text-[var(--ink-muted)]">
            Search bills, reprint thermal/A4 GST invoices, export CSV, or void erroneous bills.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportGstCsv}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
          >
            <Download className="h-3.5 w-3.5" />
            Export GST CSV
          </button>
          <div className="flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode('bill')}
              className={`rounded-md px-3 py-1 font-semibold ${
                viewMode === 'bill' ? 'bg-[var(--accent)] text-white' : 'text-[var(--ink-muted)]'
              }`}
            >
              Bill View ({bills.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('line')}
              className={`rounded-md px-3 py-1 font-semibold ${
                viewMode === 'line' ? 'bg-[var(--accent)] text-white' : 'text-[var(--ink-muted)]'
              }`}
            >
              Item Lines ({filtered.length})
            </button>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search bill no, customer, mobile, item or coupon…"
            className="min-w-[220px] flex-1 rounded-lg px-3 py-2 text-xs"
          />
          <label className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-[var(--ink-muted)]">
            <input
              type="checkbox"
              checked={showVoided}
              onChange={(e) => setShowVoided(e.target.checked)}
            />
            Show Voided Bills
          </label>
        </div>
        {loading ? (
          <div className="py-8 text-center text-xs text-[var(--ink-muted)]">Loading sales…</div>
        ) : filtered.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--ink-muted)]">No sales found.</div>
        ) : viewMode === 'bill' ? (
          <div className="space-y-3">
            {bills.slice(0, 120).map((b) => (
              <div
                key={b.billNo}
                className={`rounded-lg border p-3 text-xs ${
                  b.voided
                    ? 'border-[var(--bad)] bg-red-50/40 opacity-75 dark:bg-red-950/20'
                    : 'border-[var(--border)] bg-[var(--bg)]'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="font-data text-sm text-[var(--ink)]">{b.billNo}</b>
                      <span className="text-[var(--ink-muted)]">
                        {b.date} {b.time}
                      </span>
                      {b.voided && (
                        <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-[var(--bad)] dark:bg-red-950/60">
                          VOIDED{b.voidReason ? ` · ${b.voidReason}` : ''}
                        </span>
                      )}
                      {b.lines.some((l) => l.category === 'Miscellaneous' || l.itemId === 'MISC') && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                          Miscellaneous
                        </span>
                      )}
                      {b.couponCode && (
                        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--accent)]">
                          {b.couponCode}
                        </span>
                      )}
                      {b.creditNoteUsed && (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                          Credit: {b.creditNoteUsed}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                      {b.customerName}
                      {b.customerPhone ? ` · ${b.customerPhone}` : ''} · Sold by {b.soldBy || 'Staff'}
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    <b className="text-sm font-extrabold text-[var(--ink)]">{money(b.netTotal)}</b>
                    <div className="text-[10px] text-[var(--ink-muted)]">
                      Cash {money(b.cashPaid)} · UPI {money(b.upiPaid)}
                      {b.discount > 0 ? ` · Disc ${money(b.discount)}` : ''}
                    </div>
                  </div>
                </div>
                <div className="mt-2 divide-y divide-[var(--border)] border-t border-[var(--border)] pt-1.5">
                  {b.lines.map((l) => (
                    <div key={l.id} className="flex justify-between py-1 text-[11px]">
                      <span>
                        {l.itemName} × {l.qty}
                      </span>
                      <span className="tabular-nums font-semibold">{money(l.total)}</span>
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => printBill(b, 'thermal')}
                    className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold hover:border-[var(--accent)]"
                  >
                    <Printer className="h-3 w-3" />
                    80mm Thermal
                  </button>
                  <button
                    type="button"
                    onClick={() => printBill(b, 'a4')}
                    className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold hover:border-[var(--accent)]"
                  >
                    <Printer className="h-3 w-3" />
                    A4 Invoice
                  </button>
                  {waConnected && cleanWhatsAppDigits(b.customerPhone).length >= 10 && (
                    <button
                      type="button"
                      disabled={sendingBillNo === b.billNo}
                      onClick={async () => {
                        setSendingBillNo(b.billNo);
                        try {
                          await sendWaDirectMessage({
                            phone: b.customerPhone,
                            message: waMessageForBill(b),
                            context: `Bill Reprint ${b.billNo}`,
                          });
                          onToast(`Bill ${b.billNo} sent directly via WhatsApp Web`);
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : 'Direct WhatsApp send failed');
                        } finally {
                          setSendingBillNo(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                    >
                      <Send className="h-3 w-3" />
                      {sendingBillNo === b.billNo ? 'Sending…' : 'Send Direct'}
                    </button>
                  )}
                  <a
                    href={waUrl(b)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:border-emerald-500 dark:text-emerald-400"
                  >
                    <MessageCircle className="h-3 w-3" />
                    {waConnected ? 'wa.me' : 'WhatsApp Bill'}
                  </a>
                  {isOwner && !b.voided && (
                    <button
                      type="button"
                      onClick={() => {
                        setVoidingBill(b.billNo);
                        setVoidReason('');
                      }}
                      className="ml-auto inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--bad)] hover:border-[var(--bad)]"
                    >
                      <Ban className="h-3 w-3" />
                      Void Bill
                    </button>
                  )}
                </div>
                {voidingBill === b.billNo && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--bad)] bg-[var(--surface)] p-2.5">
                    <input
                      value={voidReason}
                      onChange={(e) => setVoidReason(e.target.value)}
                      placeholder="Reason for voiding (restores stock & points)…"
                      className="min-w-[180px] flex-1 rounded px-2.5 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={voidBusy}
                      onClick={async () => {
                        setVoidBusy(true);
                        try {
                          await voidSaleBillDb(user, b.billNo, voidReason || 'Cancelled by Owner');
                          setVoidingBill(null);
                          onToast(`${b.billNo} voided and stock restored`);
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : 'Void failed');
                        } finally {
                          setVoidBusy(false);
                        }
                      }}
                      className="rounded bg-[var(--bad)] px-3 py-1 text-xs font-bold text-white disabled:opacity-50"
                    >
                      {voidBusy ? 'Voiding…' : 'Confirm Void'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setVoidingBill(null)}
                      className="rounded border border-[var(--border)] px-2.5 py-1 text-xs"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {filtered.slice(0, 200).map((x, idx) => (
              <div
                key={`${x.lineId || x.billNo || idx}`}
                className="flex items-center justify-between gap-3 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-[var(--ink)]">
                    <span>
                      {x.itemName} · <span className="font-data">Bill {x.billNo}</span>
                    </span>
                    {x.voided && (
                      <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-[var(--bad)]">
                        VOIDED
                      </span>
                    )}
                    {(x.category === 'Miscellaneous' || x.itemId === 'MISC') && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                        Miscellaneous
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    {x.date} {x.time} · {x.customerName || 'Walk-in'} · {x.qty} pcs
                  </div>
                </div>
                <b className="tabular-nums shrink-0 font-bold">{money(x.total)}</b>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const BOOKING_STAGES = [
  'Enquiry',
  'Consultation',
  'Confirmed',
  'Reserved',
  'Ready for pickup',
  'Out on Rental',
  'Returned',
  'Delivered',
  'Cancelled',
];

export function BookingsView({ user, storeConfig = DEFAULT_STORE_CONFIG, onToast }: OpsProps) {
  const today = localISODate();
  const [list, setList] = useState<BridalBooking[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [bookingType, setBookingType] = useState<'Order' | 'Rental'>('Order');
  const [eventDate, setEventDate] = useState('');
  const [trialDate, setTrialDate] = useState('');
  const [pickupDate, setPickupDate] = useState('');
  const [returnDate, setReturnDate] = useState('');
  const [items, setItems] = useState('');
  const [linkedSkuIds, setLinkedSkuIds] = useState<string[]>([]);
  const [skuSearch, setSkuSearch] = useState('');
  const [measurements, setMeasurements] = useState('');
  const [status, setStatus] = useState('Confirmed');
  const [total, setTotal] = useState('');
  const [advance, setAdvance] = useState('0');
  const [securityDeposit, setSecurityDeposit] = useState('0');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [waConnected, setWaConnected] = useState(false);
  const [sendingBookingId, setSendingBookingId] = useState<string | null>(null);

  useEffect(() => {
    fetchWaStatus()
      .then((s) => setWaConnected(s.status === 'connected'))
      .catch(() => setWaConnected(false));
  }, []);

  const [payingBookingId, setPayingBookingId] = useState<string | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payAccount, setPayAccount] = useState<'drawer' | 'upi' | 'bank' | 'vault'>('drawer');
  const [payBusy, setPayBusy] = useState(false);

  useEffect(() => {
    const u1 = subscribeStoreCollection<BridalBooking>('bookings', user, (rows) =>
      setList(rows.sort((a, b) => (b.eventDate || '').localeCompare(a.eventDate || '')))
    );
    const u2 = subscribeStoreCollection<Product>('products', user, setProducts);
    return () => {
      u1();
      u2();
    };
  }, [user]);

  const active = list.filter((b) => !['Delivered', 'Returned', 'Cancelled'].includes(b.status || 'Confirmed'));
  const totalVal = sum(list, (b) => b.total);
  const totalAdv = sum(list, (b) => b.advance);
  const totalDue = sum(list, (b) => Math.max(0, (Number(b.total) || 0) - (Number(b.advance) || 0)));

  const skuCandidates = useMemo(() => {
    const q = skuSearch.trim().toLowerCase();
    if (!q) return [];
    return products
      .filter((p) => [p.name, p.id, p.brand, p.cat].some((v) => String(v || '').toLowerCase().includes(q)))
      .slice(0, 8);
  }, [products, skuSearch]);

  const conflictWarnings = useMemo(() => {
    if (!linkedSkuIds.length) return [];
    const targetStart = pickupDate || eventDate;
    const targetEnd = (bookingType === 'Rental' ? returnDate : '') || eventDate || pickupDate;
    if (!targetStart) return [];
    const warnings: string[] = [];
    active.forEach((b) => {
      const bIds = b.linkedSkuIds || [];
      const overlapIds = linkedSkuIds.filter((id) => bIds.includes(id));
      if (!overlapIds.length) return;
      const bStart = b.pickupDate || b.eventDate;
      const bEnd = (b.bookingType === 'Rental' ? b.returnDate : '') || b.eventDate || b.pickupDate;
      if (!bStart) return;
      if (targetStart <= (bEnd || bStart) && (targetEnd || targetStart) >= bStart) {
        warnings.push(`${overlapIds.join(', ')} already reserved for ${b.name} (${bStart}${bEnd && bEnd !== bStart ? ` to ${bEnd}` : ''})`);
      }
    });
    return warnings;
  }, [linkedSkuIds, pickupDate, eventDate, returnDate, bookingType, active]);

  const filtered = list.filter((b) => {
    const q = search.trim().toLowerCase();
    return !q || [b.name, b.phone, b.items, b.bookingType].some((v) => String(v || '').toLowerCase().includes(q));
  });

  const toggleLinkedSku = (p: Product) => {
    setLinkedSkuIds((prev) => {
      const exists = prev.includes(p.id);
      const next = exists ? prev.filter((id) => id !== p.id) : [...prev, p.id];
      if (!exists) {
        setItems((cur) => (cur.trim() ? `${cur.trim()}, ${p.name}` : p.name));
        if (!total) setTotal(String(p.price || ''));
      }
      return next;
    });
  };

  const handleSave = async () => {
    const totNum = Number(total) || 0;
    const advNum = Number(advance) || 0;
    const depNum = bookingType === 'Rental' ? Math.max(0, Number(securityDeposit) || 0) : 0;
    if (!name.trim() || !items.trim()) {
      return onToast('Enter customer name and selected products');
    }
    if (advNum > totNum && totNum > 0) {
      return onToast('Advance cannot exceed booking total');
    }
    setSaving(true);
    try {
      await saveBookingDb(user, {
        name: name.trim(),
        phone: phone.trim(),
        bookingType,
        eventDate,
        trialDate,
        pickupDate,
        returnDate: bookingType === 'Rental' ? returnDate : '',
        measurements: measurements.trim(),
        items: items.trim(),
        linkedSkuIds,
        status,
        total: totNum,
        advance: advNum,
        securityDeposit: depNum,
        depositReturned: false,
        notes: notes.trim(),
      });
      setName('');
      setPhone('');
      setItems('');
      setLinkedSkuIds([]);
      setSkuSearch('');
      setTrialDate('');
      setMeasurements('');
      setTotal('');
      setAdvance('0');
      setSecurityDeposit('0');
      setReturnDate('');
      setNotes('');
      onToast('Bridal booking saved to Cloudflare D1');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save booking');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
          Bridal Studio &amp; Jewellery Rentals
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Manage bridal orders, rentals, trial fittings, linked SKUs, payments &amp; printable slips.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Active Bookings</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{active.length}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Total Value</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(totalVal)}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Advance Collected</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(totalAdv)}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Balance Due</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(totalDue)}</div>
        </div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">New Bridal Order / Rental</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Booking Type
            </label>
            <select
              value={bookingType}
              onChange={(e) => setBookingType(e.target.value as 'Order' | 'Rental')}
              className="w-full rounded-lg px-3 py-2 text-xs font-semibold"
            >
              <option value="Order">Bridal Purchase Order</option>
              <option value="Rental">Bridal Set / Jewellery Rental</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Bride / Customer Name *
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              WhatsApp Mobile *
            </label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Wedding / Event Date
            </label>
            <input
              type="date"
              value={eventDate}
              onChange={(e) => setEventDate(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Trial / Fitting Date
            </label>
            <input
              type="date"
              value={trialDate}
              onChange={(e) => setTrialDate(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Pickup Date
            </label>
            <input
              type="date"
              value={pickupDate}
              onChange={(e) => setPickupDate(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          {bookingType === 'Rental' ? (
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Return Due Date
              </label>
              <input
                type="date"
                value={returnDate}
                onChange={(e) => setReturnDate(e.target.value)}
                className="w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
          ) : (
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Booking Status
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full rounded-lg px-3 py-2 text-xs"
              >
                {BOOKING_STAGES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </div>
          )}
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Link Catalogue SKUs (for date conflict detection)
            </label>
            <input
              value={skuSearch}
              onChange={(e) => setSkuSearch(e.target.value)}
              placeholder="Type product name or SKU to link…"
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
            {skuCandidates.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1">
                {skuCandidates.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => toggleLinkedSku(p)}
                    className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
                      linkedSkuIds.includes(p.id)
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border)] bg-[var(--bg)]'
                    }`}
                  >
                    + {p.name} ({p.id})
                  </button>
                ))}
              </div>
            )}
            {linkedSkuIds.length > 0 && (
              <div className="mt-1 text-[11px] text-[var(--ink-muted)]">
                Linked SKUs: {linkedSkuIds.join(', ')}
              </div>
            )}
          </div>
          {conflictWarnings.length > 0 && (
            <div className="sm:col-span-2 lg:col-span-3 rounded-lg border border-amber-400 bg-amber-50 p-2.5 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              <b>Schedule Overlap Warning:</b> {conflictWarnings.join(' · ')}
            </div>
          )}
          <div className="sm:col-span-2 lg:col-span-3">
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Selected / Reserved Products *
            </label>
            <input
              value={items}
              onChange={(e) => setItems(e.target.value)}
              placeholder="Product names or SKUs"
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Total Package / Rent (₹)
            </label>
            <input
              type="number"
              min="0"
              value={total}
              onChange={(e) => setTotal(e.target.value)}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Advance Received (₹)
            </label>
            <input
              type="number"
              min="0"
              value={advance}
              onChange={(e) => setAdvance(e.target.value)}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          {bookingType === 'Rental' && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Refundable Security Deposit (₹)
              </label>
              <input
                type="number"
                min="0"
                value={securityDeposit}
                onChange={(e) => setSecurityDeposit(e.target.value)}
                className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
          )}
          <div className="sm:col-span-2 lg:col-span-3">
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Sizing / Bangle Pads / Fitting Measurements
            </label>
            <input
              value={measurements}
              onChange={(e) => setMeasurements(e.target.value)}
              placeholder="e.g. Chura size 2.4, Blouse 36, Choker length adjust"
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Notes / Preferences
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="mt-4 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save Bridal Booking'}
        </button>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold text-[var(--ink)]">Booking Pipeline ({list.length})</h2>
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search customer, phone, type or product…"
          className="mb-3 w-full rounded-lg px-3 py-2 text-xs"
        />
        {filtered.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--ink-muted)]">No matching bookings.</div>
        ) : (
          <div className="space-y-3">
            {filtered.map((b) => {
              const due = Math.max(0, (Number(b.total) || 0) - (Number(b.advance) || 0));
              const isOverdue =
                b.bookingType === 'Rental' &&
                Boolean(b.returnDate) &&
                b.returnDate < today &&
                !['Returned', 'Delivered', 'Cancelled'].includes(b.status || '');
              const digits = cleanWhatsAppDigits(b.phone);
              const reminderText = `Namaste ${b.name}, friendly reminder from *${storeConfig.name || STORE_CONFIG.name}* regarding your bridal ${b.bookingType.toLowerCase()} (${b.items}). Event: ${b.eventDate || 'TBD'}. Balance due: ₹${due}.`;
              const waHref =
                digits.length >= 10
                  ? `https://wa.me/${digits}?text=${encodeURIComponent(reminderText)}`
                  : '';

              return (
                <div
                  key={b.id}
                  className={`rounded-lg border p-3.5 text-xs ${
                    isOverdue
                      ? 'border-[var(--bad)] bg-red-50/40 dark:bg-red-950/20'
                      : 'border-[var(--border)] bg-[var(--bg)]'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <b className="text-sm text-[var(--ink)]">{b.name}</b>
                        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--accent)]">
                          {b.bookingType || 'Order'}
                        </span>
                        {isOverdue && (
                          <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-[var(--bad)] dark:bg-red-950/60">
                            OVERDUE RETURN
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)]">
                        {b.phone || 'No phone'} · Event {b.eventDate || 'TBD'}
                        {b.trialDate ? ` · Trial ${b.trialDate}` : ''} · Pickup {b.pickupDate || 'TBD'}
                        {b.bookingType === 'Rental' && b.returnDate ? ` · Return ${b.returnDate}` : ''}
                      </div>
                    </div>
                    <span className="font-semibold text-[var(--accent)]">{b.status}</span>
                  </div>
                  <div className="mt-2 font-medium">{b.items}</div>
                  {b.measurements && (
                    <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                      Sizing: {b.measurements}
                    </div>
                  )}
                  {b.notes && <div className="mt-0.5 text-[var(--ink-muted)]">{b.notes}</div>}
                  <div className="mt-2.5 grid grid-cols-2 gap-2 tabular-nums sm:grid-cols-4">
                    <div>
                      <span className="text-[10px] text-[var(--ink-muted)]">Total: </span>
                      <b>{money(b.total)}</b>
                    </div>
                    <div>
                      <span className="text-[10px] text-[var(--ink-muted)]">Advance: </span>
                      <b>{money(b.advance)}</b>
                    </div>
                    <div>
                      <span className="text-[10px] text-[var(--ink-muted)]">Balance: </span>
                      <b>{money(due)}</b>
                    </div>
                    {b.bookingType === 'Rental' && (
                      <div>
                        <span className="text-[10px] text-[var(--ink-muted)]">Deposit: </span>
                        <b>
                          {money(b.securityDeposit || 0)}{' '}
                          {b.depositReturned ? '(Returned)' : '(Held)'}
                        </b>
                      </div>
                    )}
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <select
                      value={b.status}
                      onChange={async (e) => {
                        try {
                          await updateBookingDb(b.id, { status: e.target.value });
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : 'Status update failed');
                        }
                      }}
                      className="min-w-[140px] flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                    >
                      {BOOKING_STAGES.map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>
                    {due > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setPayingBookingId(b.id);
                          setPayAmount(String(due));
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
                      >
                        <IndianRupee className="h-3 w-3" />
                        Collect Balance
                      </button>
                    )}
                    {b.bookingType === 'Rental' && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            if (!b.depositReturned && (Number(b.securityDeposit) || 0) > 0) {
                              await recordBookingPaymentDb(user, b, {
                                refundDeposit: true,
                                account: 'drawer',
                              });
                            } else {
                              await updateBookingDb(b.id, {
                                depositReturned: !b.depositReturned,
                                status: !b.depositReturned ? 'Returned' : b.status,
                              });
                            }
                            onToast(!b.depositReturned ? 'Marked returned & deposit refunded' : 'Deposit marked held');
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'Could not update deposit');
                          }
                        }}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
                      >
                        {b.depositReturned ? 'Deposit Returned' : 'Return & Refund Deposit'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => printBookingSlip(b)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
                    >
                      <Printer className="h-3 w-3" />
                      Print Slip
                    </button>
                    {waHref && (
                      <>
                        {waConnected && (
                          <button
                            type="button"
                            disabled={sendingBookingId === b.id}
                            onClick={async () => {
                              setSendingBookingId(b.id);
                              try {
                                await sendWaDirectMessage({
                                  phone: b.phone,
                                  message: reminderText,
                                  context: `Bridal ${b.bookingType}`,
                                });
                                onToast(`Bridal reminder sent directly to ${b.name}`);
                              } catch (err) {
                                onToast(err instanceof Error ? err.message : 'Send failed');
                              } finally {
                                setSendingBookingId(null);
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                          >
                            <Send className="h-3 w-3" />
                            {sendingBookingId === b.id ? 'Sending…' : 'Send Direct'}
                          </button>
                        )}
                        <a
                          href={waHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400"
                        >
                          <MessageCircle className="h-3 w-3" />
                          {waConnected ? 'wa.me' : 'WhatsApp'}
                        </a>
                      </>
                    )}
                    {confirmDeleteId === b.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await deleteBookingDb(b.id);
                              setConfirmDeleteId(null);
                              onToast('Booking deleted');
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : 'Delete failed');
                            }
                          }}
                          className="rounded-lg bg-[var(--bad)] px-2.5 py-1.5 text-xs font-bold text-white"
                        >
                          Confirm Remove
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-lg border border-[var(--border)] px-2 py-1.5 text-xs"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(b.id)}
                        className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--bad)]"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  {payingBookingId === b.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--accent)] bg-[var(--surface)] p-2.5">
                      <input
                        type="number"
                        min="1"
                        max={due}
                        value={payAmount}
                        onChange={(e) => setPayAmount(e.target.value)}
                        className="tabular-nums w-28 rounded px-2.5 py-1 text-xs"
                      />
                      <select
                        value={payAccount}
                        onChange={(e) => setPayAccount(e.target.value as 'drawer' | 'upi' | 'bank' | 'vault')}
                        className="rounded px-2.5 py-1 text-xs"
                      >
                        <option value="drawer">Cash Drawer</option>
                        <option value="upi">UPI</option>
                        <option value="bank">Bank</option>
                        <option value="vault">Vault</option>
                      </select>
                      <button
                        type="button"
                        disabled={payBusy}
                        onClick={async () => {
                          setPayBusy(true);
                          try {
                            await recordBookingPaymentDb(user, b, {
                              addAdvance: Number(payAmount) || 0,
                              account: payAccount,
                            });
                            setPayingBookingId(null);
                            onToast('Booking payment recorded');
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'Payment failed');
                          } finally {
                            setPayBusy(false);
                          }
                        }}
                        className="rounded bg-[var(--accent)] px-3 py-1 text-xs font-bold text-white disabled:opacity-50"
                      >
                        {payBusy ? 'Saving…' : 'Record Payment'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPayingBookingId(null)}
                        className="rounded border border-[var(--border)] px-2.5 py-1 text-xs"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function CustomersView({
  user,
  storeConfig = DEFAULT_STORE_CONFIG,
  onToast,
}: OpsProps) {
  const [customers, setCustomers] = useState<CustomerProfile[]>([]);
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerProfile | null>(null);
  const [pointsDraft, setPointsDraft] = useState('');

  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [dob, setDob] = useState('');
  const [ann, setAnn] = useState('');
  const [pref, setPref] = useState('Not specified');
  const [segment, setSegment] = useState('Regular');
  const [saving, setSaving] = useState(false);
  const [waConnected, setWaConnected] = useState(false);
  const [waQuickBusy, setWaQuickBusy] = useState(false);

  useEffect(() => {
    fetchWaStatus()
      .then((s) => setWaConnected(s.status === 'connected'))
      .catch(() => setWaConnected(false));
    const unsubCust = subscribeStoreCollection<CustomerProfile>('customers', user, setCustomers);
    const unsubSales = subscribeStoreCollection<SaleRecord>('sales', user, setSales);
    return () => {
      unsubCust();
      unsubSales();
    };
  }, [user]);

  const upcomingMmDd = useMemo(() => {
    const set = new Set<string>();
    const today = new Date();
    for (let i = 0; i <= 7; i++) {
      const d = new Date(today);
      d.setDate(today.getDate() + i);
      set.add(`${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
    }
    return set;
  }, []);

  const getTier = (spent: number) => {
    if (spent >= (storeConfig.vipTierSpend || 25000)) return 'VIP';
    if (spent >= (storeConfig.goldTierSpend || 10000)) return 'Gold';
    return 'Silver';
  };

  const custs = useMemo(
    () =>
      [...customers]
        .sort((a, b) => (b.spent || 0) - (a.spent || 0))
        .filter((c) => {
          const q = search.trim().toLowerCase();
          return !q || [c.name, c.phone, c.segment].some((v) => String(v || '').toLowerCase().includes(q));
        }),
    [customers, search]
  );

  const selectedBills = useMemo(() => {
    if (!selectedCustomer) return [];
    const targetPhone = selectedCustomer.phone.replace(/\D/g, '').slice(-10);
    const map = new Map<string, { billNo: string; date: string; total: number; items: string[] }>();
    sales
      .filter((s) => !s.voided && s.customerPhone.replace(/\D/g, '').slice(-10) === targetPhone)
      .forEach((s) => {
        const cur = map.get(s.billNo) || { billNo: s.billNo, date: s.date, total: 0, items: [] };
        cur.total += Number(s.total) || 0;
        cur.items.push(`${s.itemName} × ${s.qty}`);
        map.set(s.billNo, cur);
      });
    return [...map.values()].sort((a, b) => b.date.localeCompare(a.date));
  }, [selectedCustomer, sales]);

  const handleExportCsv = () => {
    if (!custs.length) return onToast('No customers to export');
    downloadCsv(`customers-${localISODate()}.csv`, [
      ['Name', 'Phone', 'Tier', 'Segment', 'Visits', 'Total Spent', 'Loyalty Points', 'Birthday', 'Anniversary', 'Preference'],
      ...custs.map((c) => [
        c.name,
        c.phone,
        getTier(Number(c.spent) || 0),
        c.segment || 'Regular',
        c.visits || 0,
        c.spent || 0,
        c.points || 0,
        c.dob || '',
        c.anniversary || '',
        c.preference || '',
      ]),
    ]);
    onToast(`Exported ${custs.length} customer(s)`);
  };

  const handleSave = async () => {
    const cleanPhone = phone.replace(/\D/g, '');
    if (!name.trim() || cleanPhone.length < 10) {
      return onToast('Enter a customer name and valid 10-digit mobile number');
    }
    setSaving(true);
    try {
      await saveCustomerDb(user, {
        name: name.trim(),
        phone: cleanPhone,
        dob,
        anniversary: ann,
        preference: pref,
        segment,
      });
      setName('');
      setPhone('');
      setDob('');
      setAnn('');
      onToast('Customer profile saved to Cloudflare D1');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save customer');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
          Customers & Loyalty
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Customer profiles, click-through purchase history, and loyalty point adjustments.
        </p>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Add / Update Customer Profile</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Customer Name *
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Mobile Number *
            </label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Birthday</label>
            <input
              type="date"
              value={dob}
              onChange={(e) => setDob(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Anniversary
            </label>
            <input
              type="date"
              value={ann}
              onChange={(e) => setAnn(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Preferred Category
            </label>
            <select
              value={pref}
              onChange={(e) => setPref(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            >
              <option>Not specified</option>
              <option>Bridal Jewellery</option>
              <option>Artificial Jewellery</option>
              <option>Cosmetics</option>
              <option>Skincare</option>
              <option>Hair Accessories</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Segment</label>
            <select
              value={segment}
              onChange={(e) => setSegment(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            >
              <option>Regular</option>
              <option>VIP</option>
              <option>Bridal</option>
              <option>New</option>
            </select>
          </div>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="mt-4 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save Customer Profile'}
        </button>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[var(--ink)]">
              Customer Directory ({custs.length})
            </h2>
            <span className="text-[11px] text-[var(--ink-muted)]">
              Tap any customer to view history · Tiers: Gold ≥ {money(storeConfig.goldTierSpend || 10000)}, VIP ≥ {money(storeConfig.vipTierSpend || 25000)}
            </span>
          </div>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name, mobile or segment…"
          className="mb-3 w-full rounded-lg px-3 py-2 text-xs"
        />
        {custs.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--ink-muted)]">No customers found.</div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {custs.map((c) => {
              const tier = getTier(Number(c.spent) || 0);
              const hasSoonDob = Boolean(c.dob && upcomingMmDd.has(c.dob.slice(5, 10)));
              const hasSoonAnn = Boolean(c.anniversary && upcomingMmDd.has(c.anniversary.slice(5, 10)));
              return (
                <div
                  key={c.id}
                  onClick={() => {
                    setSelectedCustomer(c);
                    setPointsDraft(String(c.points || 0));
                  }}
                  className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-2.5 text-xs hover:bg-[var(--bg)]"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <b className="text-[var(--ink)]">{c.name}</b>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          tier === 'VIP'
                            ? 'bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-200'
                            : tier === 'Gold'
                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200'
                            : 'bg-[var(--bg)] text-[var(--ink-muted)]'
                        }`}
                      >
                        {tier}
                      </span>
                      {(hasSoonDob || hasSoonAnn) && (
                        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--accent)]">
                          {hasSoonDob ? 'Birthday Soon' : 'Anniversary Soon'}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--ink-muted)]">
                      {c.phone} · {c.visits || 0} visits · Spent {money(c.spent || 0)}
                    </div>
                    <div className="text-[11px] text-[var(--ink-muted)]">
                      {c.segment} · Preference: {c.preference || 'Not specified'}
                      {c.dob ? ` · Birthday ${c.dob}` : ''}
                      {c.anniversary ? ` · Anniversary ${c.anniversary}` : ''}
                    </div>
                  </div>
                  <span className="tabular-nums font-bold text-[var(--accent)]">
                    {c.points || 0} pts
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {selectedCustomer && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setSelectedCustomer(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[var(--ink)]">{selectedCustomer.name}</h3>
                <p className="font-data text-xs text-[var(--ink-muted)]">
                  {selectedCustomer.phone} · {selectedCustomer.segment || 'Regular'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCustomer(null)}
                className="rounded-lg border border-[var(--border)] p-1.5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-4 grid grid-cols-3 gap-2 text-xs tabular-nums">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
                <div className="text-[10px] text-[var(--ink-muted)]">Visits</div>
                <b className="text-sm">{selectedCustomer.visits || 0}</b>
              </div>
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
                <div className="text-[10px] text-[var(--ink-muted)]">Lifetime Spend</div>
                <b className="text-sm">{money(selectedCustomer.spent || 0)}</b>
              </div>
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
                <div className="text-[10px] text-[var(--ink-muted)]">Loyalty Points</div>
                <b className="text-sm text-[var(--accent)]">{selectedCustomer.points || 0} pts</b>
              </div>
            </div>

            <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 text-xs">
              <label className="font-semibold">Adjust Points:</label>
              <input
                type="number"
                min="0"
                value={pointsDraft}
                onChange={(e) => setPointsDraft(e.target.value)}
                className="tabular-nums w-24 rounded-lg px-2.5 py-1 text-xs"
              />
              <button
                type="button"
                onClick={async () => {
                  const pts = Math.max(0, Math.round(Number(pointsDraft) || 0));
                  try {
                    await adjustCustomerPointsDb(selectedCustomer.id, pts);
                    setSelectedCustomer((prev) => (prev ? { ...prev, points: pts } : null));
                    onToast('Loyalty points updated');
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Update failed');
                  }
                }}
                className="rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-bold text-white"
              >
                Save Points
              </button>
              <div className="ml-auto flex items-center gap-1.5">
                {waConnected && cleanWhatsAppDigits(selectedCustomer.phone).length >= 10 && (
                  <button
                    type="button"
                    disabled={waQuickBusy}
                    onClick={async () => {
                      setWaQuickBusy(true);
                      try {
                        await sendWaDirectMessage({
                          phone: selectedCustomer.phone,
                          message: `Namaste ${selectedCustomer.name}! Special festive offers & new bridal arrivals await you at *${storeConfig.name || STORE_CONFIG.name}*. You have ${selectedCustomer.points || 0} loyalty points ready to redeem!`,
                          context: 'Customer Greeting',
                        });
                        onToast(`WhatsApp greeting sent directly to ${selectedCustomer.name}`);
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Direct send failed');
                      } finally {
                        setWaQuickBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {waQuickBusy ? 'Sending…' : 'Send Direct'}
                  </button>
                )}
                <a
                  href={`https://wa.me/91${selectedCustomer.phone.replace(/\D/g, '').slice(-10)}?text=${encodeURIComponent(
                    `Namaste ${selectedCustomer.name}! Special festive offers & new bridal arrivals await you at ${storeConfig.name || STORE_CONFIG.name}.`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 font-semibold text-emerald-700 dark:text-emerald-400"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  {waConnected ? 'wa.me' : 'WhatsApp'}
                </a>
              </div>
            </div>

            <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
              Purchase History ({selectedBills.length} bills)
            </h4>
            {selectedBills.length === 0 ? (
              <div className="py-4 text-center text-xs text-[var(--ink-muted)]">
                No linked POS bills found yet for this mobile number.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)]">
                {selectedBills.map((b) => (
                  <div key={b.billNo} className="py-2 text-xs">
                    <div className="flex justify-between font-bold">
                      <span className="font-data">{b.billNo}</span>
                      <span className="tabular-nums">{money(b.total)}</span>
                    </div>
                    <div className="text-[11px] text-[var(--ink-muted)]">
                      {b.date} · {b.items.join(', ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function SuppliersView({ user, onToast }: OpsProps) {
  const [rows, setRows] = useState<SupplierRecord[]>([]);
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('');
  const [terms, setTerms] = useState('Immediate');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDelId, setConfirmDelId] = useState<string | null>(null);

  useEffect(() => {
    return subscribeStoreCollection<SupplierRecord>('suppliers', user, setRows);
  }, [user]);

  const handleSave = async () => {
    if (!name.trim()) return onToast('Supplier name is required');
    setSaving(true);
    try {
      await saveSupplierDb(user, {
        name: name.trim(),
        contact: contact.trim(),
        phone: phone.trim(),
        city: city.trim(),
        terms,
        notes: notes.trim(),
      });
      setName('');
      setContact('');
      setPhone('');
      setCity('');
      setNotes('');
      onToast('Supplier added to Cloudflare D1');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not add supplier');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
          Supplier Directory
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Keep supplier contacts and payment terms organised.
        </p>
      </div>
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Add Supplier</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Supplier / Business Name *
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Contact Person
            </label>
            <input
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Phone / WhatsApp
            </label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">City</label>
            <input
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Payment Terms
            </label>
            <select
              value={terms}
              onChange={(e) => setTerms(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            >
              <option>Immediate</option>
              <option>7 days</option>
              <option>15 days</option>
              <option>30 days</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Notes</label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="mt-4 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
        >
          {saving ? 'Adding…' : 'Add Supplier'}
        </button>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">
          Saved Suppliers ({rows.length})
        </h2>
        {rows.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
            No suppliers added yet.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {rows.map((x) => (
              <div key={x.id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                <div>
                  <b>{x.name}</b>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    {x.contact} · {x.city} · {x.phone}
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    Terms: {x.terms} {x.notes ? `· ${x.notes}` : ''}
                  </div>
                </div>
                {confirmDelId === x.id ? (
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await deleteSupplierDb(x.id);
                          setConfirmDelId(null);
                          onToast('Supplier removed');
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : 'Delete failed');
                        }
                      }}
                      className="rounded bg-[var(--bad)] px-2.5 py-1 text-[11px] font-bold text-white"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelId(null)}
                      className="rounded border border-[var(--border)] px-2 py-1 text-[11px]"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelId(x.id)}
                    className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs font-semibold text-[var(--bad)]"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function PurchasesView({ user, onToast }: OpsProps) {
  const [rows, setRows] = useState<PurchaseEntry[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [supplier, setSupplier] = useState('');
  const [invoice, setInvoice] = useState('');
  const [date, setDate] = useState(localISODate);
  const [status, setStatus] = useState('Received');
  const [amount, setAmount] = useState('');
  const [paidNow, setPaidNow] = useState('0');
  const [paymentMode, setPaymentMode] = useState<'drawer' | 'upi' | 'bank' | 'vault' | 'credit'>('drawer');
  const [notes, setNotes] = useState('');
  const [grnItems, setGrnItems] = useState<PurchaseLineItem[]>([]);
  const [pickProductId, setPickProductId] = useState('');
  const [pickQty, setPickQty] = useState('1');
  const [pickCost, setPickCost] = useState('');
  const [pickBatch, setPickBatch] = useState('');
  const [pickExpiry, setPickExpiry] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDelId, setConfirmDelId] = useState<string | null>(null);
  const [payingPurId, setPayingPurId] = useState<string | null>(null);
  const [payDueAmt, setPayDueAmt] = useState('');
  const [payDueMode, setPayDueMode] = useState<'drawer' | 'upi' | 'bank' | 'vault'>('drawer');
  const [payDueBusy, setPayDueBusy] = useState(false);

  useEffect(() => {
    const u1 = subscribeStoreCollection<PurchaseEntry>('purchases', user, (d) =>
      setRows(d.sort((a, b) => (b.date || '').localeCompare(a.date || '')))
    );
    const u2 = subscribeStoreCollection<SupplierRecord>('suppliers', user, setSuppliers);
    const u3 = subscribeStoreCollection<Product>('products', user, setProducts);
    return () => {
      u1();
      u2();
      u3();
    };
  }, [user]);

  const totalInvoiced = sum(rows, (x) => x.amount);
  const totalPaid = sum(rows, (x) => x.paid);

  const handleAddGrnLine = () => {
    const prod = products.find((p) => p.id === pickProductId);
    const qty = Math.max(0.01, Number(pickQty) || 0);
    const unitCost = Math.max(0, Number(pickCost) || Number(prod?.purchasePrice) || 0);
    if (!prod || qty <= 0) return onToast('Select a product and quantity');
    const lineTotal = Number((qty * unitCost).toFixed(2));
    const next: PurchaseLineItem[] = [
      ...grnItems,
      {
        productId: prod.id,
        name: prod.name,
        qty,
        unitCost,
        totalCost: lineTotal,
        batchNo: pickBatch.trim() || undefined,
        expiry: pickExpiry || undefined,
      },
    ];
    setGrnItems(next);
    setAmount(String(Number(sum(next, (x) => x.totalCost).toFixed(2))));
    setPickProductId('');
    setPickQty('1');
    setPickCost('');
    setPickBatch('');
    setPickExpiry('');
  };

  const handleSave = async () => {
    const amt = Number(amount) || 0;
    const pd = paymentMode === 'credit' ? 0 : Number(paidNow) || 0;
    if (!supplier.trim() || amt <= 0) return onToast('Enter supplier and invoice amount');
    if (pd > amt) return onToast('Paid amount cannot exceed invoice amount');
    setSaving(true);
    try {
      await savePurchaseDb(user, {
        supplier: supplier.trim(),
        invoice: invoice.trim(),
        date,
        status,
        amount: amt,
        paid: pd,
        paymentMode,
        items: grnItems,
        notes: notes.trim(),
      });
      setInvoice('');
      setAmount('');
      setPaidNow('0');
      setPaymentMode('drawer');
      setGrnItems([]);
      setNotes('');
      onToast(
        grnItems.length && (status === 'Received' || status === 'Partially received')
          ? `GRN saved & ${grnItems.length} SKU(s) restocked`
          : 'Purchase entry saved to Cloudflare D1'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save purchase');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
          Purchases & Goods Received (GRN)
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Record supplier invoices, auto-restock catalogue SKUs with cost/batch/expiry, and settle vendor payables.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Entries</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{rows.length}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Total Invoiced</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(totalInvoiced)}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Paid</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(totalPaid)}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Balance Due</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold text-[var(--bad)]">
            {money(totalInvoiced - totalPaid)}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Record a Purchase / GRN</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Supplier *
            </label>
            <input
              list="purSupList"
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
            <datalist id="purSupList">
              {suppliers.map((s) => (
                <option key={s.id} value={s.name} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Invoice Number
            </label>
            <input
              value={invoice}
              onChange={(e) => setInvoice(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Purchase Date
            </label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Status</label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            >
              <option>Received</option>
              <option>Partially received</option>
              <option>Pending</option>
            </select>
          </div>
        </div>

        {/* Itemized GRN Line Builder */}
        <div className="mt-4 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-bold text-[var(--ink)]">
              GRN Itemized Stock Restock (Optional)
            </span>
            <span className="text-[11px] text-[var(--ink-muted)]">
              Received/Partial status auto-increments SKU stock &amp; updates cost
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-6">
            <select
              value={pickProductId}
              onChange={(e) => {
                const pid = e.target.value;
                setPickProductId(pid);
                const found = products.find((p) => p.id === pid);
                if (found) setPickCost(String(found.purchasePrice || ''));
              }}
              className="rounded-lg px-2.5 py-1.5 text-xs sm:col-span-2"
            >
              <option value="">Select catalogue SKU…</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.id}) · Stock {p.stock}
                </option>
              ))}
            </select>
            <input
              type="number"
              min="0.01"
              step="0.01"
              value={pickQty}
              onChange={(e) => setPickQty(e.target.value)}
              placeholder="Qty"
              className="tabular-nums rounded-lg px-2.5 py-1.5 text-xs"
            />
            <input
              type="number"
              min="0"
              step="0.01"
              value={pickCost}
              onChange={(e) => setPickCost(e.target.value)}
              placeholder="Unit Cost ₹"
              className="tabular-nums rounded-lg px-2.5 py-1.5 text-xs"
            />
            <input
              value={pickBatch}
              onChange={(e) => setPickBatch(e.target.value)}
              placeholder="Batch (opt)"
              className="rounded-lg px-2.5 py-1.5 text-xs"
            />
            <div className="flex gap-1.5">
              <input
                type="date"
                value={pickExpiry}
                onChange={(e) => setPickExpiry(e.target.value)}
                title="Expiry date"
                className="min-w-0 flex-1 rounded-lg px-2 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={handleAddGrnLine}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-bold text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </div>
          </div>

          {grnItems.length > 0 && (
            <div className="mt-2.5 divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3">
              {grnItems.map((it, idx) => (
                <div key={`${it.productId}-${idx}`} className="flex items-center justify-between gap-2 py-2 text-xs">
                  <div>
                    <b>{it.name}</b>{' '}
                    <span className="font-data text-[11px] text-[var(--ink-muted)]">({it.productId})</span>
                    <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {it.qty} × {money(it.unitCost)}
                      {it.batchNo ? ` · Batch ${it.batchNo}` : ''}
                      {it.expiry ? ` · Exp ${it.expiry}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 tabular-nums">
                    <b>{money(it.totalCost)}</b>
                    <button
                      type="button"
                      onClick={() => {
                        const next = grnItems.filter((_, i) => i !== idx);
                        setGrnItems(next);
                        if (next.length) setAmount(String(Number(sum(next, (x) => x.totalCost).toFixed(2))));
                      }}
                      className="text-[var(--bad)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Invoice Amount (₹) *
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Payment Account
            </label>
            <select
              value={paymentMode}
              onChange={(e) => {
                const m = e.target.value as 'drawer' | 'upi' | 'bank' | 'vault' | 'credit';
                setPaymentMode(m);
                if (m === 'credit') setPaidNow('0');
              }}
              className="w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="drawer">Cash Drawer</option>
              <option value="upi">UPI</option>
              <option value="bank">Bank</option>
              <option value="vault">Vault</option>
              <option value="credit">On Credit (Unpaid)</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Paid Now (₹)
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              disabled={paymentMode === 'credit'}
              value={paymentMode === 'credit' ? '0' : paidNow}
              onChange={(e) => setPaidNow(e.target.value)}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs disabled:opacity-60"
            />
          </div>
          <div className="sm:col-span-3">
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Notes / Items Summary
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="mt-4 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save Purchase Entry'}
        </button>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Purchase Register</h2>
        {rows.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
            No purchase entries yet.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {rows.map((x) => {
              const due = Math.max(0, (Number(x.amount) || 0) - (Number(x.paid) || 0));
              return (
                <div key={x.id} className="py-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <b>{x.supplier}</b>
                        {x.items && x.items.length > 0 && (
                          <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--accent)]">
                            {x.items.length} SKU GRN
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)]">
                        {x.date} · Invoice {x.invoice || '—'} · {x.status}
                        {x.paymentMode ? ` · ${x.paymentMode.toUpperCase()}` : ''}
                      </div>
                      {x.items && x.items.length > 0 && (
                        <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                          {x.items.map((it) => `${it.name} × ${it.qty}`).join(', ')}
                        </div>
                      )}
                      {x.notes && <div className="text-[11px] text-[var(--ink-muted)]">{x.notes}</div>}
                    </div>
                    <div className="text-right tabular-nums">
                      <b>{money(x.amount)}</b>
                      <div className={`text-[11px] ${due > 0 ? 'font-semibold text-[var(--bad)]' : 'text-[var(--good)]'}`}>
                        {due > 0 ? `Due ${money(due)}` : 'Paid in full'}
                      </div>
                      <div className="mt-1 flex flex-wrap justify-end gap-1.5">
                        {due > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setPayingPurId(x.id);
                              setPayDueAmt(String(due));
                            }}
                            className="rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11px] font-semibold hover:border-[var(--accent)]"
                          >
                            Pay Balance
                          </button>
                        )}
                        {confirmDelId === x.id ? (
                          <div className="flex gap-1">
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await deletePurchaseDb(x.id);
                                  setConfirmDelId(null);
                                  onToast('Purchase deleted');
                                } catch (err) {
                                  onToast(err instanceof Error ? err.message : 'Delete failed');
                                }
                              }}
                              className="rounded bg-[var(--bad)] px-2 py-0.5 text-[10px] font-bold text-white"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDelId(null)}
                              className="rounded border border-[var(--border)] px-2 py-0.5 text-[10px]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDelId(x.id)}
                            className="text-[11px] font-semibold text-[var(--bad)]"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  {payingPurId === x.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--accent)] bg-[var(--bg)] p-2.5">
                      <input
                        type="number"
                        min="0.01"
                        max={due}
                        step="0.01"
                        value={payDueAmt}
                        onChange={(e) => setPayDueAmt(e.target.value)}
                        className="tabular-nums w-28 rounded px-2.5 py-1 text-xs"
                      />
                      <select
                        value={payDueMode}
                        onChange={(e) => setPayDueMode(e.target.value as 'drawer' | 'upi' | 'bank' | 'vault')}
                        className="rounded px-2.5 py-1 text-xs"
                      >
                        <option value="drawer">Cash Drawer</option>
                        <option value="upi">UPI</option>
                        <option value="bank">Bank</option>
                        <option value="vault">Vault</option>
                      </select>
                      <button
                        type="button"
                        disabled={payDueBusy}
                        onClick={async () => {
                          setPayDueBusy(true);
                          try {
                            await recordPurchasePaymentDb(user, x, Number(payDueAmt) || 0, payDueMode);
                            setPayingPurId(null);
                            onToast('Vendor payment recorded');
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'Payment failed');
                          } finally {
                            setPayDueBusy(false);
                          }
                        }}
                        className="rounded bg-[var(--accent)] px-3 py-1 text-xs font-bold text-white disabled:opacity-50"
                      >
                        {payDueBusy ? 'Paying…' : 'Confirm Payment'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPayingPurId(null)}
                        className="rounded border border-[var(--border)] px-2.5 py-1 text-xs"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function StockAuditView({ user, onToast }: OpsProps) {
  const [search, setSearch] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [history, setHistory] = useState<StockAuditEntry[]>([]);

  useEffect(() => {
    const u1 = subscribeStoreCollection<Product>('products', user, setProducts);
    const u2 = subscribeStoreCollection<StockAuditEntry>('stockAudits', user, (rows) =>
      setHistory(rows.sort((a, b) => b.date.localeCompare(a.date)))
    );
    return () => {
      u1();
      u2();
    };
  }, [user]);

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => !q || [p.name, p.id, p.brand, p.barcodeEan].some((v) => String(v || '').toLowerCase().includes(q)))
      .slice(0, 60);
  }, [products, search]);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
          Physical Stock Audit
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Count shelf quantities, log discrepancies, and sync physical counts directly to stock.
        </p>
      </div>
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search product name, SKU or scan code…"
          className="mb-3 w-full rounded-lg px-3 py-2 text-xs"
        />
        <div className="divide-y divide-[var(--border)]">
          {items.map((x) => (
            <div key={x.id} className="flex flex-wrap items-center gap-2.5 py-2.5 text-xs">
              <div className="min-w-0 flex-1">
                <div className="font-bold">{x.name}</div>
                <div className="font-data text-[11px] text-[var(--ink-muted)]">
                  {x.id} · {x.brand || ''} · System stock: {Number(x.stock || 0)}
                </div>
              </div>
              <input
                type="number"
                min="0"
                step="1"
                placeholder="Count"
                value={counts[x.id] ?? ''}
                onChange={(e) => setCounts((c) => ({ ...c, [x.id]: e.target.value }))}
                className="tabular-nums w-20 rounded-lg px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={async () => {
                  const val = counts[x.id];
                  if (val === undefined || val === '' || Number(val) < 0) {
                    return onToast('Enter a valid physical count');
                  }
                  const actual = Number(val);
                  try {
                    await saveStockAuditDb(user, {
                      productId: x.id,
                      name: x.name,
                      system: Number(x.stock) || 0,
                      actual,
                    });
                    onToast(`Audit saved (Δ ${actual - (Number(x.stock) || 0)})`);
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Save failed');
                  }
                }}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
              >
                Log Count
              </button>
              <button
                type="button"
                onClick={async () => {
                  const val = counts[x.id];
                  if (val === undefined || val === '' || Number(val) < 0) {
                    return onToast('Enter a valid physical count');
                  }
                  const actual = Number(val);
                  try {
                    await saveStockAuditDb(user, {
                      productId: x.id,
                      name: x.name,
                      system: Number(x.stock) || 0,
                      actual,
                    });
                    await updateProductDb(user, x.id, { stock: actual });
                    onToast(`Stock updated to ${actual}`);
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Stock sync failed');
                  }
                }}
                className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-bold text-white"
              >
                Apply to Stock
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Audit Sessions</h2>
        {history.length === 0 ? (
          <div className="py-4 text-xs text-[var(--ink-muted)]">No audit counts yet.</div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {history.slice(0, 30).map((a) => (
              <div key={a.id} className="flex items-center justify-between py-2 text-xs">
                <div>
                  <b>{a.name}</b>
                  <div className="font-data text-[11px] text-[var(--ink-muted)]">
                    {a.productId} · {a.date.slice(0, 10)} · {a.auditedBy}
                  </div>
                </div>
                <span className="tabular-nums font-semibold">
                  System {a.system} / Count {a.actual} / Δ {a.actual - a.system}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function AnalyticsView({ user, onNavigate, onToast }: OpsProps) {
  const isOwner = effectiveUserRole(user) === 'Owner';
  const [days, setDays] = useState(30);
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chartRef = useRef<Chart | null>(null);

  useEffect(() => {
    const u1 = subscribeStoreCollection<SaleRecord>('sales', user, setSales);
    const u2 = subscribeStoreCollection<Product>('products', user, setProducts);
    return () => {
      u1();
      u2();
    };
  }, [user]);

  const analysis = useMemo(() => {
    const end = localISODate();
    const fromD = new Date(end + 'T00:00:00');
    fromD.setDate(fromD.getDate() - (days - 1));
    const from = localISOFromDate(fromD);
    const rows = sales.filter((x) => !x.voided && x.date >= from && x.date <= end);

    const billMap = new Map<string, SaleRecord>();
    rows.forEach((x, i) => {
      const id = x.billNo || x.lineId || `line-${i}`;
      if (!billMap.has(id)) billMap.set(id, x);
    });
    const bills = [...billMap.values()];
    const total = sum(rows, (x) => Number(x.total) || 0);
    const units = sum(rows, (x) => Number(x.qty) || 0);
    const avg = bills.length ? total / bills.length : 0;
    const cash = sum(bills, (x) => Number(x.cashPaid) || 0);
    const upi = sum(bills, (x) => Number(x.upiPaid) || 0);

    const costMap = Object.fromEntries(products.map((x) => [x.id, Number(x.purchasePrice)]));
    const productMap = Object.fromEntries(products.map((x) => [x.id, x]));
    const getUnitCost = (x: SaleRecord): number | null => {
      const pCost = x.itemId ? costMap[x.itemId] : NaN;
      if (Number.isFinite(pCost) && pCost > 0) return pCost;
      if (Number.isFinite(x.costEach) && Number(x.costEach) > 0) return Number(x.costEach);
      if (x.itemId === 'MISC') return Number(x.costEach) || 0;
      return null;
    };
    const known = rows.filter((x) => getUnitCost(x) !== null);
    const coverage = rows.length ? known.length / rows.length : 1;
    const cogs = sum(known, (x) => (Number(x.qty) || 0) * (getUnitCost(x) || 0));

    const staffMap: Record<string, number> = {};
    const skuMap: Record<string, { id: string; name: string; qty: number; value: number }> = {};
    const catMap: Record<string, number> = {};

    rows.forEach((x) => {
      const seller = x.soldBy || 'Not recorded';
      staffMap[seller] = (staffMap[seller] || 0) + (Number(x.total) || 0);
      const id = x.itemId || 'Unknown';
      const nm = x.itemName || productMap[id]?.name || id;
      const cat = x.category || productMap[id]?.cat || 'Uncategorised';
      if (!skuMap[id]) skuMap[id] = { id, name: nm, qty: 0, value: 0 };
      skuMap[id].qty += Number(x.qty) || 0;
      skuMap[id].value += Number(x.total) || 0;
      catMap[cat] = (catMap[cat] || 0) + (Number(x.total) || 0);
    });

    const trend: Array<{ label: string; value: number }> = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(end + 'T00:00:00');
      d.setDate(d.getDate() - i);
      const key = localISOFromDate(d);
      trend.push({
        label:
          days > 30
            ? key.slice(5)
            : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
        value: sum(
          rows.filter((x) => x.date === key),
          (x) => Number(x.total) || 0
        ),
      });
    }

    return {
      from,
      end,
      total,
      bills: bills.length,
      units,
      avg,
      cash,
      upi,
      coverage,
      missing: rows.length - known.length,
      profit: total - cogs,
      staff: Object.entries(staffMap).sort((a, b) => b[1] - a[1]),
      topSku: Object.values(skuMap).sort((a, b) => b.qty - a.qty).slice(0, 10),
      cats: Object.entries(catMap).sort((a, b) => b[1] - a[1]),
      trend,
    };
  }, [sales, products, days]);

  const handleExportAnalyticsCsv = () => {
    downloadCsv(`analytics-top-skus-${analysis.from}-to-${analysis.end}.csv`, [
      ['SKU ID', 'Product Name', 'Units Sold', 'Revenue'],
      ...analysis.topSku.map((s) => [s.id, s.name, s.qty, Number(s.value.toFixed(2))]),
    ]);
    onToast(`Exported ${days}-day top SKU performance CSV`);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (chartRef.current) chartRef.current.destroy();
    chartRef.current = new Chart(canvas, {
      type: 'line',
      data: {
        labels: analysis.trend.map((x) => x.label),
        datasets: [
          {
            label: 'Sales ₹',
            data: analysis.trend.map((x) => x.value),
            borderColor: '#8f2858',
            backgroundColor: 'rgba(143, 40, 88, 0.10)',
            fill: true,
            tension: 0.3,
            pointRadius: days > 90 ? 0 : 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: {
            beginAtZero: true,
            ticks: { callback: (v) => '₹' + Number(v).toLocaleString('en-IN') },
          },
        },
      },
    });
    return () => {
      if (chartRef.current) chartRef.current.destroy();
    };
  }, [analysis.trend, days]);

  const paid = analysis.cash + analysis.upi;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
            Sales Analytics & Loyalty
          </h1>
          <p className="text-xs text-[var(--ink-muted)]">
            Live sales performance, customer demand and SKU movement over time.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportAnalyticsCsv}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-semibold hover:border-[var(--accent)]"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="rounded-lg px-3 py-2 text-xs font-semibold"
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
            <option value={365}>Last 12 months</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Net Sales</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(analysis.total)}</div>
          <div className="text-[11px] text-[var(--ink-muted)]">
            {analysis.from} to {analysis.end}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Bills</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{analysis.bills}</div>
          <div className="tabular-nums text-[11px] text-[var(--ink-muted)]">
            Avg bill {money(analysis.avg)}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Units Sold</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">
            {analysis.units.toLocaleString('en-IN')}
          </div>
        </div>
        {isOwner && (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
              Gross Profit Est.
            </div>
            <div className="tabular-nums mt-1 text-xl font-extrabold">
              {analysis.coverage >= 0.999 ? money(analysis.profit) : 'Incomplete'}
            </div>
            <div className="text-[11px] text-[var(--ink-muted)]">
              {analysis.coverage >= 0.999
                ? 'Current SKU cost est.'
                : `${analysis.missing} line(s) missing cost`}
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Sales Trend</h2>
          <div className="h-56">
            <canvas ref={canvasRef} />
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Payment Mix</h2>
          <div className="grid grid-cols-2 gap-2.5 text-xs tabular-nums">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] text-[var(--ink-muted)]">Cash Collected</div>
              <b className="text-base">{money(analysis.cash)}</b>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] text-[var(--ink-muted)]">UPI Collected</div>
              <b className="text-base">{money(analysis.upi)}</b>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] text-[var(--ink-muted)]">Total Received</div>
              <b className="text-base">{money(paid)}</b>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] text-[var(--ink-muted)]">Discounts / Diff</div>
              <b className="text-base">{money(analysis.total - paid)}</b>
            </div>
          </div>
          <div className="mt-4 flex h-3 overflow-hidden rounded-full bg-[var(--bg)]">
            <span
              style={{ width: `${paid ? (analysis.cash / paid) * 100 : 0}%` }}
              className="bg-[var(--accent)]"
            />
            <span
              style={{ width: `${paid ? (analysis.upi / paid) * 100 : 0}%` }}
              className="bg-[var(--gold)]"
            />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Top-Selling SKUs</h2>
          <div className="divide-y divide-[var(--border)]">
            {analysis.topSku.map((x, i) => (
              <div key={x.id} className="flex items-center justify-between py-2 text-xs">
                <div>
                  <b>
                    {i + 1}. {x.name}
                  </b>
                  <div className="font-data text-[11px] text-[var(--ink-muted)]">SKU {x.id}</div>
                </div>
                <div className="text-right tabular-nums">
                  <b>{x.qty} units</b>
                  <div className="text-[11px] text-[var(--ink-muted)]">{money(x.value)}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Category Performance</h2>
          <div className="divide-y divide-[var(--border)]">
            {analysis.cats.map(([nm, val]) => (
              <div key={nm} className="flex items-center justify-between py-2 text-xs">
                <span>{nm}</span>
                <b className="tabular-nums">{money(val)}</b>
              </div>
            ))}
          </div>
        </div>
      </div>

      {isOwner && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Sales by Staff Member</h2>
          <div className="divide-y divide-[var(--border)]">
            {analysis.staff.map(([nm, val]) => (
              <div key={nm} className="flex items-center justify-between py-2 text-xs">
                <span>{nm}</span>
                <b className="tabular-nums">{money(val)}</b>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div>
          <h2 className="text-sm font-bold text-[var(--ink)]">Customer & Loyalty</h2>
          <p className="text-xs text-[var(--ink-muted)]">
            Open customer profiles, purchase history and loyalty records.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('customers')}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)]"
        >
          Open Loyalty <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

export function ReportsView({ user, onNavigate, onToast }: OpsProps) {
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [bookings, setBookings] = useState<BridalBooking[]>([]);
  const [dayEnds, setDayEnds] = useState<DayEndReport[]>([]);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const u1 = subscribeStoreCollection<SaleRecord>('sales', user, setSales);
    const u2 = subscribeStoreCollection<Product>('products', user, setProducts);
    const u3 = subscribeStoreCollection<BridalBooking>('bookings', user, setBookings);
    const u4 = subscribeStoreCollection<DayEndReport>('dayEndReports', user, (rows) =>
      setDayEnds(rows.sort((a, b) => b.date.localeCompare(a.date)))
    );
    return () => {
      u1();
      u2();
      u3();
      u4();
    };
  }, [user]);

  const activeSales = useMemo(() => sales.filter((x) => !x.voided), [sales]);
  const salesVal = sum(activeSales, (x) => Number(x.total) || 0);

  const handleInventoryValuationCsv = () => {
    if (!products.length) return onToast('No products to export');
    downloadCsv(`inventory-valuation-${localISODate()}.csv`, [
      ['SKU', 'Brand', 'Name', 'Category', 'Stock', 'Cost Price', 'Selling Price', 'MRP', 'Stock Cost Value', 'Stock Retail Value', 'HSN', 'GST %'],
      ...products.map((p) => [
        p.id,
        p.brand || '',
        p.name,
        p.cat,
        p.stock,
        p.purchasePrice,
        p.price,
        p.mrp,
        Number(((Number(p.stock) || 0) * (Number(p.purchasePrice) || 0)).toFixed(2)),
        Number(((Number(p.stock) || 0) * (Number(p.price) || 0)).toFixed(2)),
        p.hsnCode || '',
        p.gstRate ?? 0,
      ]),
    ]);
    onToast(`Exported ${products.length} SKU valuation rows`);
  };

  const handleFullBackup = async () => {
    setExporting(true);
    try {
      const [returns, coupons, customers, suppliers, purchases, stockAudits] = await Promise.all([
        fetchStoreCollectionOnce('returns', user),
        fetchStoreCollectionOnce('coupons', user),
        fetchStoreCollectionOnce('customers', user),
        fetchStoreCollectionOnce('suppliers', user),
        fetchStoreCollectionOnce('purchases', user),
        fetchStoreCollectionOnce('stockAudits', user),
      ]);
      const data: Record<string, unknown> = {
        exportedAt: new Date().toISOString(),
        products,
        sales,
        returns,
        coupons,
        bookings,
        customers,
        suppliers,
        purchases,
        stockAudits,
        dayEndReports: dayEnds,
      };
      if (user.role === 'Owner') {
        const [financeTx, peopleRegistry, fundingLedger] = await Promise.all([
          fetchOwnerCollectionOnce('financeTx'),
          fetchOwnerCollectionOnce('peopleRegistry'),
          fetchOwnerCollectionOnce('fundingLedger'),
        ]);
        data.financeTx = financeTx;
        data.peopleRegistry = peopleRegistry;
        data.fundingLedger = fundingLedger;
      }
      downloadJson(`ladli-beauty-cloudflare-d1-backup-${localISODate()}.json`, data);
      onToast('Full Cloudflare D1 backup downloaded');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
          Reports & Exports
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Review Day-End closing slips, operational stats, CSV valuation exports, and Cloudflare D1 backups.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Active Sale Lines</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{activeSales.length}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Recorded Sales</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(salesVal)}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Products</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{products.length}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Bridal Bookings</div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{bookings.length}</div>
        </div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">
          Day-End Closing History ({dayEnds.length})
        </h2>
        {dayEnds.length === 0 ? (
          <div className="py-4 text-xs text-[var(--ink-muted)]">No days closed yet.</div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {dayEnds.slice(0, 30).map((de) => (
              <div key={de.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                <div>
                  <b className="font-data">{de.date}</b> · Closed by {de.closedBy}
                  <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                    Sales {money(de.sales)} ({de.bills} bills) · Drawer {money(de.closingCash)} · UPI{' '}
                    {money(de.closingUpi)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => printDayEndSummary(de)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print Slip
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Available Workflows</h2>
        <div className="divide-y divide-[var(--border)]">
          {(
            [
              ['Sales history', 'Bills and item-level sale records', 'salesHistory'],
              ['Returns & credit notes', 'Customer refunds and store credit vouchers', 'returns'],
              ['Store analytics', 'Daily sales, drawer and UPI overview', 'dash'],
              ['Inventory & reorder sheet', 'Product catalogue, labels & stock alerts', 'items'],
              ['Stock audit history', 'Physical count comparisons', 'stockAudit'],
              ['Bridal booking register', 'Orders, rentals, deposits and due dates', 'bookings'],
            ] as Array<[string, string, TabId]>
          ).map(([title, desc, route]) => (
            <div key={route} className="flex items-center justify-between py-2.5 text-xs">
              <div>
                <b>{title}</b>
                <div className="text-[11px] text-[var(--ink-muted)]">{desc}</div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate(route)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
              >
                Open <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">Export Cloudflare D1 Backup &amp; Valuation</h2>
        <p className="mb-3 text-xs text-[var(--ink-muted)]">
          Download a complete JSON snapshot or export stock valuation with HSN/GST details as CSV.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={exporting}
            onClick={handleFullBackup}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {exporting ? 'Preparing Backup…' : 'Download Database Backup (.json)'}
          </button>
          <button
            type="button"
            onClick={handleInventoryValuationCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-4 py-2 text-xs font-semibold hover:border-[var(--accent)]"
          >
            <Download className="h-3.5 w-3.5" />
            Inventory Valuation (.csv)
          </button>
        </div>
      </div>
    </div>
  );
}

export function AddHubView({
  user,
  onNavigate,
  onOpenExpense,
}: OpsProps & { onOpenExpense: () => void }) {
  const isOwner = effectiveUserRole(user) === 'Owner';
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">Add New</h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Choose one task to open its dedicated workflow.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {[
          { tab: 'items' as TabId, title: 'Add Product', desc: 'Create a product, SKU, barcode and stock record.' },
          { tab: 'returns' as TabId, title: 'Process Return / Credit Note', desc: 'Issue refund or Store Credit and restock.' },
          { tab: 'offers' as TabId, title: 'Create Promo Offer / Coupon', desc: 'Configure flat or % festival discount codes.' },
          { tab: 'suppliers' as TabId, title: 'Add Supplier', desc: 'Save supplier contact and payment terms.' },
          { tab: 'purchases' as TabId, title: 'Record Purchase', desc: 'Enter a supplier invoice or goods receipt.' },
          { tab: 'customers' as TabId, title: 'Add Customer', desc: 'Create a customer and loyalty profile.' },
          { tab: 'bookings' as TabId, title: 'Add Bridal Booking / Rental', desc: 'Log an order, rental, advance & return date.' },
        ].map((item) => (
          <button
            key={item.tab}
            type="button"
            onClick={() => onNavigate(item.tab)}
            className="flex min-h-[88px] flex-col justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left transition-colors hover:border-[var(--accent)]"
          >
            <b className="text-sm font-bold text-[var(--ink)]">+ {item.title}</b>
            <span className="mt-1 text-xs text-[var(--ink-muted)]">{item.desc}</span>
          </button>
        ))}
        {isOwner && (
          <button
            type="button"
            onClick={onOpenExpense}
            className="flex min-h-[88px] flex-col justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left transition-colors hover:border-[var(--accent)]"
          >
            <b className="text-sm font-bold text-[var(--ink)]">+ Record Expense / Payment</b>
            <span className="mt-1 text-xs text-[var(--ink-muted)]">
              Open Finance and record an expense or transfer.
            </span>
          </button>
        )}
      </div>
    </div>
  );
}

export function StaffMgmtView({ user, storeConfig = DEFAULT_STORE_CONFIG, onToast }: OpsProps) {
  const isOwnerUi = effectiveUserRole(user) === 'Owner';
  const canManageDirectory = isPrimaryOwnerSession(user);

  const [users, setUsers] = useState<UserSession[]>([]);
  const [invites, setInvites] = useState<StaffInviteRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const [entryMode, setEntryMode] = useState<'create' | 'invite'>('create');
  const [newName, setNewName] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [newRole, setNewRole] = useState<UserRole>('Staff');
  const [newTarget, setNewTarget] = useState('');
  const [syncOnCreate, setSyncOnCreate] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createdCreds, setCreatedCreds] = useState<(CreatedAccountResult & { password: string }) | null>(
    null
  );

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<UserRole>('Staff');
  const [syncing, setSyncing] = useState(false);

  const [editingUid, setEditingUid] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [confirmRemoveUid, setConfirmRemoveUid] = useState<string | null>(null);

  const loadDirectory = useCallback(
    async (forceRefresh = false) => {
      if (!canManageDirectory) return;
      setLoading(true);
      try {
        const res = await fetchStaffDirectoryDb(user, forceRefresh);
        setUsers(res.users);
        setInvites(res.invites);
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to load staff directory');
      } finally {
        setLoading(false);
      }
    },
    [canManageDirectory, user, onToast]
  );

  useEffect(() => {
    loadDirectory(false);
  }, [loadDirectory]);

  if (!isOwnerUi) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
        <h2 className="text-base font-bold">Owner access required</h2>
      </div>
    );
  }

  if (!canManageDirectory) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
        <h2 className="text-base font-bold">Primary Owner Control Required</h2>
        <p className="mt-1 text-xs text-[var(--ink-muted)]">
          User accounts and staff invite rules can only be managed by the primary owner account.
        </p>
      </div>
    );
  }

  const syncAllActiveStaff = async () => {
    setSyncing(true);
    try {
      const activeEmails = [
        ...users.filter((u) => u.active).map((u) => u.email),
        ...invites.filter((i) => i.active).map((i) => i.email),
      ];
      const count = await syncAccessEmailsAcrossStoreDb(activeEmails, user.email);
      onToast(`Synced store access across ${count} Cloudflare D1 record(s)`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Access sync failed');
    } finally {
      setSyncing(false);
    }
  };

  const generateStrongPassword = () => {
    const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    const caps = 'ABCDEFGHJKMNPQRSTUVWXYZ';
    let out = caps[Math.floor(Math.random() * caps.length)];
    for (let i = 0; i < 6; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    out += String(Math.floor(10 + Math.random() * 89));
    setNewPassword(out);
    setShowPassword(true);
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newUsername.trim()) {
      return onToast('Enter both full name and login username');
    }
    if (newPassword.length < 6) {
      return onToast('Password must be at least 6 characters');
    }
    setCreating(true);
    try {
      const res = await createStaffAccountByOwnerDb(user, {
        username: newUsername,
        password: newPassword,
        name: newName,
        role: newRole,
        monthlyTarget: Number(newTarget) || 0,
        syncAccess: syncOnCreate,
      });
      setCreatedCreds({ ...res, password: newPassword });
      setNewName('');
      setNewUsername('');
      setNewPassword('');
      setNewTarget('');
      setNewRole('Staff');
      await loadDirectory(true);
      onToast(`Account created for @${res.username} without signing you out`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not create account');
    } finally {
      setCreating(false);
    }
  };

  const copyCreds = async (creds: CreatedAccountResult & { password: string }) => {
    const storeName = storeConfig?.name || STORE_CONFIG.name;
    const txt = `Orbit ERP Login — ${storeName}\nName: ${creds.name}\nRole: ${creds.role}\nUsername: ${creds.username}\nPassword: ${creds.password}`;
    try {
      await navigator.clipboard.writeText(txt);
      onToast('Login credentials copied to clipboard');
    } catch {
      onToast('Copy failed — please note down the username and password shown');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
            Staff Accounts &amp; Login Access
          </h1>
          <p className="text-xs text-[var(--ink-muted)]">
            Create staff or co-owner logins with username &amp; password, set sales targets, and manage access.
          </p>
        </div>
        <button
          type="button"
          disabled={syncing}
          onClick={syncAllActiveStaff}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          {syncing ? 'Syncing Store Access…' : 'Sync Access Across Store Records'}
        </button>
      </div>

      {/* Created Account Credential Slip */}
      {createdCreds && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-50/70 p-4 dark:bg-emerald-950/20">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 text-sm font-extrabold text-emerald-800 dark:text-emerald-300">
                <Check className="h-4 w-4" />
                Account Created &amp; Active — Share Login Credentials
              </div>
              <p className="mt-0.5 text-xs text-emerald-900/80 dark:text-emerald-200/80">
                Your own owner session stayed signed in. Share these credentials once with {createdCreds.name}:
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => copyCreds(createdCreds)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy Credentials
              </button>
              <button
                type="button"
                onClick={() => setCreatedCreds(null)}
                className="rounded-lg border border-emerald-600/30 px-2.5 py-1.5 text-xs font-semibold text-emerald-900 dark:text-emerald-200"
              >
                Dismiss
              </button>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2.5 rounded-lg border border-emerald-500/20 bg-[var(--surface)] p-3 text-xs sm:grid-cols-4">
            <div>
              <span className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Staff Name</span>
              <div className="font-bold text-[var(--ink)]">{createdCreds.name}</div>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Username</span>
              <div className="font-data font-bold text-[var(--ink)]">{createdCreds.username}</div>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Password</span>
              <div className="font-data font-bold text-[var(--accent)]">{createdCreds.password}</div>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Role &amp; Target</span>
              <div className="font-semibold text-[var(--ink)]">
                {createdCreds.role} · {money(createdCreds.monthlyTarget)}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Account Provisioning Card */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-bold text-[var(--ink)]">Provision Store User</h2>
          </div>
          <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setEntryMode('create')}
              className={`rounded-md px-3 py-1.5 font-semibold transition-colors ${
                entryMode === 'create'
                  ? 'bg-[var(--surface)] text-[var(--ink)] shadow-sm'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              Create Username &amp; Password
            </button>
            <button
              type="button"
              onClick={() => setEntryMode('invite')}
              className={`rounded-md px-3 py-1.5 font-semibold transition-colors ${
                entryMode === 'invite'
                  ? 'bg-[var(--surface)] text-[var(--ink)] shadow-sm'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              Pre-Approve Username Only
            </button>
          </div>
        </div>

        {entryMode === 'create' ? (
          <form onSubmit={handleCreateAccount} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Full Name *
                </label>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Priya Sharma"
                  required
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Login Username *
                </label>
                <input
                  type="text"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="e.g. priya or counter1"
                  required
                  autoComplete="off"
                  className="font-data w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-semibold text-[var(--ink-muted)]">
                    Password (min 6) *
                  </label>
                  <button
                    type="button"
                    onClick={generateStrongPassword}
                    className="text-[11px] font-semibold text-[var(--accent)] hover:underline"
                  >
                    Generate
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Enter password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    className="font-data w-full rounded-lg py-2 pl-3 pr-9 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                  >
                    {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Account Role
                </label>
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as UserRole)}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                >
                  <option value="Staff">Staff (POS, Inventory, Bookings)</option>
                  <option value="Owner">Owner (Full Finance &amp; Admin)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Monthly Target (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="500"
                  value={newTarget}
                  onChange={(e) => setNewTarget(e.target.value)}
                  placeholder="0"
                  className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-muted)]">
                <input
                  type="checkbox"
                  checked={syncOnCreate}
                  onChange={(e) => setSyncOnCreate(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                />
                Immediately share existing store products, bookings &amp; customers with this account
              </label>
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
              >
                <UserPlus className="h-3.5 w-3.5" />
                {creating ? 'Creating Account…' : 'Create Login Account'}
              </button>
            </div>
          </form>
        ) : (
          <div>
            <p className="mb-3 text-xs text-[var(--ink-muted)]">
              Pre-approve a username so a staff member can choose their own password from the Sign-In screen.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Staff Username *
                </label>
                <input
                  type="text"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="e.g. priya"
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Staff Name *
                </label>
                <input
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder="e.g. Priya Sharma"
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Role
                </label>
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as UserRole)}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                >
                  <option value="Staff">Staff</option>
                  <option value="Owner">Owner</option>
                </select>
              </div>
            </div>
            <button
              type="button"
              onClick={async () => {
                const resolved = resolveAuthEmail(inviteEmail);
                if (!resolved || !inviteName.trim()) {
                  return onToast('Enter a valid username and staff name');
                }
                try {
                  await inviteStaffDb(resolved, inviteName.trim(), inviteRole);
                  setInviteEmail('');
                  setInviteName('');
                  await loadDirectory(true);
                  onToast('Staff username pre-approved — ask staff to Create Account with this username');
                } catch (err) {
                  onToast(err instanceof Error ? err.message : 'Invite failed');
                }
              }}
              className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)]"
            >
              Save Pre-Approval
            </button>
          </div>
        )}
      </div>

      {/* Registered Users */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold text-[var(--ink)]">
            Registered Accounts ({users.length})
          </h2>
          <button
            type="button"
            onClick={() => loadDirectory(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs font-semibold hover:border-[var(--accent)]"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
        <div className="divide-y divide-[var(--border)]">
          {users.map((u) => {
            const selfBootstrap = u.uid === user.uid || isBootstrapEmail(u.email);
            const isEditingName = editingUid === u.uid;
            const isConfirmingRemove = confirmRemoveUid === u.uid;
            return (
              <div key={u.uid} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                <div className="min-w-0">
                  {isEditingName ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        className="rounded border border-[var(--border)] px-2 py-1 text-xs"
                        placeholder="Display name"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (!editingName.trim()) return onToast('Enter a display name');
                          await updateUserAccessDb(u.uid, { name: editingName.trim() });
                          setEditingUid(null);
                          await loadDirectory(true);
                          onToast('Display name updated');
                        }}
                        className="rounded bg-[var(--accent)] px-2 py-1 text-[11px] font-bold text-white"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingUid(null)}
                        className="rounded border border-[var(--border)] px-2 py-1 text-[11px]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <b>{u.name}</b>
                      {!selfBootstrap && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingUid(u.uid);
                            setEditingName(u.name);
                          }}
                          title="Edit display name"
                          className="text-[var(--ink-muted)] hover:text-[var(--ink)]"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      )}
                      <span
                        className={`text-[11px] font-semibold ${
                          u.active ? 'text-[var(--ok)]' : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        · {u.active ? 'Active' : 'Pending Approval'}
                      </span>
                    </div>
                  )}
                  <div className="font-data text-[11px] text-[var(--ink-muted)]">
                    @{formatAccountHandle(u.email)} · {u.role} · Target {money(u.monthlyTarget)}
                  </div>
                </div>
                {!selfBootstrap && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      value={u.role}
                      onChange={async (e) => {
                        await updateUserAccessDb(u.uid, { role: e.target.value as UserRole });
                        await loadDirectory(true);
                        onToast('Role updated');
                      }}
                      className="rounded border border-[var(--border)] px-2 py-1 text-[11px]"
                    >
                      <option value="Staff">Staff</option>
                      <option value="Owner">Owner</option>
                    </select>
                    <input
                      type="number"
                      min="0"
                      placeholder="Target ₹"
                      defaultValue={u.monthlyTarget || ''}
                      onBlur={async (e) => {
                        const val = Number(e.target.value) || 0;
                        if (val !== u.monthlyTarget) {
                          await updateUserAccessDb(u.uid, { monthlyTarget: val });
                          await loadDirectory(true);
                          onToast('Target updated');
                        }
                      }}
                      className="tabular-nums w-24 rounded border border-[var(--border)] px-2 py-1 text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        await updateUserAccessDb(u.uid, { active: !u.active });
                        await loadDirectory(true);
                        onToast(u.active ? 'Account paused' : 'Account approved! Click Sync Access.');
                      }}
                      className="rounded border border-[var(--border)] px-2.5 py-1 text-[11px] font-semibold hover:border-[var(--accent)]"
                    >
                      {u.active ? 'Pause' : 'Approve'}
                    </button>
                    {isConfirmingRemove ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await removeUserProfileDb(user, u.uid);
                              setConfirmRemoveUid(null);
                              await loadDirectory(true);
                              onToast(`Revoked store access for ${u.name}`);
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : 'Could not remove access');
                            }
                          }}
                          className="rounded bg-[var(--bad)] px-2 py-1 text-[11px] font-bold text-white"
                        >
                          Confirm Revoke
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRemoveUid(null)}
                          className="rounded border border-[var(--border)] px-2 py-1 text-[11px]"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveUid(u.uid)}
                        title="Revoke and remove store profile"
                        className="rounded border border-[var(--border)] p-1 text-[var(--ink-muted)] hover:border-[var(--bad)] hover:text-[var(--bad)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Pending / Pre-approved Invites */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">
          Username Invites Registry ({invites.length})
        </h2>
        {invites.length === 0 ? (
          <div className="py-4 text-xs text-[var(--ink-muted)]">No invites created yet.</div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {invites.map((inv) => (
              <div key={inv.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                <div>
                  <b>{inv.name}</b> ·{' '}
                  <span className="font-data text-[var(--ink-muted)]">
                    @{formatAccountHandle(inv.email)}
                  </span>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    Role: {inv.role} · {inv.active ? 'Invite Active' : 'Revoked'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await toggleStaffInviteDb(inv.id, !inv.active);
                    await loadDirectory(true);
                    onToast(inv.active ? 'Invite revoked' : 'Invite enabled');
                  }}
                  className="rounded border border-[var(--border)] px-2.5 py-1 text-[11px] font-semibold hover:border-[var(--accent)]"
                >
                  {inv.active ? 'Revoke' : 'Enable'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function ActivityView({ user }: OpsProps) {
  const isOwnerUi = effectiveUserRole(user) === 'Owner';
  const [rows, setRows] = useState<ActivityRecord[]>([]);

  useEffect(() => {
    if (user.role !== 'Owner') return;
    return subscribeOwnerCollection<ActivityRecord>('activityLog', user, (data) =>
      setRows(data.sort((a, b) => (b.time || '').localeCompare(a.time || '')))
    );
  }, [user]);

  if (!isOwnerUi) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
        <h2 className="text-base font-bold">Owner access required</h2>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">Activity Log</h1>
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        {rows.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
            No activity entries recorded yet.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {rows.slice(0, 150).map((x) => (
              <div key={x.id} className="py-2.5 text-xs">
                <b>{x.who}</b> · {x.action}
                <div className="text-[11px] text-[var(--ink-muted)]">
                  {x.details} · {x.time.slice(0, 19).replace('T', ' ')}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const FIRESTORE_COLLECTIONS: Array<{ name: string; ownerOnly?: boolean }> = [
  { name: 'products' },
  { name: 'sales' },
  { name: 'returns' },
  { name: 'coupons' },
  { name: 'bookings' },
  { name: 'customers' },
  { name: 'suppliers' },
  { name: 'purchases' },
  { name: 'stockAudits' },
  { name: 'dayEndReports' },
  { name: 'tagQueue' },
  { name: 'financeTx', ownerOnly: true },
  { name: 'peopleRegistry', ownerOnly: true },
  { name: 'fundingLedger', ownerOnly: true },
  { name: 'activityLog', ownerOnly: true },
];

export function DbViewerView({ user, onToast }: OpsProps) {
  const isOwnerUi = effectiveUserRole(user) === 'Owner';
  const [tbl, setTbl] = useState('products');
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [editRow, setEditRow] = useState<{ id: string; jsonText: string } | null>(null);
  const [editError, setEditError] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; label: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(
    async (forceRefresh = false) => {
      if (!isOwnerUi) return;
      setLoading(true);
      try {
        const meta = FIRESTORE_COLLECTIONS.find((c) => c.name === tbl);
        const data = meta?.ownerOnly
          ? await fetchOwnerCollectionOnce<Record<string, unknown>>(tbl, forceRefresh)
          : await fetchStoreCollectionOnce<Record<string, unknown>>(tbl, user, forceRefresh);
        setRows(data);
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to inspect collection');
      } finally {
        setLoading(false);
      }
    },
    [tbl, isOwnerUi, user, onToast]
  );

  useEffect(() => {
    load(false);
  }, [load]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => JSON.stringify(r).toLowerCase().includes(q));
  }, [rows, search]);

  const keys = useMemo(() => {
    if (!filteredRows.length) return [];
    const allKeys = new Set<string>();
    filteredRows.slice(0, 25).forEach((r) => {
      Object.keys(r).forEach((k) => {
        if (!['accessEmails', 'createdAt', 'updatedAt'].includes(k)) allKeys.add(k);
      });
    });
    const list = Array.from(allKeys);
    return ['id', ...list.filter((k) => k !== 'id')].filter((k) => allKeys.has(k));
  }, [filteredRows]);

  if (!isOwnerUi) {
    return (
      <Card>
        <CardContent>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
            Owner access required
          </Typography>
        </CardContent>
      </Card>
    );
  }

  const handleSaveEdit = async () => {
    if (!editRow) return;
    setEditError('');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(editRow.jsonText) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Document must be a JSON object.');
      }
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Invalid JSON');
      return;
    }
    setSavingEdit(true);
    try {
      await saveCollectionDocDb(user, tbl, editRow.id, parsed);
      onToast(`Updated ${tbl}/${editRow.id}`);
      setEditRow(null);
      await load(true);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteCollectionDocDb(user, tbl, deleteTarget.id);
      onToast(`Deleted ${tbl}/${deleteTarget.id}`);
      setDeleteTarget(null);
      await load(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' } }}>
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 800 }}>
            Cloudflare D1 Database Explorer
          </Typography>
          <Typography variant="caption" color="text.secondary">
            Inspect, search, edit JSON, export, or delete any record in ladli-beauty-db
          </Typography>
        </Box>
        <Stack direction="row" spacing={1}>
          <Chip size="small" color="primary" label={`${filteredRows.length} / ${rows.length} rows`} />
          <Button
            size="small"
            variant="outlined"
            startIcon={<Download size={14} />}
            disabled={filteredRows.length === 0}
            onClick={() => {
              downloadJson(`${tbl}-${localISODate()}.json`, filteredRows);
              onToast(`Exported ${filteredRows.length} ${tbl} record(s)`);
            }}
          >
            Export JSON
          </Button>
        </Stack>
      </Stack>

      <Card>
        <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mb: 2 }}>
            <TextField
              select
              size="small"
              label="Collection"
              value={tbl}
              onChange={(e) => {
                setTbl(e.target.value);
                setSearch('');
              }}
              sx={{ minWidth: { sm: 220 } }}
            >
              {FIRESTORE_COLLECTIONS.map((c) => (
                <MenuItem key={c.name} value={c.name}>
                  {c.name} {c.ownerOnly ? '(Owner)' : ''}
                </MenuItem>
              ))}
            </TextField>

            <TextField
              size="small"
              fullWidth
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search in ${tbl} by ID, name, billNo, phone, SKU…`}
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <Search size={15} />
                    </InputAdornment>
                  ),
                  endAdornment: search ? (
                    <InputAdornment position="end">
                      <IconButton size="small" onClick={() => setSearch('')}>
                        <X size={14} />
                      </IconButton>
                    </InputAdornment>
                  ) : null,
                },
              }}
            />

            <Button
              variant="contained"
              disabled={loading}
              startIcon={<RefreshCw size={14} />}
              onClick={() => load(true)}
              sx={{ flexShrink: 0 }}
            >
              {loading ? 'Loading…' : 'Refresh'}
            </Button>
          </Stack>

          {filteredRows.length === 0 ? (
            <Alert severity="info" variant="outlined" sx={{ borderRadius: 2.5 }}>
              {rows.length === 0 ? `No records in ${tbl}.` : 'No matching records for your search.'}
            </Alert>
          ) : (
            <Box sx={{ overflowX: 'auto', borderRadius: 2.5, border: 1, borderColor: 'divider', maxHeight: 540 }}>
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-[var(--bg)] text-[10px] uppercase text-[var(--ink-muted)]">
                  <tr>
                    <th className="whitespace-nowrap px-3 py-2.5">Actions</th>
                    {keys.map((k) => (
                      <th key={k} className="whitespace-nowrap px-3 py-2.5">
                        {k}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredRows.slice(0, 150).map((row, ri) => {
                    const rowId = String(row.id ?? row.lineId ?? row.billNo ?? ri);
                    const rowLabel = String(row.name || row.itemName || row.billNo || row.customerName || rowId);
                    return (
                      <tr key={rowId + '_' + ri} className="hover:bg-[var(--bg)]/60">
                        <td className="whitespace-nowrap px-2 py-1.5">
                          <Stack direction="row" spacing={0.5}>
                            <Tooltip title="View / Edit JSON">
                              <IconButton
                                size="small"
                                color="primary"
                                onClick={() => {
                                  setEditError('');
                                  setEditRow({
                                    id: rowId,
                                    jsonText: JSON.stringify(row, null, 2),
                                  });
                                }}
                              >
                                <Pencil size={14} />
                              </IconButton>
                            </Tooltip>
                            <Tooltip title="Delete Record">
                              <IconButton
                                size="small"
                                color="error"
                                onClick={() => setDeleteTarget({ id: rowId, label: rowLabel })}
                              >
                                <Trash2 size={14} />
                              </IconButton>
                            </Tooltip>
                          </Stack>
                        </td>
                        {keys.map((k) => {
                          const val = row[k];
                          const display =
                            k === 'image' && typeof val === 'string' && val.length > 40
                              ? '[base64 image]'
                              : typeof val === 'object' && val !== null
                              ? JSON.stringify(val)
                              : String(val ?? '');
                          return (
                            <td key={k} className="max-w-[240px] truncate px-3 py-2 font-data">
                              {display}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Box>
          )}
        </CardContent>
      </Card>

      {/* Edit JSON Dialog */}
      <Dialog open={Boolean(editRow)} onClose={() => setEditRow(null)} fullWidth maxWidth="md">
        <DialogTitle sx={{ fontWeight: 800 }}>
          Edit Record: {tbl} / {editRow?.id}
        </DialogTitle>
        <DialogContent dividers>
          {editError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {editError}
            </Alert>
          )}
          <TextField
            multiline
            fullWidth
            minRows={14}
            maxRows={22}
            value={editRow?.jsonText || ''}
            onChange={(e) =>
              setEditRow((prev) => (prev ? { ...prev, jsonText: e.target.value } : null))
            }
            slotProps={{
              input: {
                sx: { fontFamily: 'JetBrains Mono, monospace', fontSize: 12 },
              },
            }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={() => setEditRow(null)} disabled={savingEdit}>
            Cancel
          </Button>
          <Button variant="contained" onClick={handleSaveEdit} disabled={savingEdit}>
            {savingEdit ? 'Saving…' : 'Save to D1'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog open={Boolean(deleteTarget)} onClose={() => setDeleteTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ fontWeight: 800 }}>Delete Database Record?</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary">
            Permanently delete <strong>{deleteTarget?.label}</strong> (<span className="font-data">{tbl}/{deleteTarget?.id}</span>) from Cloudflare D1? This cannot be undone.
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleting}>
            Cancel
          </Button>
          <Button variant="contained" color="error" onClick={handleConfirmDelete} disabled={deleting}>
            {deleting ? 'Deleting…' : 'Delete Permanently'}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

export function SettingsView({
  user,
  storeConfig = DEFAULT_STORE_CONFIG,
  onToggleTheme,
  onToggleStaffPreview,
  onNavigate,
  onToast,
}: OpsProps & {
  onToggleTheme: () => void;
  onToggleStaffPreview: () => void;
}) {
  const [seeding, setSeeding] = useState(false);
  const [savingCfg, setSavingCfg] = useState(false);
  const [draft, setDraft] = useState<StoreConfig>(storeConfig);

  useEffect(() => {
    setDraft(storeConfig);
  }, [storeConfig]);

  const handleSaveStoreProfile = async () => {
    if (!draft.name.trim()) return onToast('Store name is required');
    setSavingCfg(true);
    try {
      await saveStoreConfigDb(user, draft);
      onToast('Store profile, GST & loyalty rules saved');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save store configuration');
    } finally {
      setSavingCfg(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
          Orbit ERP · {storeConfig.name || 'Ladli Beauty'} Settings
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Manage store GSTIN &amp; invoice branding, loyalty rules, Staff Preview, and live custom domain readiness.
        </p>
      </div>

      {/* Store Profile, GSTIN & Loyalty Configuration */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-bold text-[var(--ink)]">
            <Store className="h-4 w-4 text-[var(--accent)]" />
            Store Profile, GSTIN &amp; Loyalty Rules
          </h2>
          <span className="text-[11px] text-[var(--ink-muted)]">Applied across receipts, POS &amp; alerts</span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Store Name *</label>
            <input
              value={draft.name}
              onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Tagline</label>
            <input
              value={draft.tagline}
              onChange={(e) => setDraft((p) => ({ ...p, tagline: e.target.value }))}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Store Address</label>
            <input
              value={draft.address}
              onChange={(e) => setDraft((p) => ({ ...p, address: e.target.value }))}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Phone / WhatsApp</label>
            <input
              value={draft.phone}
              onChange={(e) => setDraft((p) => ({ ...p, phone: e.target.value }))}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Instagram Handle</label>
            <input
              value={draft.instagramHandle}
              onChange={(e) => setDraft((p) => ({ ...p, instagramHandle: e.target.value }))}
              placeholder="@ladlibeauty"
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">GSTIN (15-char)</label>
            <input
              value={draft.gstin}
              onChange={(e) => setDraft((p) => ({ ...p, gstin: e.target.value.toUpperCase() }))}
              placeholder="e.g. 09AABCL1234F1Z5"
              className="font-data w-full rounded-lg px-3 py-2 text-xs uppercase"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Exchange Window (Days)</label>
            <input
              type="number"
              min="0"
              max="365"
              value={draft.exchangeDays}
              onChange={(e) => setDraft((p) => ({ ...p, exchangeDays: Number(e.target.value) || 0 }))}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Loyalty Earn (pts per ₹100)
            </label>
            <input
              type="number"
              min="0"
              step="0.5"
              value={draft.loyaltyEarnPer100}
              onChange={(e) => setDraft((p) => ({ ...p, loyaltyEarnPer100: Number(e.target.value) || 0 }))}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Point Value (₹ per pt)
            </label>
            <input
              type="number"
              min="0"
              step="0.25"
              value={draft.loyaltyPointValue}
              onChange={(e) => setDraft((p) => ({ ...p, loyaltyPointValue: Number(e.target.value) || 0 }))}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Gold Tier Spend Threshold (₹)
            </label>
            <input
              type="number"
              min="0"
              value={draft.goldTierSpend}
              onChange={(e) => setDraft((p) => ({ ...p, goldTierSpend: Number(e.target.value) || 0 }))}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              VIP Tier Spend Threshold (₹)
            </label>
            <input
              type="number"
              min="0"
              value={draft.vipTierSpend}
              onChange={(e) => setDraft((p) => ({ ...p, vipTierSpend: Number(e.target.value) || 0 }))}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Receipt Footer Note
            </label>
            <input
              value={draft.invoiceFooter}
              onChange={(e) => setDraft((p) => ({ ...p, invoiceFooter: e.target.value }))}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <label className="flex items-center gap-2 text-xs font-medium text-[var(--ink)] sm:col-span-2">
            <input
              type="checkbox"
              checked={draft.taxInclusive}
              onChange={(e) => setDraft((p) => ({ ...p, taxInclusive: e.target.checked }))}
              className="h-4 w-4 rounded accent-[var(--accent)]"
            />
            Prices include GST by default (MRP / Tax-Inclusive billing)
          </label>
        </div>

        <button
          type="button"
          disabled={savingCfg}
          onClick={handleSaveStoreProfile}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
        >
          <Check className="h-3.5 w-3.5" />
          {savingCfg ? 'Saving Store Settings…' : 'Save Store Profile'}
        </button>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Store Preferences</h2>
        <div className="divide-y divide-[var(--border)] text-xs">
          <div className="flex items-center justify-between py-3">
            <div>
              <b>Appearance</b>
              <div className="text-[11px] text-[var(--ink-muted)]">
                Switch between light and dark mode
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleTheme}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 font-semibold hover:border-[var(--accent)]"
            >
              Toggle Theme
            </button>
          </div>
          {user.role === 'Owner' && (
            <div className="flex items-center justify-between py-3">
              <div>
                <b>Preview Staff Experience</b>
                <div className="text-[11px] text-[var(--ink-muted)]">
                  Temporarily view the ERP as a Staff team member (hides Owner Finance tabs)
                </div>
              </div>
              <button
                type="button"
                onClick={onToggleStaffPreview}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 font-semibold hover:border-[var(--accent)]"
              >
                <Eye className="h-3.5 w-3.5" />
                {user.previewAsStaff ? 'Exit Staff Preview' : 'Preview Staff View'}
              </button>
            </div>
          )}
          <div className="flex items-center justify-between py-3">
            <div>
              <b>Load Sample Store Data</b>
              <div className="text-[11px] text-[var(--ink-muted)]">
                Populate starter cosmetics, bangles, promo coupons, suppliers and a sample rental
              </div>
            </div>
            <button
              type="button"
              disabled={seeding}
              onClick={async () => {
                setSeeding(true);
                try {
                  await seedSampleStoreData(user);
                  onToast('Sample Ladli Beauty records added to Cloudflare D1');
                } catch (err) {
                  onToast(err instanceof Error ? err.message : 'Seeding failed');
                } finally {
                  setSeeding(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 font-semibold hover:border-[var(--accent)] disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {seeding ? 'Seeding…' : 'Load Sample Data'}
            </button>
          </div>
          <div className="flex items-center justify-between py-3">
            <div>
              <b>Label Print Queue</b>
              <div className="text-[11px] text-[var(--ink-muted)]">
                Manage queued QR and barcode labels
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('items')}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 font-semibold hover:border-[var(--accent)]"
            >
              Open Labels
            </button>
          </div>
          <div className="flex items-center justify-between py-3">
            <div>
              <b>Export Cloudflare D1 Backup</b>
              <div className="text-[11px] text-[var(--ink-muted)]">
                Download all store records, sales, purchases, and ledgers
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 font-semibold hover:border-[var(--accent)]"
            >
              Open Exports
            </button>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">
          Live Store &amp; Cloudflare Infrastructure
        </h2>
        <p className="mb-3 text-xs text-[var(--ink-muted)]">
          Orbit ERP runs 100% on Cloudflare Pages, Cloudflare Workers (<span className="font-data">ladli-beauty-api</span>), and Cloudflare D1 (<span className="font-data">ladli-beauty-db</span>).
        </p>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs">
          <div className="min-w-0">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
              Current Live Endpoint
            </span>
            <div className="truncate font-data font-semibold text-[var(--ink)]">
              {typeof window !== 'undefined' ? window.location.origin : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={async () => {
              if (typeof window === 'undefined') return;
              try {
                await navigator.clipboard.writeText(window.location.origin);
                onToast('URL copied');
              } catch {
                onToast('Copy failed');
              }
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold hover:border-[var(--accent)]"
          >
            <Copy className="h-3 w-3" />
            Copy URL
          </button>
        </div>
        <ol className="space-y-1.5 text-xs text-[var(--ink-muted)]">
          <li>
            <b className="text-[var(--ink)]">1. Cloudflare Pages Auto-Deploy:</b> Every push to <span className="font-data">main</span> builds <span className="font-data">dist/</span> and deploys automatically to <span className="font-data">myorbit.fun</span> and <span className="font-data">ladli-beauty.pages.dev</span>.
          </li>
          <li>
            <b className="text-[var(--ink)]">2. Cloudflare Worker + D1:</b> Authentication and all store records are served from <span className="font-data">ladli-beauty-api</span> backed by <span className="font-data">ladli-beauty-db</span>.
          </li>
          <li>
            <b className="text-[var(--ink)]">3. WhatsApp Web (Optional Bridge):</b> <span className="font-data">wa.me</span> links work out of the box on Cloudflare Pages. For 1-click background WhatsApp bills, run <span className="font-data">npm start</span> on your shop PC and paste its Cloudflare Tunnel URL in the <b>WhatsApp Web</b> tab.
          </li>
        </ol>
      </div>
    </div>
  );
}
