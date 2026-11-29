"""Compare completed isolated default runs with the previously frozen QuickGen budgets."""
import argparse
import importlib.util
import json
from pathlib import Path

base = Path(__file__).resolve().parents[1] / "evidence/tool-plugins"
spec = importlib.util.spec_from_file_location("baseline", Path(__file__).with_name("summarize-tool-baseline.py"))
baseline = importlib.util.module_from_spec(spec)
spec.loader.exec_module(baseline)

def read(path):
    return json.loads(path.read_bytes())

def identity(name, prefix):
    path = base / "p7-acceptance" / f"{prefix}-{name}.log"
    data = path.read_bytes()
    # Windows PowerShell writes redirected streams as UTF-16, pwsh writes UTF-8.
    lines = data.decode("utf-16" if data.startswith(b"\xff\xfe") else "utf-8-sig").splitlines()
    final = lines[-1]
    if not final.startswith("PASS default launch "):
        raise ValueError(f"Incomplete run: {name}")
    return Path(final.removeprefix("PASS default launch "))

def gate(reference, actual, floor):
    limit = reference + max(reference * .05, floor)
    return dict(reference=reference, actual=actual, difference=actual-reference, maximum=limit, passed=actual<=limit)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prefix")
    parser.add_argument("output", type=Path)
    parser.add_argument("--empty-only", action="store_true")
    args = parser.parse_args()
    empty = baseline.summarize([identity(f"empty-{i}", args.prefix) for i in range(1,6)])
    old = read(base / "p0/empty-summary.json")
    startup = gate(old["medianVisibleMainMs"], empty["medianVisibleMainMs"], 100)
    private = gate(old["medianTreePrivateBytes"], empty["medianTreePrivateBytes"],16 * 1024**2)
    result = dict(empty=empty, startupMilliseconds=startup, emptyPrivateBytes=private)
    if not args.empty_only:
        load_paths=[identity(name,args.prefix) for name in ("empty-5","notes","ink","both")]
        matrix=baseline.loads(load_paths)
        assert matrix["sha256"]==empty["sha256"]
        old_loads=read(base/"p0/default-load-matrix.json")["loads"]
        result["loads"]=matrix["loads"]
        result["loadPrivateBytes"]={name:gate(old_loads[name]["medianTreePrivateBytes"], row["medianTreePrivateBytes"],16 * 1024**2) for name,row in matrix["loads"].items()}
        parked=baseline.read_run(identity("parked",args.prefix))
        assert parked["sha256"]==empty["sha256"] and parked["noteWindows"]==0
        result["installedDisabled"]=baseline.idle_metrics(parked)
        result["installedDisabledVsEmpty"]=gate(old["medianTreePrivateBytes"],result["installedDisabled"]["medianTreePrivateBytes"],16 * 1024**2)
        cycle=baseline.read_run(identity("cycle",args.prefix))
        assert cycle["sha256"]==empty["sha256"] and cycle["verifiedTransitions"]==40
        rows=[json.loads(line) for line in Path(cycle["root"]+".cycles.jsonl").read_text("utf-8-sig").splitlines()]
        assert len(rows)==40 and all(r["owned"]==1 and r["captureWindows"]==int(i%2==0) for i,r in enumerate(rows))
        result["inkTransitions"]=dict(count=len(rows),firstReleasedPrivateBytes=rows[1]["treePrivateBytes"],lastReleasedPrivateBytes=rows[-1]["treePrivateBytes"],maxOwnedWindows=max(r["owned"] for r in rows))
    with args.output.open("x",encoding="utf-8") as handle:
        json.dump(result,handle,indent=2)
    print(json.dumps({k:v for k,v in result.items() if k not in ("empty","loads")},indent=2))

if __name__=="__main__":
    main()
