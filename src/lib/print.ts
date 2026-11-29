import JsBarcode from 'jsbarcode';
import QRCode from 'qrcode';
import type { BridalBooking, StoreConfig, TagQueueItem } from '../types/erp';
import { DEFAULT_STORE_CONFIG, STORE_CONFIG } from './storage';

const escHtml = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] || c));

let activeStoreConfig: StoreConfig = { ...DEFAULT_STORE_CONFIG };

export function setPrintStoreConfig(cfg: StoreConfig): void {
  activeStoreConfig = { ...DEFAULT_STORE_CONFIG, ...cfg };
}

function getStoreCfg(override?: Partial<StoreConfig>): StoreConfig {
  return { ...activeStoreConfig, ...(override || {}) };
}

function printHtmlDocument(html: string): void {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    iframe.remove();
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();

  const cleanup = () => {
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1000);
  };

  setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      cleanup();
    }
  }, 450);
}

async function generateCodeDataUrl(id: string, type: 'barcode' | 'qr', widthPx: number, barHeight: number): Promise<string> {
  if (type === 'qr') {
    return QRCode.toDataURL(id, { width: widthPx, margin: 1, errorCorrectionLevel: 'M' });
  }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  JsBarcode(svg, id, {
    format: 'CODE128',
    width: 1.4,
    height: barHeight,
    displayValue: false,
    margin: 0,
  });
  const xml = new XMLSerializer().serializeToString(svg);
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
}

export async function printSingleLabel(item: {
  id: string;
  brand?: string;
  name: string;
  shadeVariant?: string;
  price: number;
  codeType: 'barcode' | 'qr';
}): Promise<void> {
  const cfg = getStoreCfg();
  const codeUrl = await generateCodeDataUrl(item.id, item.codeType, 120, 44);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Label ${escHtml(item.id)}</title>
  <style>
    @page{size:50mm 35mm;margin:2mm}
    *{box-sizing:border-box}
    body{font-family:Arial,sans-serif;margin:0;color:#000}
    .tag{width:46mm;min-height:30mm;text-align:center;padding:1mm;overflow:hidden}
    .shop{font-size:8.5pt;font-weight:900;color:#8f2858;letter-spacing:.05em;margin:0}
    .brand{font-size:6.5pt;font-weight:700;text-transform:uppercase;margin-top:0.5mm}
    .name{font-size:8pt;font-weight:700;margin:0.8mm 0;line-height:1.15}
    .shade{font-size:6.5pt;color:#333}
    .sku{font-size:6.5pt;color:#444;font-family:monospace}
    .code{margin:1mm auto;display:flex;justify-content:center;align-items:center}
    .code img{max-width:42mm;max-height:14mm;object-fit:contain}
    .price{font-size:9.5pt;font-weight:900;margin-top:0.5mm}
  </style></head><body>
  <div class="tag">
    <div class="shop">${escHtml(cfg.name.toUpperCase())}</div>
    ${item.brand ? `<div class="brand">${escHtml(item.brand)}</div>` : ''}
    <div class="name">${escHtml(item.name)}</div>
    ${item.shadeVariant ? `<div class="shade">${escHtml(item.shadeVariant)}</div>` : ''}
    <div class="sku">${escHtml(item.id)}</div>
    <div class="code"><img src="${codeUrl}" alt="code" /></div>
    <div class="price">₹${Number(item.price || 0).toFixed(0)}</div>
  </div>
  </body></html>`;
  printHtmlDocument(html);
}

export async function printBulkLabels(queue: TagQueueItem[], thermal = false): Promise<void> {
  const cfg = getStoreCfg();
  const groups = await Promise.all(
    queue.map(async (q) => {
      const copies = Math.max(1, Number(q.copies) || 1);
      const codeType = q.codeType || 'barcode';
      const codeUrl = await generateCodeDataUrl(String(q.id), codeType, thermal ? 96 : 78, thermal ? 42 : 34);
      return { ...q, copies, codeType, codeUrl };
    })
  );

  const bodyHtml = groups
    .map((g) => {
      if (thermal) {
        return Array.from({ length: g.copies })
          .map(
            () => `<section class="thermalLabel">
              <strong>${escHtml(g.name)}</strong>
              <span>${g.brand ? escHtml(g.brand) + ' · ' : ''}${escHtml(g.shadeVariant || '')}</span>
              <div class="codeMount"><img src="${g.codeUrl}" alt="${escHtml(g.id)}"/></div>
              <small>${escHtml(g.id)} · ₹${Number(g.price || 0).toFixed(0)}</small>
            </section>`
          )
          .join('');
      }
      const cells = Array.from({ length: g.copies })
        .map(
          () => `<div class="label">
            <div class="codeMount"><img src="${g.codeUrl}" alt="${escHtml(g.id)}"/></div>
            <small>${escHtml(g.id)} · ₹${Number(g.price || 0).toFixed(0)}</small>
          </div>`
        )
        .join('');
      return `<section class="productGroup">
        <header class="productHead">
          <strong>${escHtml(g.name)}</strong>
          <span>${g.brand ? escHtml(g.brand) + ' · ' : ''}${escHtml(g.shadeVariant || '')}</span>
          <small>Internal SKU: ${escHtml(g.id)} &nbsp;|&nbsp; ${g.copies} labels &nbsp;|&nbsp; ${escHtml(g.codeType.toUpperCase())}</small>
        </header>
        <div class="labelGrid">${cells}</div>
      </section>`;
    })
    .join('');

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(cfg.name)} Labels</title>
  <style>
    @page{size:${thermal ? '50mm 35mm' : 'A4 portrait'};margin:${thermal ? '2mm' : '9mm'}}
    *{box-sizing:border-box}
    body{font-family:Arial,sans-serif;margin:0;color:#111}
    .productGroup{break-inside:avoid;margin:0 0 7mm}
    .thermalLabel{width:46mm;height:31mm;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:1mm;overflow:hidden;page-break-after:always;break-after:page}
    .thermalLabel strong{font-size:8pt;max-width:44mm;max-height:7mm;overflow:hidden}
    .thermalLabel span{font-size:6pt}
    .thermalLabel small{font-size:6pt}
    .productHead{border:1px solid #222;padding:3mm 4mm;margin-bottom:3mm;display:flex;flex-direction:column;gap:1mm}
    .productHead strong{font-size:13pt}
    .productHead span{font-size:9pt}
    .productHead small{font-size:8pt;color:#444}
    .labelGrid{display:grid;grid-template-columns:repeat(${thermal ? 1 : 5},1fr);gap:2.5mm}
    .label{border:1px dashed #555;min-height:25mm;padding:2mm;display:flex;flex-direction:column;align-items:center;justify-content:center;break-inside:avoid;text-align:center}
    .codeMount{height:17mm;width:100%;display:flex;align-items:center;justify-content:center}
    .codeMount img{max-width:100%;max-height:16mm;object-fit:contain}
    .label small{font-size:6.5pt;margin-top:1mm}
  </style></head><body>${bodyHtml}</body></html>`;

  printHtmlDocument(html);
}

export function printCustomerReceipt(receipt: {
  billNo: string;
  date: string;
  time?: string;
  customerName?: string;
  customerPhone?: string;
  soldBy?: string;
  lines: Array<{
    name: string;
    qty: number;
    price: number;
    hsnCode?: string;
    gstRate?: number;
    gstAmount?: number;
  }>;
  subtotal: number;
  discount?: number;
  loyaltyDiscount?: number;
  couponCode?: string;
  creditNoteUsed?: string;
  total: number;
  cash: number;
  upi: number;
  changeDue?: number;
  format?: 'thermal' | 'a4';
  storeConfig?: Partial<StoreConfig>;
}): void {
  const cfg = getStoreCfg(receipt.storeConfig);
  const isThermal = receipt.format !== 'a4';
  const totalGst = receipt.lines.reduce((acc, l) => acc + (Number(l.gstAmount) || 0), 0);
  const showGstCols = !isThermal && (Boolean(cfg.gstin) || totalGst > 0);

  const rowsHtml = receipt.lines
    .map((l) => {
      const amt = Number(l.qty) * Number(l.price);
      const gstBadge =
        l.gstRate && l.gstRate > 0
          ? `<div style="font-size:7pt;color:#555">${l.hsnCode ? `HSN ${escHtml(l.hsnCode)} · ` : ''}GST ${l.gstRate}%</div>`
          : '';
      return `<tr>
        <td>${escHtml(l.name)}${isThermal ? '' : gstBadge}</td>
        ${showGstCols ? `<td style="text-align:right">${escHtml(l.hsnCode || '—')}</td><td style="text-align:right">${l.gstRate || 0}%</td>` : ''}
        <td style="text-align:right">${l.qty}</td>
        <td style="text-align:right">₹${Number(l.price || 0).toFixed(2)}</td>
        <td style="text-align:right"><b>₹${amt.toFixed(2)}</b></td>
      </tr>`;
    })
    .join('');

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Bill ${escHtml(receipt.billNo)}</title>
  <style>
    @page{size:${isThermal ? '80mm auto' : 'A4 portrait'};margin:${isThermal ? '3mm' : '14mm'}}
    *{box-sizing:border-box}
    body{font-family:Arial,sans-serif;margin:0;color:#111;font-size:${isThermal ? '9.5pt' : '11pt'}}
    .wrap{max-width:${isThermal ? '74mm' : '180mm'};margin:0 auto}
    .head{text-align:center;border-bottom:1.5px dashed #333;padding-bottom:6px;margin-bottom:8px}
    .head h1{margin:0;font-size:${isThermal ? '13pt' : '18pt'};color:#8f2858;letter-spacing:.04em}
    .head p{margin:2px 0;font-size:${isThermal ? '7.5pt' : '9.5pt'};color:#444}
    .meta{display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;font-size:${isThermal ? '8pt' : '10pt'};margin-bottom:8px}
    table{width:100%;border-collapse:collapse;margin:6px 0}
    th,td{padding:${isThermal ? '3px 2px' : '7px 6px'};border-bottom:1px solid #ddd;text-align:left}
    th{font-size:${isThermal ? '7.5pt' : '9.5pt'};text-transform:uppercase;color:#555;border-bottom:1.5px solid #222}
    .totals{border-top:1.5px dashed #333;margin-top:6px;padding-top:6px}
    .trow{display:flex;justify-content:space-between;margin:3px 0}
    .grand{font-size:${isThermal ? '12pt' : '14pt'};font-weight:900;border-top:1px solid #222;padding-top:4px;margin-top:4px}
    .foot{text-align:center;margin-top:12px;border-top:1px dashed #aaa;padding-top:6px;font-size:${isThermal ? '7.5pt' : '9pt'};color:#555}
  </style></head><body>
  <div class="wrap">
    <div class="head">
      <h1>${escHtml((cfg.name || STORE_CONFIG.name).toUpperCase())}</h1>
      <p>${escHtml(cfg.address || STORE_CONFIG.address)}</p>
      <p>Phone: ${escHtml(cfg.phone || STORE_CONFIG.phone)} · Instagram: ${escHtml(cfg.instagramHandle || STORE_CONFIG.instagramHandle)}</p>
      ${cfg.gstin ? `<p><b>GSTIN:</b> ${escHtml(cfg.gstin)}</p>` : ''}
    </div>
    <div class="meta">
      <div><b>Bill:</b> ${escHtml(receipt.billNo)}<br><b>Date:</b> ${escHtml(receipt.date)} ${escHtml(receipt.time || '')}${receipt.soldBy ? `<br><b>Cashier:</b> ${escHtml(receipt.soldBy)}` : ''}</div>
      <div style="text-align:right"><b>Customer:</b> ${escHtml(receipt.customerName || 'Walk-in')}${receipt.customerPhone ? '<br>' + escHtml(receipt.customerPhone) : ''}</div>
    </div>
    <table>
      <thead><tr><th>Item</th>${showGstCols ? '<th style="text-align:right">HSN</th><th style="text-align:right">GST</th>' : ''}<th style="text-align:right">Qty</th><th style="text-align:right">Rate</th><th style="text-align:right">Amt</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="totals">
      <div class="trow"><span>Subtotal</span><span>₹${receipt.subtotal.toFixed(2)}</span></div>
      ${receipt.discount && receipt.discount > 0 ? `<div class="trow"><span>Discount ${receipt.couponCode ? `(${escHtml(receipt.couponCode)})` : ''}</span><span>-₹${receipt.discount.toFixed(2)}</span></div>` : ''}
      ${receipt.creditNoteUsed ? `<div class="trow"><span>Credit Note Applied</span><span>${escHtml(receipt.creditNoteUsed)}</span></div>` : ''}
      ${totalGst > 0 ? `<div class="trow"><span>GST ${cfg.taxInclusive ? '(Incl.)' : ''} · CGST+SGST</span><span>₹${totalGst.toFixed(2)}</span></div>` : ''}
      <div class="trow grand"><span>Net Total</span><span>₹${receipt.total.toFixed(2)}</span></div>
      <div class="trow"><span>Cash Paid</span><span>₹${receipt.cash.toFixed(2)}</span></div>
      <div class="trow"><span>UPI Paid</span><span>₹${receipt.upi.toFixed(2)}</span></div>
      ${receipt.changeDue && receipt.changeDue > 0 ? `<div class="trow"><span>Change Returned</span><span>₹${receipt.changeDue.toFixed(2)}</span></div>` : ''}
    </div>
    <div class="foot">
      ${escHtml(cfg.invoiceFooter || DEFAULT_STORE_CONFIG.invoiceFooter)}<br>
      Exchange window: ${Number(cfg.exchangeDays || 7)} days with original tag &amp; bill.
    </div>
  </div>
  </body></html>`;

  printHtmlDocument(html);
}

export function printCreditNote(cn: {
  creditNoteNo: string;
  date: string;
  billNo: string;
  itemName: string;
  qty: number;
  refundAmount: number;
  refundMode: string;
  reason: string;
  customerName: string;
  processedBy: string;
}): void {
  const cfg = getStoreCfg();
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Credit Note ${escHtml(cn.creditNoteNo)}</title>
  <style>
    @page{size:80mm auto;margin:4mm}
    body{font-family:Arial,sans-serif;margin:0;color:#111;font-size:10pt}
    .box{border:1.5px solid #222;padding:10px;max-width:74mm;margin:0 auto}
    h2{margin:0 0 4px;color:#8f2858;text-align:center;font-size:13pt}
    .sub{text-align:center;font-size:8pt;color:#444;border-bottom:1px dashed #444;padding-bottom:6px;margin-bottom:8px}
    .row{display:flex;justify-content:space-between;margin:4px 0;font-size:9pt}
    .amt{font-size:13pt;font-weight:900;text-align:center;border-top:1px dashed #444;border-bottom:1px dashed #444;padding:6px 0;margin:8px 0}
  </style></head><body>
  <div class="box">
    <h2>${escHtml(cfg.name.toUpperCase())} · CREDIT NOTE</h2>
    <div class="sub">${escHtml(cn.creditNoteNo)} · ${escHtml(cn.date)}</div>
    <div class="row"><span>Original Bill</span><b>${escHtml(cn.billNo || 'Manual')}</b></div>
    <div class="row"><span>Customer</span><b>${escHtml(cn.customerName || 'Walk-in')}</b></div>
    <div class="row"><span>Item Returned</span><b>${escHtml(cn.itemName)} × ${cn.qty}</b></div>
    <div class="row"><span>Reason</span><span>${escHtml(cn.reason)}</span></div>
    <div class="row"><span>Refund Mode</span><b>${escHtml(cn.refundMode)}</b></div>
    <div class="amt">Refund / Credit: ₹${cn.refundAmount.toFixed(2)}</div>
    <div style="text-align:center;font-size:8pt;color:#555">Processed by ${escHtml(cn.processedBy)}</div>
  </div>
  </body></html>`;
  printHtmlDocument(html);
}

export function printBookingSlip(b: BridalBooking): void {
  const cfg = getStoreCfg();
  const due = Math.max(0, (Number(b.total) || 0) - (Number(b.advance) || 0));
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Bridal Booking ${escHtml(b.name)}</title>
  <style>
    @page{size:A4 portrait;margin:14mm}
    body{font-family:Arial,sans-serif;margin:0;color:#111;font-size:11pt}
    .wrap{max-width:170mm;margin:0 auto;border:1.5px solid #8f2858;padding:16px;border-radius:8px}
    h1{margin:0;color:#8f2858;font-size:18pt}
    .sub{font-size:9.5pt;color:#555;border-bottom:1px dashed #999;padding-bottom:8px;margin-bottom:12px}
    .row{display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid #eee}
    .box{background:#faf6f8;border:1px solid #ead8e1;padding:10px;border-radius:6px;margin:12px 0}
  </style></head><body>
  <div class="wrap">
    <h1>${escHtml(cfg.name.toUpperCase())} · BRIDAL ${escHtml((b.bookingType || 'Order').toUpperCase())} SLIP</h1>
    <div class="sub">${escHtml(cfg.address)} · Phone: ${escHtml(cfg.phone)}</div>
    <div class="row"><span>Bride / Customer</span><b>${escHtml(b.name)} (${escHtml(b.phone || '—')})</b></div>
    <div class="row"><span>Booking Status</span><b>${escHtml(b.status)}</b></div>
    <div class="row"><span>Event Date</span><b>${escHtml(b.eventDate || 'TBD')}</b></div>
    <div class="row"><span>Trial / Pickup Date</span><b>${escHtml(b.trialDate || '—')} / ${escHtml(b.pickupDate || 'TBD')}</b></div>
    ${b.bookingType === 'Rental' ? `<div class="row"><span>Return Due Date</span><b>${escHtml(b.returnDate || 'TBD')}</b></div>` : ''}
    <div class="box">
      <div><b>Items Reserved:</b> ${escHtml(b.items)}</div>
      ${b.measurements ? `<div style="margin-top:4px"><b>Sizing / Fitting:</b> ${escHtml(b.measurements)}</div>` : ''}
      ${b.notes ? `<div style="margin-top:4px"><b>Notes:</b> ${escHtml(b.notes)}</div>` : ''}
    </div>
    <div class="row"><span>Total Value</span><b>₹${Number(b.total || 0).toFixed(2)}</b></div>
    <div class="row"><span>Advance Paid</span><b>₹${Number(b.advance || 0).toFixed(2)}</b></div>
    <div class="row"><span>Balance Due at Pickup</span><b>₹${due.toFixed(2)}</b></div>
    ${b.bookingType === 'Rental' ? `<div class="row"><span>Security Deposit</span><b>₹${Number(b.securityDeposit || 0).toFixed(2)} (${b.depositReturned ? 'Returned' : 'Held'})</b></div>` : ''}
  </div>
  </body></html>`;
  printHtmlDocument(html);
}

export function printDayEndSummary(report: {
  date: string;
  closedBy: string;
  openingCash: number;
  expectedCash: number;
  closingCash: number;
  cashDiff: number;
  openingUpi: number;
  expectedUpi: number;
  closingUpi: number;
  upiDiff: number;
  openingVault: number;
  closingVault: number;
  sales: number;
  cashSales: number;
  upiSales: number;
  bills: number;
  returns: number;
  expenses: number;
  counts: Record<string, number>;
  closedAt: string;
}): void {
  const cfg = getStoreCfg();
  const denomRows = [500, 200, 100, 50, 20, 10, 5, 2, 1]
    .filter((d) => Number(report.counts[String(d)] || 0) > 0)
    .map((d) => {
      const c = Number(report.counts[String(d)] || 0);
      return `<tr><td>₹${d}</td><td style="text-align:right">${c}</td><td style="text-align:right">₹${(d * c).toFixed(0)}</td></tr>`;
    })
    .join('');

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Day End ${escHtml(report.date)}</title>
  <style>
    @page{size:A4 portrait;margin:14mm}
    *{box-sizing:border-box}
    body{font-family:Arial,sans-serif;margin:0;color:#111;font-size:10.5pt}
    .wrap{max-width:175mm;margin:0 auto}
    h1{margin:0;font-size:16pt;color:#8f2858}
    .sub{font-size:9pt;color:#555;border-bottom:1.5px solid #222;padding-bottom:8px;margin-bottom:12px}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px}
    .box{border:1px solid #ccc;border-radius:6px;padding:10px}
    .box h3{margin:0 0 6px;font-size:9.5pt;text-transform:uppercase;color:#8f2858}
    .row{display:flex;justify-content:space-between;margin:3px 0;font-size:9.5pt}
    table{width:100%;border-collapse:collapse;margin-top:8px}
    th,td{padding:5px 6px;border-bottom:1px solid #ddd;text-align:left;font-size:9.5pt}
    th{background:#f7f4f6;font-size:8.5pt;text-transform:uppercase}
  </style></head><body>
  <div class="wrap">
    <h1>${escHtml(cfg.name.toUpperCase())} · DAY END CLOSING</h1>
    <div class="sub">Date: <b>${escHtml(report.date)}</b> · Closed By: <b>${escHtml(report.closedBy)}</b> · At: ${escHtml(report.closedAt.slice(0, 19).replace('T', ' '))}</div>
    <div class="grid">
      <div class="box">
        <h3>Sales & Activity</h3>
        <div class="row"><span>Total Bills</span><b>${report.bills}</b></div>
        <div class="row"><span>Gross Sales</span><b>₹${report.sales.toFixed(2)}</b></div>
        <div class="row"><span>Cash Sales</span><b>₹${report.cashSales.toFixed(2)}</b></div>
        <div class="row"><span>UPI Sales</span><b>₹${report.upiSales.toFixed(2)}</b></div>
        <div class="row"><span>Returns / Refunds</span><b>₹${report.returns.toFixed(2)}</b></div>
        <div class="row"><span>Shop Expenses</span><b>₹${report.expenses.toFixed(2)}</b></div>
      </div>
      <div class="box">
        <h3>Register & Vault Tally</h3>
        <div class="row"><span>Opening Drawer</span><b>₹${report.openingCash.toFixed(2)}</b></div>
        <div class="row"><span>Expected Drawer</span><b>₹${report.expectedCash.toFixed(2)}</b></div>
        <div class="row"><span>Counted Drawer</span><b>₹${report.closingCash.toFixed(2)}</b></div>
        <div class="row"><span>Drawer Variance</span><b>₹${report.cashDiff.toFixed(2)}</b></div>
        <div class="row"><span>Expected / Verified UPI</span><b>₹${report.expectedUpi.toFixed(2)} / ₹${report.closingUpi.toFixed(2)}</b></div>
        <div class="row"><span>Safe Vault</span><b>₹${report.closingVault.toFixed(2)}</b></div>
      </div>
    </div>
    ${denomRows ? `<table><thead><tr><th>Denomination</th><th style="text-align:right">Count</th><th style="text-align:right">Amount</th></tr></thead><tbody>${denomRows}</tbody></table>` : ''}
  </div>
  </body></html>`;
  printHtmlDocument(html);
}
