# PrintSetu Zero-Knowledge 4G/5G Remote Relay

Implements the outbound-only encrypted envelope relay defined in [ADR 0011](../../../docs/decisions/0011-remote-relay-architecture-and-security-review.md) and `RemoteEnvelopeCrypto.cs`.

## Live Deployment (Free Starter Tier)
- **URL:** `https://printsetu-relay-556215778605.asia-east1.run.app`
- **Storage:** Firestore (`printsetu-admin-db`) server-only collections:
  - `/relay_shops/{shopId}` — `{ shopId, tokenHash, publicKeySpkiBase64, enabled, updatedAtIso, updatedBy }`
  - `/relay_envelopes/{shopId}__{envelopeId}` — ciphertext-only envelopes (10-min TTL, deleted immediately on `ack`)
- **Admin Auth:** Verified Google ID token restricted strictly to `erskgaur2008@gmail.com` (**zero static secret env vars**). `RELAY_ADMIN_TOKEN` is still supported optionally for local dev/unit tests.

## Security Properties
- **Ciphertext-only (zero-knowledge):** Rejects unexpected/plaintext fields and invalid EC P-256 SPKI keys; only accepts `printsetu-remote-e2ee-v1` envelopes encrypted with ephemeral `ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`.
- **Firestore size cap:** Enforces `850,000` base64 chars (~637 KB raw encrypted payload) so documents stay safely under Firestore's 1 MiB limit.
- **Outbound shop polling:** Windows print servers poll over HTTPS with `Bearer PRLY_...` tokens (stored only as SHA-256 `tokenHash`) and never open inbound firewall ports.
- **CORS allowlist:** `https://erskgaur2008-arch.github.io` and `localhost`/`127.0.0.1` only.
- **Disabled by default:** Local Wi-Fi QR printing never requires this relay. Customer 4G/5G upload activates only when `?relay=<shopId>` is passed to the QR page.

## Run Tests
```bash
npm --prefix src/cloud/printsetu-relay test
```

## Redeploy (Cloud Run Starter Tier)
```bash
CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF gcloud alpha run deploy printsetu-relay \
  --project=impactful-braid-pg33w \
  --source src/cloud/printsetu-relay --no-build --base-image=nodejs22 --run-upload \
  --region=asia-east1 --allow-unauthenticated --max=1 --no-cpu-boost \
  --set-env-vars FIREBASE_PROJECT_ID=impactful-braid-pg33w,FIRESTORE_DATABASE_ID=printsetu-admin-db \
  --labels=managed-by=antigravity --quiet
```
