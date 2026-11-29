import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Download, CheckCircle2, Printer, Pencil } from 'lucide-react';
import type {
  DayEndReport,
  FinanceAccountKey,
  FinanceOpening,
  FinanceTx,
  FundingEntry,
  OwnerProfile,
  PersonRecord,
  Product,
  PurchaseEntry,
  ReturnRecord,
  SaleRecord,
  TabId,
  UserSession,
} from '../types/erp';
import {
  DEFAULT_EX_TYPES,
  downloadCsv,
  fmtDate,
  localISODate,
  money,
  sum,
} from '../lib/storage';
import {
  computeDayEndStatus,
  effectiveUserRole,
  fetchFinanceConfigOpeningDb,
  fetchOwnerProfileDb,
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

const accountLabel = (k: string) => ACCOUNTS.find((x) => x[0] === k)?.[1] || 'Outside business';

type FinanceStepId = 'overview' | 'reports' | 'transactions' | 'dues' | 'setup' | 'history';

const FINANCE_STEPS: Array<{ id: FinanceStepId; n: string; title: string; desc: string }> = [
  { id: 'overview', n: '1', title: 'Money overview', desc: 'Balances, capital and business position' },
  { id: 'reports', n: '2', title: 'Reports', desc: 'Daily to yearly sales, profit and expenses' },
  { id: 'transactions', n: '3', title: 'Add money entry', desc: 'Record income, expense, transfer or payment' },
  { id: 'dues', n: '4', title: 'Debts & outstanding', desc: 'Supplier dues and amounts to collect' },
  { id: 'setup', n: '5', title: 'Opening balances', desc: 'Set starting cash, bank, UPI and vault' },
  { id: 'history', n: '6', title: 'Transaction history', desc: 'Review and export recorded entries' },
];

export function PaymentsView({
  user,
  onNavigate,
  onToast,
  initialStep = null,
  initialCategory = 'income',
}: FinanceBaseProps & { initialStep?: FinanceStepId | null; initialCategory?: string }) {
  const isOwnerUi = effectiveUserRole(user) === 'Owner';

  const [activeStep, setActiveStep] = useState<FinanceStepId | null>(initialStep);
  const [ledger, setLedger] = useState<FinanceTx[]>([]);
  const [funding, setFunding] = useState<FundingEntry[]>([]);
  const [people, setPeople] = useState<PersonRecord[]>([]);
  const [closes, setCloses] = useState<DayEndReport[]>([]);
  const [opening, setOpening] = useState<FinanceOpening>({
    date: localISODate(),
    drawer: 0,
    bank: 0,
    upi: 0,
    vault: 0,
  });
  const [salesRows, setSalesRows] = useState<SaleRecord[]>([]);
  const [productRows, setProductRows] = useState<Product[]>([]);
  const [returnsList, setReturnsList] = useState<ReturnRecord[]>([]);
  const [purchaseRows, setPurchaseRows] = useState<PurchaseEntry[]>([]);
  const [openDraft, setOpenDraft] = useState<FinanceOpening>(opening);
  const [saving, setSaving] = useState(false);

  const [repPeriod, setRepPeriod] = useState('month');
  const [repFrom, setRepFrom] = useState(localISODate());
  const [repTo, setRepTo] = useState(localISODate());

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

  useEffect(() => {
    if (user.role !== 'Owner') return;
    const unsubTx = subscribeOwnerCollection<FinanceTx>('financeTx', user, setLedger);
    const unsubFunding = subscribeOwnerCollection<FundingEntry>('fundingLedger', user, setFunding);
    const unsubPeople = subscribeOwnerCollection<PersonRecord>('peopleRegistry', user, setPeople);
    const unsubSales = subscribeStoreCollection<SaleRecord>('sales', user, setSalesRows);
    const unsubProd = subscribeStoreCollection<Product>('products', user, setProductRows);
    const unsubRet = subscribeStoreCollection<ReturnRecord>('returns', user, setReturnsList);
    const unsubPur = subscribeStoreCollection<PurchaseEntry>('purchases', user, setPurchaseRows);
    const unsubDe = subscribeStoreCollection<DayEndReport>('dayEndReports', user, setCloses);

    fetchFinanceConfigOpeningDb()
      .then((cfg) => {
        if (cfg) {
          setOpening(cfg);
          setOpenDraft(cfg);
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

  useEffect(() => {
    if (['income', 'customer_collection', 'partner_capital', 'partner_loan', 'external_loan'].includes(txCategory)) {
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
      // Reconcile Staff-processed Cash/UPI returns not present in financeTx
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
    purchaseRows.forEach((p) => {
      const rem = Math.max(0, (Number(p.amount) || 0) - (Number(p.paid) || 0));
      if (rem > 0.009) {
        const sup = p.supplier || 'Unspecified';
        purchaseSuppliers[sup] = (purchaseSuppliers[sup] || 0) + rem;
      }
    });
    const manualSupplierDue = sum(Object.values(suppliers), (x) => Math.max(0, x));
    const purchaseDue = sum(Object.values(purchaseSuppliers), (x) => Math.max(0, x));
    return {
      supplier: manualSupplierDue + purchaseDue,
      manualSupplierDue,
      purchaseDue,
      customer: sum(Object.values(customers), (x) => Math.max(0, x)),
      suppliers,
      purchaseSuppliers,
      customers,
    };
  }, [ledger, purchaseRows]);

  const reportData = useMemo(() => {
    const today = localISODate();
    const now = new Date();
    let from = '';
    let to = today;
    if (repPeriod === 'today') from = today;
    else if (repPeriod === 'week') {
      const d = new Date(now);
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      from = d.toISOString().slice(0, 10);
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
    sales.forEach((x) => {
      const c = getLineCost(x);
      if (c !== null) {
        knownCount++;
        cogs += (Number(x.qty) || 0) * c;
      }
    });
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
      closesCount: closes.filter((x) => inRange(x.date)).length,
    };
  }, [
    repPeriod,
    repFrom,
    repTo,
    ledger,
    activeSalesRows,
    returnsList,
    ledgerIdSet,
    productCostMap,
    balanceOf,
    closes,
  ]);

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
      onToast('Financial transaction saved to Firestore');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save transaction');
    } finally {
      setSaving(false);
    }
  };

  const balMap = Object.fromEntries(
    ACCOUNTS.map(([k]) => [k, balanceOf(k)])
  ) as Record<FinanceAccountKey, number>;
  const totalAvailable = Object.values(balMap).reduce((a, b) => a + b, 0);
  const currentStepObj = FINANCE_STEPS.find((s) => s.id === activeStep);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
          Finance & Money Management
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Track every rupee across cash drawer, bank, UPI and safe vault — stored in Cloud Firestore.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-muted)]">
        {currentStepObj ? (
          <>
            <span>Finance</span>
            <span>›</span>
            <b className="text-[var(--ink)]">{currentStepObj.title}</b>
            <button
              type="button"
              onClick={() => setActiveStep(null)}
              className="ml-auto inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)]"
            >
              <ArrowLeft className="h-3 w-3" />
              All finance steps
            </button>
          </>
        ) : (
          <>
            <b className="text-[var(--ink)]">Finance workspace</b>
            <span>· Choose one step to continue</span>
          </>
        )}
      </div>

      {!activeStep && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {FINANCE_STEPS.map((step) => (
            <button
              key={step.id}
              type="button"
              onClick={() => setActiveStep(step.id)}
              className="flex min-h-[84px] flex-col items-start gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--bg)]"
            >
              <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                Step {step.n}
              </span>
              <b className="text-sm font-bold text-[var(--ink)]">{step.title}</b>
              <small className="text-xs text-[var(--ink-muted)]">{step.desc}</small>
            </button>
          ))}
          <button
            type="button"
            onClick={() => onNavigate('dayend')}
            className="flex min-h-[84px] flex-col items-start justify-center gap-1 rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-4 text-left transition-colors hover:border-[var(--accent)] sm:col-span-2 lg:col-span-3"
          >
            <b className="inline-flex items-center gap-1 text-sm font-bold text-[var(--ink)]">
              Open day-end closing <ArrowRight className="h-3.5 w-3.5" />
            </b>
            <small className="text-xs text-[var(--ink-muted)]">
              Count drawer cash, verify UPI and close today&apos;s business
            </small>
          </button>
        </div>
      )}

      {activeStep === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            {ACCOUNTS.map(([k, label]) => (
              <div key={k} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                  {label}
                </div>
                <div className="tabular-nums mt-1 text-xl font-extrabold text-[var(--ink)]">
                  {money(balMap[k])}
                </div>
                <div className="tabular-nums mt-0.5 text-[11px] text-[var(--ink-muted)]">
                  Opening {money(opening[k] || 0)}
                </div>
              </div>
            ))}
            <div className="rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] p-4">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--accent)]">
                Total Available Money
              </div>
              <div className="tabular-nums mt-1 text-xl font-extrabold text-[var(--accent)]">
                {money(totalAvailable)}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                Drawer + bank + UPI + vault
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-[var(--ink)]">
                  Business Liabilities & Receivables
                </h2>
                <p className="text-xs text-[var(--ink-muted)]">
                  Partner capital is separate from repayable debt.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('capital')}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
              >
                Ownership & Capital
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              {[
                ['Partner Capital', debtStats.partnerCapital],
                ['Partner Loans', debtStats.partnerLoans],
                ['External Debt', debtStats.externalDebt],
                ['Supplier Payables', dueStats.supplier],
                ['Customer Receivables', dueStats.customer],
              ].map(([lbl, val]) => (
                <div key={String(lbl)} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                    {lbl}
                  </div>
                  <div className="tabular-nums mt-1 text-base font-extrabold">{money(val)}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h2 className="mb-3 text-sm font-bold text-[var(--ink)]">
              Finance Overview Since Opening Date ({opening.date})
            </h2>
            <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3 lg:grid-cols-4">
              {[
                ['Sales Receipts', salesIn.total],
                ['Cash Sales', salesIn.cash],
                ['UPI Sales', salesIn.upi],
                ['Other Income', sum(ledger.filter((x) => x.category === 'income'), (x) => x.amount)],
                ['Operating Expenses', sum(ledger.filter((x) => x.category === 'expense'), (x) => x.amount)],
                ['Supplier Payments', sum(ledger.filter((x) => x.category === 'vendor_payment'), (x) => x.amount)],
                ['Customer Collections', sum(ledger.filter((x) => x.category === 'customer_collection'), (x) => x.amount)],
                ['Customer Refunds', sum(ledger.filter((x) => x.category === 'customer_refund'), (x) => x.amount)],
              ].map(([lbl, val]) => (
                <div key={String(lbl)} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
                  <div className="text-[11px] text-[var(--ink-muted)]">{lbl}</div>
                  <b className="tabular-nums text-sm">{money(val)}</b>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeStep === 'reports' && (
        <div className="space-y-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[var(--ink)]">
                Financial Control Centre & Reports
              </h2>
              <p className="text-xs text-[var(--ink-muted)]">
                Sales, profit, expenses, and cash movement ({reportData.closesCount} closed day(s)).
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                downloadCsv(`ladli-finance-report-${reportData.from}-to-${reportData.to}.csv`, [
                  ['Report period', reportData.mode],
                  ['From', reportData.from],
                  ['To', reportData.to],
                  ['Sales', reportData.salesValue],
                  ['Cash sales', reportData.cashSales],
                  ['UPI sales', reportData.upiSales],
                  ['Refunds', reportData.refunds],
                  ['Net sales', reportData.netSales],
                  ['COGS (est)', reportData.cogs],
                  ['Gross profit', reportData.gross === null ? 'INCOMPLETE' : reportData.gross],
                  ['Operating expenses', reportData.expenses],
                  ['Other income', reportData.otherIncome],
                  ['Net result', reportData.net === null ? 'INCOMPLETE' : reportData.net],
                  [],
                  ['Account', 'Money in', 'Money out', 'Net movement', 'Closing'],
                  ...reportData.movements.map((x) => [x.label, x.ins, x.outs, x.net, x.closing]),
                ])
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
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

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">Sales</div>
              <div className="tabular-nums mt-1 text-lg font-extrabold">{money(reportData.salesValue)}</div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                {reportData.bills} bills · {reportData.from} to {reportData.to}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
                Gross Profit
              </div>
              <div className="tabular-nums mt-1 text-lg font-extrabold">
                {reportData.gross === null ? 'Incomplete' : money(reportData.gross)}
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                {reportData.gross === null
                  ? `${reportData.missingCostLines} line(s) missing cost`
                  : `Less est. cost ${money(reportData.cogs)}`}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
                Operating Expenses
              </div>
              <div className="tabular-nums mt-1 text-lg font-extrabold">{money(reportData.expenses)}</div>
              <div className="text-[11px] text-[var(--ink-muted)]">Recorded shop expenses</div>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[10px] font-bold uppercase text-[var(--ink-muted)]">
                Est. Net Result
              </div>
              <div className="tabular-nums mt-1 text-lg font-extrabold">
                {reportData.net === null ? 'Incomplete' : money(reportData.net)}
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">Gross + other income − expenses</div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg)] text-[10px] uppercase text-[var(--ink-muted)]">
                <tr>
                  <th className="px-3 py-2">Account</th>
                  <th className="px-3 py-2 text-right">Money in</th>
                  <th className="px-3 py-2 text-right">Money out</th>
                  <th className="px-3 py-2 text-right">Net</th>
                  <th className="px-3 py-2 text-right">Current balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)] tabular-nums">
                {reportData.movements.map((m) => (
                  <tr key={m.key}>
                    <td className="px-3 py-2 font-semibold">{m.label}</td>
                    <td className="px-3 py-2 text-right">{money(m.ins)}</td>
                    <td className="px-3 py-2 text-right">{money(m.outs)}</td>
                    <td className="px-3 py-2 text-right">{money(m.net)}</td>
                    <td className="px-3 py-2 text-right font-bold">{money(m.closing)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {reportData.expenseBreakdown.length > 0 && (
            <div className="rounded-lg border border-[var(--border)] p-3.5">
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                Expense Breakdown by Category ({reportData.from} to {reportData.to})
              </h3>
              <div className="divide-y divide-[var(--border)] text-xs">
                {reportData.expenseBreakdown.map(([cat, amt]) => (
                  <div key={cat} className="flex items-center justify-between py-1.5">
                    <span className="font-semibold text-[var(--ink)]">{cat}</span>
                    <b className="tabular-nums text-[var(--bad)]">{money(amt)}</b>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {activeStep === 'transactions' && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">
            Record a Financial Transaction
          </h2>
          <p className="mb-3 text-xs text-[var(--ink-muted)]">
            Transfers do not count as income or expenses. Credit entries track outstanding dues.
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
                  Expense Sub-Category (for P&amp;L Breakdown)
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
                    {lbl}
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
                    {lbl}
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
                value={txParty}
                onChange={(e) => setTxParty(e.target.value)}
                placeholder="Name of person or business"
                className="w-full rounded-lg px-3 py-2 text-xs"
              />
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
          <button
            type="button"
            disabled={saving}
            onClick={handleSaveTx}
            className="mt-4 w-full min-h-[42px] rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save Transaction'}
          </button>
        </div>
      )}

      {activeStep === 'dues' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
              <div className="mb-1 flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-[var(--ink)]">
                  Purchase Invoice Payables ({money(dueStats.purchaseDue)})
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('purchases')}
                  className="text-xs font-semibold text-[var(--accent)] hover:underline"
                >
                  Pay in Purchases
                </button>
              </div>
              <p className="mb-3 text-xs text-[var(--ink-muted)]">
                Unpaid balances on supplier GRN / purchase invoices.
              </p>
              {Object.entries(dueStats.purchaseSuppliers).length === 0 ? (
                <div className="py-4 text-center text-xs text-[var(--ink-muted)]">
                  No unpaid purchase invoices.
                </div>
              ) : (
                <div className="divide-y divide-[var(--border)]">
                  {Object.entries(dueStats.purchaseSuppliers).map(([n, v]) => (
                    <div key={n} className="flex items-center justify-between py-2.5 text-xs">
                      <span className="font-semibold">{n}</span>
                      <b className="tabular-nums text-[var(--bad)]">{money(v)}</b>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
              <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">
                Manual Ledger Supplier Dues ({money(dueStats.manualSupplierDue)})
              </h2>
              <p className="mb-3 text-xs text-[var(--ink-muted)]">
                Credit purchases less manual vendor payments recorded in Finance.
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
                      <div key={n} className="flex items-center justify-between py-2.5 text-xs">
                        <span className="font-semibold">{n}</span>
                        <b className="tabular-nums text-[var(--bad)]">{money(v)}</b>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
            <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">
              Customer Receivables ({money(dueStats.customer)})
            </h2>
            <p className="mb-3 text-xs text-[var(--ink-muted)]">
              Customer credit / udhaar less collections received against customer names.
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
                    <div key={n} className="flex items-center justify-between py-2.5 text-xs">
                      <span className="font-semibold">{n}</span>
                      <b className="tabular-nums text-[var(--ok)]">{money(v)}</b>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}

      {activeStep === 'setup' && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">Set Opening Balances</h2>
          <p className="mb-3 text-xs text-[var(--ink-muted)]">
            Enter actual balances as of the opening date. Sales after this date are added automatically.
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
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
                  {lbl} opening balance (₹)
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
                onToast('Opening balances saved to Firestore');
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'Could not save opening balances');
              } finally {
                setSaving(false);
              }
            }}
            className="mt-4 min-h-[40px] rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save Opening Balances'}
          </button>
        </div>
      )}

      {activeStep === 'history' && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[var(--ink)]">
                Financial Transaction Ledger ({ledger.length})
              </h2>
              <p className="text-xs text-[var(--ink-muted)]">Latest 100 entries from Cloud Firestore.</p>
            </div>
            <button
              type="button"
              onClick={() =>
                downloadCsv('ladli-finance-ledger.csv', [
                  ['date', 'category', 'from', 'to', 'amount', 'party', 'reference', 'note'],
                  ...ledger.map((x) => [
                    x.date,
                    x.category,
                    x.from,
                    x.to,
                    x.amount,
                    x.party,
                    x.reference,
                    x.note,
                  ]),
                ])
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
          </div>
          {ledger.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--ink-muted)]">
              No finance transactions recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {[...ledger]
                .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
                .slice(0, 100)
                .map((x) => {
                  const cat = FINANCE_CATEGORIES.find((c) => c[0] === x.category)?.[1] || x.category;
                  const move =
                    x.from && x.to
                      ? `${accountLabel(x.from)} → ${accountLabel(x.to)}`
                      : x.from
                      ? `${accountLabel(x.from)} → Outside`
                      : x.to
                      ? `Outside → ${accountLabel(x.to)}`
                      : 'No cash movement';
                  return (
                    <div key={x.id} className="flex items-start justify-between gap-3 py-2.5 text-xs">
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-[var(--ink)]">{cat}</div>
                        <div className="text-[var(--ink-muted)]">
                          {fmtDate(x.date)} · {x.party || 'No party'} · {move}
                        </div>
                        {(x.note || x.reference) && (
                          <div className="text-[11px] text-[var(--ink-muted)]">
                            {x.note}
                            {x.reference ? ` · Ref: ${x.reference}` : ''}
                          </div>
                        )}
                      </div>
                      <b className="tabular-nums shrink-0 font-bold text-[var(--ink)]">
                        {money(x.amount)}
                      </b>
                    </div>
                  );
                })}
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
      onToast(editPersonId ? 'Person updated' : 'Person added to Firestore');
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
      onToast('Capital & Finance entry saved to Firestore');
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
                onToast('Owner details saved to Firestore');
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
      onToast('Vault transfer saved to Firestore');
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
          ? 'Day End amended & saved to Firestore'
          : 'Day End Completed & saved to Firestore'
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
          Count drawer notes, verify UPI receipts, and lock today&apos;s closing snapshot in Cloud Firestore.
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
