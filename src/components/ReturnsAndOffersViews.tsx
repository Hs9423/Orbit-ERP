import { useEffect, useMemo, useState } from 'react';
import { RotateCcw, Printer, Ticket, Plus, Trash2, Check } from 'lucide-react';
import type {
  PromoCoupon,
  ReturnRecord,
  SaleRecord,
  StoreConfig,
  TabId,
  UserSession,
} from '../types/erp';
import { DEFAULT_STORE_CONFIG, money, sum } from '../lib/storage';
import {
  deleteCouponDb,
  markCreditRedeemedDb,
  processReturnTransaction,
  saveCouponDb,
  subscribeStoreCollection,
  toggleCouponDb,
} from '../lib/db';
import { printCreditNote } from '../lib/print';

interface ViewProps {
  user: UserSession;
  storeConfig?: StoreConfig;
  onNavigate: (tab: TabId) => void;
  onToast: (msg: string) => void;
}

export function ReturnsView({ user, storeConfig = DEFAULT_STORE_CONFIG, onToast }: ViewProps) {
  const [returnsList, setReturnsList] = useState<ReturnRecord[]>([]);
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [billSearch, setBillSearch] = useState('');
  const [selectedLine, setSelectedLine] = useState<SaleRecord | null>(null);

  const [retQty, setRetQty] = useState('1');
  const [refundAmount, setRefundAmount] = useState('');
  const [reason, setReason] = useState('Shade / Size Mismatch');
  const [condition, setCondition] = useState<'Resalable' | 'Damaged'>('Resalable');
  const [refundMode, setRefundMode] = useState<'Cash Drawer' | 'UPI' | 'Store Credit'>(
    'Store Credit'
  );
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const unsubRet = subscribeStoreCollection<ReturnRecord>(
      'returns',
      user,
      (rows) =>
        setReturnsList(rows.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time))),
      (err) => onToast(err.message)
    );
    const unsubSales = subscribeStoreCollection<SaleRecord>(
      'sales',
      user,
      (rows) =>
        setSales(rows.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time))),
      (err) => onToast(err.message)
    );
    return () => {
      unsubRet();
      unsubSales();
    };
  }, [user, onToast]);

  const returnedQtyMap = useMemo(() => {
    const m = new Map<string, number>();
    returnsList.forEach((r) => {
      const k = `${r.billNo}::${r.itemId}`;
      m.set(k, (m.get(k) || 0) + (Number(r.qty) || 0));
    });
    return m;
  }, [returnsList]);

  const matchingSales = useMemo(() => {
    const active = sales.filter((s) => !s.voided);
    const q = billSearch.trim().toLowerCase();
    if (!q) return active.slice(0, 18);
    return active
      .filter((s) =>
        [s.billNo, s.itemName, s.itemId, s.customerName, s.customerPhone].some((v) =>
          String(v || '').toLowerCase().includes(q)
        )
      )
      .slice(0, 25);
  }, [sales, billSearch]);

  const getRemainingQty = (line: SaleRecord) => {
    const sold = Number(line.qty) || 0;
    const prevRet = returnedQtyMap.get(`${line.billNo}::${line.itemId}`) || 0;
    return Math.max(0, Number((sold - prevRet).toFixed(3)));
  };

  const getNetUnitRate = (line: SaleRecord) => {
    const qty = Number(line.qty) || 1;
    const netTotal = Number(line.total);
    if (Number.isFinite(netTotal) && netTotal > 0) return netTotal / qty;
    return Number(line.priceEach) || 0;
  };

  const pickSaleLine = (line: SaleRecord) => {
    const rem = getRemainingQty(line);
    if (rem <= 0) {
      onToast(`All ${line.qty} unit(s) from ${line.billNo} have already been returned.`);
      return;
    }
    setSelectedLine(line);
    const initQty = Math.min(1, rem);
    const each = getNetUnitRate(line);
    setRetQty(String(initQty));
    setRefundAmount(String(Number((initQty * each).toFixed(2))));
    setCustomerName(line.customerName || '');
    setCustomerPhone(line.customerPhone || '');
  };

  const handleQtyChange = (val: string) => {
    setRetQty(val);
    if (selectedLine) {
      const q = Math.max(0, Number(val) || 0);
      const each = getNetUnitRate(selectedLine);
      setRefundAmount(String(Number((q * each).toFixed(2))));
    }
  };

  const selectedRemainingQty = selectedLine ? getRemainingQty(selectedLine) : 0;

  const handleProcessReturn = async () => {
    if (!selectedLine) return onToast('Select a bill item to return');
    const q = Number(retQty);
    const amt = Number(refundAmount);
    const maxQ = getRemainingQty(selectedLine);
    if (maxQ <= 0) {
      return onToast('This item has already been fully returned.');
    }
    if (!Number.isFinite(q) || q <= 0 || q > maxQ) {
      return onToast(`Return quantity must be between 0.01 and ${maxQ}`);
    }
    if (!Number.isFinite(amt) || amt < 0) {
      return onToast('Enter a valid refund amount');
    }

    setSubmitting(true);
    try {
      const record = await processReturnTransaction(user, {
        billNo: selectedLine.billNo || '',
        itemId: selectedLine.itemId || '',
        itemName: selectedLine.itemName || 'Item',
        qty: q,
        refundAmount: amt,
        reason,
        condition,
        refundMode,
        customerName: customerName.trim() || 'Walk-in',
        customerPhone: customerPhone.trim(),
        loyaltyPointsPer100: storeConfig.loyaltyEarnPer100 ?? 1,
      });
      setSelectedLine(null);
      onToast(
        `Credit Note ${record.creditNoteNo} issued (${condition === 'Resalable' ? 'Restocked' : 'Damaged'})`
      );
      printCreditNote(record);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not process return');
    } finally {
      setSubmitting(false);
    }
  };

  const totalReturned = sum(returnsList, (x) => x.refundAmount);
  const storeCredits = returnsList.filter(
    (x) => x.refundMode === 'Store Credit' && !x.creditRedeemed
  );

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
          Returns, Exchanges &amp; Credit Notes
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Process customer returns, auto-restock resalable items, and issue redeemable store credit vouchers.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
            Returns Processed
          </div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{returnsList.length}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
            Total Refund / Credit
          </div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(totalReturned)}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
            Active Store Credits
          </div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{storeCredits.length}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
            Store Credit Value
          </div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">
            {money(sum(storeCredits, (x) => x.refundAmount))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-2 text-sm font-bold text-[var(--ink)]">1. Pick Sold Bill Item</h2>
          <input
            type="search"
            value={billSearch}
            onChange={(e) => setBillSearch(e.target.value)}
            placeholder="Search by Bill No, item name, or customer…"
            className="mb-3 w-full rounded-lg px-3 py-2 text-xs"
          />
          <div className="max-h-80 divide-y divide-[var(--border)] overflow-y-auto">
            {matchingSales.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
                No matching bill items found.
              </div>
            ) : (
              matchingSales.map((s) => {
                const isSelected = selectedLine?.id === s.id;
                const rem = getRemainingQty(s);
                const prevRet = (Number(s.qty) || 0) - rem;
                const fullyReturned = rem <= 0;
                return (
                  <button
                    key={s.id}
                    type="button"
                    disabled={fullyReturned}
                    onClick={() => pickSaleLine(s)}
                    className={`flex w-full items-center justify-between gap-2 px-2 py-2.5 text-left text-xs transition-colors ${
                      fullyReturned
                        ? 'cursor-not-allowed opacity-45'
                        : isSelected
                        ? 'bg-[var(--accent-soft)]'
                        : 'hover:bg-[var(--bg)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-bold text-[var(--ink)]">
                        {s.itemName} × {s.qty}
                        {prevRet > 0 && (
                          <span className="ml-1.5 text-[10px] font-semibold text-[var(--warn)]">
                            ({fullyReturned ? 'Fully Returned' : `Returned ${prevRet} · Max ${rem}`})
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)]">
                        <span className="font-data">{s.billNo}</span> · {s.date} ·{' '}
                        {s.customerName || 'Walk-in'}
                      </div>
                    </div>
                    <b className="tabular-nums shrink-0 text-[var(--accent)]">{money(s.total)}</b>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">
            2. Return &amp; Credit Note Details
          </h2>
          {!selectedLine ? (
            <div className="py-12 text-center text-xs text-[var(--ink-muted)]">
              Select a sold item from the left to begin a return or exchange.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 text-xs">
                <div className="font-bold text-[var(--ink)]">{selectedLine.itemName}</div>
                <div className="text-[11px] text-[var(--ink-muted)]">
                  Bill <span className="font-data">{selectedLine.billNo}</span> · Sold: {selectedLine.qty} · Returnable max:{' '}
                  <b>{selectedRemainingQty}</b> · Net paid {money(selectedLine.total)}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                    Return Qty * (Max {selectedRemainingQty})
                  </label>
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    max={selectedRemainingQty || 1}
                    value={retQty}
                    onChange={(e) => handleQtyChange(e.target.value)}
                    className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                    Refund / Credit (₹) *
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={refundAmount}
                    onChange={(e) => setRefundAmount(e.target.value)}
                    className="tabular-nums w-full rounded-lg px-3 py-2 text-xs font-bold text-[var(--accent)]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                    Return Condition
                  </label>
                  <select
                    value={condition}
                    onChange={(e) => setCondition(e.target.value as 'Resalable' | 'Damaged')}
                    className="w-full rounded-lg px-3 py-2 text-xs"
                  >
                    <option value="Resalable">Resalable (Restock SKU)</option>
                    <option value="Damaged">Damaged (Do Not Restock)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                    Refund Mode
                  </label>
                  <select
                    value={refundMode}
                    onChange={(e) =>
                      setRefundMode(
                        e.target.value as 'Cash Drawer' | 'UPI' | 'Store Credit'
                      )
                    }
                    className="w-full rounded-lg px-3 py-2 text-xs"
                  >
                    <option value="Store Credit">Store Credit Voucher</option>
                    <option value="Cash Drawer">Cash Drawer Refund</option>
                    <option value="UPI">UPI Refund</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Return Reason
                </label>
                <select
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                >
                  <option>Shade / Size Mismatch</option>
                  <option>Customer Changed Mind</option>
                  <option>Defective / Broken Clasp</option>
                  <option>Wrong Product Delivered</option>
                  <option>Near Expiry / Damaged Seal</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                    Customer Name
                  </label>
                  <input
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className="w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                    Customer Mobile
                  </label>
                  <input
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    className="w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={submitting}
                onClick={handleProcessReturn}
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
              >
                <RotateCcw className="h-4 w-4" />
                {submitting ? 'Processing…' : 'Issue Credit Note & Process Return'}
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">
          Returns &amp; Credit Note Register ({returnsList.length})
        </h2>
        {returnsList.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
            No returns or credit notes issued yet.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {returnsList.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-bold text-[var(--ink)]">
                    <span className="font-data text-[var(--accent)]">{r.creditNoteNo}</span> ·{' '}
                    {r.itemName} × {r.qty}
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    {r.date} · Bill {r.billNo || '—'} · {r.customerName}
                    {r.customerPhone ? ` (${r.customerPhone})` : ''} · {r.condition} ·{' '}
                    {r.refundMode}
                    {r.loyaltyClawedBack && r.loyaltyClawedBack > 0
                      ? ` · -${r.loyaltyClawedBack} pts`
                      : ''}
                    {r.refundMode === 'Store Credit' && r.creditRedeemed
                      ? ` (Redeemed${r.redeemedBillNo ? ` on ${r.redeemedBillNo}` : ''})`
                      : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <b className="tabular-nums">{money(r.refundAmount)}</b>
                  {r.refundMode === 'Store Credit' && !r.creditRedeemed && (
                    <button
                      type="button"
                      onClick={async () => {
                        await markCreditRedeemedDb(r.id);
                        onToast(`${r.creditNoteNo} marked redeemed`);
                      }}
                      className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[11px] font-semibold text-[var(--ok)]"
                    >
                      <Check className="h-3 w-3" />
                      Mark Used
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => printCreditNote(r)}
                    className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[11px] font-semibold"
                  >
                    <Printer className="h-3 w-3" />
                    Print
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function OffersView({ user, onToast }: ViewProps) {
  const [coupons, setCoupons] = useState<PromoCoupon[]>([]);
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [type, setType] = useState<'percent' | 'flat'>('percent');
  const [value, setValue] = useState('');
  const [minBill, setMinBill] = useState('0');
  const [expiry, setExpiry] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const unsub = subscribeStoreCollection<PromoCoupon>('coupons', user, setCoupons);
    return () => unsub();
  }, [user]);

  const handleCreate = async () => {
    const cleanCode = code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const val = Number(value) || 0;
    const minB = Math.max(0, Number(minBill) || 0);
    if (!cleanCode || !title.trim() || val <= 0) {
      return onToast('Enter a valid coupon code, title, and discount value');
    }
    if (type === 'percent' && val > 90) {
      return onToast('Percentage discount cannot exceed 90%');
    }
    if (coupons.some((c) => c.code === cleanCode)) {
      return onToast(`Coupon ${cleanCode} already exists`);
    }

    setSaving(true);
    try {
      await saveCouponDb(user, {
        code: cleanCode,
        title: title.trim(),
        type,
        value: val,
        minBill: minB,
        expiry,
        active: true,
      });
      setCode('');
      setTitle('');
      setValue('');
      setMinBill('0');
      setExpiry('');
      onToast(`Offer ${cleanCode} created & active in POS`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to create coupon');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
          Offers &amp; Promo Coupons
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Create festive discounts, bridal combos, and promo codes usable directly at POS checkout.
        </p>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Create New Offer / Coupon</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Coupon Code *
            </label>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="e.g. KARWA15"
              className="font-data w-full rounded-lg px-3 py-2 text-xs uppercase"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Offer Title *
            </label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Karwa Chauth 15% Festive Offer"
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Discount Type
            </label>
            <select
              value={type}
              onChange={(e) => setType(e.target.value as 'percent' | 'flat')}
              className="w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="percent">Percentage (%)</option>
              <option value="flat">Flat Amount (₹)</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Discount Value *
            </label>
            <input
              type="number"
              min="1"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={type === 'percent' ? 'e.g. 15' : 'e.g. 200'}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Minimum Bill (₹)
            </label>
            <input
              type="number"
              min="0"
              value={minBill}
              onChange={(e) => setMinBill(e.target.value)}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Expiry Date (Optional)
            </label>
            <input
              type="date"
              value={expiry}
              onChange={(e) => setExpiry(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={handleCreate}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" />
          {saving ? 'Activating…' : 'Activate Promo Code'}
        </button>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">
          Store Coupons ({coupons.length})
        </h2>
        {coupons.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
            No promo coupons created yet.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {coupons.map((c) => (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Ticket className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span className="font-data font-bold text-[var(--ink)]">{c.code}</span>
                    <span className="text-[var(--ink-muted)]">· {c.title}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                    {c.type === 'percent' ? `${c.value}% off` : `${money(c.value)} flat off`} · Min bill{' '}
                    {money(c.minBill)} · Used {c.usedCount} times
                    {c.expiry ? ` · Expires ${c.expiry}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => toggleCouponDb(c.id, !c.active)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
                      c.active
                        ? 'border-[var(--ok)] text-[var(--ok)]'
                        : 'border-[var(--border)] text-[var(--ink-muted)]'
                    }`}
                  >
                    {c.active ? 'Active' : 'Paused'}
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteCouponDb(c.id)}
                    aria-label="Delete coupon"
                    className="rounded-md border border-[var(--border)] p-1.5 text-[var(--bad)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
