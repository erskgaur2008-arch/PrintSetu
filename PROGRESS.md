# PrintSetu — Progress Tracker

**Current status:** Phase 8 complete — **Milestone A (Core Local-First MVP, Phases 0–8) software complete on Linux/Web** (hardware/browser/TLS/Windows verification gates pending)  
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
- [ ] Phase 9 — Remote access
- [ ] Phase 10 — Customer Android
- [ ] Phase 11 — Counter Android
- [ ] Phase 12 — Admin Android
- [ ] Phase 13 — Passport photo and scanner
- [ ] Phase 14 — Photocopy
- [ ] Phase 15 — Operations, loyalty, billing and reports
- [ ] Phase 16 — Optional cloud
- [ ] Phase 17 — Hardening and acceptance
- [ ] Phase 18 — Release

## Completed work
- **Phase 0–7:** Foundation, ADRs `0001`–`0008`, `.NET 10 LTS` solution, `PrintSetu.LocalService` (Kestrel + Named Pipe IPC + pairing/RBAC/HMAC upload tokens + rate limits + security headers), thin WPF shell, `PrintSetu.Data` (EF Core `10.0.16` + SQLite, 23 entities, `InitialCreate`, `DocumentVault`, `RetentionService`, `AuditLogger`, `EncryptedBackupService`), `PrintSetu.Printing` (`PdfPig 0.1.16`, `PageRangeParser`, `DocumentInspector`, `PrinterCapabilityMatcher`, `TestPageGenerator`, `WindowsSpoolerPrintProvider`), `JobStateMachine`, integer-paise `PricingEngine`, transactional `JobEngine` with crash recovery, `contracts/openapi/printsetu-v1.yaml`, and offline-safe QR Customer Page (`src/web/customer-page/`).
- **Phase 8:** Built responsive Shop Website (`src/web/shop-site/`, React `19.3.1`, Vite `8.4.6`, TypeScript `7.1.2`, Vitest `5.1.2`, `qrcode 1.5.4`). Includes public shop profile, service availability badge, safe `tel:`/WhatsApp/Maps links, opening hours, transparent pricing table, gallery, customer instructions, **locally generated scannable Shop & per-Counter QR codes** with printable `@media print` QR standee, Admin Edit & Preview mode, and offline JSON config export/import with Web Crypto **ECDSA P-256 SHA-256** signature verification. Added matching backend `ShopProfileSignatureService` (`PrintSetu.Core`), Admin-only `GET /api/v1/staff/shop-profile/export` & `POST /api/v1/staff/shop-profile/import` endpoints, optional `/site` static hosting (`PrintSetu:ShopSiteRoot`), `web-shop-site` CI job, and backend tamper/RBAC test coverage.

## Current task
Await review / proceed to **Milestone B** — **Phase 9 (Remote Access design & outbound relay security review)** or **Phase 10–12 (Native Kotlin/Jetpack Compose Android apps)**. Note: per [ADR 0007](docs/decisions/0007-remote-connectivity-deferred-strategy.md), remote access requires an explicit security & relay-provider review before implementation.

## Decisions
| Date | Decision | Rationale / reference |
|---|---|---|
| 2026-12-25 | Standalone PrintSetu product; local-first, cloud-optional | Product boundary |
| 2026-12-25 | `.NET 10 LTS` + WPF + `PrintSetu.LocalService` (Named Pipe IPC) | [ADR 0001](docs/decisions/0001-dotnet-10-lts-and-runtime-policy.md), [ADR 0002](docs/decisions/0002-windows-ui-and-service-process-boundary.md) |
| 2026-12-25 | SQLite + EF Core `10.0.16` (WAL, `synchronous=FULL`, integer paise) + UUID vault | [ADR 0003](docs/decisions/0003-sqlite-ef-core-and-document-vault.md) |
| 2026-12-25 | Hybrid local Wi-Fi TLS (cert pinning for Android staff; ACME DNS-01 for LAN QR) | [ADR 0004](docs/decisions/0004-local-wifi-tls-and-device-pairing.md) |
| 2026-12-25 | Permissive PDF/image pipeline (`PdfPig 0.1.16`, no AGPL) | [ADR 0005](docs/decisions/0005-document-rendering-and-licensing-policy.md) |
| 2026-12-25 | Static React 19 / Vite 8 / TS 7 + Vanilla CSS for both web apps | Tiny offline-safe bundles, zero external CDN dependencies |
| 2026-12-25 | Portable offline shop profile signing via `ECDSA-P256-SHA256` | Verifiable identically in `.NET 10` and browser Web Crypto |
| 2026-12-25 | Remote connectivity deferred to Phase 9 | [ADR 0007](docs/decisions/0007-remote-connectivity-deferred-strategy.md) |
| 2026-12-25 | India/INR, 24h retention, Cash+UPI QR first, AES-256-GCM backups | [ADR 0008](docs/decisions/0008-backup-encryption-and-retention-defaults.md) |

## Blockers and open questions
- [ ] LAN HTTPS TLS onboarding (`ADR 0004`) & real Android Chrome / iOS Safari QR tests pending physical devices.
- [ ] `PrintSetu.Desktop` (`net10.0-windows` WPF) compile & UI launch pending Windows CI (`windows-latest`) or Windows PC.
- [ ] Physical printer testing (**ADR 0009**) pending real printer models & Windows PC.
- [ ] Remote relay/TURN provider & threat review required before implementing **Phase 9** code.
- [ ] Confirm minimum Android API level (proposed: API 26 / Android 8.0) before **Phase 10**.
- [ ] Confirm whether `MASTER_PROMPT.md` has additional sections beyond the current 21 sections.

## Test evidence log
| Date | Component/build | Test | Result | Evidence / issue |
|---|---|---|---|---|
| 2026-12-25 | Phase 8 `.NET` build | `dotnet build src/windows/PrintSetu.CrossPlatform.slnf --no-restore -c Release` | Pass | 0 warnings, 0 errors across 9 projects |
| 2026-12-25 | Phase 8 `.NET` tests | `dotnet test src/windows/PrintSetu.CrossPlatform.slnf --no-build -c Release -m:1` | Pass | 80 passed, 0 failed, 0 skipped (49 Core + 18 Printing + 9 Data + 4 LocalService incl. signed profile export/import RBAC + tamper rejection) |
| 2026-12-25 | Phase 8 customer web | `pnpm test && pnpm build` (`src/web/customer-page`) | Pass | 4/4 Vitest passed; 74.78 kB gz JS |
| 2026-12-25 | Phase 8 shop website | `pnpm test && pnpm build` (`src/web/shop-site`) | Pass | 4/4 Vitest passed (incl. Web Crypto ECDSA P-256); 81.79 kB gz JS (362 ms) |
| 2026-12-25 | Phase 8 CI YAML | `ruby -ryaml -e "YAML.load_file('.github/workflows/ci.yml')..."` | Pass | Valid YAML syntax |
| 2026-12-25 | Phase 8 hygiene check | `python3 scripts/check_repo_hygiene.py` | Pass | Checked 111 files OK |
| 2026-12-25 | Hardware gates | Windows WPF, real printers, Android/iOS browsers | Not tested | Require physical Windows PC, printers & phones |

## Change log
- 2026-12-25: Completed Phase 0–7; completed Phase 8 Shop Website, local QR generator, printable QR standee, ECDSA P-256 signed offline config export/import & CI job on branch `phase-8/shop-website`.