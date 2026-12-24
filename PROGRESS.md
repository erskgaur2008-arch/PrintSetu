# PrintSetu — Progress Tracker

**Current status:** Phase 3 complete on Linux (WPF build pending Windows runner/PC)  
**Last updated:** 2026-12-25  
**Source of truth:** Updated by the development agent after each meaningful task.

## Overall status

- [x] Phase 0 — Discovery and architecture (approved 2026-12-25)
- [x] Phase 1 — Repository foundation (branch `phase-1/repo-foundation`)
- [x] Phase 2 — Windows desktop and local service foundation (branch `phase-2/windows-foundation`; WPF compilation awaiting Windows runner/PC)
- [x] Phase 3 — SQLite and local storage (branch `phase-3/local-data`)
- [ ] Phase 4 — Printer integration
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
- **Phase 1:** Added root configs (`README.md`, `.gitignore`, `.editorconfig`, `global.json`, `Directory.Build.props`, `Directory.Packages.props`), ADRs `0001`–`0008`, OpenAPI workspace README, `scripts/check_repo_hygiene.py`, `.github/workflows/ci.yml`, and harmonized docs.
- **Phase 2:** Implemented `PrintSetu.sln` + `PrintSetu.CrossPlatform.slnf`, `PrintSetu.Contracts`, `PrintSetu.Core`, `PrintSetu.LocalService` (loopback Kestrel + Windows Service hosting + ACL-hardened Named Pipe IPC), thin WPF `PrintSetu.Desktop` shell, unit/integration tests.
- **Phase 3:** Implemented `PrintSetu.Data` (`EF Core 10.0.16` + SQLite), 23 entities (money in integer minor units / paise, UTC epoch ms, unique idempotency & FK constraints), `SqlitePragmaInterceptor` (`WAL`, `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`, `temp_store=MEMORY`), pinned repo-local `dotnet-ef 10.0.16` (`dotnet-tools.json`), generated `InitialCreate` migration, `DocumentVault` (opaque UUID keys, magic-byte validation, streaming byte caps, path-traversal guard, Windows ACL / POSIX `0700`/`0600`), `RetentionService` (protects active, uncertain, failed, and held job docs), `AuditLogger` (append-only with sensitive-key redaction), `EncryptedBackupService` (SQLite Online Backup API + AES-256-GCM + PBKDF2-SHA256 600k iterations + verified isolated restore), wired real DB/vault health checks into `PrintSetu.LocalService`, and added `PrintSetu.Data.Tests`.

## Current task
Await review / proceed to **Phase 4 (Printer Discovery, `IPrintProvider`, PDF Inspection with `PdfPig`, and Windows Spooler Adapter)**.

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
| 2026-12-25 | Permissive PDF/image pipeline (`PdfPig`, `Windows.Data.Pdf`/`PDFium`, `SkiaSharp`; no AGPL) | [ADR 0005](docs/decisions/0005-document-rendering-and-licensing-policy.md) |
| 2026-12-25 | Vite+React+TS+Tailwind web & Kotlin+Jetpack Compose (AGP 9.x) Android | [ADR 0006](docs/decisions/0006-web-and-android-client-stacks.md) |
| 2026-12-25 | Remote connectivity deferred to Phase 9 (after local-first MVP Phases 0–8) | [ADR 0007](docs/decisions/0007-remote-connectivity-deferred-strategy.md) |
| 2026-12-25 | India/INR, 24h configurable retention, Cash+UPI QR first, AES-256-GCM backups | [ADR 0008](docs/decisions/0008-backup-encryption-and-retention-defaults.md) |
| 2026-12-25 | Canonical phase numbering: Phases 0–18; repo name: `PrintSetu` | `PROJECT_PLAN.md` |
| 2026-12-25 | Direct UTF-8 byte writes on Named Pipes instead of `StreamWriter.DisposeAsync` | Avoids `IOException: Pipe is broken` on peer disconnect |
| 2026-12-25 | EF Core `10.0.16` + pinned local `dotnet-ef 10.0.16`; UTC epoch ms timestamps | Unambiguous numeric sorting/indexing in SQLite |

## Blockers and open questions
- [ ] `PrintSetu.Desktop` (`net10.0-windows` WPF) compile & UI launch must be verified on Windows CI (`windows-latest`) or a Windows PC.
- [ ] Confirm initial physical printer makes/models and Windows test PC (**required before Phase 4 hardware exit**).
- [ ] Confirm PDF rasterizer (`Windows.Data.Pdf` vs `PDFium`) during hardware verification (**Phase 4 / ADR 0009**).
- [ ] Confirm whether `MASTER_PROMPT.md` has additional sections beyond the current 21 sections.
- [ ] Confirm minimum Android API level (proposed: API 26 / Android 8.0) (**before Phase 10**).
- [ ] Confirm optional cloud provider (**before Phase 16 / ADR 0010**).

## Test evidence log
| Date | Component/build | Test | Result | Evidence / issue |
|---|---|---|---|---|
| 2026-12-25 | Phase 1 repo foundation | `python3 scripts/check_repo_hygiene.py` | Pass | Checked 24 files OK |
| 2026-12-25 | Phase 1 `.NET` SDK pin | `dotnet --version` | Pass | Resolved to `10.0.115` via `global.json` |
| 2026-12-25 | Phase 1 CI YAML | `ruby -ryaml -e "YAML.load_file('.github/workflows/ci.yml')..."` | Pass | Valid YAML syntax |
| 2026-12-25 | Phase 2 live Kestrel smoke test | `curl http://127.0.0.1:5149/health` & `/api/v1/system/info` | Pass | Loopback Kestrel returned `status: ok`, `mode: local-only`, `cloudEnabled: false` |
| 2026-12-25 | Phase 3 build | `dotnet build src/windows/PrintSetu.CrossPlatform.slnf --no-restore -c Release` | Pass | 0 warnings, 0 errors across 7 projects |
| 2026-12-25 | Phase 3 unit tests | `PrintSetu.Core.Tests` (`net10.0`) | Pass | 26 passed, 0 failed, 0 skipped (258 ms) |
| 2026-12-25 | Phase 3 service tests | `PrintSetu.LocalService.Tests` (`net10.0`) | Pass | 3 passed, 0 failed, 0 skipped (3 s); `/health` verifies live SQLite & vault `ok` |
| 2026-12-25 | Phase 3 data tests | `PrintSetu.Data.Tests` (`net10.0`) | Pass | 6 passed, 0 failed, 0 skipped (6 s); migrations, PRAGMAs, idempotency/FKs, vault, retention, audit redaction, AES-256-GCM backup/restore |
| 2026-12-25 | Phase 3 WPF build | `PrintSetu.Desktop` (`net10.0-windows`) | Not tested | Linux VM cannot compile/run WPF; queued for `windows-latest` CI |

## Change log
- 2026-12-25: Created initial project tracking file. No code or tests implied.
- 2026-12-25: Phase 0 approved; completed Phase 1 repository foundation on branch `phase-1/repo-foundation`.
- 2026-12-25: Completed Phase 2 Windows desktop & local service foundation on branch `phase-2/windows-foundation`.
- 2026-12-25: Completed Phase 3 SQLite schema, EF Core 10 migrations, DocumentVault, RetentionService, AuditLogger, and EncryptedBackupService on branch `phase-3/local-data`.