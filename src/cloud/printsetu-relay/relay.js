import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const EXPECTED_FORMAT = 'printsetu-remote-e2ee-v1';
const SHOP_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const ENVELOPE_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;

export function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

export function validateEnvelope(env, expectedShopId, maxClockSkewSeconds = 300, maxCiphertextB64Len = 14_000_000, nowMs = Date.now()) {
  if (!env || typeof env !== 'object') return { ok: false, status: 400, error: 'Envelope body must be a JSON object.' };
  if (env.format !== EXPECTED_FORMAT) return { ok: false, status: 400, error: `Unsupported envelope format (expected ${EXPECTED_FORMAT}).` };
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
  if (env.ciphertextBase64.length > maxCiphertextB64Len) {
    return { ok: false, status: 413, error: 'Encrypted envelope exceeds relay size limit.' };
  }
  // Never accept plaintext hints or extra unexpected properties.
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

/**
 * Creates a zero-knowledge, ciphertext-only relay HTTP server matching ADR 0011
 * and RemoteEnvelopeCrypto.cs. Stores encrypted envelopes strictly in memory
 * with short TTL, per-shop quota caps, and explicit acknowledgement deletion.
 */
export function createRelayServer(options = {}) {
  const maxPerShop = Number(options.maxEnvelopesPerShop) || 25;
  const ttlMs = Number(options.envelopeTtlMs) || 10 * 60 * 1000;
  const maxBodyBytes = Number(options.maxBodyBytes) || 12 * 1024 * 1024;
  const maxSubmitPerWindow = Number(options.maxSubmitPerIpPer15m) || 60;
  const adminTokenHash = options.adminToken ? hashToken(options.adminToken) : null;

  // Map<shopId, { tokenHash, publicKeySpkiBase64, enabled, queue: Map<envelopeId, { envelope, expiresAtMs }> }>
  const shops = new Map();
  // Seed optional pre-configured Enterprise shops (env var or tests)
  if (Array.isArray(options.initialShops)) {
    for (const s of options.initialShops) {
      if (s?.shopId && s?.token && s?.publicKeySpkiBase64) {
        shops.set(s.shopId, {
          tokenHash: hashToken(s.token),
          publicKeySpkiBase64: String(s.publicKeySpkiBase64),
          enabled: s.enabled !== false,
          queue: new Map(),
        });
      }
    }
  }

  const ipBuckets = new Map();

  function checkIpLimit(ip) {
    const now = Date.now();
    const bucket = ipBuckets.get(ip);
    if (!bucket || bucket.resetAtMs <= now) {
      ipBuckets.set(ip, { count: 1, resetAtMs: now + 15 * 60 * 1000 });
      return true;
    }
    if (bucket.count >= maxSubmitPerWindow) return false;
    bucket.count += 1;
    return true;
  }

  function purgeExpired(shopEntry, nowMs = Date.now()) {
    for (const [id, item] of shopEntry.queue) {
      if (item.expiresAtMs <= nowMs) shopEntry.queue.delete(id);
    }
  }

  function safeEqualHex(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  }

  function sendJson(res, status, obj) {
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

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const method = req.method || 'GET';

      if (method === 'GET' && url.pathname === '/api/health') {
        return sendJson(res, 200, {
          status: 'ok',
          service: 'printsetu-relay',
          mode: 'ciphertext-only-e2ee',
          registeredShops: shops.size,
        });
      }

      // Admin shop registration (requires RELAY_ADMIN_TOKEN)
      if (method === 'POST' && url.pathname === '/api/v1/admin/shops') {
        if (!adminTokenHash || !safeEqualHex(hashToken(extractBearer(req)), adminTokenHash)) {
          return sendJson(res, 401, { error: 'Unauthorized relay admin token.' });
        }
        const body = await readJson(req);
        const shopId = String(body.shopId || '').trim();
        const shopToken = String(body.shopToken || '').trim();
        const pubKey = String(body.publicKeySpkiBase64 || '').trim();
        if (!SHOP_ID_RE.test(shopId) || shopToken.length < 24 || pubKey.length < 40) {
          return sendJson(res, 400, { error: 'Provide valid shopId, shopToken (>=24 chars), and publicKeySpkiBase64.' });
        }
        shops.set(shopId, {
          tokenHash: hashToken(shopToken),
          publicKeySpkiBase64: pubKey,
          enabled: body.enabled !== false,
          queue: new Map(),
        });
        return sendJson(res, 201, { ok: true, shopId, enabled: body.enabled !== false });
      }

      // Public non-secret public-key discovery for customer browser encryption
      const keyMatch = url.pathname.match(/^\/api\/v1\/public\/shops\/([a-zA-Z0-9_-]+)\/key$/);
      if (method === 'GET' && keyMatch) {
        const shop = shops.get(keyMatch[1]);
        if (!shop || !shop.enabled) return sendJson(res, 404, { error: 'Remote relay is not enabled for this shop.' });
        return sendJson(res, 200, {
          shopId: keyMatch[1],
          format: EXPECTED_FORMAT,
          publicKeySpkiBase64: shop.publicKeySpkiBase64,
        });
      }

      // Customer submits encrypted ciphertext envelope over 4G/5G
      const submitMatch = url.pathname.match(/^\/api\/v1\/public\/shops\/([a-zA-Z0-9_-]+)\/envelopes$/);
      if (method === 'POST' && submitMatch) {
        const ip = req.socket.remoteAddress || 'unknown';
        if (!checkIpLimit(ip)) {
          return sendJson(res, 429, { error: 'Too many remote uploads. Try again shortly.' });
        }
        const shopId = submitMatch[1];
        const shop = shops.get(shopId);
        if (!shop || !shop.enabled) {
          return sendJson(res, 404, { error: 'Remote relay is not enabled for this shop.' });
        }
        purgeExpired(shop);
        if (shop.queue.size >= maxPerShop) {
          return sendJson(res, 429, { error: 'Shop remote queue is temporarily full. Try again shortly.' });
        }
        const body = await readJson(req);
        const check = validateEnvelope(body, shopId);
        if (!check.ok) {
          return sendJson(res, check.status, { error: check.error });
        }
        if (shop.queue.has(body.envelopeId)) {
          return sendJson(res, 200, { ok: true, duplicate: true, envelopeId: body.envelopeId });
        }
        const expiresAtMs = Date.now() + ttlMs;
        shop.queue.set(body.envelopeId, { envelope: body, expiresAtMs });
        return sendJson(res, 202, {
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
        const shop = shops.get(shopId);
        if (!shop || !shop.enabled) return sendJson(res, 404, { error: 'Shop relay not found or disabled.' });
        const token = extractBearer(req);
        if (!token || !safeEqualHex(hashToken(token), shop.tokenHash)) {
          return sendJson(res, 401, { error: 'Unauthorized shop relay token.' });
        }
        purgeExpired(shop);
        const envelopes = Array.from(shop.queue.values()).map((entry) => entry.envelope);
        return sendJson(res, 200, { shopId, count: envelopes.length, envelopes });
      }

      // Windows PrintSetu.LocalService acknowledges & immediately purges ciphertext from relay RAM
      const ackMatch = url.pathname.match(/^\/api\/v1\/shop\/([a-zA-Z0-9_-]+)\/envelopes\/([a-zA-Z0-9_-]+)\/ack$/);
      if (method === 'POST' && ackMatch) {
        const [, shopId, envelopeId] = ackMatch;
        const shop = shops.get(shopId);
        if (!shop || !shop.enabled) return sendJson(res, 404, { error: 'Shop relay not found or disabled.' });
        const token = extractBearer(req);
        if (!token || !safeEqualHex(hashToken(token), shop.tokenHash)) {
          return sendJson(res, 401, { error: 'Unauthorized shop relay token.' });
        }
        const deleted = shop.queue.delete(envelopeId);
        return sendJson(res, 200, { ok: true, deleted, envelopeId });
      }

      return sendJson(res, 404, { error: 'Not found.' });
    } catch (err) {
      const status = err?.status || 500;
      return sendJson(res, status, { error: status === 500 ? 'Internal relay error.' : err.message });
    }
  });

  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8090;
  const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
  const server = createRelayServer({
    adminToken: process.env.RELAY_ADMIN_TOKEN || '',
  });
  server.listen(port, host, () => {
    console.log(`PrintSetu zero-knowledge relay listening at http://${host}:${port}`);
  });
}
