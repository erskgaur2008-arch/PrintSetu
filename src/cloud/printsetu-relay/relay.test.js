import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createMemoryStore, createRelayServer, hashToken } from './relay.js';

function makeP256KeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKeySpkiBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  return { publicKey, privateKey, publicKeySpkiBase64 };
}

async function startTestServer(opts = {}) {
  const server = createRelayServer(opts);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function encryptWebCryptoEnvelope(shopId, envelopeId, recipientSpkiB64, plaintextBytes) {
  const recipientSpki = Buffer.from(recipientSpkiB64, 'base64');
  const recipientPub = await crypto.webcrypto.subtle.importKey(
    'spki',
    recipientSpki,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const senderEphemeral = await crypto.webcrypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const sharedBits = await crypto.webcrypto.subtle.deriveBits(
    { name: 'ECDH', public: recipientPub },
    senderEphemeral.privateKey,
    256,
  );
  const nonce = crypto.randomBytes(12);
  const nonceBase64 = nonce.toString('base64');
  const timestampMs = Date.now();
  const hkdfBase = await crypto.webcrypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const aesKey = await crypto.webcrypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: nonce,
      info: Buffer.from('printsetu-remote-v1', 'utf8'),
    },
    hkdfBase,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const aad = Buffer.from(`printsetu-remote-e2ee-v1|${envelopeId}|${shopId}|${timestampMs}|${nonceBase64}`, 'utf8');
  const sealed = new Uint8Array(
    await crypto.webcrypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 },
      aesKey,
      plaintextBytes,
    ),
  );
  const ciphertext = sealed.slice(0, sealed.length - 16);
  const tag = sealed.slice(sealed.length - 16);
  const senderSpki = new Uint8Array(await crypto.webcrypto.subtle.exportKey('spki', senderEphemeral.publicKey));

  return {
    format: 'printsetu-remote-e2ee-v1',
    envelopeId,
    shopId,
    timestampMs,
    nonceBase64,
    ephemeralSenderPublicKeySpkiBase64: Buffer.from(senderSpki).toString('base64'),
    tagBase64: Buffer.from(tag).toString('base64'),
    ciphertextBase64: Buffer.from(ciphertext).toString('base64'),
  };
}

function decryptNodeEnvelope(env, recipientPrivateKey) {
  const senderPub = crypto.createPublicKey({
    key: Buffer.from(env.ephemeralSenderPublicKeySpkiBase64, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const shared = crypto.diffieHellman({ privateKey: recipientPrivateKey, publicKey: senderPub });
  const nonce = Buffer.from(env.nonceBase64, 'base64');
  const key = Buffer.from(crypto.hkdfSync('sha256', shared, nonce, Buffer.from('printsetu-remote-v1'), 32));
  const aad = Buffer.from(`${env.format}|${env.envelopeId}|${env.shopId}|${env.timestampMs}|${env.nonceBase64}`, 'utf8');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(Buffer.from(env.tagBase64, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(env.ciphertextBase64, 'base64')),
    decipher.final(),
  ]);
}

test('zero-knowledge relay supports WebCrypto E2EE, Google auth allowlist, CORS, and ack purge', async () => {
  const shopKeys = makeP256KeyPair();
  const shopToken = `PRLY_${crypto.randomBytes(24).toString('base64url')}`;
  const { server, baseUrl } = await startTestServer({
    verifyAdminGoogleToken: async (tok) => {
      if (tok === 'good-google-token') return { email: 'erskgaur2008@gmail.com', email_verified: true };
      if (tok === 'other-user-token') return { email: 'other@example.com', email_verified: true };
      throw new Error('invalid');
    },
  });

  try {
    // Reject non-owner Google user
    const forbidden = await fetch(`${baseUrl}/api/v1/admin/shops`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer other-user-token' },
      body: JSON.stringify({ shopId: 'shop-ent1', shopToken, publicKeySpkiBase64: shopKeys.publicKeySpkiBase64 }),
    });
    assert.equal(forbidden.status, 403);

    // Reject invalid SPKI public key
    const badKey = await fetch(`${baseUrl}/api/v1/admin/shops`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good-google-token' },
      body: JSON.stringify({ shopId: 'shop-ent1', shopToken, publicKeySpkiBase64: crypto.randomBytes(91).toString('base64') }),
    });
    assert.equal(badKey.status, 400);

    // Register valid shop with Google Super Admin token
    const reg = await fetch(`${baseUrl}/api/v1/admin/shops`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good-google-token' },
      body: JSON.stringify({ shopId: 'shop-ent1', shopToken, publicKeySpkiBase64: shopKeys.publicKeySpkiBase64 }),
    });
    assert.equal(reg.status, 201);

    // List shops must never expose tokenHash
    const listRes = await fetch(`${baseUrl}/api/v1/admin/shops`, {
      headers: { Authorization: 'Bearer good-google-token' },
    });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.shops.length, 1);
    assert.equal('tokenHash' in listJson.shops[0], false);

    // Public key discovery with CORS header
    const keyRes = await fetch(`${baseUrl}/api/v1/public/shops/shop-ent1/key`, {
      headers: { Origin: 'https://erskgaur2008-arch.github.io' },
    });
    assert.equal(keyRes.status, 200);
    assert.equal(keyRes.headers.get('access-control-allow-origin'), 'https://erskgaur2008-arch.github.io');

    // Real Web Crypto E2EE roundtrip
    const secretPayload = Buffer.from(JSON.stringify({ fileName: 'resume.pdf', copies: 2 }), 'utf8');
    const valid = await encryptWebCryptoEnvelope('shop-ent1', 'env-abcdef12', shopKeys.publicKeySpkiBase64, secretPayload);

    // Reject plaintext extra fields
    const badRes = await fetch(`${baseUrl}/api/v1/public/shops/shop-ent1/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...valid, fileName: 'secret.pdf' }),
    });
    assert.equal(badRes.status, 400);

    // Submit valid encrypted envelope
    const sub = await fetch(`${baseUrl}/api/v1/public/shops/shop-ent1/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(valid),
    });
    assert.equal(sub.status, 202);

    // Duplicate is idempotent
    const dup = await fetch(`${baseUrl}/api/v1/public/shops/shop-ent1/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(valid),
    });
    assert.equal(dup.status, 200);
    assert.equal((await dup.json()).duplicate, true);

    // Reject unauthorized poll
    const unauth = await fetch(`${baseUrl}/api/v1/shop/shop-ent1/envelopes`);
    assert.equal(unauth.status, 401);

    // Authorized shop polls and decrypts exact plaintext
    const poll = await fetch(`${baseUrl}/api/v1/shop/shop-ent1/envelopes`, {
      headers: { Authorization: `Bearer ${shopToken}` },
    });
    assert.equal(poll.status, 200);
    const data = await poll.json();
    assert.equal(data.count, 1);
    const decrypted = decryptNodeEnvelope(data.envelopes[0], shopKeys.privateKey);
    assert.deepEqual(decrypted, secretPayload);

    // Ack purges envelope immediately
    const ack = await fetch(`${baseUrl}/api/v1/shop/shop-ent1/envelopes/env-abcdef12/ack`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${shopToken}` },
    });
    assert.equal(ack.status, 200);
    assert.equal((await ack.json()).deleted, true);

    // Delete shop
    const del = await fetch(`${baseUrl}/api/v1/admin/shops/shop-ent1`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer good-google-token' },
    });
    assert.equal(del.status, 200);
    const keyAfter = await fetch(`${baseUrl}/api/v1/public/shops/shop-ent1/key`);
    assert.equal(keyAfter.status, 404);
  } finally {
    server.close();
  }
});

test('relay rejects expired timestamps, wrong shopId, and oversized ciphertext', async () => {
  const shopKeys = makeP256KeyPair();
  const shopToken = `PRLY_${crypto.randomBytes(24).toString('base64url')}`;
  const { server, baseUrl } = await startTestServer({
    maxCiphertextB64Len: 200,
    initialShops: [{ shopId: 'shop-a', token: shopToken, publicKeySpkiBase64: shopKeys.publicKeySpkiBase64 }],
  });
  try {
    const valid = await encryptWebCryptoEnvelope('shop-a', 'env-stale1234', shopKeys.publicKeySpkiBase64, Buffer.from('hi'));
    const r1 = await fetch(`${baseUrl}/api/v1/public/shops/shop-a/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...valid, timestampMs: Date.now() - 3600_000 }),
    });
    assert.equal(r1.status, 400);

    const wrongShop = await encryptWebCryptoEnvelope('shop-b', 'env-wrong1234', shopKeys.publicKeySpkiBase64, Buffer.from('hi'));
    const r2 = await fetch(`${baseUrl}/api/v1/public/shops/shop-a/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(wrongShop),
    });
    assert.equal(r2.status, 400);

    const tooBig = await encryptWebCryptoEnvelope('shop-a', 'env-big123456', shopKeys.publicKeySpkiBase64, crypto.randomBytes(250));
    const r3 = await fetch(`${baseUrl}/api/v1/public/shops/shop-a/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tooBig),
    });
    assert.equal(r3.status, 413);
  } finally {
    server.close();
  }
});

test('relay allows token-authenticated PC key registration and blocks uploads until key exists', async () => {
  const shopKeys = makeP256KeyPair();
  const shopToken = `PRLY_${crypto.randomBytes(24).toString('base64url')}`;
  const store = createMemoryStore();
  await store.upsertShop({
    shopId: 'shop-oneclick',
    tokenHash: hashToken(shopToken),
    publicKeySpkiBase64: '',
    enabled: true,
    updatedAtIso: new Date().toISOString(),
    updatedBy: 'erskgaur2008@gmail.com',
  });

  const { server, baseUrl } = await startTestServer({ store });
  try {
    // Public key discovery returns 409 before PC registers its key
    const beforeKey = await fetch(`${baseUrl}/api/v1/public/shops/shop-oneclick/key`);
    assert.equal(beforeKey.status, 409);

    // Rejects envelope submission while PC key is still missing
    const prematureEnv = await encryptWebCryptoEnvelope(
      'shop-oneclick',
      'env-early1234',
      shopKeys.publicKeySpkiBase64,
      Buffer.from('early'),
    );
    const prematureRes = await fetch(`${baseUrl}/api/v1/public/shops/shop-oneclick/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(prematureEnv),
    });
    assert.equal(prematureRes.status, 409);

    // Rejects register-key without valid shop token
    const badAuth = await fetch(`${baseUrl}/api/v1/shop/shop-oneclick/register-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' },
      body: JSON.stringify({ publicKeySpkiBase64: shopKeys.publicKeySpkiBase64 }),
    });
    assert.equal(badAuth.status, 401);

    // Rejects invalid SPKI key
    const badSpki = await fetch(`${baseUrl}/api/v1/shop/shop-oneclick/register-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shopToken}` },
      body: JSON.stringify({ publicKeySpkiBase64: 'not-a-valid-key' }),
    });
    assert.equal(badSpki.status, 400);

    // Valid token + valid P-256 SPKI registers key
    const okReg = await fetch(`${baseUrl}/api/v1/shop/shop-oneclick/register-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shopToken}` },
      body: JSON.stringify({ publicKeySpkiBase64: shopKeys.publicKeySpkiBase64 }),
    });
    assert.equal(okReg.status, 200);
    const okJson = await okReg.json();
    assert.equal(okJson.ok, true);
    assert.equal(okJson.publicKeySpkiBase64, shopKeys.publicKeySpkiBase64);

    // Now public key discovery works and encrypted upload succeeds
    const afterKey = await fetch(`${baseUrl}/api/v1/public/shops/shop-oneclick/key`);
    assert.equal(afterKey.status, 200);
    assert.equal((await afterKey.json()).publicKeySpkiBase64, shopKeys.publicKeySpkiBase64);

    const sub = await fetch(`${baseUrl}/api/v1/public/shops/shop-oneclick/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(prematureEnv),
    });
    assert.equal(sub.status, 202);
  } finally {
    server.close();
  }
});
