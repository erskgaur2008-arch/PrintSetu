# PrintSetu — Progress Tracker

**Current status:** Planning / Phase 0 not yet approved  
**Last updated:** 2026-12-25  
**Source of truth:** This file must be updated by the development agent after each meaningful task.

## Overall status

- [ ] Phase 0 — Discovery and architecture
- [ ] Phase 1 — Repository foundation
- [ ] Phase 2 — Windows desktop foundation
- [ ] Phase 3 — SQLite and local storage
- [ ] Phase 4 — Printer integration
- [ ] Phase 5 — Durable job engine
- [ ] Phase 6 — Local authenticated API
- [ ] Phase 7 — QR customer page
- [ ] Phase 8 — Shop website
- [ ] Phase 9 — Remote access
- [ ] Phase 10 — Customer Android
- [ ] Phase 11 — Counter Android
- [ ] Phase 12 — Admin Android
- [ ] Phase 13 — Passport photo and scanner
- [ ] Phase 14 — Photocopy
- [ ] Phase 15 — Operations, loyalty, billing and reports
- [ ] Phase 16 — Optional cloud
- [ ] Phase 17 — Hardening and acceptance
- [ ] Phase 18 — Release

## Completed work
No implementation work has been verified yet. Do not mark tasks complete based only on plans, generated UI or untested code.

## Current task
Phase 0: inspect the dedicated PrintSetu workspace and produce an architecture proposal, technology comparison, repository plan, threat-model outline, phased roadmap and open questions.

## Decisions
| Date | Decision | Rationale / reference |
|---|---|---|
| 2026-12-25 | PrintSetu is a standalone product, separate from Ashiana Attendance | Product boundary |
| 2026-12-25 | Local-first; cloud optional | Shop must keep printing during internet/cloud outages |
| 2026-12-25 | Windows shop PC is the primary local print server | Direct access to Windows printer spooler |
| 2026-12-25 | SQLite stores local shop/job/queue data | Local operation and resilience |
| 2026-12-25 | Basic QR printing requires no customer registration | Minimize friction and customer data |
| 2026-12-25 | Support both local Wi-Fi and remote internet workflows | Customer access requirements |

## Blockers and open questions
- [ ] Confirm target Windows versions and hardware.
- [ ] Confirm initial printer makes/models for physical compatibility testing.
- [ ] Select Windows UI framework after comparison.
- [ ] Select Android implementation framework and minimum OS version.
- [ ] Approve local browser-to-PC secure connection/onboarding design.
- [ ] Decide whether remote printing is in the first release or a later phase.
- [ ] Decide document retention period and backup policy.
- [ ] Decide initial payment methods and launch geography.

## Test evidence log
| Date | Component/build | Test | Result | Evidence / issue |
|---|---|---|---|---|
| — | — | No tests run yet | Not tested | Implementation has not started |

## Change log
- 2026-12-25: Created initial project tracking file. No code or tests implied.