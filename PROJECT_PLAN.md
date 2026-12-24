# PrintSetu — Project Plan

## Purpose
This plan turns `MASTER_PROMPT.md` into controlled, testable delivery milestones. The project is independent of Ashiana Attendance and uses local-first architecture.

## Delivery principles
- One phase at a time; small, reviewable pull requests.
- Define acceptance criteria before implementation.
- Preserve data and avoid destructive migrations.
- Do not merge, deploy, publish or release without explicit approval.
- A UI mockup is not a completed feature.
- Report actual test evidence, not assumptions.

## Phase roadmap

| Phase | Scope | Exit criteria |
|---|---|---|
| 0. Discovery | Read specifications, inspect workspace, clarify scope and risks | Architecture proposal, assumptions, open questions and approved roadmap |
| 1. Repository foundation | Independent repo, coding standards, CI skeleton, docs and version strategy | Clean baseline build; no external product dependencies |
| 2. Windows foundation | Desktop shell, service lifecycle, configuration and diagnostics | App launches on supported Windows; settings persist |
| 3. Local data | SQLite schema, migrations, document storage, audit and retention | Migration/recovery tests pass; no customer cloud DB required |
| 4. Printer integration | Discovery, capabilities, print settings, spooler integration | Real test pages and supported format tests on documented printers |
| 5. Job engine | State machine, idempotency, durable queue and recovery | Restart/retry tests prove no unintended duplicate dispatch |
| 6. Local API | Authenticated local endpoints, pairing and validation | Local network workflow works with internet disconnected |
| 7. Customer web | QR page, upload, quote, confirmation, receipt and status | Browser-to-local workflow passes on Android/iOS test devices |
| 8. Shop website | Public profile, services, pricing, QR and content management | Responsive page and safe configuration publishing |
| 9. Remote access | Outbound desktop connection, signaling/relay, authorization | External-network test and threat review pass; cloud remains optional |
| 10. Customer Android | QR, upload, print options, status, notifications (optional) | APK builds and device tests pass; browser flow remains available |
| 11. Counter Android | Queue, preview, printer routing, job actions | Permission tests and end-to-end shop tests pass |
| 12. Admin Android | Shop, users, roles, services, pricing, reports | Server-side authorization tests pass |
| 13. Image tools | Passport photo maker and document/ID scanner | Crop/export/print workflows pass; privacy fallback documented |
| 14. Photocopy | Capture/upload, settings, quote and queue | Physical photocopy tests pass on supported setup |
| 15. Operations | Load balancing, alerts, loyalty, billing and reports | Idempotency, audit and reconciliation tests pass |
| 16. Optional cloud | Backup, sync, notifications, remote features and publishing | Cloud-off mode verified; isolated PrintSetu resources |
| 17. Hardening | Security, accessibility, performance, resilience and compatibility | Security and test gates in `SECURITY.md` and `TESTING.md` pass |
| 18. Release | Installer, APKs, release notes, docs and support process | Approved release artifacts, checksums and rollback/restore plan |

## Work breakdown for Phase 0 / first approval

1. Confirm product boundaries and user journeys.
2. Inspect current repository contents; do not assume it is empty.
3. Recommend Windows framework and Android/web technology with trade-offs.
4. Define process boundaries: Windows UI, local service/API, database and file storage.
5. Define local Wi-Fi onboarding and browser certificate strategy.
6. Compare remote connectivity approaches, including relay/TURN costs and privacy.
7. Draft threat model and data-retention defaults.
8. Propose repository structure and CI checks.
9. Define a minimum viable release and deferred features.
10. Present open questions; do not begin major implementation until approved.

## Suggested repository layout

```text
PrintSetu/
  MASTER_PROMPT.md
  PROJECT_PLAN.md
  PROGRESS.md
  ARCHITECTURE.md
  TESTING.md
  SECURITY.md
  docs/
    decisions/
    operator-guide/
    release/
  src/
    windows/
      PrintSetu.Desktop/
      PrintSetu.LocalService/
      PrintSetu.Printing/
      PrintSetu.Data/
    web/
      shop-site/
      customer-page/
    android/
      customer/
      counter/
      admin/
    cloud/                 # optional; isolated and disabled by default
  tests/
    unit/
    integration/
    end-to-end/
    security/
  build/
  scripts/
```

Adjust after technology validation. Do not create empty projects merely to make the tree look complete.

## Pull request and release gates

Every PR must include:
- Scope and user-visible impact.
- Changed files and migration impact.
- Build/test commands and actual results.
- Security/privacy implications.
- Screenshots or recordings for UI changes where useful.
- Manual test instructions for hardware-dependent behavior.
- Rollback notes for configuration/data changes.

Release only after:
- All required CI checks pass.
- Security checks and secret scanning pass.
- Supported-device tests are documented.
- Physical printing is verified for the declared printer models.
- Installer and APK artifacts are reproducible and versioned.
- User explicitly approves release.

## Deferred / decision-required items
- Final Windows UI framework.
- Final Android framework and minimum Android version.
- Remote relay provider and ongoing operating cost.
- Payment gateway and tax/invoice requirements by launch region.
- Exact passport photo presets and official compliance validation.
- Document retention defaults and backup encryption/key recovery.
- Initial supported printer models and test hardware.