# ADR 0003: SQLite, EF Core 10, Monetary Units and Document Vault

- **Status:** Accepted
- **Date:** 2026-12-25

## Context
PrintSetu requires durable local storage that survives app crashes, Windows restarts, and internet outages without depending on a cloud database.

## Decision
1. Use **SQLite** via **EF Core 10** (`Microsoft.EntityFrameworkCore.Sqlite`) with explicit versioned migrations.
2. Enforce startup PRAGMAs:
   - `journal_mode=WAL`
   - `synchronous=FULL` (crash/power-loss durability for accepted jobs & payments)
   - `foreign_keys=ON`
   - `busy_timeout=5000`
   - `temp_store=MEMORY`
3. Store all monetary amounts as **integer minor units** (`BIGINT`, e.g., paise) with an explicit ISO currency code (`INR`). Floating-point monetary values are prohibited.
4. Store timestamps in **UTC** consistently.
5. Enforce idempotency via unique constraints on `(client_scope, idempotency_key)`.
6. Store uploaded documents outside any web root (e.g., `%ProgramData%\PrintSetu\vault\`) with ACLs restricted to the service account and local Administrators, using **opaque UUID filenames** and SHA-256 checksums. Original filenames are sanitized metadata only and never used in filesystem paths.

## Consequences
- Zero external DB server installation for shop owners.
- Safe concurrent reads during queue writes.
- Strong protection against SQL injection, path traversal, and floating-point rounding drift.
- Online backups must use the SQLite Online Backup API (never naive file copying while WAL is active).
