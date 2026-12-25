# PrintSetu — Progress Tracker

**Current status:** Phase 9 complete (security review, E2EE envelope crypto & disabled-by-default relay adapter; live relay deployment deferred to Phase 16)  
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
- [x] Phase 9 — Remote access security review, E2EE crypto & adapter (branch `phase-9/remote-access`; live external relay deferred to Phase 16)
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
- **Phase 0–8 (Milestone A software complete):** Repository foundation, ADRs `0001`–`0008`, `.NET 10 LTS` solution, `PrintSetu.LocalService` (Kestrel + Named Pipe IPC + pairing/RBAC/HMAC upload tokens + rate limits + security headers), thin WPF shell, `PrintSetu.Data` (EF Core `10.0.16` + SQLite, 23 entities, `InitialCreate`, `DocumentVault`, `RetentionService`, `AuditLogger`, `EncryptedBackupService`), `PrintSetu.Printing` (`PdfPig 0.1.16`, `PageRangeParser`, `DocumentInspector`, `PrinterCapabilityMatcher`, `TestPageGenerator`, `WindowsSpoolerPrintProvider`), `JobStateMachine`, integer-paise `PricingEngine`, transactional `JobEngine` with crash recovery, OpenAPI `v1` spec, QR Customer Page (`src/web/customer-page/`), and Shop Website (`src/web/shop-site/`) with local QR generation & `ECDSA-P256-SHA256` signed offline config export/import.
- **Phase 9:** Authored [ADR 0011](docs/decisions/0011-remote-relay-architecture-and-security-review.md) (comparing outbound `WSS` relay vs WebRTC/TURN vs rejected port-forwarding), added `RemoteContracts.cs`, implemented `RemoteEnvelopeCrypto` (`ECDH P-256` ephemeral + `HKDF-SHA256` + `AES-256-GCM` with AAD binding + clock-skew replay check + `wss://`-only settings validator), added `IRemoteRelayClient` + `DisabledRemoteRelayClient` (default cloud-off adapter), exposed honest `GET /api/v1/staff/remote/status` (`externalNetworkVerified: false`), and added `RemoteEnvelopeCryptoTests` + API status test.

## Current task
Await review / proceed to **Phase 10–12 (Native Kotlin / Jetpack Compose Android Monorepo — shared `:core:*` modules + Customer, Counter, and Admin apps)**.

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
| 2026-12-25 | India/INR, 24h retention, Cash+UPI QR first, AES-256-GCM backups | [ADR 0008](docs/decisions/0008-backup-encryption-and-retention-defaults.md) |

## Blockers and open questions
- [ ] Remote printing is **NOT yet verified** on an external cellular network (awaits Phase 16 PrintSetu-owned relay deployment).
- [ ] LAN HTTPS TLS onboarding (`ADR 0004`) & real Android Chrome / iOS Safari QR tests pending physical devices.
- [ ] `PrintSetu.Desktop` (`net10.0-windows` WPF) compile & UI launch pending Windows CI or Windows PC.
- [ ] Physical printer testing (**ADR 0009**) pending real printer models & Windows PC.
- [ ] Confirm minimum Android API level (proposed: API 26 / Android 8.0) before **Phase 10**.

## Test evidence log
| Date | Component/build | Test | Result | Evidence / issue |
|---|---|---|---|---|
| 2026-12-25 | Phase 9 `.NET` build | `dotnet build src/windows/PrintSetu.CrossPlatform.slnf --no-restore -c Release` | Pass | 0 warnings, 0 errors across 9 projects |
| 2026-12-25 | Phase 9 core unit tests | `PrintSetu.Core.Tests` (`net10.0`) | Pass | 56 passed, 0 failed, 0 skipped (213 ms — incl. E2EE ECDH/GCM crypto & `wss://` validator) |
| 2026-12-25 | Phase 9 printing tests | `PrintSetu.Printing.Tests` (`net10.0`) | Pass | 18 passed, 0 failed, 0 skipped (788 ms) |
| 2026-12-25 | Phase 9 data + job engine | `PrintSetu.Data.Tests` (`net10.0`) | Pass | 9 passed, 0 failed, 0 skipped (7 s) |
| 2026-12-25 | Phase 9 API + security E2E | `PrintSetu.LocalService.Tests` (`net10.0`) | Pass | 4 passed, 0 failed, 0 skipped (7 s — incl. `/remote/status`) |
| 2026-12-25 | Phase 8 web tests | `customer-page` + `shop-site` Vitest | Pass | 4/4 + 4/4 passed (unchanged in Phase 9) |
| 2026-12-25 | Phase 9 hygiene check | `python3 scripts/check_repo_hygiene.py` | Pass | Checked 116 files OK |
| 2026-12-25 | External cellular relay | Live remote printing test | Not tested | No cloud relay deployed yet (Phase 16) |

## Change log
- 2026-12-25: Completed Phase 0–8; completed Phase 9 remote connectivity security review (`ADR 0011`), `RemoteEnvelopeCrypto`, `DisabledRemoteRelayClient` & `/api/v1/staff/remote/status` on branch `phase-9/remote-access`.