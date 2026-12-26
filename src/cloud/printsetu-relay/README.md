# PrintSetu Zero-Knowledge 4G/5G Remote Relay (Optional / Enterprise)

Implements the outbound-only encrypted envelope relay defined in [ADR 0011](../../../docs/decisions/0011-remote-relay-architecture-and-security-review.md) and `RemoteEnvelopeCrypto.cs`.

## Security Properties
- **Ciphertext-only (zero-knowledge):** Rejects any unexpected/plaintext fields; only accepts `printsetu-remote-e2ee-v1` envelopes encrypted with ephemeral `ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`.
- **In-memory & short TTL:** Envelopes expire automatically (default 10 min) and are deleted immediately upon shop `POST .../ack`.
- **Outbound shop polling:** Windows print servers never open inbound firewall ports.
- **Zero external dependencies:** Pure Node.js 22 built-ins (`http`, `crypto`, `node:test`).
- **Disabled by default:** Local Wi-Fi QR printing never requires this relay.

## Run Tests
```bash
npm --prefix src/cloud/printsetu-relay test
```

## Optional Cloud Run Deployment (Enterprise only)
```bash
gcloud alpha run deploy printsetu-relay \
  --source src/cloud/printsetu-relay --no-build --base-image=nodejs22 --run-upload \
  --region=asia-east1 --allow-unauthenticated --max=1 --no-cpu-boost \
  --set-env-vars RELAY_ADMIN_TOKEN=<strong-random-token>
```
*(Never commit `RELAY_ADMIN_TOKEN` to git.)*
