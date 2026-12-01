#!/usr/bin/env python3
"""Stage a trusted, uncompressed git archive for the off-box builder."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile

args = argparse.ArgumentParser()
args.add_argument("revision")
args.add_argument("sha256")
args.add_argument("archive", type=Path)
args.add_argument("--root", type=Path, default=Path("/opt/andy-blog-offbox"))
options = args.parse_args()
if not re.fullmatch("[0-9a-f]{40}", options.revision):
    args.error("expected a full Git commit")
if not re.fullmatch("[0-9a-f]{64}", options.sha256):
    args.error("expected an archive SHA-256")

sources = options.root / "sources"
sources.mkdir(parents=True, exist_ok=True)
target = sources / options.revision
with options.archive.open("rb") as stream:
    digest = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(block)
    if digest.hexdigest() != options.sha256:
        args.error("archive checksum mismatch")
    stream.seek(0)
    commit = subprocess.check_output(["git", "get-tar-commit-id"], stdin=stream, text=True).strip()
    if commit != options.revision:
        args.error("archive commit mismatch")
    if target.exists():
        if (target / ".source-archive-sha256").read_text().strip() != options.sha256:
            args.error("a different archive is already staged for this commit")
    else:
        stream.seek(0)
        with tempfile.TemporaryDirectory(dir=sources) as tmp:
            stage = Path(tmp) / "source"
            stage.mkdir()
            with tarfile.open(fileobj=stream, mode="r:") as archive:
                for item in archive:
                    name = Path(item.name)
                    if name.is_absolute() or ".." in name.parts or not (item.isfile() or item.isdir()):
                        args.error("unexpected entry in source archive")
                    if item.isdir():
                        (stage / name).mkdir(parents=True, exist_ok=True)
                        continue
                    dest = stage / name
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with archive.extractfile(item) as src, dest.open("xb") as out:
                        shutil.copyfileobj(src, out)
                    dest.chmod(0o755 if item.mode & 0o111 else 0o644)
            if not (stage / "host/offbox-remote-build.sh").is_file():
                args.error("builder entry point missing")
            (stage / ".deploy-source-revision").write_text(commit + "\n")
            (stage / ".deploy-source-kind").write_text("offbox-source\n")
            (stage / ".source-archive-sha256").write_text(options.sha256 + "\n")
            os.rename(stage, target)
print(target)
