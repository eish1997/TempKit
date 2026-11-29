"""Seed a fresh isolated benchmark from an empty P0 store, preserving its source."""
import json
import sqlite3
import sys
from pathlib import Path

base = (Path(__file__).resolve().parents[1] / "evidence/tool-plugins/p0").resolve()
source, target = (Path(arg).resolve() for arg in sys.argv[1:])
if source.parent != base or target.parent != base or any(target.iterdir()):
    raise ValueError("Require a fresh sibling of a measured P0 store")
identity = json.loads(Path(str(source) + ".identity.json").read_text(encoding="utf-8-sig"))
if identity["status"] != "exited" or identity["exitCode"] != 0 or Path(identity["root"]).resolve() != source:
    raise ValueError("Source benchmark must have exited normally")
marker = b"QuickGen isolated test data v1"
if (source / "quickgen-isolated-v1").read_bytes() != marker:
    raise ValueError("Isolated source required")
(target / "quickgen-isolated-v1").write_bytes(marker)
store = "resource-store/metadata.sqlite"
(target / store).parent.mkdir()
note = dict(id="note-plugin-benchmark", text="P0", theme="default", resident=True,
            always_on_top=False, deleted=False, x=80, y=80, width=280, height=240,
            monitor="", revision=0, theme_revision=0, text_revision=0, geometry_revision=0,
            flags_revision=0, created_at=1, updated_at=1,
            document={"version": 1, "doc": {"type": "doc", "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": "P0"}]}]}})
with sqlite3.connect((source / store).as_uri() + "?mode=ro", uri=True) as src:
    if src.execute("SELECT count(*) FROM notes").fetchone()[0]:
        raise ValueError("Expected empty benchmark")
    with sqlite3.connect(target / store) as dest:
        src.backup(dest)
        dest.execute("INSERT INTO notes(note_id,note_json) VALUES(?,?)",
                     (note["id"], json.dumps(note)))
