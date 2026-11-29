"""Reopen a fresh raw copy of an interrupted synthetic plugin workload, including SQLite WAL."""
import hashlib
import json
import shutil
import sqlite3
import sys
from pathlib import Path

action, old_arg, new_arg = sys.argv[1:]
old, new = Path(old_arg).resolve(), Path(new_arg).resolve()
desktop = Path(__file__).resolve().parents[1]
base = desktop / "evidence/tool-plugins"
assert old.parent == base/"capacity" and new.parent == base/"p6-recovery"
assert old.name.startswith("notes-rich-capacity-") and new.name.startswith("default-launch-")
crash = json.loads(Path(str(old)+".crash-identity.json").read_bytes())
assert crash["exitCode"] == 124 and crash["confirmedEdits"] >= 1 and crash["status"] == "expected-crash"
assert (old/"quickgen-isolated-v1").read_bytes() == b"QuickGen isolated test data v1"
store = new/"resource-store"
proof_file = Path(str(new)+".restart-proof.json")
config = json.loads((old/"config.json").read_bytes())

def snapshot():
    with sqlite3.connect((store/"metadata.sqlite").as_uri()+"?mode=ro",uri=True) as conn:
        assert conn.execute("PRAGMA integrity_check").fetchone()==("ok",)
        notes = sorted((json.loads(row[0]) for row in conn.execute("SELECT note_json FROM notes")),key=lambda n:n["id"])
        tables={}
        for table in ["resources","tasks"]:
            tables[table]=sorted([list(row) for row in conn.execute("SELECT * FROM "+table)],key=repr)
    return notes,tables

def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=False).encode()).hexdigest()

if action=="prepare":
    assert not any(new.iterdir())
    store.mkdir()
    raw=[]
    for name in ["metadata.sqlite","metadata.sqlite-wal","metadata.sqlite-shm"]:
        source=old/"resource-store"/name
        if source.exists():
            shutil.copyfile(source,store/name)
            raw.append(name)
    for name in ["blobs","migration-backups","staging"]:
        source=old/"resource-store"/name
        if source.is_dir(): shutil.copytree(source,store/name)
    catalog=json.loads((desktop/"src-tauri/official-tools.json").read_bytes())
    for item in catalog:
        sha=item["sha256"]
        assert config["toolRegistry"]["tools"][item["id"]]["installedSha256"]==sha
        relative=Path("tool-packages")/item["id"]/sha/"official.qgtool"
        data=(old/relative).read_bytes()
        assert hashlib.sha256(data).hexdigest()==sha
        (new/relative).parent.mkdir(parents=True)
        (new/relative).write_bytes(data)
    for name in ["config.json","quickgen-isolated-v1"]:
        shutil.copyfile(old/name,new/name)
    if (old/"covers").is_dir():shutil.copytree(old/"covers",new/"covers")
    actual,tables=snapshot()
    expected=json.loads((old/"expected-recovery.json").read_bytes())["notes"]
    assert len(actual)==len(expected)==100
    advanced=0
    for before,after in zip(expected,actual):
        assert before["id"]==after["id"] and after["text_revision"]>=before["text_revision"]
        if after["text_revision"]==before["text_revision"]:
            assert before["text"]==after["text"] and before["document"]==after["document"]
        else: advanced+=1
    proof={"rawDatabaseFiles":raw,"confirmedEditsBeforeInterruption":crash["confirmedEdits"],
           "laterConfirmedVersions":advanced,"noteDigestBeforeRestart":digest(actual),
           "resourcesAndTasks":digest(tables),"resident":sum(n["resident"] and not n["deleted"] for n in actual)}
    proof_file.write_text(json.dumps(proof,indent=2),"utf8")
elif action=="verify":
    proof=json.loads(proof_file.read_bytes())
    actual,tables=snapshot()
    run=json.loads(Path(str(new)+".identity.json").read_bytes())
    assert run["noteWindows"]==proof["resident"]==10 and run["exitCode"]==0
    assert digest(actual)==proof["noteDigestBeforeRestart"] and digest(tables)==proof["resourcesAndTasks"]
    assert json.loads((new/"config.json").read_bytes())["toolRegistry"]==config["toolRegistry"]
    proof.update(notesCompared=len(actual),residentWindows=run["noteWindows"],registryMatch=True,exitCode=0)
    proof_file.write_text(json.dumps(proof,indent=2),"utf8")
else:raise ValueError("Unknown action")
print(json.dumps(proof))
