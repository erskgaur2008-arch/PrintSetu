# PrintSetu — Google Play Store Release Checklist (`.aab`)

Publishing **PrintSetu Shop Counter** (`com.printsetu.counter`) and **PrintSetu Shop Admin** (`com.printsetu.admin`) on Google Play removes **Google Play Protect** sideload warnings completely and provides automatic Play-managed updates.

> Note: **PrintSetu Super Admin** (`com.printsetu.superadmin`) is a private founder tool and should **not** be listed publicly on Google Play.

## 1. Automated `.aab` Build & Signing
- Build with `-Pplaystore=true`:
  ```bash
  gradle -p src/android -Pplaystore=true :app-counter:bundleRelease :app-admin:bundleRelease
  ```
- Enabling `-Pplaystore=true` automatically overlays `src/play/AndroidManifest.xml` to **remove `REQUEST_INSTALL_PACKAGES`** (Google Play rejects self-updating apps that declare it).
- Both `.aab` bundles are signed with the persistent PrintSetu release keystore stored in GitHub Actions Secrets (`PRINTSETU_KEYSTORE_*`, SHA-256 `97:6D:57:8F:C5:98:A2:57:7D:F4:70:B7:F1:F2:18:0F:C0:55:FC:1C:D2:A1:42:09:E9:84:45:A2:F7:2F:CD:BA`).
- CI uploads signed `.aab` artifacts as `printsetu-playstore-aabs` in `.github/workflows/build-artifacts.yml`.

## 2. Store Listing Copy
- **Counter App Name:** `PrintSetu Shop Counter`
  - **Short description:** `Manage walk-in QR print queues, quotes & local printers on shop Wi-Fi.`
- **Admin App Name:** `PrintSetu Shop Admin`
  - **Short description:** `Control PrintSetu pricing, printers, staff pairing & daily reports.`
- **Category:** Business / Productivity
- **Privacy Policy URL:** `https://erskgaur2008-arch.github.io/PrintSetu/product/privacy.html`

## 3. Play Console Data Safety Answers
- **Data collected:** None sent to PrintSetu servers by default (local-first Wi-Fi operation).
- **Optional cloud sync (Admin/Shop Dashboard):** Only anonymized operational telemetry (job counts, printer names/statuses, daily INR totals) — **no customer files, photos, or names**.
- **Encryption in transit:** Yes (`usesCleartextTraffic="false"`, HTTPS only).
- **Ads / Third-party tracking:** No.
- **Account deletion:** Shops can email `erskgaur2008@gmail.com` or open a deletion request as linked in the Privacy Policy.

## 4. Required Play Console Assets
- App icon: `512 × 512 px` PNG (export from `assets/brand/printsetu-mark.svg`).
- Feature graphic: `1024 × 500 px` PNG.
- Phone screenshots: minimum 2 screenshots (`16:9` or `9:16`, 320–3840 px) per app showing Counter Queue / Admin Controls.
- Rollout order: **Internal Testing** → verify install & Play update with 0 warnings → **Closed Testing** (if required by new personal developer account policy) → **Production**.

## 5. Before Submitting
- Keep the exact `PRINTSETU_KEYSTORE_*` GitHub Secrets backed up safely — enable **Play App Signing** in Google Play Console and upload the `.aab` as your upload key.
- Increment `versionCode` in `build.gradle.kts` for every Play upload.
