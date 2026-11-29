import { auth } from './firebase';
import { money } from './storage';
import type { StoreConfig } from '../types/erp';

export type WaConnectionStatus = 'disconnected' | 'connecting' | 'qr' | 'connected';

export interface WaSentLog {
  id: string;
  toPhone: string;
  context: string;
  preview: string;
  sentBy: string;
  sentAt: string;
  ok: boolean;
  error?: string;
}

export interface WaStatusPayload {
  status: WaConnectionStatus;
  qrDataUrl: string | null;
  connectedPhone: string | null;
  connectedName: string | null;
  lastError: string | null;
  hasSavedSession: boolean;
  recentSent: WaSentLog[];
}

export function cleanWhatsAppDigits(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  return digits;
}

export function buildWaMeUrl(phone: string, text: string): string {
  const clean = cleanWhatsAppDigits(phone);
  if (!clean || clean.length < 10) return '';
  return `https://wa.me/${clean}?text=${encodeURIComponent(text)}`;
}

export function formatPosReceiptMessage(params: {
  store: Pick<StoreConfig, 'name' | 'address' | 'instagram'>;
  billNo: string;
  date?: string;
  customerName?: string;
  lines: Array<{ name: string; qty: number; total: number }>;
  discount?: number;
  totalPaid: number;
  cashPaid?: number;
  upiPaid?: number;
}): string {
  const itemsText = params.lines
    .map((l) => `• ${l.name} × ${l.qty} = ${money(l.total)}`)
    .join('\n');
  const discountLine =
    params.discount && params.discount > 0
      ? `\n*Discount / Credit:* -${money(params.discount)}`
      : '';
  const paymentLine =
    params.cashPaid !== undefined || params.upiPaid !== undefined
      ? `\n*Payment:* Cash ${money(params.cashPaid || 0)} · UPI ${money(params.upiPaid || 0)}`
      : '';
  const datePart = params.date ? ` (${params.date})` : '';
  return (
    `Namaste ${params.customerName || 'Valued Customer'}!\n` +
    `Thank you for shopping at *${params.store.name}*.\n\n` +
    `*Bill No:* ${params.billNo}${datePart}\n` +
    `${itemsText}${discountLine}\n` +
    `*Total Paid:* ${money(params.totalPaid)}${paymentLine}\n\n` +
    `${params.store.address ? `*Address:* ${params.store.address}\n` : ''}` +
    `${params.store.instagram ? `*Instagram:* ${params.store.instagram}\n` : ''}` +
    `Visit again!`
  );
}

const WA_API_BASE_KEY = 'ladli_wa_api_base';
const DEFAULT_WA_API_BASE = 'https://baileys-bridge-production-4be8a33d.up.railway.app';

export function getWaApiBase(): string {
  try {
    const saved = typeof window !== 'undefined' ? window.localStorage.getItem(WA_API_BASE_KEY) || '' : '';
    const raw = (saved || (import.meta.env.VITE_WA_API_BASE as string) || DEFAULT_WA_API_BASE).trim();
    return raw.replace(/\/+$/, '');
  } catch {
    return DEFAULT_WA_API_BASE;
  }
}

export function setWaApiBase(url: string): string {
  const clean = String(url || '').trim().replace(/\/+$/, '');
  try {
    if (typeof window !== 'undefined') {
      if (clean) {
        window.localStorage.setItem(WA_API_BASE_KEY, clean);
      } else {
        window.localStorage.removeItem(WA_API_BASE_KEY);
      }
    }
  } catch {
    // Ignore storage quota errors
  }
  return clean;
}

async function getBearerHeader(): Promise<Record<string, string>> {
  const current = auth.currentUser;
  if (!current) {
    throw new Error('Sign in required to access WhatsApp Web');
  }
  const token = await current.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

async function waFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const base = getWaApiBase();
  const target = `${base}${path}`;
  const headers = await getBearerHeader();
  const res = await fetch(target, {
    ...init,
    headers: {
      ...headers,
      ...(init?.headers || {}),
    },
  });
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!res.ok || res.status === 200) {
      throw new Error(
        'WhatsApp Web bridge is not active on this static host. Use wa.me links or connect a Store PC bridge URL below.'
      );
    }
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `WhatsApp request failed (${res.status})`);
  }
  return data;
}

export async function fetchWaStatus(): Promise<WaStatusPayload> {
  return waFetch<WaStatusPayload>('/api/whatsapp/status');
}

export async function connectWaSession(): Promise<WaStatusPayload> {
  return waFetch<WaStatusPayload>('/api/whatsapp/connect', { method: 'POST' });
}

export async function disconnectWaSession(): Promise<WaStatusPayload> {
  return waFetch<WaStatusPayload>('/api/whatsapp/disconnect', { method: 'POST' });
}

export async function logoutWaSession(): Promise<WaStatusPayload> {
  return waFetch<WaStatusPayload>('/api/whatsapp/logout', { method: 'POST' });
}

export async function sendWaDirectMessage(params: {
  phone: string;
  message: string;
  context?: string;
}): Promise<{ ok: true; jid: string; phone: string; state: WaStatusPayload }> {
  return waFetch('/api/whatsapp/send', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function sendWaBulkMessages(params: {
  recipients: Array<{ phone: string; name?: string; message: string }>;
  context?: string;
}): Promise<{
  ok: true;
  sent: number;
  failed: number;
  errors: Array<{ phone: string; error: string }>;
  state: WaStatusPayload;
}> {
  return waFetch('/api/whatsapp/send-bulk', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}
