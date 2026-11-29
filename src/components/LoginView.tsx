import { useState, type FormEvent } from 'react';
import {
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { Eye, EyeOff, KeyRound, LogOut, Mail, ShieldAlert, Store, UserPlus } from 'lucide-react';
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
      await sendPasswordResetEmail(auth, resolvedEmail);
      const msg = `Password reset link sent to ${resolvedEmail}. Check your inbox or spam folder.`;
      setResetMessage(msg);
      onToast('Password reset email sent');
    } catch (err) {
      const msg = mapFirebaseAuthError(err);
      setLocalError(msg);
      onToast(msg);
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
        await signInWithEmailAndPassword(auth, resolvedEmail, password);
      } else {
        const cred = await createUserWithEmailAndPassword(auth, resolvedEmail, password);
        if (fullName.trim()) {
          await updateProfile(cred.user, { displayName: fullName.trim() });
        }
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
      <div className="mx-auto my-10 max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-sm">
        <div className="mb-4 flex items-center gap-3 border-b border-[var(--border)] pb-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-100 text-[var(--warn)] dark:bg-amber-950/40">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-bold text-[var(--ink)]">Access Pending Owner Approval</h1>
            <p className="text-xs text-[var(--ink-muted)]">Orbit ERP · Ladli Beauty · Sikandra, Agra</p>
          </div>
        </div>
        <p className="text-xs leading-relaxed text-[var(--ink-muted)]">
          Signed in as <b className="font-data text-[var(--ink)]">{formatAccountHandle(pendingUser.email)}</b>.
          Your staff account has been created and is waiting for the store owner to activate it.
        </p>
        <p className="mt-2 text-xs leading-relaxed text-[var(--ink-muted)]">
          Ask the store owner to approve your username in <b>Staff Management</b>, then sign in again.
        </p>
        <button
          type="button"
          onClick={() => signOut(auth)}
          className="mt-5 inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-[var(--border)] px-4 py-2 text-xs font-semibold text-[var(--bad)] hover:bg-red-50 dark:hover:bg-red-950/30"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign Out &amp; Switch User
        </button>
      </div>
    );
  }

  const displayError = localError || authError;

  return (
    <div className="mx-auto my-10 max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-sm">
      <div className="mb-5 flex items-center gap-3 border-b border-[var(--border)] pb-4">
        <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-[var(--accent)] text-base font-extrabold text-white">
          <Store className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-lg font-extrabold tracking-tight text-[var(--ink)]">
            Orbit ERP
          </h1>
          <p className="text-xs text-[var(--ink-muted)]">
            Ladli Beauty · Sikandra, Agra · Cosmetics, Jewellery &amp; Bridal Studio
          </p>
        </div>
      </div>

      {/* Mode Switch */}
      <div className="mb-4 grid grid-cols-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-1 text-xs">
        <button
          type="button"
          onClick={() => {
            setMode('signin');
            setLocalError('');
          }}
          className={`flex items-center justify-center gap-1.5 rounded-md py-2 font-bold transition-colors ${
            mode === 'signin'
              ? 'bg-[var(--surface)] text-[var(--accent)] shadow-xs'
              : 'text-[var(--ink-muted)]'
          }`}
        >
          <KeyRound className="h-3.5 w-3.5" />
          Sign In
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('signup');
            setLocalError('');
          }}
          className={`flex items-center justify-center gap-1.5 rounded-md py-2 font-bold transition-colors ${
            mode === 'signup'
              ? 'bg-[var(--surface)] text-[var(--accent)] shadow-xs'
              : 'text-[var(--ink-muted)]'
          }`}
        >
          <UserPlus className="h-3.5 w-3.5" />
          Create Account
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
            Username *
          </label>
          <input
            type="text"
            autoComplete="username"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="e.g. himanshu or staff1"
            className="w-full rounded-lg px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          />
        </div>

        {mode === 'signup' && (
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Full Name *
            </label>
            <input
              type="text"
              autoComplete="name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Himanshu Sharma"
              className="w-full rounded-lg px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
        )}

        <div>
          <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
            Password *
          </label>
          <div className="relative">
            <input
              type={showPassword ? 'text' : 'password'}
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="w-full rounded-lg px-3 py-2 pr-10 text-sm outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              onClick={() => setShowPassword((s) => !s)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--ink-muted)] hover:text-[var(--ink)]"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {mode === 'signup' && (
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
              Confirm Password *
            </label>
            <input
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter password"
              className="w-full rounded-lg px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-0.5">
          {mode === 'signin' ? (
            <button
              type="button"
              disabled={resetLoading}
              onClick={handleForgotPassword}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline disabled:opacity-50"
            >
              <Mail className="h-3 w-3" />
              {resetLoading ? 'Sending Reset Link…' : 'Forgot Password?'}
            </button>
          ) : (
            <span />
          )}
        </div>

        {resetMessage && (
          <div className="rounded-lg border border-[var(--ok)] bg-emerald-50 px-3 py-2 text-xs font-medium text-[var(--ok)] dark:bg-emerald-950/30">
            {resetMessage}
          </div>
        )}

        {displayError && (
          <div className="rounded-lg border border-[var(--bad)] bg-red-50 px-3 py-2 text-xs font-medium text-[var(--bad)] dark:bg-red-950/30">
            {displayError}
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-[var(--accent-dark)] disabled:opacity-50"
        >
          {mode === 'signin' ? <KeyRound className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
          {loading
            ? mode === 'signin'
              ? 'Signing In…'
              : 'Creating Account…'
            : mode === 'signin'
              ? 'Sign In'
              : 'Create Account & Sign In'}
        </button>
      </form>

      <div className="mt-5 border-t border-dashed border-[var(--border)] pt-3 text-[11px] leading-relaxed text-[var(--ink-muted)]">
        {mode === 'signup'
          ? 'The very first account created automatically becomes the Store Owner. Invited staff usernames unlock POS and inventory immediately; new uninvited usernames wait for owner approval.'
          : 'Sign in using your store username and password. Need an account? Switch to Create Account above.'}
      </div>
    </div>
  );
}
