import { useEffect, useMemo, useRef, useState } from 'react';
import Chart from 'chart.js/auto';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Card,
  CardActionArea,
  CardContent,
  Chip,
  Divider,
  LinearProgress,
  Paper,
  Stack,
  Typography,
  alpha,
  useTheme,
} from '@mui/material';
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
  TrendingUp,
  AlertTriangle,
  Wallet,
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
  const theme = useTheme();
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

  const maxTopSkuQty = topSkus.length ? Math.max(...topSkus.map((s) => s.qty), 1) : 1;
  const stockHealthPct = products.length
    ? Math.max(0, Math.round(((products.length - metrics.low.length) / products.length) * 100))
    : 100;

  return (
    <Stack spacing={2.5}>
      {/* Executive Store Pulse Banner */}
      <Paper
        variant="outlined"
        sx={{
          p: { xs: 2.25, sm: 3 },
          borderRadius: 4,
          background: `linear-gradient(135deg, ${alpha(theme.palette.primary.main, 0.09)} 0%, ${alpha(theme.palette.secondary.main, 0.06)} 55%, ${theme.palette.background.paper} 100%)`,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 2,
        }}
      >
        <Box>
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: "center", flexWrap: "wrap",  mb: 0.75 }}>
            <Chip
              size="small"
              color="primary"
              label={isOwner ? 'Owner Control Centre' : 'Store Workspace'}
              sx={{ height: 22, fontSize: 11 }}
            />
            <Chip
              size="small"
              variant="outlined"
              color={waConnected ? 'success' : 'default'}
              icon={<MessageCircle size={12} />}
              label={waConnected ? 'WhatsApp Connected' : 'WhatsApp Offline'}
              onClick={isOwner ? () => onNavigate('whatsapp') : undefined}
              sx={{ height: 22, fontSize: 11 }}
            />
            <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
              {storeConfig.name} · {todayLabel}
            </Typography>
          </Stack>
          <Typography variant="h5" sx={{ fontWeight: 800 }}>
            {isOwner ? 'Business Command Centre' : 'Store Overview'}
          </Typography>
        </Box>

        <Stack direction="row" spacing={1.25} useFlexGap sx={{ flexWrap: "wrap" }}>
          <Button
            variant="contained"
            startIcon={<Receipt size={16} />}
            onClick={() => onNavigate('sell')}
          >
            New POS Bill
          </Button>
          <Button
            variant="outlined"
            startIcon={<CheckCircle2 size={16} />}
            onClick={() => onNavigate('dayend')}
          >
            {dayStatus.closed ? 'Day Closed' : 'Close the Day'}
          </Button>
        </Stack>
      </Paper>

      {/* Empty Store Onboarding */}
      {!loading && products.length === 0 && (
        <Alert
          severity="info"
          icon={<Sparkles size={20} />}
          sx={{
            borderRadius: 3.5,
            border: `1px dashed ${theme.palette.primary.main}`,
            bgcolor: alpha(theme.palette.primary.main, 0.06),
            alignItems: 'center',
          }}
          action={
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
              <Button
                size="small"
                variant="contained"
                disabled={seeding}
                onClick={handleSeedStore}
              >
                {seeding ? 'Loading…' : 'Load Sample Store Data'}
              </Button>
              <Button
                size="small"
                variant="outlined"
                onClick={() => onNavigate('items')}
              >
                Add Product
              </Button>
            </Stack>
          }
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
            Your Cloud Store Database Is Ready
          </Typography>
          <Typography variant="caption" color="text.secondary">
            Add your first product in Inventory or load starter Ladli Beauty cosmetics, bangles, promo coupons, and suppliers to begin immediately.
          </Typography>
        </Alert>
      )}

      {/* KPI Grid */}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' },
          gap: 2,
        }}
      >
        {[
          {
            label: "Today's Net Sales",
            value: money(metrics.todaySales),
            sub: `${metrics.todayLines} item line(s) billed`,
            icon: IndianRupee,
            color: theme.palette.primary.main,
          },
          {
            label: 'Bills Today',
            value: String(metrics.billCount),
            sub: `Average bill ${money(metrics.aov)}`,
            icon: Receipt,
            color: theme.palette.secondary.main,
          },
          {
            label: 'Gross Profit Estimate',
            value: metrics.costCoverage >= 0.999 ? money(metrics.grossProfit) : 'Incomplete',
            sub:
              metrics.costCoverage >= 0.999
                ? 'Based on saved product costs'
                : `${metrics.missingCostCount} line(s) missing cost`,
            icon: TrendingUp,
            color: theme.palette.success.main,
          },
          {
            label: 'Inventory at Cost',
            value: money(metrics.stockValue),
            sub: `Retail value ${money(metrics.retailValue)}`,
            icon: Package,
            color: theme.palette.primary.main,
          },
          {
            label: 'Low / Out of Stock',
            value: `${metrics.low.length} / ${metrics.out.length}`,
            sub: `${stockHealthPct}% SKUs healthy`,
            icon: AlertTriangle,
            color: metrics.out.length > 0 ? theme.palette.error.main : theme.palette.warning.main,
            progress: stockHealthPct,
          },
          {
            label: 'Active Bridal Bookings',
            value: String(metrics.activeBookings.length),
            sub: `Pending balance ${money(metrics.bookingDue)}`,
            icon: Gem,
            color: theme.palette.secondary.main,
          },
        ].map((kpi) => {
          const Icon = kpi.icon;
          return (
            <Card
              key={kpi.label}
              sx={{
                '&:hover': {
                  borderColor: alpha(kpi.color, 0.5),
                  transform: 'translateY(-1px)',
                },
              }}
            >
              <CardContent sx={{ p: 2.25, '&:last-child': { pb: 2.25 } }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start", justifyContent: "space-between" }}>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', fontSize: 10.5 }}
                  >
                    {kpi.label}
                  </Typography>
                  <Avatar
                    variant="rounded"
                    sx={{
                      width: 30,
                      height: 30,
                      borderRadius: 2,
                      bgcolor: alpha(kpi.color, 0.12),
                      color: kpi.color,
                    }}
                  >
                    <Icon size={15} />
                  </Avatar>
                </Stack>
                <Typography
                  variant="h5"
                  className="tabular-nums"
                  sx={{ fontWeight: 800, mt: 1, mb: 0.5, fontSize: { xs: '1.2rem', sm: '1.45rem' } }}
                >
                  {kpi.value}
                </Typography>
                <Typography variant="caption" color="text.secondary" className="tabular-nums">
                  {kpi.sub}
                </Typography>
                {typeof kpi.progress === 'number' && (
                  <LinearProgress
                    variant="determinate"
                    value={kpi.progress}
                    color={kpi.progress > 80 ? 'success' : kpi.progress > 50 ? 'warning' : 'error'}
                    sx={{ mt: 1, height: 5, borderRadius: 4 }}
                  />
                )}
              </CardContent>
            </Card>
          );
        })}
      </Box>

      {/* Priority Action Centre */}
      <Card>
        <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
          <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between",  mb: 1.5 }}>
            <Box>
              <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
                Priority Action Centre
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Live database alerts, ordered by urgency
              </Typography>
            </Box>
            <Chip
              size="small"
              label={`${alerts.length} action(s)`}
              color={alerts.some((a) => a.level === 'high') ? 'error' : 'default'}
              variant="outlined"
            />
          </Stack>

          {alerts.length === 0 ? (
            <Alert severity="success" variant="outlined" sx={{ borderRadius: 2.5 }}>
              No urgent actions found. Store records currently show no outstanding operational alerts.
            </Alert>
          ) : (
            <Stack divider={<Divider flexItem />} spacing={0}>
              {alerts.map((a, idx) => (
                <Stack
                  key={idx}
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={1.5}
                  sx={{ alignItems: { xs: 'flex-start', sm: 'center' }, justifyContent: 'space-between', py: 1.5 }}
                >
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: "center", flexWrap: "wrap" }}>
                      <Chip
                        size="small"
                        label={a.level.toUpperCase()}
                        color={a.level === 'high' ? 'error' : a.level === 'medium' ? 'warning' : 'primary'}
                        sx={{ height: 20, fontSize: 10 }}
                      />
                      <Typography variant="body2" sx={{ fontWeight: 700 }}>
                        {a.title}
                      </Typography>
                    </Stack>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.4 }}>
                      {a.desc}
                    </Typography>
                  </Box>
                  <Button
                    size="small"
                    variant="outlined"
                    endIcon={<ArrowRight size={14} />}
                    onClick={() => onNavigate(a.route)}
                    sx={{ flexShrink: 0 }}
                  >
                    {a.action}
                  </Button>
                </Stack>
              ))}
            </Stack>
          )}
        </CardContent>
      </Card>

      {/* Owner Money Position */}
      {isOwner && ownerMoney && (
        <Card>
          <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
            <Stack direction="row" spacing={1.5} sx={{ alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", mb: 2 }}>
              <Stack direction="row" spacing={1.25} sx={{ alignItems: "center" }}>
                <Avatar
                  variant="rounded"
                  sx={{
                    width: 34,
                    height: 34,
                    bgcolor: alpha(theme.palette.primary.main, 0.12),
                    color: 'primary.main',
                  }}
                >
                  <Wallet size={17} />
                </Avatar>
                <Box>
                  <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
                    Money Position
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    Owner-only view · live from Cloudflare D1 opening balances, refunds and purchase dues
                  </Typography>
                </Box>
              </Stack>
              <Button
                size="small"
                variant="outlined"
                endIcon={<ArrowRight size={14} />}
                onClick={() => onNavigate('payments')}
              >
                Open Finance
              </Button>
            </Stack>
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(4, 1fr)', lg: 'repeat(7, 1fr)' },
                gap: 1.5,
              }}
            >
              {ownerMoney.cards.map(([label, val]) => (
                <Paper
                  key={label}
                  variant="outlined"
                  sx={{ p: 1.5, borderRadius: 2.5, bgcolor: 'background.default' }}
                >
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', fontSize: 10 }}
                  >
                    {label}
                  </Typography>
                  <Typography variant="subtitle1" className="tabular-nums" sx={{ fontWeight: 800, mt: 0.5 }}>
                    {money(val)}
                  </Typography>
                </Paper>
              ))}
            </Box>
          </CardContent>
        </Card>
      )}

      {/* Upcoming Birthdays & Anniversaries */}
      {upcomingCelebrations.length > 0 && (
        <Card>
          <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
            <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between",  mb: 1.5 }}>
              <Stack direction="row" spacing={1.25} sx={{ alignItems: "center" }}>
                <Avatar
                  variant="rounded"
                  sx={{
                    width: 34,
                    height: 34,
                    bgcolor: alpha(theme.palette.primary.main, 0.12),
                    color: 'primary.main',
                  }}
                >
                  <Cake size={17} />
                </Avatar>
                <Box>
                  <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
                    Upcoming Customer Celebrations (Next 7 Days)
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    Send warm wishes and festive discounts via WhatsApp
                  </Typography>
                </Box>
              </Stack>
              <Button size="small" onClick={() => onNavigate('customers')}>
                All Customers
              </Button>
            </Stack>
            <Stack divider={<Divider flexItem />}>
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
                  <Stack
                    key={item.id}
                    direction="row"
                    spacing={1.5}
                    sx={{ alignItems: "center", justifyContent: "space-between",  py: 1.25 }}
                  >
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="body2" sx={{ fontWeight: 700 }}>
                        {item.name}{' '}
                        <Chip
                          size="small"
                          label={item.occasion}
                          color="primary"
                          variant="outlined"
                          sx={{ height: 19, fontSize: 10, ml: 0.5 }}
                        />
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {when} · {item.mmdd}
                      </Typography>
                    </Box>
                    {waHref && (
                      <Stack direction="row" spacing={1}>
                        {waConnected && (
                          <Button
                            size="small"
                            variant="contained"
                            color="success"
                            disabled={sentWishIds.includes(item.id)}
                            startIcon={<MessageCircle size={13} />}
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
                          >
                            {sentWishIds.includes(item.id) ? 'Sent' : 'Send Direct'}
                          </Button>
                        )}
                        <Button
                          size="small"
                          variant="outlined"
                          color="success"
                          component="a"
                          href={waHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          startIcon={<MessageCircle size={13} />}
                        >
                          {waConnected ? 'wa.me' : 'Send Wish'}
                        </Button>
                      </Stack>
                    )}
                  </Stack>
                );
              })}
            </Stack>
          </CardContent>
        </Card>
      )}

      {/* Sales Trend & Top SKUs */}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', lg: 'repeat(2, minmax(0, 1fr))' },
          gap: 2,
        }}
      >
        <Card>
          <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
            <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between",  mb: 2 }}>
              <Box>
                <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
                  Sales Trend
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Last 7 days revenue
                </Typography>
              </Box>
              <Button
                size="small"
                variant="outlined"
                endIcon={<ArrowRight size={13} />}
                onClick={() => onNavigate('dash')}
              >
                Analytics
              </Button>
            </Stack>
            <Box sx={{ height: 220 }}>
              <canvas ref={chartCanvasRef} />
            </Box>
          </CardContent>
        </Card>

        <Card>
          <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
            <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between",  mb: 2 }}>
              <Box>
                <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
                  Top-Selling SKUs
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Units sold in the last 30 days
                </Typography>
              </Box>
              <Button
                size="small"
                variant="outlined"
                endIcon={<ArrowRight size={13} />}
                onClick={() => onNavigate('salesHistory')}
              >
                Sales History
              </Button>
            </Stack>
            {topSkus.length === 0 ? (
              <Typography variant="body2" color="text.secondary" sx={{ py: 5, textAlign: 'center' }}>
                No sales recorded in the last 30 days.
              </Typography>
            ) : (
              <Stack spacing={1.5}>
                {topSkus.map((x, i) => (
                  <Box key={x.id}>
                    <Stack direction="row" spacing={1} sx={{ alignItems: "center", justifyContent: "space-between" }}>
                      <Box sx={{ minWidth: 0 }}>
                        <Typography variant="body2" noWrap sx={{ fontWeight: 700 }}>
                          {i + 1}. {x.name}
                        </Typography>
                        <Typography variant="caption" color="text.secondary" className="font-data">
                          SKU {x.id} · {money(x.value)}
                        </Typography>
                      </Box>
                      <Chip size="small" label={`${x.qty} units`} className="tabular-nums" />
                    </Stack>
                    <LinearProgress
                      variant="determinate"
                      value={Math.round((x.qty / maxTopSkuQty) * 100)}
                      sx={{ mt: 0.75, height: 4, borderRadius: 4 }}
                    />
                  </Box>
                ))}
              </Stack>
            )}
          </CardContent>
        </Card>
      </Box>

      {/* Quick Actions */}
      <Card>
        <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
          <Box sx={{ mb: 2 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
              Quick Actions
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Common store workflows
            </Typography>
          </Box>
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(4, 1fr)', lg: 'repeat(6, 1fr)' },
              gap: 1.5,
            }}
          >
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
                <Card
                  key={item.tab}
                  sx={{
                    borderRadius: 3,
                    '&:hover': {
                      borderColor: 'primary.main',
                      bgcolor: alpha(theme.palette.primary.main, 0.03),
                    },
                  }}
                >
                  <CardActionArea onClick={() => onNavigate(item.tab)} sx={{ p: 1.75, height: '100%' }}>
                    <Avatar
                      variant="rounded"
                      sx={{
                        width: 32,
                        height: 32,
                        borderRadius: 2,
                        bgcolor: alpha(theme.palette.primary.main, 0.12),
                        color: 'primary.main',
                      }}
                    >
                      <Icon size={16} />
                    </Avatar>
                    <Typography variant="body2" sx={{ fontWeight: 700, mt: 1.25 }}>
                      {item.title}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {item.desc}
                    </Typography>
                  </CardActionArea>
                </Card>
              );
            })}
          </Box>
        </CardContent>
      </Card>

      {/* Inventory Health & Store Operations Queue */}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', lg: 'repeat(2, minmax(0, 1fr))' },
          gap: 2,
        }}
      >
        <Card>
          <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
            <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between",  mb: 2 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
                Inventory Health
              </Typography>
              <Button size="small" onClick={() => onNavigate('items')}>
                Open Inventory
              </Button>
            </Stack>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 1.5 }}>
              {[
                { label: 'Active SKUs', value: String(products.length) },
                { label: 'Stock Units', value: sum(products, (x) => Number(x.stock) || 0).toLocaleString('en-IN') },
                { label: 'Low Stock', value: String(metrics.low.length) },
                { label: 'Expired / Expiring Soon', value: `${metrics.expired.length} / ${metrics.expiring.length}` },
              ].map((stat) => (
                <Paper
                  key={stat.label}
                  variant="outlined"
                  sx={{ p: 1.5, borderRadius: 2.5, bgcolor: 'background.default' }}
                >
                  <Typography variant="caption" color="text.secondary">
                    {stat.label}
                  </Typography>
                  <Typography variant="subtitle1" className="tabular-nums" sx={{ fontWeight: 800, mt: 0.25 }}>
                    {stat.value}
                  </Typography>
                </Paper>
              ))}
            </Box>
          </CardContent>
        </Card>

        <Card>
          <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 800, mb: 1.5 }}>
              Store Operations Queue
            </Typography>
            <Stack divider={<Divider flexItem />}>
              {[
                { label: 'Label print queue', val: labelCount },
                { label: 'Active Store Credits', val: metrics.unredeemedCredits.length },
                { label: 'Active bridal bookings', val: metrics.activeBookings.length },
                { label: 'Supplier purchase entries', val: purchases.length },
              ].map((row) => (
                <Stack
                  key={row.label}
                  direction="row"
                  sx={{ alignItems: "center", justifyContent: "space-between",  py: 1.4 }}
                >
                  <Typography variant="body2" color="text.secondary">
                    {row.label}
                  </Typography>
                  <Chip size="small" label={row.val} className="tabular-nums" />
                </Stack>
              ))}
            </Stack>
          </CardContent>
        </Card>
      </Box>
    </Stack>
  );
}
