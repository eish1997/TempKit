"""Add a native Windows package to an unsigned catalog payload before signing it."""
import argparse
import hashlib
import json
import zipfile
from pathlib import Path

parser = argparse.ArgumentParser()
for arg in ("base", "zip", "output"):
    parser.add_argument(arg, type=Path)
for arg in ("id", "version", "min-host-version", "url", "description"):
    parser.add_argument("--" + arg, required=True)
parser.add_argument("--sequence", type=int, required=True)
args = parser.parse_args()
catalog = json.loads(args.base.read_text(encoding="utf-8-sig"))
if args.sequence <= catalog["sequence"]:
    parser.error("sequence must increase")
with zipfile.ZipFile(args.zip) as archive:
    files = sorted((f for f in archive.infolist() if not f.is_dir()), key=lambda f: f.filename)
    manifest = hashlib.sha256()
    for member in files:
        with archive.open(member) as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        manifest.update(f"{digest}  {member.filename}\n".encode())
with args.zip.open("rb") as stream:
    digest = hashlib.file_digest(stream, "sha256").hexdigest()
native = [p for p in catalog.get("native_packages", []) if p["id"] != args.id]
native.append(dict(id=args.id, version=args.version, minHostVersion=args.min_host_version,
                   bytes=args.zip.stat().st_size, sha256=digest, manifestSha256=manifest.hexdigest(),
                   url=args.url, description=args.description))
catalog.update(schema=2, sequence=args.sequence, native_packages=native)
with args.output.open("x", encoding="utf-8") as out:
    json.dump(catalog, out, ensure_ascii=False, separators=(",", ":"))
