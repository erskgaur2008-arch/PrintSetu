# PrintSetu — Progress Tracker

**Current status:** **`v0.2.0` released** (`f50cef0`) — Phases 0–18 software complete, Cloud Super Admin & Shop Portal live on Cloud Run + Firestore (`asia-east1`), persistently signed Android APKs (`app-*-release.apk`), and SHA-256-verified in-app updates shipped. Physical printer validation, Windows Authenticode signing, Play Store distribution, external 4G/5G relay, and external security review remain open before broad commercial rollout.  
**Last updated:** 2026-12-26  
**Source of truth:** Updated by the development agent after each meaningful task.

## Overall status

- [x] Phase 0 — Discovery and architecture (approved 2026-12-25)
- [x] Phase 1 — Repository foundation (PR #1)
- [x] Phase 2 — Windows desktop and local service foundation (PR #1–#2; MSI compiles & smoke-tests cleanly on `windows-latest`)
- [x] Phase 3 — SQLite and local storage (PR #1, #3–#4)
- [x] Phase 4 — Printer integration (PR #5–#6; `Windows.Data.Pdf` + GDI raster adapter bundled in MSI; physical printer matrix pending)
- [x] Phase 5 — Durable job engine (PR #1)
- [x] Phase 6 — Local authenticated API (PR #1, #18, #27)
- [x] Phase 7 — QR customer page (PR #1, #8–#13, #16, #29–#32; live on GitHub Pages)
- [x] Phase 8 — Shop website & public product site (PR #8, #14, #21, #24–#27, #29–#32, #35; live on GitHub Pages)
- [x] Phase 9 — Remote access security review, E2EE crypto & adapter (`ADR 0011`; live external 4G/5G relay deferred)
- [x] Phase 10 — Customer Android *(retired 2026-12-26 in PR #7; customer QR browser page only — no customer APK)*
- [x] Phase 11 — Counter Android (`src/android/app-counter`, signed `v0.2.0` release APK with in-app updater)
- [x] Phase 12 — Admin Android (`src/android/app-admin`, signed `v0.2.0` release APK with in-app updater)
- [x] Phase 13 — Photo, ID card & form tools (15 photo presets + custom mm + 6 paper sheets, on-device AI passport BG remover, portrait/landscape ID card auto-crop + manual brightness/contrast/sharpness, batch Name & Date photos, KB file compressor, signature crop/compress; PR #9–#14, #16, #29–#32)
- [x] Phase 14 — Photocopy & scan studio (Scan Mode, PDF Editor, Enhance, Resume Maker; PR #14)
- [x] Phase 15 — Operations, loyalty, billing and reports (`UpiQrPayloadBuilder`, `BillingService`, `LoyaltyService`, `ReportsService`, `OperationsEndpoints`)
- [x] Phase 16 — Optional cloud & SaaS licensing (Cloud Run + Firestore `printsetu-admin-cloud` & `printsetu-admin-db`, `erskgaur2008@gmail.com` allowlist, shop login/password, PC sync snapshots, `app-superadmin` signed APK with two-way pairing-code sync; PR #15, #17–#20, #23, #27–#28, #34)
- [x] Phase 17 — Hardening and acceptance (`audit_licenses_and_readiness.py`, `check_repo_hygiene.py`, Gitleaks, Firestore rules security audits, pairing endpoint audit)
- [x] Phase 18 — Release (`v0.2.0` published — self-contained Windows `0.2.0.0` MSI + persistently signed Android release APKs + `SHA256SUMS.txt` + SHA-256-verified in-app updater; PR #33, #35)

## Completed work
- **Live Deployed Services:**
  - **Public Product Website:** `https://erskgaur2008-arch.github.io/PrintSetu/product/` (Super Admin intentionally omitted from public site; PR #21, #24–#26, #35)
  - **Customer QR Page:** `https://erskgaur2008-arch.github.io/PrintSetu/`
  - **Shop Website & Synced Dashboard:** `https://erskgaur2008-arch.github.io/PrintSetu/site/`
  - **Private Cloud Super Admin Console & API:** `https://printsetu-admin-cloud-556215778605.asia-east1.run.app` (revision `printsetu-admin-cloud-00006-8r4`, `asia-east1`, Firestore `printsetu-admin-db`, ruleset `97c075ad-2a61-4481-b7b1-36dd612564e6`)
  - **Latest Release:** [`v0.2.0`](https://github.com/erskgaur2008-arch/PrintSetu/releases/tag/v0.2.0) (run `52014076584`, `isPrerelease: false`, persistent APK signer SHA-256 `976d578fc598a2577df470b7f1f2180fc055fc1cd2a14209e98445a2f72fcdba`)
- **Customer & Shop Imaging/Document Tools (PR #9–#14, #16, #29–#32):**
  - Passport & multi-size photo printing (15 presets + custom `W×H mm`, 6 sheets: `4×6`, `5×7`, `6×8`, `8×10`, `A4`, `A3`) synced across Web, Windows Core, and Android.
  - On-device AI passport background removal & doc auto-crop/enhance.
  - ID Card Front+Back A4 layout with top-centre placement, 3-stage landscape/portrait auto-crop on busy/textured backgrounds, manual quad editor, brightness/contrast/sharpness sliders, Crisp Xerox preset, and face-preserving B&W copy mode.
  - Studio tools: PDF Editor, Scan Mode, Enhance, Resume Maker, Batch Name & Date Photos (`.ZIP`), File Compressor in KB (JPG/PNG/WebP/BMP + safe classic-xref PDF), and Signature Crop & Compress (`SSC`, `UPSC/IBPS`, `PAN`, Custom).
- **Super Admin, Shop Activation & Live Two-Way Sync (PR #15, #17–#20, #23, #27–#28, #34):**
  - Offline ECDSA P-256 `PSETU1.` license signing/verification across Web, Windows, and Android (private keys never uploaded).
  - Strict 3-layer Super Admin restriction to verified `erskgaur2008@gmail.com`.
  - Shop Login ID & password (`scrypt` salted hash, lockout, IP rate limit, opaque SHA-256 sessions) + anonymized Windows PC operational sync dashboard (`PSYN_` tokens).
  - Redesigned dark-emerald executive Super Admin Console UI + one-time 5-minute pairing code (`PSADM_` revocable device token) for live two-way Cloud ↔ Android Super Admin sync (confirmed working on physical phone screenshot showing `Cloud synced` & `Shops (1)`).
- **Brand, Updates & Signed Releases (PR #21–#22, #33, #35):**
  - Official PrintSetu logo across web portals, Windows Desktop, and all Android launcher icons.
  - SHA-256-verified in-app updates via GitHub Releases on Windows (`AppUpdateService.cs` + `PrintSetu.Desktop` Updates tab) and all 3 Android apps (`AppUpdateClient.kt` + `FileProvider`).
  - Persistent Android release signing keystore in GitHub Actions Secrets (`PRINTSETU_KEYSTORE_*`), `versionCode = 2` / `versionName = "0.2.0"`, and Windows `0.2.0.0`.

## Current task
Project documentation synchronized through PR #35 / `v0.2.0`. Ready for next commercial priority (hardware print testing, Authenticode MSI signing, Play Store `.aab` setup, 4G/5G remote relay, or billing/UPI workflow).

## Decisions
| Date | Decision | Rationale / reference |
|---|---|---|
| 2026-12-25 | Standalone PrintSetu product; local-first, cloud-optional | Product boundary |
| 2026-12-25 | `.NET 10 LTS` + WPF + `PrintSetu.LocalService` (Named Pipe IPC) | [ADR 0001](docs/decisions/0001-dotnet-10-lts-and-runtime-policy.md), [ADR 0002](docs/decisions/0002-windows-ui-and-service-process-boundary.md) |
| 2026-12-25 | SQLite + EF Core `10.0.16` (WAL, `synchronous=FULL`, integer paise) + UUID vault | [ADR 0003](docs/decisions/0003-sqlite-ef-core-and-document-vault.md) |
| 2026-12-25 | Hybrid local Wi-Fi TLS (cert pinning for Android staff; ACME DNS-01 for LAN QR) | [ADR 0004](docs/decisions/0004-local-wifi-tls-and-device-pairing.md) |
| 2026-12-25 | Permissive PDF/image pipeline (`PdfPig 0.1.16`, no AGPL) | [ADR 0005](docs/decisions/0005-document-rendering-and-licensing-policy.md) |
| 2026-12-25 | Static React 19 / Vite / TS + Vanilla CSS for web apps | Tiny offline-safe bundles, zero CDN dependencies |
| 2026-12-25 | Portable offline shop profile & `PSETU1.` license signing via `ECDSA-P256-SHA256` | Verifiable identically in `.NET 10`, Web Crypto, and Android JVM |
| 2026-12-25 | Outbound `wss://` relay + `ECDH P-256`/`AES-256-GCM` E2EE; disabled by default | [ADR 0011](docs/decisions/0011-remote-relay-architecture-and-security-review.md) |
| 2026-12-25 | Android monorepo: `AGP 8.5.2`, `Kotlin 2.0.21`, Compose BOM `2024.12.01`, `minSdk 26` | Builds cleanly with persistent release signing |
| 2026-12-26 | Customer QR browser only (no customer APK, no customer login) | PR #7 |
| 2026-12-26 | Hide Super Admin app & Cloud Super Admin from public website | PR #26 |
| 2026-12-26 | Cloud ↔ Android Super Admin sync via single-use 5-min pairing code + revocable SHA-256-hashed `PSADM_` token | PR #34 |
| 2026-12-26 | Persistent release keystore in GitHub Secrets + `v0.2.0` (`versionCode = 2`) signed APKs | PR #35 (enables one-tap in-place updates) |

## Blockers and open questions
- [ ] Physical printer testing (**ADR 0009**: Canon, Epson, Kyocera, Brother, HP, Konica Minolta) and interactive `PrintSetu.Desktop` + PC-to-Dashboard sync check on a real Windows shop PC.
- [ ] WiX MSI **Authenticode code signing** (removes SmartScreen warning on customer PCs).
- [ ] **Google Play Store publishing** (`.aab` bundles + privacy policy) for Counter and Shop Admin apps to eliminate Play Protect sideload warnings on new devices (`REQUEST_INSTALL_PACKAGES` + self-signed cert triggers Play Protect prompt).
- [ ] Confirm live one-tap in-app update (`v0.2.0` → next release) on physical Android phone after switching off the old `v0.1.0` debug build.
- [ ] LAN HTTPS TLS onboarding (`ADR 0004`) & real Android Chrome / iOS Safari QR tests on physical shop Wi-Fi.
- [ ] External cellular-network 4G/5G remote print relay deployment (**ADR 0011**, currently disabled by default).
- [ ] External security review / penetration test before broad commercial deployment.
- [ ] `MASTER_PROMPT.md` confirmed to contain 21 numbered sections; confirm if sections 22–30 exist outside the repo.

## Test evidence log
| Date | Component/build | Test | Result | Evidence / issue |
|---|---|---|---|---|
| 2026-12-26 | `v0.2.0` release (`f50cef0`) | `build-artifacts.yml` run `52014076584` | Pass | Signed APKs (`app-counter-release.apk` 6.68 MB, `app-admin-release.apk` 6.68 MB, `app-superadmin-release.apk` 6.74 MB, cert `976d578f…f72fcdba`), Windows `0.2.0.0` MSI (103.15 MB, 4/4 lifecycle stages passed), `SHA256SUMS.txt` |
| 2026-12-26 | PR #35 full CI | `PrintSetu CI` run `52003607390` + artifacts `52003607464` | Pass | **10/10 jobs passed**: `.NET 10` Linux & Windows **131/131** (`Core` 72, `Printing` 44, `Data` 11, `LocalService` 4), `customer-page` 5 test files, `shop-site` 2 test files, `super-admin` 1 test file, Android unit tests & signed release APKs (`apksigner verify` passed) |
| 2026-12-26 | PR #34 Cloud Run + Rules | Live deployment `printsetu-admin-cloud-00006-8r4` & ruleset `97c075ad-2a61-4481-b7b1-36dd612564e6` | Pass | Endpoint smoke checks passed (`health` 200, unauth 401, fake `PSADM_` 403 on Google-only routes & 401 on `/mobile/state`, bad pair code 401); real Android pairing confirmed live (`Cloud synced • Shops (1)`) |
| 2026-12-26 | PR #34 security audit | `Pairing Security Auditor` review | Pass | Verified Firestore default-deny, single-use tx, SHA-256 hashing, zero token exposure; applied `tokenRef.update()`, single-active code cleanup, and `txNowMs` inside transaction |
| 2026-12-26 | PR #34 full CI | `PrintSetu CI` run `52001166672` | Pass | **8/8 jobs passed** |
| 2026-12-26 | PR #33 full CI | In-app SHA-256 updater (Windows + 3 Android apps) | Pass | **10/10 jobs passed** |
| 2026-12-26 | PR #29–#32 | ID card portrait/enhancements, 15+ photo sizes, batch/compressor/signature tools | Pass | **8/8 CI jobs passed** each; GitHub Pages deployed HTTP 200 |
| 2026-12-25 | PR #1–#6 baseline | Windows MSI, `ADR 0009` profiles, `Windows.Data.Pdf` rasterizer | Pass | All CI runs green (see `git log`) |
| 2026-12-26 | Physical printers | Real spooler & paper output tests | Not tested | Requires physical printers & Windows PC (`ADR 0009`) |
| 2026-12-26 | External cellular relay | Live remote printing test | Not tested | Disabled by default until relay deployed |

## Change log
- 2026-12-25: Completed Phase 0–18 software deliverables and merged PRs #1–#6 (`Windows.Data.Pdf` rasterizer, self-contained MSI, 4/4 lifecycle smoke tests, `ADR 0009`).
- 2026-12-26: Retired Customer Android app (PR #7); deployed GitHub Pages (PR #8); shipped AI passport BG remover, doc/ID auto-crop & enhance, studio tools (PDF Editor, Scan Mode, Resume Maker), offline `PSETU1.` Super Admin licensing, and Shop Activation tab (PRs #9–#18); added `app-superadmin` Android app (PR #19); launched PrintSetu brand logo & public product website with downloads (PRs #20–#26); added strict `erskgaur2008@gmail.com` allowlist, shop login/password, PC sync dashboard, and redesigned Super Admin Console UI (PRs #23, #27–#28).
- 2026-12-26: Shipped portrait ID card crop + landscape/portrait tool & brightness/contrast/sharpness sliders (PRs #29–#30); expanded photo print presets to 15+ custom mm across 6 sheets (PR #31); added Batch Name/Date photos, KB File Compressor & Signature Crop/Compress (PR #32); added SHA-256-verified in-app updates (PR #33); shipped live two-way Cloud ↔ Android Super Admin pairing sync + Cloud Run `00006-8r4` & ruleset `97c075ad` (PR #34); configured persistent Android release signing keystore in GitHub Secrets, bumped to `v0.2.0` (`versionCode = 2`), and published full release `v0.2.0` (PR #35).