# ADR 0001: .NET 10 LTS and Dependency Support Policy

- **Status:** Accepted
- **Date:** 2026-12-25

## Context
[MASTER_PROMPT.md](../../MASTER_PROMPT.md) §3 requires currently supported stable dependency versions and prohibits preview or end-of-life (EOL) runtimes. As of December 2026:
- `.NET 8 (LTS)` and `.NET 9 (STS)` reached **End of Support on November 10, 2026**.
- `.NET 10 (LTS)` (released Nov 11, 2025) is actively supported until **November 14, 2028**.
- `.NET 11 (STS)` (released Nov 10, 2026) has a shorter support window.

## Decision
1. Standardize all PrintSetu .NET projects on **`.NET 10 LTS`**.
2. Pin SDK selection in `global.json` (`10.0.100`, `rollForward: latestFeature`, `allowPrerelease: false`).
3. Keep domain/data/contracts projects cross-platform (`net10.0`) so automated tests run on Linux CI as well as Windows; restrict Windows-only APIs to `net10.0-windows`.
4. Reject EOL or prerelease packages during dependency reviews.

## Consequences
- Receives security servicing through November 2028.
- Requires `.NET 10` runtime or self-contained publishing on Windows shop PCs (verified on target OS Windows 10 22H2 / Windows 11 x64).
- Matches the `.NET 10.0.115` SDK installed in the current development environment.
