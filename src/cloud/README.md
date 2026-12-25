# PrintSetu — Optional Cloud Services (Disabled by Default)

This directory is reserved for **optional, PrintSetu-owned** cloud components (remote WSS relay, encrypted backup storage, optional website CDN publishing, optional notifications, and optional image processing).

## Non-Negotiable Isolation Rules
- PrintSetu cloud must use dedicated PrintSetu-owned accounts, domains, projects, credentials, and storage.
- Never reuse databases, Supabase projects, Firebase projects, buckets, or credentials from any external or unrelated product.
- Cloud is **strictly optional and disabled by default** (`DisabledCloudSyncAdapter`, `DisabledRemoteRelayClient`).
- Local Wi-Fi printing, SQLite queue, pricing, reports, passport/ID layout, photocopy, and encrypted local backups must continue functioning when internet and cloud are completely disconnected.

## Before Deploying Any Cloud Component
1. Record the provider decision in `docs/decisions/0010-optional-cloud-provider.md`.
2. Verify [ADR 0011](../../docs/decisions/0011-remote-relay-architecture-and-security-review.md) security requirements (`wss://`, E2EE envelopes, short-TTL blobs, kill-switch).
3. Obtain explicit user approval before provisioning infrastructure or deploying.
