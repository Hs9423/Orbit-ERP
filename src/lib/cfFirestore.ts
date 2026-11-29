import {
  cfCommitBatch,
  cfDeleteDoc,
  cfGetCollection,
  cfGetDoc,
  cfSetDoc,
  subscribeCollectionChange,
  type CfBatchOp,
} from './cfClient';

export interface CollectionRef {
  _type: 'collection';
  name: string;
}

export interface DocRef {
  _type: 'doc';
  collection: string;
  id: string;
}

export interface WhereConstraint {
  _type: 'where';
  field: string;
  op: string;
  value: unknown;
}

export type QueryConstraint = WhereConstraint;

export interface QueryRef {
  _type: 'query';
  collection: string;
  constraints: QueryConstraint[];
}

export interface DocSnapshot<T = Record<string, unknown>> {
  id: string;
  ref: DocRef;
  exists: () => boolean;
  data: () => T;
}

export interface QuerySnapshot<T = Record<string, unknown>> {
  docs: Array<DocSnapshot<T>>;
  empty: boolean;
  size: number;
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function serverTimestamp(): string {
  return new Date().toISOString();
}

export function collection(_db: unknown, name: string, ...rest: string[]): CollectionRef {
  const path = [name, ...rest].filter(Boolean).join('/');
  return { _type: 'collection', name: path };
}

export function doc(
  parent: unknown,
  pathOrId?: string,
  ...rest: string[]
): DocRef {
  if (parent && typeof parent === 'object' && (parent as CollectionRef)._type === 'collection') {
    const col = (parent as CollectionRef).name;
    const id = pathOrId ? [pathOrId, ...rest].join('/') : makeId();
    return { _type: 'doc', collection: col, id };
  }
  const parts = [pathOrId, ...rest].filter(Boolean).join('/').split('/').filter(Boolean);
  if (parts.length >= 2) {
    const id = parts.pop()!;
    return { _type: 'doc', collection: parts.join('/'), id };
  }
  return { _type: 'doc', collection: parts[0] || 'default', id: makeId() };
}

export function where(field: string, op: string, value: unknown): WhereConstraint {
  return { _type: 'where', field, op, value };
}

export function query(
  target: CollectionRef | QueryRef,
  ...constraints: QueryConstraint[]
): QueryRef {
  const baseCol = target._type === 'query' ? target.collection : target.name;
  const existing = target._type === 'query' ? target.constraints : [];
  return {
    _type: 'query',
    collection: baseCol,
    constraints: [...existing, ...constraints],
  };
}

function matchesConstraints(
  docData: Record<string, unknown>,
  constraints: QueryConstraint[]
): boolean {
  for (const c of constraints) {
    if (c._type !== 'where') continue;
    const v = docData[c.field];
    switch (c.op) {
      case '==':
        if (v !== c.value) return false;
        break;
      case '!=':
        if (v === c.value) return false;
        break;
      case '>=':
        if (String(v ?? '') < String(c.value ?? '')) return false;
        break;
      case '<=':
        if (String(v ?? '') > String(c.value ?? '')) return false;
        break;
      case '>':
        if (String(v ?? '') <= String(c.value ?? '')) return false;
        break;
      case '<':
        if (String(v ?? '') >= String(c.value ?? '')) return false;
        break;
      case 'in':
        if (!Array.isArray(c.value) || !c.value.includes(v)) return false;
        break;
      default:
        break;
    }
  }
  return true;
}

function sanitizeData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export async function getDoc<T = Record<string, unknown>>(
  ref: DocRef
): Promise<DocSnapshot<T>> {
  const row = await cfGetDoc(ref.collection, ref.id);
  return {
    id: ref.id,
    ref,
    exists: () => Boolean(row),
    data: () => (row || {}) as T,
  };
}

export async function getDocs<T = Record<string, unknown>>(
  target: CollectionRef | QueryRef
): Promise<QuerySnapshot<T>> {
  const colName = target._type === 'query' ? target.collection : target.name;
  const constraints = target._type === 'query' ? target.constraints : [];
  const all = await cfGetCollection(colName);
  const filtered = constraints.length
    ? all.filter((d) => matchesConstraints(d, constraints))
    : all;
  return {
    docs: filtered.map((d) => ({
      id: d.id,
      ref: { _type: 'doc', collection: colName, id: d.id },
      exists: () => true,
      data: () => d as T,
    })),
    empty: filtered.length === 0,
    size: filtered.length,
  };
}

export async function setDoc(
  ref: DocRef,
  data: Record<string, unknown>,
  options?: { merge?: boolean }
): Promise<void> {
  await cfSetDoc(ref.collection, ref.id, sanitizeData(data), Boolean(options?.merge));
}

export async function updateDoc(
  ref: DocRef,
  data: Record<string, unknown>
): Promise<void> {
  await cfSetDoc(ref.collection, ref.id, sanitizeData(data), true);
}

export async function deleteDoc(ref: DocRef): Promise<void> {
  await cfDeleteDoc(ref.collection, ref.id);
}

export function onSnapshot<T = Record<string, unknown>>(
  target: DocRef,
  onNext: (snap: DocSnapshot<T>) => void,
  onError?: (err: Error) => void
): () => void;
export function onSnapshot<T = Record<string, unknown>>(
  target: CollectionRef | QueryRef,
  onNext: (snap: QuerySnapshot<T>) => void,
  onError?: (err: Error) => void
): () => void;
export function onSnapshot<T = Record<string, unknown>>(
  target: DocRef | CollectionRef | QueryRef,
  onNext: ((snap: DocSnapshot<T>) => void) | ((snap: QuerySnapshot<T>) => void),
  onError?: (err: Error) => void
): () => void {
  let active = true;
  const colName =
    target._type === 'doc'
      ? target.collection
      : target._type === 'query'
        ? target.collection
        : target.name;

  const runFetch = async () => {
    if (!active) return;
    try {
      if (target._type === 'doc') {
        const snap = await getDoc<T>(target);
        if (active) (onNext as (s: DocSnapshot<T>) => void)(snap);
      } else {
        const snap = await getDocs<T>(target);
        if (active) (onNext as (s: QuerySnapshot<T>) => void)(snap);
      }
    } catch (err) {
      if (active && onError) {
        onError(err instanceof Error ? err : new Error(String(err)));
      }
    }
  };

  void runFetch();
  const unsubBus = subscribeCollectionChange(colName, () => {
    void runFetch();
  });
  const pollId =
    typeof window !== 'undefined'
      ? window.setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState === 'visible') {
            void runFetch();
          }
        }, 15000)
      : null;

  return () => {
    active = false;
    unsubBus();
    if (pollId !== null && typeof window !== 'undefined') {
      window.clearInterval(pollId);
    }
  };
}

export function writeBatch(_db?: unknown) {
  const ops: CfBatchOp[] = [];
  return {
    set(ref: DocRef, data: Record<string, unknown>, options?: { merge?: boolean }) {
      ops.push({
        op: options?.merge ? 'merge' : 'set',
        collection: ref.collection,
        id: ref.id,
        data: sanitizeData(data),
      });
    },
    update(ref: DocRef, data: Record<string, unknown>) {
      ops.push({
        op: 'merge',
        collection: ref.collection,
        id: ref.id,
        data: sanitizeData(data),
      });
    },
    delete(ref: DocRef) {
      ops.push({
        op: 'delete',
        collection: ref.collection,
        id: ref.id,
      });
    },
    async commit() {
      await cfCommitBatch(ops);
    },
  };
}

export async function runTransaction<T>(
  _db: unknown,
  updateFunction: (tx: {
    get: <D = Record<string, unknown>>(ref: DocRef) => Promise<DocSnapshot<D>>;
    set: (ref: DocRef, data: Record<string, unknown>, options?: { merge?: boolean }) => void;
    update: (ref: DocRef, data: Record<string, unknown>) => void;
    delete: (ref: DocRef) => void;
  }) => Promise<T>
): Promise<T> {
  const ops: CfBatchOp[] = [];
  const tx = {
    async get<D = Record<string, unknown>>(ref: DocRef): Promise<DocSnapshot<D>> {
      return getDoc<D>(ref);
    },
    set(ref: DocRef, data: Record<string, unknown>, options?: { merge?: boolean }) {
      ops.push({
        op: options?.merge ? 'merge' : 'set',
        collection: ref.collection,
        id: ref.id,
        data: sanitizeData(data),
      });
    },
    update(ref: DocRef, data: Record<string, unknown>) {
      ops.push({
        op: 'merge',
        collection: ref.collection,
        id: ref.id,
        data: sanitizeData(data),
      });
    },
    delete(ref: DocRef) {
      ops.push({
        op: 'delete',
        collection: ref.collection,
        id: ref.id,
      });
    },
  };
  const result = await updateFunction(tx);
  if (ops.length > 0) {
    await cfCommitBatch(ops);
  }
  return result;
}
