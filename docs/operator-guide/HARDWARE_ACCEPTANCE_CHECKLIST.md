# PrintSetu — Physical Hardware Acceptance Checklist

Use this checklist when qualifying a build on real shop hardware (**Windows 10 22H2 / 11 x64**, real printers, and Android/iPhone test devices). Record actual outcomes, printer models/drivers, and screenshots (redacted) before signing off a commercial release.

## 1. Test Environment Metadata
- Git commit / release version: `____________________`
- Windows version & build: `____________________`
- Printer #1 (make/model/driver/USB or Wi-Fi): `____________________`
- Printer #2 (if testing colour/B&W routing): `____________________`
- Android phone(s) & OS version: `____________________`
- iPhone & iOS Safari version: `____________________`

## 2. Windows Installer & Service (`PrintSetu-Setup-unsigned.msi`)
- [ ] Verify downloaded MSI SHA-256 against `SHA256SUMS.txt`.
- [ ] Install on a **fresh Windows 10/11 PC without .NET 10 preinstalled** (validates self-contained runtime).
- [ ] Confirm `PrintSetu.LocalService` is `Running` under `NT SERVICE\PrintSetu.LocalService`.
- [ ] Confirm `http://127.0.0.1:5140/health` returns `status: "ok"`, `databaseStatus: "ok"`, `vaultStatus: "ok"`, `cloudEnabled: false`.
- [ ] Confirm `http://127.0.0.1:5140/` loads QR Customer Page and `http://127.0.0.1:5140/site/` loads Shop Website.
- [ ] Launch **PrintSetu** from Start Menu; verify **Connected**, SQLite/Vault `ok`, and close window — confirm service stays running.
- [ ] Generate a **5-min one-time pairing code** in `PrintSetu.Desktop` for role `counter` and role `admin`.
- [ ] Run **Repair** from Apps & Features; verify service stays healthy and DB intact.
- [ ] Reboot PC with a queued job; confirm job recovers without duplicate printing.
- [ ] Uninstall and confirm `C:\ProgramData\PrintSetu\data\printsetu.db` and `vault\` remain intact.

## 3. Physical Printing & Spooler (`ADR 0009`)
- [ ] Submit diagnostic A4 PDF test page on each declared printer model.
- [ ] Verify `Fit`, `Actual Size`, and `Shrink Oversized` scaling visually with a ruler.
- [ ] Verify B&W vs Colour routing (colour job rejected from B&W-only printer).
- [ ] Verify simplex vs duplex and multi-copy counts on real paper.
- [ ] Verify passport photo presets (`35×45 mm` domestic, `51×51 mm` OCI/overseas) print to exact millimeter scale with a ruler.
- [ ] Verify photocopy flow from scan/upload to quote and physical output.
- [ ] Simulate printer offline / paper out mid-dispatch; verify job moves to `spooler_uncertain` (no blind auto-reprint) and resolves cleanly via **Confirm Printed** or cancel.
- [ ] Verify consumables show accurate hardware status or explicitly `unavailable`.
- [ ] Finalize PDF rasterizer choice in `docs/decisions/0009-multi-vendor-printer-and-rasterizer-strategy.md` (`Windows.Data.Pdf` default vs `PDFium` fallback).

### Target Vendor Recording Matrix (fill in during physical testing)
| Vendor | Exact Model | Driver Name & Version | Connection (USB/LAN) | Fit/Actual/Shrink | Duplex/Colour | Consumables | Status |
|---|---|---|---|---|---|---|---|
| Canon | `____` | `____` | `____` | `____` | `____` | `____` | Not yet tested |
| Epson | `____` | `____` | `____` | `____` | `____` | `____` | Not yet tested |
| Kyocera | `____` | `____` | `____` | `____` | `____` | `____` | Not yet tested |
| Brother | `____` | `____` | `____` | `____` | `____` | `____` | Not yet tested |
| HP | `____` | `____` | `____` | `____` | `____` | `____` | Not yet tested |
| Konica Minolta | `____` | `____` | `____` | `____` | `____` | `____` | Not yet tested |

## 4. Local Wi-Fi TLS (`ADR 0004`) & Mobile Clients
- [ ] Disconnect shop internet (WAN); keep local Wi-Fi router online.
- [ ] Configure LAN HTTPS certificate per `ADR 0004` (never downgrade to unauthenticated HTTP in production).
- [ ] Scan shop & counter QR on **Android Chrome** and **iOS Safari**: upload PDF/JPG/PNG, confirm quote, track job status via scoped token, verify token expiry and single-job isolation.
- [ ] Install `app-counter-debug.apk` and `app-admin-debug.apk` on real staff Android phone(s); verify pairing code redemption, cert pin enforcement, RBAC denial of unauthorized actions, and immediate device revocation. (Walk-in customers use the QR browser page only.)

## 5. Operations, Backup & Security Sign-Off
- [ ] Record Cash & manual UPI QR payment (verify server-authoritative amount), test duplicate idempotency key, test Admin-only refund, and test opt-in loyalty award/single-use redemption.
- [ ] Create encrypted `.psbak` backup, move to isolated test folder, restore cleanly, verify SQLite `integrity_check = ok`, and confirm wrong passphrase/tampered archive fail closed.
- [ ] Confirm `PORT 5140` is **not** reachable from external cellular network / router WAN.
- [ ] Run external security review / penetration test, sign MSI with Authenticode cert, sign Android APKs with release keystore, and approve release.
