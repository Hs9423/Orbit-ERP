import { cfAuth, cfRequest } from './cfClient';

export const db = { kind: 'cloudflare-d1', database: 'ladli-beauty-db' } as const;
export const auth = cfAuth;

export function getProvisioningAuthAndDb() {
  return {
    secAuth: cfAuth,
    secDb: db,
  };
}

export const STORE_ID = 'ladli_agra';
export const BOOTSTRAP_OWNER_EMAIL = 'himanshu9423@gmail.com';
export const AUTH_SYNTHETIC_DOMAIN = 'ladlibeauty.erp';

export function normalizeUsername(input: string): string {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[^a-z0-9._-]/g, '');
}

export function resolveAuthEmail(usernameOrEmail: string): string {
  const trimmed = String(usernameOrEmail || '').trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.includes('@')) return trimmed;
  const cleanUser = normalizeUsername(trimmed);
  if (!cleanUser) return '';
  return `${cleanUser}@${AUTH_SYNTHETIC_DOMAIN}`;
}

export function formatAccountHandle(email?: string | null): string {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return '';
  if (clean.endsWith(`@${AUTH_SYNTHETIC_DOMAIN}`)) {
    return clean.slice(0, clean.length - AUTH_SYNTHETIC_DOMAIN.length - 1);
  }
  return clean;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{
      providerId?: string | null;
      email?: string | null;
    }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Cloudflare D1 Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await cfRequest('/api/health', { skipAuth: true });
  } catch (error) {
    console.error('Cloudflare Worker health check failed:', error);
  }
}
