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

async function resolvePlanFeatures(ownerId, planCode) {
  const docId = `${ownerId}_${planCode}`;
  const snap = await db.collection('plans').doc(docId).get();
  if (snap.exists && Array.isArray(snap.data()?.features)) {
    return snap.data().features.map((f) => sanitizeStr(f, 40)).filter(Boolean);
  }
  const fallback = DEFAULT_PLANS.find((p) => p.code === planCode);
  return fallback ? fallback.features : ['customer_qr'];
}

async function syncPublicShopStatus(shop, ownerId) {
  const features = await resolvePlanFeatures(ownerId, shop.planCode);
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

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing Authorization Bearer token.' });
  }
  const idToken = header.slice('Bearer '.length).trim();
  if (!idToken) {
    return res.status(401).json({ error: 'Empty ID token.' });
  }
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    req.user = decoded;
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired sign-in token.' });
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
  return { shop };
}

const app = express();
app.use(express.json({ limit: '1mb' }));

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

// Seed default INR plans for a newly signed-in admin if they have none yet
app.post('/api/v1/admin/plans/seed', requireAuth, async (req, res) => {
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
app.put('/api/v1/admin/plans/:code', requireAuth, async (req, res) => {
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
    await writeAudit(uid, suspended ? 'shop.suspended' : 'shop.activated', updated.name, suspended ? 'Access suspended' : 'Access restored');
    return res.json({ shop: updated });
  } catch (err) {
    console.error('suspend shop error:', err);
    return res.status(500).json({ error: 'Could not update shop suspension status.' });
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
    await writeAudit(uid, 'shop.deleted', shopName, `Removed shop ${shopId}`);
    return res.json({ deleted: true });
  } catch (err) {
    console.error('DELETE shop error:', err);
    return res.status(500).json({ error: 'Could not delete shop.' });
  }
});

// Save admin public signing key metadata (public key ONLY — never private keys!)
app.post('/api/v1/admin/key-meta', requireAuth, async (req, res) => {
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
app.post('/api/v1/admin/import-backup', requireAuth, async (req, res) => {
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
