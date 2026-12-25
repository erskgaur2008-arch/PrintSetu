# PrintSetu — Progress Tracker

**Current status:** Phase 4 complete on Linux (physical printer & WPF tests pending Windows hardware)  
**Last updated:** 2026-12-25  
**Source of truth:** Updated by the development agent after each meaningful task.

## Overall status

- [x] Phase 0 — Discovery and architecture (approved 2026-12-25)
- [x] Phase 1 — Repository foundation (branch `phase-1/repo-foundation`)
- [x] Phase 2 — Windows desktop and local service foundation (branch `phase-2/windows-foundation`; WPF compilation awaiting Windows runner/PC)
- [x] Phase 3 — SQLite and local storage (branch `phase-3/local-data`)
- [x] Phase 4 — Printer integration (branch `phase-4/printer-integration`; physical printing & ADR 0009 pending real Windows printers)
- [ ] Phase 5 — Durable job engine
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
- **Phase 0:** Inspected repository, verified toolchains and `.NET` lifecycle (`.NET 8`/`9` EOL Nov 10, 2026 → standardized on `.NET 10 LTS`), delivered approved architecture proposal, threat model, technology comparisons, and harmonized roadmap.
- **Phase 1:** Added root configs, ADRs `0001`–`0008`, OpenAPI workspace README, `scripts/check_repo_hygiene.py`, `.github/workflows/ci.yml`, and harmonized docs.
- **Phase 2:** Implemented `PrintSetu.sln` + `PrintSetu.CrossPlatform.slnf`, `PrintSetu.Contracts`, `PrintSetu.Core`, `PrintSetu.LocalService`, thin WPF `PrintSetu.Desktop` shell, unit/integration tests.
- **Phase 3:** Implemented `PrintSetu.Data` (`EF Core 10.0.16` + SQLite), 23 entities, `SqlitePragmaInterceptor`, pinned `dotnet-ef 10.0.16`, `InitialCreate` migration, `DocumentVault`, `RetentionService`, `AuditLogger`, `EncryptedBackupService`, wired live DB/vault health checks into `PrintSetu.LocalService`.
- **Phase 4:** Implemented `PrintSetu.Printing` (`net10.0`) with `PdfPig 0.1.16` (Apache-2.0): `IPrintProvider`, `SpoolerDispatchResult` safety invariants (`IsSafeToAutoRetry=false` on accepted/uncertain), `PageRangeParser`, `DocumentInspector` (real PDF page count/mm dimensions + header-only PNG/JPEG bomb protection), `PrinterCapabilityMatcher` (strict compatibility + shortest-queue safe load balancing), `TestPageGenerator` (self-contained A4 diagnostic PDF), `WindowsSpoolerPrintProvider` (`winspool.drv` P/Invoke, honest `"unavailable"` consumables), `UnsupportedPlatformPrintProvider`, and `PrintSetu.Printing.Tests`. Also diagnosed and fixed a real Linux `NamedPipeServerStream` `SharedServer` refcount-zero race in `IpcNamedPipeHostedService`.

## Current task
Await review / proceed to **Phase 5 (Durable Job Engine: Authoritative Pricing in Integer Paise, Job State Machine, Idempotent Acceptance, Persistent Queue & Restart Recovery)**.

## Decisions
| Date | Decision | Rationale / reference |
|---|---|---|
| 2026-12-25 | PrintSetu is a standalone product, separate from Ashiana Attendance | Product boundary |
| 2026-12-25 | Local-first; cloud optional | Shop must keep printing during internet/cloud outages |
| 2026-12-25 | Windows shop PC is the primary local print server | Direct access to Windows printer spooler |
| 2026-12-25 | Standardize on `.NET 10 LTS` (no EOL `.NET 8`/`9`) | [ADR 0001](docs/decisions/0001-dotnet-10-lts-and-runtime-policy.md) |
| 2026-12-25 | WPF thin shell + headless `PrintSetu.LocalService` (Named Pipe IPC) | [ADR 0002](docs/decisions/0002-windows-ui-and-service-process-boundary.md) |
| 2026-12-25 | SQLite + EF Core 10 (WAL, `synchronous=FULL`, integer paise) + UUID vault | [ADR 0003](docs/decisions/0003-sqlite-ef-core-and-document-vault.md) |
| 2026-12-25 | Hybrid local Wi-Fi TLS (cert pinning for Android staff; ACME DNS-01 for LAN QR) | [ADR 0004](docs/decisions/0004-local-wifi-tls-and-device-pairing.md) |
| 2026-12-25 | Permissive PDF/image pipeline (`PdfPig 0.1.16`, `Windows.Data.Pdf`/`PDFium`, `SkiaSharp`; no AGPL) | [ADR 0005](docs/decisions/0005-document-rendering-and-licensing-policy.md) |
| 2026-12-25 | Vite+React+TS+Tailwind web & Kotlin+Jetpack Compose (AGP 9.x) Android | [ADR 0006](docs/decisions/0006-web-and-android-client-stacks.md) |
| 2026-12-25 | Remote connectivity deferred to Phase 9 (after local-first MVP Phases 0–8) | [ADR 0007](docs/decisions/0007-remote-connectivity-deferred-strategy.md) |
| 2026-12-25 | India/INR, 24h configurable retention, Cash+UPI QR first, AES-256-GCM backups | [ADR 0008](docs/decisions/0008-backup-encryption-and-retention-defaults.md) |
| 2026-12-25 | Canonical phase numbering: Phases 0–18; repo name: `PrintSetu` | `PROJECT_PLAN.md` |
| 2026-12-25 | Direct UTF-8 pipe writes + pre-created next listener + drain wait | Eliminates broken-pipe & `SharedServer` refcount-zero reset races |
| 2026-12-25 | EF Core `10.0.16` + pinned local `dotnet-ef 10.0.16`; UTC epoch ms timestamps | Unambiguous numeric sorting/indexing in SQLite |
| 2026-12-25 | Keep `WindowsSpoolerPrintProvider` in `net10.0` behind `[SupportedOSPlatform("windows")]` | Compiled & analyzer-checked on both Linux and Windows |

## Blockers and open questions
- [ ] `PrintSetu.Desktop` (`net10.0-windows` WPF) compile & UI launch must be verified on Windows CI (`windows-latest`) or a Windows PC.
- [ ] Physical printer testing (**required before claiming any printer model supported**): confirm target make/model(s) and finalize GDI/XPS PDF rasterizer (`Windows.Data.Pdf` vs `PDFium`, **ADR 0009**).
- [ ] Confirm whether `MASTER_PROMPT.md` has additional sections beyond the current 21 sections.
- [ ] Confirm minimum Android API level (proposed: API 26 / Android 8.0) (**before Phase 10**).
- [ ] Confirm optional cloud provider (**before Phase 16 / ADR 0010**).

## Test evidence log
| Date | Component/build | Test | Result | Evidence / issue |
|---|---|---|---|---|
| 2026-12-25 | Phase 1 repo foundation | `python3 scripts/check_repo_hygiene.py` | Pass | Checked 24 files OK |
| 2026-12-25 | Phase 1 `.NET` SDK pin | `dotnet --version` | Pass | Resolved to `10.0.115` via `global.json` |
| 2026-12-25 | Phase 2 live Kestrel smoke test | `curl http://127.0.0.1:5149/health` & `/api/v1/system/info` | Pass | Loopback Kestrel returned `status: ok`, `mode: local-only`, `cloudEnabled: false` |
| 2026-12-25 | Phase 4 build | `dotnet build src/windows/PrintSetu.CrossPlatform.slnf --no-restore -c Release` | Pass | 0 warnings, 0 errors across 9 projects |
| 2026-12-25 | Phase 4 unit tests | `PrintSetu.Core.Tests` (`net10.0`) | Pass | 26 passed, 0 failed, 0 skipped (372 ms) |
| 2026-12-25 | Phase 4 printing tests | `PrintSetu.Printing.Tests` (`net10.0`) | Pass | 18 passed, 0 failed, 0 skipped (1 s); `PdfPig`, page ranges, PNG/JPEG bomb guard, routing, dispatch invariants |
| 2026-12-25 | Phase 4 data tests | `PrintSetu.Data.Tests` (`net10.0`) | Pass | 6 passed, 0 failed, 0 skipped (7 s); migrations, PRAGMAs, vault, retention, audit, encrypted backup |
| 2026-12-25 | Phase 4 service tests (5x stress) | `PrintSetu.LocalService.Tests` (`net10.0`) | Pass | 5/5 consecutive runs passed (3/3 each); fixed `SharedServer` refcount-zero IPC race |
| 2026-12-25 | Phase 4 WPF & Windows spooler | `PrintSetu.Desktop` / real physical printer | Not tested | Linux VM has no WPF SDK or physical Windows printers |

## Change log
- 2026-12-25: Created initial project tracking file. No code or tests implied.
- 2026-12-25: Phase 0 approved; completed Phase 1 repository foundation on branch `phase-1/repo-foundation`.
- 2026-12-25: Completed Phase 2 Windows desktop & local service foundation on branch `phase-2/windows-foundation`.
- 2026-12-25: Completed Phase 3 SQLite schema, EF Core 10 migrations, vault, retention, audit & encrypted backups on branch `phase-3/local-data`.
- 2026-12-25: Completed Phase 4 printer integration, `PdfPig` inspection, capability matching, test-page PDF generator & `WindowsSpoolerPrintProvider` on branch `phase-4/printer-integration`.