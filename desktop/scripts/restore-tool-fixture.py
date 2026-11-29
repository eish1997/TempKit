"""Rehydrate an exported integration fixture into a fresh, isolated test directory."""
import base64
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import sys


def check(value, message):
    if not value:
        raise ValueError(message)


def restore(source, target, omit_notes, tools_only, load, matched, previous_catalog):
    desktop = Path(__file__).resolve().parents[1]
    evidence = desktop / "evidence/tool-plugins"
    check(source.is_relative_to(evidence) and source.parent.name == "recovery-exports", "Expected isolated export")
    expected_root = evidence / ("p7-acceptance" if load else "capacity" if tools_only else "p6-recovery")
    check(target.parent == expected_root and not any(target.iterdir()), "Expected fresh rehearsal root")
    manifest = json.loads((source / "manifest.json").read_bytes())
    check(manifest["format"] == "quickgen-recovery-v1", "Unknown recovery format")
    verified = {}
    for entry in manifest["files"]:
        relative = Path(entry["path"])
        path = (source / relative).resolve(strict=True)
        check(path.is_relative_to(source) and relative.as_posix() not in verified, "Invalid export inventory path")
        check(path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == entry["sha256"], "Damaged export file")
        verified[relative.as_posix()] = path
    inventory = json.loads(verified.pop("inventory.json").read_bytes())
    check("metadata.sqlite" in verified, "Missing database")
    for name, path in verified.items():
        parts = Path(name).parts
        check(name == "metadata.sqlite" or (len(parts) == 2 and parts[0] in {"blobs", "migration-backups", "staging"}), "Unknown stored resource")
        if tools_only or matched:
            continue
        dest = target / "resource-store" / name
        dest.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(path, dest)
    backup = inventory["configBackup"]
    catalog_path = desktop / "src-tauri/official-tools.json"
    if previous_catalog:
        check(target.parent == evidence/"p6-recovery" and not load, "Upgrade rehearsal requires a fresh P6 copy")
        catalog_path = evidence/"p5-packages/isolated-panel-packages/official-tools.json"
        frozen = json.loads((evidence/"p8-candidate/default-source-v2.json").read_bytes())
        check(hashlib.sha256(catalog_path.read_bytes()).hexdigest().upper() == frozen["desktop/src-tauri/official-tools.json"], "Previous catalog identity changed")
    catalog = json.loads(catalog_path.read_bytes())
    for tool, item in backup["officialPackages"].items():
        if matched and load in {"notes", "ink"} and tool != load:
            continue
        if load == "uninstalled" or "unavailable" in item or (omit_notes and tool == "notes"):
            continue
        data = base64.b64decode(item["data"], validate=True)
        digest = hashlib.sha256(data).hexdigest()
        check(digest == item["sha256"] and any(row["id"] == tool and row["version"] == item["version"] and row["sha256"] == digest for row in catalog), "Unapproved backup package")
        dest = target / "tool-packages" / tool / digest
        dest.mkdir(parents=True)
        (dest / "official.qgtool").write_bytes(data)
    for name, value in backup["covers"].items():
        check(name == Path(name).name and name not in {".", ".."} and ":" not in name, "Invalid cover name")
        (target / "covers").mkdir(exist_ok=True)
        (target / "covers" / name).write_bytes(base64.b64decode(value, validate=True))
    config=backup["config"]
    if matched:
        check(load in {"notes", "ink", "both"}, "Invalid P0 comparison load")
        tools = config["toolRegistry"]["tools"]
        selected = ("ink","notes") if load=="both" else (load,)
        registry = {"version":1, "tools":{id:{**tools[id],"enabled":True} for id in selected}}
        config = {key:config[key] for key in ("version", "layout", "abilities", "theme")}
        config["toolRegistry"] = registry
        if "notes" in selected:
            p0 = evidence / "p0"
            matrix = json.loads((p0/"default-load-matrix.json").read_bytes())
            identity = json.loads((p0/matrix["loads"][load]["identity"]).read_bytes())
            check(identity["exitCode"]==0 and identity["sha256"]==matrix["sha256"], "Invalid frozen load")
            db = Path(identity["root"]).resolve() / "resource-store/metadata.sqlite"
            check(db.is_relative_to(p0), "Unexpected fixture path")
            target_db = target / "resource-store/metadata.sqlite"
            target_db.parent.mkdir()
            with sqlite3.connect(db.as_uri()+"?mode=ro&immutable=1",uri=True) as src, sqlite3.connect(target_db) as dest:
                src.backup(dest)
                notes = [json.loads(r[0]) for r in dest.execute("SELECT note_json FROM notes")]
                check(len(notes)==1 and notes[0]["id"]=="note-plugin-benchmark" and notes[0]["text"]=="P0" and notes[0]["resident"],"P0 note fixture changed")
    elif load == "uninstalled":
        config.pop("toolRegistry", None)
    elif load:
        check(load in {"parked","notes","ink","both","cycle"}, "Unknown acceptance workload")
        for id,record in config["toolRegistry"]["tools"].items():
            record["enabled"]=load=="both" or id==load or (load=="cycle" and id=="ink")
    (target / "config.json").write_text(json.dumps(config, ensure_ascii=False), "utf-8")
    if not tools_only and not matched:
        database = target / "resource-store/metadata.sqlite"
        with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as connection:
            check(connection.execute("PRAGMA integrity_check").fetchone() == ("ok",), "Restored database integrity failed")
    (target / "quickgen-isolated-v1").write_bytes(b"QuickGen isolated test data v1")
    print(json.dumps({"files": len(verified), "notes": len(inventory["notes"]), "omitNotes": omit_notes}))


if __name__ == "__main__":
    restore(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).resolve(strict=True),
            "--omit-notes" in sys.argv[3:], "--tools-only" in sys.argv[3:],
            next((arg.removeprefix("--load=") for arg in sys.argv[3:] if arg.startswith("--load=")), None), "--matched-p0" in sys.argv[3:], "--previous-catalog" in sys.argv[3:])
