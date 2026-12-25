# PrintSetu — Progress Tracker

**Current status:** Phase 7 complete on Linux (LAN TLS cert onboarding, real Android/iOS browsers, WPF & physical printers pending hardware tests)  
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
- [ ] Phase 8 — Shop website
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
- **Phase 0–6:** Foundation, ADRs `0001`–`0008`, `.NET 10 LTS` solution, `PrintSetu.LocalService` (loopback Kestrel + Named Pipe IPC + pairing/RBAC/HMAC upload tokens + rate limiting + security headers), thin WPF shell, `PrintSetu.Data` (EF Core `10.0.16` + SQLite, 23 entities, `InitialCreate`, `DocumentVault`, `RetentionService`, `AuditLogger`, `EncryptedBackupService`), `PrintSetu.Printing` (`PdfPig 0.1.16`, `PageRangeParser`, `DocumentInspector`, `PrinterCapabilityMatcher`, `TestPageGenerator`, `WindowsSpoolerPrintProvider`), `JobStateMachine`, integer-paise `PricingEngine`, transactional `JobEngine` with crash recovery, and `contracts/openapi/printsetu-v1.yaml`.
- **Phase 7:** Built responsive, offline-safe QR Customer Page (`src/web/customer-page/`, React `19.3.1`, Vite `8.4.6`, TypeScript `7.1.2`, Vitest `5.1.2`, Vanilla CSS archival-paper design system — zero external CDN/font dependencies). Implements full anonymous walk-in workflow: public shop profile + price guide, drag-and-drop/file picker (`PDF/JPG/JPEG/PNG`), real XHR upload progress bar, image thumbnail preview / PDF badge, server page count, print options (`B&W/Colour`, `Paper`, `Duplex`, `Orientation`, `Scaling`, `Copies`, `Page Range`), clearly labeled client estimate, idempotent `POST .../jobs` authoritative server quote confirmation, `409 quote_stale` handling, memorable job receipt + live expiring `X-Job-Token` status timeline (`sessionStorage` resume), and privacy footer. Wired optional static hosting (`PrintSetu:CustomerWebRoot`, strictly separate from vault/DB) in `PrintSetu.LocalService` and added `web-customer-page` job to `.github/workflows/ci.yml`.

## Current task
Await review / proceed to **Phase 8 (Shop Website — responsive public profile, services, pricing, gallery, QR/counter QR generation, and signed offline configuration export/import)**.

## Decisions
| Date | Decision | Rationale / reference |
|---|---|---|
| 2026-12-25 | Standalone PrintSetu product; local-first, cloud-optional | Product boundary |
| 2026-12-25 | `.NET 10 LTS` + WPF + `PrintSetu.LocalService` (Named Pipe IPC) | [ADR 0001](docs/decisions/0001-dotnet-10-lts-and-runtime-policy.md), [ADR 0002](docs/decisions/0002-windows-ui-and-service-process-boundary.md) |
| 2026-12-25 | SQLite + EF Core `10.0.16` (WAL, `synchronous=FULL`, integer paise) + UUID vault | [ADR 0003](docs/decisions/0003-sqlite-ef-core-and-document-vault.md) |
| 2026-12-25 | Hybrid local Wi-Fi TLS (cert pinning for Android staff; ACME DNS-01 for LAN QR) | [ADR 0004](docs/decisions/0004-local-wifi-tls-and-device-pairing.md) |
| 2026-12-25 | Permissive PDF/image pipeline (`PdfPig 0.1.16`, no AGPL) | [ADR 0005](docs/decisions/0005-document-rendering-and-licensing-policy.md) |
| 2026-12-25 | QR customer page uses Vanilla CSS + system font stack on React 19 / Vite 8 / TS 7 | Tiny `74.78 kB` gzipped JS bundle, 100% offline-safe on LAN |
| 2026-12-25 | Remote connectivity deferred to Phase 9 | [ADR 0007](docs/decisions/0007-remote-connectivity-deferred-strategy.md) |
| 2026-12-25 | India/INR, 24h retention, Cash+UPI QR first, AES-256-GCM backups | [ADR 0008](docs/decisions/0008-backup-encryption-and-retention-defaults.md) |

## Blockers and open questions
- [ ] LAN HTTPS TLS onboarding (`ADR 0004`) & real Android Chrome / iOS Safari QR tests pending hardware.
- [ ] `PrintSetu.Desktop` (`net10.0-windows` WPF) compile & UI launch pending Windows CI or Windows PC.
- [ ] Physical printer testing (**ADR 0009**) pending real printer models & Windows PC.
- [ ] Confirm whether `MASTER_PROMPT.md` has additional sections beyond the current 21 sections.
- [ ] Confirm minimum Android API level (proposed: API 26 / Android 8.0) (**before Phase 10**).

## Test evidence log
| Date | Component/build | Test | Result | Evidence / issue |
|---|---|---|---|---|
| 2026-12-25 | Phase 7 web unit tests | `pnpm test` (`vitest run`) | Pass | 4 passed, 0 failed (49 ms) |
| 2026-12-25 | Phase 7 web build | `tsc --noEmit && vite build` | Pass | `index.html` 0.40 kB gz, CSS 2.35 kB gz, JS 74.78 kB gz (233 ms) |
| 2026-12-25 | Phase 7 .NET build | `dotnet build src/windows/PrintSetu.CrossPlatform.slnf --no-restore -c Release` | Pass | 0 warnings, 0 errors across 9 projects |
| 2026-12-25 | Phase 7 .NET tests | `dotnet test src/windows/PrintSetu.CrossPlatform.slnf --no-build -c Release -m:1` | Pass | 80 passed, 0 failed, 0 skipped (49 Core + 18 Printing + 9 Data + 4 LocalService) |
| 2026-12-25 | Phase 7 live SPA + API | `PrintSetu.LocalService` serving `dist/` on `127.0.0.1:5151` | Pass | Migrations ran, `/health` returned `200 OK`, `/` served `index.html` (`200`, 659 B) |
| 2026-12-25 | Phase 7 hygiene check | `python3 scripts/check_repo_hygiene.py` | Pass | Checked 99 files OK |
| 2026-12-25 | Phase 7 mobile browsers | Android Chrome & iOS Safari over LAN | Not tested | Pending physical devices & LAN TLS cert setup |

## Change log
- 2026-12-25: Completed Phase 0–6; completed Phase 7 QR Customer Page, static SPA hosting & CI web job on branch `phase-7/qr-customer-web`.