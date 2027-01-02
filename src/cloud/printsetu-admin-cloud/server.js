import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, 'dist');
const CONFIG_PATH = path.join(__dirname, 'firebase-applet-config.json');

function loadFirebaseConfig() {
  if (fs.existsSync(CONFIG_PATH)) {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  }
  const envCfg = process.env.FIREBASE_WEB_CONFIG;
  if (envCfg) {
    return JSON.parse(envCfg);
  }
  throw new Error('Missing firebase-applet-config.json (or FIREBASE_WEB_CONFIG env var).');
}

const firebaseConfig = loadFirebaseConfig();
const databaseId = firebaseConfig.firestoreDatabaseId || 'printsetu-admin-db';
const projectId = firebaseConfig.projectId;

const adminApp =
  getApps().length > 0
    ? getApps()[0]
    : initializeApp({ projectId });

const adminAuth = getAuth(adminApp);
const db = getFirestore(adminApp, databaseId);

const DAY_MS = 86_400_000;
const SUPER_ADMIN_EMAIL = 'erskgaur2008@gmail.com';
const LOGIN_ID_RE = /^[a-z0-9._@+-]{3,120}$/;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const SCRYPT_KEYLEN = 64;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const LOGIN_IP_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_IP_MAX_ATTEMPTS = 25;
const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;
const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIRING_CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;
const MOBILE_TOKEN_PREFIX = 'PSADM_';
const PAIRING_IP_WINDOW_MS = 15 * 60 * 1000;
const PAIRING_IP_MAX_ATTEMPTS = 10;
const MOBILE_LAST_SEEN_THROTTLE_MS = 60_000;
const DEFAULT_RELAY_URL = (process.env.RELAY_PUBLIC_URL || 'https://printsetu-relay-556215778605.asia-east1.run.app').replace(/\/+$/, '');
const CUSTOMER_QR_URL = `${(process.env.CUSTOMER_QR_URL || 'https://erskgaur2008-arch.github.io/PrintSetu').replace(/\/+$/, '')}/`;

const ALLOWED_SHOP_ORIGINS = new Set([
  'https://erskgaur2008-arch.github.io',
]);

function isAllowedShopOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_SHOP_ORIGINS.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

function shopCorsMiddleware(req, res, next) {
  const origin = req.headers.origin;
  if (origin && isAllowedShopOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  return next();
}

const loginIpBuckets = new Map();

function checkLoginIpRateLimit(ip) {
  const now = Date.now();
  if (loginIpBuckets.size > 1000) {
    for (const [key, entry] of loginIpBuckets) {
      if (entry.resetAtMs <= now) loginIpBuckets.delete(key);
    }
  }
  const bucket = loginIpBuckets.get(ip);
  if (!bucket || bucket.resetAtMs <= now) {
    loginIpBuckets.set(ip, { count: 1, resetAtMs: now + LOGIN_IP_WINDOW_MS });
    return true;
  }
  if (bucket.count >= LOGIN_IP_MAX_ATTEMPTS) return false;
  bucket.count += 1;
  return true;
}

const pairingIpBuckets = new Map();

function checkPairingIpRateLimit(ip) {
  const now = Date.now();
  if (pairingIpBuckets.size > 1000) {
    for (const [key, entry] of pairingIpBuckets) {
      if (entry.resetAtMs <= now) pairingIpBuckets.delete(key);
    }
  }
  const bucket = pairingIpBuckets.get(ip);
  if (!bucket || bucket.resetAtMs <= now) {
    pairingIpBuckets.set(ip, { count: 1, resetAtMs: now + PAIRING_IP_WINDOW_MS });
    return true;
  }
  if (bucket.count >= PAIRING_IP_MAX_ATTEMPTS) return false;
  bucket.count += 1;
  return true;
}

function generatePairingCode() {
  const bytes = crypto.randomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    raw += PAIRING_CODE_ALPHABET[bytes[i] % PAIRING_CODE_ALPHABET.length];
  }
  return { raw, display: `${raw.slice(0, 4)}-${raw.slice(4)}` };
}

function normalizePairingCode(input) {
  return String(input ?? '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('base64url');
  const key = await scryptAsync(password, salt);
  return { salt, hash: key.toString('base64url') };
}

async function verifyPassword(password, salt, storedHashB64) {
  if (!salt || !storedHashB64) return false;
  const derived = await scryptAsync(password, salt);
  const stored = Buffer.from(storedHashB64, 'base64url');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

const DUMMY_SALT = 'printsetu_timing_guard_salt';
const DUMMY_HASH = crypto.scryptSync('printsetu_dummy_pw', DUMMY_SALT, SCRYPT_KEYLEN, SCRYPT_PARAMS).toString('base64url');

function hashSessionToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

async function revokeShopSessions(shopId) {
  const snap = await db.collection('shop_sessions').where('shopId', '==', shopId).get();
  if (snap.empty) return 0;
  let deleted = 0;
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = db.batch();
    const slice = snap.docs.slice(i, i + 400);
    for (const doc of slice) {
      batch.delete(doc.ref);
      deleted += 1;
    }
    await batch.commit();
  }
  return deleted;
}

const PC_ONLINE_WINDOW_MS = 120_000;

async function revokeShopSyncTokens(shopId) {
  const snap = await db.collection('shop_sync_tokens').where('shopId', '==', shopId).get();
  if (snap.empty) return 0;
  let deleted = 0;
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = db.batch();
    const slice = snap.docs.slice(i, i + 400);
    for (const doc of slice) {
      batch.delete(doc.ref);
      deleted += 1;
    }
    await batch.commit();
  }
  return deleted;
}

async function purgeShopRelayEnvelopes(shopId) {
  const snap = await db.collection('relay_envelopes').where('shopId', '==', shopId).get();
  if (snap.empty) return 0;
  let deleted = 0;
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = db.batch();
    const slice = snap.docs.slice(i, i + 400);
    for (const doc of slice) {
      batch.delete(doc.ref);
      deleted += 1;
    }
    await batch.commit();
  }
  return deleted;
}

async function resolveActiveShopSession(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return { status: 401, error: 'Missing session token.' };
  }
  const rawToken = header.slice('Bearer '.length).trim();
  if (!rawToken || rawToken.length > 200) {
    return { status: 401, error: 'Invalid session token.' };
  }
  const tokenHash = hashSessionToken(rawToken);
  const sessionRef = db.collection('shop_sessions').doc(tokenHash);
  const sessionSnap = await sessionRef.get();
  if (!sessionSnap.exists) {
    return { status: 401, error: 'Session expired or revoked. Please sign in again.' };
  }
  const session = sessionSnap.data();
  const nowMs = Date.now();
  if (!session?.expiresAtMs || Number(session.expiresAtMs) <= nowMs) {
    await sessionRef.delete().catch(() => {});
    return { status: 401, error: 'Session expired. Please sign in again.' };
  }
  const [credSnap, shopSnap] = await Promise.all([
    db.collection('shop_credentials').doc(session.shopId).get(),
    db.collection('shops').doc(session.shopId).get(),
  ]);
  if (!credSnap.exists || credSnap.data()?.enabled === false || !shopSnap.exists) {
    await sessionRef.delete().catch(() => {});
    return { status: 403, error: 'This shop login is no longer active.' };
  }
  const shop = shopSnap.data();
  const effectiveStatus = computeEffectiveStatus(shop, nowMs);
  if (effectiveStatus === 'suspended' || effectiveStatus === 'expired') {
    await sessionRef.delete().catch(() => {});
    return {
      status: 403,
      error: effectiveStatus === 'suspended'
        ? 'This shop account is suspended.'
        : `This shop subscription expired on ${shop.expiresAtIso}.`,
    };
  }
  return { ok: true, session, shop, nowMs };
}

const DEFAULT_PLANS = [
  {
    code: 'trial',
    name: 'Free Trial',
    priceMonthlyInr: 0,
    durationDays: 14,
    graceDays: 2,
    maxCounters: 1,
    maxPrinters: 2,
    features: ['customer_qr', 'passport_ai', 'id_card', 'enhance'],
    description: '14-day evaluation for new print shops.',
  },
  {
    code: 'basic',
    name: 'Basic',
    priceMonthlyInr: 299,
    durationDays: 30,
    graceDays: 5,
    maxCounters: 1,
    maxPrinters: 3,
    features: ['customer_qr', 'passport_ai', 'id_card', 'enhance'],
    description: 'Single-counter shop with QR printing, Passport AI & ID Card A4.',
  },
  {
    code: 'pro',
    name: 'Pro',
    priceMonthlyInr: 699,
    durationDays: 30,
    graceDays: 7,
    maxCounters: 3,
    maxPrinters: 8,
    features: ['customer_qr', 'passport_ai', 'id_card', 'pdf_editor', 'scan_mode', 'enhance', 'resume_maker'],
    description: 'Multi-counter shop with PDF Editor, Scan Mode & Resume Maker.',
  },
  {
    code: 'enterprise',
    name: 'Enterprise',
    priceMonthlyInr: 1499,
    durationDays: 30,
    graceDays: 10,
    maxCounters: 10,
    maxPrinters: 25,
    features: [
      'customer_qr',
      'passport_ai',
      'id_card',
      'pdf_editor',
      'scan_mode',
      'enhance',
      'resume_maker',
      'remote_relay',
    ],
    description: 'Large print hubs & multi-branch setups with optional 4G/5G remote relay.',
  },
];

const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const SLUG_RE = /^[a-z0-9-]{1,80}$/;
const PLAN_CODE_RE = /^[a-z0-9_-]{1,40}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function sanitizeStr(value, maxLen) {
  return String(value ?? '').trim().slice(0, maxLen);
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

const EXACT_VIRTUAL_PRINTER_NAMES = new Set([
  'fax',
  'microsoft print to pdf',
  'microsoft xps document writer',
  'onenote',
  'onenote (desktop)',
  'send to onenote',
  'root print queue',
]);

const VIRTUAL_PRINTER_SUBSTRINGS = [
  'microsoft print to pdf',
  'microsoft xps document writer',
  'microsoft shared fax',
  'send to onenote',
  'onenote for windows',
  'onenote (desktop)',
  'adobe pdf',
  'foxit reader pdf',
  'foxit pdf editor printer',
  'foxit phantompdf',
  'pdfcreator',
  'cutepdf',
  'dopdf',
  'bullzip pdf',
  'nitro pdf',
  'primopdf',
  'wps pdf',
  'pdf24',
  'save as pdf',
  'pc-fax',
  'pc fax',
  'fax printer',
  'shared fax',
  'anydesk printer',
  'teamviewer',
  'snagit',
  'journal note writer',
];

function isVirtualPrinterName(name) {
  const n = String(name ?? '').trim().toLowerCase();
  if (!n) return true;
  if (EXACT_VIRTUAL_PRINTER_NAMES.has(n)) return true;
  if (VIRTUAL_PRINTER_SUBSTRINGS.some((s) => n.includes(s))) return true;
  return n.endsWith(' fax') || n.startsWith('fax ') || n.startsWith('send to onenote') || n.startsWith('onenote');
}

function slugify(value) {
  const s = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  return s || `shop-${crypto.randomBytes(3).toString('hex')}`;
}

function getDaysRemaining(expiresAtIso, nowMs = Date.now()) {
  const end = Date.parse(`${expiresAtIso}T23:59:59.999Z`);
  if (Number.isNaN(end)) return -9999;
  return Math.ceil((end - nowMs) / DAY_MS);
}

function computeEffectiveStatus(shop, nowMs = Date.now()) {
  if (shop.suspended) return 'suspended';
  const days = getDaysRemaining(shop.expiresAtIso, nowMs);
  if (days > 7) return 'active';
  if (days >= 0) return 'expiring_soon';
  if (days >= -Number(shop.graceDays || 0)) return 'grace_period';
  return 'expired';
}

function extendExpiryDate(currentIso, addDays, nowMs = Date.now()) {
  const currentEnd = Date.parse(`${currentIso}T00:00:00.000Z`);
  const baseMs = Number.isNaN(currentEnd) ? nowMs : Math.max(currentEnd, nowMs);
  return new Date(baseMs + addDays * DAY_MS).toISOString().slice(0, 10);
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

async function resolvePlanDetails(ownerId, planCode) {
  const docId = `${ownerId}_${planCode}`;
  const snap = await db.collection('plans').doc(docId).get();
  if (snap.exists) {
    const data = snap.data() || {};
    return {
      name: sanitizeStr(data.name || planCode, 80),
      features: Array.isArray(data.features) ? data.features.map((f) => sanitizeStr(f, 40)).filter(Boolean) : ['customer_qr'],
    };
  }
  const fallback = DEFAULT_PLANS.find((p) => p.code === planCode);
  return {
    name: fallback ? fallback.name : planCode,
    features: fallback ? fallback.features : ['customer_qr'],
  };
}

async function resolvePlanFeatures(ownerId, planCode) {
  const details = await resolvePlanDetails(ownerId, planCode);
  return details.features;
}

const CUSTOMER_SERVICE_KEYS = [
  'document',
  'passport',
  'id_card',
  'batch_photo',
  'compressor',
  'signature',
  'converter',
];

const DEFAULT_CUSTOMER_SERVICES = Object.freeze({
  document: true,
  passport: true,
  id_card: true,
  batch_photo: true,
  compressor: true,
  signature: true,
  converter: true,
});

function normalizeCustomerServices(raw, fallback = DEFAULT_CUSTOMER_SERVICES) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const result = {};
  for (const key of CUSTOMER_SERVICE_KEYS) {
    if (typeof source[key] === 'boolean') {
      result[key] = source[key];
    } else if (typeof fallback?.[key] === 'boolean') {
      result[key] = fallback[key];
    } else {
      result[key] = true;
    }
  }
  return result;
}

function countEnabledCustomerServices(services) {
  return CUSTOMER_SERVICE_KEYS.filter((k) => services?.[k] === true).length;
}

async function syncPublicShopStatus(shop, ownerId) {
  const features = await resolvePlanFeatures(ownerId, shop.planCode);
  const customerServices = normalizeCustomerServices(shop.customerServices);
  await db.collection('shop_status_public').doc(shop.id).set({
    shopId: shop.id,
    slug: shop.slug,
    planCode: shop.planCode,
    expiresAtIso: shop.expiresAtIso,
    graceDays: shop.graceDays,
    maxCounters: shop.maxCounters,
    maxPrinters: shop.maxPrinters,
    suspended: Boolean(shop.suspended),
    features,
    customerServices,
    updatedAt: new Date().toISOString(),
  });
}

async function writeAudit(ownerId, action, target, details) {
  const id = `aud-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  await db.collection('audit_logs').doc(id).set({
    id,
    ownerId,
    timestampIso: new Date().toISOString(),
    action: sanitizeStr(action, 60),
    target: sanitizeStr(target, 120),
    details: sanitizeStr(details, 500),
  });
}

async function loadOwnerAdminState(ownerId) {
  const [shopsSnap, plansSnap] = await Promise.all([
    db.collection('shops').where('ownerId', '==', ownerId).get(),
    db.collection('plans').where('ownerId', '==', ownerId).get(),
  ]);
  const shops = shopsSnap.docs.map((d) => d.data());
  shops.sort((a, b) => String(a.expiresAtIso || '').localeCompare(String(b.expiresAtIso || '')));
  const plans = plansSnap.docs.map((d) => d.data());
  plans.sort((a, b) => Number(a.priceMonthlyInr || 0) - Number(b.priceMonthlyInr || 0));
  return { shops, plans, syncedAtIso: new Date().toISOString() };
}

async function requireGoogleSuperAdmin(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing Authorization Bearer token.' });
  }
  const idToken = header.slice('Bearer '.length).trim();
  if (!idToken) {
    return res.status(401).json({ error: 'Empty ID token.' });
  }
  if (idToken.startsWith(MOBILE_TOKEN_PREFIX)) {
    return res.status(403).json({
      error: 'Google Sign-In is required to manage paired mobile devices.',
    });
  }
  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(idToken);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired sign-in token.' });
  }
  const email = String(decoded.email || '').trim().toLowerCase();
  if (email !== SUPER_ADMIN_EMAIL || decoded.email_verified !== true) {
    return res.status(403).json({
      error: `Access restricted: only ${SUPER_ADMIN_EMAIL} can access the Super Admin Console.`,
    });
  }
  req.user = { ...decoded, authSource: 'google' };
  return next();
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing Authorization Bearer token.' });
  }
  const rawToken = header.slice('Bearer '.length).trim();
  if (!rawToken) {
    return res.status(401).json({ error: 'Empty Authorization token.' });
  }
  if (!rawToken.startsWith(MOBILE_TOKEN_PREFIX)) {
    return requireGoogleSuperAdmin(req, res, next);
  }
  if (rawToken.length < 24 || rawToken.length > 200) {
    return res.status(401).json({ error: 'Invalid mobile device token.' });
  }
  try {
    const tokenHash = hashSessionToken(rawToken);
    const tokenRef = db.collection('superadmin_device_tokens').doc(tokenHash);
    const snap = await tokenRef.get();
    if (!snap.exists) {
      return res.status(401).json({ error: 'This phone is disconnected or revoked. Re-pair from the Web Console.' });
    }
    const data = snap.data() || {};
    const ownerEmail = String(data.ownerEmail || '').trim().toLowerCase();
    if (data.revoked === true || ownerEmail !== SUPER_ADMIN_EMAIL || !data.ownerId) {
      return res.status(401).json({ error: 'This phone token is no longer authorized. Re-pair from the Web Console.' });
    }
    const nowMs = Date.now();
    if (!data.lastSeenAtMs || nowMs - Number(data.lastSeenAtMs) >= MOBILE_LAST_SEEN_THROTTLE_MS) {
      void tokenRef.update({
        lastSeenAtMs: nowMs,
        lastSeenAtIso: new Date(nowMs).toISOString(),
      }).catch(() => {});
    }
    req.user = {
      uid: data.ownerId,
      email: ownerEmail,
      email_verified: true,
      name: 'Super Admin (Mobile)',
      authSource: 'mobile_device',
      deviceId: data.deviceId,
      deviceName: data.deviceName,
      deviceTokenHash: tokenHash,
    };
    return next();
  } catch (err) {
    console.error('mobile device auth error:', err);
    return res.status(500).json({ error: 'Could not verify mobile device token.' });
  }
}

function normalizeShopInput(body, ownerId, existing = null) {
  const name = sanitizeStr(body.name ?? existing?.name, 120);
  if (!name) return { error: 'Shop name is required.' };

  const idRaw = sanitizeStr(body.id ?? existing?.id ?? `shop-${crypto.randomBytes(5).toString('hex')}`, 80);
  if (!ID_RE.test(idRaw)) return { error: 'Invalid shop ID format.' };

  const slug = slugify(body.slug ?? existing?.slug ?? name);
  if (!SLUG_RE.test(slug)) return { error: 'Invalid shop slug format.' };

  const planCode = sanitizeStr(body.planCode ?? existing?.planCode ?? 'basic', 40).toLowerCase();
  if (!PLAN_CODE_RE.test(planCode)) return { error: 'Invalid plan code.' };

  const startedAtIso = ISO_DATE_RE.test(String(body.startedAtIso ?? ''))
    ? String(body.startedAtIso)
    : existing?.startedAtIso || todayIso();
  const expiresAtIso = ISO_DATE_RE.test(String(body.expiresAtIso ?? ''))
    ? String(body.expiresAtIso)
    : existing?.expiresAtIso || extendExpiryDate(todayIso(), 30);

  const shop = {
    id: idRaw,
    ownerId,
    slug,
    name,
    ownerName: sanitizeStr(body.ownerName ?? existing?.ownerName, 120),
    phone: sanitizeStr(body.phone ?? existing?.phone, 40),
    email: sanitizeStr(body.email ?? existing?.email, 160),
    city: sanitizeStr(body.city ?? existing?.city, 120),
    planCode,
    startedAtIso,
    expiresAtIso,
    graceDays: clampInt(body.graceDays ?? existing?.graceDays, 0, 90, 5),
    maxCounters: clampInt(body.maxCounters ?? existing?.maxCounters, 1, 100, 1),
    maxPrinters: clampInt(body.maxPrinters ?? existing?.maxPrinters, 1, 200, 3),
    suspended: Boolean(body.suspended ?? existing?.suspended ?? false),
    notes: sanitizeStr(body.notes ?? existing?.notes, 1000),
    updatedAt: new Date().toISOString(),
  };

  if (body.lastLicenseId || existing?.lastLicenseId) {
    shop.lastLicenseId = sanitizeStr(body.lastLicenseId ?? existing?.lastLicenseId, 80);
  }
  if (body.lastIssuedAtIso || existing?.lastIssuedAtIso) {
    shop.lastIssuedAtIso = sanitizeStr(body.lastIssuedAtIso ?? existing?.lastIssuedAtIso, 40);
  }
  if (body.lastLicenseToken || existing?.lastLicenseToken) {
    shop.lastLicenseToken = sanitizeStr(body.lastLicenseToken ?? existing?.lastLicenseToken, 2048);
  }
  if (existing?.loginId) {
    shop.loginId = sanitizeStr(existing.loginId, 120).toLowerCase();
  }
  if (typeof existing?.loginEnabled === 'boolean') {
    shop.loginEnabled = existing.loginEnabled;
  }
  if (typeof existing?.relayEnabled === 'boolean') {
    shop.relayEnabled = existing.relayEnabled;
  }
  if (existing?.relayUpdatedAtIso) {
    shop.relayUpdatedAtIso = sanitizeStr(existing.relayUpdatedAtIso, 40);
  }
  if (existing?.customerServices && typeof existing.customerServices === 'object') {
    shop.customerServices = normalizeCustomerServices(existing.customerServices);
  }
  return { shop };
}

function buildPublicShopSessionPayload(shop, loginId, planDetails, sessionExpiresAtMs) {
  const status = computeEffectiveStatus(shop);
  return {
    shop: {
      id: shop.id,
      slug: shop.slug,
      name: shop.name,
      city: shop.city || '',
      planCode: shop.planCode,
      planName: planDetails.name,
      status,
      expiresAtIso: shop.expiresAtIso,
      daysRemaining: getDaysRemaining(shop.expiresAtIso),
      graceDays: shop.graceDays,
      maxCounters: shop.maxCounters,
      maxPrinters: shop.maxPrinters,
      features: planDetails.features,
      customerServices: normalizeCustomerServices(shop.customerServices),
      loginId,
    },
    sessionExpiresAtIso: new Date(sessionExpiresAtMs).toISOString(),
  };
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use('/api/v1/public', shopCorsMiddleware);
app.use('/api/v1/shop', shopCorsMiddleware);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'printsetu-admin-cloud', timestampIso: new Date().toISOString() });
});

// Public Firebase Web client config (never includes admin credentials or private keys)
app.get('/api/config', (_req, res) => {
  res.json({
    apiKey: firebaseConfig.apiKey,
    authDomain: firebaseConfig.authDomain,
    projectId: firebaseConfig.projectId,
    appId: firebaseConfig.appId,
    messagingSenderId: firebaseConfig.messagingSenderId,
    storageBucket: firebaseConfig.storageBucket,
    firestoreDatabaseId: databaseId,
  });
});

// Public read-only status endpoint for PrintSetu Windows shop PCs (zero PII returned!)
app.get('/api/v1/public/license-status', async (req, res) => {
  try {
    const shopId = sanitizeStr(req.query.shopId, 80);
    const slug = sanitizeStr(req.query.slug, 80).toLowerCase();
    let docData = null;

    if (shopId && ID_RE.test(shopId)) {
      const snap = await db.collection('shop_status_public').doc(shopId).get();
      if (snap.exists) docData = snap.data();
    } else if (slug && SLUG_RE.test(slug)) {
      const q = await db.collection('shop_status_public').where('slug', '==', slug).limit(1).get();
      if (!q.empty) docData = q.docs[0].data();
    } else {
      return res.status(400).json({ error: 'Provide shopId or slug query parameter.' });
    }

    if (!docData) {
      return res.status(404).json({ error: 'Shop status not found.' });
    }

    const daysRemaining = getDaysRemaining(docData.expiresAtIso);
    const status = computeEffectiveStatus(docData);
    return res.json({
      shopId: docData.shopId,
      slug: docData.slug,
      status,
      allowsOperation: status === 'active' || status === 'expiring_soon' || status === 'grace_period',
      planCode: docData.planCode,
      expiresAtIso: docData.expiresAtIso,
      graceDays: docData.graceDays,
      daysRemaining,
      maxCounters: docData.maxCounters,
      maxPrinters: docData.maxPrinters,
      features: Array.isArray(docData.features) ? docData.features : [],
      checkedAtIso: new Date().toISOString(),
    });
  } catch (err) {
    console.error('public/license-status error:', err);
    return res.status(500).json({ error: 'Failed to read license status.' });
  }
});

// Public read-only customer services config for Customer QR Page (zero PII returned!)
app.get('/api/v1/public/customer-services', async (req, res) => {
  try {
    const shopId = sanitizeStr(req.query.shopId, 80);
    const slug = sanitizeStr(req.query.slug, 80).toLowerCase();
    let docData = null;

    if (shopId && ID_RE.test(shopId)) {
      const snap = await db.collection('shop_status_public').doc(shopId).get();
      if (snap.exists) docData = snap.data();
    } else if (slug && SLUG_RE.test(slug)) {
      const q = await db.collection('shop_status_public').where('slug', '==', slug).limit(1).get();
      if (!q.empty) docData = q.docs[0].data();
    } else {
      return res.status(400).json({ error: 'Provide shopId or slug query parameter.' });
    }

    if (!docData) {
      return res.json({
        shopId: shopId || null,
        slug: slug || null,
        configured: false,
        customerServices: { ...DEFAULT_CUSTOMER_SERVICES },
        updatedAt: null,
      });
    }

    return res.json({
      shopId: docData.shopId,
      slug: docData.slug,
      configured: true,
      customerServices: normalizeCustomerServices(docData.customerServices),
      updatedAt: docData.updatedAt || null,
    });
  } catch (err) {
    console.error('public/customer-services error:', err);
    return res.status(500).json({ error: 'Failed to read customer services.' });
  }
});

// Shop Cloud Login (ID + password created by Super Admin, verified via scrypt + lockout)
app.post('/api/v1/shop/login', async (req, res) => {
  try {
    const clientIp = req.ip || 'unknown';
    if (!checkLoginIpRateLimit(clientIp)) {
      return res.status(429).json({ error: 'Too many login attempts from this network. Try again later.' });
    }

    const loginId = sanitizeStr(req.body?.loginId, 120).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!loginId || !LOGIN_ID_RE.test(loginId) || !password || password.length > 128) {
      await verifyPassword(password || 'x', DUMMY_SALT, DUMMY_HASH);
      return res.status(401).json({ error: 'Invalid login ID or password.' });
    }

    const credQuery = await db.collection('shop_credentials').where('loginId', '==', loginId).limit(1).get();
    if (credQuery.empty) {
      await verifyPassword(password, DUMMY_SALT, DUMMY_HASH);
      return res.status(401).json({ error: 'Invalid login ID or password.' });
    }

    const credDoc = credQuery.docs[0];
    const cred = credDoc.data() || {};
    const nowMs = Date.now();

    if (Number(cred.lockedUntilMs || 0) > nowMs) {
      const waitMin = Math.max(1, Math.ceil((Number(cred.lockedUntilMs) - nowMs) / 60_000));
      return res.status(429).json({
        error: `Account temporarily locked due to repeated failed attempts. Try again in ${waitMin} minute(s).`,
      });
    }

    const ok = await verifyPassword(password, cred.passwordSalt, cred.passwordHash);
    if (!ok) {
      const nextAttempts = Number(cred.failedAttempts || 0) + 1;
      const shouldLock = nextAttempts >= MAX_FAILED_ATTEMPTS;
      await credDoc.ref.set(
        {
          failedAttempts: shouldLock ? 0 : nextAttempts,
          lockedUntilMs: shouldLock ? nowMs + LOCKOUT_MS : 0,
          updatedAt: new Date(nowMs).toISOString(),
        },
        { merge: true },
      );
      if (shouldLock) {
        return res.status(429).json({
          error: 'Account temporarily locked for 15 minutes after 5 failed attempts.',
        });
      }
      return res.status(401).json({ error: 'Invalid login ID or password.' });
    }

    if (cred.enabled === false) {
      return res.status(403).json({ error: 'This shop login has been disabled by the administrator.' });
    }

    const shopSnap = await db.collection('shops').doc(cred.shopId).get();
    if (!shopSnap.exists) {
      return res.status(403).json({ error: 'Associated shop account was not found.' });
    }
    const shop = shopSnap.data();
    const status = computeEffectiveStatus(shop, nowMs);
    if (status === 'suspended') {
      return res.status(403).json({ error: 'This shop account is suspended. Contact PrintMantra Super Admin.' });
    }
    if (status === 'expired') {
      return res.status(403).json({
        error: `This shop subscription expired on ${shop.expiresAtIso}. Contact PrintMantra Super Admin to renew.`,
      });
    }

    await credDoc.ref.set(
      {
        failedAttempts: 0,
        lockedUntilMs: 0,
        lastLoginAtIso: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
      },
      { merge: true },
    );

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(rawToken);
    const expiresAtMs = nowMs + SESSION_TTL_MS;
    await db.collection('shop_sessions').doc(tokenHash).set({
      tokenHash,
      shopId: shop.id,
      loginId,
      createdAtMs: nowMs,
      expiresAtMs,
      userAgent: sanitizeStr(req.headers['user-agent'], 200),
    });

    const planDetails = await resolvePlanDetails(shop.ownerId, shop.planCode);
    const payload = buildPublicShopSessionPayload(shop, loginId, planDetails, expiresAtMs);
    return res.json({ token: rawToken, ...payload });
  } catch (err) {
    console.error('shop/login error:', err);
    return res.status(500).json({ error: 'Could not complete shop sign-in.' });
  }
});

// Verify active opaque shop session
app.get('/api/v1/shop/me', async (req, res) => {
  try {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing session token.' });
    }
    const rawToken = header.slice('Bearer '.length).trim();
    if (!rawToken || rawToken.length > 200) {
      return res.status(401).json({ error: 'Invalid session token.' });
    }

    const tokenHash = hashSessionToken(rawToken);
    const sessionRef = db.collection('shop_sessions').doc(tokenHash);
    const sessionSnap = await sessionRef.get();
    if (!sessionSnap.exists) {
      return res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
    }

    const session = sessionSnap.data();
    const nowMs = Date.now();
    if (!session?.expiresAtMs || Number(session.expiresAtMs) <= nowMs) {
      await sessionRef.delete().catch(() => {});
      return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    }

    const [credSnap, shopSnap] = await Promise.all([
      db.collection('shop_credentials').doc(session.shopId).get(),
      db.collection('shops').doc(session.shopId).get(),
    ]);

    if (!credSnap.exists || credSnap.data()?.enabled === false || !shopSnap.exists) {
      await sessionRef.delete().catch(() => {});
      return res.status(403).json({ error: 'This shop login is no longer active.' });
    }

    const shop = shopSnap.data();
    const status = computeEffectiveStatus(shop, nowMs);
    if (status === 'suspended' || status === 'expired') {
      await sessionRef.delete().catch(() => {});
      return res.status(403).json({
        error: status === 'suspended'
          ? 'This shop account is suspended.'
          : `This shop subscription expired on ${shop.expiresAtIso}.`,
      });
    }

    const planDetails = await resolvePlanDetails(shop.ownerId, shop.planCode);
    return res.json(buildPublicShopSessionPayload(shop, session.loginId, planDetails, session.expiresAtMs));
  } catch (err) {
    console.error('shop/me error:', err);
    return res.status(500).json({ error: 'Could not verify shop session.' });
  }
});

// Revoke current opaque shop session
app.post('/api/v1/shop/logout', async (req, res) => {
  try {
    const header = req.headers.authorization || '';
    if (header.startsWith('Bearer ')) {
      const rawToken = header.slice('Bearer '.length).trim();
      if (rawToken && rawToken.length <= 200) {
        const tokenHash = hashSessionToken(rawToken);
        await db.collection('shop_sessions').doc(tokenHash).delete().catch(() => {});
      }
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error('shop/logout error:', err);
    return res.status(500).json({ error: 'Could not sign out.' });
  }
});

// Link a Windows PrintSetu PC to a shop using the shop's Login ID & password (returns scoped PC sync token)
app.post('/api/v1/shop/pc-link', async (req, res) => {
  try {
    const clientIp = req.ip || 'unknown';
    if (!checkLoginIpRateLimit(clientIp)) {
      return res.status(429).json({ error: 'Too many link attempts from this network. Try again later.' });
    }

    const loginId = sanitizeStr(req.body?.loginId, 120).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const machineName = sanitizeStr(req.body?.machineName || 'Windows Print Server', 80);
    if (!loginId || !LOGIN_ID_RE.test(loginId) || !password || password.length > 128) {
      await verifyPassword(password || 'x', DUMMY_SALT, DUMMY_HASH);
      return res.status(401).json({ error: 'Invalid login ID or password.' });
    }

    const credQuery = await db.collection('shop_credentials').where('loginId', '==', loginId).limit(1).get();
    if (credQuery.empty) {
      await verifyPassword(password, DUMMY_SALT, DUMMY_HASH);
      return res.status(401).json({ error: 'Invalid login ID or password.' });
    }

    const credDoc = credQuery.docs[0];
    const cred = credDoc.data() || {};
    const nowMs = Date.now();
    if (Number(cred.lockedUntilMs || 0) > nowMs) {
      const waitMin = Math.max(1, Math.ceil((Number(cred.lockedUntilMs) - nowMs) / 60_000));
      return res.status(429).json({
        error: `Account temporarily locked due to repeated failed attempts. Try again in ${waitMin} minute(s).`,
      });
    }

    const ok = await verifyPassword(password, cred.passwordSalt, cred.passwordHash);
    if (!ok) {
      const nextAttempts = Number(cred.failedAttempts || 0) + 1;
      const shouldLock = nextAttempts >= MAX_FAILED_ATTEMPTS;
      await credDoc.ref.set(
        {
          failedAttempts: shouldLock ? 0 : nextAttempts,
          lockedUntilMs: shouldLock ? nowMs + LOCKOUT_MS : 0,
          updatedAt: new Date(nowMs).toISOString(),
        },
        { merge: true },
      );
      return res.status(shouldLock ? 429 : 401).json({
        error: shouldLock
          ? 'Account temporarily locked for 15 minutes after 5 failed attempts.'
          : 'Invalid login ID or password.',
      });
    }

    if (cred.enabled === false) {
      return res.status(403).json({ error: 'This shop login has been disabled.' });
    }

    const shopSnap = await db.collection('shops').doc(cred.shopId).get();
    if (!shopSnap.exists) {
      return res.status(403).json({ error: 'Associated shop account was not found.' });
    }
    const shop = shopSnap.data();
    const status = computeEffectiveStatus(shop, nowMs);
    if (status === 'suspended') {
      return res.status(403).json({ error: 'This shop account is suspended.' });
    }
    if (status === 'expired') {
      return res.status(403).json({ error: `This shop subscription expired on ${shop.expiresAtIso}.` });
    }

    await credDoc.ref.set({ failedAttempts: 0, lockedUntilMs: 0, updatedAt: new Date(nowMs).toISOString() }, { merge: true });

    const syncToken = `PSYN_${crypto.randomBytes(32).toString('base64url')}`;
    const tokenHash = hashSessionToken(syncToken);
    await db.collection('shop_sync_tokens').doc(tokenHash).set({
      tokenHash,
      shopId: shop.id,
      loginId,
      machineName,
      createdAtMs: nowMs,
      lastUsedAtMs: nowMs,
    });

    const planDetails = await resolvePlanDetails(shop.ownerId, shop.planCode);
    return res.json({
      syncToken,
      shopId: shop.id,
      shopSlug: shop.slug,
      shopName: shop.name,
      loginId,
      planCode: shop.planCode,
      planName: planDetails.name,
      expiresAtIso: shop.expiresAtIso,
      graceDays: shop.graceDays,
      maxCounters: shop.maxCounters,
      maxPrinters: shop.maxPrinters,
      features: planDetails.features,
    });
  } catch (err) {
    console.error('shop/pc-link error:', err);
    return res.status(500).json({ error: 'Could not link PC software.' });
  }
});

// Receive anonymized operational sync snapshot pushed by Windows PrintSetu.LocalService
app.post('/api/v1/shop/sync/push', async (req, res) => {
  try {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing PC sync token.' });
    }
    const rawToken = header.slice('Bearer '.length).trim();
    if (!rawToken.startsWith('PSYN_') || rawToken.length > 200) {
      return res.status(401).json({ error: 'Invalid PC sync token.' });
    }

    const tokenHash = hashSessionToken(rawToken);
    const tokenRef = db.collection('shop_sync_tokens').doc(tokenHash);
    const tokenSnap = await tokenRef.get();
    if (!tokenSnap.exists) {
      return res.status(401).json({ error: 'PC sync link was revoked or is invalid.' });
    }

    const tokenData = tokenSnap.data();
    const nowMs = Date.now();
    const [credSnap, shopSnap] = await Promise.all([
      db.collection('shop_credentials').doc(tokenData.shopId).get(),
      db.collection('shops').doc(tokenData.shopId).get(),
    ]);
    if (!credSnap.exists || credSnap.data()?.enabled === false || !shopSnap.exists) {
      return res.status(403).json({ error: 'This shop account is disabled or missing.' });
    }
    const shop = shopSnap.data();
    const effectiveStatus = computeEffectiveStatus(shop, nowMs);
    if (effectiveStatus === 'suspended' || effectiveStatus === 'expired') {
      return res.status(403).json({
        error: effectiveStatus === 'suspended' ? 'Shop suspended.' : 'Shop subscription expired.',
      });
    }

    const body = req.body || {};
    const printers = Array.isArray(body.printers)
      ? body.printers.slice(0, 30).map((p) => ({
          name: sanitizeStr(p?.name, 100),
          status: sanitizeStr(p?.status || 'unknown', 40),
          isDefault: Boolean(p?.isDefault),
        })).filter((p) => p.name && !isVirtualPrinterName(p.name))
      : [];

    const recentJobs = Array.isArray(body.recentJobs)
      ? body.recentJobs.slice(0, 15).map((j) => ({
          jobNumber: sanitizeStr(j?.jobNumber, 40),
          status: sanitizeStr(j?.status || 'received', 40),
          sourceChannel: sanitizeStr(j?.sourceChannel || 'qr_lan', 40),
          quotedAmountPaise: clampInt(j?.quotedAmountPaise, 0, 100_000_000, 0),
          paymentStatus: sanitizeStr(j?.paymentStatus || 'unpaid', 30),
          createdAtIso: sanitizeStr(j?.createdAtIso, 40),
        })).filter((j) => j.jobNumber)
      : [];

    const syncedAtIso = new Date(nowMs).toISOString();
    const snapshot = {
      shopId: shop.id,
      machineName: sanitizeStr(body.machineName || tokenData.machineName || 'Windows Print Server', 80),
      serviceVersion: sanitizeStr(body.serviceVersion || '0.1.0', 40),
      databaseStatus: sanitizeStr(body.databaseStatus || 'unknown', 40),
      vaultStatus: sanitizeStr(body.vaultStatus || 'unknown', 40),
      pendingJobsCount: clampInt(body.pendingJobsCount, 0, 100_000, 0),
      printingJobsCount: clampInt(body.printingJobsCount, 0, 100_000, 0),
      completedTodayCount: clampInt(body.completedTodayCount, 0, 100_000, 0),
      failedJobsCount: clampInt(body.failedJobsCount, 0, 100_000, 0),
      revenueTodayPaise: clampInt(body.revenueTodayPaise, 0, 1_000_000_000, 0),
      printers,
      recentJobs,
      syncedAtIso,
      syncedAtMs: nowMs,
    };

    await Promise.all([
      db.collection('shop_sync_snapshots').doc(shop.id).set(snapshot),
      tokenRef.set({ lastUsedAtMs: nowMs }, { merge: true }),
    ]);

    return res.json({ ok: true, syncedAtIso });
  } catch (err) {
    console.error('shop/sync/push error:', err);
    return res.status(500).json({ error: 'Could not save PC sync snapshot.' });
  }
});

// Return shop profile + latest synced PC operational snapshot for the Shop Dashboard
app.get('/api/v1/shop/dashboard', async (req, res) => {
  try {
    const authResult = await resolveActiveShopSession(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }
    const { session, shop, nowMs } = authResult;
    const [planDetails, snapshotSnap, tokenQuery] = await Promise.all([
      resolvePlanDetails(shop.ownerId, shop.planCode),
      db.collection('shop_sync_snapshots').doc(shop.id).get(),
      db.collection('shop_sync_tokens').where('shopId', '==', shop.id).limit(1).get(),
    ]);

    const rawSync = snapshotSnap.exists ? snapshotSnap.data() : null;
    const sync = rawSync
      ? {
          ...rawSync,
          printers: Array.isArray(rawSync.printers)
            ? rawSync.printers.filter((p) => p?.name && !isVirtualPrinterName(p.name))
            : [],
        }
      : null;
    const syncedAtMs = Number(sync?.syncedAtMs || 0);
    const pcOnline = syncedAtMs > 0 && nowMs - syncedAtMs <= PC_ONLINE_WINDOW_MS;
    const lastSeenSecondsAgo = syncedAtMs > 0 ? Math.max(0, Math.floor((nowMs - syncedAtMs) / 1000)) : null;

    return res.json({
      ...buildPublicShopSessionPayload(shop, session.loginId, planDetails, session.expiresAtMs),
      pcLinked: !tokenQuery.empty,
      pcOnline,
      lastSeenSecondsAgo,
      sync,
    });
  } catch (err) {
    console.error('shop/dashboard error:', err);
    return res.status(500).json({ error: 'Could not load shop dashboard.' });
  }
});

// Update which services are enabled for customers scanning this shop's QR code
app.post('/api/v1/shop/customer-services', async (req, res) => {
  try {
    const authResult = await resolveActiveShopSession(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }
    const { shop } = authResult;
    const raw = req.body?.customerServices;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return res.status(400).json({ error: 'Provide a customerServices object.' });
    }
    const customerServices = normalizeCustomerServices(raw, shop.customerServices);
    if (countEnabledCustomerServices(customerServices) < 1) {
      return res.status(400).json({ error: 'Keep at least one customer service enabled.' });
    }
    const updatedAt = new Date().toISOString();
    const updatedShop = { ...shop, customerServices, updatedAt };
    await db.collection('shops').doc(shop.id).set(
      { customerServices, updatedAt },
      { merge: true },
    );
    await syncPublicShopStatus(updatedShop, shop.ownerId);
    return res.json({ ok: true, customerServices, updatedAt });
  } catch (err) {
    console.error('shop/customer-services error:', err);
    return res.status(500).json({ error: 'Could not save customer services.' });
  }
});

// Revoke linked Windows PC sync tokens (callable by either active Shop web session or PC sync token)
app.post('/api/v1/shop/sync/unlink', async (req, res) => {
  try {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing authorization token.' });
    }
    const rawToken = header.slice('Bearer '.length).trim();
    if (rawToken.startsWith('PSYN_')) {
      const tokenSnap = await db.collection('shop_sync_tokens').doc(hashSessionToken(rawToken)).get();
      if (!tokenSnap.exists) return res.json({ ok: true, revoked: 0 });
      const shopId = tokenSnap.data().shopId;
      const revoked = await revokeShopSyncTokens(shopId);
      return res.json({ ok: true, revoked });
    }

    const authResult = await resolveActiveShopSession(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }
    const revoked = await revokeShopSyncTokens(authResult.shop.id);
    return res.json({ ok: true, revoked });
  } catch (err) {
    console.error('shop/sync/unlink error:', err);
    return res.status(500).json({ error: 'Could not unlink PC software.' });
  }
});

// Generate a single-use 5-minute pairing code for the Super Admin Android app (Google Sign-In ONLY)
app.post('/api/v1/admin/mobile/pairing-code', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const nowMs = Date.now();
    // Delete any prior pairing codes for this owner so only one active code exists at a time.
    const oldSnap = await db
      .collection('superadmin_pairing_codes')
      .where('ownerId', '==', uid)
      .limit(25)
      .get();
    if (!oldSnap.empty) {
      const cleanupBatch = db.batch();
      for (const doc of oldSnap.docs) {
        cleanupBatch.delete(doc.ref);
      }
      await cleanupBatch.commit().catch(() => {});
    }

    const { raw, display } = generatePairingCode();
    const codeHash = hashSessionToken(raw);
    const expiresAtMs = nowMs + PAIRING_CODE_TTL_MS;
    await db.collection('superadmin_pairing_codes').doc(codeHash).set({
      codeHash,
      ownerId: uid,
      ownerEmail: SUPER_ADMIN_EMAIL,
      createdAtMs: nowMs,
      expiresAtMs,
    });
    await writeAudit(uid, 'mobile.pairing_code_created', 'Android App', 'Issued single-use 5-minute pairing code.');
    return res.json({
      code: display,
      expiresAtIso: new Date(expiresAtMs).toISOString(),
      ttlSeconds: Math.floor(PAIRING_CODE_TTL_MS / 1000),
    });
  } catch (err) {
    console.error('mobile/pairing-code error:', err);
    return res.status(500).json({ error: 'Could not generate pairing code.' });
  }
});

// List paired Super Admin Android devices (Google Sign-In ONLY; never returns token hashes)
app.get('/api/v1/admin/mobile/devices', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const snap = await db
      .collection('superadmin_device_tokens')
      .where('ownerId', '==', uid)
      .get();
    const devices = snap.docs
      .map((doc) => {
        const d = doc.data() || {};
        return {
          deviceId: String(d.deviceId || ''),
          deviceName: String(d.deviceName || 'Android Phone'),
          createdAtIso: String(d.createdAtIso || ''),
          lastSeenAtIso: String(d.lastSeenAtIso || ''),
          _lastSeenMs: Number(d.lastSeenAtMs || d.createdAtMs || 0),
        };
      })
      .filter((d) => d.deviceId)
      .sort((a, b) => b._lastSeenMs - a._lastSeenMs)
      .map(({ _lastSeenMs, ...pub }) => pub);
    return res.json({ devices });
  } catch (err) {
    console.error('GET mobile/devices error:', err);
    return res.status(500).json({ error: 'Could not list paired devices.' });
  }
});

// Revoke a paired Super Admin Android device (Google Sign-In ONLY)
app.post('/api/v1/admin/mobile/devices/:deviceId/revoke', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const deviceId = sanitizeStr(req.params.deviceId, 80);
    if (!ID_RE.test(deviceId)) {
      return res.status(400).json({ error: 'Invalid device ID.' });
    }
    const snap = await db
      .collection('superadmin_device_tokens')
      .where('ownerId', '==', uid)
      .where('deviceId', '==', deviceId)
      .get();
    if (snap.empty) {
      return res.status(404).json({ error: 'Paired device not found.' });
    }
    const batch = db.batch();
    let deviceName = deviceId;
    for (const doc of snap.docs) {
      deviceName = String(doc.data()?.deviceName || deviceId);
      batch.delete(doc.ref);
    }
    await batch.commit();
    await writeAudit(uid, 'mobile.device_revoked', deviceName, `Revoked mobile access for ${deviceId}.`);
    return res.json({ ok: true, revoked: snap.size });
  } catch (err) {
    console.error('revoke mobile device error:', err);
    return res.status(500).json({ error: 'Could not revoke device.' });
  }
});

// Exchange a single-use pairing code for a revocable PSADM_ device token and initial state
app.post('/api/v1/admin/mobile/pair', async (req, res) => {
  try {
    const clientIp = req.ip || 'unknown';
    if (!checkPairingIpRateLimit(clientIp)) {
      return res.status(429).json({ error: 'Too many pairing attempts. Wait 15 minutes and try again.' });
    }
    const normalized = normalizePairingCode(req.body?.code);
    if (!PAIRING_CODE_RE.test(normalized)) {
      return res.status(401).json({ error: 'Invalid or expired pairing code.' });
    }
    const deviceName = sanitizeStr(req.body?.deviceName || 'Android Phone', 80) || 'Android Phone';
    const codeHash = hashSessionToken(normalized);
    const codeRef = db.collection('superadmin_pairing_codes').doc(codeHash);

    const deviceToken = `${MOBILE_TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
    const tokenHash = hashSessionToken(deviceToken);
    const deviceId = `dev-${crypto.randomBytes(6).toString('hex')}`;

    const txResult = await db.runTransaction(async (tx) => {
      const txNowMs = Date.now();
      const txNowIso = new Date(txNowMs).toISOString();
      const codeSnap = await tx.get(codeRef);
      if (!codeSnap.exists) {
        return { ok: false, reason: 'invalid' };
      }
      const codeData = codeSnap.data() || {};
      const ownerEmail = String(codeData.ownerEmail || '').trim().toLowerCase();
      if (
        !codeData.ownerId ||
        ownerEmail !== SUPER_ADMIN_EMAIL ||
        Number(codeData.expiresAtMs || 0) <= txNowMs
      ) {
        tx.delete(codeRef);
        return { ok: false, reason: 'expired' };
      }
      tx.delete(codeRef);
      tx.set(db.collection('superadmin_device_tokens').doc(tokenHash), {
        tokenHash,
        deviceId,
        deviceName,
        ownerId: codeData.ownerId,
        ownerEmail: SUPER_ADMIN_EMAIL,
        createdAtIso: txNowIso,
        createdAtMs: txNowMs,
        lastSeenAtIso: txNowIso,
        lastSeenAtMs: txNowMs,
      });
      return { ok: true, ownerId: codeData.ownerId };
    });

    if (!txResult.ok) {
      return res.status(401).json({ error: 'Invalid or expired pairing code.' });
    }

    const state = await loadOwnerAdminState(txResult.ownerId);
    await writeAudit(txResult.ownerId, 'mobile.device_paired', deviceName, `Paired Android device (${deviceId}).`);
    return res.json({
      deviceToken,
      deviceId,
      deviceName,
      ownerEmail: SUPER_ADMIN_EMAIL,
      ...state,
    });
  } catch (err) {
    console.error('mobile/pair error:', err);
    return res.status(500).json({ error: 'Could not pair mobile device.' });
  }
});

// Return live shops & plans snapshot for the Super Admin Android app (Google OR paired PSADM_ token)
app.get('/api/v1/admin/mobile/state', requireAuth, async (req, res) => {
  try {
    const state = await loadOwnerAdminState(req.user.uid);
    return res.json({
      ...state,
      authSource: req.user.authSource || 'google',
      deviceId: req.user.deviceId || null,
      deviceName: req.user.deviceName || null,
    });
  } catch (err) {
    console.error('mobile/state error:', err);
    return res.status(500).json({ error: 'Could not load cloud state.' });
  }
});

// Disconnect the calling paired Android device (revokes its own PSADM_ token)
app.post('/api/v1/admin/mobile/unlink', requireAuth, async (req, res) => {
  try {
    if (req.user.authSource !== 'mobile_device' || !req.user.deviceTokenHash) {
      return res.status(400).json({ error: 'Provide a paired mobile device token to unlink.' });
    }
    await db.collection('superadmin_device_tokens').doc(req.user.deviceTokenHash).delete();
    await writeAudit(
      req.user.uid,
      'mobile.device_unlinked',
      req.user.deviceName || 'Android Phone',
      `Device disconnected itself (${req.user.deviceId || 'unknown'}).`,
    );
    return res.json({ ok: true });
  } catch (err) {
    console.error('mobile/unlink error:', err);
    return res.status(500).json({ error: 'Could not disconnect device.' });
  }
});

// Seed default INR plans for a newly signed-in admin if they have none yet
app.post('/api/v1/admin/plans/seed', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const existing = await db.collection('plans').where('ownerId', '==', uid).limit(1).get();
    if (!existing.empty) {
      return res.json({ seeded: false });
    }
    const batch = db.batch();
    const now = new Date().toISOString();
    for (const plan of DEFAULT_PLANS) {
      const id = `${uid}_${plan.code}`;
      batch.set(db.collection('plans').doc(id), {
        ...plan,
        id,
        ownerId: uid,
        updatedAt: now,
      });
    }
    await batch.commit();
    await db.collection('admin_meta').doc(uid).set(
      {
        ownerId: uid,
        name: sanitizeStr(req.user.name || 'Super Admin', 120),
        email: sanitizeStr(req.user.email || '', 160),
        updatedAt: now,
      },
      { merge: true },
    );
    await writeAudit(uid, 'plans.seeded', 'Default INR Plans', `Seeded ${DEFAULT_PLANS.length} starter plans.`);
    return res.json({ seeded: true, count: DEFAULT_PLANS.length });
  } catch (err) {
    console.error('plans/seed error:', err);
    return res.status(500).json({ error: 'Could not seed default plans.' });
  }
});

// Create or update a subscription plan
app.put('/api/v1/admin/plans/:code', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const code = sanitizeStr(req.params.code, 40).toLowerCase();
    if (!PLAN_CODE_RE.test(code)) {
      return res.status(400).json({ error: 'Invalid plan code.' });
    }
    const name = sanitizeStr(req.body.name, 80);
    if (!name) return res.status(400).json({ error: 'Plan name is required.' });

    const id = `${uid}_${code}`;
    const ref = db.collection('plans').doc(id);
    const prev = await ref.get();
    if (prev.exists && prev.data()?.ownerId !== uid) {
      return res.status(403).json({ error: 'Forbidden.' });
    }

    const features = Array.isArray(req.body.features)
      ? req.body.features.map((f) => sanitizeStr(f, 40)).filter(Boolean).slice(0, 20)
      : [];

    const plan = {
      id,
      ownerId: uid,
      code,
      name,
      priceMonthlyInr: clampInt(req.body.priceMonthlyInr, 0, 1_000_000, 0),
      durationDays: clampInt(req.body.durationDays, 1, 3650, 30),
      graceDays: clampInt(req.body.graceDays, 0, 90, 5),
      maxCounters: clampInt(req.body.maxCounters, 1, 100, 1),
      maxPrinters: clampInt(req.body.maxPrinters, 1, 200, 3),
      features,
      description: sanitizeStr(req.body.description, 400),
      updatedAt: new Date().toISOString(),
    };
    await ref.set(plan);
    await writeAudit(uid, prev.exists ? 'plan.updated' : 'plan.created', plan.name, `₹${plan.priceMonthlyInr}/mo • ${plan.durationDays}d`);
    return res.json({ plan });
  } catch (err) {
    console.error('PUT plan error:', err);
    return res.status(500).json({ error: 'Could not save plan.' });
  }
});

// Create a shop
app.post('/api/v1/admin/shops', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const { shop, error } = normalizeShopInput(req.body, uid);
    if (error) return res.status(400).json({ error });

    const ref = db.collection('shops').doc(shop.id);
    const prev = await ref.get();
    if (prev.exists) {
      return res.status(409).json({ error: 'A shop with this ID already exists.' });
    }
    await ref.set(shop);
    await syncPublicShopStatus(shop, uid);
    await writeAudit(uid, 'shop.created', shop.name, `Plan: ${shop.planCode}, expires ${shop.expiresAtIso}`);
    return res.status(201).json({ shop });
  } catch (err) {
    console.error('POST shop error:', err);
    return res.status(500).json({ error: 'Could not create shop.' });
  }
});

// Update a shop
app.put('/api/v1/admin/shops/:shopId', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const shopId = sanitizeStr(req.params.shopId, 80);
    if (!ID_RE.test(shopId)) return res.status(400).json({ error: 'Invalid shop ID.' });

    const ref = db.collection('shops').doc(shopId);
    const prev = await ref.get();
    if (!prev.exists) return res.status(404).json({ error: 'Shop not found.' });
    if (prev.data()?.ownerId !== uid) return res.status(403).json({ error: 'Forbidden.' });

    const { shop, error } = normalizeShopInput({ ...req.body, id: shopId }, uid, prev.data());
    if (error) return res.status(400).json({ error });

    await ref.set(shop);
    await syncPublicShopStatus(shop, uid);
    await writeAudit(uid, 'shop.updated', shop.name, `Plan: ${shop.planCode}, expires ${shop.expiresAtIso}`);
    return res.json({ shop });
  } catch (err) {
    console.error('PUT shop error:', err);
    return res.status(500).json({ error: 'Could not update shop.' });
  }
});

// Extend shop expiry
app.post('/api/v1/admin/shops/:shopId/extend', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const shopId = sanitizeStr(req.params.shopId, 80);
    const days = clampInt(req.body.days, 1, 3650, 30);
    const ref = db.collection('shops').doc(shopId);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Shop not found.' });
    if (snap.data()?.ownerId !== uid) return res.status(403).json({ error: 'Forbidden.' });

    const current = snap.data();
    const nextExpires = extendExpiryDate(current.expiresAtIso, days);
    const updated = { ...current, expiresAtIso: nextExpires, updatedAt: new Date().toISOString() };
    await ref.set(updated);
    await syncPublicShopStatus(updated, uid);
    await writeAudit(uid, 'shop.renewed', updated.name, `Extended +${days} days (now expires ${nextExpires})`);
    return res.json({ shop: updated });
  } catch (err) {
    console.error('extend shop error:', err);
    return res.status(500).json({ error: 'Could not extend shop expiry.' });
  }
});

// Suspend / activate shop
app.post('/api/v1/admin/shops/:shopId/suspend', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const shopId = sanitizeStr(req.params.shopId, 80);
    const suspended = Boolean(req.body.suspended);
    const ref = db.collection('shops').doc(shopId);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Shop not found.' });
    if (snap.data()?.ownerId !== uid) return res.status(403).json({ error: 'Forbidden.' });

    const updated = { ...snap.data(), suspended, updatedAt: new Date().toISOString() };
    await ref.set(updated);
    await syncPublicShopStatus(updated, uid);
    const revoked = suspended ? await revokeShopSessions(shopId) : 0;
    await writeAudit(
      uid,
      suspended ? 'shop.suspended' : 'shop.activated',
      updated.name,
      suspended ? `Access suspended (${revoked} session(s) revoked)` : 'Access restored',
    );
    return res.json({ shop: updated });
  } catch (err) {
    console.error('suspend shop error:', err);
    return res.status(500).json({ error: 'Could not update shop suspension status.' });
  }
});

// Create or reset a shop's cloud login ID & password (scrypt hash stored strictly server-side)
app.post('/api/v1/admin/shops/:shopId/credentials', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const shopId = sanitizeStr(req.params.shopId, 80);
    if (!ID_RE.test(shopId)) return res.status(400).json({ error: 'Invalid shop ID.' });

    const shopRef = db.collection('shops').doc(shopId);
    const shopSnap = await shopRef.get();
    if (!shopSnap.exists) return res.status(404).json({ error: 'Shop not found.' });
    if (shopSnap.data()?.ownerId !== uid) return res.status(403).json({ error: 'Forbidden.' });

    const loginId = sanitizeStr(req.body?.loginId, 120).toLowerCase();
    if (!loginId || !LOGIN_ID_RE.test(loginId)) {
      return res.status(400).json({ error: 'Login ID must be 3–120 chars (letters, numbers, ., _, @, +, -).' });
    }

    const enabled = req.body?.enabled !== false;
    const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';
    const hasNewPassword = rawPassword.length > 0;
    if (hasNewPassword && (rawPassword.length < 8 || rawPassword.length > 128)) {
      return res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
    }

    const conflictQuery = await db.collection('shop_credentials').where('loginId', '==', loginId).limit(2).get();
    const conflict = conflictQuery.docs.find((d) => d.id !== shopId);
    if (conflict) {
      return res.status(409).json({ error: `Login ID "${loginId}" is already assigned to another shop.` });
    }

    const credRef = db.collection('shop_credentials').doc(shopId);
    const prevCredSnap = await credRef.get();
    const prevCred = prevCredSnap.exists ? prevCredSnap.data() : null;

    if (!prevCred && !hasNewPassword) {
      return res.status(400).json({ error: 'Password (min 8 characters) is required when creating a shop login.' });
    }

    const nowIso = new Date().toISOString();
    let passwordSalt = prevCred?.passwordSalt;
    let passwordHash = prevCred?.passwordHash;
    let passwordChangedAtIso = prevCred?.passwordChangedAtIso || nowIso;

    if (hasNewPassword) {
      const hashed = await hashPassword(rawPassword);
      passwordSalt = hashed.salt;
      passwordHash = hashed.hash;
      passwordChangedAtIso = nowIso;
    }

    await credRef.set({
      shopId,
      ownerId: uid,
      loginId,
      passwordSalt,
      passwordHash,
      enabled,
      failedAttempts: hasNewPassword ? 0 : Number(prevCred?.failedAttempts || 0),
      lockedUntilMs: hasNewPassword ? 0 : Number(prevCred?.lockedUntilMs || 0),
      passwordChangedAtIso,
      lastLoginAtIso: prevCred?.lastLoginAtIso || '',
      updatedAt: nowIso,
    });

    await shopRef.set({ loginId, loginEnabled: enabled, updatedAt: nowIso }, { merge: true });

    const shouldRevoke = hasNewPassword || !enabled || (prevCred?.loginId && prevCred.loginId !== loginId);
    const sessionsRevoked = shouldRevoke ? await revokeShopSessions(shopId) : 0;

    await writeAudit(
      uid,
      prevCred ? 'shop.login_updated' : 'shop.login_created',
      shopSnap.data().name,
      `Login ID: ${loginId} • ${enabled ? 'enabled' : 'disabled'}${hasNewPassword ? ' • password updated' : ''}${sessionsRevoked ? ` • ${sessionsRevoked} session(s) revoked` : ''}`,
    );

    return res.json({
      loginId,
      loginEnabled: enabled,
      passwordChanged: hasNewPassword,
      sessionsRevoked,
    });
  } catch (err) {
    console.error('shop credentials error:', err);
    return res.status(500).json({ error: 'Could not save shop login credentials.' });
  }
});

// Revoke all active cloud sessions for a shop
app.post('/api/v1/admin/shops/:shopId/credentials/revoke-sessions', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const shopId = sanitizeStr(req.params.shopId, 80);
    if (!ID_RE.test(shopId)) return res.status(400).json({ error: 'Invalid shop ID.' });

    const shopSnap = await db.collection('shops').doc(shopId).get();
    if (!shopSnap.exists) return res.status(404).json({ error: 'Shop not found.' });
    if (shopSnap.data()?.ownerId !== uid) return res.status(403).json({ error: 'Forbidden.' });

    const revoked = await revokeShopSessions(shopId);
    await writeAudit(uid, 'shop.sessions_revoked', shopSnap.data().name, `Revoked ${revoked} active session(s).`);
    return res.json({ revoked });
  } catch (err) {
    console.error('revoke shop sessions error:', err);
    return res.status(500).json({ error: 'Could not revoke shop sessions.' });
  }
});

// Record issued offline license metadata (stores token, NEVER private key)
app.post('/api/v1/admin/shops/:shopId/license', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const shopId = sanitizeStr(req.params.shopId, 80);
    const ref = db.collection('shops').doc(shopId);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Shop not found.' });
    if (snap.data()?.ownerId !== uid) return res.status(403).json({ error: 'Forbidden.' });

    const licenseId = sanitizeStr(req.body.licenseId, 80);
    const token = sanitizeStr(req.body.token, 2048);
    if (!licenseId || !token.startsWith('PSETU1.')) {
      return res.status(400).json({ error: 'Invalid license token.' });
    }
    const now = new Date().toISOString();
    const updated = {
      ...snap.data(),
      lastLicenseId: licenseId,
      lastIssuedAtIso: now,
      lastLicenseToken: token,
      updatedAt: now,
    };
    await ref.set(updated);
    await writeAudit(uid, 'license.issued', updated.name, `Issued key ${licenseId} (expires ${updated.expiresAtIso})`);
    return res.json({ shop: updated });
  } catch (err) {
    console.error('record license error:', err);
    return res.status(500).json({ error: 'Could not save license metadata.' });
  }
});

// Get 4G/5G E2EE remote relay status for a shop (never returns tokenHash)
app.get('/api/v1/admin/shops/:shopId/relay', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const shopId = sanitizeStr(req.params.shopId, 80);
    if (!ID_RE.test(shopId)) return res.status(400).json({ error: 'Invalid shop ID.' });

    const shopSnap = await db.collection('shops').doc(shopId).get();
    if (!shopSnap.exists) return res.status(404).json({ error: 'Shop not found.' });
    if (shopSnap.data()?.ownerId !== uid) return res.status(403).json({ error: 'Forbidden.' });

    const relaySnap = await db.collection('relay_shops').doc(shopId).get();
    const relay = relaySnap.exists ? relaySnap.data() || {} : null;
    const hasPcKey = Boolean(relay?.publicKeySpkiBase64 && String(relay.publicKeySpkiBase64).length > 40);
    return res.json({
      shopId,
      configured: Boolean(relay),
      enabled: Boolean(relay?.enabled),
      hasPcKey,
      relayUrl: DEFAULT_RELAY_URL,
      customerQrUrl: `${CUSTOMER_QR_URL}?relay=${encodeURIComponent(shopId)}`,
      updatedAtIso: relay?.updatedAtIso || null,
      updatedBy: relay?.updatedBy || null,
    });
  } catch (err) {
    console.error('GET shop relay error:', err);
    return res.status(500).json({ error: 'Could not load relay status.' });
  }
});

// One-click enable (or rotate token for) a shop's 4G/5G E2EE remote relay.
// Returns the plaintext PRLY_ token ONCE; only its SHA-256 hash is stored in Firestore.
app.post('/api/v1/admin/shops/:shopId/relay/enable', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const shopId = sanitizeStr(req.params.shopId, 80);
    if (!ID_RE.test(shopId)) return res.status(400).json({ error: 'Invalid shop ID.' });

    const shopRef = db.collection('shops').doc(shopId);
    const shopSnap = await shopRef.get();
    if (!shopSnap.exists) return res.status(404).json({ error: 'Shop not found.' });
    if (shopSnap.data()?.ownerId !== uid) return res.status(403).json({ error: 'Forbidden.' });

    const relayRef = db.collection('relay_shops').doc(shopId);
    const prevRelaySnap = await relayRef.get();
    const prevRelay = prevRelaySnap.exists ? prevRelaySnap.data() || {} : null;
    const resetPcKey = Boolean(req.body?.resetPcKey);
    const publicKeySpkiBase64 = resetPcKey ? '' : sanitizeStr(prevRelay?.publicKeySpkiBase64 || '', 512);

    const shopToken = `PRLY_${crypto.randomBytes(24).toString('base64url')}`;
    const updatedAtIso = new Date().toISOString();

    await Promise.all([
      relayRef.set({
        shopId,
        tokenHash: hashSessionToken(shopToken),
        publicKeySpkiBase64,
        enabled: true,
        updatedAtIso,
        updatedBy: req.user.email || SUPER_ADMIN_EMAIL,
      }),
      shopRef.set(
        {
          relayEnabled: true,
          relayUpdatedAtIso: updatedAtIso,
          updatedAt: updatedAtIso,
        },
        { merge: true },
      ),
    ]);

    await writeAudit(
      uid,
      prevRelay ? 'relay.token_rotated' : 'relay.enabled',
      shopSnap.data().name,
      prevRelay
        ? `Rotated 4G/5G relay token${resetPcKey ? ' and cleared PC key' : ''}.`
        : 'Enabled 4G/5G E2EE remote relay (waiting for Windows PC key registration).',
    );

    return res.json({
      ok: true,
      shopId,
      enabled: true,
      hasPcKey: publicKeySpkiBase64.length > 40,
      relayUrl: DEFAULT_RELAY_URL,
      customerQrUrl: `${CUSTOMER_QR_URL}?relay=${encodeURIComponent(shopId)}`,
      shopToken,
      updatedAtIso,
    });
  } catch (err) {
    console.error('enable shop relay error:', err);
    return res.status(500).json({ error: 'Could not enable 4G/5G remote relay.' });
  }
});

// Disable a shop's 4G/5G E2EE remote relay and purge any queued ciphertext envelopes
app.post('/api/v1/admin/shops/:shopId/relay/disable', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const shopId = sanitizeStr(req.params.shopId, 80);
    if (!ID_RE.test(shopId)) return res.status(400).json({ error: 'Invalid shop ID.' });

    const shopRef = db.collection('shops').doc(shopId);
    const shopSnap = await shopRef.get();
    if (!shopSnap.exists) return res.status(404).json({ error: 'Shop not found.' });
    if (shopSnap.data()?.ownerId !== uid) return res.status(403).json({ error: 'Forbidden.' });

    const updatedAtIso = new Date().toISOString();
    const relayRef = db.collection('relay_shops').doc(shopId);
    const relaySnap = await relayRef.get();

    const tasks = [
      shopRef.set(
        {
          relayEnabled: false,
          relayUpdatedAtIso: updatedAtIso,
          updatedAt: updatedAtIso,
        },
        { merge: true },
      ),
      purgeShopRelayEnvelopes(shopId),
    ];

    if (relaySnap.exists) {
      tasks.push(
        relayRef.set(
          {
            enabled: false,
            updatedAtIso,
            updatedBy: req.user.email || SUPER_ADMIN_EMAIL,
          },
          { merge: true },
        ),
      );
    }

    const [, purgedEnvelopes] = await Promise.all(tasks);
    await writeAudit(
      uid,
      'relay.disabled',
      shopSnap.data().name,
      `Disabled 4G/5G relay (${purgedEnvelopes} queued envelope(s) purged).`,
    );

    return res.json({ ok: true, shopId, enabled: false, purgedEnvelopes, updatedAtIso });
  } catch (err) {
    console.error('disable shop relay error:', err);
    return res.status(500).json({ error: 'Could not disable 4G/5G remote relay.' });
  }
});

// Delete shop
app.delete('/api/v1/admin/shops/:shopId', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const shopId = sanitizeStr(req.params.shopId, 80);
    if (!ID_RE.test(shopId)) return res.status(400).json({ error: 'Invalid shop ID.' });

    const ref = db.collection('shops').doc(shopId);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Shop not found.' });
    if (snap.data()?.ownerId !== uid) return res.status(403).json({ error: 'Forbidden.' });

    const shopName = snap.data().name;
    await ref.delete();
    await db.collection('shop_status_public').doc(shopId).delete();
    await db.collection('shop_credentials').doc(shopId).delete();
    await db.collection('shop_sync_snapshots').doc(shopId).delete();
    await db.collection('relay_shops').doc(shopId).delete();
    await purgeShopRelayEnvelopes(shopId);
    await revokeShopSessions(shopId);
    await revokeShopSyncTokens(shopId);
    await writeAudit(uid, 'shop.deleted', shopName, `Removed shop ${shopId}`);
    return res.json({ deleted: true });
  } catch (err) {
    console.error('DELETE shop error:', err);
    return res.status(500).json({ error: 'Could not delete shop.' });
  }
});

// Save admin public signing key metadata (public key ONLY — never private keys!)
app.post('/api/v1/admin/key-meta', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const keyId = sanitizeStr(req.body.keyId, 40);
    const publicKeySpkiBase64 = sanitizeStr(req.body.publicKeySpkiBase64, 512);
    if (!keyId || !publicKeySpkiBase64) {
      return res.status(400).json({ error: 'keyId and publicKeySpkiBase64 are required.' });
    }
    await db.collection('admin_meta').doc(uid).set(
      {
        ownerId: uid,
        name: sanitizeStr(req.user.name || 'Super Admin', 120),
        email: sanitizeStr(req.user.email || '', 160),
        keyId,
        publicKeySpkiBase64,
        updatedAt: new Date().toISOString(),
      },
      { merge: true },
    );
    await writeAudit(uid, 'key.registered', keyId, 'Registered public verification key metadata.');
    return res.json({ ok: true });
  } catch (err) {
    console.error('key-meta error:', err);
    return res.status(500).json({ error: 'Could not save public key metadata.' });
  }
});

// Bulk import JSON backup exported from local Super Admin Console into Cloud DB
app.post('/api/v1/admin/import-backup', requireGoogleSuperAdmin, async (req, res) => {
  try {
    const uid = req.user.uid;
    const plans = Array.isArray(req.body.plans) ? req.body.plans.slice(0, 30) : [];
    const shops = Array.isArray(req.body.shops) ? req.body.shops.slice(0, 200) : [];
    let importedPlans = 0;
    let importedShops = 0;

    for (const rawPlan of plans) {
      const code = sanitizeStr(rawPlan.code, 40).toLowerCase();
      if (!PLAN_CODE_RE.test(code)) continue;
      const id = `${uid}_${code}`;
      await db.collection('plans').doc(id).set({
        id,
        ownerId: uid,
        code,
        name: sanitizeStr(rawPlan.name || code, 80),
        priceMonthlyInr: clampInt(rawPlan.priceMonthlyInr, 0, 1_000_000, 0),
        durationDays: clampInt(rawPlan.durationDays, 1, 3650, 30),
        graceDays: clampInt(rawPlan.graceDays, 0, 90, 5),
        maxCounters: clampInt(rawPlan.maxCounters, 1, 100, 1),
        maxPrinters: clampInt(rawPlan.maxPrinters, 1, 200, 3),
        features: Array.isArray(rawPlan.features) ? rawPlan.features.map((f) => sanitizeStr(f, 40)).filter(Boolean).slice(0, 20) : [],
        description: sanitizeStr(rawPlan.description, 400),
        updatedAt: new Date().toISOString(),
      });
      importedPlans += 1;
    }

    for (const rawShop of shops) {
      const { shop, error } = normalizeShopInput(rawShop, uid);
      if (error) continue;
      const ref = db.collection('shops').doc(shop.id);
      const existing = await ref.get();
      if (existing.exists && existing.data()?.ownerId !== uid) continue;
      const prevData = existing.exists ? existing.data() : null;
      if (prevData?.loginId) shop.loginId = sanitizeStr(prevData.loginId, 120).toLowerCase();
      if (typeof prevData?.loginEnabled === 'boolean') shop.loginEnabled = prevData.loginEnabled;
      await ref.set(shop);
      await syncPublicShopStatus(shop, uid);
      importedShops += 1;
    }

    await writeAudit(uid, 'backup.imported', `${importedShops} shops`, `Imported ${importedShops} shops and ${importedPlans} plans.`);
    return res.json({ importedShops, importedPlans });
  } catch (err) {
    console.error('import-backup error:', err);
    return res.status(500).json({ error: 'Could not import backup.' });
  }
});

// Serve built Vite SPA
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`PrintSetu Admin Cloud listening at http://localhost:${port}`);
});
