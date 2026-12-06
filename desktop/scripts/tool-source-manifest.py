"""Freeze source hashes for a QuickGen official-tools build and verify them after compilation."""
import hashlib
import json
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[2]
desktop = root / "desktop"
files = set()
for directory in ("plugins", "ui", "src-tauri/src", "src-tauri/icons", "src-tauri/capabilities", "src-tauri/nsis"):
    files.update(path for path in (desktop / directory).rglob("*") if path.is_file())
for name in ("package.json", "package-lock.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock",
             "src-tauri/tauri.conf.json", "src-tauri/build.rs", "src-tauri/frontend-assets.json",
             "src-tauri/official-tools.json", "scripts/build-note-editor.mjs", "scripts/build-official-tools.mjs",
             "scripts/desktop.cmd", "scripts/package-candidate.ps1"):
    files.add(desktop / name)
for name in ("notes-recovery.md", "tool-plugins-usage.md"):
    files.add(root / "docs/quickgen" / name)
snapshot = {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest().upper() for p in sorted(files)}
target = Path(sys.argv[1])
if target.exists():
    before = json.loads(target.read_bytes())
    different = [p for p in sorted(set(before) | set(snapshot)) if before.get(p) != snapshot.get(p)]
    if different:
        raise SystemExit("Build inputs changed: " + ", ".join(different))
else:
    target.write_text(json.dumps(snapshot, indent=2) + "\n", "utf-8")
print(len(snapshot), "source files verified")
