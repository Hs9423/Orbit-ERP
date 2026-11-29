import { useEffect, useMemo, useRef, useState } from 'react';
import Chart from 'chart.js/auto';
import {
  Receipt,
  Package,
  Download,
  ClipboardCheck,
  Gem,
  Heart,
  IndianRupee,
  Landmark,
  FileBarChart,
  CheckCircle2,
  ArrowRight,
  RotateCcw,
  Ticket,
  Sparkles,
  MessageCircle,
  Cake,
} from 'lucide-react';
import type {
  BridalBooking,
  CustomerProfile,
  DayEndReport,
  FinanceOpening,
  FinanceTx,
  FundingEntry,
  Product,
  PurchaseEntry,
  ReturnRecord,
  SaleRecord,
  StoreConfig,
  TabId,
  TagQueueItem,
  UserSession,
} from '../types/erp';
import {
  DEFAULT_STORE_CONFIG,
  localISODate,
  localISOFromDate,
  money,
  sum,
} from '../lib/storage';
import {
  computeDayEndStatus,
  effectiveUserRole,
  fetchFinanceConfigOpeningDb,
  seedSampleStoreData,
  subscribeOwnerCollection,
  subscribeStoreCollection,
} from '../lib/db';
import { fetchWaStatus, sendWaDirectMessage } from '../lib/whatsapp';

interface OverviewViewProps {
  user: UserSession;
  storeConfig?: StoreConfig;
  onNavigate: (tab: TabId) => void;
  onToast: (msg: string) => void;
}

interface PriorityAlert {
  level: 'high' | 'medium' | 'low';
  title: string;
  desc: string;
  route: TabId;
  action: string;
}

export function OverviewView({
  user,
  storeConfig = DEFAULT_STORE_CONFIG,
  onNavigate,
  onToast,
}: OverviewViewProps) {
  const isOwner = effectiveUserRole(user) === 'Owner';
  const today = localISODate();
  const todayLabel = useMemo(
    () =>
      new Date().toLocaleDateString('en-IN', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
      }),
    []
  );

  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [bookings, setBookings] = useState<BridalBooking[]>([]);
  const [returnsList, setReturnsList] = useState<ReturnRecord[]>([]);
  const [dayEndReports, setDayEndReports] = useState<DayEndReport[]>([]);
  const [purchases, setPurchases] = useState<PurchaseEntry[]>([]);
  const [tagQueue, setTagQueue] = useState<TagQueueItem[]>([]);
  const [customers, setCustomers] = useState<CustomerProfile[]>([]);
  const [financeTx, setFinanceTx] = useState<FinanceTx[]>([]);
  const [fundingLedger, setFundingLedger] = useState<FundingEntry[]>([]);
  const [opening, setOpening] = useState<FinanceOpening | null>(null);
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [waConnected, setWaConnected] = useState(false);
  const [sentWishIds, setSentWishIds] = useState<string[]>([]);

  useEffect(() => {
    fetchWaStatus()
      .then((s) => setWaConnected(s.status === 'connected'))
      .catch(() => setWaConnected(false));
  }, []);

  const chartCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const chartInstanceRef = useRef<Chart | null>(null);

  useEffect(() => {
    setLoading(true);
    let prodLoaded = false;
    const checkDone = () => {
      if (prodLoaded) setLoading(false);
    };

    const unsubs: Array<() => void> = [
      subscribeStoreCollection<Product>('products', user, (rows) => {
        setProducts(rows);
        prodLoaded = true;
        checkDone();
      }),
      subscribeStoreCollection<SaleRecord>('sales', user, setSales),
      subscribeStoreCollection<BridalBooking>('bookings', user, setBookings),
      subscribeStoreCollection<ReturnRecord>('returns', user, setReturnsList),
      subscribeStoreCollection<DayEndReport>('dayEndReports', user, setDayEndReports),
      subscribeStoreCollection<PurchaseEntry>('purchases', user, setPurchases),
      subscribeStoreCollection<TagQueueItem>('tagQueue', user, setTagQueue),
      subscribeStoreCollection<CustomerProfile>('customers', user, setCustomers),
    ];

    if (user.role === 'Owner') {
      unsubs.push(subscribeOwnerCollection<FinanceTx>('financeTx', user, setFinanceTx));
      unsubs.push(subscribeOwnerCollection<FundingEntry>('fundingLedger', user, setFundingLedger));
      fetchFinanceConfigOpeningDb()
        .then((cfg) => setOpening(cfg))
        .catch(() => setOpening(null));
    } else {
      setFinanceTx([]);
      setFundingLedger([]);
      setOpening(null);
    }

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [user]);

  const activeSales = useMemo(() => sales.filter((x) => x.voided !== true), [sales]);

  const dayStatus = useMemo(
    () =>
      computeDayEndStatus({
        today,
        sales: activeSales,
        returns: returnsList,
        reports: dayEndReports,
        opening,
        financeTx: user.role === 'Owner' ? financeTx : [],
      }),
    [today, activeSales, returnsList, dayEndReports, opening, financeTx, user.role]
  );

  const upcomingCelebrations = useMemo(() => {
    const windowDays = new Map<string, number>();
    for (let i = 0; i <= 7; i++) {
      const d = new Date(today + 'T00:00:00');
      d.setDate(d.getDate() + i);
      windowDays.set(localISOFromDate(d).slice(5, 10), i);
    }
    const items: Array<{
      id: string;
      name: string;
      phone: string;
      occasion: 'Birthday' | 'Anniversary';
      mmdd: string;
      daysAway: number;
    }> = [];
    customers.forEach((c) => {
      if (c.dob && c.dob.length >= 10) {
        const md = c.dob.slice(5, 10);
        if (windowDays.has(md)) {
          items.push({
            id: `${c.id}_dob`,
            name: c.name,
            phone: c.phone,
            occasion: 'Birthday',
            mmdd: md,
            daysAway: windowDays.get(md) || 0,
          });
        }
      }
      if (c.anniversary && c.anniversary.length >= 10) {
        const md = c.anniversary.slice(5, 10);
        if (windowDays.has(md)) {
          items.push({
            id: `${c.id}_ann`,
            name: c.name,
            phone: c.phone,
            occasion: 'Anniversary',
            mmdd: md,
            daysAway: windowDays.get(md) || 0,
          });
        }
      }
    });
    return items.sort((a, b) => a.daysAway - b.daysAway);
  }, [customers, today]);

  const metrics = useMemo(() => {
    const todayRows = activeSales.filter((x) => x.date === today);
    const todaySales = sum(todayRows, (x) => Number(x.total) || 0);
    const billMap = new Map<string, SaleRecord>();
    todayRows.forEach((x, i) => {
      const id = x.billNo || x.lineId || `line-${i}`;
      if (!billMap.has(id)) billMap.set(id, x);
    });
    const billCount = billMap.size;
    const aov = billCount ? todaySales / billCount : 0;

    const costMap = Object.fromEntries(products.map((x) => [x.id, Number(x.purchasePrice)]));
    const getUnitCost = (x: SaleRecord): number | null => {
      if (x.costEach !== undefined && Number.isFinite(Number(x.costEach))) {
        const c = Number(x.costEach);
        if (x.itemId === 'MISC' || c > 0) return c;
      }
      const mapped =
        x.itemId && Object.prototype.hasOwnProperty.call(costMap, x.itemId)
          ? costMap[x.itemId]
          : NaN;
      if (Number.isFinite(mapped) && (x.itemId === 'MISC' || mapped > 0)) return mapped;
      return null;
    };

    let knownLines = 0;
    let cogs = 0;
    todayRows.forEach((x) => {
      const unitCost = getUnitCost(x);
      if (unitCost !== null) {
        knownLines++;
        cogs += (Number(x.qty) || 0) * unitCost;
      }
    });
    const costCoverage = todayRows.length ? knownLines / todayRows.length : 1;

    const stockValue = sum(products, (x) => (Number(x.stock) || 0) * (Number(x.purchasePrice) || 0));
    const retailValue = sum(products, (x) => (Number(x.stock) || 0) * (Number(x.price) || 0));
    const low = products.filter((x) => (Number(x.stock) || 0) <= (Number(x.alert) || 3));
    const out = products.filter((x) => (Number(x.stock) || 0) <= 0);

    const now = new Date(today + 'T00:00:00');
    const in60 = new Date(now.getTime() + 60 * 86400000);
    const expired = products.filter((x) => x.expiry && new Date(x.expiry + 'T00:00:00') < now);
    const expiring = products.filter(
      (x) =>
        x.expiry &&
        new Date(x.expiry + 'T00:00:00') >= now &&
        new Date(x.expiry + 'T00:00:00') <= in60
    );

    const activeBookings = bookings.filter(
      (x) => !['Delivered', 'Cancelled'].includes(x.status || 'Confirmed')
    );
    const overdueRentals = bookings.filter(
      (x) =>
        x.bookingType === 'Rental' &&
        Boolean(x.returnDate) &&
        x.returnDate < today &&
        !['Delivered', 'Cancelled'].includes(x.status || '')
    );
    const bookingDue = sum(activeBookings, (x) =>
      Math.max(0, (Number(x.total) || 0) - (Number(x.advance) || 0))
    );

    const unredeemedCredits = returnsList.filter(
      (r) => r.refundMode === 'Store Credit' && !r.creditRedeemed
    );

    return {
      todayLines: todayRows.length,
      todaySales,
      billCount,
      aov,
      costCoverage,
      missingCostCount: todayRows.length - knownLines,
      grossProfit: todaySales - cogs,
      stockValue,
      retailValue,
      low,
      out,
      expired,
      expiring,
      activeBookings,
      overdueRentals,
      bookingDue,
      unredeemedCredits,
    };
  }, [activeSales, products, bookings, returnsList, today]);

  const ownerMoney = useMemo(() => {
    if (!isOwner) return null;
    const openCfg = opening || {
      date: today,
      drawer: 0,
      bank: 0,
      upi: 0,
      vault: 0,
    };
    const billRows = new Map<string, SaleRecord>();
    activeSales
      .filter((x) => x.date >= (openCfg.date || today))
      .forEach((x, i) => {
        const id = x.billNo || x.lineId || `sale-${i}`;
        if (!billRows.has(id)) billRows.set(id, x);
      });
    const balances: Record<string, number> = {
      drawer: Number(openCfg.drawer) || 0,
      bank: Number(openCfg.bank) || 0,
      upi: Number(openCfg.upi) || 0,
      vault: Number(openCfg.vault) || 0,
    };
    const billVals = [...billRows.values()];
    balances.drawer += sum(billVals, (x) => Number(x.cashPaid) || 0);
    balances.upi += sum(billVals, (x) => Number(x.upiPaid) || 0);
    const finTxIds = new Set(financeTx.map((x) => x.id));
    financeTx.forEach((x) => {
      if (x.date < (openCfg.date || '')) return;
      if (x.from && balances[x.from] !== undefined) balances[x.from] -= Number(x.amount) || 0;
      if (x.to && balances[x.to] !== undefined) balances[x.to] += Number(x.amount) || 0;
    });
    // Reconcile Staff-processed Cash Drawer / UPI returns that do not have an Owner financeTx row
    returnsList.forEach((r) => {
      if (r.date < (openCfg.date || '') || finTxIds.has(r.id)) return;
      if (r.refundMode === 'Cash Drawer') balances.drawer -= Number(r.refundAmount) || 0;
      if (r.refundMode === 'UPI') balances.upi -= Number(r.refundAmount) || 0;
    });

    const partnerLoans =
      sum(
        fundingLedger.filter((x) => x.type === 'partner_loan'),
        (x) => x.amount
      ) -
      sum(
        fundingLedger.filter((x) => x.type === 'partner_loan_repay'),
        (x) => x.amount
      );
    const externalDebt =
      sum(
        fundingLedger.filter((x) => x.type === 'external_loan' || x.type === 'other_debt'),
        (x) => x.amount
      ) -
      sum(
        fundingLedger.filter((x) => x.type === 'external_loan_repay' || x.type === 'other_debt_repay'),
        (x) => x.amount
      );
    const supplierDue: Record<string, number> = {};
    financeTx.forEach((x) => {
      const k = x.party || 'Unspecified';
      if (x.category === 'supplier_credit') supplierDue[k] = (supplierDue[k] || 0) + (Number(x.amount) || 0);
      if (x.category === 'vendor_payment' && !x.id.startsWith('pur_') && !x.id.startsWith('purpay_')) {
        supplierDue[k] = (supplierDue[k] || 0) - (Number(x.amount) || 0);
      }
    });
    const manualSupplierDue = sum(Object.values(supplierDue), (v) => Math.max(0, v));
    const purchaseInvoiceDue = sum(purchases, (p) =>
      Math.max(0, (Number(p.amount) || 0) - (Number(p.paid) || 0))
    );
    const dueTotal = manualSupplierDue + purchaseInvoiceDue;

    return {
      cards: [
        ['Cash Drawer', balances.drawer],
        ['UPI', balances.upi],
        ['Bank', balances.bank],
        ['Safe Vault', balances.vault],
        ['Partner Loans', Math.max(0, partnerLoans)],
        ['External Debt', Math.max(0, externalDebt)],
        ['Supplier Dues', dueTotal],
      ] as Array<[string, number]>,
      dueTotal,
    };
  }, [isOwner, opening, activeSales, returnsList, financeTx, fundingLedger, purchases, today]);

  const labelCount = sum(tagQueue, (x) => Number(x.copies) || 0);

  const alerts = useMemo<PriorityAlert[]>(() => {
    const list: PriorityAlert[] = [];
    if (metrics.overdueRentals.length) {
      list.push({
        level: 'high',
        title: `${metrics.overdueRentals.length} bridal rental(s) overdue for return`,
        desc: 'Follow up with customers on overdue sets and security deposits.',
        route: 'bookings',
        action: 'Check rentals',
      });
    }
    if (metrics.out.length) {
      list.push({
        level: 'high',
        title: `${metrics.out.length} SKU(s) are out of stock`,
        desc: 'Review the affected products and create a replenishment purchase.',
        route: 'items',
        action: 'Review stock',
      });
    }
    if (metrics.expired.length) {
      list.push({
        level: 'high',
        title: `${metrics.expired.length} SKU(s) have expired`,
        desc: 'Remove expired products from sale and review affected batches.',
        route: 'items',
        action: 'Review expired',
      });
    }
    if (metrics.expiring.length) {
      list.push({
        level: 'medium',
        title: `${metrics.expiring.length} SKU(s) expire within 60 days`,
        desc: 'Check batches, shelf quantities and markdown or return options.',
        route: 'items',
        action: 'Review expiry',
      });
    }
    if (metrics.low.length > metrics.out.length) {
      list.push({
        level: 'medium',
        title: `${metrics.low.length - metrics.out.length} SKU(s) below reorder level`,
        desc: 'Prioritise replenishment for fast-moving products.',
        route: 'items',
        action: 'Review low stock',
      });
    }
    if (!dayStatus.closed) {
      list.push({
        level: 'medium',
        title: 'Day-end closing is still pending',
        desc: 'Count physical cash and verify the UPI balance.',
        route: 'dayend',
        action: 'Close the day',
      });
    }
    if (isOwner && ownerMoney && ownerMoney.dueTotal > 0) {
      list.push({
        level: 'medium',
        title: `Supplier payments outstanding: ${money(ownerMoney.dueTotal)}`,
        desc: 'Review supplier balances and payment due dates.',
        route: 'payments',
        action: 'Review payables',
      });
    }
    if (metrics.unredeemedCredits.length) {
      list.push({
        level: 'low',
        title: `${metrics.unredeemedCredits.length} active Store Credit note(s)`,
        desc: `Customers hold ${money(sum(metrics.unredeemedCredits, (c) => c.refundAmount))} in redeemable credit.`,
        route: 'returns',
        action: 'View credits',
      });
    }
    const dueBookings = metrics.activeBookings.filter(
      (x) => (Number(x.total) || 0) > (Number(x.advance) || 0)
    );
    if (dueBookings.length) {
      list.push({
        level: 'low',
        title: `${dueBookings.length} bridal booking(s) have a balance due`,
        desc: `Pending customer balance: ${money(metrics.bookingDue)}. Follow up before pickup.`,
        route: 'bookings',
        action: 'Review bookings',
      });
    }
    if (upcomingCelebrations.length) {
      list.push({
        level: 'low',
        title: `${upcomingCelebrations.length} customer birthday / anniversary event(s) in next 7 days`,
        desc: 'Send personalised WhatsApp wishes and boutique invitations.',
        route: 'customers',
        action: 'Send Wishes',
      });
    }
    if (labelCount) {
      list.push({
        level: 'low',
        title: `${labelCount} product label(s) waiting to print`,
        desc: 'Print queued SKU labels and attach them to stock.',
        route: 'items',
        action: 'Print labels',
      });
    }
    return list;
  }, [metrics, dayStatus.closed, isOwner, ownerMoney, upcomingCelebrations.length, labelCount]);

  const topSkus = useMemo(() => {
    const cutoff = new Date(today + 'T00:00:00');
    cutoff.setDate(cutoff.getDate() - 29);
    const cutoffStr = localISOFromDate(cutoff);
    const skuSales: Record<string, { id: string; name: string; qty: number; value: number }> = {};
    activeSales
      .filter((x) => x.date >= cutoffStr)
      .forEach((x) => {
        const id = x.itemId || 'Unknown';
        const nm = x.itemName || id;
        if (!skuSales[id]) skuSales[id] = { id, name: nm, qty: 0, value: 0 };
        skuSales[id].qty += Number(x.qty) || 0;
        skuSales[id].value += Number(x.total) || 0;
      });
    return Object.values(skuSales)
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 5);
  }, [activeSales, today]);

  useEffect(() => {
    const canvas = chartCanvasRef.current;
    if (!canvas) return;
    if (chartInstanceRef.current) {
      chartInstanceRef.current.destroy();
      chartInstanceRef.current = null;
    }

    const days: Array<{ label: string; sales: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today + 'T00:00:00');
      d.setDate(d.getDate() - i);
      const key = localISOFromDate(d);
      days.push({
        label: d.toLocaleDateString('en-IN', { weekday: 'short' }),
        sales: sum(
          activeSales.filter((x) => x.date === key),
          (x) => Number(x.total) || 0
        ),
      });
    }

    chartInstanceRef.current = new Chart(canvas, {
      type: 'line',
      data: {
        labels: days.map((x) => x.label),
        datasets: [
          {
            label: 'Sales ₹',
            data: days.map((x) => x.sales),
            borderColor: '#8f2858',
            backgroundColor: 'rgba(143, 40, 88, 0.10)',
            fill: true,
            tension: 0.3,
            pointRadius: 3,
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
            ticks: {
              callback: (v) => '₹' + Number(v).toLocaleString('en-IN'),
            },
          },
        },
      },
    });

    return () => {
      if (chartInstanceRef.current) {
        chartInstanceRef.current.destroy();
        chartInstanceRef.current = null;
      }
    };
  }, [activeSales, today]);

  const handleSeedStore = async () => {
    setSeeding(true);
    try {
      await seedSampleStoreData(user);
      onToast(`Sample ${storeConfig.name} catalogue, offers & bridal booking added`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not load sample store data');
    } finally {
      setSeeding(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-xs font-medium text-[var(--ink-muted)]">
            {storeConfig.name} · {isOwner ? 'Owner Control Centre' : 'Store Workspace'} · {todayLabel}
          </div>
          <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-[var(--ink)]">
            {isOwner ? 'Business Command Centre' : 'Store Overview'}
          </h1>
        </div>
      </div>

      {/* Empty Store Onboarding */}
      {!loading && products.length === 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[var(--accent)] bg-[var(--accent-soft)] p-4">
          <div className="flex items-start gap-2.5">
            <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-[var(--accent)]" />
            <div>
              <div className="text-sm font-bold text-[var(--ink)]">
                Your Cloud Store Database Is Ready
              </div>
              <p className="text-xs text-[var(--ink-muted)]">
                Add your first product in Inventory or load starter Ladli Beauty cosmetics, bangles, promo coupons, and suppliers to begin immediately.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={seeding}
              onClick={handleSeedStore}
              className="rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
            >
              {seeding ? 'Loading Sample Data…' : 'Load Sample Store Data'}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('items')}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-xs font-semibold hover:border-[var(--accent)]"
            >
              Add Product Manually
            </button>
          </div>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
            Today&apos;s Net Sales
          </div>
          <div className="tabular-nums mt-1.5 text-2xl font-extrabold text-[var(--ink)]">
            {money(metrics.todaySales)}
          </div>
          <div className="mt-1 text-[11px] text-[var(--ink-muted)]">
            {metrics.todayLines} item line(s)
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
            Bills Today
          </div>
          <div className="tabular-nums mt-1.5 text-2xl font-extrabold text-[var(--ink)]">
            {metrics.billCount}
          </div>
          <div className="tabular-nums mt-1 text-[11px] text-[var(--ink-muted)]">
            Average bill {money(metrics.aov)}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
            Gross Profit Estimate
          </div>
          <div className="tabular-nums mt-1.5 text-2xl font-extrabold text-[var(--ink)]">
            {metrics.costCoverage >= 0.999 ? money(metrics.grossProfit) : 'Incomplete'}
          </div>
          <div className="mt-1 text-[11px] text-[var(--ink-muted)]">
            {metrics.costCoverage >= 0.999
              ? 'Based on saved product costs'
              : `${metrics.missingCostCount} line(s) missing cost`}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
            Inventory at Cost
          </div>
          <div className="tabular-nums mt-1.5 text-2xl font-extrabold text-[var(--ink)]">
            {money(metrics.stockValue)}
          </div>
          <div className="tabular-nums mt-1 text-[11px] text-[var(--ink-muted)]">
            Retail value {money(metrics.retailValue)}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
            Low / Out of Stock
          </div>
          <div className="tabular-nums mt-1.5 text-2xl font-extrabold text-[var(--ink)]">
            {metrics.low.length} / {metrics.out.length}
          </div>
          <div className="mt-1 text-[11px] text-[var(--ink-muted)]">
            Replenishment attention
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
            Active Bridal Bookings
          </div>
          <div className="tabular-nums mt-1.5 text-2xl font-extrabold text-[var(--ink)]">
            {metrics.activeBookings.length}
          </div>
          <div className="tabular-nums mt-1 text-[11px] text-[var(--ink-muted)]">
            Pending balance {money(metrics.bookingDue)}
          </div>
        </div>
      </div>

      {/* Priority Action Centre */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[var(--ink)]">Priority Action Centre</h2>
            <p className="text-xs text-[var(--ink-muted)]">
              Live database alerts, ordered by urgency
            </p>
          </div>
          <span className="tabular-nums text-xs font-semibold text-[var(--ink-muted)]">
            {alerts.length} action(s)
          </span>
        </div>

        {alerts.length === 0 ? (
          <div className="py-5 text-center text-xs text-[var(--ink-muted)]">
            No urgent actions found. Store records currently show no outstanding operational alerts.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {alerts.map((a, idx) => (
              <div
                key={idx}
                className="flex flex-wrap items-center justify-between gap-3 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[11px] font-bold uppercase ${
                        a.level === 'high'
                          ? 'text-[var(--bad)]'
                          : a.level === 'medium'
                          ? 'text-[var(--warn)]'
                          : 'text-[var(--accent)]'
                      }`}
                    >
                      [{a.level}]
                    </span>
                    <span className="text-xs font-bold text-[var(--ink)]">{a.title}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{a.desc}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate(a.route)}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] whitespace-nowrap"
                >
                  {a.action}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Owner Money Position */}
      {isOwner && ownerMoney && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[var(--ink)]">Money Position</h2>
              <p className="text-xs text-[var(--ink-muted)]">
                Owner-only view · live from Firestore opening balances, refunds and purchase dues
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('payments')}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)] whitespace-nowrap"
            >
              Open Finance
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
            {ownerMoney.cards.map(([label, val]) => (
              <div
                key={label}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3"
              >
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                  {label}
                </div>
                <div className="tabular-nums mt-1 text-base font-extrabold text-[var(--ink)]">
                  {money(val)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Upcoming Birthdays & Anniversaries */}
      {upcomingCelebrations.length > 0 && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cake className="h-4 w-4 text-[var(--accent)]" />
              <div>
                <h2 className="text-sm font-bold text-[var(--ink)]">
                  Upcoming Customer Celebrations (Next 7 Days)
                </h2>
                <p className="text-xs text-[var(--ink-muted)]">
                  Send warm wishes and festive discounts via WhatsApp
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('customers')}
              className="text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              All Customers
            </button>
          </div>
          <div className="divide-y divide-[var(--border)]">
            {upcomingCelebrations.slice(0, 6).map((item) => {
              const digits = item.phone.replace(/\D/g, '');
              const when =
                item.daysAway === 0
                  ? 'Today'
                  : item.daysAway === 1
                  ? 'Tomorrow'
                  : `In ${item.daysAway} days`;
              const wishMsg = `Namaste ${item.name}! Wishing you a very Happy ${item.occasion} from ${storeConfig.name}! Visit us this week for a special boutique surprise.`;
              const waHref =
                digits.length >= 10
                  ? `https://wa.me/91${digits.slice(-10)}?text=${encodeURIComponent(wishMsg)}`
                  : '';
              return (
                <div key={item.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                  <div>
                    <b className="text-[var(--ink)]">{item.name}</b> ·{' '}
                    <span className="font-semibold text-[var(--accent)]">{item.occasion}</span>{' '}
                    <span className="text-[var(--ink-muted)]">({when} · {item.mmdd})</span>
                  </div>
                  {waHref && (
                    <div className="flex items-center gap-1.5">
                      {waConnected && (
                        <button
                          type="button"
                          disabled={sentWishIds.includes(item.id)}
                          onClick={async () => {
                            try {
                              await sendWaDirectMessage({
                                phone: item.phone,
                                message: wishMsg,
                                context: `${item.occasion} Wish`,
                              });
                              setSentWishIds((prev) => [...prev, item.id]);
                              onToast(`Sent ${item.occasion} wish directly to ${item.name}`);
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : 'Direct send failed');
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                        >
                          <MessageCircle className="h-3 w-3" />
                          {sentWishIds.includes(item.id) ? 'Sent' : 'Send Direct'}
                        </button>
                      )}
                      <a
                        href={waHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:border-emerald-500 dark:text-emerald-400"
                      >
                        <MessageCircle className="h-3 w-3" />
                        {waConnected ? 'wa.me' : 'Send Wish'}
                      </a>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Sales Trend & Top SKUs */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-[var(--ink)]">Sales Trend</h2>
              <p className="text-xs text-[var(--ink-muted)]">Last 7 days</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('dash')}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs font-semibold hover:border-[var(--accent)]"
            >
              Analytics <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          <div className="h-52">
            <canvas ref={chartCanvasRef} />
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-[var(--ink)]">Top-Selling SKUs</h2>
              <p className="text-xs text-[var(--ink-muted)]">Units sold in the last 30 days</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('salesHistory')}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs font-semibold hover:border-[var(--accent)]"
            >
              Sales History <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          {topSkus.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--ink-muted)]">
              No sales recorded in the last 30 days.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {topSkus.map((x, i) => (
                <div key={x.id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                  <div className="min-w-0">
                    <div className="truncate font-bold text-[var(--ink)]">
                      {i + 1}. {x.name}
                    </div>
                    <div className="font-data text-[11px] text-[var(--ink-muted)]">
                      SKU {x.id} · {money(x.value)}
                    </div>
                  </div>
                  <b className="tabular-nums shrink-0 font-bold text-[var(--ink)]">
                    {x.qty} units
                  </b>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Quick Actions */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="mb-3">
          <h2 className="text-sm font-bold text-[var(--ink)]">Quick Actions</h2>
          <p className="text-xs text-[var(--ink-muted)]">Common workflows</p>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
          {[
            { tab: 'sell' as TabId, icon: Receipt, title: 'New Bill', desc: 'Scan & checkout' },
            { tab: 'items' as TabId, icon: Package, title: 'Products & SKUs', desc: 'Add & print labels' },
            { tab: 'returns' as TabId, icon: RotateCcw, title: 'Returns & Credits', desc: 'Refund & restock' },
            { tab: 'offers' as TabId, icon: Ticket, title: 'Offers & Coupons', desc: 'Festival promos' },
            { tab: 'purchases' as TabId, icon: Download, title: 'Record Purchase', desc: 'Supplier invoice' },
            { tab: 'stockAudit' as TabId, icon: ClipboardCheck, title: 'Stock Count', desc: 'Reconcile shelf' },
            { tab: 'bookings' as TabId, icon: Gem, title: 'Bridal Studio', desc: 'Orders & rentals' },
            { tab: 'customers' as TabId, icon: Heart, title: 'Customers', desc: 'Profiles & loyalty' },
            ...(isOwner
              ? [
                  { tab: 'payments' as TabId, icon: IndianRupee, title: 'Finance', desc: 'Ledgers & reports' },
                  { tab: 'capital' as TabId, icon: Landmark, title: 'Capital', desc: 'Partners & loans' },
                ]
              : []),
            { tab: 'reports' as TabId, icon: FileBarChart, title: 'Reports', desc: 'Exports & backup' },
            { tab: 'dayend' as TabId, icon: CheckCircle2, title: 'Close the Day', desc: 'Cash & UPI tally' },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.tab}
                type="button"
                onClick={() => onNavigate(item.tab)}
                className="flex flex-col items-start rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--bg)]"
              >
                <div className="flex h-7 w-7 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent)]">
                  <Icon className="h-4 w-4" />
                </div>
                <div className="mt-2 text-xs font-bold text-[var(--ink)]">{item.title}</div>
                <div className="text-[11px] text-[var(--ink-muted)]">{item.desc}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Inventory Health & Store Operations Queue */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-[var(--ink)]">Inventory Health</h2>
            <button
              type="button"
              onClick={() => onNavigate('items')}
              className="text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              Open Inventory
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] text-[var(--ink-muted)]">Active SKUs</div>
              <div className="tabular-nums mt-0.5 text-base font-bold">{products.length}</div>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] text-[var(--ink-muted)]">Stock Units</div>
              <div className="tabular-nums mt-0.5 text-base font-bold">
                {sum(products, (x) => Number(x.stock) || 0).toLocaleString('en-IN')}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] text-[var(--ink-muted)]">Low Stock</div>
              <div className="tabular-nums mt-0.5 text-base font-bold">{metrics.low.length}</div>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] text-[var(--ink-muted)]">Expired / Expiring Soon</div>
              <div className="tabular-nums mt-0.5 text-base font-bold">
                {metrics.expired.length} / {metrics.expiring.length}
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Store Operations Queue</h2>
          <div className="divide-y divide-[var(--border)] text-xs">
            <div className="flex items-center justify-between py-2.5">
              <span className="text-[var(--ink-muted)]">Label print queue</span>
              <b className="tabular-nums">{labelCount}</b>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <span className="text-[var(--ink-muted)]">Active Store Credits</span>
              <b className="tabular-nums">{metrics.unredeemedCredits.length}</b>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <span className="text-[var(--ink-muted)]">Active bridal bookings</span>
              <b className="tabular-nums">{metrics.activeBookings.length}</b>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <span className="text-[var(--ink-muted)]">Supplier purchase entries</span>
              <b className="tabular-nums">{purchases.length}</b>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
