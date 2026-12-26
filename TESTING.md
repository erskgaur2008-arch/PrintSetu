# PrintSetu — Test Strategy and Acceptance Criteria

## 1. Testing rules
- Test actual behavior, not just UI appearance.
- Record build identifiers, device/OS, printer model, driver and connection type.
- Distinguish automated tests, simulated tests and physical tests.
- Never label a printer integration “supported” until tested on the declared model/driver.
- Use test documents and non-production data.
- Never send test notifications, payment requests or real customer jobs without approval.

## 2. Test layers

### Unit tests
- Pricing and rounding.
- Page-count/document metadata validation.
- Permission checks.
- Job state transitions.
- Idempotency and reward redemption.
- Retention and token expiry.
- Printer capability matching.
- Configuration validation.

### Integration tests
- SQLite migrations, transactions and recovery.
- Local API authentication and authorization.
- File upload/storage/download access controls.
- Windows spooler adapter with test environment.
- Cloud adapter enabled/disabled behavior.
- Backup and restore.

### End-to-end tests
- QR scan to job receipt/status.
- Customer upload to server quote and acceptance.
- Counter/Admin actions through authorized APIs.
- Printer routing and status lifecycle.
- Remote flow from external network if supported.

### Physical hardware tests
Use real printers and actual paper. Record printer make/model, firmware, driver, Windows version, requested settings and observed output.

## 3. Core acceptance matrix

| Area | Required test | Pass condition |
|---|---|---|
| Local mode | Disconnect internet/cloud and submit on shop Wi-Fi | Local job is accepted and printed |
| Remote mode | Submit from a genuinely external network | Secure upload/receipt works without public printer API |
| QR | Scan shop and counter QR | Correct shop/counter context; no secrets in QR |
| Upload | Valid/invalid/oversized files | Valid accepted; invalid rejected safely |
| Pricing | Tamper with client price | Server-calculated price is used |
| Duplicate protection | Repeat same submission/idempotency key | One job only |
| Queue | Restart app and Windows PC | Jobs recover without unintended duplicate printing |
| Printer routing | Colour job to B&W-only device | Incompatible printer rejected |
| Scaling | Fit, Actual size, Shrink oversized | Output matches selected behavior on tested printer |
| Duplex/copies | Supported media and printer combinations | Correct physical output |
| Auto Print | Valid and invalid jobs | Only validated jobs dispatch |
| Uncertain output | Simulate timeout after dispatch | Job enters review/reconciliation; no blind duplicate |
| Low consumables | Test with hardware/driver reporting | Accurate status or “unavailable” |
| Customer status | Use scoped job token | Only that job is visible; token expires |
| Privacy | Expired job/document retention | Data deleted according to policy |
| Counter/Admin | Attempt unauthorized actions | Server denies access |
| Cloud off | Disable all cloud config | Local core functions continue |
| Installer | Install, repair, update, uninstall | Expected files/settings behavior; no silent data loss |
| Android | Test supported devices and OS versions | APK installs and workflows pass |
| Backup | Backup and restore to test environment | Integrity verified and restore documented |

## 4. Security and abuse tests
- Missing, invalid, expired and replayed tokens.
- Unauthorized local network requests.
- Role escalation and object-level access bypass.
- QR tampering and shop/counter ID substitution.
- Path traversal and unsafe filenames.
- MIME spoofing, malformed PDFs/images and decompression/resource exhaustion.
- Oversized uploads, rate limiting and concurrent submissions.
- SQL injection and unsafe query construction.
- Duplicate job, duplicate payment callback and duplicate reward redemption.
- CSRF/CORS/private-network access assumptions.
- Secret exposure in APK, web bundle, logs, QR and repository.
- Backup confidentiality and restore authorization.

## 5. Reliability tests
- Kill desktop UI during active queue.
- Restart local service during upload and dispatch.
- Reboot PC with pending jobs.
- Disconnect/reconnect Wi-Fi and internet.
- Simulate printer offline, paper out and driver error.
- Simulate low disk space.
- Corrupt a test document and a test backup.
- Verify no accepted job disappears silently.

## 6. Release evidence template

For each release, record:
- Release version/commit.
- Windows version and hardware.
- Android device/OS and browser versions.
- Printer model, driver and connection.
- Automated test commands and pass/fail counts.
- Manual test steps and observed result.
- Screenshots/log references with sensitive data redacted.
- Known issues and unsupported combinations.
- Security scan and dependency audit results.
- Backup/restore result.
- Explicit approval for publishing/releasing.

## 7. Current baseline (2026-12-26 — `v0.2.0`, commit `f50cef0`)
Verified in GitHub Actions PR #35 (`52003607390` + `52003607464`) and Release workflow (`52014076584`):
- `.NET 10` Release build & tests (both Linux and `windows-latest`): **131/131 passed** (`PrintSetu.Core.Tests` **72/72**, `PrintSetu.Printing.Tests` **44/44**, `PrintSetu.Data.Tests` **11/11**, `PrintSetu.LocalService.Tests` **4/4**).
- Web apps (Vitest + Vite build): `customer-page` (**5 test files passed**), `shop-site` (**2 test files passed**), `super-admin` (**1 test file passed**).
- Cloud Super Admin Console (`src/cloud/printsetu-admin-cloud`): `tsc --noEmit && vite build` passed; live Cloud Run revision `printsetu-admin-cloud-00006-8r4` smoke-tested (`health` 200, unauth 401, fake `PSADM_` 403 on Google-only routes & 401 on `/mobile/state`, bad pair code 401).
- Android (`:core:common:test`, `:core:network:test`, and signed release builds): unit tests passed (incl. pairing code helpers & `AppUpdateClientTest`); all 3 signed APKs (`app-counter-release.apk` 6.68 MB, `app-admin-release.apk` 6.68 MB, `app-superadmin-release.apk` 6.74 MB) verified by `apksigner verify --print-certs` (SHA-256 `976d578fc598a2577df470b7f1f2180fc055fc1cd2a14209e98445a2f72fcdba`).
- Windows Installer MSI (`0.2.0.0`, 103.15 MB): passed all **4/4 lifecycle stages** (`install`, `repair (/fa)`, `MajorUpgrade`, `uninstall` preserving `%ProgramData%\PrintSetu`).
- Hygiene & Secret Scans: `Hygiene, Isolation & Links` and `Secret Scan (Gitleaks)` **passed** in CI (`52003607390`).
- Live device confirmation: Android Super Admin pairing sync confirmed on physical phone screenshot (`Cloud synced • Shops (1)`).

**Not yet verified (requires real physical printers, code-signing cert, or deployed relay):**
- Physical Windows Print Spooler output, scaling/duplex/colour accuracy, consumables reporting, and `ADR 0009` hardware matrix (Canon, Epson, Kyocera, Brother, HP, Konica Minolta).
- Authenticode code signing of the Windows `.msi` installer.
- Live one-tap in-app update (`v0.2.0` → next release) on physical Android phone after moving off the `v0.1.0` debug build.
- Real Android Chrome / iOS Safari QR tests over LAN Wi-Fi TLS (`ADR 0004`).
- External cellular-network 4G/5G remote printing through a deployed PrintSetu-owned `wss://` relay.