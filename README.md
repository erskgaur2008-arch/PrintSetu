# PrintMantra

**PrintMantra** is an independent, local-first digital-printing platform designed for print shops. A Windows shop PC acts as the authoritative local print server with SQLite persistence, while customers print seamlessly by scanning a shop or counter QR code from their mobile browser — **no app installation, no customer registration, and no mandatory cloud dependency**.

> **Product boundary:** PrintMantra is a standalone commercial project with its own repository, database, credentials, identifiers, and optional cloud infrastructure. It has zero dependency on Ashiana Attendance.

## Current Status

- **Completed:** Phase 0 (Discovery & Architecture Approval)
- **Active:** Phase 1 (Repository Foundation & Architecture Decision Records)
- **No production runtime code or binaries yet.** Development proceeds strictly phase by phase with real tests and verification gates.

See [PROGRESS.md](PROGRESS.md) for live status and test evidence.

## Documentation Map

| Document | Purpose |
|---|---|
| [MASTER_PROMPT.md](MASTER_PROMPT.md) | Master product requirements & non-negotiable boundaries |
| [ARCHITECTURE.md](ARCHITECTURE.md) | System context, process boundaries, data model & connectivity |
| [PROJECT_PLAN.md](PROJECT_PLAN.md) | Canonical 19-phase roadmap (Phases 0–18) & exit criteria |
| [PROGRESS.md](PROGRESS.md) | Live phase checklist, decisions & test evidence log |
| [SECURITY.md](SECURITY.md) | Mandatory security/privacy release gates & threat model |
| [TESTING.md](TESTING.md) | Unit, integration, E2E, security & physical printer test strategy |
| [docs/decisions/](docs/decisions/README.md) | Architecture Decision Records (ADRs) |
| [contracts/openapi/](contracts/openapi/README.md) | REST API contract workspace (populated in Phase 6) |

## Planned Architecture Snapshot

- **Windows Local Print Server & Desktop:** `.NET 10 LTS`, headless ASP.NET Core Kestrel service (`PrintSetu.LocalService`) + thin WPF operator shell (`PrintSetu.Desktop`) communicating over ACL-protected Windows Named Pipes.
- **Local Persistence:** SQLite (WAL mode, `synchronous=FULL`, integer minor currency units / paise) + managed document vault outside web roots.
- **Printing Pipeline:** Windows Print Spooler behind an `IPrintProvider` abstraction with permissive PDF/image tooling (`PdfPig`, `Windows.Data.Pdf`/`PDFium`, `SkiaSharp`).
- **Web Clients:** Vite + React + TypeScript + Tailwind CSS (static build for offline LAN serving and optional CDN hosting).
- **Android Apps:** Native Kotlin + Jetpack Compose (Material 3) multi-module monorepo for Customer (optional), Counter, and Admin apps.
- **Optional Cloud:** Isolated PrintSetu-owned services (disabled by default; never required for local printing).
- **Installer:** WiX Toolset `.msi` for Windows 10 22H2 / Windows 11 (x64).

## Development Prerequisites (Planned)

- **Windows development & hardware tests:** Windows 10 22H2 / Windows 11 (x64), `.NET 10 LTS SDK`, WiX Toolset (Phase 18), real test printers (required for Phase 4+).
- **Cross-platform builds/tests (Linux/macOS/CI):** `.NET 10 LTS SDK`, Node.js 22 LTS + pnpm, OpenJDK 21 + Android SDK (Gradle wrapper per Android project).

## Hygiene & Repository Checks

Run the local repository hygiene/isolation check (no external dependencies required):

```bash
python3 scripts/check_repo_hygiene.py
```

## Non-Negotiables

- Never expose local printer-control APIs directly to the public internet.
- Never trust client-submitted prices, payment flags, or printer capabilities.
- Never treat spooler submission as proof of physical printing.
- Never auto-retry uncertain print dispatches without operator reconciliation.
- Never merge, publish, deploy, or delete user data without explicit approval.
