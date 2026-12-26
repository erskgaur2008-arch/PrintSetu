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

## 7. Current baseline (2026-12-25)
Automated verification on Linux VM (Ubuntu 24.04, `.NET 10.0.115`, `Node 22.23.5`, `OpenJDK 21.0.13`, `Gradle 8.8`):
- `.NET 10` Release build (`PrintSetu.CrossPlatform.slnf`): **0 warnings, 0 errors** (9 projects).
- `PrintSetu.Core.Tests`: **60/60 passed** (settings, pricing, job state machine, remote E2EE crypto, passport/ID layout, UPI QR).
- `PrintSetu.Printing.Tests`: **44/44 passed** (page ranges, PDF/image inspection, capability matching, 6-vendor profiles, paper normalization, scaling math, raster adapter loader).
- `PrintSetu.Data.Tests`: **11/11 passed** (SQLite migrations/integrity, document vault, retention, encrypted backups, job engine recovery, billing/loyalty/daily reports).
- `PrintSetu.LocalService.Tests`: **4/4 passed** (Named Pipe IPC, API auth/RBAC/upload tokens, signed shop profiles, disabled remote status).
- Web apps (`customer-page` + `shop-site` Vitest): **4/4 + 4/4 passed** (verified in Phases 7 & 8).
- Android (`:core:common:test`): **3/3 passed**; `app-counter` and `app-admin` staff debug APKs built (8.5 MB each; customer APK removed 2026-12-26 — QR browser only).
- Static checks: `audit_licenses_and_readiness.py` (**PASSED**, 11 NuGet + 18 npm + 7 Android Gradle coords), `check_repo_hygiene.py` (**PASSED**, 154 files), `PrintSetu.wxs` valid XML, `ci.yml` & `printsetu-v1.yaml` valid YAML.

- GitHub Actions PR #1 (`51755012195`, merged as `10885f1`): **7/7 jobs PASSED** on both Linux and `windows-latest`.
- GitHub Actions PR #2 (`51759065331` + `51759065312`, merged as `82ebeba`): **9/9 jobs PASSED** — `PrintSetu.Desktop` pairing UI + WiX v5 unsigned MSI + 3 Android debug APKs.
- GitHub Actions PR #3 (`51760420802` + `51760420858`, merged as `909baff`): **9/9 jobs PASSED** — `ProgramData` ACLs + live MSI install/uninstall smoke test.
- GitHub Actions PR #4 (`51789871474` + `51789871467`, merged as `d5e10c1`): **9/9 jobs PASSED** — self-contained `.NET 10` MSI (**88.39 MB** zip) passed all **4/4 lifecycle stages**.
- GitHub Actions PR #5 (`51792075480`, merged as `db60f45`): **7/7 jobs PASSED** — `ADR 0009` multi-vendor profiles & safe raw-PDF gating.
- GitHub Actions PR #6 (`51793173617` + `51793173590`, commit `a43c524`): **9/9 jobs PASSED** — `PrintSetu.Printing.Windows` (`Windows.Data.Pdf` + headless GDI `PrintDocument`) compiled 0 warnings/0 errors on `windows-latest`, bundled inside self-contained MSI (**102.02 MB** zip), and passed all **4/4 lifecycle stages**.

**Not yet verified (requires real physical hardware, signing keys, or deployed cloud):**
- Physical Windows Print Spooler output, scaling/duplex/colour accuracy, consumables reporting, and `ADR 0009` rasterizer selection.
- Authenticode code signing of the MSI on a release machine with your signing certificate.
- Real Android Chrome / iOS Safari QR tests over LAN Wi-Fi TLS (`ADR 0004`) and APK tests on physical Android phones.
- External cellular-network remote printing through a deployed PrintSetu-owned `wss://` relay.