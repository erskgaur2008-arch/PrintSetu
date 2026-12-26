# PrintSetu — Progress Tracker

**Current status:** Phases 0–18 software implementation complete on local stacked branches (physical hardware, Windows WPF compile, LAN TLS onboarding, external cloud relay, signing & external security audit gates remain open before commercial release)  
**Last updated:** 2026-12-25  
**Source of truth:** Updated by the development agent after each meaningful task.

## Overall status

- [x] Phase 0 — Discovery and architecture (approved 2026-12-25)
- [x] Phase 1 — Repository foundation (branch `phase-1/repo-foundation`)
- [x] Phase 2 — Windows desktop and local service foundation (branch `phase-2/windows-foundation`; WPF compilation awaiting Windows runner/PC)
- [x] Phase 3 — SQLite and local storage (branch `phase-3/local-data`)
- [x] Phase 4 — Printer integration (branch `phase-4/printer-integration`; physical printing & ADR 0009 pending real Windows printers)
- [x] Phase 5 — Durable job engine (branch `phase-5/job-engine`)
- [x] Phase 6 — Local authenticated API (branch `phase-6/local-api`)
- [x] Phase 7 — QR customer page (branch `phase-7/qr-customer-web`)
- [x] Phase 8 — Shop website (branch `phase-8/shop-website`)
- [x] Phase 9 — Remote access security review, E2EE crypto & adapter (branch `phase-9/remote-access`; live external relay deferred to optional cloud deployment)
- [x] Phase 10 — Customer Android *(retired 2026-12-26; customer QR browser page only — no customer APK)*
- [x] Phase 11 — Counter Android (`src/android/app-counter`, debug APK built; physical device tests pending)
- [x] Phase 12 — Admin Android (`src/android/app-admin`, debug APK built; physical device tests pending)
- [x] Phase 13 — Passport photo and scanner (`PassportAndIdLayoutEngine` + `PassportPhotoLayout` + `/api/v1/public/photo-presets`; print-scale physical calibration pending)
- [x] Phase 14 — Photocopy (`/api/v1/staff/photocopy/jobs`; physical photocopy verification pending)
- [x] Phase 15 — Operations, loyalty, billing and reports (`UpiQrPayloadBuilder`, `BillingService`, `LoyaltyService`, `ReportsService`, `OperationsEndpoints`, integration tests)
- [x] Phase 16 — Optional cloud (`ICloudSyncAdapter` / `DisabledCloudSyncAdapter`, `/api/v1/staff/cloud/status`, `src/cloud/README.md`; cloud-off verified, live cloud provider deferred per ADR 0010)
- [x] Phase 17 — Hardening and acceptance (`audit_licenses_and_readiness.py`, `check_repo_hygiene.py`, OpenAPI v1 complete, CI updated; external pen test & hardware matrix pending)
- [x] Phase 18 — Release blueprint (`build/windows/PrintSetu.wxs`, `docs/operator-guide/README.md`, `docs/release/README.md`; Authenticode/APK signing & release approval pending)

## Completed work
- **Phase 0–8 (Milestone A software complete):** Repository foundation, ADRs `0001`–`0008`, `.NET 10 LTS` solution, `PrintSetu.LocalService` (Kestrel + Named Pipe IPC + pairing/RBAC/HMAC upload tokens + rate limits + security headers), thin WPF shell, `PrintSetu.Data` (EF Core `10.0.16` + SQLite, 23 entities, `InitialCreate`, `DocumentVault`, `RetentionService`, `AuditLogger`, `EncryptedBackupService`), `PrintSetu.Printing` (`PdfPig 0.1.16`, `PageRangeParser`, `DocumentInspector`, `PrinterCapabilityMatcher`, `TestPageGenerator`, `WindowsSpoolerPrintProvider`), `JobStateMachine`, integer-paise `PricingEngine`, transactional `JobEngine` with crash recovery, OpenAPI `v1` spec, QR Customer Page (`src/web/customer-page/`), and Shop Website (`src/web/shop-site/`) with local QR generation & `ECDSA-P256-SHA256` signed offline config export/import.
- **Phase 9:** Authored [ADR 0011](docs/decisions/0011-remote-relay-architecture-and-security-review.md) (outbound `WSS` relay vs WebRTC/TURN vs rejected port-forwarding), `RemoteContracts.cs`, `RemoteEnvelopeCrypto` (`ECDH P-256` ephemeral + `HKDF-SHA256` + `AES-256-GCM` with AAD binding + clock-skew replay check + `wss://`-only validator), `DisabledRemoteRelayClient`, and `GET /api/v1/staff/remote/status` (`externalNetworkVerified: false`).
- **Phases 11–12 (Staff Android monorepo — Customer APK retired 2026-12-26):** Added `src/android/` (`AGP 8.5.2`, `Kotlin 2.0.21`, Compose BOM `2024.12.01`, `minSdk 26`, `compileSdk/targetSdk 35`) with `:core:common`, `:core:designsystem`, `:core:network` (optional SHA-256 TLS cert pinning), `:app-counter`, and `:app-admin` (`usesCleartextTraffic="false"`). Customers use the QR browser page only.
- **Phases 13–14 (Passport photo, ID layout & photocopy):** Added `PassportAndIdLayoutEngine.cs` (35×45 mm domestic & 51×51 mm overseas/OCI presets with acceptance disclaimer), `PassportPhotoLayout.kt`, `PassportAndIdLayoutTests.cs`, `GET /api/v1/public/photo-presets`, and `POST /api/v1/staff/photocopy/jobs`.
- **Phases 15–16 (Operations & optional cloud):** Added `UpiQrPayloadBuilder.cs` (server-authoritative job amounts), `BillingService`, `LoyaltyService` (single-use hashed reward tokens), `ReportsService` (100% offline SQLite daily report), `OperationsEndpoints.cs` wired in `Program.cs`, `OperationsIntegrationTests.cs`, `ICloudSyncAdapter` / `DisabledCloudSyncAdapter`, and `src/cloud/README.md`.
- **Phases 17–18 (Hardening, installer blueprint & docs):** Added `scripts/audit_licenses_and_readiness.py`, `build/windows/PrintSetu.wxs` (WiX MSI preserving `%ProgramData%\PrintSetu` on uninstall), `docs/operator-guide/README.md`, `docs/release/README.md`; updated `contracts/openapi/printsetu-v1.yaml` and `.github/workflows/ci.yml` (`android-build` + license audit).

## Current task
Await explicit user review/approval before pushing branches, merging to `main`, provisioning optional cloud infrastructure, or running physical Windows/printer/device release qualification.

## Decisions
| Date | Decision | Rationale / reference |
|---|---|---|
| 2026-12-25 | Standalone PrintSetu product; local-first, cloud-optional | Product boundary |
| 2026-12-25 | `.NET 10 LTS` + WPF + `PrintSetu.LocalService` (Named Pipe IPC) | [ADR 0001](docs/decisions/0001-dotnet-10-lts-and-runtime-policy.md), [ADR 0002](docs/decisions/0002-windows-ui-and-service-process-boundary.md) |
| 2026-12-25 | SQLite + EF Core `10.0.16` (WAL, `synchronous=FULL`, integer paise) + UUID vault | [ADR 0003](docs/decisions/0003-sqlite-ef-core-and-document-vault.md) |
| 2026-12-25 | Hybrid local Wi-Fi TLS (cert pinning for Android staff; ACME DNS-01 for LAN QR) | [ADR 0004](docs/decisions/0004-local-wifi-tls-and-device-pairing.md) |
| 2026-12-25 | Permissive PDF/image pipeline (`PdfPig 0.1.16`, no AGPL) | [ADR 0005](docs/decisions/0005-document-rendering-and-licensing-policy.md) |
| 2026-12-25 | Static React 19 / Vite 8 / TS 7 + Vanilla CSS for both web apps | Tiny offline-safe bundles, zero CDN dependencies |
| 2026-12-25 | Portable offline shop profile signing via `ECDSA-P256-SHA256` | Verifiable identically in `.NET 10` and Web Crypto |
| 2026-12-25 | Outbound `wss://` relay + `ECDH P-256`/`AES-256-GCM` E2EE; disabled by default | [ADR 0011](docs/decisions/0011-remote-relay-architecture-and-security-review.md) |
| 2026-12-25 | Android monorepo: `AGP 8.5.2`, `Kotlin 2.0.21`, Compose BOM `2024.12.01`, `minSdk 26` | Builds offline-cleanly via Google Maven mirror |
| 2026-12-25 | India/INR, 24h retention, Cash+UPI QR first, AES-256-GCM backups | [ADR 0008](docs/decisions/0008-backup-encryption-and-retention-defaults.md) |

## Blockers and open questions
- [ ] `PrintSetu.Desktop` interactive UI launch on a Windows PC (compile already passed on `windows-latest` CI run `51755012195`).
- [ ] Physical printer testing (**ADR 0009** rasterizer choice + real paper scaling/duplex/photocopy) pending real printer models & Windows PC.
- [ ] WiX MSI **Authenticode code signing** pending commercial signing certificate (self-contained `.NET 10` runtime bundling + `install`, `repair (/fa)`, `MajorUpgrade (0.1.0.0 -> 0.1.1.0)`, and `uninstall` data-preservation all PASSED on `windows-latest` run `51789871467`).
- [ ] LAN HTTPS TLS onboarding (`ADR 0004`) & real Android Chrome / iOS Safari QR + Android APK device tests pending physical devices.
- [ ] External cellular-network remote printing & optional cloud provider selection (**ADR 0010**) pending PrintSetu-owned cloud approval.
- [ ] Android release keystore secrets (`PRINTSETU_KEYSTORE_*` env vars already wired) before store/production distribution.
- [ ] External security review / penetration test before commercial distribution.
- [ ] `MASTER_PROMPT.md` confirmed to contain 21 numbered sections (lines 1–326); confirm if sections 22–30 exist elsewhere outside the repo.

## Test evidence log
| Date | Component/build | Test | Result | Evidence / issue |
|---|---|---|---|---|
| 2026-12-25 | PR #6 MSI + rasterizer | `PrintSetu Unsigned Test Artifacts` run `51793173590` | Pass | **102.02 MB** zip (SHA-256 `ddbdde75...c607a`); `PrintSetu.Printing.Windows.dll` staged & verified; **4/4 lifecycle stages passed** |
| 2026-12-25 | PR #6 full CI | `PrintSetu CI` run `51793173617` (`a43c524`) | Pass | **7/7 jobs green** incl. `windows-latest` compiling `PrintSetu.Printing.Windows` (0 warnings, 0 errors) |
| 2026-12-25 | PR #5 merged | `main` commit `db60f45` | Pass | 7/7 checks green (`ADR 0009` 6-vendor profiles, paper normalization, scaling geometry) |
| 2026-12-25 | PR #4 self-contained MSI | `PrintSetu Unsigned Test Artifacts` run `51789871467` | Pass | **88.39 MB** zip (SHA-256 `a0ee0713...1a62`); **4/4 lifecycle stages passed**: install `0.1.0.0`, repair (`/fa`), `MajorUpgrade` (`0.1.0.0→0.1.1.0`), uninstall preserving `data\printsetu.db` & `vault` |
| 2026-12-25 | PR #4 full CI | `PrintSetu CI` run `51789871474` (`d1afc58`) | Pass | **7/7 jobs green** incl. Android `signingConfigs.release` DSL |
| 2026-12-25 | PR #3 merged | `main` commit `909baff` | Pass | 9/9 checks green (`ProgramData` ACLs + live MSI install/uninstall smoke test) |
| 2026-12-25 | PR #2 merged | `main` commit `82ebeba` | Pass | 9/9 checks green (`PrintSetu.Desktop` pairing UI + WiX v5 bundle + artifact workflow) |
| 2026-12-25 | PR #1 merged | `main` commit `10885f1` (`2026-12-25T08:50:36Z`) | Pass | 14/14 pre-merge checks passed (push + PR runs on `708c095`) |
| 2026-12-25 | `.NET 10` Release build | `dotnet build src/windows/PrintSetu.CrossPlatform.slnf -c Release` | Pass | 0 warnings, 0 errors across 9 projects |
| 2026-12-25 | Core unit tests | `PrintSetu.Core.Tests` (`net10.0`, Release) | Pass | 60 passed, 0 failed, 0 skipped (11 s — incl. passport/ID & UPI QR) |
| 2026-12-25 | Printing unit tests | `PrintSetu.Printing.Tests` (`net10.0`, Release) | Pass | 44 passed, 0 failed, 0 skipped (793 ms — incl. 6-vendor profiles, normalization, scaling, raster loader) |
| 2026-12-25 | Data/job/operations tests | `PrintSetu.Data.Tests` (`net10.0`, Release) | Pass | 11 passed, 0 failed, 0 skipped (6 s — Windows `Pooling = false` backup fix verified) |
| 2026-12-25 | API + security E2E | `PrintSetu.LocalService.Tests` (`net10.0`, Release) | Pass | 4 passed, 0 failed, 0 skipped (21 s — Windows ACL pipe + `ClearAllPools()` fix verified) |
| 2026-12-25 | Web apps (Phase 7 & 8) | `customer-page` + `shop-site` Vitest + Vite CI | Pass | 4/4 + 4/4 passed locally and in CI |
| 2026-12-25 | Android unit tests | `gradle :core:common:test` | Pass | 3 passed, 0 failed, 0 skipped (0.194 s) |
| 2026-12-25 | Android debug APKs | `assembleDebug` (`customer`, `counter`, `admin`) | Pass | `BUILD SUCCESSFUL`; 0 Kotlin warnings; 8.5 MB each; uploaded in CI |
| 2026-12-25 | License & EOL audit | `python3 scripts/audit_licenses_and_readiness.py` | Pass | 11 NuGet + 18 npm + 7 Android Gradle coords; zero AGPL/EOL/prerelease issues |
| 2026-12-25 | Sensitive-log audit | `rg` scan across `src/` | Pass | 5 clean `[LoggerMessage]` calls; zero tokens, passwords, or document contents logged |
| 2026-12-25 | Hygiene check | `python3 scripts/check_repo_hygiene.py` | Pass | Checked 154 files OK |
| 2026-12-25 | Physical printers | Real spooler & paper output tests | Not tested | Requires physical printers & Windows PC (`ADR 0009`: Canon, Epson, Kyocera, Brother, HP, Konica Minolta) |
| 2026-12-25 | External cellular relay | Live remote printing test | Not tested | No cloud relay deployed yet (disabled by default) |

## Change log
- 2026-12-25: Completed Phase 0–9 on stacked local branches (`phase-1/repo-foundation` through `phase-9/remote-access`).
- 2026-12-25: Completed Phases 10–18 software deliverables on branch `phase-10-18/clients-operations-release`.
- 2026-12-25: Fixed Android `URL(String)` deprecation, extended license audit to Gradle coords, verified source logs, passed 7/7 CI on PR #1, fixed real Windows bugs, and **merged PR #1 to `main` (`10885f1`)**.
- 2026-12-25: Added `PrintSetu.Desktop` pairing code UI + SQLite/Vault status rows, full WiX v5 `<Files>` harvesting + Start Menu shortcut, MSI `Web/customer` & `Web/site` auto-discovery, and `.github/workflows/build-artifacts.yml`; **merged PR #2 to `main` (`82ebeba`)**.
- 2026-12-25: Added `WixToolset.Util.wixext` `ProgramData\PrintSetu` ACLs (`Permanent="yes"`) for `NT SERVICE\PrintSetu.LocalService` and verified live MSI install/uninstall smoke test; **merged PR #3 to `main` (`909baff`)**.
- 2026-12-25: Switched MSI to self-contained `.NET 10` runtime, parameterized `ProductVersion`, verified 4/4 MSI lifecycle stages (`install`, `repair`, `MajorUpgrade`, `uninstall` data preservation), wired env-var Android release signing across all 3 apps, and added `HARDWARE_ACCEPTANCE_CHECKLIST.md`; **merged PR #4 to `main` (`d5e10c1`)**.
- 2026-12-25: Authored [ADR 0009](docs/decisions/0009-multi-vendor-printer-and-rasterizer-strategy.md) and added `VendorPrinterProfileResolver`, `PageScaleCalculator`, `IDocumentRasterPrintAdapter`, normalized paper matching, `GetDefaultPrinterW`, safe raw-PDF gating, 6-vendor hardware matrix, and 42/42 `PrintSetu.Printing.Tests`; **merged PR #5 to `main` (`db60f45`)**.
- 2026-12-25: Implemented `PrintSetu.Printing.Windows` (`WindowsDataPdfRasterPrintAdapter` using OS `Windows.Data.Pdf` + headless GDI `PrintDocument`), pinned `System.Drawing.Common` `10.0.16`, wired dynamic loader in `PrintProviderFactory`, bundled DLL into the self-contained MSI, passed 44/44 `PrintSetu.Printing.Tests`, and passed 9/9 CI checks on PR #6 (`51793173617` + `51793173590`).
- 2026-12-26: Removed `src/android/app-customer` per product decision (**Customer QR browser only** — zero customer app, zero login; staff use `PrintSetu.Desktop`, `app-counter`, and `app-admin`).