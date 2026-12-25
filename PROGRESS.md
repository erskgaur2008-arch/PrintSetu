# PrintSetu — Progress Tracker

**Current status:** Phase 6 complete on Linux (LAN TLS cert onboarding, WPF & physical printers pending Windows/device tests)  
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
- [ ] Phase 7 — QR customer page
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
- **Phase 0–5:** Foundation, ADRs `0001`–`0008`, `.NET 10 LTS` solution, `PrintSetu.LocalService` (Kestrel + Named Pipe IPC + refcount/drain fixes), thin WPF shell, `PrintSetu.Data` (EF Core `10.0.16` + SQLite, 23 entities, `InitialCreate` migration, `DocumentVault`, `RetentionService`, `AuditLogger`, `EncryptedBackupService`), `PrintSetu.Printing` (`PdfPig 0.1.16`, `PageRangeParser`, `DocumentInspector`, `PrinterCapabilityMatcher`, `TestPageGenerator`, `WindowsSpoolerPrintProvider`), `JobStateMachine`, integer-paise `PricingEngine`, and transactional `JobEngine` with crash recovery.
- **Phase 6:** Added versioned REST API v1 DTOs (`ApiContracts.cs`), `create_pairing_code` Named Pipe IPC command, `PairingAndTokenService` (one-time 8-char hashed CSPRNG pairing codes with 5-attempt lockout, SHA-256 hashed 30-day device bearer tokens with immediate revocation, HMAC-SHA256 upload tokens binding documents to `(shopId, documentId)`), `PrintSetuApiEndpoints` (`/api/v1/auth/pair`, `/api/v1/public/shops/{slug}`, streaming uploads, idempotent jobs, scoped `X-Job-Token` accept/status, and RBAC `/api/v1/staff/*` for `readonly`/`counter`/`admin`), ASP.NET Core rate limiting + baseline security headers (`nosniff`, `DENY`, `no-referrer`, `no-store`), `contracts/openapi/printsetu-v1.yaml`, and 14-step E2E `ApiSecurityAndWorkflowTests`.

## Current task
Await review / proceed to **Phase 7 (QR Customer Page — Vite + React + TypeScript + Tailwind responsive browser workflow)**.

## Decisions
| Date | Decision | Rationale / reference |
|---|---|---|
| 2026-12-25 | Standalone PrintSetu product; local-first, cloud-optional | Product boundary |
| 2026-12-25 | `.NET 10 LTS` + WPF + `PrintSetu.LocalService` (Named Pipe IPC) | [ADR 0001](docs/decisions/0001-dotnet-10-lts-and-runtime-policy.md), [ADR 0002](docs/decisions/0002-windows-ui-and-service-process-boundary.md) |
| 2026-12-25 | SQLite + EF Core `10.0.16` (WAL, `synchronous=FULL`, integer paise) + UUID vault | [ADR 0003](docs/decisions/0003-sqlite-ef-core-and-document-vault.md) |
| 2026-12-25 | Hybrid local Wi-Fi TLS (cert pinning for Android staff; ACME DNS-01 for LAN QR) | [ADR 0004](docs/decisions/0004-local-wifi-tls-and-device-pairing.md) |
| 2026-12-25 | Permissive PDF/image pipeline (`PdfPig 0.1.16`, no AGPL) | [ADR 0005](docs/decisions/0005-document-rendering-and-licensing-policy.md) |
| 2026-12-25 | Vite+React+TS+Tailwind web & Kotlin+Jetpack Compose (AGP 9.x) Android | [ADR 0006](docs/decisions/0006-web-and-android-client-stacks.md) |
| 2026-12-25 | Remote connectivity deferred to Phase 9 | [ADR 0007](docs/decisions/0007-remote-connectivity-deferred-strategy.md) |
| 2026-12-25 | India/INR, 24h retention, Cash+UPI QR first, AES-256-GCM backups | [ADR 0008](docs/decisions/0008-backup-encryption-and-retention-defaults.md) |
| 2026-12-25 | HMAC-signed upload tokens bind `documentId` to originating upload session | Prevents cross-customer document theft on shared shop Wi-Fi |

## Blockers and open questions
- [ ] LAN HTTPS TLS onboarding (`ADR 0004`) must be validated on real Android Chrome & iOS Safari before exposing non-loopback LAN bind.
- [ ] `PrintSetu.Desktop` (`net10.0-windows` WPF) compile & UI launch pending Windows CI (`windows-latest`) or Windows PC.
- [ ] Physical printer testing (**ADR 0009**) pending real printer models & Windows PC.
- [ ] Confirm whether `MASTER_PROMPT.md` has additional sections beyond the current 21 sections.
- [ ] Confirm minimum Android API level (proposed: API 26 / Android 8.0) (**before Phase 10**).

## Test evidence log
| Date | Component/build | Test | Result | Evidence / issue |
|---|---|---|---|---|
| 2026-12-25 | Phase 6 build | `dotnet build src/windows/PrintSetu.CrossPlatform.slnf --no-restore -c Release` | Pass | 0 warnings, 0 errors across 9 projects |
| 2026-12-25 | Phase 6 core unit tests | `PrintSetu.Core.Tests` (`net10.0`) | Pass | 49 passed, 0 failed, 0 skipped (188 ms) |
| 2026-12-25 | Phase 6 printing unit tests | `PrintSetu.Printing.Tests` (`net10.0`) | Pass | 18 passed, 0 failed, 0 skipped (670 ms) |
| 2026-12-25 | Phase 6 data + job engine | `PrintSetu.Data.Tests` (`net10.0`) | Pass | 9 passed, 0 failed, 0 skipped (6 s) |
| 2026-12-25 | Phase 6 API + security E2E | `PrintSetu.LocalService.Tests` (`net10.0`) | Pass | 4 passed, 0 failed, 0 skipped (6 s); spoof upload, hijack token, idempotency, stale quote, pairing replay, RBAC 403, revocation 401 |
| 2026-12-25 | Phase 6 OpenAPI YAML | `ruby -ryaml -e "YAML.load_file('contracts/openapi/printsetu-v1.yaml')..."` | Pass | Valid YAML syntax |
| 2026-12-25 | Phase 6 WPF & physical printers | `PrintSetu.Desktop` / Windows Spooler | Not tested | Linux VM has no WPF SDK or physical printers |

## Change log
- 2026-12-25: Phase 0 approved; Phase 1 repo foundation; Phase 2 desktop/service foundation; Phase 3 SQLite/vault/audit/backup; Phase 4 printing pipeline; Phase 5 durable job engine; Phase 6 local authenticated API v1, pairing, RBAC, upload tokens, rate limiting & OpenAPI contract on branch `phase-6/local-api`.