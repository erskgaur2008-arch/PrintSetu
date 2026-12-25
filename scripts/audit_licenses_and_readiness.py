#!/usr/bin/env python3
"""PrintSetu dependency, EOL, and commercial license audit (Phase 17).

Checks pinned NuGet packages and npm manifests for prohibited AGPL libraries
and end-of-life .NET references.
"""

from __future__ import annotations

import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

PROHIBITED_DEPS = [
    "ghostscript",
    "mupdf",
    "itext",
    "itextsharp",
    "itext7",
    "agpl",
    "imagesharp",  # requires commercial license above revenue threshold; review explicitly
]


def audit_nuget(errors: list[str]) -> int:
    props = ROOT / "Directory.Packages.props"
    tree = ET.parse(props)
    count = 0
    for elem in tree.getroot().iter("PackageVersion"):
        pkg = elem.attrib.get("Include", "")
        ver = elem.attrib.get("Version", "")
        count += 1
        lower = pkg.lower()
        for bad in PROHIBITED_DEPS:
            if bad in lower:
                errors.append(f"Prohibited/review-required NuGet package: {pkg} {ver}")
        if "-" in ver:
            errors.append(f"Prerelease NuGet package forbidden: {pkg} {ver}")
        if pkg.startswith(("Microsoft.EntityFrameworkCore", "Microsoft.Data.Sqlite", "Microsoft.AspNetCore", "Microsoft.Extensions.Hosting")):
            if ver.startswith(("6.", "7.", "8.", "9.")):
                errors.append(f"EOL .NET package version detected: {pkg} {ver}")
    return count


def audit_npm(errors: list[str]) -> int:
    count = 0
    for manifest in sorted((ROOT / "src/web").rglob("package.json")):
        if "node_modules" in manifest.parts:
            continue
        data = json.loads(manifest.read_text(encoding="utf-8"))
        for section in ("dependencies", "devDependencies"):
            for pkg, ver in data.get(section, {}).items():
                count += 1
                lower = pkg.lower()
                for bad in PROHIBITED_DEPS:
                    if bad in lower:
                        errors.append(f"Prohibited npm package in {manifest.relative_to(ROOT)}: {pkg} {ver}")
                if re.search(r"-(?:alpha|beta|rc)\b", str(ver), re.IGNORECASE):
                    errors.append(f"Prerelease npm package in {manifest.relative_to(ROOT)}: {pkg} {ver}")
    return count


def audit_android_gradle(errors: list[str]) -> int:
    count = 0
    dep_re = re.compile(r'["\']([A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:[A-Za-z0-9_.+-]+)["\']')
    for gradle_file in sorted((ROOT / "src/android").rglob("*.gradle.kts")):
        if "build" in gradle_file.parts or ".gradle" in gradle_file.parts:
            continue
        text = gradle_file.read_text(encoding="utf-8")
        for match in dep_re.finditer(text):
            coord = match.group(1)
            # Skip Gradle plugin/version strings that are not maven deps if needed; all match group:artifact:ver
            parts = coord.split(":")
            if len(parts) != 3:
                continue
            group, artifact, ver = parts
            if group.startswith("http"):
                continue
            count += 1
            lower = f"{group}:{artifact}".lower()
            for bad in PROHIBITED_DEPS:
                if bad in lower:
                    errors.append(f"Prohibited Android dep in {gradle_file.relative_to(ROOT)}: {coord}")
            if re.search(r"-(?:alpha|beta|rc)\b", ver, re.IGNORECASE):
                errors.append(f"Prerelease Android dep in {gradle_file.relative_to(ROOT)}: {coord}")
    return count


def main() -> int:
    errors: list[str] = []
    nuget_count = audit_nuget(errors)
    npm_count = audit_npm(errors)
    gradle_count = audit_android_gradle(errors)

    if errors:
        print("FAILED — Dependency/license audit found issues:")
        for e in errors:
            print(f"  - {e}")
        return 1

    print(
        f"PASSED — Audited {nuget_count} NuGet packages, {npm_count} npm dependencies, "
        f"and {gradle_count} Android Gradle coordinates: zero AGPL/EOL/prerelease issues."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
