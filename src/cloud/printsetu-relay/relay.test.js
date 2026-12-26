import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRelayServer } from './relay.js';

async function startTestServer(opts = {}) {
  const server = createRelayServer(opts);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

function makeEnvelope(shopId, envelopeId, overrides = {}) {
  return {
    format: 'printsetu-remote-e2ee-v1',
    envelopeId,
    shopId,
    timestampMs: Date.now(),
    nonceBase64: crypto.randomBytes(12).toString('base64'),
    ephemeralSenderPublicKeySpkiBase64: crypto.randomBytes(91).toString('base64'),
    tagBase64: crypto.randomBytes(16).toString('base64'),
    ciphertextBase64: crypto.randomBytes(64).toString('base64'),
    ...overrides,
  };
}

test('zero-knowledge relay forwards ciphertext once, enforces auth, and purges on ack', async () => {
  const shopToken = `PRLY_${crypto.randomBytes(24).toString('base64url')}`;
  const adminToken = `ADM_${crypto.randomBytes(24).toString('base64url')}`;
  const { server, baseUrl } = await startTestServer({ adminToken });

  try {
    // 1. Register Enterprise shop via admin token
    const reg = await fetch(`${baseUrl}/api/v1/admin/shops`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        shopId: 'shop-ent1',
        shopToken,
        publicKeySpkiBase64: crypto.randomBytes(91).toString('base64'),
      }),
    });
    assert.equal(reg.status, 201);

    // 2. Reject plaintext / unexpected fields
    const badEnv = makeEnvelope('shop-ent1', 'env-12345678', { fileName: 'secret.pdf' });
    const badRes = await fetch(`${baseUrl}/api/v1/public/shops/shop-ent1/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(badEnv),
    });
    assert.equal(badRes.status, 400);

    // 3. Submit valid encrypted envelope
    const valid = makeEnvelope('shop-ent1', 'env-abcdef12');
    const sub = await fetch(`${baseUrl}/api/v1/public/shops/shop-ent1/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(valid),
    });
    assert.equal(sub.status, 202);

    // 4. Duplicate submission is idempotent
    const dup = await fetch(`${baseUrl}/api/v1/public/shops/shop-ent1/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(valid),
    });
    assert.equal(dup.status, 200);
    assert.equal((await dup.json()).duplicate, true);

    // 5. Reject unauthorized shop poll
    const unauth = await fetch(`${baseUrl}/api/v1/shop/shop-ent1/envelopes`);
    assert.equal(unauth.status, 401);

    // 6. Authorized shop polls exact ciphertext
    const poll = await fetch(`${baseUrl}/api/v1/shop/shop-ent1/envelopes`, {
      headers: { Authorization: `Bearer ${shopToken}` },
    });
    assert.equal(poll.status, 200);
    const data = await poll.json();
    assert.equal(data.count, 1);
    assert.equal(data.envelopes[0].ciphertextBase64, valid.ciphertextBase64);

    // 7. Ack purges envelope immediately
    const ack = await fetch(`${baseUrl}/api/v1/shop/shop-ent1/envelopes/env-abcdef12/ack`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${shopToken}` },
    });
    assert.equal(ack.status, 200);
    assert.equal((await ack.json()).deleted, true);

    const pollAfter = await fetch(`${baseUrl}/api/v1/shop/shop-ent1/envelopes`, {
      headers: { Authorization: `Bearer ${shopToken}` },
    });
    assert.equal((await pollAfter.json()).count, 0);
  } finally {
    server.close();
  }
});

test('relay rejects expired timestamps and wrong shopId', async () => {
  const shopToken = `PRLY_${crypto.randomBytes(24).toString('base64url')}`;
  const { server, baseUrl } = await startTestServer({
    initialShops: [{ shopId: 'shop-a', token: shopToken, publicKeySpkiBase64: crypto.randomBytes(91).toString('base64') }],
  });
  try {
    const stale = makeEnvelope('shop-a', 'env-stale1234', { timestampMs: Date.now() - 3600_000 });
    const r1 = await fetch(`${baseUrl}/api/v1/public/shops/shop-a/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stale),
    });
    assert.equal(r1.status, 400);

    const wrongShop = makeEnvelope('shop-b', 'env-wrong1234');
    const r2 = await fetch(`${baseUrl}/api/v1/public/shops/shop-a/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(wrongShop),
    });
    assert.equal(r2.status, 400);
  } finally {
    server.close();
  }
});
