import { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import QRCode from 'qrcode';
import { X, Printer, Plus, Tag } from 'lucide-react';
import type { LabelCodeType, Product, UserSession } from '../types/erp';
import { money } from '../lib/storage';
import { addToTagQueueDb } from '../lib/db';
import { printSingleLabel } from '../lib/print';

export function QrCodeCanvas({ text, size = 120 }: { text: string; size?: number }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!canvasRef.current || !text) return;
    QRCode.toCanvas(canvasRef.current, text, {
      width: size,
      margin: 1,
      errorCorrectionLevel: 'M',
    }).catch(() => {});
  }, [text, size]);

  return <canvas ref={canvasRef} className="mx-auto block rounded" />;
}

export function BarcodeSvg({ value, height = 46 }: { value: string; height?: number }) {
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (!svgRef.current || !value) return;
    try {
      JsBarcode(svgRef.current, value, {
        format: 'CODE128',
        width: 1.7,
        height,
        displayValue: true,
        fontSize: 12,
        margin: 4,
      });
    } catch {
      // Invalid characters for CODE128
    }
  }, [value, height]);

  return <svg ref={svgRef} className="mx-auto block max-w-full" />;
}

export function QrTagModal({
  item,
  user,
  onClose,
  onQueued,
  onToast,
}: {
  item: {
    id: string;
    brand?: string;
    name: string;
    shadeVariant?: string;
    cat?: string;
    price: number;
    mrp?: number;
    labelCodeType?: LabelCodeType;
  } | null;
  user: UserSession | null;
  onClose: () => void;
  onQueued?: () => void;
  onToast: (m: string) => void;
}) {
  const [queuing, setQueuing] = useState(false);

  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [item, onClose]);

  if (!item) return null;
  const codeType: LabelCodeType = item.labelCodeType === 'qr' ? 'qr' : 'barcode';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-bold text-[var(--accent)]">
            Product {codeType === 'qr' ? 'QR' : 'Barcode'} Label
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--ink-muted)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mx-auto max-w-[270px] rounded-lg border-2 border-dashed border-neutral-800 bg-white p-4 text-center text-neutral-900">
          <div className="text-sm font-extrabold tracking-wider text-[#8f2858]">LADLI BEAUTY</div>
          {item.brand ? (
            <div className="mt-0.5 text-[11px] font-bold uppercase text-[#701d44]">{item.brand}</div>
          ) : null}
          <div className="mt-1 text-xs font-bold leading-snug text-neutral-900">{item.name}</div>
          {item.shadeVariant ? (
            <div className="text-[10px] text-neutral-600">{item.shadeVariant}</div>
          ) : null}
          <div className="font-data text-[10px] text-neutral-500">{item.id}</div>
          <div className="my-2 flex min-h-[82px] items-center justify-center">
            {codeType === 'qr' ? (
              <QrCodeCanvas text={String(item.id)} size={108} />
            ) : (
              <BarcodeSvg value={String(item.id)} height={46} />
            )}
          </div>
          <div className="tabular-nums text-base font-extrabold text-neutral-900">
            ₹{Number(item.price || 0).toFixed(0)}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              printSingleLabel({
                id: item.id,
                brand: item.brand,
                name: item.name,
                shadeVariant: item.shadeVariant,
                price: item.price,
                codeType,
              });
            }}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-white hover:bg-[var(--accent-dark)] whitespace-nowrap"
          >
            <Printer className="h-3.5 w-3.5" />
            Thermal Print
          </button>
          <button
            type="button"
            disabled={queuing || !user}
            onClick={async () => {
              if (!user) return;
              setQueuing(true);
              try {
                await addToTagQueueDb(user, { ...item, labelCodeType: codeType }, 1);
                onToast(`Added one ${codeType.toUpperCase()} label to A4 queue.`);
                onQueued?.();
                onClose();
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'Could not add to queue');
              } finally {
                setQueuing(false);
              }
            }}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] whitespace-nowrap disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            {queuing ? 'Adding…' : 'Add to A4 Queue'}
          </button>
        </div>
        <p className="mt-2.5 text-[11px] text-[var(--ink-muted)]">
          Select your thermal label size (50mm × 35mm) in the system print dialog.
        </p>
      </div>
    </div>
  );
}

export function ProductDetailModal({
  item,
  isOwner = false,
  onClose,
  onPrintTag,
}: {
  item: Product | null;
  isOwner?: boolean;
  onClose: () => void;
  onPrintTag: (item: Product) => void;
}) {
  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [item, onClose]);

  if (!item) return null;
  const lowStock = (item.stock || 0) <= (item.alert || 3);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs text-[var(--ink-muted)]">
              {item.brand ? `${item.brand} · ` : ''}
              {item.cat || 'General'}
            </div>
            <h3 className="mt-0.5 text-base font-bold text-[var(--ink)]">{item.name}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--ink-muted)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {item.image ? (
          <img
            src={item.image}
            alt={item.name}
            referrerPolicy="no-referrer"
            className="mb-3 max-h-48 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] object-contain"
          />
        ) : null}

        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
            <span className="text-[11px] text-[var(--ink-muted)]">Internal SKU</span>
            <div className="font-data mt-0.5 font-semibold text-[var(--ink)]">{item.id}</div>
          </div>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
            <span className="text-[11px] text-[var(--ink-muted)]">Available Stock</span>
            <div
              className={`tabular-nums mt-0.5 font-bold ${
                lowStock ? 'text-[var(--bad)]' : 'text-[var(--ok)]'
              }`}
            >
              {item.stock} {item.unit || 'pcs'} {lowStock ? '(Low)' : ''}
            </div>
          </div>
          {isOwner && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
              <span className="text-[11px] text-[var(--ink-muted)]">Bought Cost</span>
              <div className="tabular-nums mt-0.5 font-semibold">{money(item.purchasePrice)}</div>
            </div>
          )}
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
            <span className="text-[11px] text-[var(--ink-muted)]">Selling Price</span>
            <div className="tabular-nums mt-0.5 font-bold text-[var(--accent)]">
              {money(item.price)}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
            <span className="text-[11px] text-[var(--ink-muted)]">Min Selling Price</span>
            <div className="tabular-nums mt-0.5 font-semibold text-[var(--warn)]">
              {money(item.minPrice)}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5">
            <span className="text-[11px] text-[var(--ink-muted)]">MRP</span>
            <div className="tabular-nums mt-0.5 font-semibold">{money(item.mrp)}</div>
          </div>
        </div>

        <div className="mt-3 space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 text-xs">
          <div>
            <span className="text-[var(--ink-muted)]">Company / Brand: </span>
            <span className="font-semibold">{item.brand || '—'}</span>
          </div>
          <div>
            <span className="text-[var(--ink-muted)]">Shade / Variant: </span>
            <span className="font-semibold">{item.shadeVariant || '—'}</span>
          </div>
          <div>
            <span className="text-[var(--ink-muted)]">Material / Skin Type: </span>
            <span className="font-semibold">{item.materialSkinType || '—'}</span>
          </div>
          <div>
            <span className="text-[var(--ink-muted)]">HSN / GST: </span>
            <span className="font-data font-semibold">
              {item.hsnCode || '—'} · {item.gstRate ?? 0}% ({item.taxInclusive === false ? 'Excl.' : 'Incl.'})
            </span>
          </div>
          <div>
            <span className="text-[var(--ink-muted)]">Supplier: </span>
            <span className="font-semibold">{item.vendor || '—'}</span>
          </div>
          <div>
            <span className="text-[var(--ink-muted)]">Rack Location: </span>
            <span className="font-semibold">{item.rackLocation || '—'}</span>
          </div>
          <div>
            <span className="text-[var(--ink-muted)]">Barcode / EAN: </span>
            <span className="font-data font-semibold">{item.barcodeEan || '—'}</span>
          </div>
          <div>
            <span className="text-[var(--ink-muted)]">Batch / Expiry: </span>
            <span className="font-semibold">
              {item.batchNo || '—'} {item.expiry ? `· Exp ${item.expiry}` : ''}
            </span>
          </div>
          {item.notes ? (
            <div>
              <span className="text-[var(--ink-muted)]">Notes: </span>
              <span className="font-semibold">{item.notes}</span>
            </div>
          ) : null}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              onClose();
              onPrintTag(item);
            }}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-white hover:bg-[var(--accent-dark)] whitespace-nowrap"
          >
            <Tag className="h-3.5 w-3.5" />
            Print Label
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-semibold text-[var(--ink)] whitespace-nowrap"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
