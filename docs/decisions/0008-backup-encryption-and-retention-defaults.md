# ADR 0008: Backup Encryption and Document Retention Defaults

- **Status:** Accepted
- **Date:** 2026-12-25

## Context
Customer print jobs frequently contain sensitive personal documents (IDs, certificates, resumes). `SECURITY.md` requires data minimization, configurable retention, encrypted backups, and recoverable encryption keys.

## Decision
1. **Region & currency baseline:** India / `INR` (stored as integer paise).
2. **Initial payment scope:** Cash (staff-recorded with audit trail) + manual UPI QR reference first; online payment gateway integration deferred to Phase 15.
3. **Default document retention:** Auto-delete completed/cancelled job binaries after **24 hours** (configurable per shop from 1 hour to 30 days). Never delete documents for active, queued, `spooler_uncertain`, or held jobs.
4. **Encrypted backups:**
   - Capture live SQLite snapshots via the SQLite Online Backup API.
   - Encrypt backup archives with **AES-256-GCM** envelope encryption.
   - Protect the local automatic key with Windows **DPAPI**, and require an admin-saved **recovery passphrase** (KDF-derived key) so backups remain restorable if the shop PC fails or is replaced.
   - Never report backup success until archive integrity verification succeeds.

## Consequences
- Limits exposure of customer IDs/documents on shop hard drives.
- Ensures encrypted backups are genuinely recoverable on replacement hardware.
