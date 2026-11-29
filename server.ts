import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import pino from 'pino';
import QRCode from 'qrcode';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type WASocket,
} from '@whiskeysockets/baileys';

type WaStatus = 'disconnected' | 'connecting' | 'qr' | 'connected';

interface SentLogEntry {
  id: string;
  toPhone: string;
  context: string;
  preview: string;
  sentBy: string;
  sentAt: string;
  ok: boolean;
  error?: string;
}

interface AuthedRequest extends Request {
  authUser?: {
    uid: string;
    email: string;
    name: string;
  };
}

function loadFirebaseProjectId(): string {
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = fs.readFileSync(cfgPath, 'utf8');
  const parsed = JSON.parse(raw) as { projectId?: string };
  if (!parsed.projectId) {
    throw new Error('Missing projectId in firebase-applet-config.json');
  }
  return parsed.projectId;
}

const PROJECT_ID = loadFirebaseProjectId();
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

const WA_AUTH_DIR = path.resolve(process.cwd(), '.wa-auth');
const silentLogger = pino({ level: 'silent' });

class WhatsAppManager {
  private sock: WASocket | null = null;
  private status: WaStatus = 'disconnected';
  private qrDataUrl: string | null = null;
  private connectedPhone: string | null = null;
  private connectedName: string | null = null;
  private lastError: string | null = null;
  private manualDisconnect = false;
  private connectingPromise: Promise<void> | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private recentSent: SentLogEntry[] = [];

  constructor() {
    if (fs.existsSync(path.join(WA_AUTH_DIR, 'creds.json'))) {
      // Auto-restore existing linked WhatsApp Web session on server boot
      void this.connect().catch(() => {
        // Error captured inside state
      });
    }
  }

  getState() {
    return {
      status: this.status,
      qrDataUrl: this.status === 'qr' ? this.qrDataUrl : null,
      connectedPhone: this.connectedPhone,
      connectedName: this.connectedName,
      lastError: this.lastError,
      hasSavedSession: fs.existsSync(path.join(WA_AUTH_DIR, 'creds.json')),
      recentSent: this.recentSent,
    };
  }

  private pushLog(entry: Omit<SentLogEntry, 'id' | 'sentAt'>) {
    this.recentSent = [
      {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        sentAt: new Date().toISOString(),
        ...entry,
      },
      ...this.recentSent,
    ].slice(0, 40);
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeCurrentSocket() {
    if (this.sock) {
      try {
        this.sock.ev.removeAllListeners('connection.update');
        this.sock.ev.removeAllListeners('creds.update');
        this.sock.end(undefined);
      } catch {
        // Ignore socket teardown error
      }
      this.sock = null;
    }
  }

  async connect(): Promise<void> {
    if (this.status === 'connected' && this.sock) return;
    if (this.connectingPromise) return this.connectingPromise;

    this.connectingPromise = (async () => {
      this.clearReconnectTimer();
      this.manualDisconnect = false;
      this.lastError = null;
      this.status = 'connecting';
      this.qrDataUrl = null;

      this.closeCurrentSocket();

      fs.mkdirSync(WA_AUTH_DIR, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(WA_AUTH_DIR);
      let version: [number, number, number] | undefined;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest.version;
      } catch {
        version = undefined;
      }

      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, silentLogger),
        },
        logger: silentLogger,
        browser: Browsers.macOS('Desktop'),
        syncFullHistory: false,
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false,
        connectTimeoutMs: 45_000,
      });

      this.sock = sock;

      sock.ev.on('creds.update', () => {
        void saveCreds();
      });

      sock.ev.on('connection.update', (update) => {
        if (this.sock !== sock) return;

        if (update.qr) {
          this.status = 'qr';
          this.lastError = null;
          void QRCode.toDataURL(update.qr, {
            width: 300,
            margin: 2,
            color: { dark: '#111111', light: '#ffffff' },
          })
            .then((url) => {
              if (this.sock === sock) {
                this.qrDataUrl = url;
              }
            })
            .catch(() => {
              // Ignore QR encoding failure
            });
        }

        if (update.connection === 'open') {
          this.status = 'connected';
          this.qrDataUrl = null;
          this.lastError = null;
          const rawId = sock.user?.id || '';
          this.connectedPhone = rawId.split(':')[0].split('@')[0] || null;
          this.connectedName = sock.user?.name || 'Linked Store WhatsApp';
        }

        if (update.connection === 'close') {
          const statusCode = (
            update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined
          )?.output?.statusCode;
          const loggedOut = statusCode === DisconnectReason.loggedOut;

          this.sock = null;
          this.qrDataUrl = null;

          if (loggedOut) {
            this.status = 'disconnected';
            this.connectedPhone = null;
            this.connectedName = null;
            this.lastError = 'WhatsApp session logged out from phone. Scan QR code again.';
            fs.rmSync(WA_AUTH_DIR, { recursive: true, force: true });
            return;
          }

          if (this.manualDisconnect) {
            this.status = 'disconnected';
            return;
          }

          this.status = 'connecting';
          this.lastError = statusCode
            ? `Reconnecting WhatsApp session (code ${statusCode})…`
            : 'Reconnecting WhatsApp session…';

          this.clearReconnectTimer();
          this.reconnectTimer = setTimeout(() => {
            void this.connect().catch((err) => {
              this.status = 'disconnected';
              this.lastError = err instanceof Error ? err.message : 'Reconnect failed';
            });
          }, 2200);
        }
      });
    })();

    try {
      await this.connectingPromise;
    } finally {
      this.connectingPromise = null;
    }
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.closeCurrentSocket();
    this.status = 'disconnected';
    this.qrDataUrl = null;
    this.lastError = null;
  }

  async logout(): Promise<void> {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    const current = this.sock;
    if (current) {
      try {
        await current.logout();
      } catch {
        // Proceed with local cleanup even if socket already closed
      }
    }
    this.closeCurrentSocket();
    fs.rmSync(WA_AUTH_DIR, { recursive: true, force: true });
    this.status = 'disconnected';
    this.qrDataUrl = null;
    this.connectedPhone = null;
    this.connectedName = null;
    this.lastError = null;
  }

  normalizePhone(raw: string): string {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.length === 10) return `91${digits}`;
    if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
    if (digits.length >= 11 && digits.length <= 15) return digits;
    throw new Error('Enter a valid 10-digit Indian mobile number or international number with country code.');
  }

  async sendMessage(params: {
    phone: string;
    message: string;
    context?: string;
    sentBy: string;
  }): Promise<{ jid: string; phone: string }> {
    if (!this.sock || this.status !== 'connected') {
      throw new Error('WhatsApp Web is not connected. Ask the Owner to scan the QR code in WhatsApp Web settings.');
    }

    const cleanPhone = this.normalizePhone(params.phone);
    const text = String(params.message || '').trim();
    if (!text) {
      throw new Error('Message text cannot be empty.');
    }
    if (text.length > 4000) {
      throw new Error('Message exceeds 4,000 characters.');
    }

    const context = String(params.context || 'Direct Message').trim().slice(0, 80);
    const preview = text.replace(/\s+/g, ' ').slice(0, 90);

    try {
      const targetJid = `${cleanPhone}@s.whatsapp.net`;
      const check = await this.sock.onWhatsApp(targetJid);
      const match = Array.isArray(check) ? check[0] : undefined;
      if (!match?.exists) {
        throw new Error(`+${cleanPhone} is not registered on WhatsApp.`);
      }

      await this.sock.sendMessage(match.jid, { text });
      this.pushLog({
        toPhone: cleanPhone,
        context,
        preview,
        sentBy: params.sentBy,
        ok: true,
      });
      return { jid: match.jid, phone: cleanPhone };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send WhatsApp message';
      this.pushLog({
        toPhone: cleanPhone,
        context,
        preview,
        sentBy: params.sentBy,
        ok: false,
        error: msg,
      });
      throw err;
    }
  }
}

const waManager = new WhatsAppManager();

async function verifyFirebaseAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({ error: 'Missing bearer token' });
      return;
    }

    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${PROJECT_ID}`,
      audience: PROJECT_ID,
    });

    const fbClaim = payload.firebase as { sign_in_provider?: string } | undefined;
    if (!payload.sub || fbClaim?.sign_in_provider === 'anonymous') {
      res.status(401).json({ error: 'Authenticated store account required' });
      return;
    }

    req.authUser = {
      uid: String(payload.sub),
      email: typeof payload.email === 'string' ? payload.email : '',
      name:
        typeof payload.name === 'string' && payload.name
          ? payload.name
          : typeof payload.email === 'string' && payload.email
            ? payload.email.split('@')[0]
            : String(payload.sub),
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired session token' });
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/whatsapp/status', verifyFirebaseAuth, (_req, res) => {
    res.json(waManager.getState());
  });

  app.post('/api/whatsapp/connect', verifyFirebaseAuth, async (_req, res) => {
    try {
      await waManager.connect();
      res.json(waManager.getState());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to start WhatsApp Web session',
      });
    }
  });

  app.post('/api/whatsapp/disconnect', verifyFirebaseAuth, async (_req, res) => {
    await waManager.disconnect();
    res.json(waManager.getState());
  });

  app.post('/api/whatsapp/logout', verifyFirebaseAuth, async (_req, res) => {
    await waManager.logout();
    res.json(waManager.getState());
  });

  app.post('/api/whatsapp/send', verifyFirebaseAuth, async (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        phone?: unknown;
        message?: unknown;
        context?: unknown;
      };
      if (typeof body.phone !== 'string' || typeof body.message !== 'string') {
        res.status(400).json({ error: 'Both phone and message must be strings.' });
        return;
      }
      const result = await waManager.sendMessage({
        phone: body.phone,
        message: body.message,
        context: typeof body.context === 'string' ? body.context : 'Direct Message',
        sentBy: req.authUser?.name || 'Staff',
      });
      res.json({ ok: true, ...result, state: waManager.getState() });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Send failed';
      const status = message.includes('not connected') ? 409 : 400;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/whatsapp/send-bulk', verifyFirebaseAuth, async (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        recipients?: Array<{ phone?: unknown; name?: unknown; message?: unknown }>;
        context?: unknown;
      };
      if (!Array.isArray(body.recipients) || body.recipients.length === 0) {
        res.status(400).json({ error: 'Provide at least one recipient.' });
        return;
      }
      if (body.recipients.length > 50) {
        res.status(400).json({ error: 'Maximum 50 recipients allowed per bulk dispatch.' });
        return;
      }

      const context = typeof body.context === 'string' ? body.context : 'Campaign Broadcast';
      let sent = 0;
      let failed = 0;
      const errors: Array<{ phone: string; error: string }> = [];

      for (let i = 0; i < body.recipients.length; i += 1) {
        const item = body.recipients[i];
        const phone = typeof item?.phone === 'string' ? item.phone : '';
        const message = typeof item?.message === 'string' ? item.message : '';
        try {
          await waManager.sendMessage({
            phone,
            message,
            context,
            sentBy: req.authUser?.name || 'Owner',
          });
          sent += 1;
        } catch (err) {
          failed += 1;
          errors.push({
            phone,
            error: err instanceof Error ? err.message : 'Failed',
          });
        }
        if (i < body.recipients.length - 1) {
          await new Promise((r) => setTimeout(r, 650));
        }
      }

      res.json({ ok: true, sent, failed, errors, state: waManager.getState() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Bulk dispatch failed',
      });
    }
  });

  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  const serveBuiltDist =
    process.env.NODE_ENV === 'production' ||
    (Boolean(process.env.K_SERVICE) && fs.existsSync(path.join(distDir, 'index.html')));

  if (serveBuiltDist) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Orbit ERP (Ladli Beauty) Server listening on http://0.0.0.0:${port}`);
  });
}

void startServer();
