# PrintSetu — Progress Tracker

**Current status:** Phase 5 complete on Linux (physical printer & WPF tests pending Windows hardware)  
**Last updated:** 2026-12-25  
**Source of truth:** Updated by the development agent after each meaningful task.

## Overall status

- [x] Phase 0 — Discovery and architecture (approved 2026-12-25)
- [x] Phase 1 — Repository foundation (branch `phase-1/repo-foundation`)
- [x] Phase 2 — Windows desktop and local service foundation (branch `phase-2/windows-foundation`; WPF compilation awaiting Windows runner/PC)
- [x] Phase 3 — SQLite and local storage (branch `phase-3/local-data`)
- [x] Phase 4 — Printer integration (branch `phase-4/printer-integration`; physical printing & ADR 0009 pending real Windows printers)
- [x] Phase 5 — Durable job engine (branch `phase-5/job-engine`)
- [ ] Phase 6 — Local authenticated API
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
- **Phase 0–4:** Repository foundation, ADRs `0001`–`0008`, `.NET 10 LTS` solution, `PrintSetu.LocalService` (loopback Kestrel + Named Pipe IPC + refcount/drain fixes), thin WPF shell, `PrintSetu.Data` (EF Core `10.0.16` + SQLite, 23 entities, `InitialCreate` migration, `DocumentVault`, `RetentionService`, `AuditLogger`, `EncryptedBackupService`), and `PrintSetu.Printing` (`PdfPig 0.1.16`, `PageRangeParser`, `DocumentInspector`, `PrinterCapabilityMatcher`, `TestPageGenerator`, `WindowsSpoolerPrintProvider`).
- **Phase 5:** Added canonical shared `JobStatusCodes` in `PrintSetu.Contracts`, `JobStateMachine` (strict allowed transitions, immutable terminal states, blocks blind retry from `spooler_uncertain`), integer-paise `PricingEngine` (counter override precedence, minimum charge, capped discount, inclusive/exclusive basis-point tax with half-away-from-zero rounding), transactional `JobEngine` (`CreateOrGetQuotedJobAsync` idempotency + server PDF inspection + hashed CSPRNG tokens, `AcceptQuoteAndQueueAsync` stale/tamper/expiry protection, `DispatchNextQueuedJobAsync` landing in `awaiting_operator_confirmation` instead of `completed`, `ConfirmPhysicalCompletionAsync`, `CancelJobAsync`, `RecoverAfterRestartAsync` moving stuck `processing` jobs safely to `spooler_uncertain` with hold enabled), wired startup recovery into `PrintSetu.LocalService`, and added `JobEngineCoreTests` + `JobEngineIntegrationTests`.

## Current task
Await review / proceed to **Phase 6 (Local Authenticated API, Pairing/RBAC, OpenAPI `v1` Contract, Rate Limits, Streaming Upload Endpoints & Job Status Scopes)**.

## Decisions
| Date | Decision | Rationale / reference |
|---|---|---|
| 2026-12-25 | PrintSetu is a standalone product, separate from Ashiana Attendance | Product boundary |
| 2026-12-25 | Local-first; cloud optional | Shop must keep printing during internet/cloud outages |
| 2026-12-25 | Standardize on `.NET 10 LTS` (no EOL `.NET 8`/`9`) | [ADR 0001](docs/decisions/0001-dotnet-10-lts-and-runtime-policy.md) |
| 2026-12-25 | WPF thin shell + headless `PrintSetu.LocalService` (Named Pipe IPC) | [ADR 0002](docs/decisions/0002-windows-ui-and-service-process-boundary.md) |
| 2026-12-25 | SQLite + EF Core 10 (WAL, `synchronous=FULL`, integer paise) + UUID vault | [ADR 0003](docs/decisions/0003-sqlite-ef-core-and-document-vault.md) |
| 2026-12-25 | Hybrid local Wi-Fi TLS (cert pinning for Android staff; ACME DNS-01 for LAN QR) | [ADR 0004](docs/decisions/0004-local-wifi-tls-and-device-pairing.md) |
| 2026-12-25 | Permissive PDF/image pipeline (`PdfPig 0.1.16`, `Windows.Data.Pdf`/`PDFium`, `SkiaSharp`; no AGPL) | [ADR 0005](docs/decisions/0005-document-rendering-and-licensing-policy.md) |
| 2026-12-25 | Vite+React+TS+Tailwind web & Kotlin+Jetpack Compose (AGP 9.x) Android | [ADR 0006](docs/decisions/0006-web-and-android-client-stacks.md) |
| 2026-12-25 | Remote connectivity deferred to Phase 9 | [ADR 0007](docs/decisions/0007-remote-connectivity-deferred-strategy.md) |
| 2026-12-25 | India/INR, 24h configurable retention, Cash+UPI QR first, AES-256-GCM backups | [ADR 0008](docs/decisions/0008-backup-encryption-and-retention-defaults.md) |
| 2026-12-25 | Crash recovery moves stuck `processing` jobs to `spooler_uncertain` with `IsHoldEnabled=true` | Prevents duplicate prints and premature document deletion |

## Blockers and open questions
- [ ] `PrintSetu.Desktop` (`net10.0-windows` WPF) compile & UI launch must be verified on Windows CI (`windows-latest`) or a Windows PC.
- [ ] Physical printer testing (**required before claiming any printer model supported**): confirm target make/model(s) and finalize GDI/XPS PDF rasterizer (**ADR 0009**).
- [ ] Confirm whether `MASTER_PROMPT.md` has additional sections beyond the current 21 sections.
- [ ] Confirm minimum Android API level (proposed: API 26 / Android 8.0) (**before Phase 10**).
- [ ] Confirm optional cloud provider (**before Phase 16 / ADR 0010**).

## Test evidence log
| Date | Component/build | Test | Result | Evidence / issue |
|---|---|---|---|---|
| 2026-12-25 | Phase 5 build | `dotnet build src/windows/PrintSetu.CrossPlatform.slnf --no-restore -c Release` | Pass | 0 warnings, 0 errors across 9 projects |
| 2026-12-25 | Phase 5 core unit tests | `PrintSetu.Core.Tests` (`net10.0`) | Pass | 49 passed, 0 failed, 0 skipped (59 s under parallel load) |
| 2026-12-25 | Phase 5 printing unit tests | `PrintSetu.Printing.Tests` (`net10.0`) | Pass | 18 passed, 0 failed, 0 skipped (1 s) |
| 2026-12-25 | Phase 5 service integration | `PrintSetu.LocalService.Tests` (`net10.0`) | Pass | 3 passed, 0 failed, 0 skipped; startup runs `RecoverAfterRestartAsync` |
| 2026-12-25 | Phase 5 data + job engine | `PrintSetu.Data.Tests` (`net10.0`) | Pass | 9 passed, 0 failed, 0 skipped (17 s); idempotency, stale quote, token hash, operator confirm, cancel, timeout hold, crash recovery, colour mismatch |
| 2026-12-25 | Phase 5 WPF & Windows spooler | `PrintSetu.Desktop` / real physical printer | Not tested | Linux VM has no WPF SDK or physical Windows printers |

## Change log
- 2026-12-25: Phase 0 approved; Phase 1 repo foundation; Phase 2 desktop/service foundation; Phase 3 SQLite/vault/audit/backup; Phase 4 printing pipeline; Phase 5 durable job engine, integer-paise pricing & crash recovery on branch `phase-5/job-engine`.