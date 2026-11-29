"""Exercise the offline upgrade on an independent copy of a completed pre-plugin run."""
from pathlib import Path
import hashlib
import json
import shutil
import sqlite3
import subprocess
import sys

source, target, exe, ink, notes = (Path(v).resolve() for v in sys.argv[1:])
evidence = Path(__file__).resolve().parents[1] / "evidence/tool-plugins"
if source.parent not in (evidence/"capacity", evidence/"p0") or target.parent != evidence/"p6-recovery" or any(target.iterdir()):
    raise ValueError("Expected an old isolated fixture and a fresh rehearsal root")
identity = json.loads(Path(str(source)+".identity.json").read_text("utf-8-sig"))
if identity["exitCode"] != 0 or (source/"quickgen-isolated-v1").read_bytes() != b"QuickGen isolated test data v1":
    raise ValueError("Old fixture is incomplete")
old = {}
if (source/"config.json").is_file():
    old = json.loads((source/"config.json").read_bytes())
    if "toolRegistry" in old:
        raise ValueError("Fixture already has a tool registry")
    shutil.copyfile(source/"config.json", target/"config.json")
for directory in ("covers", "resource-store/blobs", "resource-store/staging", "resource-store/migration-backups"):
    if (source/directory).is_dir():
        shutil.copytree(source/directory, target/directory)
(target/"resource-store").mkdir(exist_ok=True)
for name in ("metadata.sqlite","metadata.sqlite-wal","metadata.sqlite-shm"):
    original=source/"resource-store"/name
    if original.exists():
        shutil.copyfile(original,target/"resource-store"/name)
shutil.copyfile(source/"quickgen-isolated-v1",target/"quickgen-isolated-v1")
def hashes():
    return {p.relative_to(target).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in (target/"resource-store").rglob("*") if p.is_file() and p.name != "writer.lock"}
before=hashes()
cmd=[exe,"--isolated-data",target,"--adopt-legacy-tool-copy",ink,notes]
subprocess.run(cmd,check=True,creationflags=subprocess.CREATE_NO_WINDOW)
new=json.loads((target/"config.json").read_bytes())
assert all(new[k]==v for k,v in old.items())
assert all(new["toolRegistry"]["tools"][k]["enabled"] for k in ("ink","notes"))
assert hashes()==before
assert subprocess.run(cmd,creationflags=subprocess.CREATE_NO_WINDOW).returncode!=0
assert json.loads((target/"config.json").read_bytes())==new
database=target/"resource-store/metadata.sqlite"
with sqlite3.connect(database.as_uri()+"?mode=ro",uri=True) as conn:
    items=[json.loads(row[0]) for row in conn.execute("SELECT note_json FROM notes")]
proof={"oldFixture":str(source),"writerFilesUnchanged":len(before),"preservedConfigFields":list(old),
       "residentNotes":sum(bool(v["resident"] and not v["deleted"]) for v in items),"notes":len(items),
       "replayRejected":True}
Path(str(target)+".adoption.json").write_text(json.dumps(proof,indent=2),"utf-8")
print(json.dumps(proof))
