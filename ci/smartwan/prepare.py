#!/usr/bin/env python3
"""Prepare C8 SmartWAN 1.2.2-r4 from an unmodified upstream 1.2.2-r3 checkout."""
import argparse
from hashlib import sha256
import os
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
PACKAGES = ("smartwan", "luci-app-smartwan")
# gzq7657/smartwan 325074622b99a6630e460ca12c0c1d109e7db53e
UPSTREAM_SHA = "d22cd06fb80ccf781f3a0389e04ae9bbe3127a5f53bf0b769cb14d0d38e0a32b"


def verify_source(root):
    """Pin both packages, the bundler and the other files touched by c8.patch."""
    paths = [root / "tools/bundle_ucode.py", root / "docs/design-v2.md", root / "tests/test_contract.py"]
    for package in PACKAGES:
        paths.extend(p for p in (root / package).rglob("*") if p.is_file())
    digest = sha256()
    crlf = {}
    for path in sorted(paths, key=lambda p: p.relative_to(root).as_posix()):
        raw = path.read_bytes()
        data = raw.replace(b"\r\n", b"\n")
        digest.update(path.relative_to(root).as_posix().encode() + b"\0")
        digest.update(sha256(data).digest())
        if data != raw:
            crlf[path] = data
    if digest.hexdigest() != UPSTREAM_SHA:
        raise SystemExit("Expected fresh SmartWAN 1.2.2-r3 source files")
    for path, data in crlf.items():
        path.write_bytes(data)


def apply_patch(root):
    # Extracted archives may be nested in a different Git worktree. Do not
    # let Git resolve patch paths relative to that repository or skip hunks.
    env = os.environ.copy()
    for key in ("GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
        env.pop(key, None)
    env["GIT_CEILING_DIRECTORIES"] = str(root.parent)
    patch = (HERE / "c8.patch").read_bytes().replace(b"\r\n", b"\n")
    for flags in (["--check"], []):
        subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "--whitespace=error", *flags, "-"],
                       input=patch, cwd=root, env=env, check=True)
    for package in PACKAGES:
        makefile = (root / package / "Makefile").read_text(encoding="utf-8")
        if not {"PKG_VERSION:=1.2.2", "PKG_RELEASE:=4"}.issubset(makefile.splitlines()):
            raise SystemExit(f"Expected {package} 1.2.2-r4 after patching")
        if package == "smartwan" and "+ip-full" not in makefile.replace(":=", " ").split():
            raise SystemExit("Expected SmartWAN to depend on ip-full")


def prepare(root):
    verify_source(root)
    cfg = root / "smartwan/files/etc/config/smartwan"
    sources = [line for line in cfg.read_text(encoding="utf-8").splitlines() if line.startswith("\tlist source ")]
    if len(sources) != 5:
        raise SystemExit("Expected the five upstream GEO data sources")
    profile = (HERE / "profile.uci").read_text(encoding="utf-8").rstrip()
    apply_patch(root)
    cfg.write_bytes((profile + "\n" + "\n".join(sources) + "\n").encode("utf-8"))
    for args in ([], ["--check"]):
        subprocess.run([sys.executable, "-X", "utf8", "tools/bundle_ucode.py", *args], cwd=root, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    prepare(parser.parse_args().source.resolve())
