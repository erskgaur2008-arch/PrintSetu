# PrintSetu — Architecture (Approved Baseline)

**Status:** Approved baseline (Phase 0 complete; recorded in [docs/decisions/](docs/decisions/README.md)).  
**Core principle:** Local-first, cloud-optional, independent product.

## 1. System context

```text
Customer phone/browser
   | QR / secure upload / status
   +---- Local Wi-Fi ----------------------+
   |                                       |
   +---- Internet -> optional relay ------+--> Windows shop PC
                                               | PrintSetu Desktop
Counter/Admin Android ------------------------>| authenticated local/remote API
                                               | Job & pricing engine
                                               | SQLite database
                                               | Managed document storage
                                               | Printer routing
                                               v
                                        Windows Print Spooler
                                               |
                                         Physical printers

Optional PrintSetu cloud:
- signaling/relay coordination
- encrypted backup/sync
- optional notifications and image processing
- public shop configuration/website support
```

Cloud is not in the critical path for local printing. The Windows computer remains authoritative for shop pricing, job acceptance, queue state and dispatch.

## 2. Logical components

### Windows desktop
Presentation layer for shop staff/admin. Calls local application services; should not contain business rules duplicated from the service layer.

### Local service
Owns authenticated APIs, job lifecycle, pricing, validation, printer dispatch, audit and local configuration. Run with least required Windows privileges. Separate UI process from service if that improves reliability and security.

### Data layer
SQLite stores structured local data. Use explicit migrations, transactions, backups and integrity checks. Document binaries live in a managed directory with opaque identifiers and access mediated by the service.

### Printing adapter
Wrap Windows Print Spooler APIs behind a provider interface. Track spooler submission separately from physical output confirmation. Query capabilities/status where supported; capability varies by printer and driver.

### Web clients
Shop site is public-facing and should not contain secrets. Customer page communicates only with a trusted, authenticated shop endpoint. Browser-to-local connectivity and certificate trust are major design risks to validate early.

### Android clients
Customer, Counter and Admin apps use versioned APIs. Counter/Admin commands are authorized server-side. Android apps do not directly claim to control a printer attached to Windows; they request actions from the Windows service.

### Optional cloud
Separate PrintSetu-owned cloud project, credentials and deployment. Cloud features are adapters behind interfaces so local operation remains functional when disabled.

## 3. Data ownership and persistence

SQLite entities (initial conceptual model):
- Shop, ShopSettings, Service, PriceRule, TaxRule
- User, Role, Permission, Counter, DevicePairing
- Printer, PrinterCapability, PrinterStatusSnapshot
- PrintJob, PrintJobItem, JobDocument, JobStateEvent
- Quote, PaymentRecord, RefundRecord
- LoyaltyAccount (optional), LoyaltyLedgerEntry, RewardToken
- AuditEvent, BackupRecord, CloudSyncOutbox, AppSetting

Use stable IDs, UTC timestamps, schema versioning, foreign keys, constraints and indexes. Store money in integer minor units (e.g. paise/cents) with explicit currency. Do not store floating-point monetary values.

Document storage:
- Random opaque filenames; never trust uploaded filenames as filesystem paths.
- Store outside public web roots.
- Apply access checks for every read/download.
- Retention policy must account for queued/failed jobs and legal/customer needs.
- Encrypt backups; evaluate at-rest protection for local data and key recovery.

## 4. Job lifecycle and idempotency

Proposed states:
`received -> validating -> quoted -> awaiting_confirmation -> accepted -> queued -> processing -> spooler_submitted -> awaiting_operator_confirmation -> completed`

Alternative terminal states: `failed`, `cancelled`, `expired`.

- Use a client-generated idempotency key scoped to the shop/client session.
- Enforce unique constraints to prevent duplicate acceptance.
- Every transition is validated by the server and recorded in a state-event log.
- A timeout after dispatch is an uncertain state, not permission to dispatch again automatically.
- Operator confirmation is available where physical output cannot be reliably detected.
- Do not report “completed” solely from spooler acceptance.

## 5. Pricing

The client requests a quote using document metadata and selected settings. The server independently inspects the document and computes the quote using active shop rules. Quote includes a version/expiry. If price or settings change, require customer confirmation again. On acceptance, persist the exact rule/version and quote snapshot for audit.

## 6. Connectivity options to evaluate

### Local Wi-Fi
A browser connecting to a local PC faces browser security, private-network access, certificate trust and mixed-content constraints. Do not assume a self-signed HTTPS certificate will work seamlessly across mobile browsers. Evaluate:
- A trusted domain/HTTPS bootstrap with a safe local discovery mechanism.
- A companion app/deep link for certificate or pairing onboarding where appropriate.
- A local agent or other supported browser-to-local transport.
- Short-lived pairing codes and per-job tokens.

Do not downgrade to unauthenticated HTTP as a shortcut.

### Remote access
Prefer the shop PC initiating outbound authenticated connectivity. Evaluate WebRTC data channels plus TURN relay, or a managed secure relay. Define:
- Identity and pairing.
- Signaling authentication.
- End-to-end encryption expectations.
- Relay access controls and cost.
- Upload acknowledgement and resumable/retry behavior.
- Disconnect recovery and duplicate prevention.
- Data residency and retention.

No public inbound printer API or port-forwarding requirement should be introduced without explicit security review.

## 7. Security boundaries

- Public website/customer browser: untrusted.
- Local network: untrusted; other devices may be hostile.
- Counter/Admin devices: authenticated but limited by role and pairing.
- Windows service: privileged boundary; minimize privileges and exposed endpoints.
- Optional cloud: separate trust domain; never assume cloud identity automatically authorizes local printer actions.

All authorization must be enforced by the service. QR codes contain public identifiers or discovery hints only, never secrets.

## 8. Failure handling

- Internet/cloud outage: local printing and queue continue.
- Printer unavailable: retain job, surface status, allow authorized reroute/retry.
- PC restart: recover queue from SQLite and reconcile uncertain spooler jobs.
- Disk full: stop accepting uploads safely; preserve existing jobs and alert operator.
- Corrupt document: reject with clear error; do not send to printer.
- Duplicate request: return existing job result for matching idempotency key.
- Backup failure: alert; do not silently claim backup succeeded.

## 9. Architectural decisions

Recorded in [docs/decisions/](docs/decisions/README.md):
- [ADR 0001](docs/decisions/0001-dotnet-10-lts-and-runtime-policy.md) — `.NET 10 LTS` and dependency support policy (`.NET 8`/`9` EOL Nov 10, 2026).
- [ADR 0002](docs/decisions/0002-windows-ui-and-service-process-boundary.md) — WPF thin shell + headless `PrintSetu.LocalService` Windows Service with ACL-protected Named Pipe IPC.
- [ADR 0003](docs/decisions/0003-sqlite-ef-core-and-document-vault.md) — SQLite + EF Core 10 (`WAL`, `synchronous=FULL`, integer minor units / paise) + opaque UUID document vault.
- [ADR 0004](docs/decisions/0004-local-wifi-tls-and-device-pairing.md) — Hybrid local Wi-Fi TLS trust model (cert pinning for Android staff apps; ACME DNS-01 domain cert for LAN QR browsers).
- [ADR 0005](docs/decisions/0005-document-rendering-and-licensing-policy.md) — Permissive PDF/image pipeline (`PdfPig`, `Windows.Data.Pdf`/`PDFium`, `SkiaSharp`; no AGPL).
- [ADR 0006](docs/decisions/0006-web-and-android-client-stacks.md) — Static React 19 / Vite 8 / TS 7 + Vanilla CSS web apps and Native Kotlin 2.0.21 + Jetpack Compose (Material 3, AGP 8.5.2) multi-module Android monorepo (`src/android/`).
- [ADR 0007](docs/decisions/0007-remote-connectivity-deferred-strategy.md) — Outbound-only remote connectivity strategy (implemented as disabled-by-default adapter).
- [ADR 0008](docs/decisions/0008-backup-encryption-and-retention-defaults.md) — India/INR baseline, 24h configurable retention, AES-256-GCM backups with DPAPI + recovery passphrase.
- [ADR 0009](docs/decisions/0009-multi-vendor-printer-and-rasterizer-strategy.md) — Multi-vendor printer capability, `Windows.Data.Pdf` rasterizer default, safe `RAW` opt-in, and paper normalization (Canon, Epson, Kyocera, Brother, HP, Konica Minolta; physical verification pending per model).
- [ADR 0011](docs/decisions/0011-remote-relay-architecture-and-security-review.md) — Outbound `wss://` relay architecture, `ECDH P-256` / `HKDF-SHA256` / `AES-256-GCM` E2EE envelope crypto, and security review.

Implemented domain & delivery extensions:
- `PrintSetu.Core`: `PassportAndIdLayoutEngine` (35×45 mm domestic & 51×51 mm overseas/OCI presets), `UpiQrPayloadBuilder`, `RemoteEnvelopeCrypto`, `ShopProfileSignatureService`.
- `PrintSetu.Printing`: `VendorPrinterProfileResolver`, `PageScaleCalculator`, `IDocumentRasterPrintAdapter`, normalized paper-size matching.
- `PrintSetu.Printing.Windows` (`net10.0-windows10.0.19041.0`): `WindowsDataPdfRasterPrintAdapter` (OS `Windows.Data.Pdf` + headless GDI `PrintDocument`, auto-loaded by `PrintProviderFactory` and bundled in the self-contained Windows MSI).
- `PrintSetu.Data.Operations`: `BillingService`, `LoyaltyService`, `ReportsService` (100% offline SQLite).
- `PrintSetu.LocalService`: `OperationsEndpoints` + disabled-by-default `DisabledCloudSyncAdapter` / `DisabledRemoteRelayClient`.
- Packaging & docs: `build/windows/PrintSetu.wxs`, `src/cloud/README.md`, `docs/operator-guide/README.md`, `docs/release/README.md`, `scripts/audit_licenses_and_readiness.py`.

Remaining ADRs to author during cloud qualification:
- `0010` — Optional cloud provider selection and exact optional features (requires explicit approval before provisioning).

## 10. Explicit non-goals

- No shared database or runtime dependency with Ashiana Attendance.
- No mandatory central customer account database.
- No cloud dependency for local printing.
- No direct public access to the Windows print service.
- No claim of physical print completion without evidence.