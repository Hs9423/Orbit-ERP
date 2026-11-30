import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import {
  Camera,
  Mic,
  Image as ImageIcon,
  PauseCircle,
  RotateCw,
  Check,
  Info,
  Tag,
  Plus,
  Minus,
  X,
  Ticket,
  Printer,
  Heart,
  Sparkles,
  Zap,
  Eye,
  LayoutGrid,
  List,
  Trash2,
  Gift,
  ShoppingBag,
  MessageCircle,
  Send,
} from 'lucide-react';
import type {
  CartLine,
  CustomerProfile,
  ParkedBill,
  Product,
  PromoCoupon,
  ReturnRecord,
  SalePayload,
  StoreConfig,
  TabId,
  UserSession,
} from '../types/erp';
import {
  DEFAULT_STORE_CONFIG,
  LS,
  computeLineGst,
  localISODate,
  money,
  playBeep,
  sum,
  uid,
} from '../lib/storage';
import {
  completeQuickMiscSaleDb,
  completeSaleTransaction,
  deleteParkedBillDb,
  effectiveUserRole,
  lookupExternalBarcode,
  saveParkedBillDb,
  subscribeStoreCollection,
} from '../lib/db';
import { printCustomerReceipt } from '../lib/print';
import { useVoiceInput } from '../lib/voice';
import {
  buildWaMeUrl,
  cleanWhatsAppDigits,
  fetchWaStatus,
  formatPosReceiptMessage,
  sendWaDirectMessage,
} from '../lib/whatsapp';

interface PosViewProps {
  user: UserSession;
  cats: string[];
  storeConfig?: StoreConfig;
  onNavigate: (tab: TabId) => void;
  onToast: (msg: string) => void;
  onOpenProductDetail: (item: Product) => void;
  onOpenQrTag: (item: Product) => void;
}

const makeBillId = () =>
  'LB' +
  new Date().toISOString().slice(2, 10).replace(/-/g, '') +
  '-' +
  String(Math.floor(100 + Math.random() * 900));

export function PosView({
  user,
  cats,
  storeConfig = DEFAULT_STORE_CONFIG,
  onNavigate,
  onToast,
  onOpenProductDetail,
  onOpenQrTag,
}: PosViewProps) {
  const isOwnerRole = effectiveUserRole(user) === 'Owner';
  const cfg = storeConfig;

  const [bill, setBill] = useState<CartLine[]>([]);
  const [billNo, setBillNo] = useState<string>(makeBillId);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [cashPaid, setCashPaid] = useState<string>('0');
  const [upiPaid, setUpiPaid] = useState<string>('0');
  const [cashTendered, setCashTendered] = useState<string>('');

  // Discounts, Coupons, Loyalty & Store Credit
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<PromoCoupon | null>(null);
  const [manualDiscount, setManualDiscount] = useState<string>('0');
  const [selectedCreditId, setSelectedCreditId] = useState<string>('');
  const [redeemLoyalty, setRedeemLoyalty] = useState(false);

  // Catalog UX
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCat, setActiveCat] = useState('All');
  const [density, setDensity] = useState<'card' | 'compact'>('card');
  const [showMargins, setShowMargins] = useState(false);
  const [showAllCatalog, setShowAllCatalog] = useState(false);
  const [clearConfirm, setClearConfirm] = useState(false);

  const [allProducts, setAllProducts] = useState<Product[]>([]);
  const [coupons, setCoupons] = useState<PromoCoupon[]>([]);
  const [returnsList, setReturnsList] = useState<ReturnRecord[]>([]);
  const [customers, setCustomers] = useState<CustomerProfile[]>([]);
  const [parkedBills, setParkedBills] = useState<ParkedBill[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [externalMatch, setExternalMatch] = useState<{
    barcodeEan: string;
    brand: string;
    name: string;
    shadeVariant: string;
  } | null>(null);

  const [scannerOpen, setScannerOpen] = useState(false);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [showParked, setShowParked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [waConnected, setWaConnected] = useState(false);
  const [autoSendWa, setAutoSendWa] = useState(false);
  const [waSendBusy, setWaSendBusy] = useState(false);
  const [waSentDirect, setWaSentDirect] = useState(false);

  const [lastBillResult, setLastBillResult] = useState<{
    billNo: string;
    date: string;
    time: string;
    customerName: string;
    customerPhone: string;
    lines: Array<{ name: string; qty: number; price: number; hsnCode?: string; gstRate?: number; gstAmount?: number }>;
    subtotal: number;
    discount: number;
    loyaltyDiscount?: number;
    creditNoteUsed?: string;
    couponCode: string;
    total: number;
    cash: number;
    upi: number;
    changeDue?: number;
    waLink: string;
    waText: string;
  } | null>(null);

  const [cardInputs, setCardInputs] = useState<Record<string, { qty: string; rate: string }>>({});

  // Quick Sale (Miscellaneous Non-Inventory) State
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickAmount, setQuickAmount] = useState('');
  const [quickCost, setQuickCost] = useState('');
  const [quickGstRate, setQuickGstRate] = useState('0');
  const [quickDesc, setQuickDesc] = useState('');
  const [quickPayMode, setQuickPayMode] = useState<'cash' | 'upi' | 'split'>('cash');
  const [quickCash, setQuickCash] = useState('0');
  const [quickUpi, setQuickUpi] = useState('0');
  const [quickCustName, setQuickCustName] = useState('');
  const [quickCustPhone, setQuickCustPhone] = useState('');
  const [quickSubmitting, setQuickSubmitting] = useState(false);

  // Real-time Cloudflare D1 subscriptions & WhatsApp connection check
  useEffect(() => {
    fetchWaStatus()
      .then((s) => setWaConnected(s.status === 'connected'))
      .catch(() => setWaConnected(false));
    setLoadingCatalog(true);
    const unsubProd = subscribeStoreCollection<Product>(
      'products',
      user,
      (rows) => {
        setAllProducts(rows.sort((a, b) => a.name.localeCompare(b.name)));
        setLoadingCatalog(false);
      },
      (err) => {
        setLoadingCatalog(false);
        onToast(err.message);
      }
    );
    const unsubCoupons = subscribeStoreCollection<PromoCoupon>('coupons', user, setCoupons);
    const unsubReturns = subscribeStoreCollection<ReturnRecord>('returns', user, setReturnsList);
    const unsubCust = subscribeStoreCollection<CustomerProfile>('customers', user, setCustomers);
    const unsubParked = subscribeStoreCollection<ParkedBill>('parkedBills', user, (rows) =>
      setParkedBills(rows.sort((a, b) => (b.time || '').localeCompare(a.time || '')))
    );
    return () => {
      unsubProd();
      unsubCoupons();
      unsubReturns();
      unsubCust();
      unsubParked();
    };
  }, [user, onToast]);

  // Customer auto-lookup on 10-digit WhatsApp number
  const matchedCustomer = useMemo(() => {
    const digits = customerPhone.replace(/\D/g, '');
    if (digits.length < 10) return null;
    const key = digits.slice(-10);
    return customers.find((c) => c.phone === key || c.id === key) || null;
  }, [customerPhone, customers]);

  useEffect(() => {
    if (matchedCustomer && !customerName.trim()) {
      setCustomerName(matchedCustomer.name);
    }
    if (!matchedCustomer) {
      setRedeemLoyalty(false);
    }
  }, [matchedCustomer, customerName]);

  const availableCredits = useMemo(() => {
    const cleanPhone = customerPhone.replace(/\D/g, '').slice(-10);
    return returnsList
      .filter((r) => r.refundMode === 'Store Credit' && !r.creditRedeemed && r.refundAmount > 0)
      .sort((a, b) => {
        const aMatch = cleanPhone && a.customerPhone.includes(cleanPhone) ? 1 : 0;
        const bMatch = cleanPhone && b.customerPhone.includes(cleanPhone) ? 1 : 0;
        return bMatch - aMatch;
      });
  }, [returnsList, customerPhone]);

  const selectedCredit = useMemo(
    () => availableCredits.find((c) => c.id === selectedCreditId) || null,
    [availableCredits, selectedCreditId]
  );

  const filteredCatalogAll = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allProducts.filter((i) => {
      if (activeCat !== 'All' && String(i.cat || '').toLowerCase() !== activeCat.toLowerCase()) {
        return false;
      }
      if (!q) return true;
      return [
        i.id,
        i.brand,
        i.name,
        i.shadeVariant,
        i.rackLocation,
        i.barcodeEan,
        i.cat,
      ].some((v) => String(v || '').toLowerCase().includes(q));
    });
  }, [allProducts, searchQuery, activeCat]);

  const catalog = useMemo(
    () => (showAllCatalog ? filteredCatalogAll : filteredCatalogAll.slice(0, 60)),
    [filteredCatalogAll, showAllCatalog]
  );

  const [customerPaidInput, setCustomerPaidInput] = useState<string>('');

  const costLookup = useMemo(
    () => Object.fromEntries(allProducts.map((p) => [p.id, Math.max(0, Number(p.purchasePrice) || 0)])),
    [allProducts]
  );

  const billSubtotal = useMemo(() => sum(bill, (l) => l.qty * l.price), [bill]);

  const minBuyFloorTotal = useMemo(
    () =>
      Number(
        sum(bill, (l) => Number(l.qty) * (costLookup[l.itemId] ?? 0)).toFixed(2)
      ),
    [bill, costLookup]
  );

  const couponDiscount = useMemo(() => {
    if (!appliedCoupon) return 0;
    if (billSubtotal < (appliedCoupon.minBill || 0)) return 0;
    if (appliedCoupon.type === 'percent') {
      return Number(((billSubtotal * appliedCoupon.value) / 100).toFixed(2));
    }
    return Math.min(billSubtotal, appliedCoupon.value);
  }, [appliedCoupon, billSubtotal]);

  const manualDiscountNum = Math.max(0, Number(manualDiscount) || 0);
  const afterPromoTotal = Math.max(0, billSubtotal - couponDiscount - manualDiscountNum);

  const ptValue = Math.max(0.1, Number(cfg.loyaltyPointValue) || 1);
  const maxRedeemablePts = matchedCustomer
    ? Math.min(matchedCustomer.points || 0, Math.floor(afterPromoTotal / ptValue))
    : 0;
  const loyaltyPointsUsed = redeemLoyalty ? maxRedeemablePts : 0;
  const loyaltyDiscountAmt = Number((loyaltyPointsUsed * ptValue).toFixed(2));

  const preCreditTotal = Math.max(0, afterPromoTotal - loyaltyDiscountAmt);
  const creditApplied = selectedCredit
    ? Math.min(preCreditTotal, Number(selectedCredit.refundAmount) || 0)
    : 0;
  const totalDiscount = Number(
    (couponDiscount + manualDiscountNum + loyaltyDiscountAmt + creditApplied).toFixed(2)
  );

  const gstSummary = useMemo(() => {
    if (!bill.length || billSubtotal <= 0) {
      return { totalGst: 0, exclusiveExtra: 0, lineGstMap: new Map<number, number>() };
    }
    const preTaxFactor = Math.max(
      0,
      (billSubtotal - couponDiscount - manualDiscountNum - loyaltyDiscountAmt) / billSubtotal
    );
    let totalGst = 0;
    let exclusiveExtra = 0;
    const lineGstMap = new Map<number, number>();
    bill.forEach((line, idx) => {
      const rate = Math.max(0, Number(line.gstRate) || 0);
      const incl = line.taxInclusive ?? cfg.taxInclusive;
      const lineBase = line.qty * line.price * preTaxFactor;
      const gst = computeLineGst(lineBase, rate, incl).gstAmount;
      lineGstMap.set(idx, gst);
      totalGst += gst;
      if (!incl) exclusiveExtra += gst;
    });
    return {
      totalGst: Number(totalGst.toFixed(2)),
      exclusiveExtra: Number(exclusiveExtra.toFixed(2)),
      lineGstMap,
    };
  }, [bill, billSubtotal, couponDiscount, manualDiscountNum, loyaltyDiscountAmt, cfg.taxInclusive]);

  const billTotal = Math.max(
    0,
    Number((billSubtotal - totalDiscount + gstSummary.exclusiveExtra).toFixed(2))
  );

  const belowBuyFloor = bill.length > 0 && billTotal < minBuyFloorTotal - 0.01;

  const lineDiscountMap = useMemo(() => {
    const map = new Map<number, { disc: number; net: number; minLine: number }>();
    if (!bill.length) return map;
    const floors = bill.map((l) => {
      const costEach = costLookup[l.itemId] ?? 0;
      const rawLine = Number((Number(l.qty) * Number(l.price)).toFixed(2));
      const minLine = Number((Number(l.qty) * costEach).toFixed(2));
      const headroom = Math.max(0, Number((rawLine - minLine).toFixed(2)));
      return { rawLine, minLine, headroom };
    });
    const totalHeadroom = Number(floors.reduce((acc, f) => acc + f.headroom, 0).toFixed(2));
    let remainingDisc = Math.min(totalDiscount, totalHeadroom);
    floors.forEach((f, idx) => {
      const disc =
        totalDiscount <= 0 || totalHeadroom <= 0
          ? 0
          : idx === floors.length - 1
          ? Math.min(f.headroom, Math.max(0, Number(remainingDisc.toFixed(2))))
          : Math.min(f.headroom, Number(((totalDiscount * f.headroom) / totalHeadroom).toFixed(2)));
      remainingDisc = Number((remainingDisc - disc).toFixed(2));
      map.set(idx, {
        disc,
        net: Math.max(f.minLine, Number((f.rawLine - disc).toFixed(2))),
        minLine: f.minLine,
      });
    });
    return map;
  }, [bill, costLookup, totalDiscount]);

  useEffect(() => {
    setCashPaid(String(billTotal));
    setUpiPaid('0');
    setCashTendered('');
  }, [billTotal]);

  const voice = useVoiceInput(
    useCallback(
      (txt) => {
        setSearchQuery(txt);
        onToast(`Voice: "${txt}"`);
      },
      [onToast]
    )
  );

  const addItemToCart = useCallback(
    (item: Product, qty = 1, customPrice: number | null = null) => {
      const q = Number(qty);
      if (!Number.isFinite(q) || q <= 0) {
        onToast('Enter a quantity greater than zero');
        return;
      }
      const price =
        customPrice !== null && !Number.isNaN(customPrice) && customPrice >= 0
          ? customPrice
          : Number(item.price) || 0;
      const minPrice = Math.max(0, Number(item.minPrice) || 0);
      if (price < minPrice - 0.009 && !isOwnerRole) {
        onToast(
          `Minimum selling price for ${item.name} is ${money(minPrice)}. Ask the owner for approval.`
        );
        return;
      }
      const stock =
        item.stock === null || item.stock === undefined ? NaN : Number(item.stock);

      setBill((prev) => {
        const already = prev
          .filter((x) => x.itemId === item.id)
          .reduce((n, x) => n + (Number(x.qty) || 0), 0);
        if (Number.isFinite(stock) && already + q > stock) {
          onToast(
            `Only ${Math.max(0, stock - already)} ${item.unit || 'units'} available for ${item.name}`
          );
          return prev;
        }
        const idx = prev.findIndex(
          (x) => x.itemId === item.id && Math.abs(x.price - price) < 0.01
        );
        playBeep(980, 0.09);
        onToast(`Added ${q} × ${item.name} (${money(price)})`);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = { ...next[idx], qty: next[idx].qty + q };
          return next;
        }
        return [
          ...prev,
          {
            itemId: item.id,
            id: item.id,
            name: item.name,
            cat: item.cat,
            unit: item.unit || 'pcs',
            qty: q,
            price,
            minPrice,
            stock: Number.isFinite(stock) ? stock : null,
            hsnCode: item.hsnCode || '',
            gstRate: Number(item.gstRate) || 0,
            taxInclusive: item.taxInclusive ?? cfg.taxInclusive,
          },
        ];
      });
      setClearConfirm(false);
    },
    [isOwnerRole, onToast, cfg.taxInclusive]
  );

  const handleScannedCode = useCallback(
    async (rawCode: string) => {
      const code = String(rawCode || '').trim();
      if (!code) return;
      const now = Date.now();
      if (code === lastScanRef.current.code && now - lastScanRef.current.at < 1600) return;
      lastScanRef.current = { code, at: now };

      setSearchQuery(code);
      const exact = allProducts.find(
        (x) =>
          String(x.id || '').trim().toLowerCase() === code.toLowerCase() ||
          String(x.barcodeEan || '').trim().toLowerCase() === code.toLowerCase()
      );
      if (exact) {
        addItemToCart(exact, 1, exact.price);
        setExternalMatch(null);
        return;
      }

      onToast(`Checking barcode details for ${code}…`);
      const ext = await lookupExternalBarcode(code);
      if (ext) {
        playBeep(740, 0.14);
        setExternalMatch(ext);
        return;
      }

      playBeep(320, 0.25);
      onToast(`No product found for code: ${code}`);
    },
    [allProducts, addItemToCart, onToast]
  );

  const stopCamera = useCallback(async () => {
    if (scannerRef.current) {
      try {
        await scannerRef.current.stop();
        scannerRef.current.clear();
      } catch {
        // Ignore stop errors
      }
      scannerRef.current = null;
    }
    setScannerOpen(false);
  }, []);

  useEffect(() => {
    return () => {
      if (scannerRef.current) {
        scannerRef.current.stop().catch(() => {});
      }
    };
  }, []);

  const toggleCamera = async () => {
    if (scannerOpen) {
      await stopCamera();
      return;
    }
    setScannerOpen(true);
    setTimeout(async () => {
      try {
        const scanner = new Html5Qrcode('posQrReader');
        scannerRef.current = scanner;
        await scanner.start(
          { facingMode: 'environment' },
          { fps: 12, qrbox: { width: 240, height: 150 } },
          (decoded) => handleScannedCode(decoded),
          () => {}
        );
      } catch {
        setScannerOpen(false);
        scannerRef.current = null;
        onToast('Camera unavailable. Use Photo Scan or type code.');
      }
    }, 60);
  };

  const handlePhotoScan = async (file?: File) => {
    if (!file) return;
    try {
      const scanner = new Html5Qrcode('posQrPhotoProbe');
      const dec = await scanner.scanFile(file, true);
      scanner.clear();
      handleScannedCode(dec);
    } catch {
      onToast('No QR or Barcode detected in photo.');
    }
  };

  const applyCouponCode = () => {
    const code = couponInput.trim().toUpperCase();
    if (!code) return;
    const today = localISODate();
    const match = coupons.find((c) => c.code.toUpperCase() === code);
    if (!match) return onToast(`Coupon ${code} not found`);
    if (!match.active) return onToast(`Coupon ${code} is currently paused`);
    if (match.expiry && match.expiry < today) return onToast(`Coupon ${code} has expired`);
    if (billSubtotal < (match.minBill || 0)) {
      return onToast(`Minimum bill ${money(match.minBill)} required for ${code}`);
    }
    setAppliedCoupon(match);
    setCouponInput('');
    onToast(`Offer ${match.code} applied`);
  };

  const cashNum = Number(cashPaid) || 0;
  const upiNum = Number(upiPaid) || 0;
  const balanceDiff = Number((billTotal - cashNum - upiNum).toFixed(2));
  const isBalanced = Math.abs(balanceDiff) < 0.01;
  const tenderedNum = Math.max(0, Number(cashTendered) || 0);
  const changeDue = cashNum > 0 && tenderedNum > cashNum ? Number((tenderedNum - cashNum).toFixed(2)) : 0;

  const holdCurrentBill = async () => {
    if (!bill.length) return;
    try {
      await saveParkedBillDb(user, {
        id: 'park_' + uid(),
        customerName: customerName.trim() || `Walk-in #${parkedBills.length + 1}`,
        customerPhone: customerPhone.trim(),
        time: new Date().toTimeString().slice(0, 5),
        items: bill,
      });
      setBill([]);
      setCustomerName('');
      setCustomerPhone('');
      setAppliedCoupon(null);
      setManualDiscount('0');
      setCustomerPaidInput('');
      setCustomerPaidInput('');
      setSelectedCreditId('');
      setRedeemLoyalty(false);
      onToast('Bill parked in Cloud Database (visible across counters)');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not park bill');
    }
  };

  const resumeParkedBill = async (target: ParkedBill) => {
    setBill(target.items || []);
    setCustomerName(target.customerName || '');
    setCustomerPhone(target.customerPhone || '');
    setShowParked(false);
    try {
      await deleteParkedBillDb(target.id);
    } catch {
      // Non-fatal if already deleted on another counter
    }
  };

  const completeSale = useCallback(async () => {
    const bNo = billNo.trim();
    if (!bNo) return onToast('Enter bill number');
    if (!bill.length) return onToast('Add at least one product to the bill');
    if (cashNum < 0 || upiNum < 0 || !Number.isFinite(cashNum) || !Number.isFinite(upiNum)) {
      return onToast('Cash and UPI amounts must be zero or more');
    }
    if (!isBalanced) {
      return onToast('Cash + UPI must exactly match the net bill total before checkout');
    }

    const stockTotals = new Map<string, { qty: number; stock: number | null; name: string }>();
    bill.forEach((l) => {
      const prior = stockTotals.get(l.itemId) || { qty: 0, stock: l.stock, name: l.name };
      prior.qty += Number(l.qty) || 0;
      if (l.stock !== null) prior.stock = l.stock;
      stockTotals.set(l.itemId, prior);
    });
    const stockIssue = [...stockTotals.values()].find((x) => x.stock !== null && x.qty > x.stock);
    if (stockIssue) {
      return onToast(
        `Insufficient stock for ${stockIssue.name}. Required: ${stockIssue.qty}; available: ${stockIssue.stock}`
      );
    }

    const belowFloor = bill.filter((l) => l.price < (l.minPrice || 0) - 0.009);
    if (belowFloor.length && !isOwnerRole) {
      return onToast('One or more prices are below minimum. Owner approval is required.');
    }
    if (belowBuyFloor) {
      return onToast(
        `Net bill (${money(billTotal)}) cannot go below total buy price (${money(minBuyFloorTotal)})`
      );
    }

    const salePayload: SalePayload = {
      billNo: bNo,
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim(),
      lines: bill.map((l, idx) => ({
        itemId: l.itemId,
        name: l.name,
        cat: l.cat || 'General',
        qty: l.qty,
        price: l.price,
        costEach: costLookup[l.itemId] ?? 0,
        hsnCode: l.hsnCode || '',
        gstRate: Number(l.gstRate) || 0,
        gstAmount: gstSummary.lineGstMap.get(idx) || 0,
      })),
      cash: cashNum,
      upi: upiNum,
      discount: totalDiscount,
      couponCode: appliedCoupon?.code || '',
      couponId: appliedCoupon?.id,
      creditNoteId: selectedCredit?.id,
      creditNoteNo: selectedCredit?.creditNoteNo,
      creditNoteAmount: creditApplied,
      loyaltyRedeemed: loyaltyPointsUsed,
      loyaltyDiscount: loyaltyDiscountAmt,
      loyaltyPointsPer100: Number(cfg.loyaltyEarnPer100) || 1,
    };

    setSubmitting(true);
    try {
      const saved = await completeSaleTransaction(user, salePayload);
      await stopCamera();
      playBeep(1320, 0.18);
      onToast(`Bill ${saved.billNo} saved to Cloudflare D1`);

      const waMessageText = formatPosReceiptMessage({
        store: cfg,
        billNo: saved.billNo,
        date: saved.date,
        customerName: salePayload.customerName,
        lines: salePayload.lines.map((l) => ({
          name: l.name,
          qty: l.qty,
          total: Number((l.qty * l.price).toFixed(2)),
        })),
        discount: totalDiscount,
        totalPaid: billTotal,
        cashPaid: cashNum,
        upiPaid: upiNum,
      });
      const waLink = buildWaMeUrl(salePayload.customerPhone, waMessageText);
      const hasValidPhone = cleanWhatsAppDigits(salePayload.customerPhone).length >= 10;

      setWaSentDirect(false);
      setLastBillResult({
        billNo: saved.billNo,
        date: saved.date,
        time: saved.time,
        customerName: salePayload.customerName,
        customerPhone: salePayload.customerPhone,
        lines: salePayload.lines.map((l) => ({
          name: l.name,
          qty: l.qty,
          price: l.price,
          hsnCode: l.hsnCode,
          gstRate: l.gstRate,
          gstAmount: l.gstAmount,
        })),
        subtotal: billSubtotal,
        discount: totalDiscount,
        loyaltyDiscount: loyaltyDiscountAmt,
        creditNoteUsed: selectedCredit?.creditNoteNo || '',
        couponCode: [appliedCoupon?.code, selectedCredit?.creditNoteNo].filter(Boolean).join(' + '),
        total: billTotal,
        cash: cashNum,
        upi: upiNum,
        changeDue: changeDue > 0 ? changeDue : undefined,
        waLink,
        waText: waMessageText,
      });

      if (autoSendWa && waConnected && hasValidPhone) {
        setWaSendBusy(true);
        sendWaDirectMessage({
          phone: salePayload.customerPhone,
          message: waMessageText,
          context: `POS Bill ${saved.billNo}`,
        })
          .then(() => {
            setWaSentDirect(true);
            onToast(`WhatsApp bill sent directly to ${salePayload.customerPhone}`);
          })
          .catch((err) => {
            onToast(err instanceof Error ? err.message : 'Direct WhatsApp bill send failed');
          })
          .finally(() => setWaSendBusy(false));
      }

      setBill([]);
      setCustomerName('');
      setCustomerPhone('');
      setAppliedCoupon(null);
      setManualDiscount('0');
      setCustomerPaidInput('');
      setCustomerPaidInput('');
      setSelectedCreditId('');
      setRedeemLoyalty(false);
      setCashTendered('');
      setBillNo(makeBillId());
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save sale');
    } finally {
      setSubmitting(false);
    }
  }, [
    billNo,
    bill,
    cashNum,
    upiNum,
    isBalanced,
    isOwnerRole,
    allProducts,
    customerName,
    customerPhone,
    gstSummary.lineGstMap,
    totalDiscount,
    appliedCoupon,
    selectedCredit,
    creditApplied,
    loyaltyPointsUsed,
    loyaltyDiscountAmt,
    cfg,
    user,
    stopCamera,
    onToast,
    billTotal,
    billSubtotal,
    changeDue,
    autoSendWa,
    waConnected,
  ]);

  // POS keyboard shortcuts: F2 focus search, F9 complete bill, Escape close overlays
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'F9') {
        if (bill.length > 0 && isBalanced && !submitting && !quickOpen) {
          e.preventDefault();
          completeSale();
        }
      } else if (e.key === 'Escape') {
        if (quickOpen && !quickSubmitting) setQuickOpen(false);
        if (showParked) setShowParked(false);
        if (scannerOpen) stopCamera();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bill.length, isBalanced, submitting, quickOpen, quickSubmitting, showParked, scannerOpen, completeSale, stopCamera]);

  const quickAmtNum = Math.max(0, Number(quickAmount) || 0);
  const quickCashVal =
    quickPayMode === 'cash'
      ? quickAmtNum
      : quickPayMode === 'upi'
        ? 0
        : Math.max(0, Number(quickCash) || 0);
  const quickUpiVal =
    quickPayMode === 'upi'
      ? quickAmtNum
      : quickPayMode === 'cash'
        ? 0
        : Math.max(0, Number(quickUpi) || 0);
  const quickSplitDiff = Number((quickAmtNum - quickCashVal - quickUpiVal).toFixed(2));

  const openQuickSale = () => {
    setQuickAmount('');
    setQuickCost('');
    setQuickGstRate('0');
    setQuickDesc('');
    setQuickPayMode('cash');
    setQuickCash('0');
    setQuickUpi('0');
    setQuickCustName('');
    setQuickCustPhone('');
    setQuickOpen(true);
  };

  const submitQuickSale = async () => {
    if (!Number.isFinite(quickAmtNum) || quickAmtNum <= 0) {
      return onToast('Enter a valid amount greater than zero');
    }
    if (Math.abs(quickSplitDiff) >= 0.01) {
      return onToast('Cash + UPI must match the Quick Sale amount');
    }
    const itemName = quickDesc.trim() || 'Miscellaneous Item';
    const gstRateNum = Math.max(0, Number(quickGstRate) || 0);
    const gstAmt = computeLineGst(quickAmtNum, gstRateNum, cfg.taxInclusive).gstAmount;
    setQuickSubmitting(true);
    try {
      const saved = await completeQuickMiscSaleDb(user, {
        amount: quickAmtNum,
        costAmount: Math.max(0, Number(quickCost) || 0),
        gstRate: gstRateNum,
        itemName,
        cash: quickCashVal,
        upi: quickUpiVal,
        customerName: quickCustName.trim(),
        customerPhone: quickCustPhone.trim(),
      });
      playBeep(1320, 0.18);
      onToast(`Quick Sale ${saved.billNo} logged as Miscellaneous (${money(saved.amount)})`);

      const waMessageText = formatPosReceiptMessage({
        store: cfg,
        billNo: saved.billNo,
        date: saved.date,
        customerName: quickCustName.trim(),
        lines: [
          {
            name: `${saved.itemName} (Misc)`,
            qty: 1,
            total: saved.amount,
          },
        ],
        totalPaid: saved.amount,
        cashPaid: quickCashVal,
        upiPaid: quickUpiVal,
      });
      const waLink = buildWaMeUrl(quickCustPhone, waMessageText);
      const hasValidPhone = cleanWhatsAppDigits(quickCustPhone).length >= 10;

      setWaSentDirect(false);
      setLastBillResult({
        billNo: saved.billNo,
        date: saved.date,
        time: saved.time,
        customerName: quickCustName.trim(),
        customerPhone: quickCustPhone.trim(),
        lines: [
          {
            name: `${saved.itemName} (Misc)`,
            qty: 1,
            price: saved.amount,
            gstRate: gstRateNum,
            gstAmount: gstAmt,
          },
        ],
        subtotal: saved.amount,
        discount: 0,
        couponCode: '',
        total: saved.amount,
        cash: quickCashVal,
        upi: quickUpiVal,
        waLink,
        waText: waMessageText,
      });

      if (autoSendWa && waConnected && hasValidPhone) {
        setWaSendBusy(true);
        sendWaDirectMessage({
          phone: quickCustPhone.trim(),
          message: waMessageText,
          context: `Quick Sale ${saved.billNo}`,
        })
          .then(() => {
            setWaSentDirect(true);
            onToast(`WhatsApp bill sent directly to ${quickCustPhone.trim()}`);
          })
          .catch((err) => {
            onToast(err instanceof Error ? err.message : 'Direct WhatsApp bill send failed');
          })
          .finally(() => setWaSendBusy(false));
      }

      setQuickOpen(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not log quick sale');
    } finally {
      setQuickSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div id="posQrPhotoProbe" className="hidden" />

      {lastBillResult && (
        <div className="rounded-lg border border-[var(--ok)] bg-emerald-50 dark:bg-emerald-950/30 p-3.5 text-xs text-[var(--ok)]">
          <div className="flex items-center justify-between">
            <strong className="text-sm font-bold">
              Bill {lastBillResult.billNo} Saved to Database
            </strong>
            <button
              type="button"
              onClick={() => setLastBillResult(null)}
              className="text-[var(--ink-muted)] hover:text-[var(--ink)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() =>
                printCustomerReceipt({
                  ...lastBillResult,
                  soldBy: user.name,
                  storeConfig: cfg,
                  format: 'thermal',
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 font-semibold text-white"
            >
              <Printer className="h-3.5 w-3.5" />
              Print 80mm Thermal
            </button>
            <button
              type="button"
              onClick={() =>
                printCustomerReceipt({
                  ...lastBillResult,
                  soldBy: user.name,
                  storeConfig: cfg,
                  format: 'a4',
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ok)] bg-[var(--surface)] px-3 py-1.5 font-semibold text-[var(--ink)]"
            >
              <Printer className="h-3.5 w-3.5" />
              Print A4 Bill
            </button>
            {cleanWhatsAppDigits(lastBillResult.customerPhone).length >= 10 && (
              <>
                <button
                  type="button"
                  disabled={waSendBusy || waSentDirect}
                  onClick={async () => {
                    if (!waConnected) {
                      onToast('WhatsApp Web not linked — ask Owner to connect in WhatsApp Web tab.');
                      return;
                    }
                    setWaSendBusy(true);
                    try {
                      await sendWaDirectMessage({
                        phone: lastBillResult.customerPhone,
                        message: lastBillResult.waText,
                        context: `POS Bill ${lastBillResult.billNo}`,
                      });
                      setWaSentDirect(true);
                      onToast(`Bill ${lastBillResult.billNo} sent directly via WhatsApp Web`);
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Direct WhatsApp send failed');
                    } finally {
                      setWaSendBusy(false);
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold text-white ${
                    waSentDirect
                      ? 'bg-emerald-700'
                      : waConnected
                        ? 'bg-emerald-600 hover:bg-emerald-700'
                        : 'bg-neutral-600'
                  } disabled:opacity-75`}
                >
                  <Send className="h-3.5 w-3.5" />
                  {waSendBusy
                    ? 'Sending Bill…'
                    : waSentDirect
                      ? 'Sent via WhatsApp Web'
                      : waConnected
                        ? 'Send Direct (WhatsApp Web)'
                        : 'WhatsApp Web Offline'}
                </button>
                {lastBillResult.waLink && (
                  <a
                    href={lastBillResult.waLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ok)] bg-[var(--surface)] px-3 py-1.5 font-semibold text-[var(--ink)]"
                  >
                    <MessageCircle className="h-3.5 w-3.5 text-emerald-600" />
                    Open wa.me Link
                  </a>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {showParked && (
        <div className="rounded-xl border border-[var(--gold)] bg-[var(--surface)] p-4">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--gold)]">
              Cloud Parked Bills (Shared Across Counters)
            </h3>
            <button
              type="button"
              onClick={() => setShowParked(false)}
              className="text-xs text-[var(--ink-muted)]"
            >
              Close
            </button>
          </div>
          {parkedBills.length === 0 ? (
            <div className="text-xs text-[var(--ink-muted)]">No parked bills right now.</div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {parkedBills.map((p) => (
                <div key={p.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                  <div>
                    <span className="font-bold">{p.customerName}</span> · {p.items.length} items ·{' '}
                    <span className="tabular-nums font-semibold">
                      {money(sum(p.items, (i) => i.qty * i.price))}
                    </span>
                    {p.createdBy ? (
                      <span className="ml-1.5 text-[11px] text-[var(--ink-muted)]">
                        by {p.createdBy} ({p.time})
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => resumeParkedBill(p)}
                      className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      Resume
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteParkedBillDb(p.id)}
                      aria-label="Discard parked bill"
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
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
        {/* Left: Product Catalog & Scanner */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                1. Tap or Scan Product
              </h2>
              <span className="text-[10px] text-[var(--ink-muted)]">
                Shortcuts: <kbd className="rounded border px-1">F2</kbd> search ·{' '}
                <kbd className="rounded border px-1">F9</kbd> complete bill
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {isOwnerRole && (
                <button
                  type="button"
                  onClick={() => setShowMargins((m) => !m)}
                  className={`inline-flex min-h-[30px] items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold ${
                    showMargins
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border)] text-[var(--ink-muted)]'
                  }`}
                >
                  <Eye className="h-3 w-3" />
                  {showMargins ? 'Hide Costs' : 'Show Costs'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setDensity((d) => (d === 'card' ? 'compact' : 'card'))}
                className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] font-semibold text-[var(--ink)] hover:border-[var(--accent)]"
              >
                {density === 'card' ? <List className="h-3 w-3" /> : <LayoutGrid className="h-3 w-3" />}
                {density === 'card' ? 'Compact' : 'Cards'}
              </button>
              <button
                type="button"
                onClick={() => setShowParked((v) => !v)}
                className="inline-flex min-h-[30px] items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] whitespace-nowrap"
              >
                <PauseCircle className="h-3.5 w-3.5" />
                Parked ({parkedBills.length})
              </button>
            </div>
          </div>

          <div className="mb-2.5 grid grid-cols-2 gap-2 sm:flex">
            <button
              type="button"
              onClick={toggleCamera}
              className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-white hover:bg-[var(--accent-dark)] whitespace-nowrap"
            >
              <Camera className="h-3.5 w-3.5" />
              {scannerOpen ? 'Stop Camera' : 'Scan QR / Barcode'}
            </button>
            {voice.supported && (
              <button
                type="button"
                onClick={voice.start}
                className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold whitespace-nowrap ${
                  voice.listening
                    ? 'border-[var(--bad)] bg-red-50 text-[var(--bad)] dark:bg-red-950/30'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink)]'
                }`}
              >
                <Mic className="h-3.5 w-3.5" />
                {voice.listening ? 'Listening…' : 'Voice'}
              </button>
            )}
            <button
              type="button"
              onClick={() => photoInputRef.current?.click()}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] whitespace-nowrap"
            >
              <ImageIcon className="h-3.5 w-3.5" />
              Photo Scan
            </button>
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                handlePhotoScan(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          {scannerOpen && (
            <div className="mb-3 rounded-xl border-2 border-[var(--accent)] bg-neutral-950 p-3 text-white">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-semibold text-pink-200">
                  Point camera at product QR or Barcode
                </span>
                <button
                  type="button"
                  onClick={stopCamera}
                  className="rounded border border-white/20 px-2 py-0.5 text-xs hover:bg-white/10"
                >
                  Close
                </button>
              </div>
              <div id="posQrReader" className="mx-auto max-w-sm overflow-hidden rounded-lg" />
            </div>
          )}

          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (searchQuery.trim()) handleScannedCode(searchQuery);
              }
            }}
            placeholder="Search name, brand, shade, or scan SKU / EAN… (F2)"
            className="w-full rounded-lg px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          />

          <div className="no-scrollbar mt-2.5 flex gap-1.5 overflow-x-auto pb-1">
            {['All', ...cats].map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setActiveCat(c)}
                className={`shrink-0 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  activeCat === c
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                {c}
              </button>
            ))}
          </div>

          <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
            <span>
              Showing {catalog.length} of {filteredCatalogAll.length} item(s)
            </span>
            {filteredCatalogAll.length > 60 && (
              <button
                type="button"
                onClick={() => setShowAllCatalog((s) => !s)}
                className="font-semibold text-[var(--accent)] hover:underline"
              >
                {showAllCatalog ? 'Show First 60' : `Show All (${filteredCatalogAll.length})`}
              </button>
            )}
          </div>

          <div className="mt-2.5 space-y-2">
            {externalMatch && (
              <div className="rounded-lg border border-[var(--gold)] bg-[var(--bg)] p-3.5">
                <div className="text-[11px] font-bold uppercase tracking-wide text-[var(--gold)]">
                  New Barcode Detected
                </div>
                <div className="mt-1 text-sm font-bold text-[var(--ink)]">{externalMatch.name}</div>
                <div className="text-xs text-[var(--ink-muted)]">
                  Brand: {externalMatch.brand || '—'} · Code:{' '}
                  <span className="font-data">{externalMatch.barcodeEan}</span>
                  {externalMatch.shadeVariant ? ` · ${externalMatch.shadeVariant}` : ''}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    LS.set('ladli_prefill_item', externalMatch);
                    onNavigate('items');
                  }}
                  className="mt-2.5 inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add to Stock &amp; Autofill
                </button>
              </div>
            )}

            {loadingCatalog && catalog.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--ink-muted)]">
                Loading live catalog…
              </div>
            ) : catalog.length === 0 && !externalMatch ? (
              <div className="py-8 text-center text-xs text-[var(--ink-muted)]">
                {allProducts.length === 0 ? (
                  <div className="space-y-2">
                    <p>Your store catalog is currently empty.</p>
                    <button
                      type="button"
                      onClick={() => onNavigate('items')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-bold text-white"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Add Products or Load Sample Data
                    </button>
                  </div>
                ) : (
                  'No matching products found.'
                )}
              </div>
            ) : density === 'compact' ? (
              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
                {catalog.map((item) => {
                  const lowStock = item.stock <= (item.alert || 2);
                  return (
                    <div
                      key={item.id}
                      onClick={() => addItemToCart(item, 1, item.price)}
                      className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs transition-colors hover:bg-[var(--bg)]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-bold text-[var(--ink)]">
                          {item.name}
                          {item.shadeVariant ? (
                            <span className="font-normal text-[var(--ink-muted)]">
                              {' '}
                              · {item.shadeVariant}
                            </span>
                          ) : null}
                        </div>
                        <div className="font-data text-[10px] text-[var(--ink-muted)]">
                          {item.id}
                          {item.brand ? ` · ${item.brand}` : ''}
                          {item.rackLocation ? ` · ${item.rackLocation}` : ''}
                          {isOwnerRole && showMargins ? ` · Cost ${money(item.purchasePrice)}` : ''}
                        </div>
                      </div>
                      <span
                        className={`tabular-nums shrink-0 text-[11px] font-bold ${
                          lowStock ? 'text-[var(--bad)]' : 'text-[var(--ok)]'
                        }`}
                      >
                        {item.stock} {item.unit || 'pcs'}
                      </span>
                      <b className="tabular-nums w-16 shrink-0 text-right font-bold text-[var(--accent)]">
                        {money(item.price)}
                      </b>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          addItemToCart(item, 1, item.price);
                        }}
                        className="inline-flex h-7 items-center gap-1 rounded bg-[var(--accent)] px-2 text-[11px] font-bold text-white"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              catalog.map((item) => {
                const inputs = cardInputs[item.id] || {
                  qty: '1',
                  rate: String(item.price),
                };
                const lowStock = item.stock <= (item.alert || 2);
                const canSeeCost = isOwnerRole && showMargins;
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 transition-colors hover:border-[var(--accent)]"
                  >
                    <div
                      className="flex cursor-pointer items-start gap-3"
                      onClick={() => addItemToCart(item, 1, item.price)}
                    >
                      {item.image ? (
                        <img
                          src={item.image}
                          alt={item.name}
                          referrerPolicy="no-referrer"
                          className="h-14 w-14 shrink-0 rounded-lg border border-[var(--border)] bg-[var(--bg)] object-cover"
                        />
                      ) : (
                        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--accent-soft)] text-sm font-bold text-[var(--accent)]">
                          {item.name.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <h3 className="text-sm font-bold text-[var(--ink)]">{item.name}</h3>
                          <span
                            className={`tabular-nums text-xs font-bold ${
                              lowStock ? 'text-[var(--bad)]' : 'text-[var(--ok)]'
                            }`}
                          >
                            {item.stock} {item.unit || 'pcs'}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs text-[var(--ink-muted)]">
                          {item.brand ? `${item.brand} · ` : ''}
                          {item.cat || 'General'} · <span className="font-data">{item.id}</span>
                          {item.shadeVariant ? ` · ${item.shadeVariant}` : ''}
                          {item.rackLocation ? ` · ${item.rackLocation}` : ''}
                        </div>
                        <div
                          className="mt-2 flex flex-wrap gap-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => onOpenProductDetail(item)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)]"
                          >
                            <Info className="h-3 w-3" />
                            Details
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenQrTag(item)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)]"
                          >
                            <Tag className="h-3 w-3" />
                            Label
                          </button>
                        </div>
                      </div>
                    </div>

                    <div
                      className={`mt-2.5 grid gap-2 rounded-lg bg-[var(--bg)] px-2.5 py-2 text-xs ${
                        canSeeCost ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'
                      }`}
                    >
                      {canSeeCost && (
                        <div>
                          <span className="block text-[10px] text-[var(--ink-muted)]">Cost</span>
                          <b className="tabular-nums">{money(item.purchasePrice)}</b>
                        </div>
                      )}
                      <div>
                        <span className="block text-[10px] text-[var(--ink-muted)]">Sale Price</span>
                        <b className="tabular-nums text-[var(--accent)]">{money(item.price)}</b>
                      </div>
                      <div>
                        <span className="block text-[10px] text-[var(--ink-muted)]">Min Sale</span>
                        <b className="tabular-nums text-[var(--warn)]">{money(item.minPrice)}</b>
                      </div>
                      <div>
                        <span className="block text-[10px] text-[var(--ink-muted)]">MRP</span>
                        <b className="tabular-nums">{money(item.mrp)}</b>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-dashed border-[var(--border)] pt-2.5">
                      <label className="flex items-center gap-1.5 text-xs text-[var(--ink-muted)]">
                        Qty
                        <input
                          type="number"
                          min="0.01"
                          step="any"
                          value={inputs.qty}
                          onChange={(e) =>
                            setCardInputs((prev) => ({
                              ...prev,
                              [item.id]: { ...inputs, qty: e.target.value },
                            }))
                          }
                          className="tabular-nums w-16 rounded-md px-2 py-1 text-xs font-semibold"
                        />
                      </label>
                      <label className="flex items-center gap-1.5 text-xs text-[var(--ink-muted)]">
                        Rate ₹
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={inputs.rate}
                          onChange={(e) =>
                            setCardInputs((prev) => ({
                              ...prev,
                              [item.id]: { ...inputs, rate: e.target.value },
                            }))
                          }
                          className="tabular-nums w-20 rounded-md px-2 py-1 text-xs font-bold text-[var(--accent)]"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          addItemToCart(item, Number(inputs.qty), parseFloat(inputs.rate))
                        }
                        className="ml-auto inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--accent-dark)] whitespace-nowrap"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Customer Bill, Promo, Loyalty, Credit & Payment */}
        <div
          id="pos-bill-panel"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:sticky lg:top-20 lg:col-span-5"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
              2. Customer Bill
            </h2>
            <div className="flex items-center gap-1.5">
              {bill.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={holdCurrentBill}
                    className="inline-flex min-h-[28px] items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-[11px] font-semibold text-[var(--ink)] hover:border-[var(--accent)]"
                  >
                    <PauseCircle className="h-3 w-3" />
                    Hold
                  </button>
                  {clearConfirm ? (
                    <button
                      type="button"
                      onClick={() => {
                        setBill([]);
                        setAppliedCoupon(null);
                        setManualDiscount('0');
      setCustomerPaidInput('');
                        setSelectedCreditId('');
                        setRedeemLoyalty(false);
                        setClearConfirm(false);
                      }}
                      className="inline-flex min-h-[28px] items-center gap-1 rounded-md bg-[var(--bad)] px-2 py-1 text-[11px] font-bold text-white"
                    >
                      Confirm Clear
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setClearConfirm(true)}
                      className="inline-flex min-h-[28px] items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-[11px] font-semibold text-[var(--bad)]"
                    >
                      <Trash2 className="h-3 w-3" />
                      Clear
                    </button>
                  )}
                </>
              )}
              <span className="tabular-nums text-xs font-semibold text-[var(--ink-muted)]">
                {bill.length} {bill.length === 1 ? 'item' : 'items'}
              </span>
            </div>
          </div>

          {bill.length === 0 ? (
            <p className="py-6 text-center text-xs text-[var(--ink-muted)]">
              Tap any product on the left to add it to the bill.
            </p>
          ) : (
            <div className="space-y-3">
              <div className="divide-y divide-[var(--border)]">
                {bill.map((line, idx) => (
                  <div key={`${line.itemId}-${idx}`} className="py-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="text-xs font-bold text-[var(--ink)]">{line.name}</span>
                        <span className="font-data ml-1.5 text-[11px] text-[var(--ink-muted)]">
                          ({line.id})
                        </span>
                        {(line.gstRate || 0) > 0 && (
                          <span className="ml-1.5 text-[10px] text-[var(--ink-muted)]">
                            GST {line.gstRate}%
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setBill((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-[var(--bad)] hover:opacity-80"
                        aria-label="Remove item"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <div className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--bg)]">
                          <button
                            type="button"
                            onClick={() =>
                              setBill((prev) =>
                                prev[idx].qty > 1
                                  ? prev.map((x, i) =>
                                      i === idx ? { ...x, qty: x.qty - 1 } : x
                                    )
                                  : prev.filter((_, i) => i !== idx)
                              )
                            }
                            className="flex h-8 w-8 items-center justify-center text-[var(--ink)]"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <span className="tabular-nums px-2 text-xs font-bold">{line.qty}</span>
                          <button
                            type="button"
                            onClick={() => {
                              const already = bill
                                .filter((x) => x.itemId === line.itemId)
                                .reduce((n, x) => n + (Number(x.qty) || 0), 0);
                              if (line.stock !== null && already + 1 > line.stock) {
                                onToast(
                                  `Only ${Math.max(0, line.stock - already)} units available for ${line.name}`
                                );
                                return;
                              }
                              setBill((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, qty: x.qty + 1 } : x))
                              );
                            }}
                            className="flex h-8 w-8 items-center justify-center text-[var(--ink)]"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>

                        <label className="flex items-center gap-1 text-[11px] text-[var(--ink-muted)]">
                          Rate ₹
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={line.price}
                            onChange={(e) => {
                              const val = parseFloat(e.target.value);
                              if (Number.isNaN(val) || val < 0) return;
                              if (!isOwnerRole && val < (line.minPrice || 0) - 0.009) {
                                onToast('Price is below approved minimum. Ask the owner.');
                                return;
                              }
                              setBill((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, price: val } : x))
                              );
                            }}
                            className="tabular-nums w-20 rounded-md px-2 py-1 text-xs font-bold text-[var(--accent)]"
                          />
                        </label>
                      </div>
                      <div className="text-right">
                        <b className="tabular-nums text-sm font-bold text-[var(--ink)]">
                          {money(lineDiscountMap.get(idx)?.net ?? line.qty * line.price)}
                        </b>
                        {(lineDiscountMap.get(idx)?.disc || 0) > 0 && (
                          <div className="tabular-nums text-[10px] font-semibold text-[var(--ok)]">
                            Disc -{money(lineDiscountMap.get(idx)?.disc || 0)}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Coupon, Manual Discount & Store Credit */}
              <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 text-xs">
                <div className="flex items-center gap-1.5">
                  <Ticket className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <input
                    value={couponInput}
                    onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                    placeholder="Promo code (e.g. BRIDAL10)"
                    className="font-data flex-1 rounded-md px-2 py-1.5 text-xs uppercase"
                  />
                  <button
                    type="button"
                    onClick={applyCouponCode}
                    className="rounded-md bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-semibold text-white"
                  >
                    Apply
                  </button>
                </div>

                {appliedCoupon && (
                  <div className="flex items-center justify-between rounded bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--accent)]">
                    <span>
                      {appliedCoupon.code} (
                      {appliedCoupon.type === 'percent'
                        ? `${appliedCoupon.value}%`
                        : money(appliedCoupon.value)}
                      )
                    </span>
                    <button type="button" onClick={() => setAppliedCoupon(null)} className="underline">
                      Remove
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div>
                    <label className="mb-0.5 block text-[10px] font-semibold text-[var(--ink-muted)]">
                      Customer Paid (₹)
                    </label>
                    <input
                      type="number"
                      min={minBuyFloorTotal}
                      step="1"
                      placeholder={String(billTotal)}
                      value={customerPaidInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setCustomerPaidInput(raw);
                        if (!raw.trim()) {
                          setManualDiscount('0');
                          return;
                        }
                        const paidVal = Number(raw);
                        if (!Number.isFinite(paidVal) || paidVal < 0) return;
                        const baseBeforeManual = Math.max(
                          0,
                          billSubtotal - couponDiscount - loyaltyDiscountAmt - creditApplied + gstSummary.exclusiveExtra
                        );
                        const neededDisc = Math.max(0, Number((baseBeforeManual - paidVal).toFixed(2)));
                        setManualDiscount(String(neededDisc));
                      }}
                      className="tabular-nums w-full rounded-md px-2 py-1 text-xs font-bold text-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[10px] font-semibold text-[var(--ink-muted)]">
                      Extra Discount (₹)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={manualDiscount}
                      onChange={(e) => {
                        setCustomerPaidInput('');
                        setManualDiscount(e.target.value);
                      }}
                      className="tabular-nums w-full rounded-md px-2 py-1 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[10px] font-semibold text-[var(--ink-muted)]">
                      Redeem Credit Note
                    </label>
                    <select
                      value={selectedCreditId}
                      onChange={(e) => setSelectedCreditId(e.target.value)}
                      className="w-full rounded-md px-2 py-1 text-xs"
                    >
                      <option value="">None ({availableCredits.length} active)</option>
                      {availableCredits.map((c) => {
                        const cleanPh = customerPhone.replace(/\D/g, '').slice(-10);
                        const match = Boolean(cleanPh && c.customerPhone.includes(cleanPh));
                        return (
                          <option key={c.id} value={c.id}>
                            {match ? '★ ' : ''}
                            {c.creditNoteNo} ({money(c.refundAmount)})
                            {c.customerName ? ` · ${c.customerName}` : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>
                {bill.length > 0 && (
                  <div className="flex items-center justify-between text-[10px] text-[var(--ink-muted)]">
                    <span>Min Buy Price Floor (all items):</span>
                    <b className={`tabular-nums ${belowBuyFloor ? 'text-[var(--bad)]' : ''}`}>
                      {money(minBuyFloorTotal)}
                    </b>
                  </div>
                )}
                {belowBuyFloor && (
                  <div className="rounded-md border border-[var(--bad)] bg-red-50 px-2 py-1.5 text-[11px] font-semibold text-[var(--bad)] dark:bg-red-950/30">
                    Total ({money(billTotal)}) cannot be less than total buy price ({money(minBuyFloorTotal)}).
                  </div>
                )}
              </div>

              {/* Customer Lookup & Loyalty Redemption */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                  <label className="mb-0.5 block text-[11px] font-semibold text-[var(--ink-muted)]">
                    Customer Name
                  </label>
                  <input
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="e.g. Priya Sharma"
                    className="w-full rounded-lg px-2.5 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-0.5 block text-[11px] font-semibold text-[var(--ink-muted)]">
                    Customer WhatsApp
                  </label>
                  <input
                    type="tel"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="10-digit mobile"
                    className="w-full rounded-lg px-2.5 py-2 text-xs"
                  />
                </div>
              </div>
              {waConnected && cleanWhatsAppDigits(customerPhone).length >= 10 && (
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300">
                  <span className="inline-flex items-center gap-1.5">
                    <MessageCircle className="h-3.5 w-3.5" />
                    Auto-send bill via WhatsApp Web after checkout
                  </span>
                  <input
                    type="checkbox"
                    checked={autoSendWa}
                    onChange={(e) => setAutoSendWa(e.target.checked)}
                  />
                </label>
              )}

              {matchedCustomer && (
                <div className="space-y-1.5 rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] p-2.5 text-[11px]">
                  <div className="flex items-center justify-between font-semibold text-[var(--accent)]">
                    <span className="inline-flex items-center gap-1">
                      <Heart className="h-3 w-3" />
                      {matchedCustomer.segment || 'Regular'} · {matchedCustomer.visits} visits
                    </span>
                    <span className="tabular-nums">{matchedCustomer.points} loyalty pts</span>
                  </div>
                  {maxRedeemablePts > 0 && (
                    <label className="flex cursor-pointer items-center justify-between gap-2 rounded bg-[var(--surface)] px-2 py-1.5 font-semibold text-[var(--ink)]">
                      <span className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={redeemLoyalty}
                          onChange={(e) => setRedeemLoyalty(e.target.checked)}
                        />
                        <Gift className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Redeem {maxRedeemablePts} pts
                      </span>
                      <span className="tabular-nums text-[var(--ok)]">
                        -{money(maxRedeemablePts * ptValue)}
                      </span>
                    </label>
                  )}
                </div>
              )}

              {/* Bill Totals */}
              <div className="space-y-1 border-t border-[var(--border)] pt-2.5 text-xs">
                <div className="flex justify-between text-[var(--ink-muted)]">
                  <span>Subtotal</span>
                  <span className="tabular-nums">{money(billSubtotal)}</span>
                </div>
                {totalDiscount > 0 && (
                  <div className="flex justify-between font-semibold text-[var(--ok)]">
                    <span>Discount / Loyalty / Credit</span>
                    <span className="tabular-nums">-{money(totalDiscount)}</span>
                  </div>
                )}
                {gstSummary.totalGst > 0 && (
                  <div className="flex justify-between text-[var(--ink-muted)]">
                    <span>GST ({cfg.taxInclusive ? 'Included' : 'Extra'})</span>
                    <span className="tabular-nums">
                      {cfg.taxInclusive ? '' : '+'}
                      {money(gstSummary.totalGst)}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between pt-1">
                  <span className="text-sm font-bold text-[var(--ink)]">Net Payable</span>
                  <span className="tabular-nums text-xl font-extrabold text-[var(--accent)]">
                    {money(billTotal)}
                  </span>
                </div>
              </div>

              <div>
                <label className="mb-0.5 block text-[11px] font-semibold text-[var(--ink-muted)]">
                  Bill Number (Auto or Manual)
                </label>
                <div className="flex gap-2">
                  <input
                    value={billNo}
                    onChange={(e) => setBillNo(e.target.value)}
                    className="font-data flex-1 rounded-lg px-2.5 py-2 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setBillNo(makeBillId())}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold hover:border-[var(--accent)] whitespace-nowrap"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                    New No
                  </button>
                </div>
              </div>

              {/* 1-Click Split Presets */}
              <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setCashPaid(String(billTotal));
                    setUpiPaid('0');
                  }}
                  className="rounded-md border border-[var(--border)] bg-[var(--bg)] py-1.5 font-semibold hover:border-[var(--accent)]"
                >
                  Full Cash
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCashPaid('0');
                    setUpiPaid(String(billTotal));
                  }}
                  className="rounded-md border border-[var(--border)] bg-[var(--bg)] py-1.5 font-semibold hover:border-[var(--accent)]"
                >
                  Full UPI
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const half = Number((billTotal / 2).toFixed(2));
                    const rem = Number((billTotal - half).toFixed(2));
                    setCashPaid(String(half));
                    setUpiPaid(String(rem));
                  }}
                  className="rounded-md border border-[var(--border)] bg-[var(--bg)] py-1.5 font-semibold hover:border-[var(--accent)]"
                >
                  50 / 50 Split
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-0.5 block text-[11px] font-semibold text-[var(--ink-muted)]">
                    Cash Paid (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={cashPaid}
                    onChange={(e) => setCashPaid(e.target.value)}
                    className="tabular-nums w-full rounded-lg px-2.5 py-2 text-xs font-semibold"
                  />
                </div>
                <div>
                  <label className="mb-0.5 block text-[11px] font-semibold text-[var(--ink-muted)]">
                    UPI Paid (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={upiPaid}
                    onChange={(e) => setUpiPaid(e.target.value)}
                    className="tabular-nums w-full rounded-lg px-2.5 py-2 text-xs font-semibold"
                  />
                </div>
              </div>

              {cashNum > 0 && (
                <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[var(--ink-muted)]">
                      Cash Given (Change Calc)
                    </span>
                    <div className="flex gap-1">
                      {[500, 1000, 2000].map((note) => (
                        <button
                          key={note}
                          type="button"
                          onClick={() => setCashTendered(String(note))}
                          className="tabular-nums rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-semibold hover:border-[var(--accent)]"
                        >
                          ₹{note}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <input
                      type="number"
                      min="0"
                      step="1"
                      placeholder="Cash given by customer"
                      value={cashTendered}
                      onChange={(e) => setCashTendered(e.target.value)}
                      className="tabular-nums flex-1 rounded-md px-2 py-1 text-xs"
                    />
                    {changeDue > 0 && (
                      <span className="tabular-nums font-bold text-[var(--ok)]">
                        Change: {money(changeDue)}
                      </span>
                    )}
                  </div>
                </div>
              )}

              <div
                className={`tabular-nums text-xs font-semibold ${
                  isBalanced ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                }`}
              >
                Balance check: {money(balanceDiff)} {isBalanced ? '(READY)' : ''}
              </div>

              <button
                type="button"
                disabled={submitting}
                onClick={completeSale}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-[var(--accent-dark)] disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                {submitting ? 'Completing Sale…' : 'Complete Sale & Bill (F9)'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Mobile Sticky Cart Bar */}
      {bill.length > 0 && (
        <div className="fixed inset-x-0 bottom-[52px] z-20 flex items-center justify-between border-t border-[var(--border)] bg-[var(--surface)]/95 px-4 py-2 shadow-lg backdrop-blur lg:hidden">
          <div className="text-xs">
            <span className="font-bold text-[var(--ink)]">{bill.length} item(s)</span> ·{' '}
            <b className="tabular-nums text-sm text-[var(--accent)]">{money(billTotal)}</b>
          </div>
          <button
            type="button"
            onClick={() =>
              document.getElementById('pos-bill-panel')?.scrollIntoView({ behavior: 'smooth' })
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-bold text-white"
          >
            <ShoppingBag className="h-3.5 w-3.5" />
            View Bill
          </button>
        </div>
      )}

      {/* Quick Sale Floating Action Button */}
      <button
        type="button"
        onClick={openQuickSale}
        aria-label="Quick Sale"
        className={`fixed right-4 z-30 inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-3 text-sm font-bold text-white shadow-lg ring-2 ring-white/80 transition-transform hover:scale-[1.02] hover:bg-[var(--accent-dark)] active:scale-[0.98] dark:ring-neutral-900 lg:bottom-6 lg:right-6 ${
          bill.length > 0 ? 'bottom-[108px]' : 'bottom-16'
        }`}
      >
        <Zap className="h-4 w-4" />
        Quick Sale
      </button>

      {/* Quick Sale Modal (Miscellaneous Non-Inventory Sale) */}
      {quickOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => !quickSubmitting && setQuickOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5 text-sm font-extrabold text-[var(--ink)]">
                  <Zap className="h-4 w-4 text-[var(--accent)]" />
                  Quick Sale · Miscellaneous
                </div>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  Enter a custom amount for non-inventory items or counter services.
                </p>
              </div>
              <button
                type="button"
                disabled={quickSubmitting}
                onClick={() => setQuickOpen(false)}
                className="rounded-lg p-1 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                aria-label="Close quick sale"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-bold text-[var(--ink)]">
                  Custom Amount (₹) *
                </label>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  autoFocus
                  value={quickAmount}
                  onChange={(e) => {
                    const val = e.target.value;
                    setQuickAmount(val);
                    if (quickPayMode === 'split') {
                      const n = Math.max(0, Number(val) || 0);
                      setQuickCash(String(n));
                      setQuickUpi('0');
                    }
                  }}
                  placeholder="0.00"
                  className="tabular-nums w-full rounded-xl px-3.5 py-2.5 text-lg font-extrabold text-[var(--accent)] outline-none focus:border-[var(--accent)]"
                />
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {[50, 100, 200, 500, 1000].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setQuickAmount(String(preset));
                        if (quickPayMode === 'split') {
                          setQuickCash(String(preset));
                          setQuickUpi('0');
                        }
                      }}
                      className="tabular-nums rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ink)] hover:border-[var(--accent)]"
                    >
                      +₹{preset}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Item / Service Note (Optional)
                </label>
                <input
                  value={quickDesc}
                  onChange={(e) => setQuickDesc(e.target.value)}
                  placeholder="e.g. Bangle Sizing, Gift Packing, Loose Clips"
                  className="w-full rounded-lg px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
                />
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {['Miscellaneous Item', 'Bangle Sizing / Repair', 'Gift Packing', 'Bridal Alteration'].map(
                    (presetNote) => (
                      <button
                        key={presetNote}
                        type="button"
                        onClick={() => setQuickDesc(presetNote)}
                        className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-muted)] hover:border-[var(--accent)] hover:text-[var(--ink)]"
                      >
                        {presetNote}
                      </button>
                    )
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
                    Cost / Material (₹ Opt.)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={quickCost}
                    onChange={(e) => setQuickCost(e.target.value)}
                    placeholder="0"
                    className="tabular-nums w-full rounded-lg px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
                    GST Slab %
                  </label>
                  <select
                    value={quickGstRate}
                    onChange={(e) => setQuickGstRate(e.target.value)}
                    className="w-full rounded-lg px-2.5 py-1.5 text-xs"
                  >
                    <option value="0">0% (Exempt)</option>
                    <option value="3">3% (Jewellery)</option>
                    <option value="5">5% (Apparel)</option>
                    <option value="12">12%</option>
                    <option value="18">18% (Cosmetics / Service)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Payment Method
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(['cash', 'upi', 'split'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        setQuickPayMode(mode);
                        if (mode === 'split') {
                          setQuickCash(String(quickAmtNum));
                          setQuickUpi('0');
                        }
                      }}
                      className={`rounded-lg border py-2 text-xs font-bold uppercase transition-colors ${
                        quickPayMode === mode
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink)]'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>

              {quickPayMode === 'split' && (
                <div className="grid grid-cols-2 gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
                  <div>
                    <label className="mb-0.5 block text-[10px] font-semibold text-[var(--ink-muted)]">
                      Cash (₹)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={quickCash}
                      onChange={(e) => setQuickCash(e.target.value)}
                      className="tabular-nums w-full rounded-md px-2 py-1.5 text-xs font-semibold"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[10px] font-semibold text-[var(--ink-muted)]">
                      UPI (₹)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={quickUpi}
                      onChange={(e) => setQuickUpi(e.target.value)}
                      className="tabular-nums w-full rounded-md px-2 py-1.5 text-xs font-semibold"
                    />
                  </div>
                  <div
                    className={`col-span-2 tabular-nums text-[11px] font-semibold ${
                      Math.abs(quickSplitDiff) < 0.01 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                    }`}
                  >
                    Remaining balance: {money(quickSplitDiff)}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <input
                  value={quickCustName}
                  onChange={(e) => setQuickCustName(e.target.value)}
                  placeholder="Customer name (opt.)"
                  className="w-full rounded-lg px-2.5 py-2 text-xs"
                />
                <input
                  type="tel"
                  value={quickCustPhone}
                  onChange={(e) => setQuickCustPhone(e.target.value)}
                  placeholder="WhatsApp mobile (opt.)"
                  className="w-full rounded-lg px-2.5 py-2 text-xs"
                />
              </div>

              <button
                type="button"
                disabled={quickSubmitting || quickAmtNum <= 0}
                onClick={submitQuickSale}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-[var(--accent-dark)] disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                {quickSubmitting
                  ? 'Logging Miscellaneous Sale…'
                  : `Log Misc Sale${quickAmtNum > 0 ? ` · ${money(quickAmtNum)}` : ''}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
