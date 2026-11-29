import type { Product, PromoCoupon, StoreConfig } from '../types/erp';

export const STORE_CONFIG = {
  name: 'Ladli Beauty',
  address:
    '405, Sector-11A, Avas Vikas, near Desh Deepak School And in fron of Manoj Chinese, Yojna, Sikandra, Agra, Uttar Pradesh 282007',
  instagram: 'https://www.instagram.com/ladlibeautyagra/',
  instagramHandle: '@ladlibeautyagra',
  mapsUrl: 'https://maps.app.goo.gl/XE7irW89hK64FV687',
  phone: '+91 89235 55265',
};

export const DEFAULT_STORE_CONFIG: StoreConfig = {
  name: STORE_CONFIG.name,
  tagline: 'Agra · Cosmetics, Jewellery & Bridal Studio',
  address: STORE_CONFIG.address,
  phone: STORE_CONFIG.phone,
  instagram: STORE_CONFIG.instagram,
  instagramHandle: STORE_CONFIG.instagramHandle,
  mapsUrl: STORE_CONFIG.mapsUrl,
  gstin: '',
  exchangeDays: 7,
  invoiceFooter:
    'Thank you for shopping at Ladli Beauty, Agra! Exchange within 7 days with original tag & bill.',
  taxInclusive: true,
  loyaltyEarnPer100: 1,
  loyaltyPointValue: 1,
  goldTierSpend: 15000,
  vipTierSpend: 50000,
};

export const DEFAULT_CATS = [
  'Bridal Sets',
  'Artificial Jewellery',
  'Bangles & Chura',
  'Hair Accessories',
  'Cosmetics',
  'Skincare',
  'Innerwear',
  'Festival Specials',
  'Daily Essentials',
];

export const DEFAULT_GST_BY_CAT: Record<string, { gstRate: number; hsnCode: string }> = {
  'Bridal Sets': { gstRate: 3, hsnCode: '7117' },
  'Artificial Jewellery': { gstRate: 3, hsnCode: '7117' },
  'Bangles & Chura': { gstRate: 3, hsnCode: '7117' },
  'Hair Accessories': { gstRate: 12, hsnCode: '9615' },
  Cosmetics: { gstRate: 18, hsnCode: '3304' },
  Skincare: { gstRate: 18, hsnCode: '3304' },
  Innerwear: { gstRate: 5, hsnCode: '6212' },
  'Festival Specials': { gstRate: 12, hsnCode: '9505' },
  'Daily Essentials': { gstRate: 12, hsnCode: '3307' },
  Miscellaneous: { gstRate: 0, hsnCode: '9999' },
};

export const DEFAULT_EX_TYPES = [
  'Rent',
  'Electricity',
  'Packaging',
  'Salaries',
  'Tea & Snacks',
  'Transport',
  'Display & Props',
];

export const DEFAULT_SUPPLIERS = [
  'Harshit Khandelwal (Delhi)',
  'Sadar Bazaar Wholesale',
  'Agra Bridal House',
];

export function computeLineGst(
  grossOrNetAmount: number,
  gstRate: number,
  taxInclusive = true
): { taxable: number; gstAmount: number; cgst: number; sgst: number; totalWithTax: number } {
  const amt = Math.max(0, Number(grossOrNetAmount) || 0);
  const rate = Math.max(0, Number(gstRate) || 0);
  if (rate <= 0 || amt <= 0) {
    return { taxable: amt, gstAmount: 0, cgst: 0, sgst: 0, totalWithTax: amt };
  }
  if (taxInclusive) {
    const taxable = Number(((amt * 100) / (100 + rate)).toFixed(2));
    const gstAmount = Number((amt - taxable).toFixed(2));
    const half = Number((gstAmount / 2).toFixed(2));
    return { taxable, gstAmount, cgst: half, sgst: Number((gstAmount - half).toFixed(2)), totalWithTax: amt };
  }
  const gstAmount = Number(((amt * rate) / 100).toFixed(2));
  const half = Number((gstAmount / 2).toFixed(2));
  return {
    taxable: amt,
    gstAmount,
    cgst: half,
    sgst: Number((gstAmount - half).toFixed(2)),
    totalWithTax: Number((amt + gstAmount).toFixed(2)),
  };
}

export function computeCustomerSegment(spent: number, cfg?: Partial<StoreConfig>): string {
  const s = Number(spent) || 0;
  const vip = Number(cfg?.vipTierSpend) || DEFAULT_STORE_CONFIG.vipTierSpend;
  const gold = Number(cfg?.goldTierSpend) || DEFAULT_STORE_CONFIG.goldTierSpend;
  if (s >= vip) return 'Bridal VIP';
  if (s >= gold) return 'Gold';
  return 'Regular';
}

// Local UI preferences only (theme, shelf sticky defaults, fallback cache)
export const LS = {
  get<T>(k: string, def: T): T {
    try {
      const v = localStorage.getItem(k);
      return v ? (JSON.parse(v) as T) : def;
    } catch {
      return def;
    }
  },
  set<T>(k: string, v: T): void {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      // Ignore storage quota errors
    }
  },
  remove(k: string): void {
    try {
      localStorage.removeItem(k);
    } catch {
      // Ignore
    }
  },
};

export const localISODate = (): string => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
};

export const localISOFromDate = (d: Date): string => {
  const x = new Date(d);
  x.setMinutes(x.getMinutes() - x.getTimezoneOffset());
  return x.toISOString().slice(0, 10);
};

export const money = (v: unknown): string =>
  '₹' + (Number(v) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

export const sum = <T>(arr: T[], fn: (x: T) => number): number =>
  arr.reduce((acc, x) => acc + (Number(fn(x)) || 0), 0);

export const uid = (): string =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const sanitizeId = (raw: string): string => {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]/g, '_');
  return (clean || uid()).slice(0, 120);
};

export const fmtDate = (d: string): string => {
  try {
    return new Date(d + 'T00:00:00').toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return d || '';
  }
};

export function playBeep(freq = 1046, duration = 0.11): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(0.14, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch {
    // Ignore audio errors
  }
}

export function downloadCsv(filename: string, rows: Array<Array<string | number>>): void {
  const csv = rows
    .map((row) => row.map((v) => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(','))
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const SAMPLE_PRODUCTS: Product[] = [
  {
    id: 'HK00101',
    brand: 'Padmavati Bridal',
    name: 'Kundan Bridal Choker Set',
    shadeVariant: 'Antique Gold · Ruby',
    materialSkinType: 'Brass · Kundan & Pearl',
    rackLocation: 'Bridal Wall A-1',
    barcodeEan: '890123400101',
    batchNo: 'LOT-26A',
    cat: 'Bridal Sets',
    unit: 'set',
    purchasePrice: 680,
    price: 1250,
    minPrice: 1050,
    mrp: 1599,
    stock: 8,
    alert: 2,
    vendor: 'Harshit Khandelwal (Delhi)',
    expiry: '',
    notes: 'Includes choker, jhumkas & maang tikka',
    image: '',
    labelCodeType: 'barcode',
  },
  {
    id: 'HK00102',
    brand: 'Zaveri Pearls',
    name: 'Golden Pearl Jhumka Earrings',
    shadeVariant: '22K Gold Tone · Medium',
    materialSkinType: 'Alloy · Faux Pearl',
    rackLocation: 'Rack B-3',
    barcodeEan: '890123400102',
    batchNo: 'LOT-26B',
    cat: 'Artificial Jewellery',
    unit: 'pair',
    purchasePrice: 120,
    price: 280,
    minPrice: 220,
    mrp: 350,
    stock: 24,
    alert: 5,
    vendor: 'Harshit Khandelwal (Delhi)',
    expiry: '',
    notes: 'Lightweight daily & festive wear',
    image: '',
    labelCodeType: 'barcode',
  },
  {
    id: 'SB00201',
    brand: 'Lakme',
    name: '9 to 5 Primer + Matte Lipstick',
    shadeVariant: 'Crimson Rose MR12 · 3.6g',
    materialSkinType: 'All Skin Types · Matte',
    rackLocation: 'Cosmetic Counter C-1',
    barcodeEan: '8901030712345',
    batchNo: 'B2608',
    cat: 'Cosmetics',
    unit: 'pcs',
    purchasePrice: 140,
    price: 299,
    minPrice: 250,
    mrp: 349,
    stock: 18,
    alert: 4,
    vendor: 'Sadar Bazaar Wholesale',
    expiry: '2027-06-15',
    notes: '12-hour smudge-proof finish',
    image: '',
    labelCodeType: 'barcode',
  },
  {
    id: 'SB00202',
    brand: 'Maybelline',
    name: 'Fit Me Matte + Poreless Foundation',
    shadeVariant: 'Warm Nude 128 · 30ml',
    materialSkinType: 'Normal to Oily Skin',
    rackLocation: 'Cosmetic Counter C-2',
    barcodeEan: '8901526101122',
    batchNo: 'M2604',
    cat: 'Cosmetics',
    unit: 'pcs',
    purchasePrice: 310,
    price: 599,
    minPrice: 500,
    mrp: 699,
    stock: 6,
    alert: 3,
    vendor: 'Sadar Bazaar Wholesale',
    expiry: '2027-02-20',
    notes: 'SPF 22 liquid foundation bottle',
    image: '',
    labelCodeType: 'barcode',
  },
  {
    id: 'AB00301',
    brand: 'Rajwadi Bangles',
    name: 'Rajasthani Bridal Chura Set',
    shadeVariant: 'Maroon & Gold · Size 2.6',
    materialSkinType: 'Seep & AD Stone',
    rackLocation: 'Bangle Stand D-1',
    barcodeEan: '890123400301',
    batchNo: 'CH-11',
    cat: 'Bangles & Chura',
    unit: 'set',
    purchasePrice: 450,
    price: 899,
    minPrice: 750,
    mrp: 1199,
    stock: 5,
    alert: 2,
    vendor: 'Agra Bridal House',
    expiry: '',
    notes: 'Full bridal arm set with hanging latkan',
    image: '',
    labelCodeType: 'qr',
  },
  {
    id: 'SB00203',
    brand: 'Mamaearth',
    name: 'Vitamin C Daily Glow Face Serum',
    shadeVariant: '30ml Dropper Bottle',
    materialSkinType: 'All Skin Types · Paraben Free',
    rackLocation: 'Skincare Shelf E-2',
    barcodeEan: '8906087771234',
    batchNo: 'ME-902',
    cat: 'Skincare',
    unit: 'pcs',
    purchasePrice: 190,
    price: 399,
    minPrice: 320,
    mrp: 499,
    stock: 2,
    alert: 3,
    vendor: 'Sadar Bazaar Wholesale',
    expiry: '2027-03-10',
    notes: 'With Vitamin C & Turmeric',
    image: '',
    labelCodeType: 'barcode',
  },
  {
    id: 'KC00401',
    brand: 'Karwa Special',
    name: 'Karwa Chauth Shringar Thali & Channi Set',
    shadeVariant: 'Red & Gold Velvet',
    materialSkinType: 'Brass & Velvet',
    rackLocation: 'Festive Table F-1',
    barcodeEan: '890123400401',
    batchNo: 'KC-26',
    cat: 'Festival Specials',
    unit: 'set',
    purchasePrice: 350,
    price: 699,
    minPrice: 580,
    mrp: 899,
    stock: 10,
    alert: 2,
    vendor: 'Agra Bridal House',
    expiry: '',
    notes: 'Includes decorated thali, sieve & sindoor dibbi',
    image: '',
    labelCodeType: 'qr',
  },
];

export const SAMPLE_COUPONS: Omit<PromoCoupon, 'usedCount'>[] = [
  {
    id: 'cp-bridal10',
    code: 'BRIDAL10',
    title: '10% Off Bridal & Shringar Orders',
    type: 'percent',
    value: 10,
    minBill: 1500,
    expiry: '',
    active: true,
  },
  {
    id: 'cp-ladli100',
    code: 'LADLI100',
    title: '₹100 Flat Festive Discount',
    type: 'flat',
    value: 100,
    minBill: 999,
    expiry: '',
    active: true,
  },
];
