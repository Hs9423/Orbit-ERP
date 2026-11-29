import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  LogOut,
  MessageCircle,
  Power,
  QrCode,
  RefreshCw,
  Send,
  Smartphone,
  Sparkles,
  Users,
  WifiOff,
} from 'lucide-react';
import type { CustomerProfile, StoreConfig, TabId, UserSession } from '../types/erp';
import { saveStoreConfigDb, subscribeStoreCollection } from '../lib/db';
import { STORE_CONFIG } from '../lib/storage';
import {
  cleanWhatsAppDigits,
  connectWaSession,
  disconnectWaSession,
  fetchWaStatus,
  getWaApiBase,
  logoutWaSession,
  sendWaBulkMessages,
  sendWaDirectMessage,
  setWaApiBase,
  type WaStatusPayload,
} from '../lib/whatsapp';

interface WhatsappViewProps {
  user: UserSession;
  storeConfig: StoreConfig;
  onNavigate: (tab: TabId) => void;
  onToast: (msg: string) => void;
}

const TEMPLATES = [
  {
    id: 'festive',
    label: 'New Arrivals & Festive Offer',
    build: (storeName: string) =>
      `Namaste {name}! ✨ Fresh bridal lehengas, jewellery & festive beauty collections have arrived at *${storeName}*. Visit us soon for a special VIP preview!`,
  },
  {
    id: 'bridal',
    label: 'Bridal Trial / Fitting Reminder',
    build: (storeName: string) =>
      `Namaste {name}! Gentle reminder from *${storeName}* regarding your upcoming bridal fitting & trial. Please reply with your preferred time slot.`,
  },
  {
    id: 'loyalty',
    label: 'Loyalty Points Balance',
    build: (storeName: string) =>
      `Namaste {name}! You currently have *{points} loyalty points* at *${storeName}*. Redeem them on your next visit for instant savings!`,
  },
  {
    id: 'dues',
    label: 'Friendly Balance Reminder',
    build: (storeName: string) =>
      `Namaste {name}, warm greetings from *${storeName}*. This is a gentle reminder regarding your pending order balance. Reach out anytime for details.`,
  },
];

export function WhatsappView({ user, storeConfig, onToast }: WhatsappViewProps) {
  const cfg = storeConfig || STORE_CONFIG;
  const [waState, setWaState] = useState<WaStatusPayload>({
    status: 'disconnected',
    qrDataUrl: null,
    connectedPhone: null,
    connectedName: null,
    lastError: null,
    hasSavedSession: false,
    recentSent: [],
  });
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [bridgeNote, setBridgeNote] = useState('');
  const [bridgeInput, setBridgeInput] = useState(() => getWaApiBase());

  const [customers, setCustomers] = useState<CustomerProfile[]>([]);
  const [mode, setMode] = useState<'single' | 'bulk'>('single');
  const [singlePhone, setSinglePhone] = useState('');
  const [singleName, setSingleName] = useState('');
  const [messageText, setMessageText] = useState(
    TEMPLATES[0].build(cfg.name || STORE_CONFIG.name)
  );
  const [sending, setSending] = useState(false);

  // Bulk selector state
  const [searchQ, setSearchQ] = useState('');
  const [segmentFilter, setSegmentFilter] = useState('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkResult, setBulkResult] = useState<{ sent: number; failed: number } | null>(null);

  const refreshStatus = useCallback(async (silent = false) => {
    try {
      const next = await fetchWaStatus();
      setWaState(next);
      setBridgeNote('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not fetch WhatsApp status';
      setBridgeNote(msg);
      if (!silent) {
        onToast(msg);
      }
    } finally {
      setLoadingStatus(false);
    }
  }, [onToast]);

  useEffect(() => {
    void refreshStatus(true);
  }, [refreshStatus]);

  useEffect(() => {
    const intervalMs =
      waState.status === 'qr' || waState.status === 'connecting' ? 2000 : 12000;
    const timer = window.setInterval(() => {
      void refreshStatus(true);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [waState.status, refreshStatus]);

  useEffect(() => {
    return subscribeStoreCollection<CustomerProfile>('customers', user, (rows) => {
      setCustomers(rows.filter((c) => cleanWhatsAppDigits(c.phone).length >= 10));
    });
  }, [user]);

  const filteredCustomers = useMemo(() => {
    const needle = searchQ.trim().toLowerCase();
    return customers.filter((c) => {
      const seg = (c.segment || 'Regular').toLowerCase();
      if (segmentFilter !== 'all' && seg !== segmentFilter.toLowerCase()) return false;
      if (!needle) return true;
      return `${c.name} ${c.phone} ${c.segment || ''}`.toLowerCase().includes(needle);
    });
  }, [customers, searchQ, segmentFilter]);

  const handleConnect = async () => {
    setActionBusy(true);
    try {
      const next = await connectWaSession();
      setWaState(next);
      onToast('WhatsApp Web session started — scan the QR code when it appears');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to start WhatsApp Web');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setActionBusy(true);
    try {
      const next = await disconnectWaSession();
      setWaState(next);
      onToast('WhatsApp Web connection paused');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Disconnect failed');
    } finally {
      setActionBusy(false);
    }
  };

  const handleLogout = async () => {
    setActionBusy(true);
    try {
      const next = await logoutWaSession();
      setWaState(next);
      onToast('WhatsApp Web device unlinked');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unlink failed');
    } finally {
      setActionBusy(false);
    }
  };

  const applyTokens = (raw: string, name: string, points = 0) =>
    raw
      .replace(/\{name\}/gi, name.trim() || 'Valued Customer')
      .replace(/\{points\}/gi, String(points || 0));

  const handleSingleSend = async () => {
    if (waState.status !== 'connected') {
      return onToast('Connect WhatsApp Web first by scanning the QR code.');
    }
    if (!singlePhone.trim()) return onToast('Enter a customer WhatsApp number.');
    if (!messageText.trim()) return onToast('Enter a message to send.');
    setSending(true);
    try {
      const matched = customers.find(
        (c) => cleanWhatsAppDigits(c.phone) === cleanWhatsAppDigits(singlePhone)
      );
      const rendered = applyTokens(
        messageText,
        singleName || matched?.name || 'Customer',
        matched?.points || 0
      );
      const res = await sendWaDirectMessage({
        phone: singlePhone.trim(),
        message: rendered,
        context: 'Direct Customer Message',
      });
      setWaState(res.state);
      onToast(`WhatsApp message sent to +${res.phone}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Message failed');
    } finally {
      setSending(false);
    }
  };

  const handleBulkSend = async () => {
    if (waState.status !== 'connected') {
      return onToast('Connect WhatsApp Web first.');
    }
    if (selectedIds.length === 0) {
      return onToast('Select at least one customer.');
    }
    if (selectedIds.length > 50) {
      return onToast('Select up to 50 customers per batch.');
    }
    if (!messageText.trim()) {
      return onToast('Enter a message to broadcast.');
    }

    const picked = customers.filter((c) => selectedIds.includes(c.id));
    setSending(true);
    setBulkResult(null);
    try {
      const res = await sendWaBulkMessages({
        context: 'Customer Broadcast',
        recipients: picked.map((c) => ({
          phone: c.phone,
          name: c.name,
          message: applyTokens(messageText, c.name, c.points || 0),
        })),
      });
      setWaState(res.state);
      setBulkResult({ sent: res.sent, failed: res.failed });
      onToast(`Broadcast finished: ${res.sent} sent, ${res.failed} failed`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Bulk broadcast failed');
    } finally {
      setSending(false);
    }
  };

  const toggleSelectCustomer = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id)
        ? prev.filter((x) => x !== id)
        : prev.length >= 50
          ? prev
          : [...prev, id]
    );
  };

  const selectAllVisible = () => {
    const next = filteredCustomers.slice(0, 50).map((c) => c.id);
    setSelectedIds(next);
  };

  const statusBadge =
    waState.status === 'connected'
      ? { label: 'Connected', cls: 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900' }
      : waState.status === 'qr'
        ? { label: 'Scan QR Code', cls: 'text-amber-700 bg-amber-50 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900' }
        : waState.status === 'connecting'
          ? { label: 'Connecting…', cls: 'text-sky-700 bg-sky-50 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-900' }
          : { label: 'Disconnected', cls: 'text-[var(--ink-muted)] bg-[var(--bg)] border-[var(--border)]' };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-[var(--ink)]">
            WhatsApp Web Automation & Direct Dispatch
          </h1>
          <p className="text-xs text-[var(--ink-muted)]">
            Link the store WhatsApp number to send POS bills, bridal reminders, and customer updates directly without opening external tabs.
          </p>
        </div>
        <button
          type="button"
          onClick={() => refreshStatus(false)}
          disabled={loadingStatus}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
          Refresh Status
        </button>
      </div>

      {/* Connection & QR Pairing Row */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 lg:col-span-5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                <Smartphone className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-[var(--ink)]">Store WhatsApp Session</h2>
                <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                  Linked via WhatsApp Multi-Device Web
                </div>
              </div>
            </div>
            <span className={`rounded border px-2 py-0.5 text-[11px] font-bold ${statusBadge.cls}`}>
              {statusBadge.label}
            </span>
          </div>

          {waState.lastError && (
            <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              {waState.lastError}
            </div>
          )}

          {waState.status === 'connected' ? (
            <div className="mt-4 space-y-3">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5 dark:border-emerald-900 dark:bg-emerald-950/25">
                <div className="flex items-center gap-2 text-xs font-bold text-emerald-800 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />
                  Ready for Direct POS & CRM Messaging
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">Account Name</span>
                    <div className="font-bold text-[var(--ink)]">{waState.connectedName || 'Store Device'}</div>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">WhatsApp Number</span>
                    <div className="font-data font-bold tabular-nums text-[var(--ink)]">
                      {waState.connectedPhone ? `+${waState.connectedPhone}` : 'Active'}
                    </div>
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleDisconnect}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-semibold hover:border-[var(--accent)]"
                >
                  <Power className="h-3.5 w-3.5" />
                  Pause Session
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleLogout}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--bad)] px-3 py-2 text-xs font-semibold text-[var(--bad)] hover:bg-red-50 dark:hover:bg-red-950/30"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Unlink Device
                </button>
              </div>
            </div>
          ) : waState.status === 'qr' && waState.qrDataUrl ? (
            <div className="mt-4 flex flex-col items-center rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 text-center">
              <div className="rounded-xl bg-white p-3 shadow-sm">
                <img
                  src={waState.qrDataUrl}
                  alt="WhatsApp Web QR Code"
                  className="h-56 w-56 object-contain"
                />
              </div>
              <div className="mt-3 text-xs font-bold text-[var(--ink)]">
                Scan with Store WhatsApp
              </div>
              <ol className="mt-1.5 space-y-0.5 text-[11px] text-[var(--ink-muted)]">
                <li>1. Open WhatsApp on your store phone</li>
                <li>2. Tap Menu (⋮) or Settings → Linked Devices</li>
                <li>3. Tap Link a Device and scan this QR code</li>
              </ol>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleConnect}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Regenerate QR
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleDisconnect}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-muted)]"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-4 rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)] p-5 text-center">
              {waState.status === 'connecting' ? (
                <>
                  <QrCode className="mx-auto h-8 w-8 animate-pulse text-[var(--accent)]" />
                  <div className="mt-2 text-xs font-bold text-[var(--ink)]">
                    Generating WhatsApp Web QR Code…
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
                    Establishing encrypted multi-device socket. This takes a few seconds.
                  </p>
                </>
              ) : (
                <>
                  <WifiOff className="mx-auto h-8 w-8 text-[var(--ink-muted)]" />
                  <div className="mt-2 text-xs font-bold text-[var(--ink)]">
                    {waState.hasSavedSession
                      ? 'Saved WhatsApp session paused'
                      : 'No WhatsApp device linked yet'}
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
                    Connect once via QR scan to enable direct bills from POS, Bridal Studio, and Customer CRM.
                  </p>
                </>
              )}
              <div className="mt-4 flex justify-center gap-2">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleConnect}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  <QrCode className="h-3.5 w-3.5" />
                  {waState.hasSavedSession ? 'Resume WhatsApp Session' : 'Connect WhatsApp Web'}
                </button>
                {waState.hasSavedSession && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={handleLogout}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-semibold text-[var(--bad)]"
                  >
                    Reset Saved Link
                  </button>
                )}
              </div>
            </div>
          )}

          {bridgeNote && (
            <div className="mt-3 rounded-lg border border-sky-300/60 bg-sky-50/70 px-3 py-2 text-[11px] text-sky-900 dark:border-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
              {bridgeNote}
            </div>
          )}

          <div className="mt-4 border-t border-[var(--border)] pt-3">
            <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
              Optional Store PC WhatsApp Bridge URL (for free static hosting)
            </label>
            <div className="flex gap-2">
              <input
                type="url"
                value={bridgeInput}
                onChange={(e) => setBridgeInput(e.target.value)}
                placeholder="Blank = same server, or e.g. http://localhost:3000"
                className="font-data min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-[11px]"
              />
              <button
                type="button"
                onClick={async () => {
                  const saved = setWaApiBase(bridgeInput);
                  setBridgeInput(saved);
                  try {
                    await saveStoreConfigDb(user, { ...cfg, waBridgeUrl: saved });
                    onToast(saved ? `Baileys Bridge saved to Cloudflare D1: ${saved}` : 'Cleared Baileys Bridge URL');
                  } catch {
                    onToast(saved ? `Bridge set to ${saved}` : 'Using same-server WhatsApp API');
                  }
                  void refreshStatus(false);
                }}
                className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] font-semibold hover:border-[var(--accent)]"
              >
                Save
              </button>
            </div>
          </div>
        </div>

        {/* Direct Message & Broadcast Composer */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[var(--ink)]">
                Direct Customer Composer & Campaign Dispatch
              </h2>
              <p className="text-[11px] text-[var(--ink-muted)]">
                Use <code className="rounded bg-[var(--bg)] px-1">{'{name}'}</code> and{' '}
                <code className="rounded bg-[var(--bg)] px-1">{'{points}'}</code> placeholders for personalized delivery.
              </p>
            </div>
            <div className="flex rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMode('single')}
                className={`rounded-md px-3 py-1 font-semibold ${
                  mode === 'single' ? 'bg-[var(--accent)] text-white' : 'text-[var(--ink-muted)]'
                }`}
              >
                Single Message
              </button>
              <button
                type="button"
                onClick={() => setMode('bulk')}
                className={`inline-flex items-center gap-1 rounded-md px-3 py-1 font-semibold ${
                  mode === 'bulk' ? 'bg-[var(--accent)] text-white' : 'text-[var(--ink-muted)]'
                }`}
              >
                <Users className="h-3 w-3" />
                Bulk Broadcast ({selectedIds.length})
              </button>
            </div>
          </div>

          <div className="mb-3 flex flex-wrap gap-1.5">
            {TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => setMessageText(tpl.build(cfg.name || STORE_CONFIG.name))}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ink)] hover:border-[var(--accent)]"
              >
                <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                {tpl.label}
              </button>
            ))}
          </div>

          {mode === 'single' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
                    Pick Saved Customer (optional)
                  </label>
                  <select
                    value=""
                    onChange={(e) => {
                      const picked = customers.find((c) => c.id === e.target.value);
                      if (picked) {
                        setSinglePhone(picked.phone);
                        setSingleName(picked.name);
                      }
                    }}
                    className="w-full rounded-lg px-3 py-2 text-xs"
                  >
                    <option value="">Choose from {customers.length} customers…</option>
                    {customers.slice(0, 120).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} · {c.phone} ({c.segment || 'Regular'})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
                    WhatsApp Mobile Number
                  </label>
                  <input
                    value={singlePhone}
                    onChange={(e) => setSinglePhone(e.target.value)}
                    placeholder="10-digit mobile or with country code"
                    className="w-full rounded-lg px-3 py-2 text-xs font-data"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
                  Customer Name (for {'{name}'})
                </label>
                <input
                  value={singleName}
                  onChange={(e) => setSingleName(e.target.value)}
                  placeholder="Optional customer name"
                  className="w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>
          ) : (
            <div className="mb-3 space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  placeholder="Search customers…"
                  className="min-w-[160px] flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                />
                <select
                  value={segmentFilter}
                  onChange={(e) => setSegmentFilter(e.target.value)}
                  className="rounded-lg px-2.5 py-1.5 text-xs"
                >
                  <option value="all">All Segments</option>
                  <option value="VIP">VIP Only</option>
                  <option value="Gold">Gold Only</option>
                  <option value="Regular">Regular Only</option>
                </select>
                <button
                  type="button"
                  onClick={selectAllVisible}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] font-semibold"
                >
                  Select Visible (max 50)
                </button>
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ink-muted)]"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="max-h-36 divide-y divide-[var(--border)] overflow-y-auto rounded border border-[var(--border)] bg-[var(--surface)]">
                {filteredCustomers.length === 0 ? (
                  <div className="p-3 text-center text-xs text-[var(--ink-muted)]">
                    No customers with valid phone numbers match this filter.
                  </div>
                ) : (
                  filteredCustomers.slice(0, 80).map((c) => {
                    const checked = selectedIds.includes(c.id);
                    return (
                      <label
                        key={c.id}
                        className="flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-xs hover:bg-[var(--bg)]"
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelectCustomer(c.id)}
                          />
                          <span className="font-semibold text-[var(--ink)]">{c.name}</span>
                          <span className="font-data text-[11px] text-[var(--ink-muted)]">{c.phone}</span>
                        </span>
                        <span className="text-[10px] font-semibold text-[var(--accent)]">
                          {c.segment || 'Regular'} · {c.points || 0} pts
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          )}

          <div className="mt-3">
            <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-muted)]">
              Message Body
            </label>
            <textarea
              rows={4}
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              className="w-full rounded-lg px-3 py-2 text-xs leading-relaxed"
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--ink-muted)]">
              {waState.status === 'connected'
                ? 'Messages dispatch directly from your linked store WhatsApp.'
                : 'Link WhatsApp Web on the left panel to enable direct dispatch.'}
            </span>
            {mode === 'single' ? (
              <button
                type="button"
                disabled={sending || waState.status !== 'connected'}
                onClick={handleSingleSend}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {sending ? 'Sending…' : 'Send Direct Message'}
              </button>
            ) : (
              <button
                type="button"
                disabled={sending || waState.status !== 'connected' || selectedIds.length === 0}
                onClick={handleBulkSend}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {sending
                  ? `Sending to ${selectedIds.length}…`
                  : `Send Broadcast (${selectedIds.length})`}
              </button>
            )}
          </div>

          {bulkResult && (
            <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs">
              Broadcast completed: <b className="text-emerald-600">{bulkResult.sent} sent</b>
              {bulkResult.failed > 0 && (
                <>
                  {' · '}
                  <b className="text-[var(--bad)]">{bulkResult.failed} failed</b>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Recent Direct Dispatches */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MessageCircle className="h-4 w-4 text-emerald-600" />
            <h2 className="text-sm font-bold text-[var(--ink)]">
              Recent Direct WhatsApp Dispatches ({waState.recentSent.length})
            </h2>
          </div>
          <span className="text-[11px] text-[var(--ink-muted)]">Current server session history</span>
        </div>
        {waState.recentSent.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
            No messages sent via WhatsApp Web in this session yet. POS bills, bridal reminders, and campaigns appear here once sent.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border)] text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Mobile</th>
                  <th className="py-2 pr-3">Context</th>
                  <th className="py-2 pr-3">Preview</th>
                  <th className="py-2 pr-3">By</th>
                  <th className="py-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {waState.recentSent.map((row) => (
                  <tr key={row.id}>
                    <td className="py-2 pr-3 whitespace-nowrap text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {new Date(row.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="py-2 pr-3 font-data whitespace-nowrap font-semibold">+{row.toPhone}</td>
                    <td className="py-2 pr-3 whitespace-nowrap font-medium text-[var(--ink)]">{row.context}</td>
                    <td className="py-2 pr-3 max-w-xs truncate text-[var(--ink-muted)]">{row.preview}</td>
                    <td className="py-2 pr-3 whitespace-nowrap text-[var(--ink-muted)]">{row.sentBy}</td>
                    <td className="py-2 text-right whitespace-nowrap font-bold">
                      {row.ok ? (
                        <span className="text-emerald-600">Delivered</span>
                      ) : (
                        <span className="text-[var(--bad)]" title={row.error || ''}>
                          Failed
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
