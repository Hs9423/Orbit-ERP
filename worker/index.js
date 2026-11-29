/**
 * Orbit ERP (Ladli Beauty) — Cloudflare Worker + D1 Engine
 * Handles Auth (PBKDF2 + HMAC-SHA256 JWT) and D1 Collection/Document/Batch APIs.
 */

const BOOTSTRAP_OWNER_EMAIL = 'himanshu9423@gmail.com';
const AUTH_SYNTHETIC_DOMAIN = 'ladlibeauty.erp';

const OWNER_ONLY_COLLECTIONS = new Set([
  'financeTx',
  'fundingLedger',
  'financeConfig',
  'ownerProfile',
  'persons',
  'staffInvites',
]);

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Vary': 'Origin',
  };
}

function jsonResponse(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(request),
      'Content-Type': 'application/json',
    },
  });
}

function normalizeUsername(input) {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[^a-z0-9._-]/g, '');
}

function resolveAuthEmail(usernameOrEmail) {
  const trimmed = String(usernameOrEmail || '').trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.includes('@')) return trimmed;
  const cleanUser = normalizeUsername(trimmed);
  if (!cleanUser) return '';
  return `${cleanUser}@${AUTH_SYNTHETIC_DOMAIN}`;
}

function formatAccountHandle(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return '';
  if (clean.endsWith(`@${AUTH_SYNTHETIC_DOMAIN}`)) {
    return clean.slice(0, clean.length - AUTH_SYNTHETIC_DOMAIN.length - 1);
  }
  return clean;
}

function b64urlEncode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const binary = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const salt = saltHex
    ? new Uint8Array(saltHex.match(/.{1,2}/g).map((b) => parseInt(b, 16)))
    : crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  const hashBytes = new Uint8Array(bits);
  const toHex = (arr) => Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${toHex(salt)}:${toHex(hashBytes)}`;
}

async function verifyPassword(password, stored) {
  const [saltHex, expectedHex] = String(stored || '').split(':');
  if (!saltHex || !expectedHex) return false;
  const computed = await hashPassword(password, saltHex);
  return computed === `${saltHex}:${expectedHex}`;
}

async function signJwt(payload, secret) {
  const enc = new TextEncoder();
  const header = b64urlEncode(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64urlEncode(enc.encode(JSON.stringify(payload)));
  const data = `${header}.${body}`;
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return `${data}.${b64urlEncode(new Uint8Array(sig))}`;
}

async function verifyJwt(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    b64urlDecode(sig),
    enc.encode(`${header}.${body}`)
  );
  if (!valid) return null;
  const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body)));
  if (payload.exp && Date.now() / 1000 > payload.exp) return null;
  return payload;
}

function userRowToSession(row) {
  return {
    uid: row.uid,
    email: row.email,
    name: row.name,
    role: row.role === 'Owner' ? 'Owner' : 'Staff',
    active: Boolean(row.active),
    monthlyTarget: Number(row.monthly_target) || 0,
    ownerUid: row.owner_uid || row.uid,
  };
}

async function authenticateRequest(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const secret = env.JWT_SECRET || 'orbit-erp-ladli-beauty-cf-secret-2026';
  const payload = await verifyJwt(token, secret);
  if (!payload?.sub) return null;
  const row = await env.DB.prepare('SELECT * FROM cf_users WHERE uid = ?').bind(payload.sub).first();
  if (!row) return null;
  return userRowToSession(row);
}

async function syncUserCollectionDoc(env, session) {
  const now = new Date().toISOString();
  const docData = {
    uid: session.uid,
    email: session.email,
    name: session.name,
    role: session.role,
    active: session.active,
    monthlyTarget: session.monthlyTarget || 0,
    ownerUid: session.ownerUid || session.uid,
    updatedAt: now,
  };
  await env.DB.prepare(
    `INSERT INTO cf_collections (collection_name, doc_id, owner_uid, data_json, updated_at)
     VALUES ('users', ?, ?, ?, ?)
     ON CONFLICT(collection_name, doc_id) DO UPDATE SET
       owner_uid = excluded.owner_uid,
       data_json = excluded.data_json,
       updated_at = excluded.updated_at`
  )
    .bind(session.uid, session.ownerUid || session.uid, JSON.stringify(docData), now)
    .run();
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    const secret = env.JWT_SECRET || 'orbit-erp-ladli-beauty-cf-secret-2026';

    try {
      // Health check
      if (request.method === 'GET' && (path === '/' || path === '/api/health')) {
        return jsonResponse(request, {
          ok: true,
          message: 'Orbit ERP Cloudflare Worker + D1 Engine Active',
          database: 'ladli-beauty-db',
        });
      }

      // AUTH: Sign Up
      if (request.method === 'POST' && path === '/api/auth/signup') {
        const body = await request.json().catch(() => ({}));
        const email = resolveAuthEmail(body.username || body.email);
        const password = String(body.password || '');
        const nameInput = String(body.name || '').trim();

        if (!email) return jsonResponse(request, { error: 'Enter a valid username or email.' }, 400);
        if (password.length < 6) {
          return jsonResponse(request, { error: 'Password must be at least 6 characters.' }, 400);
        }

        const existing = await env.DB.prepare('SELECT uid FROM cf_users WHERE LOWER(email) = LOWER(?)')
          .bind(email)
          .first();
        if (existing) {
          return jsonResponse(request, { error: 'auth/email-already-in-use: That username is already registered.' }, 409);
        }

        const ownerRow = await env.DB.prepare("SELECT uid FROM cf_users WHERE role = 'Owner' LIMIT 1").first();
        const isBootstrap = email === BOOTSTRAP_OWNER_EMAIL.toLowerCase();
        let role = 'Staff';
        let active = 0;
        let ownerUid = ownerRow?.uid || '';

        if (!ownerRow || isBootstrap) {
          role = 'Owner';
          active = 1;
        } else {
          const handle = formatAccountHandle(email);
          const inviteRow = await env.DB.prepare(
            "SELECT data_json FROM cf_collections WHERE collection_name = 'staffInvites'"
          ).all();
          const matchedInvite = (inviteRow.results || [])
            .map((r) => JSON.parse(r.data_json))
            .find(
              (inv) =>
                inv.active !== false &&
                (String(inv.email || '').toLowerCase() === email ||
                  formatAccountHandle(inv.email) === handle)
            );
          if (matchedInvite) {
            role = matchedInvite.role === 'Owner' ? 'Owner' : 'Staff';
            active = 1;
          }
        }

        const uid = crypto.randomUUID();
        if (role === 'Owner' && !ownerUid) ownerUid = uid;
        const handle = formatAccountHandle(email);
        const name = nameInput || handle || email.split('@')[0];
        const pwHash = await hashPassword(password);
        const now = new Date().toISOString();

        await env.DB.prepare(
          `INSERT INTO cf_users (uid, email, handle, name, role, active, password_hash, monthly_target, owner_uid, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
          .bind(uid, email, handle, name, role, active, pwHash, ownerUid, now)
          .run();

        const session = {
          uid,
          email,
          name,
          role,
          active: Boolean(active),
          monthlyTarget: 0,
          ownerUid,
        };
        await syncUserCollectionDoc(env, session);

        const token = await signJwt(
          { sub: uid, email, role, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30 },
          secret
        );
        return jsonResponse(request, { token, user: session });
      }

      // AUTH: Sign In
      if (request.method === 'POST' && path === '/api/auth/signin') {
        const body = await request.json().catch(() => ({}));
        const email = resolveAuthEmail(body.username || body.email);
        const password = String(body.password || '');
        if (!email || !password) {
          return jsonResponse(request, { error: 'Username and password are required.' }, 400);
        }

        const row = await env.DB.prepare('SELECT * FROM cf_users WHERE LOWER(email) = LOWER(?)')
          .bind(email)
          .first();
        if (!row) {
          return jsonResponse(request, { error: 'auth/invalid-credential: Invalid username or password.' }, 401);
        }

        const valid = await verifyPassword(password, row.password_hash);
        if (!valid) {
          return jsonResponse(request, { error: 'auth/invalid-credential: Invalid username or password.' }, 401);
        }

        const session = userRowToSession(row);
        const token = await signJwt(
          { sub: session.uid, email: session.email, role: session.role, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30 },
          secret
        );
        return jsonResponse(request, { token, user: session });
      }

      // AUTH: Current Session
      if (request.method === 'GET' && path === '/api/auth/me') {
        const user = await authenticateRequest(request, env);
        if (!user) return jsonResponse(request, { error: 'Unauthorized' }, 401);
        return jsonResponse(request, { user });
      }

      // Authenticated routes below
      const user = await authenticateRequest(request, env);
      if (!user) {
        return jsonResponse(request, { error: 'Authentication required' }, 401);
      }

      // AUTH: Owner creates staff account
      if (request.method === 'POST' && path === '/api/auth/create-user') {
        if (user.role !== 'Owner') {
          return jsonResponse(request, { error: 'Only the store owner can create login accounts.' }, 403);
        }
        const body = await request.json().catch(() => ({}));
        const email = resolveAuthEmail(body.username || body.email);
        const password = String(body.password || '');
        const name = String(body.name || '').trim() || formatAccountHandle(email);
        const role = body.role === 'Owner' ? 'Owner' : 'Staff';
        const monthlyTarget = Number(body.monthlyTarget) || 0;

        if (!email) return jsonResponse(request, { error: 'Valid username is required.' }, 400);
        if (password.length < 6) {
          return jsonResponse(request, { error: 'Password must be at least 6 characters long.' }, 400);
        }

        const existing = await env.DB.prepare('SELECT uid FROM cf_users WHERE LOWER(email) = LOWER(?)')
          .bind(email)
          .first();
        if (existing) {
          return jsonResponse(request, { error: 'That username is already registered.' }, 409);
        }

        const uid = crypto.randomUUID();
        const handle = formatAccountHandle(email);
        const pwHash = await hashPassword(password);
        const now = new Date().toISOString();

        await env.DB.prepare(
          `INSERT INTO cf_users (uid, email, handle, name, role, active, password_hash, monthly_target, owner_uid, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
        )
          .bind(uid, email, handle, name, role, pwHash, monthlyTarget, user.ownerUid || user.uid, now)
          .run();

        const created = {
          uid,
          email,
          name,
          role,
          active: true,
          monthlyTarget,
          ownerUid: user.ownerUid || user.uid,
        };
        await syncUserCollectionDoc(env, created);
        return jsonResponse(request, { user: created });
      }

      // AUTH: Owner updates staff role/active/target
      if (request.method === 'POST' && path === '/api/auth/update-user') {
        if (user.role !== 'Owner') {
          return jsonResponse(request, { error: 'Owner permission required.' }, 403);
        }
        const body = await request.json().catch(() => ({}));
        const uid = String(body.uid || '').trim();
        if (!uid) return jsonResponse(request, { error: 'uid is required.' }, 400);

        const existing = await env.DB.prepare('SELECT * FROM cf_users WHERE uid = ?').bind(uid).first();
        if (!existing) return jsonResponse(request, { error: 'User not found.' }, 404);

        const role = body.role ? (body.role === 'Owner' ? 'Owner' : 'Staff') : existing.role;
        const active = body.active !== undefined ? (body.active ? 1 : 0) : existing.active;
        const monthlyTarget =
          body.monthlyTarget !== undefined ? Number(body.monthlyTarget) || 0 : existing.monthly_target;

        await env.DB.prepare(
          'UPDATE cf_users SET role = ?, active = ?, monthly_target = ? WHERE uid = ?'
        )
          .bind(role, active, monthlyTarget, uid)
          .run();

        if (body.password && String(body.password).length >= 6) {
          const pwHash = await hashPassword(String(body.password));
          await env.DB.prepare('UPDATE cf_users SET password_hash = ? WHERE uid = ?')
            .bind(pwHash, uid)
            .run();
        }

        const updatedRow = await env.DB.prepare('SELECT * FROM cf_users WHERE uid = ?').bind(uid).first();
        const session = userRowToSession(updatedRow);
        await syncUserCollectionDoc(env, session);
        return jsonResponse(request, { user: session });
      }

      // AUTH: Owner deletes user
      if (request.method === 'DELETE' && path.startsWith('/api/auth/user/')) {
        if (user.role !== 'Owner') {
          return jsonResponse(request, { error: 'Owner permission required.' }, 403);
        }
        const uidTarget = decodeURIComponent(path.slice('/api/auth/user/'.length));
        if (!uidTarget || uidTarget === user.uid) {
          return jsonResponse(request, { error: 'Cannot remove your own active owner account.' }, 400);
        }
        await env.DB.batch([
          env.DB.prepare('DELETE FROM cf_users WHERE uid = ?').bind(uidTarget),
          env.DB.prepare("DELETE FROM cf_collections WHERE collection_name = 'users' AND doc_id = ?").bind(uidTarget),
        ]);
        return jsonResponse(request, { ok: true });
      }

      if (!user.active) {
        return jsonResponse(request, { error: 'Account pending Owner approval.' }, 403);
      }

      // DB: List collection
      if (request.method === 'GET' && path.startsWith('/api/db/collection/')) {
        const colName = decodeURIComponent(path.slice('/api/db/collection/'.length));
        if (OWNER_ONLY_COLLECTIONS.has(colName) && user.role !== 'Owner') {
          return jsonResponse(request, { error: 'Owner access required for this collection.' }, 403);
        }
        const rows = await env.DB.prepare(
          'SELECT doc_id, data_json FROM cf_collections WHERE collection_name = ?'
        )
          .bind(colName)
          .all();
        const docs = (rows.results || []).map((r) => ({
          id: r.doc_id,
          ...JSON.parse(r.data_json),
        }));
        return jsonResponse(request, { docs });
      }

      // DB: Get single document
      if (request.method === 'GET' && path.startsWith('/api/db/doc/')) {
        const rest = path.slice('/api/db/doc/'.length).split('/');
        const colName = decodeURIComponent(rest[0] || '');
        const docId = decodeURIComponent(rest.slice(1).join('/') || '');
        if (OWNER_ONLY_COLLECTIONS.has(colName) && user.role !== 'Owner') {
          return jsonResponse(request, { error: 'Owner access required.' }, 403);
        }
        const row = await env.DB.prepare(
          'SELECT doc_id, data_json FROM cf_collections WHERE collection_name = ? AND doc_id = ?'
        )
          .bind(colName, docId)
          .first();
        return jsonResponse(request, {
          doc: row ? { id: row.doc_id, ...JSON.parse(row.data_json) } : null,
        });
      }

      // DB: Upsert / Merge single document
      if (request.method === 'PUT' && path.startsWith('/api/db/doc/')) {
        const rest = path.slice('/api/db/doc/'.length).split('/');
        const colName = decodeURIComponent(rest[0] || '');
        const docId = decodeURIComponent(rest.slice(1).join('/') || '');
        if (OWNER_ONLY_COLLECTIONS.has(colName) && user.role !== 'Owner') {
          return jsonResponse(request, { error: 'Owner access required.' }, 403);
        }
        const body = await request.json().catch(() => ({}));
        const data = body.data || {};
        const merge = Boolean(body.merge);
        const now = new Date().toISOString();
        let finalData = data;

        if (merge) {
          const prev = await env.DB.prepare(
            'SELECT data_json FROM cf_collections WHERE collection_name = ? AND doc_id = ?'
          )
            .bind(colName, docId)
            .first();
          if (prev) {
            finalData = { ...JSON.parse(prev.data_json), ...data };
          }
        }

        await env.DB.prepare(
          `INSERT INTO cf_collections (collection_name, doc_id, owner_uid, data_json, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(collection_name, doc_id) DO UPDATE SET
             owner_uid = excluded.owner_uid,
             data_json = excluded.data_json,
             updated_at = excluded.updated_at`
        )
          .bind(colName, docId, user.ownerUid || user.uid, JSON.stringify(finalData), now)
          .run();

        return jsonResponse(request, { doc: { id: docId, ...finalData } });
      }

      // DB: Delete single document
      if (request.method === 'DELETE' && path.startsWith('/api/db/doc/')) {
        const rest = path.slice('/api/db/doc/'.length).split('/');
        const colName = decodeURIComponent(rest[0] || '');
        const docId = decodeURIComponent(rest.slice(1).join('/') || '');
        if (OWNER_ONLY_COLLECTIONS.has(colName) && user.role !== 'Owner') {
          return jsonResponse(request, { error: 'Owner access required.' }, 403);
        }
        await env.DB.prepare(
          'DELETE FROM cf_collections WHERE collection_name = ? AND doc_id = ?'
        )
          .bind(colName, docId)
          .run();
        return jsonResponse(request, { ok: true });
      }

      // DB: Atomic Batch
      if (request.method === 'POST' && path === '/api/db/batch') {
        const body = await request.json().catch(() => ({}));
        const ops = Array.isArray(body.ops) ? body.ops : [];
        if (ops.length === 0) return jsonResponse(request, { ok: true, count: 0 });

        const now = new Date().toISOString();
        const stmts = [];
        for (const op of ops) {
          const colName = String(op.collection || '');
          const docId = String(op.id || '');
          if (!colName || !docId) continue;
          if (OWNER_ONLY_COLLECTIONS.has(colName) && user.role !== 'Owner') {
            return jsonResponse(request, { error: 'Owner access required.' }, 403);
          }
          if (op.op === 'delete') {
            stmts.push(
              env.DB.prepare('DELETE FROM cf_collections WHERE collection_name = ? AND doc_id = ?').bind(
                colName,
                docId
              )
            );
          } else {
            let finalData = op.data || {};
            if (op.op === 'merge') {
              const prev = await env.DB.prepare(
                'SELECT data_json FROM cf_collections WHERE collection_name = ? AND doc_id = ?'
              )
                .bind(colName, docId)
                .first();
              if (prev) finalData = { ...JSON.parse(prev.data_json), ...finalData };
            }
            stmts.push(
              env.DB.prepare(
                `INSERT INTO cf_collections (collection_name, doc_id, owner_uid, data_json, updated_at)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(collection_name, doc_id) DO UPDATE SET
                   owner_uid = excluded.owner_uid,
                   data_json = excluded.data_json,
                   updated_at = excluded.updated_at`
              ).bind(colName, docId, user.ownerUid || user.uid, JSON.stringify(finalData), now)
            );
          }
        }
        if (stmts.length > 0) {
          await env.DB.batch(stmts);
        }
        return jsonResponse(request, { ok: true, count: stmts.length });
      }

      return jsonResponse(request, { error: 'Route not found' }, 404);
    } catch (err) {
      return jsonResponse(
        request,
        { error: err instanceof Error ? err.message : 'Internal Worker error' },
        500
      );
    }
  },
};
