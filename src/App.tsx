import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import {
  Menu,
  Search,
  Sun,
  Moon,
  LogOut,
  Home,
  Receipt,
  FileText,
  Package,
  Truck,
  PlusSquare,
  BarChart3,
  FileBarChart,
  CheckCircle2,
  IndianRupee,
  Landmark,
  Vault,
  Users,
  Clock,
  Database,
  Settings,
  Gem,
  Heart,
  Download,
  ClipboardCheck,
  RotateCcw,
  Ticket,
  Eye,
  X,
  MessageCircle,
} from 'lucide-react';
import type {
  Product,
  StoreConfig,
  TabId,
  UserSession,
} from './types/erp';
import { DEFAULT_CATS, DEFAULT_STORE_CONFIG, LS } from './lib/storage';
import { auth, testConnection } from './lib/firebase';
import {
  clearFirestoreSessionCache,
  effectiveUserRole,
  ensureUserProfile,
  subscribeStoreConfigDb,
} from './lib/db';
import { setPrintStoreConfig } from './lib/print';
import { LoginView } from './components/LoginView';
import { OverviewView } from './components/OverviewView';
import { PosView } from './components/PosView';
import { InventoryView } from './components/InventoryView';
import { ReturnsView, OffersView } from './components/ReturnsAndOffersViews';
import { ProductDetailModal, QrTagModal } from './components/BarcodeAndQr';
import {
  CapitalView,
  DayEndView,
  PaymentsView,
  VaultView,
} from './components/FinanceViews';
import {
  ActivityView,
  AddHubView,
  AnalyticsView,
  BookingsView,
  CustomersView,
  DbViewerView,
  PurchasesView,
  ReportsView,
  SalesHistoryView,
  SettingsView,
  StaffMgmtView,
  StockAuditView,
  SuppliersView,
} from './components/OperationsViews';
import { WhatsappView } from './components/WhatsappView';

interface NavEntry {
  id: TabId;
  label: string;
  section?: string;
  icon: typeof Home;
}

const OWNER_ONLY_TABS: TabId[] = [
  'payments',
  'capital',
  'vault',
  'whatsapp',
  'staffMgmt',
  'activity',
  'dbViewer',
  'settings',
];

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    const saved = LS.get<'light' | 'dark'>('ladli_theme', 'light');
    return saved === 'dark';
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    LS.set('ladli_theme', dark ? 'dark' : 'light');
  }, [dark]);

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<UserSession | null>(null);
  const [pendingUser, setPendingUser] = useState<UserSession | null>(null);
  const [authError, setAuthError] = useState('');
  const [staffPreview, setStaffPreview] = useState(false);
  const [storeConfig, setStoreConfig] = useState<StoreConfig>(DEFAULT_STORE_CONFIG);

  const [activeTab, setActiveTab] = useState<TabId>('home');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');
  const [inventorySearchPrefill, setInventorySearchPrefill] = useState('');

  const [financeJump, setFinanceJump] = useState<{
    step: 'transactions' | null;
    category: string;
    key: number;
  }>({ step: null, category: 'income', key: 0 });

  const [detailProduct, setDetailProduct] = useState<Product | null>(null);
  const [qrTagProduct, setQrTagProduct] = useState<Product | null>(null);
  const [toastMsg, setToastMsg] = useState('');
  const toastTimerRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 3200);
  }, []);

  const lastAuthUidRef = useRef<string | null>(null);

  useEffect(() => {
    testConnection();
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        clearFirestoreSessionCache();
        lastAuthUidRef.current = null;
        setUser(null);
        setPendingUser(null);
        setAuthError('');
        setStaffPreview(false);
        setAuthReady(true);
        return;
      }
      if (lastAuthUidRef.current && lastAuthUidRef.current !== fbUser.uid) {
        clearFirestoreSessionCache();
      }
      lastAuthUidRef.current = fbUser.uid;
      try {
        setAuthError('');
        const profile = await ensureUserProfile(fbUser);
        if (profile.active) {
          setUser(profile);
          setPendingUser(null);
        } else {
          setUser(null);
          setPendingUser(profile);
        }
      } catch (err) {
        setUser(null);
        setPendingUser(null);
        setAuthError(
          err instanceof Error ? err.message : 'Unable to load store account profile.'
        );
      } finally {
        setAuthReady(true);
      }
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!user?.active) {
      setStoreConfig(DEFAULT_STORE_CONFIG);
      setPrintStoreConfig(DEFAULT_STORE_CONFIG);
      return;
    }
    return subscribeStoreConfigDb((cfg) => {
      setStoreConfig(cfg);
      setPrintStoreConfig(cfg);
    });
  }, [user?.active]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const effectiveUser = useMemo<UserSession | null>(
    () => (user ? { ...user, previewAsStaff: staffPreview } : null),
    [user, staffPreview]
  );

  const effectiveRole = effectiveUser ? effectiveUserRole(effectiveUser) : 'Staff';

  const navigate = useCallback(
    (tab: TabId) => {
      if (OWNER_ONLY_TABS.includes(tab) && (!effectiveUser || effectiveRole !== 'Owner')) {
        showToast('This administration area is available to the Owner only.');
        setActiveTab('home');
        setDrawerOpen(false);
        return;
      }
      if (tab === 'payments') {
        setFinanceJump((prev) => ({ step: null, category: 'income', key: prev.key }));
      }
      setActiveTab(tab);
      setDrawerOpen(false);
    },
    [effectiveUser, effectiveRole, showToast]
  );

  const handleLogout = async () => {
    try {
      clearFirestoreSessionCache();
      await signOut(auth);
      setDrawerOpen(false);
      setStaffPreview(false);
      setActiveTab('home');
      showToast('Signed out');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Sign-out failed');
    }
  };

  const navItems = useMemo<NavEntry[]>(() => {
    const base: NavEntry[] = [
      { id: 'home', label: 'Overview', section: 'Store Operations', icon: Home },
      { id: 'sell', label: 'POS & Billing', icon: Receipt },
      { id: 'salesHistory', label: 'Sales History', icon: FileText },
      { id: 'returns', label: 'Returns & Credits', icon: RotateCcw },
      { id: 'items', label: 'Products & Inventory', icon: Package },
      { id: 'purchases', label: 'Purchases & GRN', icon: Download },
      { id: 'stockAudit', label: 'Stock Count', icon: ClipboardCheck },
      { id: 'suppliers', label: 'Supplier Details', icon: Truck },
      { id: 'bookings', label: 'Bridal Studio', section: 'Customers & Insights', icon: Gem },
      { id: 'customers', label: 'Customers & Loyalty', icon: Heart },
      { id: 'offers', label: 'Offers & Coupons', icon: Ticket },
      { id: 'add', label: 'Add New', icon: PlusSquare },
      { id: 'dash', label: 'Analytics & Loyalty', icon: BarChart3 },
      { id: 'reports', label: 'Reports & Exports', icon: FileBarChart },
      { id: 'dayend', label: 'Day End', icon: CheckCircle2 },
    ];
    if (effectiveRole === 'Owner') {
      base.push(
        { id: 'payments', label: 'Finance & Payments', section: 'Owner Administration', icon: IndianRupee },
        { id: 'capital', label: 'Ownership & Capital', icon: Landmark },
        { id: 'vault', label: 'Vault Management', icon: Vault },
        { id: 'whatsapp', label: 'WhatsApp Web', icon: MessageCircle },
        { id: 'staffMgmt', label: 'Staff Management', icon: Users },
        { id: 'activity', label: 'Activity Log', icon: Clock },
        { id: 'dbViewer', label: 'Database Viewer', icon: Database },
        { id: 'settings', label: 'Settings', icon: Settings }
      );
    }
    return base;
  }, [effectiveRole]);

  const mobileBottomNav: Array<{ id: TabId; label: string; icon: typeof Home }> = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'sell', label: 'POS', icon: Receipt },
    { id: 'salesHistory', label: 'Sales', icon: FileText },
    { id: 'items', label: 'Stock', icon: Package },
    { id: 'returns', label: 'Returns', icon: RotateCcw },
  ];

  const opsProps = useMemo(
    () =>
      effectiveUser
        ? {
            user: effectiveUser,
            storeConfig,
            onNavigate: navigate,
            onToast: showToast,
          }
        : null,
    [effectiveUser, storeConfig, navigate, showToast]
  );

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--ink)]">
      {/* Desktop Sidebar */}
      {effectiveUser && (
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-[256px] flex-col border-r border-[var(--border)] bg-[var(--surface)] lg:flex">
          <div
            onClick={() => navigate('home')}
            className="flex h-16 cursor-pointer items-center gap-2.5 border-b border-[var(--border)] px-4"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-base font-extrabold text-white">
              O
            </div>
            <div className="min-w-0">
              <div className="truncate text-[10px] font-bold uppercase tracking-widest text-[var(--accent)]">
                Orbit ERP
              </div>
              <div className="truncate text-sm font-extrabold text-[var(--ink)]">
                {storeConfig.name || 'Ladli Beauty'}
              </div>
              <div className="truncate text-[11px] text-[var(--ink-muted)]">
                {effectiveUser.name} · {effectiveRole}
              </div>
            </div>
          </div>

          <nav className="flex-1 overflow-y-auto px-3 py-3">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <div key={item.id}>
                  {item.section && (
                    <div className="mt-3 mb-1 px-2.5 text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)] first:mt-0">
                      {item.section}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => navigate(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-semibold transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold'
                        : 'text-[var(--ink-muted)] hover:bg-[var(--bg)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                </div>
              );
            })}
          </nav>

          <div className="space-y-2 border-t border-[var(--border)] p-3">
            {user?.role === 'Owner' && staffPreview && (
              <button
                type="button"
                onClick={() => {
                  setStaffPreview(false);
                  showToast('Returned to Owner view');
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-100 px-3 py-2 text-xs font-bold text-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
              >
                <Eye className="h-3.5 w-3.5" />
                Exit Staff Preview
              </button>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold text-[var(--bad)] hover:bg-red-50 dark:hover:bg-red-950/30"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </aside>
      )}

      {/* Mobile Drawer */}
      {effectiveUser && drawerOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setDrawerOpen(false)}
        >
          <aside
            className="flex h-full w-72 flex-col bg-[var(--surface)] p-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between border-b border-[var(--border)] pb-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-sm font-extrabold text-white">
                  O
                </div>
                <div>
                  <div className="text-[10px] font-bold uppercase tracking-widest text-[var(--accent)]">
                    Orbit ERP
                  </div>
                  <div className="text-sm font-extrabold">{storeConfig.name || 'Ladli Beauty'}</div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    {effectiveUser.name} · {effectiveRole}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="rounded-lg border border-[var(--border)] p-1.5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="flex-1 space-y-0.5 overflow-y-auto">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <div key={item.id}>
                    {item.section && (
                      <div className="mt-3 mb-1 px-2 text-[10px] font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                        {item.section}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => navigate(item.id)}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-semibold ${
                        active
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold'
                          : 'text-[var(--ink-muted)] hover:bg-[var(--bg)] hover:text-[var(--ink)]'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  </div>
                );
              })}
            </nav>
            <button
              type="button"
              onClick={handleLogout}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold text-[var(--bad)]"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className={effectiveUser ? 'lg:pl-[256px]' : ''}>
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-3 sm:px-6 lg:h-16">
          <div className="flex min-w-0 items-center gap-2.5">
            {effectiveUser && (
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                aria-label="Open menu"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] lg:hidden"
              >
                <Menu className="h-4 w-4" />
              </button>
            )}
            <span
              onClick={() => (effectiveUser ? navigate('home') : undefined)}
              className="cursor-pointer whitespace-nowrap text-sm font-extrabold tracking-tight text-[var(--ink)] lg:hidden"
            >
              Orbit ERP · {storeConfig.name || 'Ladli Beauty'}
            </span>

            {effectiveUser && (
              <div className="hidden h-9 w-72 items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 sm:flex lg:w-96">
                <Search className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={globalSearch}
                  onChange={(e) => setGlobalSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && globalSearch.trim()) {
                      setInventorySearchPrefill(globalSearch.trim());
                      navigate('items');
                    }
                    if (e.key === 'Escape') setGlobalSearch('');
                  }}
                  placeholder="Search product, SKU or barcode…"
                  className="w-full border-0 bg-transparent text-xs outline-none"
                />
                <kbd className="hidden whitespace-nowrap rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)] md:inline-block">
                  Ctrl K
                </kbd>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {user?.role === 'Owner' && staffPreview && (
              <button
                type="button"
                onClick={() => setStaffPreview(false)}
                className="inline-flex h-9 items-center gap-1 rounded-lg bg-amber-100 px-2.5 text-xs font-bold text-amber-900 dark:bg-amber-950/60 dark:text-amber-200"
              >
                <Eye className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Exit Staff Preview</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              title="Toggle Dark/Light Mode"
              aria-label="Toggle Dark/Light Mode"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:text-[var(--ink)]"
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            {effectiveUser && (
              <>
                <span className="hidden whitespace-nowrap text-xs font-medium text-[var(--ink-muted)] md:inline-block">
                  {effectiveUser.name} · {effectiveRole}
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border)] px-3 text-xs font-semibold text-[var(--bad)] hover:bg-red-50 dark:hover:bg-red-950/30"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Sign Out</span>
                </button>
              </>
            )}
          </div>
        </header>

        <main className="mx-auto max-w-[1440px] px-3 py-4 pb-24 sm:px-6 lg:py-6 lg:pb-12">
          {!authReady ? (
            <div className="mx-auto my-20 max-w-sm rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center text-xs text-[var(--ink-muted)]">
              Connecting to Orbit ERP · {storeConfig.name || 'Ladli Beauty'} Database…
            </div>
          ) : !effectiveUser || !opsProps ? (
            <LoginView pendingUser={pendingUser} authError={authError} onToast={showToast} />
          ) : (
            <>
              {activeTab === 'home' && <OverviewView {...opsProps} />}
              {activeTab === 'sell' && (
                <PosView
                  user={effectiveUser}
                  cats={DEFAULT_CATS}
                  storeConfig={storeConfig}
                  onNavigate={navigate}
                  onToast={showToast}
                  onOpenProductDetail={(item) => setDetailProduct(item)}
                  onOpenQrTag={(item) => setQrTagProduct(item)}
                />
              )}
              {activeTab === 'items' && (
                <InventoryView
                  user={effectiveUser}
                  cats={DEFAULT_CATS}
                  storeConfig={storeConfig}
                  initialSearch={inventorySearchPrefill}
                  onToast={showToast}
                  onOpenProductDetail={(item) => setDetailProduct(item)}
                  onOpenQrTag={(item) => setQrTagProduct(item)}
                />
              )}
              {activeTab === 'returns' && <ReturnsView {...opsProps} />}
              {activeTab === 'offers' && <OffersView {...opsProps} />}
              {activeTab === 'salesHistory' && <SalesHistoryView {...opsProps} />}
              {activeTab === 'bookings' && <BookingsView {...opsProps} />}
              {activeTab === 'customers' && <CustomersView {...opsProps} />}
              {activeTab === 'suppliers' && <SuppliersView {...opsProps} />}
              {activeTab === 'purchases' && <PurchasesView {...opsProps} />}
              {activeTab === 'stockAudit' && <StockAuditView {...opsProps} />}
              {activeTab === 'dash' && <AnalyticsView {...opsProps} />}
              {activeTab === 'reports' && <ReportsView {...opsProps} />}
              {activeTab === 'add' && (
                <AddHubView
                  {...opsProps}
                  onOpenExpense={() => {
                    setFinanceJump((prev) => ({
                      step: 'transactions',
                      category: 'expense',
                      key: prev.key + 1,
                    }));
                    setActiveTab('payments');
                  }}
                />
              )}
              {activeTab === 'dayend' && (
                <DayEndView user={effectiveUser} onToast={showToast} />
              )}
              {activeTab === 'payments' && (
                <PaymentsView
                  key={financeJump.key}
                  {...opsProps}
                  initialStep={financeJump.step}
                  initialCategory={financeJump.category}
                />
              )}
              {activeTab === 'capital' && <CapitalView {...opsProps} />}
              {activeTab === 'vault' && <VaultView {...opsProps} />}
              {activeTab === 'whatsapp' && <WhatsappView {...opsProps} />}
              {activeTab === 'staffMgmt' && <StaffMgmtView {...opsProps} />}
              {activeTab === 'activity' && <ActivityView {...opsProps} />}
              {activeTab === 'dbViewer' && <DbViewerView {...opsProps} />}
              {activeTab === 'settings' && (
                <SettingsView
                  {...opsProps}
                  onToggleTheme={() => setDark((d) => !d)}
                  onToggleStaffPreview={() => {
                    setStaffPreview((p) => {
                      const next = !p;
                      if (next) setActiveTab('home');
                      return next;
                    });
                  }}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      {effectiveUser && (
        <nav className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur lg:hidden">
          {mobileBottomNav.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                className={`flex min-h-[52px] flex-col items-center justify-center gap-0.5 text-[10px] font-bold ${
                  active ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Modals */}
      <ProductDetailModal
        item={detailProduct}
        onClose={() => setDetailProduct(null)}
        onPrintTag={(item) => setQrTagProduct(item)}
      />
      <QrTagModal
        item={qrTagProduct}
        user={effectiveUser}
        onClose={() => setQrTagProduct(null)}
        onToast={showToast}
      />

      {/* Toast */}
      {toastMsg && (
        <div className="fixed bottom-16 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white shadow-lg dark:bg-neutral-100 dark:text-neutral-900 lg:bottom-6">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
