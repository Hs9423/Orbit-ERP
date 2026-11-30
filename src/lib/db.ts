import {
  cfCreateUserByOwner,
  cfDeleteUserByOwner,
  cfUpdateUserByOwner,
  type CfAuthUser as FirebaseUser,
} from './cfClient';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type QueryConstraint,
} from './cfFirestore';
import type {
  ActivityRecord,
  BridalBooking,
  CreatedAccountResult,
  CustomerProfile,
  DayEndReport,
  DayEndStatus,
  FinanceBudgetConfig,
  FinanceOpening,
  FinanceTx,
  FundingEntry,
  LabelCodeType,
  OwnerProfile,
  ParkedBill,
  PersonRecord,
  Product,
  PromoCoupon,
  PurchaseEntry,
  ReturnRecord,
  SalePayload,
  SaleRecord,
  StaffInviteRecord,
  StockAuditEntry,
  StoreConfig,
  SupplierRecord,
  TagQueueItem,
  UserRole,
  UserSession,
} from '../types/erp';
import {
  BOOTSTRAP_OWNER_EMAIL,
  OperationType,
  STORE_ID,
  auth,
  db,
  formatAccountHandle,
  getProvisioningAuthAndDb,
  handleFirestoreError,
  resolveAuthEmail,
} from './firebase';
import {
  DEFAULT_GST_BY_CAT,
  DEFAULT_STORE_CONFIG,
  DEFAULT_SUPPLIERS,
  SAMPLE_COUPONS,
  SAMPLE_PRODUCTS,
  computeCustomerSegment,
  localISODate,
  sanitizeId,
  uid,
} from './storage';

const clip = (s: unknown, max: number): string => String(s ?? '').trim().slice(0, max);

const isoDay = (d?: unknown): string => {
  const s = String(d ?? '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : localISODate();
};

export const inviteKeyForEmail = (email: string): string =>
  String(email || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '_');

export const isBootstrapEmail = (email?: string | null): boolean =>
  String(email || '').trim().toLowerCase() === BOOTSTRAP_OWNER_EMAIL.toLowerCase();

let cachedOwnerUid = '';
let cachedStoreEmails: string[] = [];

const POOL_GRACE_MS = 10 * 60 * 1000;
const CACHE_TTL_MS = 10 * 60 * 1000;

interface CollectionSubscriber {
  onData: (rows: unknown[]) => void;
  onError?: (err: Error) => void;
}

interface PoolEntry {
  key: string;
  collectionName: string;
  rows: unknown[];
  hasData: boolean;
  subscribers: Set<CollectionSubscriber>;
  unsub: () => void;
  graceTimer: ReturnType<typeof setTimeout> | null;
}

const poolMap = new Map<string, PoolEntry>();
const onceCache = new Map<string, { rows: unknown[]; fetchedAt: number }>();
const configDocCache = new Map<string, { value: unknown; fetchedAt: number }>();

let staffDirCache: {
  uid: string;
  users: UserSession[];
  invites: StaffInviteRecord[];
  fetchedAt: number;
} | null = null;

interface StoreConfigSubscriber {
  onData: (cfg: StoreConfig) => void;
  onError?: (err: Error) => void;
}

const storeConfigPool: {
  cfg: StoreConfig | null;
  hasData: boolean;
  subscribers: Set<StoreConfigSubscriber>;
  unsub: (() => void) | null;
  graceTimer: ReturnType<typeof setTimeout> | null;
} = {
  cfg: null,
  hasData: false,
  subscribers: new Set(),
  unsub: null,
  graceTimer: null,
};

export function clearFirestoreSessionCache(): void {
  for (const entry of poolMap.values()) {
    if (entry.graceTimer) {
      clearTimeout(entry.graceTimer);
      entry.graceTimer = null;
    }
    try {
      entry.unsub();
    } catch {
      // Ignore cleanup errors
    }
    entry.subscribers.clear();
  }
  poolMap.clear();
  onceCache.clear();
  configDocCache.clear();
  staffDirCache = null;

  if (storeConfigPool.graceTimer) {
    clearTimeout(storeConfigPool.graceTimer);
    storeConfigPool.graceTimer = null;
  }
  if (storeConfigPool.unsub) {
    try {
      storeConfigPool.unsub();
    } catch {
      // Ignore cleanup errors
    }
    storeConfigPool.unsub = null;
  }
  storeConfigPool.subscribers.clear();
  storeConfigPool.cfg = null;
  storeConfigPool.hasData = false;

  cachedOwnerUid = '';
  cachedStoreEmails = [];
}

function poolKey(scope: 'store' | 'owner', collectionName: string, user?: UserSession): string {
  const uidPart = user?.uid || auth.currentUser?.uid || 'anon';
  const rolePart = user?.role || (isVerifiedEmailOwnerSession() ? 'Owner' : 'Staff');
  const emailPart = (user?.email || auth.currentUser?.email || '').trim().toLowerCase();
  return `${scope}|${collectionName}|${uidPart}|${rolePart}|${emailPart}`;
}

function attachPooledSubscription<T>(
  key: string,
  collectionName: string,
  buildQuery: () => ReturnType<typeof query>,
  onData: (rows: T[]) => void,
  onError?: (err: Error) => void
): () => void {
  const sub: CollectionSubscriber = {
    onData: (rows) => onData(rows as T[]),
    onError,
  };

  let entry = poolMap.get(key);
  if (entry) {
    if (entry.graceTimer) {
      clearTimeout(entry.graceTimer);
      entry.graceTimer = null;
    }
    entry.subscribers.add(sub);
    if (entry.hasData) {
      sub.onData([...entry.rows]);
    }
  } else {
    const newEntry: PoolEntry = {
      key,
      collectionName,
      rows: [],
      hasData: false,
      subscribers: new Set([sub]),
      unsub: () => {},
      graceTimer: null,
    };
    poolMap.set(key, newEntry);

    const q = buildQuery();
    newEntry.unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({ ...(d.data() as Record<string, unknown>), id: d.id }));
        newEntry.rows = list;
        newEntry.hasData = true;
        onceCache.set(key, { rows: list, fetchedAt: Date.now() });
        for (const listener of [...newEntry.subscribers]) {
          listener.onData([...list]);
        }
      },
      (err) => {
        let wrappedErr: Error;
        try {
          handleFirestoreError(err, OperationType.LIST, collectionName);
          return;
        } catch (wrapped) {
          wrappedErr = wrapped as Error;
        }
        for (const listener of [...newEntry.subscribers]) {
          if (listener.onError) listener.onError(wrappedErr);
        }
      }
    );
    entry = newEntry;
  }

  return () => {
    const active = poolMap.get(key);
    if (!active) return;
    active.subscribers.delete(sub);
    if (active.subscribers.size === 0 && !active.graceTimer) {
      active.graceTimer = setTimeout(() => {
        const current = poolMap.get(key);
        if (current && current.subscribers.size === 0) {
          poolMap.delete(key);
          try {
            current.unsub();
          } catch {
            // Ignore detach error
          }
        }
      }, POOL_GRACE_MS);
    }
  };
}

export function isVerifiedEmailOwnerSession(): boolean {
  return Boolean(auth.currentUser?.emailVerified && isBootstrapEmail(auth.currentUser?.email));
}

export function getCachedOwnerUid(): string {
  return cachedOwnerUid;
}

export function isPrimaryOwnerSession(user: UserSession): boolean {
  if (isVerifiedEmailOwnerSession()) return true;
  if (cachedOwnerUid && user.uid === cachedOwnerUid) return true;
  return user.role === 'Owner';
}

export function effectiveUserRole(user: UserSession): UserRole {
  return user.role === 'Owner' && user.previewAsStaff ? 'Staff' : user.role;
}

function buildAccessEmails(user: UserSession, extraEmails: string[] = []): string[] {
  const set = new Set<string>();
  cachedStoreEmails.forEach((e) => {
    const clean = String(e || '').trim().toLowerCase();
    if (clean) set.add(clean);
  });
  if (user.email) set.add(user.email.trim().toLowerCase());
  extraEmails.forEach((e) => {
    const clean = String(e || '').trim().toLowerCase();
    if (clean) set.add(clean);
  });
  if (!set.size) set.add(BOOTSTRAP_OWNER_EMAIL.toLowerCase());
  return [...set].slice(0, 15);
}

function currentActorUid(): string {
  const u = auth.currentUser?.uid;
  if (!u) throw new Error('Authentication required');
  return u;
}

function storeConstraints(user: UserSession): QueryConstraint[] {
  const base: QueryConstraint[] = [where('storeId', '==', STORE_ID)];
  if (!isVerifiedEmailOwnerSession() && user.role !== 'Owner') {
    base.push(where('accessEmails', 'array-contains', user.email.trim().toLowerCase()));
  }
  return base;
}

function ownerConstraints(user?: UserSession): QueryConstraint[] {
  const base: QueryConstraint[] = [where('storeId', '==', STORE_ID)];
  if (!isVerifiedEmailOwnerSession() && user && user.role !== 'Owner') {
    const ownerUid = cachedOwnerUid || user.uid || auth.currentUser?.uid || '';
    if (ownerUid) {
      base.push(where('ownerUid', '==', ownerUid));
    }
  }
  return base;
}

export function subscribeStoreCollection<T>(
  collectionName: string,
  user: UserSession,
  onData: (rows: T[]) => void,
  onError?: (err: Error) => void
): () => void {
  const key = poolKey('store', collectionName, user);
  return attachPooledSubscription<T>(
    key,
    collectionName,
    () => query(collection(db, collectionName), ...storeConstraints(user)),
    onData,
    onError
  );
}

export function subscribeOwnerCollection<T>(
  collectionName: string,
  user: UserSession,
  onData: (rows: T[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (user.role !== 'Owner') {
    onData([]);
    return () => {};
  }
  const key = poolKey('owner', collectionName, user);
  return attachPooledSubscription<T>(
    key,
    collectionName,
    () => query(collection(db, collectionName), ...ownerConstraints(user)),
    onData,
    onError
  );
}

export async function fetchStoreCollectionOnce<T>(
  collectionName: string,
  user: UserSession,
  forceRefresh = false
): Promise<T[]> {
  const key = poolKey('store', collectionName, user);
  if (!forceRefresh) {
    const pooled = poolMap.get(key);
    if (pooled?.hasData) {
      return [...pooled.rows] as T[];
    }
    const cached = onceCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return [...cached.rows] as T[];
    }
  }
  try {
    const q = query(collection(db, collectionName), ...storeConstraints(user));
    const snap = await getDocs(q);
    const list = snap.docs.map((d) => ({ ...(d.data() as Record<string, unknown>), id: d.id }));
    onceCache.set(key, { rows: list, fetchedAt: Date.now() });
    return list as T[];
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, collectionName);
  }
}

export async function fetchOwnerCollectionOnce<T>(
  collectionName: string,
  forceRefresh = false
): Promise<T[]> {
  const key = poolKey('owner', collectionName);
  if (!forceRefresh) {
    const exactPool = poolMap.get(key);
    if (exactPool?.hasData) {
      return [...exactPool.rows] as T[];
    }
    const prefix = `owner|${collectionName}|`;
    for (const [k, entry] of poolMap.entries()) {
      if (k.startsWith(prefix) && entry.hasData) {
        return [...entry.rows] as T[];
      }
    }
    const cached = onceCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return [...cached.rows] as T[];
    }
    for (const [k, entry] of onceCache.entries()) {
      if (k.startsWith(prefix) && Date.now() - entry.fetchedAt < CACHE_TTL_MS) {
        return [...entry.rows] as T[];
      }
    }
  }
  try {
    const q = query(collection(db, collectionName), ...ownerConstraints());
    const snap = await getDocs(q);
    const list = snap.docs.map((d) => ({ ...(d.data() as Record<string, unknown>), id: d.id }));
    onceCache.set(key, { rows: list, fetchedAt: Date.now() });
    return list as T[];
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, collectionName);
  }
}

// ============================================================
// Auth & User Profile Bootstrap
// ============================================================

export async function ensureUserProfile(fbUser: FirebaseUser): Promise<UserSession> {
  const email = (fbUser.email || '').trim().toLowerCase();
  if (!email) throw new Error('Account identifier is missing.');
  const userRef = doc(db, 'users', fbUser.uid);
  const ownerMetaRef = doc(db, 'storeMeta', 'owner');

  let existingSnap;
  let ownerMetaSnap;
  try {
    [existingSnap, ownerMetaSnap] = await Promise.all([getDoc(userRef), getDoc(ownerMetaRef)]);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${fbUser.uid}`);
  }

  let ownerMetaUid = ownerMetaSnap.exists() ? String(ownerMetaSnap.data().ownerUid || '') : '';
  if (ownerMetaUid) cachedOwnerUid = ownerMetaUid;

  const verifiedEmailOwner = Boolean(fbUser.emailVerified && isBootstrapEmail(email));

  const hydrateStoreDirectory = async (canInitAsOwner: boolean) => {
    try {
      const dirRef = doc(db, 'storeDirectory', 'access');
      const dirSnap = await getDoc(dirRef);
      if (dirSnap.exists()) {
        const list = (dirSnap.data().emails as unknown[]) || [];
        cachedStoreEmails = list.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean);
        if (!cachedStoreEmails.includes(email) && canInitAsOwner) {
          const next = [...new Set([...cachedStoreEmails, email])].slice(0, 15);
          await updateDoc(dirRef, {
            emails: next,
            updatedByUid: fbUser.uid,
            updatedAt: serverTimestamp(),
          });
          cachedStoreEmails = next;
        }
      } else if (canInitAsOwner) {
        await setDoc(dirRef, {
          storeId: STORE_ID,
          emails: [email],
          updatedByUid: fbUser.uid,
          updatedAt: serverTimestamp(),
        });
        cachedStoreEmails = [email];
      }
    } catch {
      cachedStoreEmails = [email];
    }
  };

  if (existingSnap.exists()) {
    const data = existingSnap.data() as Record<string, unknown>;
    const isPrimary = verifiedEmailOwner || (ownerMetaUid && fbUser.uid === ownerMetaUid);
    const resolvedRole: UserRole = isPrimary ? 'Owner' : ((data.role as UserRole) || 'Staff');
    const resolvedActive = isPrimary ? true : Boolean(data.active);
    if (resolvedRole === 'Owner' && !cachedOwnerUid) {
      cachedOwnerUid = fbUser.uid;
    }
    if (resolvedActive) {
      await hydrateStoreDirectory(resolvedRole === 'Owner');
    }
    return {
      uid: fbUser.uid,
      name: String(data.name || fbUser.displayName || email.split('@')[0]),
      email: String(data.email || email),
      role: resolvedRole,
      active: resolvedActive,
      monthlyTarget: Number(data.monthlyTarget) || 0,
    };
  }

  // First-time user profile creation
  if (!ownerMetaSnap.exists()) {
    // First account created atomically claims Store Owner status
    const displayName = clip(fbUser.displayName || email.split('@')[0] || 'Store Owner', 120);
    try {
      const batch = writeBatch(db);
      batch.set(ownerMetaRef, {
        ownerUid: fbUser.uid,
        storeId: STORE_ID,
        claimedAt: serverTimestamp(),
      });
      batch.set(userRef, {
        uid: fbUser.uid,
        name: displayName,
        email,
        role: 'Owner' as UserRole,
        active: true,
        storeId: STORE_ID,
        ownerUid: fbUser.uid,
        monthlyTarget: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      ownerMetaUid = fbUser.uid;
      cachedOwnerUid = fbUser.uid;
      await hydrateStoreDirectory(true);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${fbUser.uid}`);
    }
    return {
      uid: fbUser.uid,
      name: displayName,
      email,
      role: 'Owner',
      active: true,
      monthlyTarget: 0,
    };
  }

  // Subsequent sign-up: check verified email owner or staff invite
  let invitedActive = false;
  let inviteName = '';
  if (!verifiedEmailOwner) {
    try {
      const invSnap = await getDoc(doc(db, 'staffInvites', inviteKeyForEmail(email)));
      if (invSnap.exists() && invSnap.data().active === true) {
        invitedActive = true;
        inviteName = String(invSnap.data().name || '');
      }
    } catch {
      invitedActive = false;
    }
  }

  const displayName = clip(
    inviteName || fbUser.displayName || (verifiedEmailOwner ? 'Himanshu Sharma' : email.split('@')[0]),
    120
  );

  const profilePayload = {
    uid: fbUser.uid,
    name: displayName || 'Store User',
    email,
    role: (verifiedEmailOwner ? 'Owner' : 'Staff') as UserRole,
    active: verifiedEmailOwner ? true : invitedActive,
    storeId: STORE_ID,
    ownerUid: ownerMetaUid || fbUser.uid,
    monthlyTarget: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(userRef, profilePayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${fbUser.uid}`);
  }

  if (profilePayload.active) {
    await hydrateStoreDirectory(profilePayload.role === 'Owner');
  }

  return {
    uid: fbUser.uid,
    name: profilePayload.name,
    email,
    role: profilePayload.role,
    active: profilePayload.active,
    monthlyTarget: 0,
  };
}

// ============================================================
// Activity Logger
// ============================================================

export async function logActivityDb(
  user: UserSession,
  action: string,
  details: string
): Promise<void> {
  if (!user.active) return;
  const actorUid = currentActorUid();
  const id = sanitizeId('act_' + uid());
  try {
    await setDoc(doc(db, 'activityLog', id), {
      id,
      storeId: STORE_ID,
      who: clip(user.name || user.email, 120),
      action: clip(action, 120),
      details: clip(details, 400),
      time: new Date().toISOString(),
      ownerUid: cachedOwnerUid || actorUid,
      createdByUid: actorUid,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking activity log
  }
}

// ============================================================
// Products & Inventory
// ============================================================

export function subscribeStoreConfigDb(
  onData: (cfg: StoreConfig) => void,
  onError?: (err: Error) => void
): () => void {
  const sub: StoreConfigSubscriber = { onData, onError };
  if (storeConfigPool.graceTimer) {
    clearTimeout(storeConfigPool.graceTimer);
    storeConfigPool.graceTimer = null;
  }
  storeConfigPool.subscribers.add(sub);
  if (storeConfigPool.hasData && storeConfigPool.cfg) {
    onData({ ...storeConfigPool.cfg });
  }

  if (!storeConfigPool.unsub) {
    const ref = doc(db, 'storeConfig', 'main');
    storeConfigPool.unsub = onSnapshot(
      ref,
      (snap) => {
        const nextCfg: StoreConfig = !snap.exists()
          ? { ...DEFAULT_STORE_CONFIG }
          : (() => {
              const d = snap.data() as Record<string, unknown>;
              return {
                name: String(d.name || DEFAULT_STORE_CONFIG.name),
                tagline: String(d.tagline ?? DEFAULT_STORE_CONFIG.tagline),
                address: String(d.address ?? DEFAULT_STORE_CONFIG.address),
                phone: String(d.phone ?? DEFAULT_STORE_CONFIG.phone),
                instagram: String(d.instagram ?? DEFAULT_STORE_CONFIG.instagram),
                instagramHandle: String(d.instagramHandle ?? DEFAULT_STORE_CONFIG.instagramHandle),
                mapsUrl: String(d.mapsUrl ?? DEFAULT_STORE_CONFIG.mapsUrl),
                gstin: String(d.gstin ?? ''),
                exchangeDays: Number.isFinite(Number(d.exchangeDays))
                  ? Number(d.exchangeDays)
                  : DEFAULT_STORE_CONFIG.exchangeDays,
                invoiceFooter: String(d.invoiceFooter ?? DEFAULT_STORE_CONFIG.invoiceFooter),
                taxInclusive:
                  d.taxInclusive !== undefined ? Boolean(d.taxInclusive) : DEFAULT_STORE_CONFIG.taxInclusive,
                loyaltyEarnPer100: Number.isFinite(Number(d.loyaltyEarnPer100))
                  ? Number(d.loyaltyEarnPer100)
                  : DEFAULT_STORE_CONFIG.loyaltyEarnPer100,
                loyaltyPointValue: Number.isFinite(Number(d.loyaltyPointValue))
                  ? Number(d.loyaltyPointValue)
                  : DEFAULT_STORE_CONFIG.loyaltyPointValue,
                goldTierSpend: Number.isFinite(Number(d.goldTierSpend))
                  ? Number(d.goldTierSpend)
                  : DEFAULT_STORE_CONFIG.goldTierSpend,
                vipTierSpend: Number.isFinite(Number(d.vipTierSpend))
                  ? Number(d.vipTierSpend)
                  : DEFAULT_STORE_CONFIG.vipTierSpend,
                waBridgeUrl: typeof d.waBridgeUrl === 'string' ? d.waBridgeUrl : '',
              };
            })();
        storeConfigPool.cfg = nextCfg;
        storeConfigPool.hasData = true;
        for (const listener of [...storeConfigPool.subscribers]) {
          listener.onData({ ...nextCfg });
        }
      },
      (err) => {
        let wrappedErr: Error;
        try {
          handleFirestoreError(err, OperationType.GET, 'storeConfig/main');
          return;
        } catch (wrapped) {
          wrappedErr = wrapped as Error;
        }
        for (const listener of [...storeConfigPool.subscribers]) {
          if (listener.onError) listener.onError(wrappedErr);
        }
      }
    );
  }

  return () => {
    storeConfigPool.subscribers.delete(sub);
    if (storeConfigPool.subscribers.size === 0 && !storeConfigPool.graceTimer) {
      storeConfigPool.graceTimer = setTimeout(() => {
        if (storeConfigPool.subscribers.size === 0 && storeConfigPool.unsub) {
          try {
            storeConfigPool.unsub();
          } catch {
            // Ignore detach error
          }
          storeConfigPool.unsub = null;
          storeConfigPool.hasData = false;
          storeConfigPool.cfg = null;
        }
      }, POOL_GRACE_MS);
    }
  };
}

export async function saveStoreConfigDb(user: UserSession, cfg: StoreConfig): Promise<void> {
  const actorUid = currentActorUid();
  const ref = doc(db, 'storeConfig', 'main');
  const fields = {
    storeId: STORE_ID,
    name: clip(cfg.name, 120) || DEFAULT_STORE_CONFIG.name,
    tagline: clip(cfg.tagline, 160),
    address: clip(cfg.address, 300),
    phone: clip(cfg.phone, 32),
    instagram: clip(cfg.instagram, 160),
    instagramHandle: clip(cfg.instagramHandle, 64),
    mapsUrl: clip(cfg.mapsUrl, 200),
    gstin: clip(cfg.gstin.toUpperCase(), 24),
    exchangeDays: Math.max(0, Math.min(365, Math.round(Number(cfg.exchangeDays) || 7))),
    invoiceFooter: clip(cfg.invoiceFooter, 300),
    taxInclusive: Boolean(cfg.taxInclusive),
    loyaltyEarnPer100: Math.max(0, Math.min(50, Number(cfg.loyaltyEarnPer100) || 0)),
    loyaltyPointValue: Math.max(0, Math.min(100, Number(cfg.loyaltyPointValue) || 0)),
    goldTierSpend: Math.max(0, Number(cfg.goldTierSpend) || 0),
    vipTierSpend: Math.max(0, Number(cfg.vipTierSpend) || 0),
    waBridgeUrl: clip(cfg.waBridgeUrl || '', 300),
    updatedByUid: actorUid,
    updatedAt: serverTimestamp(),
  };
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, fields);
    } else {
      await setDoc(ref, { ...fields, createdAt: serverTimestamp() });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'storeConfig/main');
  }
  await logActivityDb(user, 'Store Settings Saved', `${fields.name} · GSTIN ${fields.gstin || 'Unset'}`);
}

export async function saveParkedBillDb(
  user: UserSession,
  bill: Omit<ParkedBill, 'id' | 'createdBy'> & { id?: string }
): Promise<string> {
  const actorUid = currentActorUid();
  const id = sanitizeId(bill.id || 'pk_' + uid());
  const accessEmails = buildAccessEmails(user);
  const payload = {
    id,
    storeId: STORE_ID,
    customerName: clip(bill.customerName || 'Walk-in', 120),
    customerPhone: clip(bill.customerPhone, 24),
    time: clip(bill.time || new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }), 32),
    items: bill.items.slice(0, 100),
    createdBy: clip(user.name || user.email, 120),
    accessEmails,
    createdByUid: actorUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'parkedBills', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `parkedBills/${id}`);
  }
  return id;
}

export async function deleteParkedBillDb(id: string): Promise<void> {
  const cleanId = sanitizeId(id);
  try {
    await deleteDoc(doc(db, 'parkedBills', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `parkedBills/${cleanId}`);
  }
}

export function getNextSkuSuggestion(existingProducts: Product[]): string {
  const numeric = existingProducts
    .map((p) => {
      const m = /^LB(\d+)$/i.exec(p.id);
      return m ? Number(m[1]) : 0;
    })
    .filter((n) => n > 0);
  const max = numeric.length ? Math.max(...numeric) : 1000;
  return `LB${max + 1}`;
}

export async function createProductDb(
  user: UserSession,
  input: Omit<Product, 'id'> & { id?: string },
  knownEmails: string[] = []
): Promise<Product> {
  const actorUid = currentActorUid();
  const id = sanitizeId(input.id || 'LB_' + uid().toUpperCase());
  const accessEmails = buildAccessEmails(user, knownEmails);
  const cat = clip(input.cat || 'Cosmetics', 80);
  const catGst = DEFAULT_GST_BY_CAT[cat] || { gstRate: 0, hsnCode: '' };
  const hsnCode = clip(input.hsnCode ?? catGst.hsnCode, 20);
  const gstRate = Math.max(0, Math.min(28, Number(input.gstRate ?? catGst.gstRate) || 0));
  const taxInclusive = input.taxInclusive !== undefined ? Boolean(input.taxInclusive) : true;

  const docData = {
    id,
    storeId: STORE_ID,
    brand: clip(input.brand, 120),
    name: clip(input.name, 200) || 'Unnamed Product',
    shadeVariant: clip(input.shadeVariant, 120),
    materialSkinType: clip(input.materialSkinType, 120),
    rackLocation: clip(input.rackLocation, 80),
    barcodeEan: clip(input.barcodeEan, 64),
    batchNo: clip(input.batchNo, 64),
    hsnCode,
    gstRate,
    taxInclusive,
    cat,
    unit: clip(input.unit || 'pcs', 24),
    purchasePrice: Math.max(0, Number(input.purchasePrice) || 0),
    price: Math.max(0, Number(input.price) || 0),
    minPrice: Math.max(0, Number(input.minPrice) || 0),
    mrp: Math.max(0, Number(input.mrp) || 0),
    stock: Math.max(0, Number(input.stock) || 0),
    alert: Math.max(0, Number(input.alert) || 3),
    vendor: clip(input.vendor, 120),
    expiry: clip(input.expiry, 20),
    notes: clip(input.notes, 500),
    image: String(input.image || '').slice(0, 450000),
    labelCodeType: (input.labelCodeType === 'qr' ? 'qr' : 'barcode') as LabelCodeType,
    accessEmails,
    createdByUid: actorUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'products', id), docData);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `products/${id}`);
  }

  await logActivityDb(user, 'Product Added', `${docData.name} (${id}) · Qty ${docData.stock}`);
  return {
    id,
    brand: docData.brand,
    name: docData.name,
    shadeVariant: docData.shadeVariant,
    materialSkinType: docData.materialSkinType,
    rackLocation: docData.rackLocation,
    barcodeEan: docData.barcodeEan,
    batchNo: docData.batchNo,
    hsnCode: docData.hsnCode,
    gstRate: docData.gstRate,
    taxInclusive: docData.taxInclusive,
    cat: docData.cat,
    unit: docData.unit,
    purchasePrice: docData.purchasePrice,
    price: docData.price,
    minPrice: docData.minPrice,
    mrp: docData.mrp,
    stock: docData.stock,
    alert: docData.alert,
    vendor: docData.vendor,
    expiry: docData.expiry,
    notes: docData.notes,
    image: docData.image,
    labelCodeType: docData.labelCodeType,
  };
}

export async function bulkUpsertProductsDb(
  user: UserSession,
  rows: Array<Omit<Product, 'id'> & { id?: string }>,
  existingIds: Set<string>
): Promise<{ created: number; updated: number }> {
  const actorUid = currentActorUid();
  const accessEmails = buildAccessEmails(user);
  let created = 0;
  let updated = 0;
  let batch = writeBatch(db);
  let count = 0;

  for (const input of rows) {
    const id = sanitizeId(input.id || 'LB_' + uid().toUpperCase());
    const cat = clip(input.cat || 'Cosmetics', 80);
    const catGst = DEFAULT_GST_BY_CAT[cat] || { gstRate: 0, hsnCode: '' };
    const common = {
      brand: clip(input.brand, 120),
      name: clip(input.name, 200) || 'Unnamed Product',
      shadeVariant: clip(input.shadeVariant, 120),
      materialSkinType: clip(input.materialSkinType, 120),
      rackLocation: clip(input.rackLocation, 80),
      barcodeEan: clip(input.barcodeEan, 64),
      batchNo: clip(input.batchNo, 64),
      hsnCode: clip(input.hsnCode ?? catGst.hsnCode, 20),
      gstRate: Math.max(0, Math.min(28, Number(input.gstRate ?? catGst.gstRate) || 0)),
      taxInclusive: input.taxInclusive !== undefined ? Boolean(input.taxInclusive) : true,
      cat,
      unit: clip(input.unit || 'pcs', 24),
      purchasePrice: Math.max(0, Number(input.purchasePrice) || 0),
      price: Math.max(0, Number(input.price) || 0),
      minPrice: Math.max(0, Number(input.minPrice) || 0),
      mrp: Math.max(0, Number(input.mrp) || 0),
      stock: Math.max(0, Number(input.stock) || 0),
      alert: Math.max(0, Number(input.alert) || 3),
      vendor: clip(input.vendor, 120),
      expiry: clip(input.expiry, 20),
      notes: clip(input.notes, 500),
      image: String(input.image || '').slice(0, 450000),
      labelCodeType: (input.labelCodeType === 'qr' ? 'qr' : 'barcode') as LabelCodeType,
      updatedAt: serverTimestamp(),
    };
    const ref = doc(db, 'products', id);
    if (existingIds.has(id)) {
      batch.update(ref, common);
      updated++;
    } else {
      batch.set(ref, {
        ...common,
        id,
        storeId: STORE_ID,
        accessEmails,
        createdByUid: actorUid,
        createdAt: serverTimestamp(),
      });
      existingIds.add(id);
      created++;
    }
    count++;
    if (count >= 380) {
      await batch.commit();
      batch = writeBatch(db);
      count = 0;
    }
  }
  if (count > 0) await batch.commit();
  await logActivityDb(user, 'Bulk CSV Import', `${created} created, ${updated} updated`);
  return { created, updated };
}

export async function updateProductDb(
  user: UserSession,
  id: string,
  updates: Partial<Omit<Product, 'id'>>
): Promise<void> {
  const cleanId = sanitizeId(id);
  const patch: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (updates.brand !== undefined) patch.brand = clip(updates.brand, 120);
  if (updates.name !== undefined) patch.name = clip(updates.name, 200) || 'Unnamed Product';
  if (updates.shadeVariant !== undefined) patch.shadeVariant = clip(updates.shadeVariant, 120);
  if (updates.materialSkinType !== undefined) patch.materialSkinType = clip(updates.materialSkinType, 120);
  if (updates.rackLocation !== undefined) patch.rackLocation = clip(updates.rackLocation, 80);
  if (updates.barcodeEan !== undefined) patch.barcodeEan = clip(updates.barcodeEan, 64);
  if (updates.batchNo !== undefined) patch.batchNo = clip(updates.batchNo, 64);
  if (updates.hsnCode !== undefined) patch.hsnCode = clip(updates.hsnCode, 20);
  if (updates.gstRate !== undefined) patch.gstRate = Math.max(0, Math.min(28, Number(updates.gstRate) || 0));
  if (updates.taxInclusive !== undefined) patch.taxInclusive = Boolean(updates.taxInclusive);
  if (updates.cat !== undefined) patch.cat = clip(updates.cat || 'Cosmetics', 80);
  if (updates.unit !== undefined) patch.unit = clip(updates.unit || 'pcs', 24);
  if (updates.purchasePrice !== undefined) patch.purchasePrice = Math.max(0, Number(updates.purchasePrice) || 0);
  if (updates.price !== undefined) patch.price = Math.max(0, Number(updates.price) || 0);
  if (updates.minPrice !== undefined) patch.minPrice = Math.max(0, Number(updates.minPrice) || 0);
  if (updates.mrp !== undefined) patch.mrp = Math.max(0, Number(updates.mrp) || 0);
  if (updates.stock !== undefined) patch.stock = Math.max(0, Number(updates.stock) || 0);
  if (updates.alert !== undefined) patch.alert = Math.max(0, Number(updates.alert) || 0);
  if (updates.vendor !== undefined) patch.vendor = clip(updates.vendor, 120);
  if (updates.expiry !== undefined) patch.expiry = clip(updates.expiry, 20);
  if (updates.notes !== undefined) patch.notes = clip(updates.notes, 500);
  if (updates.image !== undefined) patch.image = String(updates.image || '').slice(0, 450000);
  if (updates.labelCodeType !== undefined) {
    patch.labelCodeType = updates.labelCodeType === 'qr' ? 'qr' : 'barcode';
  }

  try {
    await updateDoc(doc(db, 'products', cleanId), patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `products/${cleanId}`);
  }
  await logActivityDb(user, 'Product Updated', `SKU ${cleanId} modified`);
}

export async function deleteProductDb(user: UserSession, id: string): Promise<void> {
  const cleanId = sanitizeId(id);
  try {
    await deleteDoc(doc(db, 'products', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `products/${cleanId}`);
  }
  await logActivityDb(user, 'Product Deleted', `SKU ${cleanId} removed`);
}

// ============================================================
// Tag Queue
// ============================================================

export async function addToTagQueueDb(
  user: UserSession,
  item: {
    id: string;
    brand?: string;
    name: string;
    shadeVariant?: string;
    cat?: string;
    price: number;
    mrp?: number;
    labelCodeType?: LabelCodeType;
  },
  copies = 1,
  knownEmails: string[] = []
): Promise<void> {
  const actorUid = currentActorUid();
  const tagId = sanitizeId(item.id);
  const ref = doc(db, 'tagQueue', tagId);
  const qty = Math.max(1, Math.min(1000, Math.round(Number(copies) || 1)));

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const current = Number(snap.data().copies) || 0;
      await updateDoc(ref, {
        copies: Math.min(1000, current + qty),
        price: Math.max(0, Number(item.price) || 0),
        mrp: Math.max(0, Number(item.mrp) || 0),
        codeType: item.labelCodeType === 'qr' ? 'qr' : 'barcode',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        id: tagId,
        storeId: STORE_ID,
        brand: clip(item.brand, 120),
        name: clip(item.name, 200) || 'Product',
        shadeVariant: clip(item.shadeVariant, 120),
        cat: clip(item.cat || 'General', 80),
        price: Math.max(0, Number(item.price) || 0),
        mrp: Math.max(0, Number(item.mrp) || 0),
        copies: qty,
        codeType: (item.labelCodeType === 'qr' ? 'qr' : 'barcode') as LabelCodeType,
        accessEmails: buildAccessEmails(user, knownEmails),
        createdByUid: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `tagQueue/${tagId}`);
  }
}

export async function updateTagQueueCopiesDb(id: string, copies: number): Promise<void> {
  const tagId = sanitizeId(id);
  try {
    await updateDoc(doc(db, 'tagQueue', tagId), {
      copies: Math.max(1, Math.min(1000, Math.round(Number(copies) || 1))),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tagQueue/${tagId}`);
  }
}

export async function removeFromTagQueueDb(id: string): Promise<void> {
  const tagId = sanitizeId(id);
  try {
    await deleteDoc(doc(db, 'tagQueue', tagId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `tagQueue/${tagId}`);
  }
}

export async function clearTagQueueDb(items: TagQueueItem[]): Promise<void> {
  if (!items.length) return;
  try {
    const batch = writeBatch(db);
    items.forEach((x) => batch.delete(doc(db, 'tagQueue', sanitizeId(x.id))));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'tagQueue');
  }
}

// ============================================================
// POS Sale Transaction (Atomic Stock, Coupon, Credit Note, Customer)
// ============================================================

export async function completeSaleTransaction(
  user: UserSession,
  payload: SalePayload,
  knownEmails: string[] = []
): Promise<{ billNo: string; date: string; time: string }> {
  const actorUid = currentActorUid();
  const billNo = clip(payload.billNo, 40);
  if (!billNo) throw new Error('Bill number is required.');
  if (!payload.lines.length) throw new Error('Bill must contain at least one product.');

  const date = localISODate();
  const time = new Date().toTimeString().slice(0, 5);
  const accessEmails = buildAccessEmails(user, knownEmails);

  const uniqueItemIds = [...new Set(payload.lines.map((l) => sanitizeId(l.itemId)))];
  const qtyByItem = new Map<string, number>();
  payload.lines.forEach((l) => {
    const k = sanitizeId(l.itemId);
    qtyByItem.set(k, (qtyByItem.get(k) || 0) + (Number(l.qty) || 0));
  });

  const cleanPhone = payload.customerPhone.replace(/\D/g, '');
  const custKey = cleanPhone.length >= 7 ? sanitizeId(cleanPhone.slice(-10)) : '';

  const subtotal = payload.lines.reduce((acc, l) => acc + Number(l.qty) * Number(l.price), 0);
  const discountTotal = Math.max(0, Number(payload.discount) || 0);
  const loyaltyRedeemed = Math.max(0, Math.round(Number(payload.loyaltyRedeemed) || 0));
  const loyaltyDiscount = Math.max(0, Number(payload.loyaltyDiscount) || 0);
  const pointsRate = Math.max(0, Number(payload.loyaltyPointsPer100 ?? 1));
  const netBillTotal = Math.max(0, Number((payload.cash + payload.upi).toFixed(2)));

  try {
    await runTransaction(db, async (tx) => {
      // 1. READS FIRST (Firestore transaction requirement)
      const productSnaps = new Map<string, { stock: number; costEach: number; hsnCode: string; gstRate: number }>();
      for (const itemId of uniqueItemIds) {
        const pRef = doc(db, 'products', itemId);
        const pSnap = await tx.get(pRef);
        if (!pSnap.exists()) {
          throw new Error(`Product ${itemId} no longer exists in database.`);
        }
        const pData = pSnap.data();
        const currStock = Number(pData.stock) || 0;
        const needed = qtyByItem.get(itemId) || 0;
        if (currStock < needed) {
          throw new Error(
            `Insufficient stock for ${String(pData.name || itemId)}. Available: ${currStock}, needed: ${needed}`
          );
        }
        productSnaps.set(itemId, {
          stock: currStock,
          costEach: Math.max(0, Number(pData.purchasePrice) || 0),
          hsnCode: String(pData.hsnCode || ''),
          gstRate: Math.max(0, Number(pData.gstRate) || 0),
        });
      }

      let couponSnapData: { ref: ReturnType<typeof doc>; usedCount: number } | null = null;
      if (payload.couponId) {
        const cRef = doc(db, 'coupons', sanitizeId(payload.couponId));
        const cSnap = await tx.get(cRef);
        if (cSnap.exists() && cSnap.data().active === true) {
          couponSnapData = { ref: cRef, usedCount: Number(cSnap.data().usedCount) || 0 };
        }
      }

      let creditSnapRef: ReturnType<typeof doc> | null = null;
      if (payload.creditNoteId) {
        const crRef = doc(db, 'returns', sanitizeId(payload.creditNoteId));
        const crSnap = await tx.get(crRef);
        if (!crSnap.exists()) throw new Error('Selected Store Credit Note not found.');
        if (crSnap.data().creditRedeemed === true) {
          throw new Error('This Store Credit Note has already been redeemed.');
        }
        creditSnapRef = crRef;
      }

      let existingCustomer: Record<string, unknown> | null = null;
      const custRef = custKey ? doc(db, 'customers', custKey) : null;
      if (custRef) {
        const custSnap = await tx.get(custRef);
        if (custSnap.exists()) existingCustomer = custSnap.data() as Record<string, unknown>;
      }

      if (loyaltyRedeemed > 0) {
        const availPts = existingCustomer ? Number(existingCustomer.points) || 0 : 0;
        if (availPts < loyaltyRedeemed) {
          throw new Error(`Customer only has ${availPts} loyalty points available.`);
        }
      }

      // 2. WRITES
      for (const itemId of uniqueItemIds) {
        const prevStock = productSnaps.get(itemId)?.stock || 0;
        const deducted = qtyByItem.get(itemId) || 0;
        tx.update(doc(db, 'products', itemId), {
          stock: Math.max(0, Number((prevStock - deducted).toFixed(3))),
          updatedAt: serverTimestamp(),
        });
      }

      // Allocate discounts proportionally to each line's margin headroom so no item drops below buy price
      const lineFloors = payload.lines.map((line) => {
        const itemSnap = productSnaps.get(sanitizeId(line.itemId));
        const costEach = Math.max(0, Number(line.costEach ?? itemSnap?.costEach ?? 0));
        const rawLine = Number((Number(line.qty) * Number(line.price)).toFixed(2));
        const minLine = Number((Number(line.qty) * costEach).toFixed(2));
        const headroom = Math.max(0, Number((rawLine - minLine).toFixed(2)));
        return { rawLine, minLine, headroom, costEach, itemSnap };
      });
      const totalHeadroom = Number(
        lineFloors.reduce((acc, x) => acc + x.headroom, 0).toFixed(2)
      );
      if (discountTotal > totalHeadroom + 0.05) {
        throw new Error(
          `Discount (${discountTotal}) exceeds profit margin headroom (${totalHeadroom}). Total cannot go below buy price.`
        );
      }

      let remainingDisc = discountTotal;
      const lineNets = lineFloors.map((lf, idx) => {
        if (discountTotal <= 0 || totalHeadroom <= 0) return lf.rawLine;
        const rawShare =
          idx === lineFloors.length - 1
            ? remainingDisc
            : Number(((discountTotal * lf.headroom) / totalHeadroom).toFixed(2));
        const clampedDisc = Math.min(lf.headroom, Math.max(0, rawShare));
        remainingDisc = Number((remainingDisc - clampedDisc).toFixed(2));
        return Math.max(lf.minLine, Number((lf.rawLine - clampedDisc).toFixed(2)));
      });

      payload.lines.forEach((line, idx) => {
        const lineId = sanitizeId(`${billNo}_L${idx + 1}_${uid().slice(-4)}`);
        const lf = lineFloors[idx];
        const itemSnap = lf.itemSnap;
        const lineNet = lineNets[idx] ?? lf.rawLine;
        const gstRate = Math.max(0, Number(line.gstRate ?? itemSnap?.gstRate ?? 0));
        const gstAmount =
          line.gstAmount !== undefined
            ? Math.max(0, Number(line.gstAmount) || 0)
            : gstRate > 0
            ? Number(((lineNet * gstRate) / (100 + gstRate)).toFixed(2))
            : 0;
        tx.set(doc(db, 'sales', lineId), {
          lineId,
          billNo,
          storeId: STORE_ID,
          date,
          time,
          itemId: clip(sanitizeId(line.itemId), 64),
          itemName: clip(line.name, 200),
          category: clip(line.cat || 'General', 80),
          qty: Number(line.qty),
          priceEach: Number(line.price),
          costEach: Number(line.costEach ?? itemSnap?.costEach ?? 0),
          hsnCode: clip(line.hsnCode ?? itemSnap?.hsnCode ?? '', 20),
          gstRate,
          gstAmount,
          total: lineNet,
          cashPaid: idx === 0 ? Math.max(0, Number(payload.cash) || 0) : 0,
          upiPaid: idx === 0 ? Math.max(0, Number(payload.upi) || 0) : 0,
          discount: idx === 0 ? discountTotal : 0,
          loyaltyRedeemed: idx === 0 ? loyaltyRedeemed : 0,
          loyaltyDiscount: idx === 0 ? loyaltyDiscount : 0,
          couponCode: idx === 0 ? clip(payload.couponCode, 40) : '',
          creditNoteUsed: idx === 0 ? clip(payload.creditNoteNo, 64) : '',
          soldBy: clip(user.name, 120),
          customerName: clip(payload.customerName, 120),
          customerPhone: clip(payload.customerPhone, 24),
          voided: false,
          accessEmails,
          createdByUid: actorUid,
          createdAt: serverTimestamp(),
        });
      });

      if (couponSnapData) {
        tx.update(couponSnapData.ref, {
          usedCount: couponSnapData.usedCount + 1,
          updatedAt: serverTimestamp(),
        });
      }

      if (creditSnapRef) {
        tx.update(creditSnapRef, {
          creditRedeemed: true,
          redeemedBillNo: billNo,
          updatedAt: serverTimestamp(),
        });
      }

      if (custRef && custKey) {
        const earnedPoints = Math.floor(netBillTotal / 100) * pointsRate;
        if (existingCustomer) {
          const nextSpent = Number(((Number(existingCustomer.spent) || 0) + netBillTotal).toFixed(2));
          const nextPoints = Math.max(
            0,
            Math.round((Number(existingCustomer.points) || 0) - loyaltyRedeemed + earnedPoints)
          );
          const autoTier = computeCustomerSegment(nextSpent);
          const curSeg = String(existingCustomer.segment || 'Regular');
          const nextSeg = curSeg === 'Bridal VIP' ? curSeg : autoTier;
          tx.update(custRef, {
            name: clip(payload.customerName || existingCustomer.name || 'Customer', 120),
            visits: (Number(existingCustomer.visits) || 0) + 1,
            spent: nextSpent,
            points: nextPoints,
            segment: nextSeg,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(custRef, {
            id: custKey,
            storeId: STORE_ID,
            name: clip(payload.customerName || `Customer ${custKey.slice(-4)}`, 120),
            phone: custKey,
            dob: '',
            anniversary: '',
            preference: 'Not specified',
            segment: computeCustomerSegment(netBillTotal),
            visits: 1,
            spent: netBillTotal,
            points: earnedPoints,
            accessEmails,
            createdByUid: actorUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
    });
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes('Insufficient stock') ||
        err.message.includes('no longer exists') ||
        err.message.includes('Store Credit Note') ||
        err.message.includes('loyalty points'))
    ) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, `sales/${billNo}`);
  }

  await logActivityDb(
    user,
    'Sale Completed',
    `Bill ${billNo} · ₹${netBillTotal} (${payload.lines.length} lines)`
  );
  return { billNo, date, time };
}

export interface QuickMiscSalePayload {
  billNo?: string;
  amount: number;
  costAmount?: number;
  itemName?: string;
  cash: number;
  upi: number;
  customerName?: string;
  customerPhone?: string;
  gstRate?: number;
}

export async function completeQuickMiscSaleDb(
  user: UserSession,
  payload: QuickMiscSalePayload,
  knownEmails: string[] = []
): Promise<{ billNo: string; date: string; time: string; itemName: string; amount: number }> {
  const actorUid = currentActorUid();
  const amount = Number((Number(payload.amount) || 0).toFixed(2));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Enter a custom sale amount greater than zero.');
  }

  const cash = Math.max(0, Number((Number(payload.cash) || 0).toFixed(2)));
  const upi = Math.max(0, Number((Number(payload.upi) || 0).toFixed(2)));
  if (Math.abs(amount - (cash + upi)) >= 0.01) {
    throw new Error('Cash + UPI must exactly equal the Quick Sale amount.');
  }

  const date = localISODate();
  const time = new Date().toTimeString().slice(0, 5);
  const billNo =
    clip(payload.billNo, 40) ||
    `QS${date.slice(2).replace(/-/g, '')}-${String(Math.floor(100 + Math.random() * 900))}`;
  const itemName = clip(payload.itemName, 200) || 'Miscellaneous Item';
  const lineId = sanitizeId(`${billNo}_MISC_${uid().slice(-4)}`);
  const accessEmails = buildAccessEmails(user, knownEmails);
  const costEach = Math.max(0, Number(payload.costAmount) || 0);
  const gstRate = Math.max(0, Math.min(28, Number(payload.gstRate) || 0));
  const gstAmount = gstRate > 0 ? Number(((amount * gstRate) / (100 + gstRate)).toFixed(2)) : 0;

  const cleanPhone = String(payload.customerPhone || '').replace(/\D/g, '');
  const custKey = cleanPhone.length >= 7 ? sanitizeId(cleanPhone.slice(-10)) : '';
  const customerName = clip(payload.customerName, 120);
  const customerPhone = clip(payload.customerPhone, 24);

  try {
    await runTransaction(db, async (tx) => {
      let existingCustomer: Record<string, unknown> | null = null;
      const custRef = custKey ? doc(db, 'customers', custKey) : null;
      if (custRef) {
        const custSnap = await tx.get(custRef);
        if (custSnap.exists()) existingCustomer = custSnap.data() as Record<string, unknown>;
      }

      tx.set(doc(db, 'sales', lineId), {
        lineId,
        billNo,
        storeId: STORE_ID,
        date,
        time,
        itemId: 'MISC',
        itemName,
        category: 'Miscellaneous',
        qty: 1,
        priceEach: amount,
        costEach,
        hsnCode: '9999',
        gstRate,
        gstAmount,
        total: amount,
        cashPaid: cash,
        upiPaid: upi,
        discount: 0,
        loyaltyRedeemed: 0,
        loyaltyDiscount: 0,
        couponCode: '',
        creditNoteUsed: '',
        soldBy: clip(user.name || user.email || 'Staff', 120),
        customerName,
        customerPhone,
        voided: false,
        accessEmails,
        createdByUid: actorUid,
        createdAt: serverTimestamp(),
      });

      if (custRef && custKey) {
        const earnedPoints = Math.floor(amount / 100);
        if (existingCustomer) {
          const nextSpent = Number(((Number(existingCustomer.spent) || 0) + amount).toFixed(2));
          tx.update(custRef, {
            name: clip(customerName || existingCustomer.name || 'Customer', 120),
            visits: (Number(existingCustomer.visits) || 0) + 1,
            spent: nextSpent,
            points: (Number(existingCustomer.points) || 0) + earnedPoints,
            segment:
              existingCustomer.segment === 'Bridal VIP'
                ? 'Bridal VIP'
                : computeCustomerSegment(nextSpent),
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(custRef, {
            id: custKey,
            storeId: STORE_ID,
            name: clip(customerName || `Customer ${custKey.slice(-4)}`, 120),
            phone: custKey,
            dob: '',
            anniversary: '',
            preference: 'Not specified',
            segment: computeCustomerSegment(amount),
            visits: 1,
            spent: amount,
            points: earnedPoints,
            accessEmails,
            createdByUid: actorUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `sales/${lineId}`);
  }

  await logActivityDb(
    user,
    'Quick Misc Sale',
    `Bill ${billNo} · ${itemName} · ₹${amount}`
  );
  return { billNo, date, time, itemName, amount };
}

export async function voidSaleBillDb(
  user: UserSession,
  billNo: string,
  reason: string
): Promise<void> {
  const cleanBill = clip(billNo, 40);
  if (!cleanBill) throw new Error('Bill number missing.');
  const constraints: QueryConstraint[] = [
    where('storeId', '==', STORE_ID),
    where('billNo', '==', cleanBill),
  ];
  if (!isVerifiedEmailOwnerSession() && user.role !== 'Owner') {
    constraints.push(where('accessEmails', 'array-contains', user.email.trim().toLowerCase()));
  }

  let docs;
  try {
    const snap = await getDocs(query(collection(db, 'sales'), ...constraints));
    docs = snap.docs;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'sales');
  }
  if (!docs || !docs.length) throw new Error('Sale lines not found.');

  const first = docs[0].data() as Record<string, unknown>;
  if (first.voided === true) throw new Error('This bill is already voided.');

  const totalBill = docs.reduce((acc, d) => acc + (Number(d.data().total) || 0), 0);
  const redeemedPts = docs.reduce((acc, d) => acc + (Number(d.data().loyaltyRedeemed) || 0), 0);
  const cleanPhone = String(first.customerPhone || '').replace(/\D/g, '');
  const custKey = cleanPhone.length >= 7 ? sanitizeId(cleanPhone.slice(-10)) : '';

  const restockQty = new Map<string, number>();
  docs.forEach((d) => {
    const line = d.data();
    if (line.itemId && line.itemId !== 'MISC') {
      const pid = sanitizeId(String(line.itemId));
      restockQty.set(pid, (restockQty.get(pid) || 0) + (Number(line.qty) || 0));
    }
  });

  try {
    await runTransaction(db, async (tx) => {
      const prodTargets: Array<{ ref: ReturnType<typeof doc>; nextStock: number }> = [];
      for (const [pid, qty] of restockQty.entries()) {
        const pRef = doc(db, 'products', pid);
        const pSnap = await tx.get(pRef);
        if (pSnap.exists()) {
          prodTargets.push({
            ref: pRef,
            nextStock: Number(((Number(pSnap.data().stock) || 0) + qty).toFixed(3)),
          });
        }
      }

      const custRef = custKey ? doc(db, 'customers', custKey) : null;
      let custSnapData: Record<string, unknown> | null = null;
      if (custRef) {
        const cSnap = await tx.get(custRef);
        if (cSnap.exists()) custSnapData = cSnap.data() as Record<string, unknown>;
      }

      for (const t of prodTargets) {
        tx.update(t.ref, { stock: t.nextStock, updatedAt: serverTimestamp() });
      }

      const voidedAt = new Date().toISOString().slice(0, 32);
      docs.forEach((d) => {
        tx.update(d.ref, {
          voided: true,
          voidReason: clip(reason || 'Cancelled by Owner', 200),
          voidedBy: clip(user.name, 120),
          voidedAt,
        });
      });

      if (custRef && custSnapData) {
        const earned = Math.floor(totalBill / 100);
        const nextSpent = Math.max(0, Number(((Number(custSnapData.spent) || 0) - totalBill).toFixed(2)));
        const nextPts = Math.max(0, Math.round((Number(custSnapData.points) || 0) - earned + redeemedPts));
        tx.update(custRef, {
          visits: Math.max(0, (Number(custSnapData.visits) || 0) - 1),
          spent: nextSpent,
          points: nextPts,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `sales/${cleanBill}`);
  }

  await logActivityDb(user, 'Bill Voided', `${cleanBill} · ₹${totalBill} · ${reason}`);
}

// ============================================================
// Returns & Credit Notes
// ============================================================

export async function processReturnTransaction(
  user: UserSession,
  params: {
    billNo: string;
    itemId: string;
    itemName: string;
    qty: number;
    refundAmount: number;
    reason: string;
    condition: 'Resalable' | 'Damaged';
    refundMode: 'Cash Drawer' | 'UPI' | 'Store Credit';
    customerName: string;
    customerPhone: string;
    loyaltyPointsPer100?: number;
  },
  knownEmails: string[] = []
): Promise<ReturnRecord> {
  const actorUid = currentActorUid();
  const id = sanitizeId('ret_' + uid());
  const date = localISODate();
  const time = new Date().toTimeString().slice(0, 5);
  const cnNo =
    'CN-' +
    date.slice(2).replace(/-/g, '') +
    '-' +
    String(Math.floor(100 + Math.random() * 900));
  const accessEmails = buildAccessEmails(user, knownEmails);
  const cleanItemId = sanitizeId(params.itemId);
  const refundAmt = Math.max(0, Number(params.refundAmount) || 0);
  const pointsRate = Math.max(0, Number(params.loyaltyPointsPer100 ?? 1));
  const loyaltyClawedBack = Math.floor(refundAmt / 100) * pointsRate;

  const cleanPhone = String(params.customerPhone || '').replace(/\D/g, '');
  const custKey = cleanPhone.length >= 7 ? sanitizeId(cleanPhone.slice(-10)) : '';

  const docData = {
    id,
    creditNoteNo: cnNo,
    storeId: STORE_ID,
    date,
    time,
    billNo: clip(params.billNo, 40),
    itemId: clip(cleanItemId, 64),
    itemName: clip(params.itemName, 200) || 'Item',
    qty: Math.max(1, Number(params.qty) || 1),
    refundAmount: refundAmt,
    reason: clip(params.reason, 200),
    condition: params.condition,
    refundMode: params.refundMode,
    customerName: clip(params.customerName || 'Walk-in', 120),
    customerPhone: clip(params.customerPhone, 24),
    processedBy: clip(user.name, 120),
    creditRedeemed: false,
    redeemedBillNo: '',
    loyaltyClawedBack,
    accessEmails,
    createdByUid: actorUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await runTransaction(db, async (tx) => {
      let restockTarget: { ref: ReturnType<typeof doc>; nextStock: number } | null = null;
      if (params.condition === 'Resalable' && cleanItemId && cleanItemId !== 'MISC') {
        const pRef = doc(db, 'products', cleanItemId);
        const pSnap = await tx.get(pRef);
        if (pSnap.exists()) {
          restockTarget = {
            ref: pRef,
            nextStock: (Number(pSnap.data().stock) || 0) + docData.qty,
          };
        }
      }

      const custRef = custKey ? doc(db, 'customers', custKey) : null;
      let custData: Record<string, unknown> | null = null;
      if (custRef) {
        const custSnap = await tx.get(custRef);
        if (custSnap.exists()) custData = custSnap.data() as Record<string, unknown>;
      }

      if (restockTarget) {
        tx.update(restockTarget.ref, {
          stock: restockTarget.nextStock,
          updatedAt: serverTimestamp(),
        });
      }

      if (custRef && custData) {
        tx.update(custRef, {
          spent: Math.max(0, Number(((Number(custData.spent) || 0) - refundAmt).toFixed(2))),
          points: Math.max(0, Math.round((Number(custData.points) || 0) - loyaltyClawedBack)),
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(doc(db, 'returns', id), docData);

      // Finance transaction requires Owner permission per security rules
      if (
        user.role === 'Owner' &&
        (params.refundMode === 'Cash Drawer' || params.refundMode === 'UPI') &&
        docData.refundAmount > 0
      ) {
        tx.set(doc(db, 'financeTx', id), {
          id,
          storeId: STORE_ID,
          date,
          category: 'customer_refund',
          from: params.refundMode === 'Cash Drawer' ? 'drawer' : 'upi',
          to: '',
          amount: docData.refundAmount,
          party: docData.customerName,
          personId: '',
          reference: cnNo,
          note: clip(`Return ${docData.itemName} × ${docData.qty} (${docData.billNo})`, 400),
          createdBy: clip(user.name, 120),
          ownerUid: actorUid,
          createdByUid: actorUid,
          createdAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `returns/${id}`);
  }

  await logActivityDb(
    user,
    'Return Processed',
    `${cnNo} · ${docData.itemName} × ${docData.qty} (${docData.refundMode})`
  );

  return {
    id,
    creditNoteNo: cnNo,
    date,
    time,
    billNo: docData.billNo,
    itemId: docData.itemId,
    itemName: docData.itemName,
    qty: docData.qty,
    refundAmount: docData.refundAmount,
    reason: docData.reason,
    condition: docData.condition,
    refundMode: docData.refundMode,
    customerName: docData.customerName,
    customerPhone: docData.customerPhone,
    processedBy: docData.processedBy,
    creditRedeemed: false,
    redeemedBillNo: '',
    loyaltyClawedBack,
  };
}

export async function markCreditRedeemedDb(id: string, redeemedBillNo = 'MANUAL'): Promise<void> {
  const cleanId = sanitizeId(id);
  try {
    await updateDoc(doc(db, 'returns', cleanId), {
      creditRedeemed: true,
      redeemedBillNo: clip(redeemedBillNo, 40),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `returns/${cleanId}`);
  }
}

// ============================================================
// Promo Coupons
// ============================================================

export async function saveCouponDb(
  user: UserSession,
  input: Omit<PromoCoupon, 'id' | 'usedCount'> & { id?: string },
  knownEmails: string[] = []
): Promise<void> {
  const actorUid = currentActorUid();
  const id = sanitizeId(input.id || 'cp_' + uid());
  try {
    await setDoc(doc(db, 'coupons', id), {
      id,
      storeId: STORE_ID,
      code: clip(input.code.toUpperCase(), 32),
      title: clip(input.title, 160),
      type: input.type === 'flat' ? 'flat' : 'percent',
      value: Math.max(0.01, Number(input.value) || 1),
      minBill: Math.max(0, Number(input.minBill) || 0),
      expiry: clip(input.expiry, 20),
      active: Boolean(input.active),
      usedCount: 0,
      accessEmails: buildAccessEmails(user, knownEmails),
      createdByUid: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `coupons/${id}`);
  }
  await logActivityDb(user, 'Offer Created', `Coupon ${input.code.toUpperCase()}`);
}

export async function toggleCouponDb(id: string, nextActive: boolean): Promise<void> {
  const cleanId = sanitizeId(id);
  try {
    await updateDoc(doc(db, 'coupons', cleanId), {
      active: nextActive,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `coupons/${cleanId}`);
  }
}

export async function deleteCouponDb(id: string): Promise<void> {
  const cleanId = sanitizeId(id);
  try {
    await deleteDoc(doc(db, 'coupons', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `coupons/${cleanId}`);
  }
}

// ============================================================
// Bridal Studio Bookings & Rentals
// ============================================================

export async function saveBookingDb(
  user: UserSession,
  input: Omit<BridalBooking, 'id' | 'createdAt'>,
  knownEmails: string[] = []
): Promise<void> {
  const actorUid = currentActorUid();
  const id = sanitizeId('bk_' + uid());
  try {
    await setDoc(doc(db, 'bookings', id), {
      id,
      storeId: STORE_ID,
      name: clip(input.name, 120),
      phone: clip(input.phone, 24),
      bookingType: input.bookingType === 'Rental' ? 'Rental' : 'Order',
      eventDate: clip(input.eventDate, 20),
      pickupDate: clip(input.pickupDate, 20),
      returnDate: clip(input.returnDate, 20),
      trialDate: clip(input.trialDate, 20),
      measurements: clip(input.measurements, 400),
      items: clip(input.items, 500),
      linkedSkuIds: (input.linkedSkuIds || []).slice(0, 30),
      status: clip(input.status || 'Confirmed', 40),
      total: Math.max(0, Number(input.total) || 0),
      advance: Math.max(0, Number(input.advance) || 0),
      securityDeposit: Math.max(0, Number(input.securityDeposit) || 0),
      depositReturned: Boolean(input.depositReturned),
      notes: clip(input.notes, 500),
      accessEmails: buildAccessEmails(user, knownEmails),
      createdByUid: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `bookings/${id}`);
  }
  await logActivityDb(user, 'Bridal Booking Saved', `${input.name} (${input.bookingType})`);
}

export async function updateBookingDb(
  id: string,
  updates: Partial<
    Pick<
      BridalBooking,
      | 'status'
      | 'advance'
      | 'depositReturned'
      | 'notes'
      | 'returnDate'
      | 'trialDate'
      | 'measurements'
      | 'items'
      | 'linkedSkuIds'
      | 'total'
      | 'pickupDate'
      | 'eventDate'
    >
  >
): Promise<void> {
  const cleanId = sanitizeId(id);
  const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.status !== undefined) patch.status = clip(updates.status, 40);
  if (updates.advance !== undefined) patch.advance = Math.max(0, Number(updates.advance) || 0);
  if (updates.depositReturned !== undefined) patch.depositReturned = Boolean(updates.depositReturned);
  if (updates.notes !== undefined) patch.notes = clip(updates.notes, 500);
  if (updates.returnDate !== undefined) patch.returnDate = clip(updates.returnDate, 20);
  if (updates.trialDate !== undefined) patch.trialDate = clip(updates.trialDate, 20);
  if (updates.measurements !== undefined) patch.measurements = clip(updates.measurements, 400);
  if (updates.items !== undefined) patch.items = clip(updates.items, 500);
  if (updates.linkedSkuIds !== undefined) patch.linkedSkuIds = updates.linkedSkuIds.slice(0, 30);
  if (updates.total !== undefined) patch.total = Math.max(0, Number(updates.total) || 0);
  if (updates.pickupDate !== undefined) patch.pickupDate = clip(updates.pickupDate, 20);
  if (updates.eventDate !== undefined) patch.eventDate = clip(updates.eventDate, 20);
  try {
    await updateDoc(doc(db, 'bookings', cleanId), patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `bookings/${cleanId}`);
  }
}

export async function deleteBookingDb(id: string): Promise<void> {
  const cleanId = sanitizeId(id);
  try {
    await deleteDoc(doc(db, 'bookings', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `bookings/${cleanId}`);
  }
}

export async function recordBookingPaymentDb(
  user: UserSession,
  booking: BridalBooking,
  params: {
    addAdvance?: number;
    refundDeposit?: boolean;
    account: 'drawer' | 'upi' | 'bank' | 'vault';
    note?: string;
  }
): Promise<void> {
  const cleanId = sanitizeId(booking.id);
  const actorUid = currentActorUid();
  const due = Math.max(0, (Number(booking.total) || 0) - (Number(booking.advance) || 0));
  const addAdv = Math.max(0, Math.min(due, Number(params.addAdvance) || 0));
  const doRefund = Boolean(params.refundDeposit) && !booking.depositReturned && (Number(booking.securityDeposit) || 0) > 0;
  if (addAdv <= 0 && !doRefund) {
    throw new Error('Enter a valid balance payment or select deposit refund.');
  }

  const date = localISODate();
  const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (addAdv > 0) {
    patch.advance = Number(((Number(booking.advance) || 0) + addAdv).toFixed(2));
  }
  if (doRefund) {
    patch.depositReturned = true;
    patch.status = 'Returned';
  }

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings', cleanId), patch);
    if (user.role === 'Owner') {
      if (addAdv > 0) {
        const txId = sanitizeId('bkpay_' + uid());
        batch.set(doc(db, 'financeTx', txId), {
          id: txId,
          storeId: STORE_ID,
          date,
          category: 'income',
          from: '',
          to: params.account,
          amount: addAdv,
          party: clip(booking.name, 140),
          personId: '',
          reference: clip(cleanId, 80),
          note: clip(params.note || `Bridal booking payment · ${booking.name}`, 400),
          createdBy: clip(user.name || 'Owner', 120),
          ownerUid: actorUid,
          createdByUid: actorUid,
          createdAt: serverTimestamp(),
        });
      }
      if (doRefund) {
        const refTxId = sanitizeId('bkdep_' + uid());
        batch.set(doc(db, 'financeTx', refTxId), {
          id: refTxId,
          storeId: STORE_ID,
          date,
          category: 'customer_refund',
          from: params.account,
          to: '',
          amount: Number(booking.securityDeposit) || 0,
          party: clip(booking.name, 140),
          personId: '',
          reference: clip(cleanId, 80),
          note: clip(`Security deposit refunded · ${booking.name}`, 400),
          createdBy: clip(user.name || 'Owner', 120),
          ownerUid: actorUid,
          createdByUid: actorUid,
          createdAt: serverTimestamp(),
        });
      }
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `bookings/${cleanId}`);
  }
  await logActivityDb(
    user,
    'Bridal Booking Payment',
    `${booking.name}${addAdv > 0 ? ` · +₹${addAdv}` : ''}${doRefund ? ` · Deposit ₹${booking.securityDeposit} refunded` : ''}`
  );
}

// ============================================================
// Customers & Loyalty
// ============================================================

export async function saveCustomerDb(
  user: UserSession,
  input: {
    name: string;
    phone: string;
    dob?: string;
    anniversary?: string;
    preference?: string;
    segment?: string;
  },
  knownEmails: string[] = []
): Promise<void> {
  const actorUid = currentActorUid();
  const cleanPhone = input.phone.replace(/\D/g, '');
  const id = sanitizeId(cleanPhone.length >= 10 ? cleanPhone.slice(-10) : cleanPhone);
  const ref = doc(db, 'customers', id);

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        name: clip(input.name, 120),
        dob: clip(input.dob, 20),
        anniversary: clip(input.anniversary, 20),
        preference: clip(input.preference || 'Not specified', 80),
        segment: clip(input.segment || 'Regular', 40),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        id,
        storeId: STORE_ID,
        name: clip(input.name, 120),
        phone: id,
        dob: clip(input.dob, 20),
        anniversary: clip(input.anniversary, 20),
        preference: clip(input.preference || 'Not specified', 80),
        segment: clip(input.segment || 'Regular', 40),
        visits: 0,
        spent: 0,
        points: 0,
        accessEmails: buildAccessEmails(user, knownEmails),
        createdByUid: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `customers/${id}`);
  }
}

export async function adjustCustomerPointsDb(id: string, newPoints: number): Promise<void> {
  const cleanId = sanitizeId(id);
  try {
    await updateDoc(doc(db, 'customers', cleanId), {
      points: Math.max(0, Math.round(Number(newPoints) || 0)),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `customers/${cleanId}`);
  }
}

// ============================================================
// Suppliers, Purchases & Stock Audits
// ============================================================

export async function saveSupplierDb(
  user: UserSession,
  input: Omit<SupplierRecord, 'id'>,
  knownEmails: string[] = []
): Promise<void> {
  const actorUid = currentActorUid();
  const id = sanitizeId('sup_' + uid());
  try {
    await setDoc(doc(db, 'suppliers', id), {
      id,
      storeId: STORE_ID,
      name: clip(input.name, 140),
      contact: clip(input.contact, 120),
      phone: clip(input.phone, 24),
      city: clip(input.city, 80),
      terms: clip(input.terms || 'Immediate', 40),
      notes: clip(input.notes, 400),
      accessEmails: buildAccessEmails(user, knownEmails),
      createdByUid: actorUid,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `suppliers/${id}`);
  }
}

export async function deleteSupplierDb(id: string): Promise<void> {
  const cleanId = sanitizeId(id);
  try {
    await deleteDoc(doc(db, 'suppliers', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `suppliers/${cleanId}`);
  }
}

export async function savePurchaseDb(
  user: UserSession,
  input: Omit<PurchaseEntry, 'id'>,
  knownEmails: string[] = []
): Promise<void> {
  const actorUid = currentActorUid();
  const id = sanitizeId('pur_' + uid());
  const amount = Math.max(0.01, Number(input.amount) || 0);
  const paid = Math.max(0, Math.min(amount, Number(input.paid) || 0));
  const date = isoDay(input.date);
  const accessEmails = buildAccessEmails(user, knownEmails);
  const items = (input.items || []).slice(0, 100);
  const shouldIncrementStock =
    items.length > 0 && (input.status === 'Received' || input.status === 'Partially received');

  try {
    await runTransaction(db, async (tx) => {
      const productPatches: Array<{ ref: ReturnType<typeof doc>; patch: Record<string, unknown> }> = [];
      if (shouldIncrementStock) {
        for (const item of items) {
          const pid = sanitizeId(item.productId);
          const pRef = doc(db, 'products', pid);
          const pSnap = await tx.get(pRef);
          if (pSnap.exists()) {
            const pData = pSnap.data();
            const patch: Record<string, unknown> = {
              stock: Number(((Number(pData.stock) || 0) + (Number(item.qty) || 0)).toFixed(3)),
              updatedAt: serverTimestamp(),
            };
            if (item.unitCost > 0) patch.purchasePrice = Number(item.unitCost);
            if (item.batchNo) patch.batchNo = clip(item.batchNo, 64);
            if (item.expiry) patch.expiry = clip(item.expiry, 20);
            productPatches.push({ ref: pRef, patch });
          }
        }
      }

      for (const { ref, patch } of productPatches) {
        tx.update(ref, patch);
      }

      tx.set(doc(db, 'purchases', id), {
        id,
        storeId: STORE_ID,
        supplier: clip(input.supplier, 140),
        invoice: clip(input.invoice, 64),
        date,
        status: clip(input.status || 'Received', 40),
        amount,
        paid,
        paymentMode: clip(input.paymentMode || 'drawer', 32),
        items,
        notes: clip(input.notes, 400),
        accessEmails,
        createdByUid: actorUid,
        createdAt: serverTimestamp(),
      });

      if (user.role === 'Owner' && paid > 0 && input.paymentMode && input.paymentMode !== 'credit') {
        tx.set(doc(db, 'financeTx', id), {
          id,
          storeId: STORE_ID,
          date,
          category: 'vendor_payment',
          from: clip(input.paymentMode, 24),
          to: '',
          amount: paid,
          party: clip(input.supplier, 140),
          personId: '',
          reference: clip(input.invoice || id, 80),
          note: clip(`Purchase GRN · ${input.supplier}${items.length ? ` (${items.length} SKUs)` : ''}`, 400),
          createdBy: clip(user.name || 'Owner', 120),
          ownerUid: actorUid,
          createdByUid: actorUid,
          createdAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `purchases/${id}`);
  }
  await logActivityDb(
    user,
    'Purchase Recorded',
    `${input.supplier} · ₹${amount}${items.length ? ` · ${items.length} SKUs restocked` : ''}`
  );
}

export async function recordPurchasePaymentDb(
  user: UserSession,
  purchase: PurchaseEntry,
  addPaid: number,
  paymentMode: 'drawer' | 'bank' | 'upi' | 'vault'
): Promise<void> {
  const actorUid = currentActorUid();
  const cleanId = sanitizeId(purchase.id);
  const due = Math.max(0, (Number(purchase.amount) || 0) - (Number(purchase.paid) || 0));
  const pay = Math.max(0.01, Math.min(due, Number(addPaid) || 0));
  if (due <= 0 || pay <= 0) throw new Error('No balance remaining on this invoice.');

  const nextPaid = Number(((Number(purchase.paid) || 0) + pay).toFixed(2));
  const txId = sanitizeId('purpay_' + uid());
  const date = localISODate();

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'purchases', cleanId), {
      paid: nextPaid,
      paymentMode,
      updatedAt: serverTimestamp(),
    });
    if (user.role === 'Owner') {
      batch.set(doc(db, 'financeTx', txId), {
        id: txId,
        storeId: STORE_ID,
        date,
        category: 'vendor_payment',
        from: paymentMode,
        to: '',
        amount: pay,
        party: clip(purchase.supplier, 140),
        personId: '',
        reference: clip(purchase.invoice || cleanId, 80),
        note: clip(`Invoice payment · ${purchase.supplier}`, 400),
        createdBy: clip(user.name || 'Owner', 120),
        ownerUid: actorUid,
        createdByUid: actorUid,
        createdAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `purchases/${cleanId}`);
  }
  await logActivityDb(user, 'Supplier Payment', `${purchase.supplier} · ₹${pay} via ${paymentMode}`);
}

export async function deletePurchaseDb(id: string): Promise<void> {
  const cleanId = sanitizeId(id);
  try {
    await deleteDoc(doc(db, 'purchases', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `purchases/${cleanId}`);
  }
}

export async function saveStockAuditDb(
  user: UserSession,
  input: { productId: string; name: string; system: number; actual: number },
  knownEmails: string[] = []
): Promise<void> {
  const actorUid = currentActorUid();
  const id = sanitizeId('aud_' + uid());
  try {
    await setDoc(doc(db, 'stockAudits', id), {
      id,
      storeId: STORE_ID,
      productId: clip(sanitizeId(input.productId), 64),
      name: clip(input.name, 200),
      system: Math.max(0, Number(input.system) || 0),
      actual: Math.max(0, Number(input.actual) || 0),
      date: new Date().toISOString().slice(0, 32),
      auditedBy: clip(user.name, 120),
      accessEmails: buildAccessEmails(user, knownEmails),
      createdByUid: actorUid,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `stockAudits/${id}`);
  }
}

// ============================================================
// Day End Calculations & Submission
// ============================================================

export function computeDayEndStatus(params: {
  today: string;
  sales: SaleRecord[];
  returns: ReturnRecord[];
  reports: DayEndReport[];
  opening?: FinanceOpening | null;
  financeTx?: FinanceTx[];
}): DayEndStatus {
  const { today, sales, returns, reports, opening, financeTx = [] } = params;
  const existing = reports.find((r) => r.date === today);

  const todayRows = sales.filter((s) => s.date === today && s.voided !== true);
  const billMap = new Map<string, SaleRecord>();
  todayRows.forEach((s, i) => {
    const k = s.billNo || s.lineId || `b-${i}`;
    if (!billMap.has(k)) billMap.set(k, s);
  });
  const todayBills = [...billMap.values()];
  const todaySales = todayRows.reduce((acc, s) => acc + (Number(s.total) || 0), 0);
  const todayCashSales = todayBills.reduce((acc, s) => acc + (Number(s.cashPaid) || 0), 0);
  const todayUpiSales = todayBills.reduce((acc, s) => acc + (Number(s.upiPaid) || 0), 0);

  const todayReturns = returns.filter((r) => r.date === today);
  const todayReturnsQty = todayReturns.reduce((acc, r) => acc + (Number(r.qty) || 0), 0);
  const todayReturnsVal = todayReturns.reduce((acc, r) => acc + (Number(r.refundAmount) || 0), 0);
  const cashRefundsToday = todayReturns
    .filter((r) => r.refundMode === 'Cash Drawer')
    .reduce((acc, r) => acc + (Number(r.refundAmount) || 0), 0);
  const upiRefundsToday = todayReturns
    .filter((r) => r.refundMode === 'UPI')
    .reduce((acc, r) => acc + (Number(r.refundAmount) || 0), 0);

  const todayExpenses = financeTx
    .filter((t) => t.date === today && t.category === 'expense')
    .reduce((acc, t) => acc + (Number(t.amount) || 0), 0);

  // Use latest previous close or opening config
  const sortedPrev = [...reports]
    .filter((r) => r.date < today)
    .sort((a, b) => b.date.localeCompare(a.date));
  const prevClose = sortedPrev[0];

  const openingDrawer = prevClose
    ? Number(prevClose.closingCash) || 0
    : Number(opening?.drawer) || 0;
  const openingUpi = prevClose
    ? Number(prevClose.closingUpi) || 0
    : Number(opening?.upi) || 0;
  const openingVault = prevClose
    ? Number(prevClose.closingVault) || 0
    : Number(opening?.vault) || 0;

  let drawerAdjust = 0;
  let upiAdjust = 0;
  let vaultAdjust = 0;
  financeTx
    .filter((t) => t.date === today && t.category !== 'customer_refund')
    .forEach((t) => {
      const amt = Number(t.amount) || 0;
      if (t.to === 'drawer') drawerAdjust += amt;
      if (t.from === 'drawer') drawerAdjust -= amt;
      if (t.to === 'upi') upiAdjust += amt;
      if (t.from === 'upi') upiAdjust -= amt;
      if (t.to === 'vault') vaultAdjust += amt;
      if (t.from === 'vault') vaultAdjust -= amt;
    });

  const expectedCash = Number((openingDrawer + todayCashSales - cashRefundsToday + drawerAdjust).toFixed(2));
  const expectedUpi = Number((openingUpi + todayUpiSales - upiRefundsToday + upiAdjust).toFixed(2));
  const closingVault = Number((openingVault + vaultAdjust).toFixed(2));

  if (existing) {
    return {
      date: today,
      closed: true,
      openingDrawer: existing.openingCash,
      expectedCash: existing.expectedCash,
      closingDrawer: existing.closingCash,
      openingUpi: existing.openingUpi,
      expectedUpi: existing.expectedUpi,
      closingUpi: existing.closingUpi,
      openingVault: existing.openingVault,
      closingVault: existing.closingVault,
      todaySales: existing.sales,
      todayCashSales: existing.cashSales,
      todayUpiSales: existing.upiSales,
      todayBillsCount: existing.bills,
      todayReturnsQty,
      todayReturnsVal: existing.returns,
      todayExpenses: existing.expenses,
      closing: existing,
    };
  }

  return {
    date: today,
    closed: false,
    openingDrawer,
    expectedCash,
    openingUpi,
    expectedUpi,
    openingVault,
    closingVault,
    todaySales,
    todayCashSales,
    todayUpiSales,
    todayBillsCount: todayBills.length,
    todayReturnsQty,
    todayReturnsVal,
    todayExpenses,
  };
}

export async function submitDayEndDb(
  user: UserSession,
  report: Omit<DayEndReport, 'id' | 'closedBy' | 'closedAt'>,
  knownEmails: string[] = []
): Promise<DayEndReport> {
  const actorUid = currentActorUid();
  const id = sanitizeId(`de_${report.date}`);
  const closedAt = new Date().toISOString();
  const cleanCounts: Record<string, number> = {};
  ['500', '200', '100', '50', '20', '10', '5', '2', '1'].forEach((k) => {
    const val = Math.max(0, Math.round(Number(report.counts[k]) || 0));
    if (val > 0) cleanCounts[k] = val;
  });

  const common = {
    closedBy: clip(user.name, 120),
    expectedCash: Number(report.expectedCash) || 0,
    closingCash: Number(report.closingCash) || 0,
    cashDiff: Number(report.cashDiff) || 0,
    expectedUpi: Number(report.expectedUpi) || 0,
    closingUpi: Number(report.closingUpi) || 0,
    upiDiff: Number(report.upiDiff) || 0,
    closingVault: Number(report.closingVault) || 0,
    sales: Number(report.sales) || 0,
    cashSales: Number(report.cashSales) || 0,
    upiSales: Number(report.upiSales) || 0,
    bills: Math.max(0, Math.round(Number(report.bills) || 0)),
    returns: Number(report.returns) || 0,
    expenses: Number(report.expenses) || 0,
    counts: cleanCounts,
    closedAt,
    accessEmails: buildAccessEmails(user, knownEmails),
  };

  const docData = {
    id,
    storeId: STORE_ID,
    date: isoDay(report.date),
    openingCash: Number(report.openingCash) || 0,
    openingUpi: Number(report.openingUpi) || 0,
    openingVault: Number(report.openingVault) || 0,
    ...common,
    createdByUid: actorUid,
    createdAt: serverTimestamp(),
  };

  const ref = doc(db, 'dayEndReports', id);
  try {
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      await updateDoc(ref, common);
    } else {
      await setDoc(ref, docData);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `dayEndReports/${id}`);
  }

  await logActivityDb(user, 'Day End Closed', `${docData.date} · Sales ₹${docData.sales}`);
  return {
    id,
    date: docData.date,
    closedBy: docData.closedBy,
    openingCash: docData.openingCash,
    expectedCash: docData.expectedCash,
    closingCash: docData.closingCash,
    cashDiff: docData.cashDiff,
    openingUpi: docData.openingUpi,
    expectedUpi: docData.expectedUpi,
    closingUpi: docData.closingUpi,
    upiDiff: docData.upiDiff,
    openingVault: docData.openingVault,
    closingVault: docData.closingVault,
    sales: docData.sales,
    cashSales: docData.cashSales,
    upiSales: docData.upiSales,
    bills: docData.bills,
    returns: docData.returns,
    expenses: docData.expenses,
    counts: cleanCounts,
    closedAt,
  };
}

// ============================================================
// Owner Finance & Capital
// ============================================================

export async function saveFinanceTxDb(
  user: UserSession,
  input: Omit<FinanceTx, 'id' | 'createdBy'>,
  alsoWriteFunding?: { type: string; personName: string }
): Promise<FinanceTx> {
  const actorUid = currentActorUid();
  const id = sanitizeId('tx_' + uid());
  const date = isoDay(input.date);
  const createdBy = clip(user.name || 'Owner', 120);
  const amount = Math.max(0.01, Number(input.amount) || 0);

  const txDoc = {
    id,
    storeId: STORE_ID,
    date,
    category: clip(input.category, 48),
    from: clip(input.from, 24),
    to: clip(input.to, 24),
    amount,
    party: clip(input.party, 140),
    personId: clip(input.personId, 64),
    reference: clip(input.reference, 80),
    note: clip(input.note, 400),
    createdBy,
    ownerUid: actorUid,
    createdByUid: actorUid,
    createdAt: serverTimestamp(),
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'financeTx', id), txDoc);
    if (alsoWriteFunding) {
      batch.set(doc(db, 'fundingLedger', id), {
        id,
        storeId: STORE_ID,
        date,
        type: clip(alsoWriteFunding.type, 48),
        personId: clip(input.personId, 64),
        personName: clip(alsoWriteFunding.personName || 'Business', 120),
        amount,
        reference: clip(input.reference, 80),
        note: clip(input.note, 300),
        createdBy,
        ownerUid: actorUid,
        createdByUid: actorUid,
        createdAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `financeTx/${id}`);
  }

  await logActivityDb(user, 'Finance Entry', `${txDoc.category} · ₹${amount}`);
  return {
    id,
    date,
    category: txDoc.category,
    from: txDoc.from,
    to: txDoc.to,
    amount,
    party: txDoc.party,
    personId: txDoc.personId,
    reference: txDoc.reference,
    note: txDoc.note,
    createdBy,
  };
}

export async function fetchFinanceConfigOpeningDb(
  forceRefresh = false
): Promise<FinanceOpening | null> {
  const cached = configDocCache.get('opening');
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    const val = cached.value as FinanceOpening | null;
    return val ? { ...val } : null;
  }
  try {
    const snap = await getDoc(doc(db, 'financeConfig', 'opening'));
    if (!snap.exists()) {
      configDocCache.set('opening', { value: null, fetchedAt: Date.now() });
      return null;
    }
    const d = snap.data();
    const res: FinanceOpening = {
      date: String(d.date || localISODate()),
      drawer: Number(d.drawer) || 0,
      bank: Number(d.bank) || 0,
      upi: Number(d.upi) || 0,
      vault: Number(d.vault) || 0,
    };
    configDocCache.set('opening', { value: res, fetchedAt: Date.now() });
    return { ...res };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'financeConfig/opening');
  }
}

export async function saveOpeningConfigDb(opening: FinanceOpening): Promise<void> {
  const actorUid = currentActorUid();
  const ref = doc(db, 'financeConfig', 'opening');
  try {
    const snap = await getDoc(ref);
    const body = {
      storeId: STORE_ID,
      date: isoDay(opening.date),
      drawer: Math.max(0, Number(opening.drawer) || 0),
      bank: Math.max(0, Number(opening.bank) || 0),
      upi: Math.max(0, Number(opening.upi) || 0),
      vault: Math.max(0, Number(opening.vault) || 0),
      ownerUid: actorUid,
      updatedByUid: actorUid,
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(ref, {
        date: body.date,
        drawer: body.drawer,
        bank: body.bank,
        upi: body.upi,
        vault: body.vault,
        ownerUid: actorUid,
        updatedByUid: actorUid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, { ...body, createdAt: serverTimestamp() });
    }
    configDocCache.set('opening', {
      value: {
        date: body.date,
        drawer: body.drawer,
        bank: body.bank,
        upi: body.upi,
        vault: body.vault,
      },
      fetchedAt: Date.now(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'financeConfig/opening');
  }
}

export async function deleteFinanceTxDb(user: UserSession, id: string): Promise<void> {
  const cleanId = sanitizeId(id);
  try {
    await deleteDoc(doc(db, 'financeTx', cleanId));
    if (cleanId.startsWith('fnd_')) {
      try {
        await deleteDoc(doc(db, 'fundingLedger', cleanId));
      } catch {
        // Ignore if paired funding doc doesn't exist
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `financeTx/${cleanId}`);
  }
  await logActivityDb(user, 'Finance Entry Deleted', `Removed voucher ${cleanId}`);
}

export async function fetchFinanceBudgetsDb(
  forceRefresh = false
): Promise<FinanceBudgetConfig | null> {
  const cached = configDocCache.get('budgets');
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    const val = cached.value as FinanceBudgetConfig | null;
    return val ? { ...val, categoryLimits: { ...val.categoryLimits } } : null;
  }
  try {
    const snap = await getDoc(doc(db, 'financeConfig', 'budgets'));
    if (!snap.exists()) {
      configDocCache.set('budgets', { value: null, fetchedAt: Date.now() });
      return null;
    }
    const d = snap.data() as Record<string, unknown>;
    const rawMap = (d.categoryLimits || {}) as Record<string, unknown>;
    const categoryLimits: Record<string, number> = {};
    Object.entries(rawMap).forEach(([k, v]) => {
      const val = Math.max(0, Number(v) || 0);
      if (val > 0) categoryLimits[k] = val;
    });
    const res: FinanceBudgetConfig = {
      monthlyLimit: Math.max(0, Number(d.monthlyLimit) || 0),
      categoryLimits,
    };
    configDocCache.set('budgets', { value: res, fetchedAt: Date.now() });
    return { ...res, categoryLimits: { ...res.categoryLimits } };
  } catch {
    return null;
  }
}

export async function saveFinanceBudgetsDb(
  user: UserSession,
  cfg: FinanceBudgetConfig
): Promise<void> {
  const actorUid = currentActorUid();
  const ref = doc(db, 'financeConfig', 'budgets');
  const allowedKeys = new Set([
    'Rent',
    'Electricity',
    'Packaging',
    'Salaries',
    'Tea & Snacks',
    'Transport',
    'Display & Props',
    'General / Other',
  ]);
  const cleanLimits: Record<string, number> = {};
  Object.entries(cfg.categoryLimits || {}).forEach(([k, v]) => {
    if (allowedKeys.has(k)) {
      cleanLimits[k] = Math.max(0, Number(v) || 0);
    }
  });
  const monthlyLimit = Math.max(0, Number(cfg.monthlyLimit) || 0);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        monthlyLimit,
        categoryLimits: cleanLimits,
        ownerUid: actorUid,
        updatedByUid: actorUid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        storeId: STORE_ID,
        monthlyLimit,
        categoryLimits: cleanLimits,
        ownerUid: actorUid,
        updatedByUid: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    configDocCache.set('budgets', {
      value: { monthlyLimit, categoryLimits: cleanLimits },
      fetchedAt: Date.now(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'financeConfig/budgets');
  }
  await logActivityDb(user, 'Expense Budgets Updated', `Monthly cap ₹${monthlyLimit}`);
}

export async function fetchOwnerProfileDb(forceRefresh = false): Promise<OwnerProfile | null> {
  const cached = configDocCache.get('owner');
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    const val = cached.value as OwnerProfile | null;
    return val ? { ...val } : null;
  }
  try {
    const snap = await getDoc(doc(db, 'financeConfig', 'owner'));
    if (!snap.exists()) {
      configDocCache.set('owner', { value: null, fetchedAt: Date.now() });
      return null;
    }
    const d = snap.data();
    const res: OwnerProfile = {
      name: String(d.name || ''),
      phone: String(d.phone || ''),
      email: String(d.email || ''),
      address: String(d.address || ''),
      pan: String(d.pan || ''),
      notes: String(d.notes || ''),
    };
    configDocCache.set('owner', { value: res, fetchedAt: Date.now() });
    return { ...res };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'financeConfig/owner');
  }
}

export async function saveOwnerProfileDb(profile: OwnerProfile): Promise<void> {
  const actorUid = currentActorUid();
  const ref = doc(db, 'financeConfig', 'owner');
  try {
    const snap = await getDoc(ref);
    const fields = {
      name: clip(profile.name, 120) || 'Owner',
      phone: clip(profile.phone, 24),
      email: clip(profile.email, 160),
      address: clip(profile.address, 300),
      pan: clip(profile.pan, 20),
      notes: clip(profile.notes, 400),
      ownerUid: actorUid,
      updatedByUid: actorUid,
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(ref, fields);
    } else {
      await setDoc(ref, {
        ...fields,
        storeId: STORE_ID,
        createdAt: serverTimestamp(),
      });
    }
    configDocCache.set('owner', {
      value: {
        name: fields.name,
        phone: fields.phone,
        email: fields.email,
        address: fields.address,
        pan: fields.pan,
        notes: fields.notes,
      },
      fetchedAt: Date.now(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'financeConfig/owner');
  }
}

export async function savePersonDb(input: Omit<PersonRecord, 'id'> & { id?: string }): Promise<void> {
  const actorUid = currentActorUid();
  const id = sanitizeId(input.id || 'per_' + uid());
  const ref = doc(db, 'peopleRegistry', id);
  const shareVal =
    input.ownershipShare === '' || input.ownershipShare === undefined
      ? ''
      : Math.max(0, Math.min(100, Number(input.ownershipShare) || 0));

  try {
    if (input.id) {
      await updateDoc(ref, {
        name: clip(input.name, 120),
        phone: clip(input.phone, 24),
        email: clip(input.email, 160),
        designation: clip(input.designation, 80),
        ownershipShare: shareVal,
        isPartner: Boolean(input.isPartner),
        isStaff: Boolean(input.isStaff),
        notes: clip(input.notes, 300),
        active: Boolean(input.active),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        id,
        storeId: STORE_ID,
        name: clip(input.name, 120),
        phone: clip(input.phone, 24),
        email: clip(input.email, 160),
        designation: clip(input.designation, 80),
        ownershipShare: shareVal,
        isPartner: Boolean(input.isPartner),
        isStaff: Boolean(input.isStaff),
        notes: clip(input.notes, 300),
        active: true,
        ownerUid: actorUid,
        createdByUid: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `peopleRegistry/${id}`);
  }
}

export async function togglePersonActiveDb(id: string, nextActive: boolean): Promise<void> {
  const cleanId = sanitizeId(id);
  try {
    await updateDoc(doc(db, 'peopleRegistry', cleanId), {
      active: nextActive,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `peopleRegistry/${cleanId}`);
  }
}

export async function saveFundingAndFinanceDb(
  user: UserSession,
  input: {
    date: string;
    type: string;
    personId: string;
    personName: string;
    amount: number;
    account: string;
    reference: string;
    note: string;
    isIn: boolean;
  }
): Promise<void> {
  const actorUid = currentActorUid();
  const id = sanitizeId('fnd_' + uid());
  const date = isoDay(input.date);
  const amount = Math.max(0.01, Number(input.amount) || 0);
  const createdBy = clip(user.name || 'Owner', 120);

  const finCatMap: Record<string, string> = {
    partner_capital: 'partner_capital',
    partner_loan: 'partner_loan',
    external_loan: 'external_loan',
    other_debt: 'external_loan',
    capital_return: 'capital_return',
    partner_loan_repay: 'loan_repayment',
    external_loan_repay: 'loan_repayment',
    other_debt_repay: 'loan_repayment',
    partner_withdrawal: 'partner_withdrawal',
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'fundingLedger', id), {
      id,
      storeId: STORE_ID,
      date,
      type: clip(input.type, 48),
      personId: clip(input.personId, 64),
      personName: clip(input.personName || 'Business', 120),
      amount,
      reference: clip(input.reference, 80),
      note: clip(input.note, 300),
      createdBy,
      ownerUid: actorUid,
      createdByUid: actorUid,
      createdAt: serverTimestamp(),
    });
    batch.set(doc(db, 'financeTx', id), {
      id,
      storeId: STORE_ID,
      date,
      category: finCatMap[input.type] || clip(input.type, 48),
      from: input.isIn ? '' : clip(input.account, 24),
      to: input.isIn ? clip(input.account, 24) : '',
      amount,
      party: clip(input.personName || 'Business', 140),
      personId: clip(input.personId, 64),
      reference: clip(input.reference, 80),
      note: clip(input.note, 400),
      createdBy,
      ownerUid: actorUid,
      createdByUid: actorUid,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `fundingLedger/${id}`);
  }
}

// ============================================================
// Staff Invites, Users & Access Emails Sync
// ============================================================

export async function fetchStaffDirectoryDb(
  user: UserSession,
  forceRefresh = false
): Promise<{ users: UserSession[]; invites: StaffInviteRecord[] }> {
  if (
    !forceRefresh &&
    staffDirCache &&
    staffDirCache.uid === user.uid &&
    Date.now() - staffDirCache.fetchedAt < CACHE_TTL_MS
  ) {
    return {
      users: staffDirCache.users.map((u) => ({ ...u })),
      invites: staffDirCache.invites.map((i) => ({ ...i })),
    };
  }
  try {
    const verifiedOwner = isVerifiedEmailOwnerSession();
    const usersQ = verifiedOwner
      ? query(collection(db, 'users'), where('storeId', '==', STORE_ID))
      : query(
          collection(db, 'users'),
          where('storeId', '==', STORE_ID),
          where('ownerUid', '==', user.uid)
        );
    const invitesQ = verifiedOwner
      ? query(collection(db, 'staffInvites'), where('storeId', '==', STORE_ID))
      : query(
          collection(db, 'staffInvites'),
          where('storeId', '==', STORE_ID),
          where('createdByUid', '==', user.uid)
        );
    const [uSnap, iSnap] = await Promise.all([getDocs(usersQ), getDocs(invitesQ)]);
    const users: UserSession[] = uSnap.docs.map((d) => {
      const data = d.data();
      return {
        uid: d.id,
        name: String(data.name || ''),
        email: String(data.email || ''),
        role: (data.role as UserRole) || 'Staff',
        active: Boolean(data.active),
        monthlyTarget: Number(data.monthlyTarget) || 0,
      };
    });
    const invites: StaffInviteRecord[] = iSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        email: String(data.email || ''),
        name: String(data.name || ''),
        role: (data.role as UserRole) || 'Staff',
        active: Boolean(data.active),
      };
    });
    staffDirCache = {
      uid: user.uid,
      users,
      invites,
      fetchedAt: Date.now(),
    };
    return {
      users: users.map((u) => ({ ...u })),
      invites: invites.map((i) => ({ ...i })),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'users');
  }
}

export async function inviteStaffDb(
  email: string,
  name: string,
  role: UserRole = 'Staff'
): Promise<void> {
  const actorUid = currentActorUid();
  const cleanEmail = email.trim().toLowerCase();
  const key = inviteKeyForEmail(cleanEmail);
  const ref = doc(db, 'staffInvites', key);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        name: clip(name, 120),
        role,
        active: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        email: clip(cleanEmail, 160),
        name: clip(name, 120),
        role,
        active: true,
        storeId: STORE_ID,
        createdByUid: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    staffDirCache = null;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `staffInvites/${key}`);
  }
}

export async function toggleStaffInviteDb(inviteId: string, active: boolean): Promise<void> {
  try {
    await updateDoc(doc(db, 'staffInvites', sanitizeId(inviteId)), {
      active,
      updatedAt: serverTimestamp(),
    });
    staffDirCache = null;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `staffInvites/${inviteId}`);
  }
}

export async function updateUserAccessDb(
  uidTarget: string,
  updates: Partial<Pick<UserSession, 'name' | 'role' | 'active' | 'monthlyTarget'>>
): Promise<void> {
  const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.name !== undefined) patch.name = clip(updates.name, 120);
  if (updates.role !== undefined) patch.role = updates.role;
  if (updates.active !== undefined) patch.active = Boolean(updates.active);
  if (updates.monthlyTarget !== undefined) patch.monthlyTarget = Math.max(0, Number(updates.monthlyTarget) || 0);
  try {
    await cfUpdateUserByOwner({
      uid: sanitizeId(uidTarget),
      role: updates.role,
      active: updates.active,
      monthlyTarget: updates.monthlyTarget,
    });
    await updateDoc(doc(db, 'users', sanitizeId(uidTarget)), patch);
    staffDirCache = null;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uidTarget}`);
  }
}

export async function removeUserProfileDb(ownerUser: UserSession, uidTarget: string): Promise<void> {
  if (!isPrimaryOwnerSession(ownerUser)) {
    throw new Error('Only the primary store owner can remove accounts.');
  }
  const cleanUid = sanitizeId(uidTarget);
  if (!cleanUid || cleanUid === ownerUser.uid || cleanUid === auth.currentUser?.uid) {
    throw new Error('You cannot remove your own active owner account.');
  }
  try {
    await cfDeleteUserByOwner(cleanUid);
    staffDirCache = null;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${cleanUid}`);
  }
  await logActivityDb(ownerUser, 'Account Access Removed', `Revoked user profile ${cleanUid}`);
}

export async function createStaffAccountByOwnerDb(
  ownerUser: UserSession,
  input: {
    username: string;
    password: string;
    name: string;
    role: UserRole;
    monthlyTarget?: number;
    syncAccess?: boolean;
  }
): Promise<CreatedAccountResult> {
  if (!isPrimaryOwnerSession(ownerUser)) {
    throw new Error('Only the primary store owner can create login accounts.');
  }
  const resolvedEmail = resolveAuthEmail(input.username);
  if (!resolvedEmail) {
    throw new Error('Enter a valid login username (letters, numbers, dot, underscore or hyphen).');
  }
  const cleanName = clip(input.name, 120);
  if (!cleanName) {
    throw new Error('Enter the full name for this account.');
  }
  if (!input.password || input.password.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
  }
  const target = Math.max(0, Number(input.monthlyTarget) || 0);

  await inviteStaffDb(resolvedEmail, cleanName, input.role);
  const createdUser = await cfCreateUserByOwner({
    username: input.username,
    password: input.password,
    name: cleanName,
    role: input.role,
    monthlyTarget: target,
  });
  const newUid = createdUser.uid;

  // 4. Add to storeDirectory/access and optionally sync across existing store docs
  const nextEmails = [
    ...new Set([...cachedStoreEmails, ownerUser.email.trim().toLowerCase(), resolvedEmail].filter(Boolean)),
  ].slice(0, 15);
  cachedStoreEmails = nextEmails;
  if (input.syncAccess !== false) {
    await syncAccessEmailsAcrossStoreDb(nextEmails, ownerUser.email);
  } else {
    try {
      const dirRef = doc(db, 'storeDirectory', 'access');
      const dirSnap = await getDoc(dirRef);
      if (dirSnap.exists()) {
        await updateDoc(dirRef, {
          emails: nextEmails,
          updatedByUid: currentActorUid(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(dirRef, {
          storeId: STORE_ID,
          emails: nextEmails,
          updatedByUid: currentActorUid(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Non-blocking directory append
    }
  }

  staffDirCache = null;
  const handle = formatAccountHandle(resolvedEmail);
  await logActivityDb(ownerUser, 'Account Created', `${cleanName} (@${handle}) · Role: ${input.role}`);
  return {
    uid: newUid,
    username: handle,
    email: resolvedEmail,
    name: cleanName,
    role: input.role,
    monthlyTarget: target,
  };
}

export async function syncAccessEmailsAcrossStoreDb(
  activeStaffEmails: string[],
  currentOwnerEmail?: string
): Promise<number> {
  const actorUid = currentActorUid();
  const ownerEmail = (currentOwnerEmail || auth.currentUser?.email || '').trim().toLowerCase();
  const emails = [
    ...new Set([
      ...(ownerEmail ? [ownerEmail] : []),
      ...activeStaffEmails.map((e) => e.trim().toLowerCase()).filter(Boolean),
    ]),
  ].slice(0, 15);

  if (!emails.length) {
    throw new Error('At least one active account email or username is required.');
  }

  try {
    const dirRef = doc(db, 'storeDirectory', 'access');
    const dirSnap = await getDoc(dirRef);
    if (dirSnap.exists()) {
      await updateDoc(dirRef, {
        emails,
        updatedByUid: actorUid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(dirRef, {
        storeId: STORE_ID,
        emails,
        updatedByUid: actorUid,
        updatedAt: serverTimestamp(),
      });
    }
    cachedStoreEmails = emails;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'storeDirectory/access');
  }

  const storeCollections = [
    'products',
    'sales',
    'parkedBills',
    'returns',
    'coupons',
    'bookings',
    'customers',
    'suppliers',
    'purchases',
    'stockAudits',
    'dayEndReports',
    'tagQueue',
  ];

  let updated = 0;
  for (const colName of storeCollections) {
    try {
      const q = query(collection(db, colName), where('storeId', '==', STORE_ID));
      const snap = await getDocs(q);
      if (snap.empty) continue;
      let batch = writeBatch(db);
      let count = 0;
      for (const d of snap.docs) {
        const updatePayload: Record<string, unknown> = { accessEmails: emails };
        if (!['sales', 'suppliers', 'purchases', 'stockAudits', 'dayEndReports'].includes(colName)) {
          updatePayload.updatedAt = serverTimestamp();
        }
        batch.update(d.ref, updatePayload);
        count++;
        updated++;
        if (count >= 400) {
          await batch.commit();
          batch = writeBatch(db);
          count = 0;
        }
      }
      if (count > 0) await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, colName);
    }
  }
  return updated;
}

// ============================================================
// Seed Sample Store Data
// ============================================================

export async function seedSampleStoreData(
  user: UserSession,
  knownEmails: string[] = []
): Promise<void> {
  const actorUid = currentActorUid();
  const accessEmails = buildAccessEmails(user, knownEmails);
  const batch = writeBatch(db);

  SAMPLE_PRODUCTS.forEach((p) => {
    const id = sanitizeId(p.id);
    const gstMeta = DEFAULT_GST_BY_CAT[p.cat] || { gstRate: 0, hsnCode: '' };
    batch.set(doc(db, 'products', id), {
      id,
      storeId: STORE_ID,
      brand: clip(p.brand, 120),
      name: clip(p.name, 200),
      shadeVariant: clip(p.shadeVariant, 120),
      materialSkinType: clip(p.materialSkinType, 120),
      rackLocation: clip(p.rackLocation, 80),
      barcodeEan: clip(p.barcodeEan, 64),
      batchNo: clip(p.batchNo, 64),
      hsnCode: clip(p.hsnCode ?? gstMeta.hsnCode, 20),
      gstRate: Number(p.gstRate ?? gstMeta.gstRate),
      taxInclusive: p.taxInclusive !== undefined ? Boolean(p.taxInclusive) : true,
      cat: clip(p.cat, 80),
      unit: clip(p.unit, 24),
      purchasePrice: p.purchasePrice,
      price: p.price,
      minPrice: p.minPrice,
      mrp: p.mrp,
      stock: p.stock,
      alert: p.alert,
      vendor: clip(p.vendor, 120),
      expiry: clip(p.expiry, 20),
      notes: clip(p.notes, 500),
      image: '',
      labelCodeType: p.labelCodeType || 'barcode',
      accessEmails,
      createdByUid: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  SAMPLE_COUPONS.forEach((c) => {
    const id = sanitizeId(c.id);
    batch.set(doc(db, 'coupons', id), {
      id,
      storeId: STORE_ID,
      code: c.code,
      title: c.title,
      type: c.type,
      value: c.value,
      minBill: c.minBill,
      expiry: c.expiry,
      active: c.active,
      usedCount: 0,
      accessEmails,
      createdByUid: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  DEFAULT_SUPPLIERS.forEach((supName, i) => {
    const id = sanitizeId(`sup_seed_${i + 1}`);
    batch.set(doc(db, 'suppliers', id), {
      id,
      storeId: STORE_ID,
      name: clip(supName, 140),
      contact: i === 0 ? 'Harshit' : 'Wholesale Desk',
      phone: '',
      city: i === 2 ? 'Agra' : 'Delhi',
      terms: '15 days',
      notes: 'Default wholesale partner',
      accessEmails,
      createdByUid: actorUid,
      createdAt: serverTimestamp(),
    });
  });

  batch.set(doc(db, 'bookings', 'bk_seed_1'), {
    id: 'bk_seed_1',
    storeId: STORE_ID,
    name: 'Ananya Verma',
    phone: '9837011223',
    bookingType: 'Rental',
    eventDate: localISODate(),
    pickupDate: localISODate(),
    returnDate: localISODate(),
    items: 'Kundan Bridal Choker Set + Rajasthani Bridal Chura',
    status: 'Ready for pickup',
    total: 3500,
    advance: 1500,
    securityDeposit: 2000,
    depositReturned: false,
    notes: 'Include gold maang tikka & extra bangle sizing pads',
    accessEmails,
    createdByUid: actorUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'seedSampleStoreData');
  }

  await logActivityDb(user, 'Sample Store Loaded', `${SAMPLE_PRODUCTS.length} SKUs & offers seeded`);
}

// ============================================================
// External Barcode Lookup & Image Compression
// ============================================================

export async function lookupExternalBarcode(code: string): Promise<{
  barcodeEan: string;
  brand: string;
  name: string;
  shadeVariant: string;
} | null> {
  try {
    const res = await fetch(
      `https://world.openbeautyfacts.org/api/v0/product/${encodeURIComponent(code)}.json`
    );
    const data = await res.json();
    if (data && data.status === 1 && data.product) {
      const p = data.product;
      return {
        barcodeEan: code,
        brand: p.brands || '',
        name: p.product_name || p.product_name_en || '',
        shadeVariant: p.quantity || '',
      };
    }
  } catch {
    // Ignore external API offline/CORS
  }
  return null;
}

export async function compressProductImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Could not read the selected image.'));
      i.src = url;
    });
    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx2 = canvas.getContext('2d');
    if (!ctx2) throw new Error('Canvas not supported');
    ctx2.drawImage(img, 0, 0, w, h);

    let q = 0.78;
    let data = canvas.toDataURL('image/jpeg', q);
    while (data.length > 420000 && q > 0.3) {
      q -= 0.1;
      data = canvas.toDataURL('image/jpeg', q);
    }
    if (data.length > 440000) {
      throw new Error('Image is still too large after compression.');
    }
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function saveCollectionDocDb(
  user: UserSession,
  collectionName: string,
  docId: string,
  data: Record<string, unknown>
): Promise<void> {
  if (!isPrimaryOwnerSession(user)) {
    throw new Error('Only the Store Owner can edit database records directly.');
  }
  const cleanCol = sanitizeId(collectionName);
  const cleanId = sanitizeId(docId);
  if (!cleanCol || !cleanId) {
    throw new Error('Collection name and document ID are required.');
  }
  const payload = { ...data, updatedAt: serverTimestamp() };
  delete (payload as { id?: unknown }).id;
  await setDoc(doc(db, cleanCol, cleanId), payload, { merge: false });
  await logActivityDb(user, 'Database Record Updated', `${cleanCol}/${cleanId}`);
}

export async function deleteCollectionDocDb(
  user: UserSession,
  collectionName: string,
  docId: string
): Promise<void> {
  if (!isPrimaryOwnerSession(user)) {
    throw new Error('Only the Store Owner can delete database records.');
  }
  const cleanCol = sanitizeId(collectionName);
  const cleanId = sanitizeId(docId);
  if (!cleanCol || !cleanId) {
    throw new Error('Collection name and document ID are required.');
  }
  await deleteDoc(doc(db, cleanCol, cleanId));
  await logActivityDb(user, 'Database Record Deleted', `${cleanCol}/${cleanId}`);
}
