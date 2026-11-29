import type { UserSession } from '../types/erp';

export const CF_API_BASE = (
  (import.meta.env.VITE_CF_API_BASE as string | undefined) ||
  'https://ladli-beauty-api.himanshu9423.workers.dev'
).replace(/\/+$/, '');

const TOKEN_KEY = 'orbit_cf_token';
const USER_KEY = 'orbit_cf_user';

export interface CfAuthUser {
  uid: string;
  email: string;
  displayName: string | null;
  emailVerified: boolean;
  role: 'Owner' | 'Staff';
  active: boolean;
  monthlyTarget?: number;
  ownerUid?: string;
  getIdToken: () => Promise<string>;
  providerData: Array<{ providerId: string; email: string }>;
  isAnonymous: boolean;
  tenantId: string | null;
}

type AuthListener = (user: CfAuthUser | null) => void;
const authListeners = new Set<AuthListener>();

function sessionToCfAuthUser(session: UserSession | null): CfAuthUser | null {
  if (!session) return null;
  return {
    uid: session.uid,
    email: session.email,
    displayName: session.name,
    emailVerified: true,
    role: session.role,
    active: session.active,
    monthlyTarget: session.monthlyTarget,
    ownerUid: (session as UserSession & { ownerUid?: string }).ownerUid,
    getIdToken: async () => getCfToken(),
    providerData: [{ providerId: 'cloudflare-d1', email: session.email }],
    isAnonymous: false,
    tenantId: null,
  };
}

export function getCfToken(): string {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(TOKEN_KEY) || '' : '';
  } catch {
    return '';
  }
}

export function getSavedCfSession(): UserSession | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as UserSession) : null;
  } catch {
    return null;
  }
}

function setCfAuthStorage(token: string | null, user: UserSession | null) {
  try {
    if (typeof window !== 'undefined') {
      if (token) window.localStorage.setItem(TOKEN_KEY, token);
      else window.localStorage.removeItem(TOKEN_KEY);

      if (user) window.localStorage.setItem(USER_KEY, JSON.stringify(user));
      else window.localStorage.removeItem(USER_KEY);
    }
  } catch {
    // Ignore storage quota issues
  }
  cfAuth.currentUser = sessionToCfAuthUser(user);
  authListeners.forEach((cb) => cb(cfAuth.currentUser));
}

export const cfAuth: { currentUser: CfAuthUser | null } = {
  currentUser: sessionToCfAuthUser(getSavedCfSession()),
};

export async function cfRequest<T>(
  path: string,
  init?: RequestInit & { skipAuth?: boolean }
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (!init?.skipAuth) {
    const token = getCfToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${CF_API_BASE}${path}`, {
    ...init,
    headers,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Cloudflare API error (${res.status})`);
  }
  return data;
}

export function onCfAuthStateChanged(
  _authObj: unknown,
  callback: (user: CfAuthUser | null) => void
): () => void {
  authListeners.add(callback);
  const token = getCfToken();
  if (!token) {
    queueMicrotask(() => callback(null));
  } else {
    // Refresh session from Cloudflare D1 in background, emit saved session immediately if present
    const saved = getSavedCfSession();
    if (saved) {
      queueMicrotask(() => callback(sessionToCfAuthUser(saved)));
    }
    cfRequest<{ user: UserSession }>('/api/auth/me')
      .then((res) => {
        setCfAuthStorage(token, res.user);
      })
      .catch(() => {
        setCfAuthStorage(null, null);
      });
  }
  return () => {
    authListeners.delete(callback);
  };
}

export async function cfSignIn(username: string, password: string): Promise<CfAuthUser> {
  const res = await cfRequest<{ token: string; user: UserSession }>('/api/auth/signin', {
    method: 'POST',
    skipAuth: true,
    body: JSON.stringify({ username, password }),
  });
  setCfAuthStorage(res.token, res.user);
  return sessionToCfAuthUser(res.user)!;
}

export async function cfSignUp(
  username: string,
  password: string,
  name?: string
): Promise<CfAuthUser> {
  const res = await cfRequest<{ token: string; user: UserSession }>('/api/auth/signup', {
    method: 'POST',
    skipAuth: true,
    body: JSON.stringify({ username, password, name }),
  });
  setCfAuthStorage(res.token, res.user);
  return sessionToCfAuthUser(res.user)!;
}

export async function cfSignOut(): Promise<void> {
  setCfAuthStorage(null, null);
}

export async function cfCreateUserByOwner(params: {
  username: string;
  name: string;
  password: string;
  role: 'Owner' | 'Staff';
  monthlyTarget?: number;
}): Promise<UserSession> {
  const res = await cfRequest<{ user: UserSession }>('/api/auth/create-user', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  notifyCollectionListeners('users');
  return res.user;
}

export async function cfUpdateUserByOwner(params: {
  uid: string;
  role?: 'Owner' | 'Staff';
  active?: boolean;
  monthlyTarget?: number;
  password?: string;
}): Promise<UserSession> {
  const res = await cfRequest<{ user: UserSession }>('/api/auth/update-user', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  notifyCollectionListeners('users');
  return res.user;
}

export async function cfDeleteUserByOwner(uid: string): Promise<void> {
  await cfRequest(`/api/auth/user/${encodeURIComponent(uid)}`, {
    method: 'DELETE',
  });
  notifyCollectionListeners('users');
}

// Reactive D1 Collection Pub/Sub
const collectionListeners = new Map<string, Set<() => void>>();

export function subscribeCollectionChange(colName: string, fn: () => void): () => void {
  if (!collectionListeners.has(colName)) {
    collectionListeners.set(colName, new Set());
  }
  collectionListeners.get(colName)!.add(fn);
  return () => {
    collectionListeners.get(colName)?.delete(fn);
  };
}

export function notifyCollectionListeners(colName: string): void {
  collectionListeners.get(colName)?.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore subscriber error
    }
  });
}

export async function cfGetCollection(colName: string): Promise<Array<Record<string, unknown> & { id: string }>> {
  const res = await cfRequest<{ docs: Array<Record<string, unknown> & { id: string }> }>(
    `/api/db/collection/${encodeURIComponent(colName)}`
  );
  return res.docs || [];
}

export async function cfGetDoc(
  colName: string,
  docId: string
): Promise<(Record<string, unknown> & { id: string }) | null> {
  const res = await cfRequest<{ doc: (Record<string, unknown> & { id: string }) | null }>(
    `/api/db/doc/${encodeURIComponent(colName)}/${encodeURIComponent(docId)}`
  );
  return res.doc || null;
}

export async function cfSetDoc(
  colName: string,
  docId: string,
  data: Record<string, unknown>,
  merge = false
): Promise<void> {
  await cfRequest(`/api/db/doc/${encodeURIComponent(colName)}/${encodeURIComponent(docId)}`, {
    method: 'PUT',
    body: JSON.stringify({ data, merge }),
  });
  notifyCollectionListeners(colName);
}

export async function cfDeleteDoc(colName: string, docId: string): Promise<void> {
  await cfRequest(`/api/db/doc/${encodeURIComponent(colName)}/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
  });
  notifyCollectionListeners(colName);
}

export interface CfBatchOp {
  op: 'set' | 'merge' | 'delete';
  collection: string;
  id: string;
  data?: Record<string, unknown>;
}

export async function cfCommitBatch(ops: CfBatchOp[]): Promise<void> {
  if (!ops.length) return;
  await cfRequest('/api/db/batch', {
    method: 'POST',
    body: JSON.stringify({ ops }),
  });
  const touched = new Set(ops.map((o) => o.collection));
  touched.forEach((col) => notifyCollectionListeners(col));
}
