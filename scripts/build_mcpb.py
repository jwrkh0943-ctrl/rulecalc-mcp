#!/usr/bin/env python3
"""Build the MCPB bundle: dist/rulecalc-mcp.mcpb

An .mcpb is a zip whose top level holds manifest.json plus the server and its
data. rulecalc-mcp has no dependencies, so the bundle is just the source tree.

    python3 scripts/build_mcpb.py
"""

import hashlib
import json
import os
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INCLUDE = ["manifest.json", "server/index.js", "data/rules-2026.json", "README.md", "LICENSE"]
OUT_DIR = os.path.join(ROOT, "dist")
OUT = os.path.join(OUT_DIR, "rulecalc-mcp.mcpb")


def main() -> None:
    manifest = json.load(open(os.path.join(ROOT, "manifest.json"), encoding="utf-8"))
    version = manifest["version"]
    os.makedirs(OUT_DIR, exist_ok=True)
    if os.path.exists(OUT):
        os.remove(OUT)
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as zf:
        for rel in INCLUDE:
            path = os.path.join(ROOT, rel)
            if not os.path.exists(path):
                raise SystemExit(f"missing file: {rel}")
            zf.write(path, rel)
    digest = hashlib.sha256(open(OUT, "rb").read()).hexdigest()
    size = os.path.getsize(OUT)
    print(f"built {OUT} ({size} bytes) version {version}")
    print(f"sha256 {digest}")
    print("\nserver.json packages[0].fileSha256:")
    print(f'  "{digest}"')


if __name__ == "__main__":
    main()
