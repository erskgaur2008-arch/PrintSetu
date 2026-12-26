# PrintSetu — Security and Privacy Requirements

**Release gate:** A release must not proceed with unresolved critical/high security issues or unreviewed exposure of the local print service.

## 1. Product isolation
- PrintSetu must use its own repository, package identifiers, signing keys, databases, cloud projects, Firebase project, storage and credentials.
- Never reuse Ashiana Attendance production credentials, endpoints, databases or infrastructure.
- Never add a runtime dependency on Ashiana Attendance.
- Scan source, build artifacts, APKs and release bundles for secrets.

## 2. Threat model

Protect against:
- Malicious customers on the same Wi-Fi.
- Malicious or compromised counter devices.
- Forged/tampered QR codes.
- Upload abuse and malicious documents.
- Unauthorized job viewing, cancellation or printer control.
- Duplicate/replayed submissions and reward/payment callbacks.
- Compromised shop PC or stolen backups.
- Cloud account compromise or relay abuse.
- Accidental exposure through logs, QR codes, website bundles or APKs.

Assets:
- Customer documents and personal information.
- Shop pricing, revenue, staff and operational data.
- Printer control and physical output.
- Job/payment/loyalty records.
- Pairing credentials, signing keys, backup keys and cloud secrets.

## 3. Authentication and authorization
- Use secure device pairing and unique device identity.
- Use short-lived, scoped access tokens; rotate/revoke pairing credentials.
- Enforce authorization in the Windows service/API for every operation.
- Apply least privilege to Admin, Counter and read-only roles.
- Require stronger authentication for sensitive administrative actions.
- Do not treat possession of a shop QR code as admin authorization.
- Rate-limit authentication and pairing attempts.
- Provide device revocation and audit history.

## 4. Network security
- Do not expose local printer-control endpoints to the public internet.
- Bind services only to required interfaces and use host firewall guidance.
- Encrypt network traffic; do not use unauthenticated HTTP as a production workaround.
- Treat local Wi-Fi as untrusted.
- Validate Origin/Host and browser private-network behavior where relevant, but do not treat CORS as authentication.
- Use authenticated outbound remote connectivity; review relay permissions and costs.
- Avoid public inbound port forwarding by default.
- Document certificate trust and onboarding limitations for mobile browsers.

## 5. QR and tokens
- QR codes may contain public shop identifiers, public URLs and non-secret discovery hints only.
- Never encode permanent API keys, admin passwords, private certificates or long-lived bearer tokens.
- Use random, short-lived, narrowly scoped per-job tokens.
- Store token hashes where practical; support expiry and revocation.
- Prevent token replay and cross-job access.

## 6. Upload and document safety
- Allowlist supported file formats and validate content, not only filename extension or browser MIME type.
- Set file size, page count, pixel dimensions, processing time and memory limits.
- Generate opaque storage names; prevent path traversal.
- Store documents outside public web roots.
- Never render/convert untrusted documents with unnecessary privileges.
- Consider malware scanning where practical; define behavior if scanner is unavailable.
- Do not log document contents or sensitive personal information.
- Delete temporary files and derivatives according to retention policy.
- Restrict document preview/download to authorized job access.

## 7. Data minimization and retention
- Basic anonymous printing must not require a central customer database.
- Collect only data necessary for job fulfilment, payment records and legally required records.
- Explain what is stored and for how long.
- Make retention configurable within legal/operational constraints.
- Do not delete documents while a job is active or under authorized hold.
- Provide secure deletion procedures appropriate to the storage medium.
- Loyalty/history must be opt-in and separately explained.

## 8. Pricing, payments and loyalty integrity
- Calculate final price on the trusted Windows service.
- Recalculate if document metadata or print settings change.
- Never trust client-submitted amount or payment status.
- Verify payment gateway callbacks server-side, including signature, amount, currency and order identity.
- Use idempotency for payment callbacks, refunds, rewards and free-print redemption.
- Keep auditable payment and loyalty ledgers.
- Never store card numbers or CVV.
- Limit who can adjust prices, issue refunds or manually mark jobs complete.

## 9. Printing safety and duplicate prevention
- Validate job settings against printer capabilities.
- Restrict printer control to authorized service operations.
- Use durable job records and idempotency keys.
- Treat timeout after spooler dispatch as uncertain, not as safe-to-retry.
- Require reconciliation or operator confirmation where physical output is unknown.
- Audit printer selection, dispatch, cancellation, retry and completion confirmation.
- Never claim physical completion from spooler acceptance alone.

## 10. Secrets and application security
- Keep secrets out of source control, website JavaScript, APK resources, QR codes and logs.
- Use OS-protected secret storage or a suitable secret manager.
- Separate development, test and production credentials.
- Rotate compromised credentials and signing keys through a documented process.
- Pin and review dependencies; monitor vulnerabilities and licenses.
- Use secure update delivery and verify installer/update signatures where supported.
- Protect local SQLite files and backups with appropriate OS permissions and encryption strategy.
- Avoid running the local service as LocalSystem/admin unless demonstrably required.

## 11. Logging and audit
Record security-relevant events:
- Pairing, login, logout, device revocation and permission changes.
- Price/service changes.
- Job acceptance, quote, dispatch, retry, cancellation and completion confirmation.
- Payment/refund and loyalty changes.
- Backup/restore, cloud connection and administrative changes.

Logs must avoid passwords, tokens, document contents and unnecessary personal data. Protect logs from unauthorized modification and define retention.

## 12. Backup and recovery
- Encrypt backups and protect encryption keys separately.
- Define recovery/key-loss procedures; encryption without recoverable keys is not a usable backup.
- Test restore regularly in an isolated environment.
- Do not report backup success until integrity checks complete.
- Restrict backup export/import to authorized roles.
- Never upload backups to unrelated accounts or projects.

## 13. Secure development and release checklist

Before release:
- [x] Threat model reviewed and updated (baseline + [ADR 0011](docs/decisions/0011-remote-relay-architecture-and-security-review.md) + Cloud Run / Firestore rules audits).
- [ ] No critical/high unresolved vulnerabilities (internal Firestore/pairing audits passed; external pen test still pending before broad commercial release).
- [x] Secret scan passes on repository (GitHub Actions Gitleaks passed on PR #35 run `52003607390`; `firebase-applet-config.json` and keystores are gitignored; Android signing keystore stored strictly in GitHub Secrets).
- [x] Dependency and license review completed (automated via `scripts/audit_licenses_and_readiness.py`; zero AGPL/EOL/prerelease issues).
- [x] Authentication and object-level authorization tests pass (local service RBAC + Cloud Super Admin strict `erskgaur2008@gmail.com` allowlist + shop `scrypt` login with lockout & IP rate limiting + revocable `PSADM_` mobile device tokens).
- [x] Upload/path traversal/resource exhaustion tests pass (magic-byte vault, opaque keys, size/page checks verified in automated tests).
- [x] Duplicate job/payment/reward tests pass (automated idempotency tests in `PrintSetu.Data.Tests`).
- [x] Local API is not publicly exposed by default (loopback `127.0.0.1:5140` default; no port forwarding; `usesCleartextTraffic="false"` and `allowBackup="false"` on Super Admin Android app).
- [x] Cloud-off behavior verified (`DisabledRemoteRelayClient`, `DisabledCloudSyncAdapter`; offline SQLite core & reports tested).
- [x] Backup encryption and restore tested (`PSBK01` AES-256-GCM + PBKDF2-SHA256 600k iterations verified in `PrintSetu.Data.Tests`).
- [x] Logs reviewed for sensitive data in source (zero passwords, raw device tokens, private keys, or document contents logged or returned in list APIs).
- [ ] Installer/update integrity reviewed (Android `v0.2.0` APKs persistently signed & verified with `apksigner`, SHA-256-verified in-app updates shipped on Windows & Android; Windows `.msi` Authenticode signing still pending).
- [ ] Known limitations and supported devices documented (pending physical printer matrix).
- [ ] User explicitly approves broad commercial release.

## 14. Cloud Super Admin & Mobile Pairing Controls (`v0.2.0`)
- **Single Super Admin allowlist:** Verified `erskgaur2008@gmail.com` enforced in both `firestore.rules` (ruleset `97c075ad-2a61-4481-b7b1-36dd612564e6`) and Cloud Run middleware (`requireGoogleSuperAdmin`).
- **Server-only collections (`allow read, write: if false;`):** `shop_status_public`, `shop_credentials`, `shop_sessions`, `shop_sync_tokens`, `shop_sync_snapshots`, `superadmin_pairing_codes`, and `superadmin_device_tokens`.
- **Mobile pairing (`app-superadmin`):** Single-active 8-char 5-minute CSPRNG pairing code (SHA-256 hashed, atomic Firestore transaction, IP rate-limited) exchanged for a revocable 256-bit `PSADM_` device token (SHA-256 hashed, excluded from JSON backups, `android:allowBackup="false"`). Paired devices cannot mint new pairing codes, list/revoke devices, edit plans, edit shop credentials, revoke shop sessions, overwrite key metadata, or bulk-import backups.
- **Last-seen concurrency safety:** `tokenRef.update()` prevents concurrent revocation from leaving orphan documents.
- **In-app updates:** Strictly HTTPS GitHub-host allowlisted with fail-closed `SHA256SUMS.txt` verification prior to launching `msiexec.exe` or Android `FileProvider` package installer.

## 15. Incident response
Document how to:
1. Disable remote access or revoke a compromised device (use **Connect Phone → Revoke** for Super Admin phones, or **Revoke Active Sessions** for shop portal accounts).
2. Isolate the shop PC while preserving evidence.
3. Rotate credentials and signing/relay secrets.
4. Identify affected jobs/documents and relevant audit events.
5. Restore from a verified backup if needed.
6. Notify affected parties where legally required.
7. Record root cause and preventive actions.

This file is a baseline security specification, not a claim that the product has been externally audited. A qualified independent security review is recommended before broad commercial deployment.