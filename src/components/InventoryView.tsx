import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Printer,
  Mic,
  Info,
  Tag,
  AlertTriangle,
  Clock,
  Check,
  X,
  Edit3,
  ClipboardList,
  Sparkles,
  Trash2,
  Copy,
  Upload,
  Download,
} from 'lucide-react';
import type {
  LabelCodeType,
  Product,
  StoreConfig,
  SupplierRecord,
  TagQueueItem,
  UserSession,
} from '../types/erp';
import {
  DEFAULT_GST_BY_CAT,
  DEFAULT_STORE_CONFIG,
  DEFAULT_SUPPLIERS,
  LS,
  downloadCsv,
  money,
  playBeep,
  sum,
} from '../lib/storage';
import {
  addToTagQueueDb,
  bulkUpsertProductsDb,
  clearTagQueueDb,
  compressProductImage,
  createProductDb,
  deleteProductDb,
  effectiveUserRole,
  getNextSkuSuggestion,
  removeFromTagQueueDb,
  seedSampleStoreData,
  subscribeStoreCollection,
  updateProductDb,
  updateTagQueueCopiesDb,
} from '../lib/db';
import { downloadBulkLabelsPdf, printBulkLabels } from '../lib/print';
import { useVoiceInput } from '../lib/voice';

interface InventoryViewProps {
  user: UserSession;
  cats: string[];
  storeConfig?: StoreConfig;
  initialSearch?: string;
  onToast: (msg: string) => void;
  onOpenProductDetail: (item: Product) => void;
  onOpenQrTag: (item: Product) => void;
}

const POPULAR_BRANDS = [
  'Lakme',
  'Maybelline',
  'Swiss Beauty',
  'Mars',
  'Sugar',
  'Mamaearth',
  'Biotique',
  'Padmavati Bridal',
  'Zaveri',
];

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field.trim());
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  row.push(field.trim());
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

export function InventoryView({
  user,
  cats,
  storeConfig = DEFAULT_STORE_CONFIG,
  initialSearch = '',
  onToast,
  onOpenProductDetail,
  onOpenQrTag,
}: InventoryViewProps) {
  const isOwnerRole = effectiveUserRole(user) === 'Owner';

  const [subTab, setSubTab] = useState<'add' | 'labels' | 'reorder'>('add');
  const [items, setItems] = useState<Product[]>([]);
  const [supplierRecords, setSupplierRecords] = useState<SupplierRecord[]>([]);
  const [tagQueue, setTagQueue] = useState<TagQueueItem[]>([]);
  const [searchFilter, setSearchFilter] = useState(initialSearch);
  const [filterMode, setFilterMode] = useState<'all' | 'low' | 'expiring'>('all');
  const [seeding, setSeeding] = useState(false);

  // CSV Bulk Import Modal State
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [csvParsed, setCsvParsed] = useState<Array<Omit<Product, 'id'> & { id?: string }>>([]);
  const [csvImporting, setCsvImporting] = useState(false);
  const csvInputRef = useRef<HTMLInputElement | null>(null);

  // Edit product modal state (all fields)
  const [editingItem, setEditingItem] = useState<Product | null>(null);
  const [editDraft, setEditDraft] = useState<{
    name: string;
    brand: string;
    cat: string;
    unit: string;
    vendor: string;
    shadeVariant: string;
    materialSkinType: string;
    rackLocation: string;
    barcodeEan: string;
    batchNo: string;
    hsnCode: string;
    gstRate: string;
    taxInclusive: boolean;
    labelCodeType: LabelCodeType;
    purchasePrice: string;
    price: string;
    minPrice: string;
    mrp: string;
    stock: string;
    alert: string;
    expiry: string;
    notes: string;
    image: string;
  } | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);

  useEffect(() => {
    if (initialSearch) setSearchFilter(initialSearch);
  }, [initialSearch]);

  useEffect(() => {
    const unsubProd = subscribeStoreCollection<Product>('products', user, setItems, (err) =>
      onToast(err.message)
    );
    const unsubTags = subscribeStoreCollection<TagQueueItem>('tagQueue', user, setTagQueue);
    const unsubSup = subscribeStoreCollection<SupplierRecord>(
      'suppliers',
      user,
      setSupplierRecords
    );
    return () => {
      unsubProd();
      unsubTags();
      unsubSup();
    };
  }, [user, onToast]);

  const supplierOptions = useMemo(
    () => [...new Set([...DEFAULT_SUPPLIERS, ...supplierRecords.map((s) => s.name)])],
    [supplierRecords]
  );

  // Sticky shelf defaults
  const [stickyCtx, setStickyCtx] = useState<{ vendor: string; cat: string; rack: string }>(() =>
    LS.get('ladli_shelf_ctx', {
      vendor: DEFAULT_SUPPLIERS[0] || '',
      cat: 'Cosmetics',
      rack: '',
    })
  );

  // Form fields
  const prefill = useMemo(() => {
    const p = LS.get<{
      brand?: string;
      name?: string;
      shadeVariant?: string;
      barcodeEan?: string;
    } | null>('ladli_prefill_item', null);
    if (p) LS.set('ladli_prefill_item', null);
    return p;
  }, []);

  const [brand, setBrand] = useState(prefill?.brand || '');
  const [name, setName] = useState(prefill?.name || '');
  const [shadeVariant, setShadeVariant] = useState(prefill?.shadeVariant || '');
  const [materialSkinType, setMaterialSkinType] = useState('');
  const [qty, setQty] = useState('1');
  const [unit, setUnit] = useState('pcs');
  const [labelCodeType, setLabelCodeType] = useState<LabelCodeType>('barcode');
  const [mrp, setMrp] = useState('');
  const [cost, setCost] = useState('');
  const [salePrice, setSalePrice] = useState('');
  const [minPrice, setMinPrice] = useState('');
  const [hsnCode, setHsnCode] = useState('');
  const [gstRate, setGstRate] = useState<string>(() =>
    String(DEFAULT_GST_BY_CAT[stickyCtx.cat] ?? 18)
  );
  const [taxInclusive, setTaxInclusive] = useState<boolean>(storeConfig.taxInclusive);
  const [gstEditedManually, setGstEditedManually] = useState(false);
  const [expiry, setExpiry] = useState('');
  const [barcodeEan, setBarcodeEan] = useState(prefill?.barcodeEan || '');
  const [batchNo, setBatchNo] = useState('');
  const [notes, setNotes] = useState('');
  const [productImageData, setProductImageData] = useState('');
  const [saving, setSaving] = useState(false);
  const [lowMrpAcked, setLowMrpAcked] = useState(false);

  const brandVoice = useVoiceInput(useCallback((t) => setBrand(t), []));
  const nameVoice = useVoiceInput(useCallback((t) => setName(t), []));
  const catVoice = useVoiceInput(useCallback((t) => setSearchFilter(t), []));

  useEffect(() => {
    if (!gstEditedManually) {
      const def = DEFAULT_GST_BY_CAT[stickyCtx.cat];
      if (def !== undefined) setGstRate(String(def));
    }
  }, [stickyCtx.cat, gstEditedManually]);

  const handleImageUpload = async (file?: File, target: 'add' | 'edit' = 'add') => {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) {
      onToast('Choose a JPG, PNG or WEBP image.');
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      onToast('Please choose an image smaller than 12 MB.');
      return;
    }
    try {
      const compressed = await compressProductImage(file);
      if (target === 'add') setProductImageData(compressed);
      else setEditDraft((prev) => (prev ? { ...prev, image: compressed } : prev));
      onToast('Product image updated.');
    } catch (err) {
      if (target === 'add') setProductImageData('');
      onToast(err instanceof Error ? err.message : 'Could not load image.');
    }
  };

  const handleSaveProduct = async () => {
    const prodName = name.trim();
    if (!prodName) return onToast('Please enter Product Name');
    if (!stickyCtx.vendor) return onToast('Please select Bought From (Supplier)');
    LS.set('ladli_shelf_ctx', stickyCtx);

    const qtyNum = Number(qty);
    const costNum = Number(cost);
    const saleNum = Number(salePrice);
    const minNum = Number(minPrice || salePrice);
    const mrpNum = Number(mrp || salePrice);

    if (!Number.isFinite(qtyNum) || qtyNum <= 0)
      return onToast('Enter a quantity greater than zero');
    if (!Number.isFinite(costNum) || costNum <= 0)
      return onToast('Enter a valid bought price / cost');
    if (!Number.isFinite(saleNum) || saleNum <= 0)
      return onToast('Enter a valid selling price');
    if (!Number.isFinite(minNum) || minNum < 0 || minNum > saleNum)
      return onToast('Minimum selling price cannot be higher than selling price');
    if (Number.isFinite(mrpNum) && mrpNum < saleNum && !lowMrpAcked) {
      setLowMrpAcked(true);
      return onToast('Note: MRP is below selling price — click Save again to confirm.');
    }

    const eanClean = barcodeEan.trim();
    if (eanClean) {
      const duplicate = items.find(
        (x) =>
          String(x.barcodeEan || '').trim().toLowerCase() === eanClean.toLowerCase() ||
          String(x.id || '').trim().toLowerCase() === eanClean.toLowerCase()
      );
      if (duplicate) {
        return onToast(
          `This barcode is already assigned to SKU ${duplicate.id} (${duplicate.name}).`
        );
      }
    }

    const nextId = getNextSkuSuggestion(items);
    setSaving(true);
    try {
      const savedItem = await createProductDb(user, {
        id: nextId,
        brand: brand.trim(),
        name: prodName,
        shadeVariant: shadeVariant.trim(),
        materialSkinType: materialSkinType.trim(),
        rackLocation: stickyCtx.rack.trim(),
        barcodeEan: eanClean,
        batchNo: batchNo.trim(),
        hsnCode: hsnCode.trim(),
        gstRate: Math.max(0, Number(gstRate) || 0),
        taxInclusive,
        notes: notes.trim(),
        cat: stickyCtx.cat.trim() || 'Cosmetics',
        vendor: stickyCtx.vendor,
        stock: qtyNum,
        purchasePrice: costNum,
        price: saleNum,
        minPrice: minNum,
        mrp: mrpNum,
        unit: unit || 'pcs',
        alert: 3,
        expiry: expiry || '',
        image: productImageData,
        labelCodeType,
      });

      const tagCopies = Math.min(30, Math.max(1, Math.round(qtyNum)));
      await addToTagQueueDb(user, savedItem, tagCopies);
      playBeep(1180, 0.14);
      onToast(
        `Saved ${savedItem.name} (${savedItem.id}) · ${tagCopies} ${labelCodeType.toUpperCase()} labels queued`
      );

      setName('');
      setShadeVariant('');
      setMaterialSkinType('');
      setQty('1');
      setMrp('');
      setCost('');
      setSalePrice('');
      setMinPrice('');
      setHsnCode('');
      setGstEditedManually(false);
      setBarcodeEan('');
      setBatchNo('');
      setNotes('');
      setProductImageData('');
      setLowMrpAcked(false);
      setLabelCodeType('barcode');

      onOpenQrTag(savedItem);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save product');
    } finally {
      setSaving(false);
    }
  };

  const handleCloneVariant = (item: Product) => {
    setSubTab('add');
    setStickyCtx({
      vendor: item.vendor || DEFAULT_SUPPLIERS[0] || '',
      cat: item.cat || 'Cosmetics',
      rack: item.rackLocation || '',
    });
    setBrand(item.brand || '');
    setName(item.name);
    setShadeVariant('');
    setMaterialSkinType(item.materialSkinType || '');
    setUnit(item.unit || 'pcs');
    setLabelCodeType(item.labelCodeType === 'qr' ? 'qr' : 'barcode');
    setMrp(String(item.mrp || ''));
    setCost(String(item.purchasePrice || ''));
    setSalePrice(String(item.price || ''));
    setMinPrice(String(item.minPrice || ''));
    setHsnCode(item.hsnCode || '');
    setGstRate(String(item.gstRate ?? DEFAULT_GST_BY_CAT[item.cat] ?? 18));
    setTaxInclusive(item.taxInclusive ?? storeConfig.taxInclusive);
    setGstEditedManually(true);
    setQty('1');
    setBarcodeEan('');
    setBatchNo('');
    setExpiry(item.expiry || '');
    setNotes(item.notes || '');
    setProductImageData(item.image || '');
    onToast(`Cloned "${item.name}" — enter new Shade / Variant & Qty`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openEditModal = (item: Product) => {
    setEditingItem(item);
    setConfirmDeleteId(null);
    setEditDraft({
      name: item.name,
      brand: item.brand || '',
      cat: item.cat || 'Cosmetics',
      unit: item.unit || 'pcs',
      vendor: item.vendor || '',
      shadeVariant: item.shadeVariant || '',
      materialSkinType: item.materialSkinType || '',
      rackLocation: item.rackLocation || '',
      barcodeEan: item.barcodeEan || '',
      batchNo: item.batchNo || '',
      hsnCode: item.hsnCode || '',
      gstRate: String(item.gstRate ?? DEFAULT_GST_BY_CAT[item.cat] ?? 0),
      taxInclusive: item.taxInclusive ?? storeConfig.taxInclusive,
      labelCodeType: item.labelCodeType === 'qr' ? 'qr' : 'barcode',
      purchasePrice: String(item.purchasePrice || 0),
      price: String(item.price || 0),
      minPrice: String(item.minPrice || 0),
      mrp: String(item.mrp || 0),
      stock: String(item.stock || 0),
      alert: String(item.alert ?? 3),
      expiry: item.expiry || '',
      notes: item.notes || '',
      image: item.image || '',
    });
  };

  const handleSaveEdit = async () => {
    if (!editingItem || !editDraft) return;
    if (!editDraft.name.trim()) return onToast('Product name is required');
    const stockNum = Math.max(0, Number(editDraft.stock) || 0);
    const priceNum = Math.max(0, Number(editDraft.price) || 0);
    const minNum = Math.max(0, Number(editDraft.minPrice) || 0);
    if (minNum > priceNum) return onToast('Min price cannot exceed selling price');

    setEditSaving(true);
    try {
      await updateProductDb(user, editingItem.id, {
        name: editDraft.name.trim(),
        brand: editDraft.brand.trim(),
        cat: editDraft.cat.trim() || 'Cosmetics',
        unit: editDraft.unit || 'pcs',
        vendor: editDraft.vendor.trim(),
        shadeVariant: editDraft.shadeVariant.trim(),
        materialSkinType: editDraft.materialSkinType.trim(),
        rackLocation: editDraft.rackLocation.trim(),
        barcodeEan: editDraft.barcodeEan.trim(),
        batchNo: editDraft.batchNo.trim(),
        hsnCode: editDraft.hsnCode.trim(),
        gstRate: Math.max(0, Number(editDraft.gstRate) || 0),
        taxInclusive: editDraft.taxInclusive,
        labelCodeType: editDraft.labelCodeType,
        purchasePrice: Math.max(0, Number(editDraft.purchasePrice) || 0),
        price: priceNum,
        minPrice: minNum,
        mrp: Math.max(0, Number(editDraft.mrp) || 0),
        stock: stockNum,
        alert: Math.max(0, Number(editDraft.alert) || 0),
        expiry: editDraft.expiry,
        notes: editDraft.notes.trim(),
        image: editDraft.image,
      });
      onToast(`Updated ${editDraft.name}`);
      setEditingItem(null);
      setEditDraft(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setEditSaving(false);
    }
  };

  const handleExportCsv = () => {
    downloadCsv(`ladli-inventory-${new Date().toISOString().slice(0, 10)}.csv`, [
      [
        'id',
        'brand',
        'name',
        'cat',
        'shadeVariant',
        'materialSkinType',
        'rackLocation',
        'barcodeEan',
        'batchNo',
        'hsnCode',
        'gstRate',
        'taxInclusive',
        'unit',
        'purchasePrice',
        'price',
        'minPrice',
        'mrp',
        'stock',
        'alert',
        'vendor',
        'expiry',
        'labelCodeType',
        'notes',
      ],
      ...items.map((x) => [
        x.id,
        x.brand || '',
        x.name,
        x.cat,
        x.shadeVariant || '',
        x.materialSkinType || '',
        x.rackLocation || '',
        x.barcodeEan || '',
        x.batchNo || '',
        x.hsnCode || '',
        x.gstRate ?? 0,
        x.taxInclusive === false ? 'false' : 'true',
        x.unit || 'pcs',
        x.purchasePrice || 0,
        x.price || 0,
        x.minPrice || 0,
        x.mrp || 0,
        x.stock || 0,
        x.alert ?? 3,
        x.vendor || '',
        x.expiry || '',
        x.labelCodeType || 'barcode',
        x.notes || '',
      ]),
    ]);
    onToast(`Exported ${items.length} products to CSV`);
  };

  const handleCsvFileUpload = async (file?: File) => {
    if (!file) return;
    try {
      const text = await file.text();
      const matrix = parseCsvRows(text);
      if (matrix.length < 2) {
        onToast('CSV must contain a header row and at least one product row.');
        return;
      }
      const headers = matrix[0].map((h) => h.toLowerCase().trim());
      const idx = (key: string) => headers.indexOf(key.toLowerCase());
      const parsed: Array<Omit<Product, 'id'> & { id?: string }> = [];
      for (let r = 1; r < matrix.length; r++) {
        const cols = matrix[r];
        const get = (k: string) => {
          const i = idx(k);
          return i >= 0 ? cols[i] || '' : '';
        };
        const rowName = get('name');
        if (!rowName) continue;
        const priceVal = Math.max(0, Number(get('price')) || 0);
        const catVal = get('cat') || 'Cosmetics';
        parsed.push({
          id: get('id') || undefined,
          brand: get('brand'),
          name: rowName,
          cat: catVal,
          shadeVariant: get('shadeVariant'),
          materialSkinType: get('materialSkinType'),
          rackLocation: get('rackLocation'),
          barcodeEan: get('barcodeEan'),
          batchNo: get('batchNo'),
          hsnCode: get('hsnCode'),
          gstRate: Number(get('gstRate') || DEFAULT_GST_BY_CAT[catVal] || 0),
          taxInclusive: get('taxInclusive') === 'false' ? false : true,
          unit: get('unit') || 'pcs',
          purchasePrice: Math.max(0, Number(get('purchasePrice')) || 0),
          price: priceVal,
          minPrice: Math.max(0, Number(get('minPrice')) || priceVal),
          mrp: Math.max(0, Number(get('mrp')) || priceVal),
          stock: Math.max(0, Number(get('stock')) || 0),
          alert: Math.max(0, Number(get('alert')) || 3),
          vendor: get('vendor') || DEFAULT_SUPPLIERS[0] || '',
          expiry: get('expiry'),
          labelCodeType: get('labelCodeType') === 'qr' ? 'qr' : 'barcode',
          notes: get('notes'),
          image: '',
        });
      }
      if (!parsed.length) {
        onToast('No valid product rows found. Ensure a "name" column exists.');
        return;
      }
      setCsvParsed(parsed);
    } catch {
      onToast('Could not read CSV file.');
    }
  };

  const filteredProducts = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    const in60Days = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
    let list = items.filter(
      (i) =>
        !q ||
        [
          i.id,
          i.brand,
          i.name,
          i.shadeVariant,
          i.rackLocation,
          i.cat,
          i.vendor,
          i.barcodeEan,
        ].some((v) => String(v || '').toLowerCase().includes(q))
    );
    if (filterMode === 'low') list = list.filter((i) => i.stock <= (i.alert || 3));
    if (filterMode === 'expiring') list = list.filter((i) => i.expiry && i.expiry <= in60Days);
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }, [items, searchFilter, filterMode]);

  const lowStockByVendor = useMemo(() => {
    const lowItems = items.filter((i) => (Number(i.stock) || 0) <= (Number(i.alert) || 3));
    const grouped: Record<string, Product[]> = {};
    lowItems.forEach((p) => {
      const v = p.vendor || 'Unassigned Supplier';
      if (!grouped[v]) grouped[v] = [];
      grouped[v].push(p);
    });
    return {
      lowCount: lowItems.length,
      groups: Object.entries(grouped),
    };
  }, [items]);

  const totalQueuedLabels = sum(tagQueue, (x) => x.copies);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
            Products &amp; Inventory
          </h1>
          <p className="text-xs text-[var(--ink-muted)]">
            Cloud-synced catalogue, HSN/GST slabs, CSV bulk import, variant cloning &amp; labels.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setCsvParsed([]);
              setCsvModalOpen(true);
            }}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
          >
            <Upload className="h-3.5 w-3.5" />
            CSV Import
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <div className="inline-flex flex-wrap rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1">
            <button
              type="button"
              onClick={() => setSubTab('add')}
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                subTab === 'add'
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              Add Product
            </button>
            <button
              type="button"
              onClick={() => setSubTab('labels')}
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                subTab === 'labels'
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              <Printer className="h-3.5 w-3.5" />
              Labels ({totalQueuedLabels})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('reorder')}
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                subTab === 'reorder'
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              <ClipboardList className="h-3.5 w-3.5" />
              Reorder ({lowStockByVendor.lowCount})
            </button>
          </div>
        </div>
      </div>

      {items.length === 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] p-4">
          <div>
            <h2 className="text-sm font-bold text-[var(--accent)]">
              Ready to populate {storeConfig.name}&apos;s Cloud Catalogue?
            </h2>
            <p className="text-xs text-[var(--ink-muted)]">
              Load 7 starter cosmetics, jewellery &amp; chura SKUs, promo coupons, and wholesale suppliers in one click.
            </p>
          </div>
          <button
            type="button"
            disabled={seeding}
            onClick={async () => {
              setSeeding(true);
              try {
                await seedSampleStoreData(user);
                onToast('Sample store catalog, coupons & suppliers loaded into Cloudflare D1!');
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'Seed failed');
              } finally {
                setSeeding(false);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {seeding ? 'Loading Sample Store…' : 'Load Sample Store Data'}
          </button>
        </div>
      )}

      {subTab === 'add' && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-[var(--accent)]">
              Mobile Shelf-Walk Product Entry
            </h2>
            <span className="text-xs text-[var(--ink-muted)]">
              Auto-generates SKU + Barcode/QR label
            </span>
          </div>

          <div className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--accent-soft)] p-3">
            <div className="text-[11px] font-bold uppercase tracking-wide text-[var(--accent)]">
              Shelf Defaults (Kept for Next Product)
            </div>
            <p className="mb-2 mt-0.5 text-[11px] text-[var(--ink-muted)]">
              These stay filled after saving each item from the same shelf or supplier.
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
                  Bought From *
                </label>
                <select
                  value={stickyCtx.vendor}
                  onChange={(e) => setStickyCtx((s) => ({ ...s, vendor: e.target.value }))}
                  className="w-full rounded-lg px-2.5 py-2 text-xs"
                >
                  <option value="">Select supplier</option>
                  {supplierOptions.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
                  Category
                </label>
                <input
                  list="invCatDatalist"
                  value={stickyCtx.cat}
                  onChange={(e) => setStickyCtx((s) => ({ ...s, cat: e.target.value }))}
                  className="w-full rounded-lg px-2.5 py-2 text-xs"
                />
                <datalist id="invCatDatalist">
                  {cats.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
                  Rack / Shelf
                </label>
                <input
                  value={stickyCtx.rack}
                  onChange={(e) => setStickyCtx((s) => ({ ...s, rack: e.target.value }))}
                  placeholder="e.g. Rack A-2"
                  className="w-full rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Company / Brand Name
              </label>
              <div className="flex gap-2">
                <input
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                  placeholder="e.g. Lakme, Maybelline, Padmavati Bridal"
                  className="flex-1 rounded-lg px-3 py-2 text-xs"
                />
                {brandVoice.supported && (
                  <button
                    type="button"
                    onClick={brandVoice.start}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold"
                  >
                    <Mic className="h-3.5 w-3.5" />
                    Voice
                  </button>
                )}
              </div>
              <div className="no-scrollbar mt-1.5 flex gap-1.5 overflow-x-auto pb-1">
                {POPULAR_BRANDS.map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setBrand(b)}
                    className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-muted)] hover:border-[var(--accent)] hover:text-[var(--ink)] whitespace-nowrap"
                  >
                    {b}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Product Name / Design *
              </label>
              <div className="flex gap-2">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. 9 to 5 Matte Lipstick / Kundan Choker"
                  className="flex-1 rounded-lg px-3 py-2 text-xs"
                />
                {nameVoice.supported && (
                  <button
                    type="button"
                    onClick={nameVoice.start}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold"
                  >
                    <Mic className="h-3.5 w-3.5" />
                    Voice
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Shade / Color / Size / Weight
                </label>
                <input
                  value={shadeVariant}
                  onChange={(e) => setShadeVariant(e.target.value)}
                  placeholder="e.g. Crimson 04, 100ml, Size 2.6"
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Material / Skin Type / Finish
                </label>
                <input
                  value={materialSkinType}
                  onChange={(e) => setMaterialSkinType(e.target.value)}
                  placeholder="e.g. Brass & AD, All Skin Types"
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Quantity *
                </label>
                <input
                  type="number"
                  min="1"
                  step="any"
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Unit
                </label>
                <select
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                >
                  <option>pcs</option>
                  <option>pair</option>
                  <option>set</option>
                  <option>box</option>
                  <option>ml</option>
                  <option>g</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  HSN Code
                </label>
                <input
                  value={hsnCode}
                  onChange={(e) => setHsnCode(e.target.value)}
                  placeholder="e.g. 3304 / 7117"
                  className="font-data w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  GST % ({taxInclusive ? 'Incl.' : 'Excl.'})
                </label>
                <select
                  value={gstRate}
                  onChange={(e) => {
                    setGstRate(e.target.value);
                    setGstEditedManually(true);
                  }}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                >
                  <option value="0">0% Exempt</option>
                  <option value="3">3% Jewellery</option>
                  <option value="5">5% Apparel/Bangles</option>
                  <option value="12">12%</option>
                  <option value="18">18% Cosmetics</option>
                  <option value="28">28%</option>
                </select>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--ink-muted)]">
              <input
                type="checkbox"
                checked={taxInclusive}
                onChange={(e) => setTaxInclusive(e.target.checked)}
              />
              Selling price is GST Inclusive (recommended for retail MRP billing)
            </label>

            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="mb-2 text-xs font-bold text-[var(--ink)]">
                Choose product code type *
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 text-xs font-semibold">
                  <input
                    type="radio"
                    name="labelCodeType"
                    checked={labelCodeType === 'barcode'}
                    onChange={() => setLabelCodeType('barcode')}
                  />
                  Barcode (CODE128)
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 text-xs font-semibold">
                  <input
                    type="radio"
                    name="labelCodeType"
                    checked={labelCodeType === 'qr'}
                    onChange={() => setLabelCodeType('qr')}
                  />
                  QR Code
                </label>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  MRP (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={mrp}
                  onChange={(e) => {
                    setMrp(e.target.value);
                    setLowMrpAcked(false);
                    if (!salePrice && e.target.value) setSalePrice(e.target.value);
                  }}
                  placeholder="349"
                  className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Bought Cost (₹) *
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={cost}
                  onChange={(e) => {
                    setCost(e.target.value);
                    const c = Number(e.target.value) || 0;
                    if (c > 0 && !minPrice) setMinPrice(String(Math.round(c * 1.15)));
                  }}
                  placeholder="180"
                  className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Selling Price (₹) *
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={salePrice}
                  onChange={(e) => {
                    setSalePrice(e.target.value);
                    setLowMrpAcked(false);
                  }}
                  placeholder="299"
                  className="tabular-nums w-full rounded-lg px-3 py-2 text-xs font-bold text-[var(--accent)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Min Selling Price (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={minPrice}
                  onChange={(e) => setMinPrice(e.target.value)}
                  placeholder="250"
                  className="tabular-nums w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Expiry Date
                </label>
                <input
                  type="date"
                  value={expiry}
                  onChange={(e) => setExpiry(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Manufacturer Barcode / EAN
                </label>
                <input
                  value={barcodeEan}
                  onChange={(e) => setBarcodeEan(e.target.value)}
                  placeholder="Optional EAN"
                  className="font-data w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                  Batch No
                </label>
                <input
                  value={batchNo}
                  onChange={(e) => setBatchNo(e.target.value)}
                  placeholder="Optional"
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="flex items-center gap-3">
                <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface)]">
                  {productImageData ? (
                    <img
                      src={productImageData}
                      alt="Product preview"
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <span className="text-center text-[10px] text-[var(--ink-muted)]">
                      No image
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <label className="mb-1 block text-xs font-semibold text-[var(--ink)]">
                    Product Image (Optional)
                  </label>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => handleImageUpload(e.target.files?.[0], 'add')}
                    className="w-full rounded-lg p-1.5 text-xs"
                  />
                  {productImageData && (
                    <button
                      type="button"
                      onClick={() => setProductImageData('')}
                      className="mt-1.5 text-xs font-semibold text-[var(--bad)]"
                    >
                      Remove image
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                Notes
              </label>
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional details…"
                className="w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={handleSaveProduct}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              {saving ? 'Saving Product…' : 'Save Product, Generate Label & Next Item'}
            </button>
          </div>
        </div>
      )}

      {subTab === 'labels' && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-[var(--ink)]">Bulk Product Label Printing</h2>
            {tagQueue.length > 0 && (
              <button
                type="button"
                onClick={() => clearTagQueueDb(tagQueue)}
                className="rounded-md border border-[var(--border)] px-2.5 py-1 text-xs font-semibold text-[var(--bad)]"
              >
                Clear Queue
              </button>
            )}
          </div>
          <p className="mb-3 text-xs text-[var(--ink-muted)]">
            Each product appears as one heading, followed by the requested number of cuttable codes.
          </p>

          {tagQueue.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--ink-muted)]">
              No products in the print queue. Save a product or click Tag on any catalogue item below.
            </div>
          ) : (
            <>
              <div className="divide-y divide-[var(--border)]">
                {tagQueue.map((q) => (
                  <div
                    key={q.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-bold text-[var(--ink)]">
                        {q.brand ? `${q.brand} · ` : ''}
                        {q.name}
                      </div>
                      <div className="font-data text-[11px] text-[var(--ink-muted)]">
                        {q.id} · {(q.codeType || 'barcode').toUpperCase()}
                        {q.shadeVariant ? ` · ${q.shadeVariant}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="flex items-center gap-1.5 text-xs text-[var(--ink-muted)]">
                        Labels
                        <input
                          type="number"
                          min="1"
                          max="1000"
                          value={q.copies}
                          onChange={(e) => {
                            const val = Math.max(1, Math.min(1000, Number(e.target.value) || 1));
                            updateTagQueueCopiesDb(q.id, val);
                          }}
                          className="tabular-nums w-16 rounded-md px-2 py-1 text-xs font-semibold"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => removeFromTagQueueDb(q.id)}
                        className="rounded-md border border-[var(--border)] p-1.5 text-[var(--bad)]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
                <button
                  type="button"
                  disabled={pdfBusy}
                  onClick={async () => {
                    setPdfBusy(true);
                    try {
                      const file = await downloadBulkLabelsPdf(tagQueue);
                      onToast(`A4 PDF saved: ${file}`);
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Failed to create A4 PDF');
                    } finally {
                      setPdfBusy(false);
                    }
                  }}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-60"
                >
                  <Download className="h-4 w-4" />
                  {pdfBusy ? 'Building PDF…' : `Save A4 as PDF (${totalQueuedLabels})`}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await printBulkLabels(tagQueue, false);
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Unable to start A4 print');
                    }
                  }}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-[var(--accent)] bg-[var(--surface)] px-4 py-2 text-xs font-bold text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                >
                  <Printer className="h-4 w-4" />
                  Direct Print A4 Sheet
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await printBulkLabels(tagQueue, true);
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Unable to start thermal print');
                    }
                  }}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] px-4 py-2 text-xs font-bold text-[var(--ink)] hover:border-[var(--accent)]"
                >
                  <Tag className="h-4 w-4" />
                  Thermal Labels (50×35mm)
                </button>
              </div>
              <p className="mt-2 text-[11px] text-[var(--ink-muted)]">
                Tip: Use <b>Save A4 as PDF</b> for instant download on any device, or <b>Direct Print A4 Sheet</b> for your printer / browser print dialog.
              </p>
            </>
          )}
        </div>
      )}

      {subTab === 'reorder' && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <h2 className="mb-1 text-sm font-bold text-[var(--ink)]">
            Supplier Reorder Sheet ({lowStockByVendor.lowCount} Low/Out SKUs)
          </h2>
          <p className="mb-3 text-xs text-[var(--ink-muted)]">
            Products at or below reorder alert level, grouped by wholesale supplier for fast WhatsApp restocking.
          </p>
          {lowStockByVendor.groups.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--ink-muted)]">
              All products are above their reorder alert levels.
            </div>
          ) : (
            <div className="space-y-4">
              {lowStockByVendor.groups.map(([vendor, prods]) => {
                const msg = encodeURIComponent(
                  `Namaste ${vendor},\nReorder request from *${storeConfig.name}*:\n` +
                    prods.map((p) => `• ${p.name} (${p.id}) - Current stock: ${p.stock}`).join('\n')
                );
                return (
                  <div
                    key={vendor}
                    className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3.5"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <b className="text-xs text-[var(--ink)]">
                        {vendor} ({prods.length} SKUs)
                      </b>
                      <a
                        href={`https://api.whatsapp.com/send?text=${msg}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded-md bg-[#25d366] px-2.5 py-1 text-[11px] font-bold text-neutral-950"
                      >
                        Share Order on WhatsApp
                      </a>
                    </div>
                    <div className="divide-y divide-[var(--border)] text-xs">
                      {prods.map((p) => (
                        <div key={p.id} className="flex items-center justify-between py-2">
                          <div>
                            <span className="font-semibold">{p.name}</span>{' '}
                            <span className="font-data text-[11px] text-[var(--ink-muted)]">
                              ({p.id})
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="tabular-nums font-bold text-[var(--bad)]">
                              {p.stock} / min {p.alert}
                            </span>
                            <button
                              type="button"
                              onClick={() => openEditModal(p)}
                              className="rounded border border-[var(--border)] px-2 py-0.5 text-[11px] font-semibold"
                            >
                              Restock
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Catalogue List */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
            Shop Catalogue ({filteredProducts.length})
          </h2>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setFilterMode((m) => (m === 'expiring' ? 'all' : 'expiring'))}
              className={`inline-flex min-h-[30px] items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold ${
                filterMode === 'expiring'
                  ? 'border-[var(--warn)] bg-amber-50 text-[var(--warn)] dark:bg-amber-950/30'
                  : 'border-[var(--border)] text-[var(--warn)]'
              }`}
            >
              <Clock className="h-3 w-3" />
              Expiring
            </button>
            <button
              type="button"
              onClick={() => setFilterMode((m) => (m === 'low' ? 'all' : 'low'))}
              className={`inline-flex min-h-[30px] items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold ${
                filterMode === 'low'
                  ? 'border-[var(--bad)] bg-red-50 text-[var(--bad)] dark:bg-red-950/30'
                  : 'border-[var(--border)] text-[var(--bad)]'
              }`}
            >
              <AlertTriangle className="h-3 w-3" />
              Low Stock
            </button>
          </div>
        </div>

        <div className="mb-3 flex gap-2">
          <input
            type="search"
            value={searchFilter}
            onChange={(e) => setSearchFilter(e.target.value)}
            placeholder="Search brand, name, shade, rack, SKU, or supplier…"
            className="flex-1 rounded-lg px-3 py-2 text-xs"
          />
          {catVoice.supported && (
            <button
              type="button"
              onClick={catVoice.start}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold"
            >
              <Mic className="h-3.5 w-3.5" />
              Voice
            </button>
          )}
        </div>

        <div className="divide-y divide-[var(--border)]">
          {filteredProducts.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--ink-muted)]">
              No products match this filter.
            </div>
          ) : (
            filteredProducts.map((item) => {
              const isLow = item.stock <= (item.alert || 3);
              return (
                <div key={item.id} className="flex flex-wrap items-center gap-3 py-2.5">
                  {item.image ? (
                    <img
                      src={item.image}
                      alt={item.name}
                      referrerPolicy="no-referrer"
                      className="h-11 w-11 shrink-0 rounded-lg border border-[var(--border)] object-cover"
                    />
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-bold text-[var(--ink)]">
                      {item.brand ? `${item.brand} · ` : ''}
                      {item.name}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                      <span className="font-data">{item.id}</span> · {item.cat}
                      {item.shadeVariant ? ` · ${item.shadeVariant}` : ''}
                      {item.rackLocation ? ` · ${item.rackLocation}` : ''} · Sale{' '}
                      <b className="tabular-nums text-[var(--accent)]">{money(item.price)}</b>
                      {(item.gstRate || 0) > 0 ? ` · GST ${item.gstRate}%` : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={`tabular-nums rounded px-2 py-0.5 text-xs font-bold ${
                        isLow
                          ? 'bg-red-50 text-[var(--bad)] dark:bg-red-950/40'
                          : 'bg-emerald-50 text-[var(--ok)] dark:bg-emerald-950/40'
                      }`}
                    >
                      {item.stock}
                    </span>
                    <button
                      type="button"
                      title="Clone Variant / Shade"
                      onClick={() => handleCloneVariant(item)}
                      aria-label="Clone Variant"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border)] text-[var(--ink-muted)] hover:border-[var(--accent)] hover:text-[var(--ink)]"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(item)}
                      aria-label="Edit Product"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border)] text-[var(--ink-muted)] hover:border-[var(--accent)] hover:text-[var(--ink)]"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenProductDetail(item)}
                      aria-label="Details"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border)] text-[var(--ink-muted)] hover:text-[var(--ink)]"
                    >
                      <Info className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenQrTag(item)}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-[var(--border)] px-2 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)]"
                    >
                      <Tag className="h-3 w-3" />
                      Tag
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Bulk CSV Import Modal */}
      {csvModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => !csvImporting && setCsvModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink)]">Bulk CSV Product Import</h3>
                <p className="text-[11px] text-[var(--ink-muted)]">
                  Create new SKUs or update existing SKU stock/prices by matching column &quot;id&quot;.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCsvModalOpen(false)}
                className="rounded-lg border border-[var(--border)] p-1.5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <button
                type="button"
                onClick={() =>
                  downloadCsv('ladli-product-template.csv', [
                    [
                      'id',
                      'brand',
                      'name',
                      'cat',
                      'shadeVariant',
                      'materialSkinType',
                      'rackLocation',
                      'barcodeEan',
                      'batchNo',
                      'hsnCode',
                      'gstRate',
                      'taxInclusive',
                      'unit',
                      'purchasePrice',
                      'price',
                      'minPrice',
                      'mrp',
                      'stock',
                      'alert',
                      'vendor',
                      'expiry',
                      'labelCodeType',
                      'notes',
                    ],
                    [
                      '',
                      'Lakme',
                      '9 to 5 Primer Matte Lipstick',
                      'Cosmetics',
                      'Rosy Sunday',
                      'All Skin',
                      'Rack A-1',
                      '',
                      '',
                      '3304',
                      '18',
                      'true',
                      'pcs',
                      '280',
                      '450',
                      '410',
                      '550',
                      '12',
                      '3',
                      'Agra Cosmetic Distributors',
                      '2028-06-30',
                      'barcode',
                      '',
                    ],
                  ])
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 font-semibold hover:border-[var(--accent)]"
              >
                <Download className="h-3.5 w-3.5" />
                Download Sample CSV Template
              </button>

              <div>
                <input
                  ref={csvInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => handleCsvFileUpload(e.target.files?.[0])}
                  className="w-full rounded-lg border border-[var(--border)] p-2 text-xs"
                />
              </div>

              {csvParsed.length > 0 && (
                <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                  <div className="mb-1.5 font-bold text-[var(--ok)]">
                    Ready to import {csvParsed.length} product(s):
                  </div>
                  <div className="max-h-36 space-y-1 overflow-y-auto text-[11px] text-[var(--ink-muted)]">
                    {csvParsed.slice(0, 10).map((r, i) => (
                      <div key={i} className="truncate">
                        {r.id ? `[Update ${r.id}] ` : '[New SKU] '}
                        <b className="text-[var(--ink)]">{r.name}</b> · Stock {r.stock} ·{' '}
                        {money(r.price)}
                      </div>
                    ))}
                    {csvParsed.length > 10 && <div>…and {csvParsed.length - 10} more</div>}
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={csvImporting || csvParsed.length === 0}
                onClick={async () => {
                  setCsvImporting(true);
                  try {
                    const existingIds = new Set(items.map((x) => x.id));
                    const res = await bulkUpsertProductsDb(user, csvParsed, existingIds);
                    onToast(
                      `CSV Import done: ${res.created} created, ${res.updated} updated`
                    );
                    setCsvModalOpen(false);
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Import failed');
                  } finally {
                    setCsvImporting(false);
                  }
                }}
                className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 font-bold text-white disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                {csvImporting ? 'Importing…' : `Import ${csvParsed.length} Product(s) to Cloudflare D1`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-Field Edit Product & Stock Modal */}
      {editingItem && editDraft && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto"
          onClick={() => setEditingItem(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink)]">Edit SKU {editingItem.id}</h3>
                <p className="text-[11px] text-[var(--ink-muted)]">
                  Edit product identity, HSN/GST, pricing, stock, image &amp; rack
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="rounded-lg border border-[var(--border)] p-1.5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="col-span-2">
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">Name *</label>
                <input
                  value={editDraft.name}
                  onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })}
                  className="w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">Brand</label>
                <input
                  value={editDraft.brand}
                  onChange={(e) => setEditDraft({ ...editDraft, brand: e.target.value })}
                  className="w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">Category</label>
                <input
                  list="invCatDatalist"
                  value={editDraft.cat}
                  onChange={(e) => setEditDraft({ ...editDraft, cat: e.target.value })}
                  className="w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">
                  Shade / Variant
                </label>
                <input
                  value={editDraft.shadeVariant}
                  onChange={(e) => setEditDraft({ ...editDraft, shadeVariant: e.target.value })}
                  className="w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">
                  Material / Finish
                </label>
                <input
                  value={editDraft.materialSkinType}
                  onChange={(e) =>
                    setEditDraft({ ...editDraft, materialSkinType: e.target.value })
                  }
                  className="w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">Supplier</label>
                <select
                  value={editDraft.vendor}
                  onChange={(e) => setEditDraft({ ...editDraft, vendor: e.target.value })}
                  className="w-full rounded-lg px-2.5 py-1.5"
                >
                  <option value="">Select supplier</option>
                  {supplierOptions.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">Rack</label>
                <input
                  value={editDraft.rackLocation}
                  onChange={(e) => setEditDraft({ ...editDraft, rackLocation: e.target.value })}
                  className="w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">Stock Qty</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={editDraft.stock}
                  onChange={(e) => setEditDraft({ ...editDraft, stock: e.target.value })}
                  className="tabular-nums w-full rounded-lg px-2.5 py-1.5 font-bold"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">
                  Unit / Alert
                </label>
                <div className="flex gap-1.5">
                  <select
                    value={editDraft.unit}
                    onChange={(e) => setEditDraft({ ...editDraft, unit: e.target.value })}
                    className="w-1/2 rounded-lg px-2 py-1.5"
                  >
                    <option>pcs</option>
                    <option>pair</option>
                    <option>set</option>
                    <option>box</option>
                    <option>ml</option>
                    <option>g</option>
                  </select>
                  <input
                    type="number"
                    min="0"
                    value={editDraft.alert}
                    onChange={(e) => setEditDraft({ ...editDraft, alert: e.target.value })}
                    className="tabular-nums w-1/2 rounded-lg px-2 py-1.5"
                    title="Low stock alert"
                  />
                </div>
              </div>
              {isOwnerRole && (
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-muted)]">
                    Cost (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={editDraft.purchasePrice}
                    onChange={(e) =>
                      setEditDraft({ ...editDraft, purchasePrice: e.target.value })
                    }
                    className="tabular-nums w-full rounded-lg px-2.5 py-1.5"
                  />
                </div>
              )}
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">
                  Selling Price (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={editDraft.price}
                  onChange={(e) => setEditDraft({ ...editDraft, price: e.target.value })}
                  className="tabular-nums w-full rounded-lg px-2.5 py-1.5 font-bold text-[var(--accent)]"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">
                  Min Price (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={editDraft.minPrice}
                  onChange={(e) => setEditDraft({ ...editDraft, minPrice: e.target.value })}
                  className="tabular-nums w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">MRP (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={editDraft.mrp}
                  onChange={(e) => setEditDraft({ ...editDraft, mrp: e.target.value })}
                  className="tabular-nums w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">HSN Code</label>
                <input
                  value={editDraft.hsnCode}
                  onChange={(e) => setEditDraft({ ...editDraft, hsnCode: e.target.value })}
                  className="font-data w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">GST %</label>
                <select
                  value={editDraft.gstRate}
                  onChange={(e) => setEditDraft({ ...editDraft, gstRate: e.target.value })}
                  className="w-full rounded-lg px-2.5 py-1.5"
                >
                  <option value="0">0%</option>
                  <option value="3">3%</option>
                  <option value="5">5%</option>
                  <option value="12">12%</option>
                  <option value="18">18%</option>
                  <option value="28">28%</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">
                  Barcode / EAN
                </label>
                <input
                  value={editDraft.barcodeEan}
                  onChange={(e) => setEditDraft({ ...editDraft, barcodeEan: e.target.value })}
                  className="font-data w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">Batch No</label>
                <input
                  value={editDraft.batchNo}
                  onChange={(e) => setEditDraft({ ...editDraft, batchNo: e.target.value })}
                  className="w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">
                  Expiry Date
                </label>
                <input
                  type="date"
                  value={editDraft.expiry}
                  onChange={(e) => setEditDraft({ ...editDraft, expiry: e.target.value })}
                  className="w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">
                  Label Type
                </label>
                <select
                  value={editDraft.labelCodeType}
                  onChange={(e) =>
                    setEditDraft({
                      ...editDraft,
                      labelCodeType: e.target.value as LabelCodeType,
                    })
                  }
                  className="w-full rounded-lg px-2.5 py-1.5"
                >
                  <option value="barcode">Barcode (CODE128)</option>
                  <option value="qr">QR Code</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="mb-1 block font-semibold text-[var(--ink-muted)]">Notes</label>
                <input
                  value={editDraft.notes}
                  onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                  className="w-full rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div className="col-span-2 flex items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2">
                {editDraft.image ? (
                  <img
                    src={editDraft.image}
                    alt={editDraft.name}
                    className="h-12 w-12 rounded border object-cover"
                  />
                ) : (
                  <div className="flex h-12 w-12 items-center justify-center rounded border text-[10px] text-[var(--ink-muted)]">
                    No img
                  </div>
                )}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => handleImageUpload(e.target.files?.[0], 'edit')}
                  className="flex-1 text-[11px]"
                />
                {editDraft.image && (
                  <button
                    type="button"
                    onClick={() => setEditDraft({ ...editDraft, image: '' })}
                    className="text-[11px] font-semibold text-[var(--bad)]"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              {isOwnerRole &&
                (confirmDeleteId === editingItem.id ? (
                  <button
                    type="button"
                    onClick={async () => {
                      await deleteProductDb(user, editingItem.id);
                      onToast(`Deleted ${editingItem.name}`);
                      setEditingItem(null);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--bad)] px-3 py-2 text-xs font-bold text-white"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Confirm Delete
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(editingItem.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold text-[var(--bad)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </button>
                ))}
              <button
                type="button"
                disabled={editSaving}
                onClick={handleSaveEdit}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--accent-dark)] disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                {editSaving ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
