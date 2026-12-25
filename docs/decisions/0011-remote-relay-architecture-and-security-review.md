# ADR 0011: Remote Connectivity Architecture & Security Review

- **Status:** Accepted (architecture & crypto envelope implemented; live relay deployment deferred to Phase 16 with dedicated PrintSetu-owned infrastructure)
- **Date:** 2026-12-25
- **Supersedes / refines:** [ADR 0007](0007-remote-connectivity-deferred-strategy.md)

## Context
Customers occasionally need to submit print jobs before arriving at the shop (from cellular/external networks), while Indian shop broadband/mobile hotspots commonly sit behind CGNAT. Exposing the Windows print server via router port-forwarding or inbound public APIs is strictly prohibited by [SECURITY.md](../../SECURITY.md) §4.

## Options Evaluated

| Approach | Pros | Cons | Verdict |
|---|---|---|---|
| **A. Outbound Authenticated `WSS` Relay + Short-Lived Encrypted Blob Storage** (e.g., Cloudflare Workers + Durable Objects + R2, or dedicated PrintSetu relay host) | Works reliably behind CGNAT/firewalls with zero port-forwarding; predictable cost; resumable chunked uploads; trivial E2EE so relay sees only ciphertext; instant kill-switch | Depends on optional PrintSetu cloud relay | **Recommended** |
| B. WebRTC DataChannel + TURN Relay | Direct P2P when NAT allows | High TURN fallback rate on mobile/CGNAT networks; unpredictable bandwidth bills; fragile mobile-browser ICE reconnects; complex SDP signaling | Not recommended for v1 |
| C. Port Forwarding / Dynamic DNS | No cloud relay needed | Exposes Windows PC directly to public internet attacks; fails on CGNAT; violates `SECURITY.md` §4 | **Rejected** |

## Security Architecture & Threat Mitigations

1. **Outbound-only TLS (`wss://` / `https://`):** Unencrypted `ws://` and `http://` relay URLs are rejected unconditionally.
2. **End-to-End Encryption (`RemoteEnvelopeCrypto`):**
   - Ephemeral sender **ECDH P-256** key pair + shop public key → **HKDF-SHA256** (`info = "printsetu-remote-v1"`) → **AES-256-GCM**.
   - Associated Data (`AAD`) binds `envelopeId | shopId | timestampMs | nonce` so the relay cannot tamper, swap target shops, or mix metadata.
   - Relay **never** holds plaintext customer documents or shop signing keys.
3. **Replay & Clock-Skew Protection:** Envelopes carry a unique CSPRNG `nonce` and UTC `timestampMs` validated against a strict freshness window (default ±5 minutes). Job creation remains protected by SQLite idempotency keys (`(ShopId, ClientScope, IdempotencyKey)`).
4. **Authorization:** Remote submission grants **customer-only** scoped job creation — **never** Counter/Admin printer control unless separately paired and RBAC-authorized inside `PrintSetu.LocalService`.
5. **Kill-Switch & Cloud-Off Guarantee:** Remote access is **disabled by default** (`enabled: false`). Any relay failure or internet outage leaves local Wi-Fi printing, queue processing, and desktop operations unaffected.
6. **Data Minimization:** Relay blobs must carry short TTL auto-deletion (e.g., delete immediately after shop ack, hard cap 1 hour).

## Verification Gate (Honest Status)
- **Verified in Phase 9:** E2EE cryptography (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`), tamper/AAD-swap/replay rejection, `wss://`-only validation, and disabled-by-default adapter.
- **NOT yet verified:** Live external-network remote printing from cellular data. **Do not advertise remote printing as supported** until a dedicated PrintSetu-owned relay is deployed (Phase 16) and end-to-end tested from a genuinely external network per [TESTING.md](../../TESTING.md).
