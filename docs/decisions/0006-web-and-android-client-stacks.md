# ADR 0006: Web and Android Client Technology Stacks

- **Status:** Accepted
- **Date:** 2026-12-25

## Context
PrintSetu delivers two web frontends (Shop Website, QR Customer Page) and three Android apps (Customer, Counter, Admin) sharing API contracts and visual consistency.

## Decision
1. **Web clients (`src/web/`):** **Vite + React + TypeScript + Tailwind CSS**, producing pure static assets.
   - Enables embedding the QR Customer Page directly inside `PrintSetu.LocalService` for offline LAN serving.
   - Enables static CDN hosting for the public Shop Website.
   - Share UI tokens and generated OpenAPI TypeScript clients across both apps.
2. **Android clients (`src/android/`):** **Native Kotlin 2.x + Jetpack Compose (Material 3) + AGP 9.x** in a multi-module Gradle monorepo:
   - Shared modules: `:core:designsystem`, `:core:network`, `:core:auth`, `:core:imaging`.
   - Separate app targets: `:app-counter`, `:app-admin` (staff-only; Customer Android app removed 2026-12-26 — walk-in customers use QR browser page only).
   - Always commit and use a pinned Gradle Wrapper (`gradlew`); do not rely on system-installed Gradle versions.
   - Target minimum Android API: **API 26 / Android 8.0**.
3. **API contract:** Define a single OpenAPI specification in `contracts/openapi/` (Phase 6) as the source of truth for Web and Android clients.

## Consequences
- Fast, low-footprint browser experience for Android & iOS walk-in customers without SSR runtime overhead.
- Native Android camera, ML Kit scanning, background upload, and TLS cert pinning without cross-platform bridge friction.
