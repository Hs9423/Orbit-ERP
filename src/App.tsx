import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { cfSignOut, onCfAuthStateChanged } from './lib/cfClient';
import {
  Alert,
  AppBar,
  Avatar,
  BottomNavigation,
  BottomNavigationAction,
  Box,
  Button,
  Chip,
  Dialog,
  DialogContent,
  Divider,
  Drawer,
  IconButton,
  InputAdornment,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  Paper,
  Snackbar,
  Stack,
  TextField,
  ThemeProvider,
  Toolbar,
  Tooltip,
  Typography,
  alpha,
} from '@mui/material';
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
  Sparkles,
  ArrowRight,
  Command,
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
import { setWaApiBase } from './lib/whatsapp';
import { buildOrbitMuiTheme } from './theme/muiTheme';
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
  keywords?: string;
  icon: typeof Home;
}

const DRAWER_WIDTH = 264;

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

  const muiTheme = useMemo(() => buildOrbitMuiTheme(dark ? 'dark' : 'light'), [dark]);

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<UserSession | null>(null);
  const [pendingUser, setPendingUser] = useState<UserSession | null>(null);
  const [authError, setAuthError] = useState('');
  const [staffPreview, setStaffPreview] = useState(false);
  const [storeConfig, setStoreConfig] = useState<StoreConfig>(DEFAULT_STORE_CONFIG);

  const [activeTab, setActiveTab] = useState<TabId>('home');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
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
  const commandInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

  const lastAuthUidRef = useRef<string | null>(null);

  useEffect(() => {
    testConnection();
    const unsub = onCfAuthStateChanged(auth, async (fbUser) => {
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
      if (cfg.waBridgeUrl !== undefined) {
        setWaApiBase(cfg.waBridgeUrl);
      }
    });
  }, [user?.active]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (user?.active) {
          setCommandOpen((open) => !open);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user?.active]);

  useEffect(() => {
    if (commandOpen) {
      const id = window.setTimeout(() => commandInputRef.current?.focus(), 60);
      return () => window.clearTimeout(id);
    }
  }, [commandOpen]);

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
        setCommandOpen(false);
        return;
      }
      if (tab === 'payments') {
        setFinanceJump((prev) => ({ step: null, category: 'income', key: prev.key }));
      }
      setActiveTab(tab);
      setDrawerOpen(false);
      setCommandOpen(false);
    },
    [effectiveUser, effectiveRole, showToast]
  );

  const handleLogout = async () => {
    try {
      clearFirestoreSessionCache();
      await cfSignOut();
      setDrawerOpen(false);
      setCommandOpen(false);
      setStaffPreview(false);
      setActiveTab('home');
      showToast('Signed out');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Sign-out failed');
    }
  };

  const navItems = useMemo<NavEntry[]>(() => {
    const base: NavEntry[] = [
      { id: 'home', label: 'Overview', section: 'Store Operations', keywords: 'dashboard home kpi', icon: Home },
      { id: 'sell', label: 'POS & Billing', keywords: 'checkout invoice bill cart', icon: Receipt },
      { id: 'salesHistory', label: 'Sales History', keywords: 'bills receipts void', icon: FileText },
      { id: 'returns', label: 'Returns & Credits', keywords: 'refund exchange credit note', icon: RotateCcw },
      { id: 'items', label: 'Products & Inventory', keywords: 'sku barcode stock catalog', icon: Package },
      { id: 'purchases', label: 'Purchases & GRN', keywords: 'stock in supplier bill', icon: Download },
      { id: 'stockAudit', label: 'Stock Count', keywords: 'audit reconcile', icon: ClipboardCheck },
      { id: 'suppliers', label: 'Supplier Details', keywords: 'vendor', icon: Truck },
      { id: 'bookings', label: 'Bridal Studio', section: 'Customers & Insights', keywords: 'rental lehenga jewellery appointment', icon: Gem },
      { id: 'customers', label: 'Customers & Loyalty', keywords: 'crm birthday anniversary points', icon: Heart },
      { id: 'offers', label: 'Offers & Coupons', keywords: 'promo discount festival', icon: Ticket },
      { id: 'add', label: 'Add New', keywords: 'quick create expense', icon: PlusSquare },
      { id: 'dash', label: 'Analytics & Loyalty', keywords: 'charts trends margin', icon: BarChart3 },
      { id: 'reports', label: 'Reports & Exports', keywords: 'csv pdf backup', icon: FileBarChart },
      { id: 'dayend', label: 'Day End', keywords: 'closing cash upi tally', icon: CheckCircle2 },
    ];
    if (effectiveRole === 'Owner') {
      base.push(
        { id: 'payments', label: 'Finance & Payments', section: 'Owner Administration', keywords: 'ledger income expense bank', icon: IndianRupee },
        { id: 'capital', label: 'Ownership & Capital', keywords: 'partners loans equity', icon: Landmark },
        { id: 'vault', label: 'Vault Management', keywords: 'safe cash reserve', icon: Vault },
        { id: 'whatsapp', label: 'WhatsApp Web', keywords: 'qr broadcast messages', icon: MessageCircle },
        { id: 'staffMgmt', label: 'Staff Management', keywords: 'users roles approval', icon: Users },
        { id: 'activity', label: 'Activity Log', keywords: 'audit trail', icon: Clock },
        { id: 'dbViewer', label: 'Database Viewer', keywords: 'firestore records', icon: Database },
        { id: 'settings', label: 'Settings', keywords: 'store config theme', icon: Settings }
      );
    }
    return base;
  }, [effectiveRole]);

  const activeNavEntry = useMemo(
    () => navItems.find((item) => item.id === activeTab) || navItems[0],
    [navItems, activeTab]
  );

  const filteredCommandItems = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    if (!q) return navItems;
    return navItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.section && item.section.toLowerCase().includes(q)) ||
        (item.keywords && item.keywords.toLowerCase().includes(q))
    );
  }, [navItems, globalSearch]);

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

  const renderDrawerContent = (isMobile = false) => {
    if (!effectiveUser) return null;
    const initials = (effectiveUser.name || 'O')
      .split(/\s+/)
      .map((s) => s[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();

    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <Box
          onClick={() => navigate('home')}
          sx={{
            px: 2,
            py: 1.75,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 1.5,
            cursor: 'pointer',
            borderBottom: 1,
            borderColor: 'divider',
          }}
        >
          <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', minWidth: 0 }}>
            <Avatar
              variant="rounded"
              sx={{
                width: 38,
                height: 38,
                borderRadius: 2.5,
                background: `linear-gradient(135deg, ${muiTheme.palette.primary.main}, ${muiTheme.palette.secondary.main})`,
                fontWeight: 800,
                fontSize: 16,
              }}
            >
              O
            </Avatar>
            <Box sx={{ minWidth: 0 }}>
              <Typography
                variant="caption"
                sx={{
                  display: 'block',
                  fontWeight: 800,
                  letterSpacing: '0.1em',
                  textTransform: 'uppercase',
                  color: 'primary.main',
                  lineHeight: 1.1,
                }}
              >
                Orbit ERP
              </Typography>
              <Typography variant="subtitle2" noWrap sx={{ fontWeight: 800 }}>
                {storeConfig.name || 'Ladli Beauty'}
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block' }}>
                {effectiveUser.name} · {effectiveRole}
              </Typography>
            </Box>
          </Stack>
          {isMobile && (
            <IconButton
              size="small"
              onClick={(e) => {
                e.stopPropagation();
                setDrawerOpen(false);
              }}
              aria-label="Close navigation"
            >
              <X size={16} />
            </IconButton>
          )}
        </Box>

        <List dense sx={{ flex: 1, overflowY: 'auto', px: 1.25, py: 1.25 }}>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <Box key={item.id}>
                {item.section && (
                  <ListSubheader
                    disableSticky
                    sx={{
                      bgcolor: 'transparent',
                      fontSize: 10,
                      fontWeight: 800,
                      letterSpacing: '0.08em',
                      textTransform: 'uppercase',
                      color: 'text.secondary',
                      lineHeight: '28px',
                      mt: 1,
                      px: 1.25,
                    }}
                  >
                    {item.section}
                  </ListSubheader>
                )}
                <ListItemButton
                  selected={active}
                  onClick={() => navigate(item.id)}
                  aria-current={active ? 'page' : undefined}
                  sx={{ py: 0.75, px: 1.25 }}
                >
                  <ListItemIcon sx={{ minWidth: 30, color: active ? 'primary.main' : 'text.secondary' }}>
                    <Icon size={16} />
                  </ListItemIcon>
                  <ListItemText
                    primary={item.label}
                    slotProps={{
                      primary: {
                        noWrap: true,
                        sx: {
                          fontSize: 12.5,
                          fontWeight: active ? 700 : 600,
                        },
                      },
                    }}
                  />
                </ListItemButton>
              </Box>
            );
          })}
        </List>

        <Divider />
        <Box sx={{ p: 1.5 }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1.25, px: 0.5 }}>
            <Avatar
              sx={{
                width: 28,
                height: 28,
                fontSize: 11,
                fontWeight: 800,
                bgcolor: alpha(muiTheme.palette.primary.main, 0.14),
                color: 'primary.main',
              }}
            >
              {initials}
            </Avatar>
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography variant="caption" noWrap sx={{ display: 'block', fontWeight: 700 }}>
                {effectiveUser.name}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: 10 }}>
                {effectiveRole} Session
              </Typography>
            </Box>
            <Chip
              size="small"
              label={effectiveRole}
              color={effectiveRole === 'Owner' ? 'primary' : 'default'}
              variant="outlined"
              sx={{ height: 20, fontSize: 10 }}
            />
          </Stack>

          <Stack spacing={1}>
            {!Capacitor.isNativePlatform() && (
              <Button
                fullWidth
                size="small"
                variant="outlined"
                component="a"
                href="/orbit-erp.apk"
                download="orbit-erp.apk"
                startIcon={<Download size={14} />}
              >
                Android App (.apk)
              </Button>
            )}
            {user?.role === 'Owner' && staffPreview && (
              <Button
                fullWidth
                size="small"
                variant="contained"
                color="warning"
                startIcon={<Eye size={14} />}
                onClick={() => {
                  setStaffPreview(false);
                  showToast('Returned to Owner view');
                }}
              >
                Exit Staff Preview
              </Button>
            )}
            <Button
              fullWidth
              size="small"
              variant="outlined"
              color="error"
              startIcon={<LogOut size={14} />}
              onClick={handleLogout}
            >
              Sign Out
            </Button>
          </Stack>
        </Box>
      </Box>
    );
  };

  return (
    <ThemeProvider theme={muiTheme}>
      <Box
        sx={{
          minHeight: '100vh',
          bgcolor: 'background.default',
          color: 'text.primary',
        }}
      >
        {/* Desktop Permanent Drawer */}
        {effectiveUser && (
          <Drawer
            variant="permanent"
            sx={{
              display: { xs: 'none', lg: 'block' },
              '& .MuiDrawer-paper': {
                width: DRAWER_WIDTH,
                boxSizing: 'border-box',
                bgcolor: 'background.paper',
                borderRight: 1,
                borderColor: 'divider',
              },
            }}
            open
          >
            {renderDrawerContent(false)}
          </Drawer>
        )}

        {/* Mobile Temporary Drawer */}
        {effectiveUser && (
          <Drawer
            variant="temporary"
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            ModalProps={{ keepMounted: true }}
            sx={{
              display: { xs: 'block', lg: 'none' },
              '& .MuiDrawer-paper': {
                width: 288,
                boxSizing: 'border-box',
                bgcolor: 'background.paper',
              },
            }}
          >
            {renderDrawerContent(true)}
          </Drawer>
        )}

        {/* Main Column */}
        <Box
          sx={{
            pl: { lg: effectiveUser ? `${DRAWER_WIDTH}px` : 0 },
            minHeight: '100vh',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <AppBar
            position="sticky"
            color="default"
            elevation={0}
            sx={{
              bgcolor: alpha(muiTheme.palette.background.paper, 0.86),
              backdropFilter: 'blur(12px)',
              borderBottom: 1,
              borderColor: 'divider',
              color: 'text.primary',
            }}
          >
            <Toolbar
              sx={{
                minHeight: { xs: 58, lg: 64 },
                px: { xs: 1.5, sm: 3 },
                justifyContent: 'space-between',
                gap: 1.5,
              }}
            >
              <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center', minWidth: 0, flex: 1 }}>
                {effectiveUser && (
                  <IconButton
                    onClick={() => setDrawerOpen(true)}
                    aria-label="Open menu"
                    size="small"
                    sx={{
                      display: { lg: 'none' },
                      border: 1,
                      borderColor: 'divider',
                      borderRadius: 2,
                    }}
                  >
                    <Menu size={18} />
                  </IconButton>
                )}

                <Box
                  onClick={() => (effectiveUser ? navigate('home') : undefined)}
                  sx={{ cursor: effectiveUser ? 'pointer' : 'default', minWidth: 0 }}
                >
                  <Typography
                    variant="subtitle2"
                    noWrap
                    sx={{ fontWeight: 800, display: { xs: 'block', lg: 'none' } }}
                  >
                    Orbit ERP · {storeConfig.name || 'Ladli Beauty'}
                  </Typography>
                  {effectiveUser && (
                    <Stack
                      direction="row"
                      spacing={1}
                      sx={{ alignItems: 'center', display: { xs: 'none', lg: 'flex' } }}
                    >
                      <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
                        {activeNavEntry?.label || 'Overview'}
                      </Typography>
                      <Chip
                        size="small"
                        label="Live Sync"
                        color="success"
                        variant="outlined"
                        sx={{ height: 22, fontSize: 10.5 }}
                      />
                    </Stack>
                  )}
                </Box>

                {effectiveUser && (
                  <Button
                    variant="outlined"
                    size="small"
                    onClick={() => setCommandOpen(true)}
                    startIcon={<Search size={14} />}
                    sx={{
                      display: { xs: 'none', sm: 'inline-flex' },
                      ml: { lg: 2 },
                      width: { sm: 250, md: 340 },
                      justifyContent: 'space-between',
                      color: 'text.secondary',
                      borderColor: 'divider',
                      bgcolor: 'background.default',
                      fontWeight: 500,
                      px: 1.5,
                      py: 0.75,
                    }}
                    endIcon={
                      <Chip
                        size="small"
                        label="Ctrl K"
                        sx={{
                          height: 20,
                          fontSize: 10,
                          bgcolor: 'background.paper',
                          border: 1,
                          borderColor: 'divider',
                        }}
                      />
                    }
                  >
                    <Box component="span" sx={{ flex: 1, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      Search pages, SKU or barcode…
                    </Box>
                  </Button>
                )}
              </Stack>

              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexShrink: 0 }}>
                {effectiveUser && (
                  <>
                    <Tooltip title="Quick Search & Command Palette (Ctrl+K)">
                      <IconButton
                        size="small"
                        onClick={() => setCommandOpen(true)}
                        sx={{
                          display: { sm: 'none' },
                          border: 1,
                          borderColor: 'divider',
                          borderRadius: 2,
                        }}
                      >
                        <Search size={16} />
                      </IconButton>
                    </Tooltip>

                    <Button
                      variant="contained"
                      size="small"
                      startIcon={<Receipt size={15} />}
                      onClick={() => navigate('sell')}
                      sx={{
                        display: { xs: 'none', sm: 'inline-flex' },
                        px: 1.75,
                        height: 36,
                      }}
                    >
                      Quick POS
                    </Button>
                  </>
                )}

                {user?.role === 'Owner' && staffPreview && (
                  <Button
                    size="small"
                    variant="contained"
                    color="warning"
                    startIcon={<Eye size={14} />}
                    onClick={() => setStaffPreview(false)}
                    sx={{ height: 36 }}
                  >
                    <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                      Exit Staff Preview
                    </Box>
                  </Button>
                )}

                <Tooltip title={dark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}>
                  <IconButton
                    onClick={() => setDark((d) => !d)}
                    aria-label="Toggle Dark/Light Mode"
                    size="small"
                    sx={{
                      width: 36,
                      height: 36,
                      border: 1,
                      borderColor: 'divider',
                      borderRadius: 2,
                      bgcolor: 'background.paper',
                    }}
                  >
                    {dark ? <Sun size={16} /> : <Moon size={16} />}
                  </IconButton>
                </Tooltip>

                {effectiveUser && (
                  <Tooltip title="Sign Out">
                    <IconButton
                      onClick={handleLogout}
                      aria-label="Sign Out"
                      size="small"
                      color="error"
                      sx={{
                        width: 36,
                        height: 36,
                        border: 1,
                        borderColor: 'divider',
                        borderRadius: 2,
                      }}
                    >
                      <LogOut size={16} />
                    </IconButton>
                  </Tooltip>
                )}
              </Stack>
            </Toolbar>
          </AppBar>

          <Box
            component="main"
            sx={{
              width: '100%',
              maxWidth: 1440,
              mx: 'auto',
              px: { xs: 1.5, sm: 3 },
              pt: { xs: 2, lg: 3 },
              pb: { xs: 11, lg: 6 },
              flex: 1,
            }}
          >
            {!authReady ? (
              <Paper
                variant="outlined"
                sx={{
                  mx: 'auto',
                  my: 10,
                  maxWidth: 400,
                  p: 4,
                  textAlign: 'center',
                  borderRadius: 4,
                }}
              >
                <Sparkles size={24} style={{ margin: '0 auto 8px', opacity: 0.8 }} />
                <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                  Connecting to Orbit ERP
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Syncing {storeConfig.name || 'Ladli Beauty'} Cloud Database…
                </Typography>
              </Paper>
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
          </Box>
        </Box>

        {/* Mobile Bottom Navigation */}
        {effectiveUser && (
          <Paper
            elevation={4}
            sx={{
              position: 'fixed',
              bottom: 0,
              left: 0,
              right: 0,
              zIndex: 20,
              display: { xs: 'block', lg: 'none' },
              borderTop: 1,
              borderColor: 'divider',
            }}
          >
            <BottomNavigation
              showLabels
              value={mobileBottomNav.some((n) => n.id === activeTab) ? activeTab : false}
              onChange={(_e, nextTab: TabId) => navigate(nextTab)}
              sx={{ height: 58, bgcolor: 'background.paper' }}
            >
              {mobileBottomNav.map((item) => {
                const Icon = item.icon;
                return (
                  <BottomNavigationAction
                    key={item.id}
                    value={item.id}
                    label={item.label}
                    icon={<Icon size={17} />}
                    sx={{
                      minWidth: 0,
                      '&.Mui-selected': { color: 'primary.main' },
                    }}
                  />
                );
              })}
            </BottomNavigation>
          </Paper>
        )}

        {/* Command Palette Dialog (Ctrl+K) */}
        <Dialog
          open={commandOpen}
          onClose={() => setCommandOpen(false)}
          fullWidth
          maxWidth="sm"
        >
          <DialogContent sx={{ p: 2 }}>
            <TextField
              inputRef={commandInputRef}
              fullWidth
              size="small"
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && globalSearch.trim()) {
                  if (filteredCommandItems.length === 1) {
                    navigate(filteredCommandItems[0].id);
                  } else {
                    setInventorySearchPrefill(globalSearch.trim());
                    navigate('items');
                  }
                }
              }}
              placeholder="Jump to module or press Enter to search Inventory by product/SKU/barcode…"
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <Command size={16} />
                    </InputAdornment>
                  ),
                  endAdornment: globalSearch ? (
                    <InputAdornment position="end">
                      <IconButton size="small" onClick={() => setGlobalSearch('')}>
                        <X size={14} />
                      </IconButton>
                    </InputAdornment>
                  ) : null,
                },
              }}
            />

            {globalSearch.trim() && (
              <Button
                fullWidth
                variant="outlined"
                size="small"
                endIcon={<ArrowRight size={14} />}
                onClick={() => {
                  setInventorySearchPrefill(globalSearch.trim());
                  navigate('items');
                }}
                sx={{ mt: 1.25, justifyContent: 'space-between' }}
              >
                <span>
                  Search Inventory for &ldquo;{globalSearch.trim()}&rdquo;
                </span>
              </Button>
            )}

            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mt: 1.5, mb: 1 }}>
              <Chip
                size="small"
                icon={<Receipt size={13} />}
                label="New POS Bill"
                onClick={() => navigate('sell')}
                clickable
                color="primary"
                variant="outlined"
              />
              <Chip
                size="small"
                icon={<Gem size={13} />}
                label="Bridal Studio"
                onClick={() => navigate('bookings')}
                clickable
                variant="outlined"
              />
              <Chip
                size="small"
                icon={<CheckCircle2 size={13} />}
                label="Close Day End"
                onClick={() => navigate('dayend')}
                clickable
                variant="outlined"
              />
              <Chip
                size="small"
                icon={dark ? <Sun size={13} /> : <Moon size={13} />}
                label={dark ? 'Light Theme' : 'Dark Theme'}
                onClick={() => setDark((d) => !d)}
                clickable
                variant="outlined"
              />
            </Stack>

            <Divider sx={{ my: 1 }} />

            <List dense sx={{ maxHeight: 300, overflowY: 'auto', p: 0 }}>
              {filteredCommandItems.map((item) => {
                const Icon = item.icon;
                return (
                  <ListItemButton
                    key={item.id}
                    selected={activeTab === item.id}
                    onClick={() => navigate(item.id)}
                  >
                    <ListItemIcon sx={{ minWidth: 32 }}>
                      <Icon size={16} />
                    </ListItemIcon>
                    <ListItemText
                      primary={item.label}
                      secondary={item.section}
                      slotProps={{
                        primary: { sx: { fontSize: 13, fontWeight: 700 } },
                        secondary: { sx: { fontSize: 11 } },
                      }}
                    />
                  </ListItemButton>
                );
              })}
            </List>
          </DialogContent>
        </Dialog>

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

        {/* MUI Snackbar Toast */}
        <Snackbar
          open={Boolean(toastMsg)}
          autoHideDuration={3400}
          onClose={() => setToastMsg('')}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
          sx={{ mb: { xs: 7, lg: 1 } }}
        >
          <Alert
            onClose={() => setToastMsg('')}
            severity="info"
            variant="filled"
            sx={{ borderRadius: 2.5, fontWeight: 600, fontSize: 12.5 }}
          >
            {toastMsg}
          </Alert>
        </Snackbar>
      </Box>
    </ThemeProvider>
  );
}
