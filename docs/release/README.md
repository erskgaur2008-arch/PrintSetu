# PrintSetu — Release & Reproducible Build Guide

## Mandatory Pre-Release Gates
Do **not** publish, sign, distribute, or merge a release without completing:
1. All automated CI checks green (`.NET 10` cross-platform + `windows-latest`, `customer-page`, `shop-site`, Android Gradle build + JUnit tests, hygiene & license check).
2. Gitleaks secret scan clean across source, web bundles, APKs, and MSI payloads.
3. Physical printer verification on every declared printer model/driver (see `TESTING.md` §3 & ADR 0009).
4. Real Android Chrome & iOS Safari QR tests over local Wi-Fi (internet disconnected) with validated TLS (`ADR 0004`).
5. Fresh Windows 10 22H2 / Windows 11 install, repair, upgrade, and uninstall verification (confirming `%ProgramData%\PrintSetu` data retention on uninstall).
6. Explicit user approval before publishing or releasing.

## Reproducible Build Commands (Windows Release Machine / CI)
```powershell
# 1. Cross-platform & Windows .NET 10 publish
dotnet publish src/windows/PrintSetu.LocalService -c Release -r win-x64 --self-contained false -o build/publish/service
dotnet publish src/windows/PrintSetu.Desktop -c Release -r win-x64 --self-contained false -o build/publish/desktop

# 2. Static web bundles
pnpm --dir src/web/customer-page install --frozen-lockfile
pnpm --dir src/web/customer-page build
pnpm --dir src/web/shop-site install --frozen-lockfile
pnpm --dir src/web/shop-site build

# 3. WiX Toolset v5 MSI installer (sign with Authenticode before distribution)
dotnet tool install --global wix --version 5.0.2
New-Item -ItemType Directory -Force -Path artifacts | Out-Null
Push-Location build/windows
wix build PrintSetu.wxs -arch x64 -o ../../artifacts/PrintSetu-Setup-unsigned.msi
Pop-Location
Get-FileHash artifacts/PrintSetu-Setup-unsigned.msi -Algorithm SHA256
```

## Automated Unsigned Test Artifacts (GitHub Actions)
Run `.github/workflows/build-artifacts.yml` (via `workflow_dispatch`, `v*` tag, or PR touching packaging files) to download:
- `printsetu-windows-installer-unsigned`: `PrintSetu-Setup-unsigned.msi` + `SHA256SUMS.txt`
- `printsetu-android-debug-apks`: `app-counter-debug.apk`, `app-admin-debug.apk` + `SHA256SUMS.txt` (customers use QR browser only — no customer APK)

## Android Staff Release APKs
```bash
# Configure signing keys via CI/keystore secrets outside source control.
cd src/android && gradle :core:common:test :app-counter:assembleDebug :app-admin:assembleDebug
```
