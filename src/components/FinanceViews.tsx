import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Chart from 'chart.js/auto';
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Download,
  Pencil,
  Plus,
  Printer,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  BridalBooking,
  CustomerProfile,
  DayEndReport,
  FinanceAccountKey,
  FinanceBudgetConfig,
  FinanceOpening,
  FinanceTx,
  FundingEntry,
  OwnerProfile,
  PersonRecord,
  Product,
  PurchaseEntry,
  ReturnRecord,
  SaleRecord,
  SupplierRecord,
  TabId,
  UserSession,
} from '../types/erp';
import {
  DEFAULT_EX_TYPES,
  computeLineGst,
  downloadCsv,
  fmtDate,
  localISODate,
  localISOFromDate,
  money,
  sum,
} from '../lib/storage';
import {
  computeDayEndStatus,
  deleteFinanceTxDb,
  effectiveUserRole,
  fetchFinanceBudgetsDb,
  fetchFinanceConfigOpeningDb,
  fetchOwnerProfileDb,
  recordPurchasePaymentDb,
  saveFinanceBudgetsDb,
  saveFinanceTxDb,
  saveFundingAndFinanceDb,
  saveOpeningConfigDb,
  saveOwnerProfileDb,
  savePersonDb,
  submitDayEndDb,
  subscribeOwnerCollection,
  subscribeStoreCollection,
  togglePersonActiveDb,
} from '../lib/db';
import { printDayEndSummary } from '../lib/print';

interface FinanceBaseProps {
  user: UserSession;
  onNavigate: (tab: TabId) => void;
  onToast: (msg: string) => void;
}

const ACCOUNTS: Array<[FinanceAccountKey, string]> = [
  ['drawer', 'Cash drawer'],
  ['bank', 'Bank account'],
  ['upi', 'UPI account'],
  ['vault', 'Safe vault'],
];

const FINANCE_CATEGORIES: Array<[string, string]> = [
  ['income', 'Other income'],
  ['expense', 'Shop expense'],
  ['vendor_payment', 'Vendor / supplier payment'],
  ['supplier_credit', 'Purchase on credit (supplier payable)'],
  ['customer_credit', 'Customer credit / amount receivable'],
  ['customer_collection', 'Customer payment received'],
  ['transfer', 'Transfer between own accounts'],
  ['partner_capital', 'Partner investment (capital)'],
  ['partner_loan', 'Loan received from partner'],
  ['external_loan', 'External loan received'],
  ['loan_repayment', 'Loan repayment'],
  ['capital_return', 'Return of partner capital'],
  ['partner_withdrawal', 'Partner withdrawal / profit distribution'],
  ['customer_refund', 'Customer refund'],
];

const BUDGET_CATEGORIES = [...DEFAULT_EX_TYPES, 'General / Other'];

const accountLabel = (k: string) => ACCOUNTS.find((x) => x[0] === k)?.[1] || 'Outside business';

type FinanceStepId =
  | 'overview'
  | 'reports'
  | 'transactions'
  | 'dues'
  | 'budgets'
  | 'setup'
  | 'history';

const FINANCE_TABS: Array<{ id: FinanceStepId; label: string }> = [
  { id: 'overview', label: 'Treasury & Equity' },
  { id: 'reports', label: 'P&L & GST Tax' },
  { id: 'transactions', label: 'Add Voucher' },
  { id: 'dues', label: 'AP & AR Dues' },
  { id: 'budgets', label: 'Expense Budgets' },
  { id: 'setup', label: 'Opening & Recon' },
  { id: 'history', label: 'General Ledger' },
];

const daysBetween = (olderIso: string, newerIso: string): number => {
  if (!olderIso || !newerIso) return 0;
  const a = new Date(olderIso + 'T00:00:00').getTime();
  const b = new Date(newerIso + 'T00:00:00').getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86400000));
};

export function PaymentsView({
  user,
  onNavigate,
  onToast,
  initialStep = null,
  initialCategory = 'income',
}: FinanceBaseProps & { initialStep?: FinanceStepId | null; initialCategory?: string }) {
  const isOwnerUi = effectiveUserRole(user) === 'Owner';
  const today = localISODate();

  const [activeStep, setActiveStep] = useState<FinanceStepId>(initialStep || 'overview');
  const [ledger, setLedger] = useState<FinanceTx[]>([]);
  const [funding, setFunding] = useState<FundingEntry[]>([]);
  const [people, setPeople] = useState<PersonRecord[]>([]);
  const [closes, setCloses] = useState<DayEndReport[]>([]);
  const [opening, setOpening] = useState<FinanceOpening>({
    date: today,
    drawer: 0,
    bank: 0,
    upi: 0,
    vault: 0,
  });
  const [budgets, setBudgets] = useState<FinanceBudgetConfig>({
    monthlyLimit: 0,
    categoryLimits: {},
  });
  const [budgetDraft, setBudgetDraft] = useState<FinanceBudgetConfig>({
    monthlyLimit: 0,
    categoryLimits: {},
  });
  const [salesRows, setSalesRows] = useState<SaleRecord[]>([]);
  const [productRows, setProductRows] = useState<Product[]>([]);
  const [returnsList, setReturnsList] = useState<ReturnRecord[]>([]);
  const [purchaseRows, setPurchaseRows] = useState<PurchaseEntry[]>([]);
  const [suppliersList, setSuppliersList] = useState<SupplierRecord[]>([]);
  const [customersList, setCustomersList] = useState<CustomerProfile[]>([]);
  const [bookingsList, setBookingsList] = useState<BridalBooking[]>([]);
  const [openDraft, setOpenDraft] = useState<FinanceOpening>(opening);
  const [saving, setSaving] = useState(false);

  // Treasury chart state
  const [cashflowWindow, setCashflowWindow] = useState<14 | 30>(14);
  const cashflowCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cashflowChartRef = useRef<Chart | null>(null);

  // Quick internal transfer widget state
  const [qFrom, setQFrom] = useState<FinanceAccountKey>('drawer');
  const [qTo, setQTo] = useState<FinanceAccountKey>('vault');
  const [qAmt, setQAmt] = useState('');
  const [qNote, setQNote] = useState('');

  // Report controls
  const [repPeriod, setRepPeriod] = useState('month');
  const [repFrom, setRepFrom] = useState(today);
  const [repTo, setRepTo] = useState(today);

  // Voucher form state
  const [txCategory, setTxCategory] = useState(initialCategory);
  const [txFrom, setTxFrom] = useState('');
  const [txTo, setTxTo] = useState('drawer');
  const [txAmount, setTxAmount] = useState('');
  const [txDate, setTxDate] = useState(localISODate);
  const [txParty, setTxParty] = useState('');
  const [txPartnerId, setTxPartnerId] = useState('');
  const [txRef, setTxRef] = useState('');
  const [txNote, setTxNote] = useState('');
  const [expenseSubType, setExpenseSubType] = useState('');

  // Inline purchase settlement state
  const [payPurchaseId, setPayPurchaseId] = useState<string | null>(null);
  const [payAmt, setPayAmt] = useState('');
  const [payMode, setPayMode] = useState<FinanceAccountKey>('bank');

  // General ledger search & filter state
  const [ledgerQ, setLedgerQ] = useState('');
  const [ledgerCat, setLedgerCat] = useState('all');
  const [ledgerAcc, setLedgerAcc] = useState('all');
  const [ledgerFrom, setLedgerFrom] = useState('');
  const [ledgerTo, setLedgerTo] = useState('');
  const [confirmDelTxId, setConfirmDelTxId] = useState<string | null>(null);

  useEffect(() => {
    if (user.role !== 'Owner') return;
    const unsubTx = subscribeOwnerCollection<FinanceTx>('financeTx', user, setLedger);
    const unsubFunding = subscribeOwnerCollection<FundingEntry>('fundingLedger', user, setFunding);
    const unsubPeople = subscribeOwnerCollection<PersonRecord>('peopleRegistry', user, setPeople);
    const unsubSales = subscribeStoreCollection<SaleRecord>('sales', user, setSalesRows);
    const unsubProd = subscribeStoreCollection<Product>('products', user, setProductRows);
    const unsubRet = subscribeStoreCollection<ReturnRecord>('returns', user, setReturnsList);
    const unsubPur = subscribeStoreCollection<PurchaseEntry>('purchases', user, setPurchaseRows);
    const unsubSup = subscribeStoreCollection<SupplierRecord>('suppliers', user, setSuppliersList);
    const unsubCust = subscribeStoreCollection<CustomerProfile>('customers', user, setCustomersList);
    const unsubBook = subscribeStoreCollection<BridalBooking>('bookings', user, setBookingsList);
    const unsubDe = subscribeStoreCollection<DayEndReport>('dayEndReports', user, setCloses);

    fetchFinanceConfigOpeningDb()
      .then((cfg) => {
        if (cfg) {
          setOpening(cfg);
          setOpenDraft(cfg);
        }
      })
      .catch(() => undefined);

    fetchFinanceBudgetsDb()
      .then((b) => {
        if (b) {
          setBudgets(b);
          setBudgetDraft(b);
        }
      })
      .catch(() => undefined);

    return () => {
      unsubTx();
      unsubFunding();
      unsubPeople();
      unsubSales();
      unsubProd();
      unsubRet();
      unsubPur();
      unsubSup();
      unsubCust();
      unsubBook();
      unsubDe();
    };
  }, [user]);

  const activeSalesRows = useMemo(
    () => salesRows.filter((x) => x.voided !== true),
    [salesRows]
  );

  const partners = useMemo(
    () => people.filter((x) => x.isPartner && x.active !== false),
    [people]
  );

  const partySuggestions = useMemo(() => {
    const names = new Set<string>();
    suppliersList.forEach((s) => s.name && names.add(s.name));
    customersList.forEach((c) => c.name && names.add(c.name));
    partners.forEach((p) => p.name && names.add(p.name));
    ledger.forEach((l) => l.party && names.add(l.party));
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [suppliersList, customersList, partners, ledger]);

  useEffect(() => {
    if (
      ['income', 'customer_collection', 'partner_capital', 'partner_loan', 'external_loan'].includes(
        txCategory
      )
    ) {
      setTxFrom('');
      if (!txTo) setTxTo('drawer');
    } else if (['supplier_credit', 'customer_credit'].includes(txCategory)) {
      setTxFrom('');
      setTxTo('');
    } else if (txCategory !== 'transfer') {
      setTxTo('');
      if (!txFrom) setTxFrom('drawer');
    }
    if (txCategory !== 'expense') setExpenseSubType('');
  }, [txCategory]); // eslint-disable-line react-hooks/exhaustive-deps

  const productCostMap = useMemo(
    () => Object.fromEntries(productRows.map((x) => [x.id, Number(x.purchasePrice)])),
    [productRows]
  );

  const ledgerIdSet = useMemo(() => new Set(ledger.map((x) => x.id)), [ledger]);

  const salesIn = useMemo(() => {
    const all = activeSalesRows.filter((x) => x.date >= opening.date);
    const m = new Map<string, SaleRecord>();
    all.forEach((x, i) => {
      const id = x.billNo || x.lineId || `unbilled-${i}`;
      if (!m.has(id)) m.set(id, x);
    });
    const bills = [...m.values()];
    return {
      cash: sum(bills, (x) => Number(x.cashPaid) || 0),
      upi: sum(bills, (x) => Number(x.upiPaid) || 0),
      total: sum(all, (x) => Number(x.total) || 0),
    };
  }, [activeSalesRows, opening.date]);

  const balanceOf = useCallback(
    (key: FinanceAccountKey) => {
      let n = Number(opening[key]) || 0;
      if (key === 'drawer') n += salesIn.cash;
      if (key === 'upi') n += salesIn.upi;
      ledger.forEach((x) => {
        if (x.date < opening.date) return;
        if (x.from === key) n -= Number(x.amount) || 0;
        if (x.to === key) n += Number(x.amount) || 0;
      });
      if (key === 'drawer' || key === 'upi') {
        returnsList.forEach((r) => {
          if (r.date < opening.date || ledgerIdSet.has(r.id)) return;
          if (key === 'drawer' && r.refundMode === 'Cash Drawer') n -= Number(r.refundAmount) || 0;
          if (key === 'upi' && r.refundMode === 'UPI') n -= Number(r.refundAmount) || 0;
        });
      }
      return n;
    },
    [opening, salesIn, ledger, returnsList, ledgerIdSet]
  );

  const balMap = useMemo(
    () =>
      Object.fromEntries(ACCOUNTS.map(([k]) => [k, balanceOf(k)])) as Record<
        FinanceAccountKey,
        number
      >,
    [balanceOf]
  );
  const totalAvailable = useMemo(
    () => Object.values(balMap).reduce((a, b) => a + b, 0),
    [balMap]
  );
  const totalOpening = useMemo(
    () =>
      (Number(opening.drawer) || 0) +
      (Number(opening.bank) || 0) +
      (Number(opening.upi) || 0) +
      (Number(opening.vault) || 0),
    [opening]
  );

  const debtStats = useMemo(() => {
    const total = (types: string[]) =>
      sum(
        funding.filter((x) => types.includes(x.type)),
        (x) => x.amount
      );
    const partnerCapital = total(['partner_capital']) - total(['capital_return']);
    const partnerLoans = total(['partner_loan']) - total(['partner_loan_repay']);
    const externalDebt =
      total(['external_loan', 'other_debt']) -
      total(['external_loan_repay', 'other_debt_repay']);
    return { partnerCapital, partnerLoans, externalDebt };
  }, [funding]);

  const inventoryCostValuation = useMemo(
    () =>
      sum(
        productRows,
        (p) => Math.max(0, Number(p.stock) || 0) * Math.max(0, Number(p.purchasePrice) || 0)
      ),
    [productRows]
  );

  const dueStats = useMemo(() => {
    const suppliers: Record<string, number> = {};
    const purchaseSuppliers: Record<string, number> = {};
    const customers: Record<string, number> = {};
    ledger.forEach((x) => {
      const party = x.party || 'Unspecified';
      if (x.category === 'supplier_credit') suppliers[party] = (suppliers[party] || 0) + x.amount;
      if (
        x.category === 'vendor_payment' &&
        !x.id.startsWith('pur_') &&
        !x.id.startsWith('purpay_')
      ) {
        suppliers[party] = (suppliers[party] || 0) - x.amount;
      }
      if (x.category === 'customer_credit') customers[party] = (customers[party] || 0) + x.amount;
      if (x.category === 'customer_collection') customers[party] = (customers[party] || 0) - x.amount;
    });

    const unpaidPurchases = purchaseRows
      .map((p) => ({
        ...p,
        due: Math.max(0, (Number(p.amount) || 0) - (Number(p.paid) || 0)),
        ageDays: daysBetween(p.date, today),
      }))
      .filter((p) => p.due > 0.009)
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

    unpaidPurchases.forEach((p) => {
      const sup = p.supplier || 'Unspecified';
      purchaseSuppliers[sup] = (purchaseSuppliers[sup] || 0) + p.due;
    });

    const bridalReceivables = bookingsList
      .filter((b) => b.status !== 'Cancelled')
      .map((b) => ({
        ...b,
        balanceDue: Math.max(0, (Number(b.total) || 0) - (Number(b.advance) || 0)),
        heldDeposit: b.depositReturned ? 0 : Math.max(0, Number(b.securityDeposit) || 0),
        ageDays: daysBetween(b.eventDate || b.pickupDate || today, today),
      }));

    const bridalBalanceTotal = sum(bridalReceivables, (b) => b.balanceDue);
    const heldDepositsTotal = sum(bridalReceivables, (b) => b.heldDeposit);

    const aging = { b0_15: 0, b16_30: 0, b30_plus: 0 };
    unpaidPurchases.forEach((p) => {
      if (p.ageDays <= 15) aging.b0_15 += p.due;
      else if (p.ageDays <= 30) aging.b16_30 += p.due;
      else aging.b30_plus += p.due;
    });

    const manualSupplierDue = sum(Object.values(suppliers), (x) => Math.max(0, x));
    const purchaseDue = sum(Object.values(purchaseSuppliers), (x) => Math.max(0, x));
    const manualCustomerDue = sum(Object.values(customers), (x) => Math.max(0, x));

    return {
      supplier: manualSupplierDue + purchaseDue,
      manualSupplierDue,
      purchaseDue,
      customer: manualCustomerDue,
      bridalBalanceTotal,
      totalReceivables: manualCustomerDue + bridalBalanceTotal,
      heldDepositsTotal,
      suppliers,
      purchaseSuppliers,
      customers,
      unpaidPurchases,
      bridalReceivables: bridalReceivables.filter((b) => b.balanceDue > 0.009 || b.heldDeposit > 0.009),
      aging,
    };
  }, [ledger, purchaseRows, bookingsList, today]);

  // 14-day or 30-day Treasury Cashflow Chart Data
  const cashflowSeries = useMemo(() => {
    const days: string[] = [];
    const now = new Date();
    for (let i = cashflowWindow - 1; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      days.push(localISOFromDate(d));
    }

    const billCashMap = new Map<string, number>();
    const billUpiMap = new Map<string, number>();
    const seenBills = new Set<string>();
    activeSalesRows.forEach((s, idx) => {
      const id = s.billNo || s.lineId || `u-${idx}`;
      if (seenBills.has(id)) return;
      seenBills.add(id);
      billCashMap.set(s.date, (billCashMap.get(s.date) || 0) + (Number(s.cashPaid) || 0));
      billUpiMap.set(s.date, (billUpiMap.get(s.date) || 0) + (Number(s.upiPaid) || 0));
    });

    const inflow = days.map((dt) => {
      const salesReceipt = (billCashMap.get(dt) || 0) + (billUpiMap.get(dt) || 0);
      const ledgerIn = sum(
        ledger.filter((x) => x.date === dt && Boolean(x.to) && x.category !== 'transfer'),
        (x) => x.amount
      );
      return Number((salesReceipt + ledgerIn).toFixed(2));
    });

    const outflow = days.map((dt) => {
      const ledgerOut = sum(
        ledger.filter((x) => x.date === dt && Boolean(x.from) && x.category !== 'transfer'),
        (x) => x.amount
      );
      const unlinkedRef = sum(
        returnsList.filter(
          (r) =>
            r.date === dt &&
            !ledgerIdSet.has(r.id) &&
            (r.refundMode === 'Cash Drawer' || r.refundMode === 'UPI')
        ),
        (r) => r.refundAmount
      );
      return Number((ledgerOut + unlinkedRef).toFixed(2));
    });

    return {
      labels: days.map((dt) => dt.slice(5)),
      inflow,
      outflow,
    };
  }, [cashflowWindow, activeSalesRows, ledger, returnsList, ledgerIdSet]);

  useEffect(() => {
    if (activeStep !== 'overview' || !cashflowCanvasRef.current) return;
    if (cashflowChartRef.current) {
      cashflowChartRef.current.destroy();
      cashflowChartRef.current = null;
    }
    const ctx = cashflowCanvasRef.current.getContext('2d');
    if (!ctx) return;

    cashflowChartRef.current = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: cashflowSeries.labels,
        datasets: [
          {
            label: 'Cash & UPI Inflow (₹)',
            data: cashflowSeries.inflow,
            backgroundColor: 'rgba(16, 185, 129, 0.72)',
            borderColor: '#10b981',
            borderWidth: 1,
            borderRadius: 4,
          },
          {
            label: 'Outflow / Expenses / Vendors (₹)',
            data: cashflowSeries.outflow,
            backgroundColor: 'rgba(225, 29, 72, 0.65)',
            borderColor: '#e11d48',
            borderWidth: 1,
            borderRadius: 4,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'top', labels: { boxWidth: 10, font: { size: 11 } } },
        },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 10 } } },
          y: {
            beginAtZero: true,
            ticks: {
              font: { size: 10 },
              callback: (v) => '₹' + Number(v).toLocaleString('en-IN'),
            },
          },
        },
      },
    });

    return () => {
      if (cashflowChartRef.current) {
        cashflowChartRef.current.destroy();
        cashflowChartRef.current = null;
      }
    };
  }, [activeStep, cashflowSeries]);

  const reportData = useMemo(() => {
    const now = new Date();
    let from = '';
    let to = today;
    if (repPeriod === 'today') from = today;
    else if (repPeriod === 'week') {
      const d = new Date(now);
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      from = localISOFromDate(d);
    } else if (repPeriod === 'month') from = `${today.slice(0, 7)}-01`;
    else if (repPeriod === 'quarter') {
      const q = Math.floor(now.getMonth() / 3) * 3;
      from = `${now.getFullYear()}-${String(q + 1).padStart(2, '0')}-01`;
    } else if (repPeriod === 'year') from = `${now.getFullYear()}-01-01`;
    else if (repPeriod === 'custom') {
      from = repFrom || today;
      to = repTo || today;
    } else from = '0001-01-01';

    const inRange = (d?: string) => (d || '') >= from && (d || '') <= to;
    const tx = ledger.filter((x) => inRange(x.date));
    const sales = activeSalesRows.filter((x) => inRange(x.date));
    const unlinkedRefunds = returnsList.filter(
      (r) =>
        inRange(r.date) &&
        !ledgerIdSet.has(r.id) &&
        (r.refundMode === 'Cash Drawer' || r.refundMode === 'UPI')
    );

    const bills = new Map<string, SaleRecord>();
    sales.forEach((x, i) => {
      const id = x.billNo || x.lineId || `unbilled-${i}`;
      if (!bills.has(id)) bills.set(id, x);
    });
    const billRows = [...bills.values()];
    const salesValue = sum(sales, (x) => Number(x.total) || 0);
    const cashSales = sum(billRows, (x) => Number(x.cashPaid) || 0);
    const upiSales = sum(billRows, (x) => Number(x.upiPaid) || 0);

    const getLineCost = (x: SaleRecord): number | null => {
      if (x.costEach !== undefined && Number.isFinite(Number(x.costEach))) {
        const c = Number(x.costEach);
        if (x.itemId === 'MISC' || c > 0) return c;
      }
      const mapped =
        x.itemId && Object.prototype.hasOwnProperty.call(productCostMap, x.itemId)
          ? productCostMap[x.itemId]
          : NaN;
      if (Number.isFinite(mapped) && (x.itemId === 'MISC' || mapped > 0)) return mapped;
      return null;
    };

    let knownCount = 0;
    let cogs = 0;
    const gstSlabMap: Record<
      number,
      { rate: number; lines: number; taxable: number; cgst: number; sgst: number; totalTax: number; gross: number }
    > = {};

    sales.forEach((x) => {
      const c = getLineCost(x);
      if (c !== null) {
        knownCount++;
        cogs += (Number(x.qty) || 0) * c;
      }

      const rate = Math.max(0, Number(x.gstRate) || 0);
      const gross = Math.max(0, Number(x.total) || 0);
      let taxAmt = Number(x.gstAmount);
      let taxable = 0;
      let cgst = 0;
      let sgst = 0;
      if (Number.isFinite(taxAmt) && taxAmt >= 0 && gross >= taxAmt) {
        taxable = Number((gross - taxAmt).toFixed(2));
        cgst = Number((taxAmt / 2).toFixed(2));
        sgst = Number((taxAmt - cgst).toFixed(2));
      } else {
        const g = computeLineGst(gross, rate, true);
        taxable = g.taxable;
        taxAmt = g.gstAmount;
        cgst = g.cgst;
        sgst = g.sgst;
      }
      if (!gstSlabMap[rate]) {
        gstSlabMap[rate] = { rate, lines: 0, taxable: 0, cgst: 0, sgst: 0, totalTax: 0, gross: 0 };
      }
      gstSlabMap[rate].lines += 1;
      gstSlabMap[rate].taxable += taxable;
      gstSlabMap[rate].cgst += cgst;
      gstSlabMap[rate].sgst += sgst;
      gstSlabMap[rate].totalTax += taxAmt;
      gstSlabMap[rate].gross += gross;
    });

    const gstSlabs = Object.values(gstSlabMap).sort((a, b) => a.rate - b.rate);
    const totalGstCollected = sum(gstSlabs, (g) => g.totalTax);
    const totalTaxableSales = sum(gstSlabs, (g) => g.taxable);

    const costCoverage = sales.length ? knownCount / sales.length : 1;
    const missingCostLines = sales.length - knownCount;

    const refunds =
      sum(
        tx.filter((x) => x.category === 'customer_refund'),
        (x) => x.amount
      ) + sum(unlinkedRefunds, (r) => Number(r.refundAmount) || 0);
    const netSales = salesValue - refunds;
    const gross = costCoverage >= 0.999 ? netSales - cogs : null;

    const expenseEntries = tx.filter((x) => x.category === 'expense');
    const expenses = sum(expenseEntries, (x) => x.amount);
    const expenseByType: Record<string, number> = {};
    expenseEntries.forEach((e) => {
      const match = (e.note || '').match(/^\[([^\]]+)\]/);
      const bucket = match ? match[1] : 'General / Other';
      expenseByType[bucket] = (expenseByType[bucket] || 0) + (Number(e.amount) || 0);
    });
    const expenseBreakdown = Object.entries(expenseByType).sort((a, b) => b[1] - a[1]);

    const otherIncome = sum(
      tx.filter((x) => x.category === 'income'),
      (x) => x.amount
    );
    const net = gross === null ? null : gross + otherIncome - expenses;

    const movements = ACCOUNTS.map(([k, label]) => {
      let ins = sum(
        tx.filter((x) => x.to === k),
        (x) => x.amount
      );
      let outs = sum(
        tx.filter((x) => x.from === k),
        (x) => x.amount
      );
      if (k === 'drawer') {
        ins += cashSales;
        outs += sum(
          unlinkedRefunds.filter((r) => r.refundMode === 'Cash Drawer'),
          (r) => Number(r.refundAmount) || 0
        );
      }
      if (k === 'upi') {
        ins += upiSales;
        outs += sum(
          unlinkedRefunds.filter((r) => r.refundMode === 'UPI'),
          (r) => Number(r.refundAmount) || 0
        );
      }
      return { key: k, label, ins, outs, net: ins - outs, closing: balanceOf(k) };
    });

    return {
      from,
      to,
      mode: repPeriod,
      salesValue,
      cashSales,
      upiSales,
      bills: billRows.length,
      cogs,
      costCoverage,
      missingCostLines,
      gross,
      expenses,
      expenseBreakdown,
      otherIncome,
      net,
      movements,
      refunds,
      netSales,
      gstSlabs,
      totalGstCollected,
      totalTaxableSales,
      closesCount: closes.filter((x) => inRange(x.date)).length,
    };
  }, [
    repPeriod,
    repFrom,
    repTo,
    today,
    ledger,
    activeSalesRows,
    returnsList,
    ledgerIdSet,
    productCostMap,
    balanceOf,
    closes,
  ]);

  // Current month actual expense spend per budget category
  const monthExpenseActuals = useMemo(() => {
    const monthPrefix = today.slice(0, 7);
    const map: Record<string, number> = {};
    let total = 0;
    ledger
      .filter((x) => x.category === 'expense' && (x.date || '').startsWith(monthPrefix))
      .forEach((e) => {
        const match = (e.note || '').match(/^\[([^\]]+)\]/);
        const bucket = match ? match[1] : 'General / Other';
        const amt = Number(e.amount) || 0;
        map[bucket] = (map[bucket] || 0) + amt;
        total += amt;
      });
    return { monthPrefix, total, map };
  }, [ledger, today]);

  // Filtered general ledger rows
  const filteredLedger = useMemo(() => {
    const q = ledgerQ.trim().toLowerCase();
    return [...ledger]
      .filter((x) => {
        if (ledgerCat !== 'all' && x.category !== ledgerCat) return false;
        if (ledgerAcc !== 'all' && x.from !== ledgerAcc && x.to !== ledgerAcc) return false;
        if (ledgerFrom && (x.date || '') < ledgerFrom) return false;
        if (ledgerTo && (x.date || '') > ledgerTo) return false;
        if (q) {
          const hay = `${x.party} ${x.reference} ${x.note} ${x.category} ${x.createdBy}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [ledger, ledgerQ, ledgerCat, ledgerAcc, ledgerFrom, ledgerTo]);

  if (!isOwnerUi) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
        <h2 className="text-base font-bold">Owner access required</h2>
        <p className="mt-1 text-xs text-[var(--ink-muted)]">
          Finance balances, liabilities and transaction records are available only to the business owner.
        </p>
      </div>
    );
  }

  const fromDisabled = [
    'income',
    'customer_collection',
    'partner_capital',
    'partner_loan',
    'external_loan',
    'supplier_credit',
    'customer_credit',
  ].includes(txCategory);
  const toDisabled = !fromDisabled && txCategory !== 'transfer';
  const showPartnerSelect = [
    'partner_capital',
    'partner_loan',
    'capital_return',
    'partner_withdrawal',
  ].includes(txCategory);

  const handleSaveTx = async () => {
    const amount = Number(txAmount);
    if (!(amount > 0)) return onToast('Enter a valid amount');
    if (txCategory === 'transfer' && (!txFrom || !txTo || txFrom === txTo)) {
      return onToast('Choose two different accounts for a transfer');
    }
    if (!['supplier_credit', 'customer_credit'].includes(txCategory) && !txFrom && !txTo) {
      return onToast('Choose an account');
    }
    if (showPartnerSelect && !txPartnerId) {
      return onToast('Select the partner');
    }
    if (
      ['supplier_credit', 'vendor_payment', 'customer_credit', 'customer_collection'].includes(
        txCategory
      ) &&
      !txParty.trim()
    ) {
      return onToast('Enter the supplier or customer name');
    }
    if (txFrom && balanceOf(txFrom as FinanceAccountKey) < amount) {
      return onToast(
        `Insufficient ${accountLabel(txFrom)} balance. Check opening balance and recorded receipts.`
      );
    }

    const person = partners.find((x) => x.id === txPartnerId);
    const fundingMap: Record<string, string> = {
      partner_capital: 'partner_capital',
      partner_loan: 'partner_loan',
      capital_return: 'capital_return',
      partner_withdrawal: 'partner_withdrawal',
      external_loan: 'external_loan',
      loan_repayment: txPartnerId ? 'partner_loan_repay' : 'external_loan_repay',
    };
    const fundingType = fundingMap[txCategory];
    const partyName = person?.name || txParty.trim();

    setSaving(true);
    try {
      const finalNote =
        txCategory === 'expense' && expenseSubType && !txNote.trim().startsWith('[')
          ? `[${expenseSubType}] ${txNote.trim()}`.trim()
          : txNote.trim();

      await saveFinanceTxDb(
        user,
        {
          date: txDate || localISODate(),
          category: txCategory,
          from: fromDisabled ? '' : txFrom,
          to: toDisabled ? '' : txTo,
          amount,
          party: partyName,
          personId: txPartnerId || '',
          reference: txRef.trim(),
          note: finalNote,
        },
        fundingType
          ? {
              type: fundingType,
              personName: partyName || 'External lender',
            }
          : undefined
      );
      setTxAmount('');
      setTxParty('');
      setTxRef('');
      setTxNote('');
      setTxPartnerId('');
      setExpenseSubType('');
      onToast('Financial voucher saved to Cloudflare D1');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save transaction');
    } finally {
      setSaving(false);
    }
  };

  const handleQuickTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(qAmt);
    if (!(amt > 0)) return onToast('Enter transfer amount');
    if (qFrom === qTo) return onToast('Choose two different accounts');
    if (balMap[qFrom] < amt) {
      return onToast(`Insufficient ${accountLabel(qFrom)} balance (${money(balMap[qFrom])})`);
    }
    setSaving(true);
    try {
      await saveFinanceTxDb(user, {
        date: today,
        category: 'transfer',
        from: qFrom,
        to: qTo,
        amount: amt,
        party: 'Internal Transfer',
        personId: '',
        reference: '',
        note: qNote.trim() || `${accountLabel(qFrom)} to ${accountLabel(qTo)}`,
      });
      setQAmt('');
      setQNote('');
      onToast(`Transferred ${money(amt)} from ${accountLabel(qFrom)} to ${accountLabel(qTo)}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Transfer failed');
    } finally {
      setSaving(false);
    }
  };

  const openPrefilledVoucher = (
    category: string,
    party = '',
    amount = '',
    note = '',
    fromAcc: FinanceAccountKey | '' = 'bank',
    toAcc: FinanceAccountKey | '' = ''
  ) => {
    setTxCategory(category);
    setTxParty(party);
    setTxAmount(amount);
    setTxNote(note);
    if (fromAcc) setTxFrom(fromAcc);
    if (toAcc) setTxTo(toAcc);
    setActiveStep('transactions');
  };

  // Balance Sheet totals
  const totalAssets = totalAvailable + inventoryCostValuation + dueStats.totalReceivables;
  const totalLiabilities =
    dueStats.supplier +
    debtStats.partnerLoans +
    debtStats.externalDebt +
    dueStats.heldDepositsTotal;
  const netEquity = totalAssets - totalLiabilities;

  // Ratios
  const grossMarginPct =
    reportData.gross !== null && reportData.netSales > 0
      ? ((reportData.gross / reportData.netSales) * 100).toFixed(1)
      : null;
  const opexRatioPct =
    reportData.netSales > 0 ? ((reportData.expenses / reportData.netSales) * 100).toFixed(1) : null;
  const upiSharePct =
    salesIn.cash + salesIn.upi > 0
      ? ((salesIn.upi / (salesIn.cash + salesIn.upi)) * 100).toFixed(1)
      : '0.0';

  const recentCloses = [...closes]
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    .slice(0, 12);

  return (
    <div className="space-y-4">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
            Finance &amp; Treasury Control Centre
          </h1>
          <p className="text-xs text-[var(--ink-muted)]">
            Cash drawer, bank, UPI, safe vault, P&amp;L, GST tax slabs, AP/AR settlements, and budgets.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openPrefilledVoucher('expense')}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)]"
          >
            <Plus className="h-3.5 w-3.5" />
            Record Entry
          </button>
          <button
            type="button"
            onClick={() => onNavigate('capital')}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-semibold hover:border-[var(--accent)]"
          >
            Capital &amp; Partners
          </button>
          <button
            type="button"
            onClick={() => onNavigate('dayend')}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-semibold hover:border-[var(--accent)]"
          >
            Day End Register <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Persistent Top Treasury KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {ACCOUNTS.map(([k, label]) => {
          const share = totalAvailable > 0 ? Math.max(0, (balMap[k] / totalAvailable) * 100) : 0;
          return (
            <div key={k} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
              <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                <span>{label}</span>
                <span className="tabular-nums">{share.toFixed(0)}%</span>
              </div>
              <div className="tabular-nums mt-1 text-xl font-extrabold text-[var(--ink)]">
                {money(balMap[k])}
              </div>
              <div className="tabular-nums mt-0.5 text-[11px] text-[var(--ink-muted)]">
                Open {money(opening[k] || 0)}
              </div>
            </div>
          );
        })}
        <div className="col-span-2 rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] p-3.5 lg:col-span-1">
          <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--accent)]">
            Total Liquid Funds
          </div>
          <div className="tabular-nums mt-1 text-xl font-extrabold text-[var(--accent)]">
            {money(totalAvailable)}
          </div>
          <div className="tabular-nums mt-0.5 text-[11px] text-[var(--ink-muted)]">
            {totalAvailable - totalOpening >= 0 ? '+' : ''}
            {money(totalAvailable - totalOpening)} since {opening.date}
          </div>
        </div>
      </div>

      {/* Segmented Workspace Navigation */}
      <div className="flex items-center gap-1 overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1">
        {FINANCE_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveStep(t.id)}
            className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-bold transition-colors ${
              activeStep === t.id
                ? 'bg-[var(--accent)] text-white shadow-sm'
                : 'text-[var(--ink-muted)] hover:bg-[var(--bg)] hover:text-[var(--ink)]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: TREASURY & BALANCE SHEET */}
      {activeStep === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Cashflow Chart */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:col-span-8">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-[var(--ink)]">
                    Cash Inflow vs Outflow ({cashflowWindow} Days)
                  </h2>
                  <p className="text-xs text-[var(--ink-muted)]">
                    POS cash &amp; UPI receipts plus collections vs expenses, supplier payouts &amp; refunds.
                  </p>
                </div>
                <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5 text-[11px]">
                  {([14, 30] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setCashflowWindow(w)}
                      className={`rounded-md px-2.5 py-1 font-semibold ${
                        cashflowWindow === w
                          ? 'bg-[var(--surface)] text-[var(--ink)] shadow-sm'
                          : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      {w}D
                    </button>
                  ))}
                </div>
              </div>
              <div className="h-[240px]">
                <canvas ref={cashflowCanvasRef} />
              </div>
            </div>

            {/* Quick Internal Transfer + Key Ratios */}
            <div className="space-y-4 lg:col-span-4">
              <form
                onSubmit={handleQuickTransfer}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4"
              >
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="text-sm font-bold text-[var(--ink)]">Quick Account Transfer</h2>
                  <div className="flex gap-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setQFrom('drawer');
                        setQTo('vault');
                      }}
                      className="rounded border border-[var(--border)] px-1.5 py-0.5 font-semibold hover:border-[var(--accent)]"
                    >
                      Drawer→Vault
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQFrom('drawer');
                        setQTo('bank');
                      }}
                      className="rounded border border-[var(--border)] px-1.5 py-0.5 font-semibold hover:border-[var(--accent)]"
                    >
                      Drawer→Bank
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
                      From
                    </label>
                    <select
                      value={qFrom}
                      onChange={(e) => setQFrom(e.target.value as FinanceAccountKey)}
                      className="w-full rounded-lg px-2.5 py-1.5 text-xs"
                    >
                      {ACCOUNTS.map(([k, lbl]) => (
                        <option key={k} value={k}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
                      To
                    </label>
                    <select
                      value={qTo}
                      onChange={(e) => setQTo(e.target.value as FinanceAccountKey)}
                      className="w-full rounded-lg px-2.5 py-1.5 text-xs"
                    >
                      {ACCOUNTS.map(([k, lbl]) => (
                        <option key={k} value={k}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    value={qAmt}
                    onChange={(e) => setQAmt(e.target.value)}
                    placeholder="Amount ₹"
                    className="tabular-nums w-full rounded-lg px-2.5 py-1.5 text-xs"
                  />
                  <input
                    value={qNote}
                    onChange={(e) => setQNote(e.target.value)}
                    placeholder="Optional note"
                    className="w-full rounded-lg px-2.5 py-1.5 text-xs"
                  />
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="mt-2.5 w-full rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
                >
                  {saving ? 'Transferring…' : 'Transfer Funds'}
                </button>
              </form>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <h2 className="mb-2.5 text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                  Financial Health Ratios
                </h2>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
                    <div className="text-[11px] text-[var(--ink-muted)]">Gross Margin (MTD)</div>
                    <b className="tabular-nums text-sm">
                      {grossMarginPct ? `${grossMarginPct}%` : 'Cost incomplete'}
                    </b>
                  </div>
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
                    <div className="text-[11px] text-[var(--ink-muted)]">OpEx / Sales</div>
                    <b className="tabular-nums text-sm">{opexRatioPct ? `${opexRatioPct}%` : '—'}</b>
                  </div>
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
                    <div className="text-[11px] text-[var(--ink-muted)]">Digital UPI Share</div>
                    <b className="tabular-nums text-sm">{upiSharePct}%</b>
                  </div>
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
                    <div className="text-[11px] text-[var(--ink-muted)]">Month Budget Used</div>
                    <b className="tabular-nums text-sm">
                      {budgets.monthlyLimit > 0
                        ? `${Math.min(999, (monthExpenseActuals.total / budgets.monthlyLimit) * 100).toFixed(0)}%`
                        : 'Not set'}
                    </b>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Retail Balance Sheet Snapshot */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold text-[var(--ink)]">Business Assets Position</h2>
                <span className="tabular-nums text-sm font-extrabold text-[var(--ok)]">
                  {money(totalAssets)}
                </span>
              </div>
              <div className="divide-y divide-[var(--border)] text-xs">
                <div className="flex justify-between py-2">
                  <span className="text-[var(--ink-muted)]">Liquid Cash, Bank, UPI &amp; Vault</span>
                  <b className="tabular-nums">{money(totalAvailable)}</b>
                </div>
                <div className="flex justify-between py-2">
                  <span className="text-[var(--ink-muted)]">
                    Inventory Valuation at Cost ({productRows.length} SKUs)
                  </span>
                  <b className="tabular-nums">{money(inventoryCostValuation)}</b>
                </div>
                <div className="flex justify-between py-2">
                  <span className="text-[var(--ink-muted)]">Manual Customer Receivables</span>
                  <b className="tabular-nums">{money(dueStats.customer)}</b>
                </div>
                <div className="flex justify-between py-2">
                  <span className="text-[var(--ink-muted)]">Bridal Studio Pending Balances</span>
                  <b className="tabular-nums">{money(dueStats.bridalBalanceTotal)}</b>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold text-[var(--ink)]">
                  Liabilities &amp; Net Business Equity
                </h2>
                <span className="tabular-nums text-sm font-extrabold text-[var(--bad)]">
                  {money(totalLiabilities)}
                </span>
              </div>
              <div className="divide-y divide-[var(--border)] text-xs">
                <div className="flex justify-between py-2">
                  <span className="text-[var(--ink-muted)]">Supplier Payables (GRN + Manual)</span>
                  <b className="tabular-nums">{money(dueStats.supplier)}</b>
                </div>
                <div className="flex justify-between py-2">
                  <span className="text-[var(--ink-muted)]">Repayable Partner Loans</span>
                  <b className="tabular-nums">{money(debtStats.partnerLoans)}</b>
                </div>
                <div className="flex justify-between py-2">
                  <span className="text-[var(--ink-muted)]">External Business Debt</span>
                  <b className="tabular-nums">{money(debtStats.externalDebt)}</b>
                </div>
                <div className="flex justify-between py-2">
                  <span className="text-[var(--ink-muted)]">Refundable Bridal Security Deposits</span>
                  <b className="tabular-nums">{money(dueStats.heldDepositsTotal)}</b>
                </div>
                <div className="flex items-center justify-between pt-3 text-sm font-extrabold">
                  <span className="text-[var(--ink)]">
                    Net Equity (Assets − Liabilities) · Partner Capital {money(debtStats.partnerCapital)}
                  </span>
                  <span
                    className={`tabular-nums ${
                      netEquity >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                    }`}
                  >
                    {money(netEquity)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: P&L STATEMENT & GST TAX SUMMARY */}
      {activeStep === 'reports' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-[var(--ink)]">
                  Profit &amp; Loss Statement &amp; GST Tax Register
                </h2>
                <p className="text-xs text-[var(--ink-muted)]">
                  {reportData.from} to {reportData.to} · {reportData.bills} bills ·{' '}
                  {reportData.closesCount} day-end close(s)
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  downloadCsv(`ladli-finance-pnl-gst-${reportData.from}-to-${reportData.to}.csv`, [
                    ['Report period', reportData.mode],
                    ['From', reportData.from],
                    ['To', reportData.to],
                    ['Gross sales', reportData.salesValue],
                    ['Returns & refunds', reportData.refunds],
                    ['Net sales', reportData.netSales],
                    ['COGS (est)', reportData.cogs],
                    ['Gross profit', reportData.gross === null ? 'INCOMPLETE' : reportData.gross],
                    ['Other income', reportData.otherIncome],
                    ['Operating expenses', reportData.expenses],
                    ['Net operating profit', reportData.net === null ? 'INCOMPLETE' : reportData.net],
                    [],
                    ['GST Slab (%)', 'Line Items', 'Taxable Value', 'CGST', 'SGST', 'Total GST', 'Gross Value'],
                    ...reportData.gstSlabs.map((g) => [
                      `${g.rate}%`,
                      g.lines,
                      Number(g.taxable.toFixed(2)),
                      Number(g.cgst.toFixed(2)),
                      Number(g.sgst.toFixed(2)),
                      Number(g.totalTax.toFixed(2)),
                      Number(g.gross.toFixed(2)),
                    ]),
                    [],
                    ['Account', 'Money in', 'Money out', 'Net movement', 'Closing'],
                    ...reportData.movements.map((x) => [x.label, x.ins, x.outs, x.net, x.closing]),
                  ])
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
              >
                <Download className="h-3.5 w-3.5" />
                Export P&amp;L + GST CSV
              </button>
            </div>

            <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Report period
                </label>
                <select
                  value={repPeriod}
                  onChange={(e) => setRepPeriod(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                >
                  <option value="today">Today</option>
                  <option value="week">This week</option>
                  <option value="month">This month</option>
                  <option value="quarter">This quarter</option>
                  <option value="year">This year</option>
                  <option value="all">All records</option>
                  <option value="custom">Custom date range</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  From date
                </label>
                <input
                  type="date"
                  disabled={repPeriod !== 'custom'}
                  value={repFrom}
                  onChange={(e) => setRepFrom(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs disabled:opacity-50"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  To date
                </label>
                <input
                  type="date"
                  disabled={repPeriod !== 'custom'}
                  value={repTo}
                  onChange={(e) => setRepTo(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs disabled:opacity-50"
                />
              </div>
            </div>

            {/* P&L Waterfall + Account Movements */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="rounded-lg border border-[var(--border)] p-3.5 lg:col-span-5">
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                  Income Statement Waterfall
                </h3>
                <div className="divide-y divide-[var(--border)] text-xs">
                  <div className="flex justify-between py-2">
                    <span>Gross Retail &amp; Quick Sales ({reportData.bills} bills)</span>
                    <b className="tabular-nums">{money(reportData.salesValue)}</b>
                  </div>
                  <div className="flex justify-between py-2 text-[var(--bad)]">
                    <span>Less: Returns &amp; Refunds</span>
                    <b className="tabular-nums">− {money(reportData.refunds)}</b>
                  </div>
                  <div className="flex justify-between bg-[var(--bg)] px-2 py-2 font-bold">
                    <span>Net Sales Revenue</span>
                    <span className="tabular-nums">{money(reportData.netSales)}</span>
                  </div>
                  <div className="flex justify-between py-2 text-[var(--ink-muted)]">
                    <span>
                      Less: Cost of Goods Sold (COGS)
                      {reportData.missingCostLines > 0
                        ? ` · ${reportData.missingCostLines} missing`
                        : ''}
                    </span>
                    <b className="tabular-nums">− {money(reportData.cogs)}</b>
                  </div>
                  <div className="flex justify-between py-2 font-bold">
                    <span>Gross Profit {grossMarginPct ? `(${grossMarginPct}%)` : ''}</span>
                    <span className="tabular-nums">
                      {reportData.gross === null ? 'Incomplete' : money(reportData.gross)}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 text-[var(--ok)]">
                    <span>Add: Other Business Income</span>
                    <b className="tabular-nums">+ {money(reportData.otherIncome)}</b>
                  </div>
                  <div className="flex justify-between py-2 text-[var(--bad)]">
                    <span>Less: Shop Operating Expenses</span>
                    <b className="tabular-nums">− {money(reportData.expenses)}</b>
                  </div>
                  <div className="flex justify-between pt-2.5 text-sm font-extrabold">
                    <span>Net Operating Profit / Loss</span>
                    <span
                      className={`tabular-nums ${
                        (reportData.net ?? 0) >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                      }`}
                    >
                      {reportData.net === null ? 'Incomplete' : money(reportData.net)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="space-y-4 lg:col-span-7">
                <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[var(--bg)] text-[10px] uppercase text-[var(--ink-muted)]">
                      <tr>
                        <th className="px-3 py-2">Account</th>
                        <th className="px-3 py-2 text-right">Money in</th>
                        <th className="px-3 py-2 text-right">Money out</th>
                        <th className="px-3 py-2 text-right">Net flow</th>
                        <th className="px-3 py-2 text-right">Closing balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)] tabular-nums">
                      {reportData.movements.map((m) => (
                        <tr key={m.key}>
                          <td className="px-3 py-2 font-semibold">{m.label}</td>
                          <td className="px-3 py-2 text-right text-[var(--ok)]">{money(m.ins)}</td>
                          <td className="px-3 py-2 text-right text-[var(--bad)]">{money(m.outs)}</td>
                          <td className="px-3 py-2 text-right">{money(m.net)}</td>
                          <td className="px-3 py-2 text-right font-bold">{money(m.closing)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {reportData.expenseBreakdown.length > 0 && (
                  <div className="rounded-lg border border-[var(--border)] p-3.5">
                    <h3 className="mb-2.5 text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                      Operating Expense Breakdown
                    </h3>
                    <div className="space-y-2 text-xs">
                      {reportData.expenseBreakdown.map(([cat, amt]) => {
                        const pct =
                          reportData.expenses > 0 ? Math.min(100, (amt / reportData.expenses) * 100) : 0;
                        return (
                          <div key={cat}>
                            <div className="mb-1 flex items-center justify-between">
                              <span className="font-semibold text-[var(--ink)]">{cat}</span>
                              <span className="tabular-nums font-bold text-[var(--bad)]">
                                {money(amt)} · {pct.toFixed(0)}%
                              </span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg)]">
                              <div
                                className="h-full rounded-full bg-[var(--bad)]/80"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* GST Output Tax Summary by Slab */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink)]">
                  GST Output Tax Liability Summary (GSTR-1 / 3B Helper)
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
                  Taxable value &amp; CGST/SGST split across billed GST slabs for {reportData.from} to{' '}
                  {reportData.to}.
                </p>
              </div>
              <div className="tabular-nums text-xs font-bold text-[var(--ink)]">
                Taxable: {money(reportData.totalTaxableSales)} · Total GST:{' '}
                <span className="text-[var(--accent)]">{money(reportData.totalGstCollected)}</span>
              </div>
            </div>
            {reportData.gstSlabs.length === 0 ? (
              <div className="py-5 text-center text-xs text-[var(--ink-muted)]">
                No billed items in this date range.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg)] text-[10px] uppercase text-[var(--ink-muted)]">
                    <tr>
                      <th className="px-3 py-2">GST Slab</th>
                      <th className="px-3 py-2 text-right">Line Items</th>
                      <th className="px-3 py-2 text-right">Taxable Value</th>
                      <th className="px-3 py-2 text-right">CGST</th>
                      <th className="px-3 py-2 text-right">SGST</th>
                      <th className="px-3 py-2 text-right">Total Tax</th>
                      <th className="px-3 py-2 text-right">Invoice Gross</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)] tabular-nums">
                    {reportData.gstSlabs.map((g) => (
                      <tr key={g.rate}>
                        <td className="px-3 py-2 font-bold">{g.rate}% GST</td>
                        <td className="px-3 py-2 text-right">{g.lines}</td>
                        <td className="px-3 py-2 text-right">{money(g.taxable)}</td>
                        <td className="px-3 py-2 text-right">{money(g.cgst)}</td>
                        <td className="px-3 py-2 text-right">{money(g.sgst)}</td>
                        <td className="px-3 py-2 text-right font-bold text-[var(--accent)]">
                          {money(g.totalTax)}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold">{money(g.gross)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: VOUCHER JOURNAL ENTRY */}
      {activeStep === 'transactions' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 lg:col-span-7">
            <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">
              Record a Financial Voucher
            </h2>
            <p className="mb-3 text-xs text-[var(--ink-muted)]">
              Transfers move funds cleanly without inflating P&amp;L. Credit entries update AP/AR dues.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Transaction category
                </label>
                <select
                  value={txCategory}
                  onChange={(e) => setTxCategory(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                >
                  {FINANCE_CATEGORIES.map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>
              {txCategory === 'expense' && (
                <div className="sm:col-span-2">
                  <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-muted)]">
                    Expense Sub-Category (tracks against Monthly Budget)
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {DEFAULT_EX_TYPES.map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setExpenseSubType((cur) => (cur === t ? '' : t))}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          expenseSubType === t
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-muted)] hover:border-[var(--accent)]'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  From account
                </label>
                <select
                  disabled={fromDisabled}
                  value={txFrom}
                  onChange={(e) => setTxFrom(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs disabled:opacity-50"
                >
                  <option value="">Outside business / none</option>
                  {ACCOUNTS.map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl} ({money(balMap[k])})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  To account
                </label>
                <select
                  disabled={toDisabled}
                  value={txTo}
                  onChange={(e) => setTxTo(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs disabled:opacity-50"
                >
                  <option value="">Outside business / none</option>
                  {ACCOUNTS.map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl} ({money(balMap[k])})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Amount (₹) *
                </label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={txAmount}
                  onChange={(e) => setTxAmount(e.target.value)}
                  placeholder="Enter amount"
                  className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Date
                </label>
                <input
                  type="date"
                  value={txDate}
                  onChange={(e) => setTxDate(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Person / Vendor / Customer / Lender
                </label>
                <input
                  list="ladli-party-list"
                  value={txParty}
                  onChange={(e) => setTxParty(e.target.value)}
                  placeholder="Start typing supplier, customer or partner name"
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
                <datalist id="ladli-party-list">
                  {partySuggestions.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </div>
              {showPartnerSelect && (
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                    Partner
                  </label>
                  <select
                    value={txPartnerId}
                    onChange={(e) => setTxPartnerId(e.target.value)}
                    className="w-full rounded-lg px-3 py-2 text-xs"
                  >
                    <option value="">Select partner</option>
                    {partners.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Reference / Bill No.
                </label>
                <input
                  value={txRef}
                  onChange={(e) => setTxRef(e.target.value)}
                  placeholder="Optional"
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Notes / Purpose
                </label>
                <input
                  value={txNote}
                  onChange={(e) => setTxNote(e.target.value)}
                  placeholder="What was this transaction for?"
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>

            {Number(txAmount) > 0 && (
              <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 text-xs">
                <span className="font-bold text-[var(--ink)]">Live Balance Impact Preview: </span>
                {!fromDisabled && txFrom && (
                  <span className="tabular-nums text-[var(--bad)]">
                    {accountLabel(txFrom)}: {money(balMap[txFrom as FinanceAccountKey])} →{' '}
                    {money(balMap[txFrom as FinanceAccountKey] - (Number(txAmount) || 0))}
                  </span>
                )}
                {!fromDisabled && txFrom && !toDisabled && txTo && ' · '}
                {!toDisabled && txTo && (
                  <span className="tabular-nums text-[var(--ok)]">
                    {accountLabel(txTo)}: {money(balMap[txTo as FinanceAccountKey])} →{' '}
                    {money(balMap[txTo as FinanceAccountKey] + (Number(txAmount) || 0))}
                  </span>
                )}
                {fromDisabled && toDisabled && (
                  <span className="text-[var(--ink-muted)]">Tracks payable/receivable ledger only</span>
                )}
              </div>
            )}

            <button
              type="button"
              disabled={saving}
              onClick={handleSaveTx}
              className="mt-4 w-full min-h-[42px] rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
            >
              {saving ? 'Saving Voucher…' : 'Save Financial Voucher'}
            </button>
          </div>

          <div className="space-y-4 lg:col-span-5">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <h3 className="mb-2.5 text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                Quick Voucher Templates
              </h3>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => openPrefilledVoucher('expense', '', '', '', 'drawer', '')}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 text-left font-semibold hover:border-[var(--accent)]"
                >
                  Shop Expense
                  <div className="text-[11px] font-normal text-[var(--ink-muted)]">Drawer payout</div>
                </button>
                <button
                  type="button"
                  onClick={() => openPrefilledVoucher('vendor_payment', '', '', '', 'bank', '')}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 text-left font-semibold hover:border-[var(--accent)]"
                >
                  Supplier Payout
                  <div className="text-[11px] font-normal text-[var(--ink-muted)]">From Bank</div>
                </button>
                <button
                  type="button"
                  onClick={() => openPrefilledVoucher('customer_collection', '', '', '', '', 'upi')}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 text-left font-semibold hover:border-[var(--accent)]"
                >
                  Udhaar Collection
                  <div className="text-[11px] font-normal text-[var(--ink-muted)]">Into UPI</div>
                </button>
                <button
                  type="button"
                  onClick={() => openPrefilledVoucher('transfer', 'Internal Transfer', '', '', 'drawer', 'vault')}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 text-left font-semibold hover:border-[var(--accent)]"
                >
                  Cash Drop to Vault
                  <div className="text-[11px] font-normal text-[var(--ink-muted)]">Drawer → Vault</div>
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <h3 className="mb-2.5 text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                Today&apos;s Vouchers ({ledger.filter((x) => x.date === today).length})
              </h3>
              {ledger.filter((x) => x.date === today).length === 0 ? (
                <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
                  No manual finance vouchers recorded today.
                </div>
              ) : (
                <div className="divide-y divide-[var(--border)] text-xs">
                  {ledger
                    .filter((x) => x.date === today)
                    .slice(0, 8)
                    .map((x) => (
                      <div key={x.id} className="flex items-center justify-between gap-2 py-2">
                        <div className="min-w-0">
                          <div className="truncate font-semibold">
                            {FINANCE_CATEGORIES.find((c) => c[0] === x.category)?.[1] || x.category}
                          </div>
                          <div className="truncate text-[11px] text-[var(--ink-muted)]">
                            {x.party || x.note || '—'}
                          </div>
                        </div>
                        <b className="tabular-nums shrink-0">{money(x.amount)}</b>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: AP & AR DUES + AGING + INLINE SETTLEMENTS */}
      {activeStep === 'dues' && (
        <div className="space-y-4">
          {/* Summary KPI Row */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                Accounts Payable (AP)
              </div>
              <div className="tabular-nums mt-1 text-xl font-extrabold text-[var(--bad)]">
                {money(dueStats.supplier)}
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                GRN {money(dueStats.purchaseDue)} · Manual {money(dueStats.manualSupplierDue)}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                Accounts Receivable (AR)
              </div>
              <div className="tabular-nums mt-1 text-xl font-extrabold text-[var(--ok)]">
                {money(dueStats.totalReceivables)}
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                Udhaar {money(dueStats.customer)} · Bridal {money(dueStats.bridalBalanceTotal)}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                Bridal Security Deposits
              </div>
              <div className="tabular-nums mt-1 text-xl font-extrabold text-[var(--ink)]">
                {money(dueStats.heldDepositsTotal)}
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">Refundable on return</div>
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                GRN Payable Aging
              </div>
              <div className="tabular-nums mt-1 text-xs font-bold text-[var(--ink)]">
                0–15d: {money(dueStats.aging.b0_15)}
              </div>
              <div className="tabular-nums text-[11px] text-[var(--bad)]">
                16–30d: {money(dueStats.aging.b16_30)} · 30d+: {money(dueStats.aging.b30_plus)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Purchase Invoice Payables with Inline Pay */}
            <div className="space-y-4">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-[var(--ink)]">
                    Unpaid Purchase Invoices ({money(dueStats.purchaseDue)})
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('purchases')}
                    className="text-xs font-semibold text-[var(--accent)] hover:underline"
                  >
                    Open Purchases
                  </button>
                </div>
                <p className="mb-3 text-xs text-[var(--ink-muted)]">
                  Pay supplier balances directly from here — posts automatically to Finance Ledger.
                </p>
                {dueStats.unpaidPurchases.length === 0 ? (
                  <div className="py-5 text-center text-xs text-[var(--ink-muted)]">
                    All supplier GRN invoices are settled.
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border)]">
                    {dueStats.unpaidPurchases.map((p) => {
                      const isSettling = payPurchaseId === p.id;
                      return (
                        <div key={p.id} className="py-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <b>{p.supplier}</b>{' '}
                              <span className="font-data text-[var(--ink-muted)]">
                                · {p.invoice || p.id} · {fmtDate(p.date)} ({p.ageDays}d)
                              </span>
                              <div className="tabular-nums text-[11px] text-[var(--ink-muted)]">
                                Total {money(p.amount)} · Paid {money(p.paid)}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <b className="tabular-nums text-[var(--bad)]">{money(p.due)}</b>
                              <button
                                type="button"
                                onClick={() => {
                                  setPayPurchaseId(isSettling ? null : p.id);
                                  setPayAmt(String(p.due));
                                  setPayMode('bank');
                                }}
                                className="rounded border border-[var(--border)] px-2.5 py-1 text-[11px] font-semibold hover:border-[var(--accent)]"
                              >
                                {isSettling ? 'Close' : 'Pay'}
                              </button>
                            </div>
                          </div>
                          {isSettling && (
                            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
                              <input
                                type="number"
                                min="0.01"
                                max={p.due}
                                step="0.01"
                                value={payAmt}
                                onChange={(e) => setPayAmt(e.target.value)}
                                className="tabular-nums w-28 rounded border border-[var(--border)] px-2 py-1 text-xs"
                              />
                              <select
                                value={payMode}
                                onChange={(e) => setPayMode(e.target.value as FinanceAccountKey)}
                                className="rounded border border-[var(--border)] px-2 py-1 text-xs"
                              >
                                {ACCOUNTS.map(([k, lbl]) => (
                                  <option key={k} value={k}>
                                    {lbl} ({money(balMap[k])})
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={saving}
                                onClick={async () => {
                                  const amt = Number(payAmt) || 0;
                                  if (!(amt > 0) || amt > p.due + 0.01) {
                                    return onToast('Enter a valid amount up to invoice due');
                                  }
                                  if (balMap[payMode] < amt) {
                                    return onToast(`Insufficient ${accountLabel(payMode)} balance`);
                                  }
                                  setSaving(true);
                                  try {
                                    await recordPurchasePaymentDb(user, p, amt, payMode);
                                    setPayPurchaseId(null);
                                    onToast(`Paid ${money(amt)} to ${p.supplier}`);
                                  } catch (err) {
                                    onToast(err instanceof Error ? err.message : 'Payment failed');
                                  } finally {
                                    setSaving(false);
                                  }
                                }}
                                className="rounded bg-[var(--accent)] px-3 py-1 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
                              >
                                Confirm Payment
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
                <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">
                  Manual Ledger Supplier Dues ({money(dueStats.manualSupplierDue)})
                </h2>
                <p className="mb-3 text-xs text-[var(--ink-muted)]">
                  Credit purchases recorded directly in Finance less vendor payments.
                </p>
                {Object.entries(dueStats.suppliers).filter(([, v]) => v > 0.009).length === 0 ? (
                  <div className="py-4 text-center text-xs text-[var(--ink-muted)]">
                    No outstanding manual supplier balances.
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border)]">
                    {Object.entries(dueStats.suppliers)
                      .filter(([, v]) => v > 0.009)
                      .map(([n, v]) => (
                        <div key={n} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                          <span className="font-semibold">{n}</span>
                          <div className="flex items-center gap-2">
                            <b className="tabular-nums text-[var(--bad)]">{money(v)}</b>
                            <button
                              type="button"
                              onClick={() =>
                                openPrefilledVoucher(
                                  'vendor_payment',
                                  n,
                                  String(v),
                                  `Supplier dues settlement · ${n}`,
                                  'bank',
                                  ''
                                )
                              }
                              className="rounded border border-[var(--border)] px-2 py-1 text-[11px] font-semibold hover:border-[var(--accent)]"
                            >
                              Settle
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </div>

            {/* Receivables Column: Bridal Studio + Customer Udhaar */}
            <div className="space-y-4">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-[var(--ink)]">
                    Bridal Studio Receivables &amp; Deposits ({money(dueStats.bridalBalanceTotal)})
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('bookings')}
                    className="text-xs font-semibold text-[var(--accent)] hover:underline"
                  >
                    Manage Bookings
                  </button>
                </div>
                <p className="mb-3 text-xs text-[var(--ink-muted)]">
                  Active bridal orders/rentals with pending balance or held security deposits.
                </p>
                {dueStats.bridalReceivables.length === 0 ? (
                  <div className="py-4 text-center text-xs text-[var(--ink-muted)]">
                    No pending bridal booking balances or deposits.
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border)]">
                    {dueStats.bridalReceivables.map((b) => (
                      <div key={b.id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                        <div>
                          <b>{b.name}</b>{' '}
                          <span className="text-[var(--ink-muted)]">
                            · {b.bookingType} · Event {fmtDate(b.eventDate || b.pickupDate)}
                          </span>
                          <div className="text-[11px] text-[var(--ink-muted)]">
                            Total {money(b.total)} · Advance {money(b.advance)}
                            {b.heldDeposit > 0 ? ` · Held Deposit ${money(b.heldDeposit)}` : ''}
                          </div>
                        </div>
                        <b className="tabular-nums text-[var(--ok)]">
                          {b.balanceDue > 0 ? `Due ${money(b.balanceDue)}` : 'Deposit Held'}
                        </b>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
                <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">
                  Customer Udhaar Receivables ({money(dueStats.customer)})
                </h2>
                <p className="mb-3 text-xs text-[var(--ink-muted)]">
                  Customer credit less collections received against customer names.
                </p>
                {Object.entries(dueStats.customers).filter(([, v]) => v > 0.009).length === 0 ? (
                  <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
                    No pending customer receivables.
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border)]">
                    {Object.entries(dueStats.customers)
                      .filter(([, v]) => v > 0.009)
                      .map(([n, v]) => (
                        <div key={n} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                          <span className="font-semibold">{n}</span>
                          <div className="flex items-center gap-2">
                            <b className="tabular-nums text-[var(--ok)]">{money(v)}</b>
                            <button
                              type="button"
                              onClick={() =>
                                openPrefilledVoucher(
                                  'customer_collection',
                                  n,
                                  String(v),
                                  `Customer balance collection · ${n}`,
                                  '',
                                  'upi'
                                )
                              }
                              className="rounded border border-[var(--border)] px-2 py-1 text-[11px] font-semibold hover:border-[var(--accent)]"
                            >
                              Collect
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: MONTHLY EXPENSE BUDGETS */}
      {activeStep === 'budgets' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 lg:col-span-5">
              <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">
                Monthly Operating Expense Caps
              </h2>
              <p className="mb-3 text-xs text-[var(--ink-muted)]">
                Set spending limits for each expense head. Saved securely to Cloudflare D1 for Owner oversight.
              </p>
              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                    Overall Monthly Shop Expense Cap (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="500"
                    value={budgetDraft.monthlyLimit || ''}
                    onChange={(e) =>
                      setBudgetDraft((d) => ({
                        ...d,
                        monthlyLimit: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    placeholder="e.g. 60000"
                    className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {BUDGET_CATEGORIES.map((cat) => (
                    <div key={cat}>
                      <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
                        {cat} (₹)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="100"
                        value={budgetDraft.categoryLimits[cat] || ''}
                        onChange={(e) =>
                          setBudgetDraft((d) => ({
                            ...d,
                            categoryLimits: {
                              ...d.categoryLimits,
                              [cat]: Math.max(0, Number(e.target.value) || 0),
                            },
                          }))
                        }
                        placeholder="No cap"
                        className="tabular-nums w-full rounded-lg px-2.5 py-1.5 text-xs"
                      />
                    </div>
                  ))}
                </div>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  try {
                    await saveFinanceBudgetsDb(user, budgetDraft);
                    setBudgets(budgetDraft);
                    onToast('Expense budgets saved to Cloudflare D1');
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Could not save budgets');
                  } finally {
                    setSaving(false);
                  }
                }}
                className="mt-4 w-full min-h-[40px] rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
              >
                {saving ? 'Saving Budgets…' : 'Save Monthly Budgets'}
              </button>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 lg:col-span-7">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-[var(--ink)]">
                    Budget vs Actual ({monthExpenseActuals.monthPrefix})
                  </h2>
                  <p className="text-xs text-[var(--ink-muted)]">
                    Spent {money(monthExpenseActuals.total)} of{' '}
                    {budgets.monthlyLimit > 0 ? money(budgets.monthlyLimit) : 'uncapped budget'}
                  </p>
                </div>
                {budgets.monthlyLimit > 0 && (
                  <span
                    className={`tabular-nums text-xs font-bold ${
                      monthExpenseActuals.total > budgets.monthlyLimit
                        ? 'text-[var(--bad)]'
                        : 'text-[var(--ok)]'
                    }`}
                  >
                    {monthExpenseActuals.total > budgets.monthlyLimit
                      ? `Over by ${money(monthExpenseActuals.total - budgets.monthlyLimit)}`
                      : `Remaining ${money(budgets.monthlyLimit - monthExpenseActuals.total)}`}
                  </span>
                )}
              </div>

              <div className="space-y-3 text-xs">
                {BUDGET_CATEGORIES.map((cat) => {
                  const spent = monthExpenseActuals.map[cat] || 0;
                  const cap = budgets.categoryLimits[cat] || 0;
                  const pct = cap > 0 ? Math.min(100, (spent / cap) * 100) : spent > 0 ? 100 : 0;
                  const over = cap > 0 && spent > cap;
                  const warn = cap > 0 && !over && pct >= 80;
                  return (
                    <div key={cat} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                      <div className="mb-1.5 flex items-center justify-between">
                        <span className="font-bold text-[var(--ink)]">{cat}</span>
                        <span className="tabular-nums">
                          <b className={over ? 'text-[var(--bad)]' : 'text-[var(--ink)]'}>
                            {money(spent)}
                          </b>{' '}
                          <span className="text-[var(--ink-muted)]">
                            / {cap > 0 ? money(cap) : 'No limit'}
                          </span>
                        </span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-[var(--surface)]">
                        <div
                          className={`h-full rounded-full transition-all ${
                            over
                              ? 'bg-[var(--bad)]'
                              : warn
                              ? 'bg-amber-500'
                              : 'bg-emerald-500'
                          }`}
                          style={{ width: `${cap > 0 ? pct : spent > 0 ? 15 : 0}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: OPENING BALANCES & DAY-END RECONCILIATION */}
      {activeStep === 'setup' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 lg:col-span-5">
            <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">Set Opening Balances</h2>
            <p className="mb-3 text-xs text-[var(--ink-muted)]">
              Enter actual balances as of the opening date. Sales &amp; vouchers after this date update live balances.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Opening Date
                </label>
                <input
                  type="date"
                  value={openDraft.date}
                  onChange={(e) => setOpenDraft((d) => ({ ...d, date: e.target.value }))}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              {ACCOUNTS.map(([k, lbl]) => (
                <div key={k}>
                  <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                    {lbl} (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={openDraft[k]}
                    onChange={(e) =>
                      setOpenDraft((d) => ({ ...d, [k]: Math.max(0, Number(e.target.value) || 0) }))
                    }
                    className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
              ))}
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                if (!openDraft.date) return onToast('Select an opening date');
                setSaving(true);
                try {
                  await saveOpeningConfigDb(openDraft);
                  setOpening(openDraft);
                  onToast('Opening balances saved to Cloudflare D1');
                } catch (err) {
                  onToast(err instanceof Error ? err.message : 'Could not save opening balances');
                } finally {
                  setSaving(false);
                }
              }}
              className="mt-4 w-full min-h-[40px] rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save Opening Balances'}
            </button>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 lg:col-span-7">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-[var(--ink)]">
                  Day-End Cash &amp; UPI Reconciliation Audit ({recentCloses.length})
                </h2>
                <p className="text-xs text-[var(--ink-muted)]">
                  Variance between expected system register balances and counted cash / verified bank UPI.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('dayend')}
                className="text-xs font-semibold text-[var(--accent)] hover:underline"
              >
                Open Day End
              </button>
            </div>
            {recentCloses.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--ink-muted)]">
                No day-end closings submitted yet.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg)] text-[10px] uppercase text-[var(--ink-muted)]">
                    <tr>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Staff</th>
                      <th className="px-3 py-2 text-right">Cash Counted</th>
                      <th className="px-3 py-2 text-right">Cash Diff</th>
                      <th className="px-3 py-2 text-right">UPI Verified</th>
                      <th className="px-3 py-2 text-right">UPI Diff</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)] tabular-nums">
                    {recentCloses.map((de) => (
                      <tr key={de.id}>
                        <td className="px-3 py-2 font-data font-semibold">{de.date}</td>
                        <td className="px-3 py-2">{de.closedBy}</td>
                        <td className="px-3 py-2 text-right">{money(de.closingCash)}</td>
                        <td
                          className={`px-3 py-2 text-right font-bold ${
                            Math.abs(de.cashDiff || 0) < 0.01 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                          }`}
                        >
                          {money(de.cashDiff || 0)}
                        </td>
                        <td className="px-3 py-2 text-right">{money(de.closingUpi)}</td>
                        <td
                          className={`px-3 py-2 text-right font-bold ${
                            Math.abs(de.upiDiff || 0) < 0.01 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                          }`}
                        >
                          {money(de.upiDiff || 0)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 7: SEARCHABLE GENERAL LEDGER */}
      {activeStep === 'history' && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[var(--ink)]">
                General Financial Ledger ({filteredLedger.length} of {ledger.length})
              </h2>
              <p className="text-xs text-[var(--ink-muted)]">
                Search, filter by account or category, audit debits/credits, and export CSV.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                downloadCsv('ladli-general-ledger.csv', [
                  ['date', 'category', 'from', 'to', 'amount', 'party', 'reference', 'note', 'createdBy'],
                  ...filteredLedger.map((x) => [
                    x.date,
                    x.category,
                    x.from,
                    x.to,
                    x.amount,
                    x.party,
                    x.reference,
                    x.note,
                    x.createdBy,
                  ]),
                ])
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
            >
              <Download className="h-3.5 w-3.5" />
              Export Filtered CSV
            </button>
          </div>

          <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <div className="relative lg:col-span-2">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                value={ledgerQ}
                onChange={(e) => setLedgerQ(e.target.value)}
                placeholder="Search party, ref, note…"
                className="w-full rounded-lg py-1.5 pl-8 pr-3 text-xs"
              />
            </div>
            <select
              value={ledgerCat}
              onChange={(e) => setLedgerCat(e.target.value)}
              className="rounded-lg px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Categories</option>
              {FINANCE_CATEGORIES.map(([k, lbl]) => (
                <option key={k} value={k}>
                  {lbl}
                </option>
              ))}
            </select>
            <select
              value={ledgerAcc}
              onChange={(e) => setLedgerAcc(e.target.value)}
              className="rounded-lg px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Accounts</option>
              {ACCOUNTS.map(([k, lbl]) => (
                <option key={k} value={k}>
                  {lbl}
                </option>
              ))}
            </select>
            <div className="flex gap-1.5">
              <input
                type="date"
                value={ledgerFrom}
                onChange={(e) => setLedgerFrom(e.target.value)}
                aria-label="Filter from date"
                className="w-1/2 rounded-lg px-2 py-1.5 text-xs"
              />
              <input
                type="date"
                value={ledgerTo}
                onChange={(e) => setLedgerTo(e.target.value)}
                aria-label="Filter to date"
                className="w-1/2 rounded-lg px-2 py-1.5 text-xs"
              />
            </div>
          </div>

          {filteredLedger.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--ink-muted)]">
              No matching finance transactions.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg)] text-[10px] uppercase text-[var(--ink-muted)]">
                  <tr>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Category &amp; Party</th>
                    <th className="px-3 py-2">Account Movement</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredLedger.slice(0, 150).map((x) => {
                    const cat = FINANCE_CATEGORIES.find((c) => c[0] === x.category)?.[1] || x.category;
                    const move =
                      x.from && x.to
                        ? `${accountLabel(x.from)} → ${accountLabel(x.to)}`
                        : x.from
                        ? `${accountLabel(x.from)} → Outside`
                        : x.to
                        ? `Outside → ${accountLabel(x.to)}`
                        : 'Credit Ledger Only';
                    const isIn = Boolean(x.to) && !x.from;
                    const isOut = Boolean(x.from) && !x.to;
                    const isConfirm = confirmDelTxId === x.id;
                    return (
                      <tr key={x.id}>
                        <td className="whitespace-nowrap px-3 py-2 font-data text-[var(--ink-muted)]">
                          {fmtDate(x.date)}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-bold text-[var(--ink)]">{cat}</div>
                          <div className="text-[11px] text-[var(--ink-muted)]">
                            {x.party || 'No party'}
                            {x.reference ? ` · Ref: ${x.reference}` : ''}
                            {x.note ? ` · ${x.note}` : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-[var(--ink-muted)]">{move}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-bold tabular-nums">
                          <span
                            className={`inline-flex items-center gap-0.5 ${
                              isIn ? 'text-[var(--ok)]' : isOut ? 'text-[var(--bad)]' : 'text-[var(--ink)]'
                            }`}
                          >
                            {isIn && <ArrowUpRight className="h-3 w-3" />}
                            {isOut && <ArrowDownRight className="h-3 w-3" />}
                            {money(x.amount)}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right">
                          {isConfirm ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await deleteFinanceTxDb(user, x.id);
                                    setConfirmDelTxId(null);
                                    onToast('Voucher deleted from Cloudflare D1');
                                  } catch (err) {
                                    onToast(err instanceof Error ? err.message : 'Delete failed');
                                  }
                                }}
                                className="rounded bg-[var(--bad)] px-2 py-0.5 text-[11px] font-bold text-white"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDelTxId(null)}
                                className="rounded border border-[var(--border)] px-2 py-0.5 text-[11px]"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDelTxId(x.id)}
                              title="Delete voucher"
                              className="rounded border border-[var(--border)] p-1 text-[var(--ink-muted)] hover:border-[var(--bad)] hover:text-[var(--bad)]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const FUNDING_TYPES: Array<[string, string, 'in' | 'out']> = [
  ['partner_capital', 'Partner investment (capital in)', 'in'],
  ['partner_loan', 'Loan from partner (business owes partner)', 'in'],
  ['external_loan', 'External loan received', 'in'],
  ['other_debt', 'Other business debt received', 'in'],
  ['capital_return', 'Return of partner capital', 'out'],
  ['partner_loan_repay', 'Repayment to partner', 'out'],
  ['external_loan_repay', 'External loan repayment', 'out'],
  ['other_debt_repay', 'Other debt repayment', 'out'],
  ['partner_withdrawal', 'Partner withdrawal / profit distribution', 'out'],
];

export function CapitalView({ user, onNavigate, onToast }: FinanceBaseProps) {
  const isOwnerUi = effectiveUserRole(user) === 'Owner';
  const [owner, setOwner] = useState<OwnerProfile>({
    name: '',
    phone: '',
    email: '',
    address: '',
    pan: '',
    notes: '',
  });
  const [people, setPeople] = useState<PersonRecord[]>([]);
  const [ledger, setLedger] = useState<FundingEntry[]>([]);
  const [saving, setSaving] = useState(false);

  const [editPersonId, setEditPersonId] = useState('');
  const [pName, setPName] = useState('');
  const [pPhone, setPPhone] = useState('');
  const [pEmail, setPEmail] = useState('');
  const [pDesig, setPDesig] = useState('');
  const [pShare, setPShare] = useState('');
  const [pIsPartner, setPIsPartner] = useState(false);
  const [pIsStaff, setPIsStaff] = useState(false);
  const [pNotes, setPNotes] = useState('');

  const [fType, setFType] = useState('partner_capital');
  const [fPerson, setFPerson] = useState('');
  const [fOtherParty, setFOtherParty] = useState('');
  const [fAmount, setFAmount] = useState('');
  const [fAccount, setFAccount] = useState('bank');
  const [fDate, setFDate] = useState(localISODate);
  const [fRef, setFRef] = useState('');
  const [fNote, setFNote] = useState('');

  useEffect(() => {
    if (user.role !== 'Owner') return;
    const unsubPeople = subscribeOwnerCollection<PersonRecord>('peopleRegistry', user, setPeople);
    const unsubFund = subscribeOwnerCollection<FundingEntry>('fundingLedger', user, setLedger);
    fetchOwnerProfileDb()
      .then((prof) => {
        if (prof) setOwner(prof);
      })
      .catch(() => undefined);
    return () => {
      unsubPeople();
      unsubFund();
    };
  }, [user]);

  if (!isOwnerUi) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
        <h2 className="text-base font-bold">Owner access required</h2>
        <p className="mt-1 text-xs text-[var(--ink-muted)]">
          Ownership, partner capital and debt records are restricted to the business owner.
        </p>
      </div>
    );
  }

  const balanceFor = (id: string, kind: 'capital' | 'loan') => {
    if (kind === 'capital') {
      return (
        sum(
          ledger.filter((x) => x.personId === id && x.type === 'partner_capital'),
          (x) => x.amount
        ) -
        sum(
          ledger.filter((x) => x.personId === id && x.type === 'capital_return'),
          (x) => x.amount
        )
      );
    }
    return (
      sum(
        ledger.filter((x) => x.personId === id && x.type === 'partner_loan'),
        (x) => x.amount
      ) -
      sum(
        ledger.filter((x) => x.personId === id && x.type === 'partner_loan_repay'),
        (x) => x.amount
      )
    );
  };

  const partnerCapital =
    sum(ledger.filter((x) => x.type === 'partner_capital'), (x) => x.amount) -
    sum(ledger.filter((x) => x.type === 'capital_return'), (x) => x.amount);
  const partnerLoans =
    sum(ledger.filter((x) => x.type === 'partner_loan'), (x) => x.amount) -
    sum(ledger.filter((x) => x.type === 'partner_loan_repay'), (x) => x.amount);
  const externalDebt =
    sum(
      ledger.filter((x) => x.type === 'external_loan' || x.type === 'other_debt'),
      (x) => x.amount
    ) -
    sum(
      ledger.filter((x) => x.type === 'external_loan_repay' || x.type === 'other_debt_repay'),
      (x) => x.amount
    );
  const totalDebt = partnerLoans + externalDebt;
  const activePartners = people.filter((x) => x.isPartner && x.active !== false);

  const resetPersonForm = () => {
    setEditPersonId('');
    setPName('');
    setPPhone('');
    setPEmail('');
    setPDesig('');
    setPShare('');
    setPIsPartner(false);
    setPIsStaff(false);
    setPNotes('');
  };

  const handleSavePerson = async () => {
    if (!pName.trim()) return onToast('Enter the person’s name');
    if (!pIsPartner && !pIsStaff) return onToast('Select Partner, Staff, or both');
    setSaving(true);
    try {
      await savePersonDb({
        id: editPersonId || undefined,
        name: pName.trim(),
        phone: pPhone.trim(),
        email: pEmail.trim(),
        designation: pDesig.trim(),
        ownershipShare: pShare === '' ? '' : Math.max(0, Math.min(100, Number(pShare))),
        isPartner: pIsPartner,
        isStaff: pIsStaff,
        notes: pNotes.trim(),
        active: true,
      });
      onToast(editPersonId ? 'Person updated' : 'Person added to Cloudflare D1');
      resetPersonForm();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save person');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveFunding = async () => {
    const amount = Number(fAmount);
    if (!(amount > 0)) return onToast('Enter a valid amount');
    const requiresPartner =
      fType.startsWith('partner_') ||
      fType === 'capital_return' ||
      fType === 'partner_withdrawal' ||
      fType === 'partner_loan_repay';
    if (requiresPartner && (!fPerson || fPerson === 'external')) {
      return onToast('Select the partner for this transaction');
    }
    const person = people.find((x) => x.id === fPerson);
    if (fType === 'capital_return' && amount > balanceFor(fPerson, 'capital')) {
      return onToast('Capital return cannot exceed this partner’s remaining capital balance');
    }
    if (fType === 'partner_loan_repay' && amount > balanceFor(fPerson, 'loan')) {
      return onToast('Repayment cannot exceed the outstanding partner loan');
    }

    const isIn = FUNDING_TYPES.find((t) => t[0] === fType)?.[2] === 'in';
    const personName =
      person?.name ||
      (fPerson === 'external'
        ? fOtherParty.trim() || 'External lender / other'
        : fOtherParty.trim() || 'Business');

    setSaving(true);
    try {
      await saveFundingAndFinanceDb(user, {
        date: fDate || localISODate(),
        type: fType,
        personId: fPerson === 'external' ? '' : fPerson,
        personName,
        amount,
        account: fAccount,
        reference: fRef.trim(),
        note: fNote.trim(),
        isIn,
      });
      setFAmount('');
      setFRef('');
      setFNote('');
      setFOtherParty('');
      onToast('Capital & Finance entry saved to Cloudflare D1');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save entry');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
            Ownership, Partners & Capital
          </h1>
          <p className="text-xs text-[var(--ink-muted)]">
            Maintain owner and partner details, capital contributions, and repayable loans.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('payments')}
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Finance
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
            Partner Capital
          </div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(partnerCapital)}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
            Owed to Partners
          </div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(partnerLoans)}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
            External Debt
          </div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(externalDebt)}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
            Total Debt
          </div>
          <div className="tabular-nums mt-1 text-xl font-extrabold">{money(totalDebt)}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Business Owner Details</h2>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Owner Full Name *
              </label>
              <input
                value={owner.name}
                onChange={(e) => setOwner((o) => ({ ...o, name: e.target.value }))}
                placeholder="Enter owner name"
                className="w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Mobile
              </label>
              <input
                type="tel"
                value={owner.phone}
                onChange={(e) => setOwner((o) => ({ ...o, phone: e.target.value }))}
                className="w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Email
              </label>
              <input
                type="email"
                value={owner.email}
                onChange={(e) => setOwner((o) => ({ ...o, email: e.target.value }))}
                className="w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                PAN (Optional)
              </label>
              <input
                value={owner.pan}
                onChange={(e) => setOwner((o) => ({ ...o, pan: e.target.value.toUpperCase() }))}
                className="font-data w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Address
              </label>
              <input
                value={owner.address}
                onChange={(e) => setOwner((o) => ({ ...o, address: e.target.value }))}
                className="w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={async () => {
              if (!owner.name.trim()) return onToast('Owner name is required');
              setSaving(true);
              try {
                await saveOwnerProfileDb(owner);
                onToast('Owner details saved to Cloudflare D1');
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'Could not save owner details');
              } finally {
                setSaving(false);
              }
            }}
            className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
          >
            Save Owner Details
          </button>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-[var(--ink)]">Partners & Staff Directory</h2>
            <span className="text-xs text-[var(--ink-muted)]">{people.length} people</span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Full Name *
              </label>
              <input
                value={pName}
                onChange={(e) => setPName(e.target.value)}
                placeholder="Partner or staff name"
                className="w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Mobile
              </label>
              <input
                type="tel"
                value={pPhone}
                onChange={(e) => setPPhone(e.target.value)}
                className="w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Ownership Share (%)
              </label>
              <input
                type="number"
                min="0"
                max="100"
                step="0.01"
                value={pShare}
                onChange={(e) => setPShare(e.target.value)}
                className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div className="flex flex-wrap gap-4 sm:col-span-2">
              <label className="flex items-center gap-2 text-xs font-semibold">
                <input
                  type="checkbox"
                  checked={pIsPartner}
                  onChange={(e) => setPIsPartner(e.target.checked)}
                />
                Partner / Investor
              </label>
              <label className="flex items-center gap-2 text-xs font-semibold">
                <input
                  type="checkbox"
                  checked={pIsStaff}
                  onChange={(e) => setPIsStaff(e.target.checked)}
                />
                Staff Member
              </label>
            </div>
          </div>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={handleSavePerson}
              className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
            >
              {editPersonId ? 'Update Person' : 'Add Person'}
            </button>
            {editPersonId && (
              <button
                type="button"
                onClick={resetPersonForm}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
            )}
          </div>

          <div className="mt-4 divide-y divide-[var(--border)]">
            {people.map((x) => (
              <div key={x.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                <div className="min-w-0">
                  <div className="font-bold">{x.name}</div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    {[x.isPartner ? 'Partner' : '', x.isStaff ? 'Staff' : '']
                      .filter(Boolean)
                      .join(' + ')}{' '}
                    · {x.active === false ? 'Inactive' : 'Active'}
                    {x.isPartner
                      ? ` · Capital ${money(balanceFor(x.id, 'capital'))} · Loan ${money(
                          balanceFor(x.id, 'loan')
                        )}`
                      : ''}
                  </div>
                </div>
                <div className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setEditPersonId(x.id);
                      setPName(x.name);
                      setPPhone(x.phone);
                      setPEmail(x.email);
                      setPDesig(x.designation);
                      setPShare(x.ownershipShare === '' ? '' : String(x.ownershipShare));
                      setPIsPartner(x.isPartner);
                      setPIsStaff(x.isStaff);
                      setPNotes(x.notes);
                    }}
                    className="rounded border border-[var(--border)] px-2 py-1 text-[11px]"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await togglePersonActiveDb(x.id, x.active === false);
                        onToast(x.active === false ? 'Person activated' : 'Person archived');
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Update failed');
                      }
                    }}
                    className="rounded border border-[var(--border)] px-2 py-1 text-[11px]"
                  >
                    {x.active === false ? 'Activate' : 'Archive'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">
            Record Investment, Debt or Repayment
          </h2>
          <div className="space-y-2.5">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Transaction type
              </label>
              <select
                value={fType}
                onChange={(e) => setFType(e.target.value)}
                className="w-full rounded-lg px-3 py-2 text-xs"
              >
                {FUNDING_TYPES.map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Partner / Lender
              </label>
              <select
                value={fPerson}
                onChange={(e) => setFPerson(e.target.value)}
                className="w-full rounded-lg px-3 py-2 text-xs"
              >
                <option value="">Select partner / lender</option>
                {activePartners.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                <option value="external">External lender / other</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                External lender / creditor name (if applicable)
              </label>
              <input
                value={fOtherParty}
                onChange={(e) => setFOtherParty(e.target.value)}
                placeholder="Bank, person or creditor name"
                className="w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Amount (₹) *
                </label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={fAmount}
                  onChange={(e) => setFAmount(e.target.value)}
                  className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Account
                </label>
                <select
                  value={fAccount}
                  onChange={(e) => setFAccount(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                >
                  <option value="bank">Bank account</option>
                  <option value="drawer">Cash drawer</option>
                  <option value="upi">UPI account</option>
                  <option value="vault">Safe vault</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Date
                </label>
                <input
                  type="date"
                  value={fDate}
                  onChange={(e) => setFDate(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Notes
                </label>
                <input
                  value={fNote}
                  onChange={(e) => setFNote(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={handleSaveFunding}
            className="mt-4 w-full min-h-[42px] rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save Finance Entry'}
          </button>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Funding & Debt Ledger</h2>
          {ledger.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--ink-muted)]">
              No funding or debt entries yet.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {[...ledger]
                .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
                .map((x) => {
                  const t = FUNDING_TYPES.find((y) => y[0] === x.type);
                  const isIn = t?.[2] === 'in';
                  return (
                    <div key={x.id} className="flex items-start justify-between gap-2 py-2.5 text-xs">
                      <div className="min-w-0">
                        <div className="font-bold">{t?.[1] || x.type}</div>
                        <div className="text-[11px] text-[var(--ink-muted)]">
                          {fmtDate(x.date)} · {x.personName}
                          {x.note ? ` · ${x.note}` : ''}
                        </div>
                      </div>
                      <b
                        className={`tabular-nums shrink-0 font-bold ${
                          isIn ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                        }`}
                      >
                        {money(x.amount)}
                      </b>
                    </div>
                  );
                })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function VaultView({ user, onNavigate, onToast }: FinanceBaseProps) {
  const isOwnerUi = effectiveUserRole(user) === 'Owner';
  const [ledger, setLedger] = useState<FinanceTx[]>([]);
  const [opening, setOpening] = useState<FinanceOpening>({
    date: localISODate(),
    drawer: 0,
    bank: 0,
    upi: 0,
    vault: 0,
  });
  const [dir, setDir] = useState<'in' | 'out'>('in');
  const [other, setOther] = useState('drawer');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(localISODate);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (user.role !== 'Owner') return;
    const unsub = subscribeOwnerCollection<FinanceTx>('financeTx', user, setLedger);
    fetchFinanceConfigOpeningDb()
      .then((cfg) => {
        if (cfg) setOpening(cfg);
      })
      .catch(() => undefined);
    return unsub;
  }, [user]);

  if (!isOwnerUi) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
        <h2 className="text-base font-bold">Owner access required</h2>
        <p className="mt-1 text-xs text-[var(--ink-muted)]">
          Safe vault balances and transfers are available only to the business owner.
        </p>
      </div>
    );
  }

  const vaultBalance = (() => {
    let n = Number(opening.vault) || 0;
    ledger.forEach((x) => {
      if (x.date < (opening.date || '')) return;
      if (x.from === 'vault') n -= Number(x.amount) || 0;
      if (x.to === 'vault') n += Number(x.amount) || 0;
    });
    return n;
  })();

  const vaultRows = ledger
    .filter((x) => x.from === 'vault' || x.to === 'vault')
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  const handleSave = async () => {
    const val = Number(amount);
    if (!(val > 0)) return onToast('Enter a valid amount');
    const from = dir === 'in' ? other : 'vault';
    const to = dir === 'in' ? 'vault' : other;
    if (from === 'vault' && vaultBalance < val) return onToast('Insufficient vault balance');
    setSaving(true);
    try {
      await saveFinanceTxDb(user, {
        date: date || localISODate(),
        category: 'transfer',
        from,
        to,
        amount: val,
        party: 'Internal transfer',
        personId: '',
        reference: '',
        note: note.trim(),
      });
      setAmount('');
      setNote('');
      onToast('Vault transfer saved to Cloudflare D1');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save vault transfer');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">Safe Vault</h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Track cash kept in the shop safe and transfers to or from other accounts.
        </p>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
          Current Vault Balance
        </div>
        <div className="tabular-nums mt-1 text-3xl font-extrabold text-[var(--accent)]">
          {money(vaultBalance)}
        </div>
        <p className="mt-1 text-xs text-[var(--ink-muted)]">
          Opening vault balance plus deposits, less withdrawals.
        </p>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">Move Money</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Transfer direction
            </label>
            <select
              value={dir}
              onChange={(e) => setDir(e.target.value as 'in' | 'out')}
              className="w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="in">Deposit into vault</option>
              <option value="out">Withdraw from vault</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Other account
            </label>
            <select
              value={other}
              onChange={(e) => setOther(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="drawer">Cash drawer</option>
              <option value="bank">Bank account</option>
              <option value="upi">UPI account</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Amount (₹)
            </label>
            <input
              type="number"
              min="0.01"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Date
            </label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Notes / reference
            </label>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Cash deposited in safe after closing"
              className="w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="mt-4 w-full min-h-[40px] rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save Vault Transfer'}
        </button>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold text-[var(--ink)]">Vault Transaction History</h2>
          <button
            type="button"
            onClick={() => onNavigate('payments')}
            className="text-xs font-semibold text-[var(--accent)] hover:underline"
          >
            Open Finance & Payments
          </button>
        </div>
        {vaultRows.length === 0 ? (
          <div className="py-4 text-xs text-[var(--ink-muted)]">No vault movements recorded.</div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {vaultRows.slice(0, 30).map((x) => (
              <div key={x.id} className="flex items-center justify-between py-2.5 text-xs">
                <div>
                  <div className="font-bold">
                    {x.to === 'vault' ? 'Money added to vault' : 'Money withdrawn from vault'}
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    {x.date} · {x.note || x.party || 'Transfer'}
                  </div>
                </div>
                <b className="tabular-nums">{money(x.amount)}</b>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const DENOMS = [500, 200, 100, 50, 20, 10, 5, 2, 1];

export function DayEndView({ user, onToast }: Omit<FinanceBaseProps, 'onNavigate'>) {
  const isOwnerUi = effectiveUserRole(user) === 'Owner';
  const today = localISODate();

  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [returnsList, setReturnsList] = useState<ReturnRecord[]>([]);
  const [reports, setReports] = useState<DayEndReport[]>([]);
  const [financeTx, setFinanceTx] = useState<FinanceTx[]>([]);
  const [opening, setOpening] = useState<FinanceOpening | null>(null);
  const [loading, setLoading] = useState(true);

  const [counts, setCounts] = useState<Record<string, number>>({});
  const [upiVerified, setUpiVerified] = useState('0');
  const [submitting, setSubmitting] = useState(false);
  const [editingClose, setEditingClose] = useState(false);

  useEffect(() => {
    setLoading(true);
    const unsubSales = subscribeStoreCollection<SaleRecord>('sales', user, setSales);
    const unsubRet = subscribeStoreCollection<ReturnRecord>('returns', user, setReturnsList);
    const unsubDe = subscribeStoreCollection<DayEndReport>('dayEndReports', user, (rows) => {
      setReports(rows);
      setLoading(false);
    });

    let unsubFin = () => {};
    if (user.role === 'Owner') {
      unsubFin = subscribeOwnerCollection<FinanceTx>('financeTx', user, setFinanceTx);
      fetchFinanceConfigOpeningDb()
        .then((cfg) => setOpening(cfg))
        .catch(() => setOpening(null));
    }

    return () => {
      unsubSales();
      unsubRet();
      unsubDe();
      unsubFin();
    };
  }, [user]);

  const status = useMemo(
    () =>
      computeDayEndStatus({
        today,
        sales,
        returns: returnsList,
        reports,
        opening,
        financeTx: user.role === 'Owner' ? financeTx : [],
      }),
    [today, sales, returnsList, reports, opening, financeTx, user.role]
  );

  useEffect(() => {
    if (!status.closed) {
      setUpiVerified(String(status.expectedUpi ?? 0));
    }
  }, [status.expectedUpi, status.closed]);

  const recentCloses = useMemo(
    () => [...reports].sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 15),
    [reports]
  );

  const cashCounted = sum(DENOMS, (x) => (counts[String(x)] || 0) * x);
  const expCash = status.expectedCash ?? 0;
  const expUpi = status.expectedUpi ?? 0;
  const cashDiff = Number((cashCounted - expCash).toFixed(2));
  const upiVal = Number(upiVerified) || 0;
  const upiDiff = Number((upiVal - expUpi).toFixed(2));

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      const saved = await submitDayEndDb(user, {
        date: status.date,
        openingCash: status.openingDrawer,
        expectedCash: expCash,
        closingCash: cashCounted,
        cashDiff,
        openingUpi: status.openingUpi,
        expectedUpi: expUpi,
        closingUpi: upiVal,
        upiDiff,
        openingVault: status.openingVault,
        closingVault: status.closingVault ?? status.openingVault,
        sales: status.todaySales,
        cashSales: status.todayCashSales,
        upiSales: status.todayUpiSales,
        bills: status.todayBillsCount,
        returns: status.todayReturnsVal,
        expenses: status.todayExpenses,
        counts,
      });
      setEditingClose(false);
      onToast(
        editingClose
          ? 'Day End amended & saved to Cloudflare D1'
          : 'Day End Completed & saved to Cloudflare D1'
      );
      printDayEndSummary(saved);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not complete Day End');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
          Day End Closing & Register
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Count drawer notes, verify UPI receipts, and lock today&apos;s closing snapshot in Cloudflare D1.
        </p>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        {loading ? (
          <div className="py-8 text-center text-xs text-[var(--ink-muted)]">Loading balances…</div>
        ) : status.closed && status.closing && !editingClose ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sm font-bold text-[var(--ok)]">
              <CheckCircle2 className="h-4 w-4" />
              Day End completed for {status.date} (closed by {status.closing.closedBy})
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                <div className="text-[11px] text-[var(--ink-muted)]">Drawer</div>
                <b className="tabular-nums text-base">{money(status.closingDrawer ?? 0)}</b>
              </div>
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                <div className="text-[11px] text-[var(--ink-muted)]">UPI</div>
                <b className="tabular-nums text-base">{money(status.closingUpi ?? 0)}</b>
              </div>
              {isOwnerUi && (
                <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                  <div className="text-[11px] text-[var(--ink-muted)]">Vault</div>
                  <b className="tabular-nums text-base">{money(status.closingVault ?? 0)}</b>
                </div>
              )}
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                <div className="text-[11px] text-[var(--ink-muted)]">Sales</div>
                <b className="tabular-nums text-base">{money(status.todaySales ?? 0)}</b>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => status.closing && printDayEndSummary(status.closing)}
                className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)]"
              >
                <Printer className="h-3.5 w-3.5" />
                Print Day-End Closing Slip
              </button>
              {isOwnerUi && (
                <button
                  type="button"
                  onClick={() => {
                    if (!status.closing) return;
                    setCounts({ ...(status.closing.counts || {}) });
                    setUpiVerified(String(status.closing.closingUpi ?? 0));
                    setEditingClose(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3.5 py-2 text-xs font-semibold hover:border-[var(--accent)]"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Amend / Re-Verify Today&apos;s Close
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--accent-soft)] p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--accent)]">
                  {editingClose ? 'Amending Today’s Closing Snapshot' : 'Opening vs. Live Ledger Snapshot'}
                </span>
                {editingClose && (
                  <button
                    type="button"
                    onClick={() => setEditingClose(false)}
                    className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11px] font-semibold"
                  >
                    Cancel Edit
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
                <div>
                  <span className="text-[var(--ink-muted)]">Opening Drawer: </span>
                  <b className="tabular-nums">{money(status.openingDrawer)}</b>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)]">Expected Drawer: </span>
                  <b className="tabular-nums">{money(expCash)}</b>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)]">Opening UPI: </span>
                  <b className="tabular-nums">{money(status.openingUpi)}</b>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)]">Expected UPI: </span>
                  <b className="tabular-nums">{money(expUpi)}</b>
                </div>
                {isOwnerUi && (
                  <div>
                    <span className="text-[var(--ink-muted)]">Vault: </span>
                    <b className="tabular-nums">{money(status.closingVault ?? status.openingVault)}</b>
                  </div>
                )}
                <div>
                  <span className="text-[var(--ink-muted)]">
                    Today Sales ({status.todayBillsCount} bills):{' '}
                  </span>
                  <b className="tabular-nums text-[var(--accent)]">{money(status.todaySales)}</b>
                </div>
              </div>
            </div>

            <div>
              <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                Physical Cash Note Tally
              </h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {DENOMS.map((x) => (
                  <div key={x} className="flex items-center gap-2">
                    <span className="tabular-nums w-14 text-xs font-bold">₹{x} ×</span>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={counts[String(x)] ?? ''}
                      onChange={(e) =>
                        setCounts((c) => ({
                          ...c,
                          [String(x)]: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      placeholder="0"
                      className="tabular-nums flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                    />
                  </div>
                ))}
              </div>
              <div className="mt-3 text-xs">
                Counted Cash: <b className="tabular-nums">{money(cashCounted)}</b> ·{' '}
                <span
                  className={`tabular-nums font-semibold ${
                    Math.abs(cashDiff) < 0.01 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                  }`}
                >
                  Cash Diff: {money(cashDiff)}
                </span>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Verified Shop UPI Balance (₹)
              </label>
              <input
                type="number"
                step="0.01"
                value={upiVerified}
                onChange={(e) => setUpiVerified(e.target.value)}
                className="tabular-nums w-full max-w-xs rounded-lg px-3 py-2 text-xs"
              />
              <div
                className={`tabular-nums mt-1 text-xs font-semibold ${
                  Math.abs(upiDiff) < 0.01 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                }`}
              >
                UPI Diff: {money(upiDiff)}
              </div>
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={handleSubmit}
              className="w-full min-h-[44px] rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
            >
              {submitting
                ? 'Saving Day End…'
                : editingClose
                ? 'Update Day End & Print Slip'
                : 'Complete Day End & Print Slip'}
            </button>
          </div>
        )}
      </div>

      {recentCloses.length > 0 && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">
            Recent Day-End Closings &amp; Variances ({recentCloses.length})
          </h2>
          <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg)] text-[10px] uppercase text-[var(--ink-muted)]">
                <tr>
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2">Closed By</th>
                  <th className="px-3 py-2 text-right">Sales</th>
                  <th className="px-3 py-2 text-right">Cash Diff</th>
                  <th className="px-3 py-2 text-right">UPI Diff</th>
                  <th className="px-3 py-2 text-right">Slip</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)] tabular-nums">
                {recentCloses.map((de) => (
                  <tr key={de.id}>
                    <td className="px-3 py-2 font-data font-semibold">{de.date}</td>
                    <td className="px-3 py-2">{de.closedBy}</td>
                    <td className="px-3 py-2 text-right">{money(de.sales)}</td>
                    <td
                      className={`px-3 py-2 text-right font-semibold ${
                        Math.abs(de.cashDiff || 0) < 0.01 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                      }`}
                    >
                      {money(de.cashDiff || 0)}
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-semibold ${
                        Math.abs(de.upiDiff || 0) < 0.01 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                      }`}
                    >
                      {money(de.upiDiff || 0)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => printDayEndSummary(de)}
                        className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[11px] font-semibold hover:border-[var(--accent)]"
                      >
                        <Printer className="h-3 w-3" />
                        Print
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
