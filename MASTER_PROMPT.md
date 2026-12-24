# PrintSetu — Master Product & Development Specification

**Project:** PrintSetu  
**Repository/workspace:** `PrintSetu-Android` (the repository name may be changed later, but the product remains PrintSetu)  
**Product type:** Independent digital-printing platform  
**Primary deployment:** Windows shop computer acting as the local print server  
**Architecture principle:** Local-first, cloud-optional, privacy-conscious  
**Status:** Master specification — implementation must proceed in approved phases.

## 1. Mission and non-negotiable boundaries

Build PrintSetu as a standalone commercial product. It must not be a module, extension, tenant, or runtime dependency of Ashiana Attendance.

- Create and use a dedicated PrintSetu repository, project identifiers, database, credentials, cloud resources, Firebase project, storage, release pipeline, and documentation.
- Never modify Ashiana Attendance source code, production database, Supabase project, Firebase project, GitHub settings, deployments, or infrastructure.
- Existing PrintSetu-related code historically located in another repository may be inspected only as a functional reference if explicitly made available. Do not import its runtime dependencies or change the other project.
- Local printing, local job queue, local shop operations, and local reports must continue when internet and cloud services are unavailable.
- Cloud services are optional and must be independently configurable or disabled.
- Basic QR-based customer printing must not require customer registration or a central customer database.
- The Windows shop computer is the primary local print server and authoritative source for pricing, job acceptance, queue state, and printer dispatch.
- Never expose a local printer-control API directly to the public internet.
- Never trust prices, payment state, job completion, or printer selection supplied by an untrusted browser.
- Do not claim a job is physically printed merely because it was submitted to the Windows spooler.
- Do not duplicate a job when retrying after a timeout or uncertain printer response.
- Do not perform destructive operations, production deployments, database resets, releases, or merges without explicit user approval.

## 2. Product components

Build these as separately versioned components that integrate through documented, authenticated interfaces:

1. **PrintSetu Windows Desktop & Local Print Server** — the core shop application and printer host.
2. **PrintSetu Shop Website** — public shop profile, services, pricing, contact and QR information.
3. **PrintSetu QR Customer Page** — browser-based upload, print configuration, order submission and status tracking.
4. **PrintSetu Customer Android App** — optional customer app; QR page must still work without it.
5. **PrintSetu Counter Android App** — counter operations and remote control of permitted shop workflows.
6. **PrintSetu Admin Android App** — shop, staff, counters, pricing, services, reports and configuration.
7. **Optional PrintSetu Cloud Services** — remote connectivity, backup, sync, notifications, website configuration and optional image processing.

The `PrintSetu-Android` workspace name does not limit the product to Android. The Windows desktop/server is a core deliverable.

## 3. Architecture and preferred technology

Propose and validate technology choices before implementation. A reasonable starting point:

- Windows desktop/local server: C# with a currently supported .NET release; WPF or WinUI 3 after a documented comparison.
- Local database: SQLite with migrations and a suitable data-access layer such as EF Core.
- Windows printing: Windows Print Spooler integration with printer capability/status discovery where supported.
- Android apps: native Kotlin/Jetpack Compose or another justified Android stack; use a shared design system where practical.
- Website/customer page: responsive web application, deployable as static assets where feasible.
- Local API: versioned, authenticated API bound only to required local interfaces.
- Cloud (optional): separate PrintSetu-owned project and services. Supabase/Firebase may be considered, but neither is mandatory for local operation.
- Installer: signed Windows installer when signing is available; support install, repair, update, uninstall and clear data-retention behavior.

Use currently supported stable versions and record exact versions in the architecture and build documentation. Do not silently choose preview or end-of-life dependencies.

## 4. Windows desktop and local print server

The Windows app is the primary operational hub.

### Dashboard
Show:
- Orders today and totals by pending, processing, completed, failed and cancelled state.
- Today’s collection and payment breakdown where payment tracking is enabled.
- Active printers, printer availability and supported capabilities.
- Local network status, internet/cloud status and offline queue status.
- Alerts for printer faults and low consumables when the device/driver exposes reliable data.

### Shop administration
Manage:
- Shop name, logo, address, phone, WhatsApp, opening hours and support details.
- Counters, staff accounts, roles and permissions.
- Services, paper sizes, pricing rules, discounts and tax configuration where applicable.
- Printer mappings and printer capabilities.
- Customer page/website settings and QR generation.
- Retention, backup, audit and cloud-sync settings.

### Local API and storage
- Accept authenticated job submissions from approved customer/counter clients.
- Validate every request and document before accepting it.
- Calculate authoritative price on the server using current shop rules.
- Store job metadata, queue state, configuration, printer mapping, loyalty ledger, payment references, audit history and sync state in SQLite.
- Store documents in managed local storage, not as unrestricted public files.
- Use unique job identifiers, idempotency keys and controlled state transitions.
- Provide health diagnostics and safe recovery after restart or power loss.
- Protect administrative endpoints with authentication, authorization and anti-CSRF protections where relevant.

## 5. Shop website

Provide an independent, mobile-friendly public page for each shop:
- Shop name, logo, address, contact details, WhatsApp, hours and map/location link.
- Services and clear pricing information.
- Photos/gallery and customer instructions.
- QR code for the shop and optional counter-specific QR codes.
- Support/help and current service availability.
- Admin editing and preview.

Where cloud is disabled, support a signed configuration export/import or another documented local publishing approach. Do not imply a static page can securely read arbitrary local shop data without a deliberate connection design.

## 6. QR customer page and anonymous jobs

The QR page must work in modern Android and iPhone browsers without requiring app installation, login or registration for basic printing.

Customer workflow:
1. Scan shop/counter QR.
2. View verified public shop details, services and current price guide.
3. Choose PDF/JPG/JPEG/PNG documents or use supported camera tools.
4. Preview the file and select print options.
5. See a server-calculated quote.
6. Confirm and submit.
7. Receive a job receipt and short-lived status access.
8. Track progress and collect the order.

Requirements:
- Show upload progress and meaningful validation/retry errors.
- Enforce file type, size, page count and content limits on the server.
- Use temporary per-job access tokens; never embed admin credentials or permanent secrets in QR codes.
- Keep only the minimum metadata needed for fulfilment and receipts.
- Store customer documents locally by default with configurable retention and automatic deletion after the configured period, subject to unresolved job/legal needs.
- Status access must be scoped to one job and expire.
- No central customer database is required for anonymous printing.
- Optional loyalty identity or saved history must be a separate opt-in feature.

## 7. QR, local Wi-Fi and remote connectivity

Support both local Wi-Fi and internet/remote customer connections.

### Local Wi-Fi
- Prefer local transfer when customer and shop are on the same network.
- Use a secure protocol and authenticated pairing. Do not rely on unauthenticated HTTP endpoints.
- Design certificate trust/onboarding realistically for Android and iOS browsers; document platform limitations and user steps.
- Use short-lived upload authorization, rate limits, request validation and size limits.
- Do not bind the print-control API to every interface by default.
- Provide local discovery and diagnostics without leaking private network information.

### Remote/internet
- The shop desktop should initiate outbound authenticated connections. Avoid requiring the shop to expose a public inbound port.
- Evaluate a secure relay/signaling design, such as WebRTC data channels with TURN relay fallback, or another well-supported architecture.
- Encrypt transfers, use short-lived scoped authorization, acknowledge receipt, retry safely and recover from disconnects.
- Do not claim remote printing works until tested from a genuinely external network.
- Remote access may depend on optional cloud services; clearly disclose this.
- Local printing must continue if cloud, relay or internet is unavailable.

## 8. Printing options and authoritative pricing

Support where the selected printer and media allow:
- Black-and-white and colour.
- A4, A3, A5 and configured custom paper sizes.
- Portrait and landscape.
- Single-sided and duplex.
- Multiple copies and page ranges.
- Fit to page, Actual size and Shrink oversized pages.
- Printer/service selection based on real capabilities.

The Windows server calculates the final quote. Pricing may include:
- Per-page/per-copy rates.
- Colour versus black-and-white.
- Paper size and duplex rules.
- Additional services, minimum charges, discounts and taxes.
- Counter/shop-specific rules.

The client may display an estimate, but the server quote is authoritative. Recalculate and require confirmation if the quote changes before acceptance.

## 9. Printer management, Auto Print and load balancing

- Discover installed printers and inspect supported capabilities.
- Allow explicit printer selection and separate colour/B&W routing.
- Support test-page printing and configuration validation.
- Report low ink/toner/paper only when reliable driver/device data is available; otherwise show “status unavailable” rather than inventing a value.
- Support manual approval and configurable Auto Print.
- Before dispatch, validate document, price, selected printer, paper/media, settings and job authorization.
- Use safe load balancing across compatible printers based on availability, capabilities, queue length and error state.
- Never send a job to a printer that does not support its requested settings.
- Track spooler acceptance, processing and error states separately from operator-confirmed physical completion.
- If output is uncertain, flag for operator review; do not automatically reprint and risk duplicates.

## 10. Durable offline queue and job lifecycle

- Persist jobs and state transitions in SQLite/local durable storage.
- Queue must survive app restart, Windows restart, internet loss and temporary printer unavailability.
- Use idempotency keys and a transactionally safe dispatch model.
- Preserve ordering where required; allow controlled priority and operator intervention.
- Provide retry, pause, resume, cancel (when safe), failed-job review and recovery tools.
- Do not delete a document/job until successful fulfilment and retention policy permit deletion, or an authorized cancellation policy applies.
- Distinguish accepted, queued, processing, spooler-submitted, awaiting operator confirmation, completed, failed and cancelled.
- Record who/what changed state and when.

## 11. Passport photo maker

Provide a useful workflow with:
- Camera capture and file picker.
- Face detection/face alignment assistance, with manual override.
- Auto and manual crop, zoom, position and rotation.
- Indian passport-photo preset, with dimensions and background rules configurable and verified against current official requirements before release.
- Background removal/replacement with white, blue or custom background options.
- Brightness/contrast and preview.
- Multiple photos arranged on A4 with print preview.
- Save/export and submit to print queue.

Image processing may be local or optional cloud (e.g. Cloudflare/Replicate) after a privacy and cost review. Keep secrets server-side. Provide a manual/local fallback if cloud processing is disabled or unavailable. Do not guarantee official acceptance of a photo.

## 12. ID/document scanner

- Camera capture and file import.
- Edge detection, perspective correction and auto/manual crop.
- Front/back ID capture.
- A4/legal/custom page presets.
- Image enhancement and rotation.
- Multi-page PDF generation.
- Preview, save/export and print submission.
- Preserve originals until the user confirms the processed result.

## 13. Photocopy mode

- Camera capture or upload source.
- Select copies, paper size, colour/B&W, simplex/duplex and supported scaling modes.
- Preview and server-calculated price.
- Queue and print through the Windows print server.
- Track each copy job with idempotency and operator-verification safeguards.

## 14. Loyalty, billing and payments

### Loyalty
- Optional and shop-configurable.
- Support anonymous customer identifier or opt-in account.
- Count eligible completed and paid orders only according to shop rules.
- Maintain an auditable ledger.
- Use one-time reward tokens and idempotent redemption.
- Validate redemption locally; sync safely if cloud is enabled.
- Prevent replay, duplicate rewards and self-awarded completion.

### Payments
Optional methods may include cash, UPI QR and a supported payment gateway.
- Never trust a browser-supplied “paid” flag.
- Verify gateway status server-side where applicable.
- Do not store card details.
- Track refunds, reversals and payment references accurately.
- Cash collection may be recorded by authorized staff.

## 15. Android applications

Build distinct Customer, Counter and Admin apps. Basic customer QR printing must remain available in a browser.

### Customer app
Shop discovery/saved shops, QR scan, shop information, uploads, print settings, passport photo maker, scanner, photocopy, job tracking, notifications, optional history/rewards and help.

### Counter app
Secure pairing/login, assigned shop/counter, job queue, document preview, printer selection, start/pause/retry/cancel according to permissions, completion/failure handling, reports where authorized, counter QR, Auto Print control and printer status. The app controls the Windows print service through authenticated APIs; do not claim an Android phone directly drives a Windows-attached printer.

### Admin app
Shop profile, counters, staff/roles, printers, services/pricing, orders, loyalty, website content, reports, backup/cloud settings and app-update information. Enforce role-based permissions on the server, not just in the UI.

Use a consistent PrintSetu design system, accessible typography, clear status labels, loading/error/empty states and responsive layouts.

## 16. Optional cloud services

Cloud must be optional and separately configurable. If selected, create dedicated PrintSetu-owned projects and credentials, never reuse Ashiana Attendance infrastructure.

Potential cloud capabilities:
- Remote signaling/relay coordination.
- Optional backup and encrypted sync.
- Optional notifications.
- Shop website/config publishing.
- Optional reports across authorized devices.
- Optional image processing.
- Update metadata and release distribution.

Cloud-disabled mode must retain local Wi-Fi printing, desktop operations, local queue, local reports and documented local configuration/website workflows. Clearly label features that genuinely require cloud.

## 17. Security, privacy and compliance

Follow `SECURITY.md` as a mandatory release gate. Use least privilege, secure pairing, encrypted communications, short-lived tokens, server-side validation, role checks, audit logging, secret management, retention controls and secure backups. Do not put secrets in QR codes, APKs, website JavaScript, source control or logs.

## 18. Testing and acceptance

Follow `TESTING.md`. Test on real Windows machines, Android devices, browsers, networks and physical printers. A successful build or mock printer is not proof of physical printing.

Acceptance must include:
- Local Wi-Fi workflow with internet disconnected.
- Remote workflow from an external network, if remote is claimed.
- Windows install/update/repair/uninstall.
- Durable queue recovery after app and PC restart.
- Multiple compatible/incompatible printer routing.
- Price tampering and duplicate-job tests.
- Token expiry and unauthorized-access tests.
- Physical print verification for supported printer models.
- Android and browser tests.
- Cloud-disabled mode tests.
- Secret scanning and dependency/security review.

## 19. Development phases

Proceed in small, reviewable phases:

1. Requirements validation, architecture, feasibility and repository setup.
2. Windows desktop shell and local service foundation.
3. SQLite schema, migrations, local file storage and audit.
4. Printer discovery, print pipeline and job lifecycle.
5. Local authenticated API and local Wi-Fi customer workflow.
6. Shop website, configuration and QR generation.
7. Remote connectivity design and implementation (only after security review).
8. Customer Android app.
9. Counter Android app.
10. Admin Android app.
11. Passport photo maker and ID scanner.
12. Photocopy and additional services.
13. Offline queue hardening, load balancing and alerts.
14. Loyalty, billing, payment integration and reports.
15. Optional cloud services and backup.
16. Integration, security, performance, accessibility and physical-device testing.
17. Installers, APKs, release automation and documentation.

Do not start every phase simultaneously. Present a plan and obtain approval before major implementation.

## 20. Required deliverables

- Independent PrintSetu source repository.
- Windows desktop application and local print server.
- Windows installer (.exe or .msi).
- Shop website and QR customer page.
- Customer, Counter and Admin Android APKs and source.
- SQLite schema/migrations and local storage design.
- Optional cloud source/configuration, isolated from other products.
- Printer integration, durable queue, photo maker, scanner, photocopy, loyalty, billing and reports.
- Build/release automation, setup guides, operator guide, architecture, security and test reports.

## 21. AI agent working agreement

Before coding:
1. Read this entire file and all companion project documents.
2. Inspect the repository and report what exists.
3. Identify contradictions, unknowns, technical risks and decisions requiring user input.
4. Propose a phased roadmap with acceptance criteria.
5. Do not invent credentials, accounts, printers, test results or deployment outcomes.

For every implementation task:
- Make focused changes and explain the reason.
- Preserve existing user data.
- Add/update tests and docs.
- Run relevant builds, tests, lint and security checks.
- Report exact commands and real results, including failures.
- List changed files and unresolved risks.
- Ask before destructive actions, production changes, publishing, merging or releasing.

**First task:** Complete Phase 1 only. Deliver the architecture proposal, repository structure, technology comparison, threat model outline, phased plan and open questions. Wait for approval before major implementation.