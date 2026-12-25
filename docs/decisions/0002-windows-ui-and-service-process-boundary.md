# ADR 0002: Windows UI Framework (WPF) and Two-Process Service Boundary

- **Status:** Accepted
- **Date:** 2026-12-25

## Context
The Windows shop PC hosts both the staff-facing dashboard and the authoritative local print server. Closing or crashing the UI must not terminate active print jobs or disconnect LAN clients. We compared **WPF (`.NET 10 LTS`)**, **WinUI 3 (`Windows App SDK 2.7.2`)**, and **Electron/Tauri**.

## Decision
1. **Desktop UI:** Use **WPF on `.NET 10 LTS`** targeting Windows 10 22H2 (x64) and Windows 11 (x64).
2. **Process split:** Separate into:
   - `PrintSetu.LocalService` — headless Windows Service hosting ASP.NET Core Kestrel API, SQLite, document vault, pricing engine, durable queue, retention job, and print dispatcher. Runs under a **dedicated low-privilege account** (e.g., `NT SERVICE\PrintSetuService`), not `LocalSystem`, unless Phase 4 hardware tests prove a specific driver requires an alternative.
   - `PrintSetu.Desktop` — thin WPF presentation shell with zero duplicated business rules.
3. **Desktop ↔ Service IPC:** Use **Windows Named Pipes** secured with explicit OS ACLs instead of unauthenticated localhost HTTP.

## Trade-offs & Risks
- WPF has older default controls than WinUI 3 (mitigated via a clean modern theme) but provides superior stability on lower-RAM shop PCs, simpler non-MSIX deployment, and mature tray/data-grid tooling.
- **Session 0 constraint:** Windows Services run in Session 0 and cannot display interactive printer driver dialogs. Phase 4 will validate non-interactive spooling on real printers; if any consumer USB driver requires an interactive user session, an optional desktop-session print worker agent can be added while keeping `PrintSetu.LocalService` authoritative.
- Native WPF compilation and spooler testing require Windows CI (`windows-latest`) and physical Windows hardware.
