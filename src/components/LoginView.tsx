import { useState, type FormEvent } from 'react';
import { cfSignIn, cfSignOut, cfSignUp } from '../lib/cfClient';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  IconButton,
  InputAdornment,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
  alpha,
  useTheme,
} from '@mui/material';
import { Capacitor } from '@capacitor/core';
import {
  Download,
  Eye,
  EyeOff,
  Gem,
  KeyRound,
  LogOut,
  Mail,
  MessageCircle,
  QrCode,
  Receipt,
  ShieldAlert,
  Store,
  User,
  UserPlus,
} from 'lucide-react';
import type { UserSession } from '../types/erp';
import { auth, formatAccountHandle, resolveAuthEmail } from '../lib/firebase';

interface LoginViewProps {
  pendingUser?: UserSession | null;
  authError?: string;
  onToast: (msg: string) => void;
}

function mapFirebaseAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Authentication failed');
  if (raw.includes('auth/operation-not-allowed')) {
    return 'Email/Password sign-in is disabled in Firebase Console. Enable it under Authentication -> Sign-in method -> Email/Password.';
  }
  if (
    raw.includes('auth/invalid-credential') ||
    raw.includes('auth/wrong-password') ||
    raw.includes('auth/user-not-found')
  ) {
    return 'Invalid username or password.';
  }
  if (raw.includes('auth/email-already-in-use')) {
    return 'That username is already registered. Switch to Sign In instead.';
  }
  if (raw.includes('auth/weak-password')) {
    return 'Password must be at least 6 characters long.';
  }
  if (raw.includes('auth/invalid-email')) {
    return 'Enter a valid username (letters, numbers, ., _, -) or email.';
  }
  return raw;
}

export function LoginView({ pendingUser, authError, onToast }: LoginViewProps) {
  const theme = useTheme();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [resetMessage, setResetMessage] = useState('');
  const [localError, setLocalError] = useState('');

  const handleForgotPassword = async () => {
    setLocalError('');
    setResetMessage('');
    const raw = username.trim();
    if (!raw) {
      setLocalError('Enter your email address in the Username field first.');
      return;
    }
    if (!raw.includes('@')) {
      setLocalError(
        'Short counter usernames (without @email.com) have no email inbox. Ask the Store Owner to reset or recreate your staff login.'
      );
      return;
    }
    const resolvedEmail = resolveAuthEmail(raw);
    if (!resolvedEmail) {
      setLocalError('Enter a valid email address.');
      return;
    }
    setResetLoading(true);
    try {
      setResetMessage(
        `Password resets are managed by your Store Owner in Staff Management (Cloudflare D1). Contact the owner for ${resolvedEmail}.`
      );
      onToast('Ask the Store Owner to reset your password in Staff Management');
    } finally {
      setResetLoading(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError('');
    setResetMessage('');

    const resolvedEmail = resolveAuthEmail(username);
    if (!resolvedEmail) {
      setLocalError('Enter a valid username or email address.');
      return;
    }
    if (password.length < 6) {
      setLocalError('Password must be at least 6 characters.');
      return;
    }

    if (mode === 'signup') {
      if (!fullName.trim()) {
        setLocalError('Enter your full name.');
        return;
      }
      if (password !== confirmPassword) {
        setLocalError('Passwords do not match.');
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === 'signin') {
        await cfSignIn(username.trim(), password);
      } else {
        await cfSignUp(username.trim(), password, fullName.trim());
        onToast('Account created and signed in');
      }
    } catch (err) {
      const msg = mapFirebaseAuthError(err);
      setLocalError(msg);
      onToast(msg);
    } finally {
      setLoading(false);
    }
  };

  if (pendingUser && !pendingUser.active) {
    return (
      <Card sx={{ mx: 'auto', my: 6, maxWidth: 460 }}>
        <CardContent sx={{ p: 3.5 }}>
          <Stack direction="row" spacing={2} sx={{ alignItems: 'center', mb: 2.5 }}>
            <Avatar
              variant="rounded"
              sx={{
                width: 44,
                height: 44,
                bgcolor: alpha(theme.palette.warning.main, 0.14),
                color: 'warning.main',
              }}
            >
              <ShieldAlert size={22} />
            </Avatar>
            <Box>
              <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
                Access Pending Owner Approval
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Orbit ERP · Ladli Beauty · Sikandra, Agra
              </Typography>
            </Box>
          </Stack>
          <Divider sx={{ mb: 2.5 }} />
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5, lineHeight: 1.65 }}>
            Signed in as{' '}
            <Box component="span" className="font-data" sx={{ fontWeight: 700, color: 'text.primary' }}>
              {formatAccountHandle(pendingUser.email)}
            </Box>
            . Your staff account has been created and is waiting for the store owner to activate it.
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3, lineHeight: 1.65 }}>
            Ask the store owner to approve your username in <strong>Staff Management</strong>, then sign in again.
          </Typography>
          <Button
            fullWidth
            variant="outlined"
            color="error"
            startIcon={<LogOut size={16} />}
            onClick={() => cfSignOut()}
            sx={{ py: 1.1 }}
          >
            Sign Out &amp; Switch User
          </Button>
        </CardContent>
      </Card>
    );
  }

  const displayError = localError || authError;

  return (
    <Card
      sx={{
        mx: 'auto',
        my: { xs: 2, md: 5 },
        maxWidth: 920,
        overflow: 'hidden',
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', md: '1fr 1.08fr' },
      }}
    >
      {/* Left Brand Showcase */}
      <Box
        sx={{
          p: { xs: 3, md: 4 },
          color: '#ffffff',
          background: `linear-gradient(145deg, ${theme.palette.primary.main} 0%, ${theme.palette.primary.dark} 55%, #3b1025 100%)`,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: 3,
        }}
      >
        <Box>
          <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', mb: 3 }}>
            <Avatar
              variant="rounded"
              sx={{
                width: 44,
                height: 44,
                bgcolor: 'rgba(255,255,255,0.16)',
                backdropFilter: 'blur(6px)',
                border: '1px solid rgba(255,255,255,0.25)',
              }}
            >
              <Store size={22} color="#ffffff" />
            </Avatar>
            <Box>
              <Typography variant="h6" sx={{ fontWeight: 800, lineHeight: 1.15 }}>
                Orbit ERP
              </Typography>
              <Typography variant="caption" sx={{ opacity: 0.85 }}>
                Ladli Beauty · Sikandra, Agra
              </Typography>
            </Box>
          </Stack>

          <Typography variant="h4" sx={{ fontWeight: 800, mb: 1.5, lineHeight: 1.2 }}>
            Retail POS, Bridal Studio &amp; Cloud Finance
          </Typography>
          <Typography variant="body2" sx={{ opacity: 0.88, lineHeight: 1.65 }}>
            Unified store operations for cosmetics, imitation jewellery, bridal rentals, barcode tagging, and WhatsApp customer engagement.
          </Typography>
        </Box>

        <Stack spacing={1.25}>
          {[
            { icon: Receipt, label: 'Fast POS Billing & Split Cash/UPI' },
            { icon: QrCode, label: 'Barcode & QR Inventory Tagging' },
            { icon: Gem, label: 'Bridal Studio Orders & Rentals' },
            { icon: MessageCircle, label: 'WhatsApp Receipt & Wish Automation' },
          ].map((feat) => {
            const Icon = feat.icon;
            return (
              <Stack
                key={feat.label}
                direction="row"
                spacing={1.25}
                sx={{
                  alignItems: 'center',
                  px: 1.5,
                  py: 1,
                  borderRadius: 2.5,
                  bgcolor: 'rgba(255,255,255,0.1)',
                  border: '1px solid rgba(255,255,255,0.14)',
                }}
              >
                <Icon size={16} />
                <Typography variant="caption" sx={{ fontWeight: 600 }}>
                  {feat.label}
                </Typography>
              </Stack>
            );
          })}
        </Stack>
      </Box>

      {/* Right Auth Form */}
      <CardContent sx={{ p: { xs: 3, md: 4 }, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
        <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
          <Typography variant="h6" sx={{ fontWeight: 800 }}>
            {mode === 'signin' ? 'Welcome back' : 'Create store account'}
          </Typography>
          <Chip size="small" label="Cloud Sync" color="primary" variant="outlined" />
        </Stack>

        <Tabs
          value={mode}
          onChange={(_e, val: 'signin' | 'signup') => {
            setMode(val);
            setLocalError('');
          }}
          variant="fullWidth"
          sx={{
            mb: 3,
            bgcolor: 'background.default',
            borderRadius: 2.5,
            p: 0.5,
            minHeight: 40,
            '& .MuiTabs-indicator': { display: 'none' },
            '& .MuiTab-root': {
              minHeight: 36,
              borderRadius: 2,
              textTransform: 'none',
              fontWeight: 700,
              fontSize: 13,
            },
            '& .Mui-selected': {
              bgcolor: 'background.paper',
              color: 'primary.main',
              boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
            },
          }}
        >
          <Tab value="signin" icon={<KeyRound size={15} />} iconPosition="start" label="Sign In" />
          <Tab value="signup" icon={<UserPlus size={15} />} iconPosition="start" label="Create Account" />
        </Tabs>

        <Box component="form" onSubmit={handleSubmit}>
          <Stack spacing={2}>
            <TextField
              label="Username or Email"
              autoComplete="username"
              required
              fullWidth
              size="small"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. himanshu or staff1"
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <User size={16} />
                    </InputAdornment>
                  ),
                },
              }}
            />

            {mode === 'signup' && (
              <TextField
                label="Full Name"
                autoComplete="name"
                required
                fullWidth
                size="small"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Himanshu Sharma"
              />
            )}

            <TextField
              label="Password"
              type={showPassword ? 'text' : 'password'}
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              required
              fullWidth
              size="small"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              slotProps={{
                htmlInput: { minLength: 6 },
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <KeyRound size={16} />
                    </InputAdornment>
                  ),
                  endAdornment: (
                    <InputAdornment position="end">
                      <IconButton
                        size="small"
                        onClick={() => setShowPassword((s) => !s)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                      >
                        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                      </IconButton>
                    </InputAdornment>
                  ),
                },
              }}
            />

            {mode === 'signup' && (
              <TextField
                label="Confirm Password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                fullWidth
                size="small"
                slotProps={{ htmlInput: { minLength: 6 } }}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
              />
            )}

            {mode === 'signin' && (
              <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button
                  size="small"
                  variant="text"
                  disabled={resetLoading}
                  onClick={handleForgotPassword}
                  startIcon={<Mail size={13} />}
                  sx={{ fontSize: 12 }}
                >
                  {resetLoading ? 'Sending Reset Link…' : 'Forgot Password?'}
                </Button>
              </Box>
            )}

            {resetMessage && (
              <Alert severity="success" sx={{ borderRadius: 2.5, fontSize: 12 }}>
                {resetMessage}
              </Alert>
            )}

            {displayError && (
              <Alert severity="error" sx={{ borderRadius: 2.5, fontSize: 12 }}>
                {displayError}
              </Alert>
            )}

            <Button
              type="submit"
              variant="contained"
              fullWidth
              size="large"
              disabled={loading}
              startIcon={
                loading ? (
                  <CircularProgress size={16} color="inherit" />
                ) : mode === 'signin' ? (
                  <KeyRound size={17} />
                ) : (
                  <UserPlus size={17} />
                )
              }
              sx={{ py: 1.25 }}
            >
              {loading
                ? mode === 'signin'
                  ? 'Signing In…'
                  : 'Creating Account…'
                : mode === 'signin'
                  ? 'Sign In'
                  : 'Create Account & Sign In'}
            </Button>
          </Stack>
        </Box>

        <Divider sx={{ my: 2.5, borderStyle: 'dashed' }} />
        <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.6 }}>
          {mode === 'signup'
            ? 'The very first account created automatically becomes the Store Owner. Invited staff usernames unlock POS and inventory immediately; new uninvited usernames wait for owner approval.'
            : 'Sign in using your store username and password. Need an account? Switch to Create Account above.'}
        </Typography>

        {!Capacitor.isNativePlatform() && (
          <Button
            component="a"
            href="/orbit-erp.apk"
            download="orbit-erp.apk"
            variant="outlined"
            size="small"
            fullWidth
            startIcon={<Download size={15} />}
            sx={{ mt: 2 }}
          >
            Download Android App (.apk)
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
