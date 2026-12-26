# ADR 0004: Local Wi-Fi HTTPS Trust and Device Pairing Strategy

- **Status:** Accepted (validate with real Android/iOS browsers in Phase 6/7)
- **Date:** 2026-12-25

## Context
Walk-in Android Chrome and iOS Safari block mixed content and display harsh trust warnings for self-signed TLS certificates on LAN IPs (`https://192.168.x.x`). `SECURITY.md` §4 prohibits falling back to unauthenticated HTTP as a shortcut.

## Decision — Hybrid Trust Model
1. **Counter & Admin Android apps (LAN):** Connect via direct HTTPS to the Windows service using **device-paired certificate pinning** (pinning the shop certificate SHA-256 fingerprint exchanged during one-time pairing). Works **100% offline from day 1**.
2. **Customer QR Browser (LAN, primary):** Use a per-shop subdomain (e.g., `<shop>.lan.printsetu.in`) resolving to the shop PC's LAN IP with an **ACME DNS-01 TLS certificate** cached locally. Initial issuance and periodic 90-day renewal require brief internet access; printing between renewals operates offline on the LAN provided local DNS/mDNS resolves.
3. **Strictly air-gapped shops:** Browser silent trust of private CAs is not realistic for walk-in phones. Clearly document this limitation and use a **counter-assisted workflow** (via Counter Android app or USB/local counter kiosk) rather than downgrading to unauthenticated HTTP. (Customer APK was retired on 2026-12-26 in favor of QR browser-only.)
4. **Network binding & QR rules:**
   - Bind only to the selected LAN adapter + loopback, with firewall rules scoped to the **Private** Windows network profile.
   - QR codes contain **only public identifiers and URLs** — never secrets, passwords, or permanent bearer tokens.
   - Issue short-lived, hashed, single-job access tokens on session creation.

## Consequences
- Preserves security without forcing walk-in customers to install root CA profiles.
- Adds a lightweight certificate-renewal and DNS resolution component to validate thoroughly in Phase 6/7.
