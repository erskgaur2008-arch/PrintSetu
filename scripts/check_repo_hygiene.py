#!/usr/bin/env python3
"""PrintSetu repository hygiene, isolation, link, and basic secret check.

Zero external dependencies (Python 3 stdlib only). Intended to run locally
and in CI starting in Phase 1.
"""

from __future__ import annotations

import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

REQUIRED_FILES = [
    "MASTER_PROMPT.md",
    "PROJECT_PLAN.md",
    "PROGRESS.md",
    "ARCHITECTURE.md",
    "SECURITY.md",
    "TESTING.md",
    "README.md",
    ".gitignore",
    ".editorconfig",
    "global.json",
    "Directory.Build.props",
    "Directory.Packages.props",
    "docs/decisions/README.md",
    "contracts/openapi/README.md",
    ".github/workflows/ci.yml",
]

SKIP_DIRS = {".git", "node_modules", "bin", "obj", ".gradle", "dist", "build", "vault"}
TEXT_SUFFIXES = {
    ".md", ".json", ".yml", ".yaml", ".xml", ".props", ".targets",
    ".cs", ".csproj", ".sln", ".ts", ".tsx", ".js", ".jsx", ".css",
    ".html", ".kt", ".kts", ".py", ".sh", ".ps1", ".txt", ".env",
}

# Documentation files permitted to mention "Ashiana Attendance" solely for isolation rules.
ASHIANA_DOC_ALLOWLIST = {
    "MASTER_PROMPT.md",
    "PROJECT_PLAN.md",
    "PROGRESS.md",
    "ARCHITECTURE.md",
    "SECURITY.md",
    "README.md",
}

SECRET_PATTERNS = [
    ("Private key block", re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----")),
    ("AWS Access Key ID", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("GitHub PAT", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b")),
    ("Google API Key", re.compile(r"\bAIza[0-9A-Za-z\-_]{35}\b")),
    ("Slack Token", re.compile(r"\bxox[baprs]-[0-9A-Za-z\-]{10,}\b")),
]

MD_LINK_RE = re.compile(r"\[[^\]]+\]\(([^)#\s]+)(?:#[^)]*)?\)")


def iter_files() -> list[Path]:
    files: list[Path] = []
    for path in ROOT.rglob("*"):
        if any(part in SKIP_DIRS for part in path.parts):
            continue
        if path.is_file():
            files.append(path)
    return sorted(files)


def check_required_files(errors: list[str]) -> None:
    for rel in REQUIRED_FILES:
        if not (ROOT / rel).is_file():
            errors.append(f"Missing required file: {rel}")


def check_global_json(errors: list[str]) -> None:
    path = ROOT / "global.json"
    if not path.is_file():
        return
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        errors.append(f"Invalid global.json: {exc}")
        return
    sdk = data.get("sdk", {})
    version = str(sdk.get("version", ""))
    if not version.startswith("10."):
        errors.append(f"global.json must target .NET 10 LTS, found '{version}'")
    if sdk.get("allowPrerelease", False) is not False:
        errors.append("global.json must set allowPrerelease to false")


def check_xml_files(errors: list[str]) -> None:
    for rel in ("Directory.Build.props", "Directory.Packages.props"):
        path = ROOT / rel
        if not path.is_file():
            continue
        try:
            ET.parse(path)
        except ET.ParseError as exc:
            errors.append(f"Invalid XML in {rel}: {exc}")


def check_secrets_isolation_and_links(files: list[Path], errors: list[str]) -> None:
    for path in files:
        rel = path.relative_to(ROOT).as_posix()
        if path.suffix.lower() not in TEXT_SUFFIXES and path.name not in {".gitignore", ".editorconfig"}:
            continue
        try:
            content = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue

        # Secret scan (skip this script itself to avoid matching pattern literals)
        if rel != "scripts/check_repo_hygiene.py":
            for label, pattern in SECRET_PATTERNS:
                if pattern.search(content):
                    errors.append(f"Potential secret ({label}) found in {rel}")

        # Product isolation check (skip docs allowlist and this script)
        if rel not in ASHIANA_DOC_ALLOWLIST and rel != "scripts/check_repo_hygiene.py":
            if "ashiana" in content.lower():
                errors.append(f"Unexpected reference to 'ashiana' outside isolation docs: {rel}")

        # Relative markdown link validation
        if path.suffix.lower() == ".md":
            for match in MD_LINK_RE.finditer(content):
                target = match.group(1)
                if "://" in target or target.startswith("mailto:") or target.startswith("#"):
                    continue
                resolved = (path.parent / target).resolve()
                if not resolved.exists():
                    errors.append(f"Broken markdown link in {rel}: '{target}'")


def main() -> int:
    errors: list[str] = []
    files = iter_files()
    check_required_files(errors)
    check_global_json(errors)
    check_xml_files(errors)
    check_secrets_isolation_and_links(files, errors)

    if errors:
        print("FAILED — Repository hygiene checks found issues:")
        for err in errors:
            print(f"  - {err}")
        return 1

    print(f"PASSED — Checked {len(files)} files: required docs, configs, isolation, secrets, and markdown links OK.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
