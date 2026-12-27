import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const EXPECTED_FORMAT = 'printsetu-remote-e2ee-v1';
const SUPER_ADMIN_EMAIL = 'erskgaur2008@gmail.com';
const SHOP_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const ENVELOPE_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;
const FIRESTORE_MAX_CIPHERTEXT_B64_LEN = 850_000;
const MEMORY_MAX_CIPHERTEXT_B64_LEN = 14_000_000;

const ALLOWED_ORIGINS = new Set([
  'https://erskgaur2008-arch.github.io',
]);

export function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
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

export function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

function safeEqualHex(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function isValidP256SpkiBase64(b64) {
  if (typeof b64 !== 'string' || b64.length < 40 || b64.length > 512) return false;
  try {
    const der = Buffer.from(b64, 'base64');
    if (der.length === 0) return false;
    const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  } catch {
    return false;
  }
}

export function validateEnvelope(
  env,
  expectedShopId,
  maxClockSkewSeconds = 300,
  maxCiphertextB64Len = MEMORY_MAX_CIPHERTEXT_B64_LEN,
  nowMs = Date.now(),
) {
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    return { ok: false, status: 400, error: 'Envelope body must be a JSON object.' };
  }
  if (env.format !== EXPECTED_FORMAT) {
    return { ok: false, status: 400, error: `Unsupported envelope format (expected ${EXPECTED_FORMAT}).` };
  }
  if (!SHOP_ID_RE.test(String(env.shopId || '')) || env.shopId !== expectedShopId) {
    return { ok: false, status: 400, error: 'Envelope shopId does not match target route.' };
  }
  if (!ENVELOPE_ID_RE.test(String(env.envelopeId || ''))) {
    return { ok: false, status: 400, error: 'Invalid envelopeId format.' };
  }
  const ts = Number(env.timestampMs);
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > Math.max(30, maxClockSkewSeconds) * 1000) {
    return { ok: false, status: 400, error: 'Envelope timestamp is outside the permitted clock-skew window.' };
  }
  for (const field of ['nonceBase64', 'ephemeralSenderPublicKeySpkiBase64', 'tagBase64', 'ciphertextBase64']) {
    if (typeof env[field] !== 'string' || env[field].length === 0) {
      return { ok: false, status: 400, error: `Missing required encrypted field '${field}'.` };
    }
  }
  if (!isValidP256SpkiBase64(env.ephemeralSenderPublicKeySpkiBase64)) {
    return { ok: false, status: 400, error: 'ephemeralSenderPublicKeySpkiBase64 must be a valid ECDH P-256 SPKI key.' };
  }
  if (Buffer.from(env.nonceBase64, 'base64').length !== 12) {
    return { ok: false, status: 400, error: 'nonceBase64 must decode to 12 bytes.' };
  }
  if (Buffer.from(env.tagBase64, 'base64').length !== 16) {
    return { ok: false, status: 400, error: 'tagBase64 must decode to 16 bytes.' };
  }
  if (env.ciphertextBase64.length > maxCiphertextB64Len) {
    return {
      ok: false,
      status: 413,
      error: `Encrypted envelope exceeds relay size limit (${Math.floor((maxCiphertextB64Len * 3) / 4 / 1024)} KB raw max). Compress the file or use shop Wi-Fi.`,
    };
  }
  const allowed = new Set([
    'format',
    'envelopeId',
    'shopId',
    'timestampMs',
    'nonceBase64',
    'ephemeralSenderPublicKeySpkiBase64',
    'tagBase64',
    'ciphertextBase64',
  ]);
  for (const key of Object.keys(env)) {
    if (!allowed.has(key)) {
      return { ok: false, status: 400, error: `Unexpected property '${key}' rejected (ciphertext-only relay).` };
    }
  }
  return { ok: true };
}

export function createMemoryStore(initialShops = []) {
  const shops = new Map();
  const envelopes = new Map();

  for (const s of initialShops) {
    if (s?.shopId && s?.token && s?.publicKeySpkiBase64) {
      shops.set(s.shopId, {
        shopId: s.shopId,
        tokenHash: hashToken(s.token),
        publicKeySpkiBase64: String(s.publicKeySpkiBase64),
        enabled: s.enabled !== false,
        updatedAtIso: new Date().toISOString(),
        updatedBy: 'env',
      });
    }
  }

  const keyFor = (shopId, envelopeId) => `${shopId}__${envelopeId}`;

  return {
    kind: 'memory',
    async countShops() {
      return shops.size;
    },
    async listShops() {
      return Array.from(shops.values()).map(({ tokenHash: _omit, ...pub }) => pub);
    },
    async getShop(shopId) {
      return shops.get(shopId) || null;
    },
    async upsertShop(record) {
      shops.set(record.shopId, { ...record });
    },
    async deleteShop(shopId) {
      const existed = shops.delete(shopId);
      for (const [k, item] of envelopes) {
        if (item.shopId === shopId) envelopes.delete(k);
      }
      return existed;
    },
    async purgeExpired(shopId, nowMs = Date.now()) {
      for (const [k, item] of envelopes) {
        if (item.shopId === shopId && item.expiresAtMs <= nowMs) {
          envelopes.delete(k);
        }
      }
    },
    async countEnvelopes(shopId, nowMs = Date.now()) {
      await this.purgeExpired(shopId, nowMs);
      let count = 0;
      for (const item of envelopes.values()) {
        if (item.shopId === shopId) count += 1;
      }
      return count;
    },
    async hasEnvelope(shopId, envelopeId, nowMs = Date.now()) {
      const k = keyFor(shopId, envelopeId);
      const existing = envelopes.get(k);
      if (!existing) return false;
      if (existing.expiresAtMs <= nowMs) {
        envelopes.delete(k);
        return false;
      }
      return true;
    },
    async putEnvelope(shopId, envelopeId, envelope, expiresAtMs) {
      envelopes.set(keyFor(shopId, envelopeId), {
        shopId,
        envelopeId,
        envelope,
        expiresAtMs,
        createdAtMs: Date.now(),
      });
    },
    async listEnvelopes(shopId, nowMs = Date.now()) {
      await this.purgeExpired(shopId, nowMs);
      const result = [];
      for (const item of envelopes.values()) {
        if (item.shopId === shopId) result.push(item.envelope);
      }
      return result;
    },
    async deleteEnvelope(shopId, envelopeId) {
      return envelopes.delete(keyFor(shopId, envelopeId));
    },
  };
}

export function createFirestoreStore(db) {
  const shopsCol = db.collection('relay_shops');
  const envelopesCol = db.collection('relay_envelopes');
  const docIdFor = (shopId, envelopeId) => `${shopId}__${envelopeId}`;

  return {
    kind: 'firestore',
    async countShops() {
      const snap = await shopsCol.count().get();
      return snap.data().count;
    },
    async listShops() {
      const snap = await shopsCol.get();
      return snap.docs.map((doc) => {
        const d = doc.data();
        return {
          shopId: d.shopId || doc.id,
          publicKeySpkiBase64: d.publicKeySpkiBase64 || '',
          enabled: d.enabled !== false,
          updatedAtIso: d.updatedAtIso || null,
          updatedBy: d.updatedBy || null,
        };
      });
    },
    async getShop(shopId) {
      const snap = await shopsCol.doc(shopId).get();
      return snap.exists ? snap.data() : null;
    },
    async upsertShop(record) {
      await shopsCol.doc(record.shopId).set({
        shopId: record.shopId,
        tokenHash: record.tokenHash,
        publicKeySpkiBase64: record.publicKeySpkiBase64,
        enabled: record.enabled !== false,
        updatedAtIso: record.updatedAtIso,
        updatedBy: record.updatedBy || null,
      });
    },
    async deleteShop(shopId) {
      const ref = shopsCol.doc(shopId);
      const snap = await ref.get();
      if (!snap.exists) return false;
      const envSnap = await envelopesCol.where('shopId', '==', shopId).get();
      const batch = db.batch();
      batch.delete(ref);
      for (const doc of envSnap.docs) batch.delete(doc.ref);
      await batch.commit();
      return true;
    },
    async purgeExpired(shopId, nowMs = Date.now()) {
      const snap = await envelopesCol.where('shopId', '==', shopId).get();
      const expired = snap.docs.filter((doc) => (doc.data().expiresAtMs || 0) <= nowMs);
      if (expired.length === 0) return;
      const batch = db.batch();
      for (const doc of expired) batch.delete(doc.ref);
      await batch.commit();
    },
    async countEnvelopes(shopId, nowMs = Date.now()) {
      const snap = await envelopesCol.where('shopId', '==', shopId).get();
      const expired = [];
      let live = 0;
      for (const doc of snap.docs) {
        if ((doc.data().expiresAtMs || 0) <= nowMs) expired.push(doc.ref);
        else live += 1;
      }
      if (expired.length > 0) {
        const batch = db.batch();
        for (const ref of expired) batch.delete(ref);
        await batch.commit();
      }
      return live;
    },
    async hasEnvelope(shopId, envelopeId, nowMs = Date.now()) {
      const ref = envelopesCol.doc(docIdFor(shopId, envelopeId));
      const snap = await ref.get();
      if (!snap.exists) return false;
      if ((snap.data().expiresAtMs || 0) <= nowMs) {
        await ref.delete();
        return false;
      }
      return true;
    },
    async putEnvelope(shopId, envelopeId, envelope, expiresAtMs) {
      await envelopesCol.doc(docIdFor(shopId, envelopeId)).set({
        shopId,
        envelopeId,
        envelope,
        expiresAtMs,
        createdAtMs: Date.now(),
      });
    },
    async listEnvelopes(shopId, nowMs = Date.now()) {
      const snap = await envelopesCol.where('shopId', '==', shopId).get();
      const expired = [];
      const result = [];
      for (const doc of snap.docs) {
        const data = doc.data();
        if ((data.expiresAtMs || 0) <= nowMs) expired.push(doc.ref);
        else if (data.envelope) result.push(data.envelope);
      }
      if (expired.length > 0) {
        const batch = db.batch();
        for (const ref of expired) batch.delete(ref);
        await batch.commit();
      }
      return result;
    },
    async deleteEnvelope(shopId, envelopeId) {
      const ref = envelopesCol.doc(docIdFor(shopId, envelopeId));
      const snap = await ref.get();
      if (!snap.exists) return false;
      await ref.delete();
      return true;
    },
  };
}

/**
 * Creates a zero-knowledge, ciphertext-only relay HTTP server matching ADR 0011
 * and RemoteEnvelopeCrypto.cs. Uses Firestore in Cloud Run (persistent across
 * scale-to-zero, zero static secrets via Google ID token auth) or in-memory
 * storage for local unit tests.
 */
export function createRelayServer(options = {}) {
  const store = options.store || createMemoryStore(options.initialShops || []);
  const maxPerShop = Number(options.maxEnvelopesPerShop) || 25;
  const ttlMs = Number(options.envelopeTtlMs) || 10 * 60 * 1000;
  const maxCiphertextB64Len =
    Number(options.maxCiphertextB64Len) ||
    (store.kind === 'firestore' ? FIRESTORE_MAX_CIPHERTEXT_B64_LEN : MEMORY_MAX_CIPHERTEXT_B64_LEN);
  const maxBodyBytes = Number(options.maxBodyBytes) || Math.max(maxCiphertextB64Len + 32_768, 1_048_576);
  const maxSubmitPerWindow = Number(options.maxSubmitPerIpPer15m) || 60;
  const adminTokenHash = options.adminToken ? hashToken(options.adminToken) : null;
  const verifyAdminGoogleToken = typeof options.verifyAdminGoogleToken === 'function'
    ? options.verifyAdminGoogleToken
    : null;
  const superAdminEmail = String(options.superAdminEmail || SUPER_ADMIN_EMAIL).trim().toLowerCase();

  const ipBuckets = new Map();

  function checkIpLimit(ip) {
    const now = Date.now();
    if (ipBuckets.size > 1000) {
      for (const [k, v] of ipBuckets) {
        if (v.resetAtMs <= now) ipBuckets.delete(k);
      }
    }
    const bucket = ipBuckets.get(ip);
    if (!bucket || bucket.resetAtMs <= now) {
      ipBuckets.set(ip, { count: 1, resetAtMs: now + 15 * 60 * 1000 });
      return true;
    }
    if (bucket.count >= maxSubmitPerWindow) return false;
    bucket.count += 1;
    return true;
  }

  function applyCors(req, res) {
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Max-Age', '600');
    }
  }

  function sendJson(req, res, status, obj) {
    applyCors(req, res);
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBodyBytes) {
          req.destroy();
          reject(Object.assign(new Error('Payload too large.'), { status: 413 }));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve(text ? JSON.parse(text) : {});
        } catch {
          reject(Object.assign(new Error('Invalid JSON payload.'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  function extractBearer(req) {
    const h = String(req.headers.authorization || '');
    return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  }

  async function requireAdmin(req) {
    const token = extractBearer(req);
    if (!token) {
      return { ok: false, status: 401, error: 'Missing Authorization Bearer token.' };
    }
    if (adminTokenHash && safeEqualHex(hashToken(token), adminTokenHash)) {
      return { ok: true, actor: 'admin-token' };
    }
    if (verifyAdminGoogleToken) {
      try {
        const decoded = await verifyAdminGoogleToken(token);
        const email = String(decoded?.email || '').trim().toLowerCase();
        if (email !== superAdminEmail || decoded?.email_verified !== true) {
          return { ok: false, status: 403, error: `Access restricted to ${superAdminEmail}.` };
        }
        return { ok: true, actor: email };
      } catch {
        return { ok: false, status: 401, error: 'Invalid or expired Google ID token.' };
      }
    }
    return { ok: false, status: 401, error: 'Unauthorized relay admin token.' };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const method = req.method || 'GET';

      if (method === 'OPTIONS') {
        applyCors(req, res);
        res.writeHead(204);
        res.end();
        return;
      }

      if (method === 'GET' && url.pathname === '/api/health') {
        const registeredShops = await store.countShops();
        return sendJson(req, res, 200, {
          status: 'ok',
          service: 'printsetu-relay',
          mode: 'ciphertext-only-e2ee',
          storage: store.kind,
          adminAuth: verifyAdminGoogleToken ? 'google-super-admin' : adminTokenHash ? 'bearer-token' : 'disabled',
          maxCiphertextBytes: Math.floor((maxCiphertextB64Len * 3) / 4),
          registeredShops,
        });
      }

      // Admin: list registered shops (never exposes tokenHash)
      if (method === 'GET' && url.pathname === '/api/v1/admin/shops') {
        const auth = await requireAdmin(req);
        if (!auth.ok) return sendJson(req, res, auth.status, { error: auth.error });
        const shops = await store.listShops();
        return sendJson(req, res, 200, { shops });
      }

      // Admin: register/update shop relay public key & hashed token
      if (method === 'POST' && url.pathname === '/api/v1/admin/shops') {
        const auth = await requireAdmin(req);
        if (!auth.ok) return sendJson(req, res, auth.status, { error: auth.error });
        const body = await readJson(req);
        const shopId = String(body.shopId || '').trim();
        const shopToken = String(body.shopToken || '').trim();
        const pubKey = String(body.publicKeySpkiBase64 || '').trim();
        if (!SHOP_ID_RE.test(shopId) || shopToken.length < 24) {
          return sendJson(req, res, 400, { error: 'Provide valid shopId (3-80 chars) and shopToken (>=24 chars).' });
        }
        if (!isValidP256SpkiBase64(pubKey)) {
          return sendJson(req, res, 400, { error: 'publicKeySpkiBase64 must be a valid base64-encoded ECDH P-256 SPKI public key.' });
        }
        const enabled = body.enabled !== false;
        const updatedAtIso = new Date().toISOString();
        await store.upsertShop({
          shopId,
          tokenHash: hashToken(shopToken),
          publicKeySpkiBase64: pubKey,
          enabled,
          updatedAtIso,
          updatedBy: auth.actor,
        });
        return sendJson(req, res, 201, { ok: true, shopId, enabled, updatedAtIso });
      }

      // Admin: delete shop registration & purge queued envelopes
      const deleteShopMatch = url.pathname.match(/^\/api\/v1\/admin\/shops\/([a-zA-Z0-9_-]+)$/);
      if (method === 'DELETE' && deleteShopMatch) {
        const auth = await requireAdmin(req);
        if (!auth.ok) return sendJson(req, res, auth.status, { error: auth.error });
        const deleted = await store.deleteShop(deleteShopMatch[1]);
        if (!deleted) return sendJson(req, res, 404, { error: 'Shop relay not found.' });
        return sendJson(req, res, 200, { ok: true, deleted: true, shopId: deleteShopMatch[1] });
      }

      // Public non-secret public-key discovery for customer browser encryption
      const keyMatch = url.pathname.match(/^\/api\/v1\/public\/shops\/([a-zA-Z0-9_-]+)\/key$/);
      if (method === 'GET' && keyMatch) {
        const shop = await store.getShop(keyMatch[1]);
        if (!shop || !shop.enabled) {
          return sendJson(req, res, 404, { error: 'Remote relay is not enabled for this shop.' });
        }
        if (!isValidP256SpkiBase64(shop.publicKeySpkiBase64)) {
          return sendJson(req, res, 409, {
            error: 'Remote relay is enabled, waiting for the shop Windows PC to register its encryption key.',
          });
        }
        return sendJson(req, res, 200, {
          shopId: keyMatch[1],
          format: EXPECTED_FORMAT,
          publicKeySpkiBase64: shop.publicKeySpkiBase64,
          maxCiphertextBytes: Math.floor((maxCiphertextB64Len * 3) / 4),
        });
      }

      // Customer submits encrypted ciphertext envelope over 4G/5G
      const submitMatch = url.pathname.match(/^\/api\/v1\/public\/shops\/([a-zA-Z0-9_-]+)\/envelopes$/);
      if (method === 'POST' && submitMatch) {
        const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
        const ip = forwarded || req.socket.remoteAddress || 'unknown';
        if (!checkIpLimit(ip)) {
          return sendJson(req, res, 429, { error: 'Too many remote uploads. Try again shortly.' });
        }
        const shopId = submitMatch[1];
        const shop = await store.getShop(shopId);
        if (!shop || !shop.enabled) {
          return sendJson(req, res, 404, { error: 'Remote relay is not enabled for this shop.' });
        }
        if (!isValidP256SpkiBase64(shop.publicKeySpkiBase64)) {
          return sendJson(req, res, 409, {
            error: 'Remote relay is waiting for the shop Windows PC to register its encryption key.',
          });
        }
        const currentCount = await store.countEnvelopes(shopId);
        if (currentCount >= maxPerShop) {
          return sendJson(req, res, 429, { error: 'Shop remote queue is temporarily full. Try again shortly.' });
        }
        const body = await readJson(req);
        const check = validateEnvelope(body, shopId, 300, maxCiphertextB64Len);
        if (!check.ok) {
          return sendJson(req, res, check.status, { error: check.error });
        }
        if (await store.hasEnvelope(shopId, body.envelopeId)) {
          return sendJson(req, res, 200, { ok: true, duplicate: true, envelopeId: body.envelopeId });
        }
        const expiresAtMs = Date.now() + ttlMs;
        await store.putEnvelope(shopId, body.envelopeId, body, expiresAtMs);
        return sendJson(req, res, 202, {
          ok: true,
          duplicate: false,
          envelopeId: body.envelopeId,
          expiresAtIso: new Date(expiresAtMs).toISOString(),
        });
      }

      // Windows PrintSetu.LocalService polls encrypted envelopes (outbound HTTPS only!)
      const pollMatch = url.pathname.match(/^\/api\/v1\/shop\/([a-zA-Z0-9_-]+)\/envelopes$/);
      if (method === 'GET' && pollMatch) {
        const shopId = pollMatch[1];
        const shop = await store.getShop(shopId);
        if (!shop || !shop.enabled) return sendJson(req, res, 404, { error: 'Shop relay not found or disabled.' });
        const token = extractBearer(req);
        if (!token || !safeEqualHex(hashToken(token), shop.tokenHash)) {
          return sendJson(req, res, 401, { error: 'Unauthorized shop relay token.' });
        }
        const envelopes = await store.listEnvelopes(shopId);
        return sendJson(req, res, 200, { shopId, count: envelopes.length, envelopes });
      }

      // Windows PrintSetu.LocalService acknowledges & immediately purges ciphertext
      const ackMatch = url.pathname.match(/^\/api\/v1\/shop\/([a-zA-Z0-9_-]+)\/envelopes\/([a-zA-Z0-9_-]+)\/ack$/);
      if (method === 'POST' && ackMatch) {
        const [, shopId, envelopeId] = ackMatch;
        const shop = await store.getShop(shopId);
        if (!shop || !shop.enabled) return sendJson(req, res, 404, { error: 'Shop relay not found or disabled.' });
        const token = extractBearer(req);
        if (!token || !safeEqualHex(hashToken(token), shop.tokenHash)) {
          return sendJson(req, res, 401, { error: 'Unauthorized shop relay token.' });
        }
        const deleted = await store.deleteEnvelope(shopId, envelopeId);
        return sendJson(req, res, 200, { ok: true, deleted, envelopeId });
      }

      // Windows PrintSetu.LocalService registers/rotates its own ECDH P-256 public key (token-authenticated)
      const registerKeyMatch = url.pathname.match(/^\/api\/v1\/shop\/([a-zA-Z0-9_-]+)\/register-key$/);
      if (method === 'POST' && registerKeyMatch) {
        const shopId = registerKeyMatch[1];
        const shop = await store.getShop(shopId);
        if (!shop || !shop.enabled) {
          return sendJson(req, res, 404, { error: 'Shop relay not found or disabled.' });
        }
        const token = extractBearer(req);
        if (!token || !safeEqualHex(hashToken(token), shop.tokenHash)) {
          return sendJson(req, res, 401, { error: 'Unauthorized shop relay token.' });
        }
        const body = await readJson(req);
        const pubKey = String(body.publicKeySpkiBase64 || '').trim();
        if (!isValidP256SpkiBase64(pubKey)) {
          return sendJson(req, res, 400, {
            error: 'publicKeySpkiBase64 must be a valid base64-encoded ECDH P-256 SPKI public key.',
          });
        }
        const updatedAtIso = new Date().toISOString();
        await store.upsertShop({
          shopId: shop.shopId || shopId,
          tokenHash: shop.tokenHash,
          publicKeySpkiBase64: pubKey,
          enabled: true,
          updatedAtIso,
          updatedBy: 'shop-pc',
        });
        return sendJson(req, res, 200, {
          ok: true,
          shopId,
          publicKeySpkiBase64: pubKey,
          updatedAtIso,
        });
      }

      return sendJson(req, res, 404, { error: 'Not found.' });
    } catch (err) {
      const status = err?.status || 500;
      if (status === 500) {
        console.error('printsetu-relay internal error:', err?.message || err);
      }
      return sendJson(req, res, status, { error: status === 500 ? 'Internal relay error.' : err.message });
    }
  });

  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8090;
  const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '';
  const databaseId = process.env.FIRESTORE_DATABASE_ID || 'printsetu-admin-db';
  const useFirestore = Boolean(process.env.K_SERVICE || process.env.FIRESTORE_PROJECT_ID || process.env.USE_FIRESTORE === 'true');

  let store;
  let verifyAdminGoogleToken;

  if (useFirestore && projectId) {
    const { initializeApp, getApps } = await import('firebase-admin/app');
    const { getAuth } = await import('firebase-admin/auth');
    const { getFirestore } = await import('firebase-admin/firestore');
    const app = getApps().length > 0 ? getApps()[0] : initializeApp({ projectId });
    const db = getFirestore(app, databaseId);
    const auth = getAuth(app);
    store = createFirestoreStore(db);
    verifyAdminGoogleToken = (idToken) => auth.verifyIdToken(idToken);
    console.log(`printsetu-relay configured with Firestore (${projectId}/${databaseId}) & Google Super Admin Auth`);
  }

  const server = createRelayServer({
    store,
    adminToken: process.env.RELAY_ADMIN_TOKEN || '',
    verifyAdminGoogleToken,
  });

  server.listen(port, host, () => {
    console.log(`PrintSetu zero-knowledge relay listening at http://${host}:${port} (storage=${store?.kind || 'memory'})`);
  });
}
