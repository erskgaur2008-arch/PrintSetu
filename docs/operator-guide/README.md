# PrintSetu — Operator Guide

## 1. Starting & Verifying the Windows Local Print Server
- `PrintSetu.LocalService` runs as a Windows Service under a dedicated low-privilege account (`NT SERVICE\PrintSetu.LocalService`).
- Closing `PrintSetu.Desktop` **does not** stop background printing or disconnect the queue.
- Default API binding is **loopback-only (`127.0.0.1:5140`)** until LAN HTTPS certificate onboarding (`ADR 0004`) is configured. Never expose port 5140 via router port-forwarding.

## 2. Pairing Counter & Admin Android Devices
1. Open `PrintSetu.Desktop` and generate a **one-time 8-character pairing code** (uses local Named Pipe IPC, expires in 5 minutes, locked after 5 failed attempts).
2. Enter the code on the Counter or Admin Android app along with the shop HTTPS URL and certificate SHA-256 fingerprint pin.
3. To revoke a lost or compromised phone immediately, open the Admin app → **Paired Devices** → **Revoke Access**.

## 3. Handling `spooler_uncertain` Jobs (Duplicate Prevention)
- If a printer times out mid-dispatch or Windows restarts while a job is `processing`, PrintSetu moves it to **`spooler_uncertain`** and enables **document hold**.
- **Never blindly reprint.** Visually inspect the printer output tray first:
  - If the pages printed cleanly → click **Confirm Printed**.
  - If nothing printed → cancel the uncertain job and submit/approve a single replacement.

## 4. Consumables & Printer Status
- When a printer driver does not reliably report ink/toner/paper levels, PrintSetu intentionally displays **`unavailable`** rather than inventing estimates.

## 5. Backups & Recovery
- Encrypted backups (`PSBK01`, AES-256-GCM + PBKDF2-SHA256 600k iterations) capture live WAL-safe SQLite snapshots.
- Store your backup **recovery passphrase** offline separately from the shop PC.
- Test restoring into an **isolated directory** periodically; PrintSetu refuses to overwrite an existing DB path.

## 6. Hardware Qualification
- Before releasing to production shops, complete [HARDWARE_ACCEPTANCE_CHECKLIST.md](HARDWARE_ACCEPTANCE_CHECKLIST.md) on real Windows 10/11 hardware, physical printers, and Android/iPhone devices.
