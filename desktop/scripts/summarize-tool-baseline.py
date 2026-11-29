"""Summarize five default builds' native window and process-tree measurements."""
import json
import statistics
import sys
from pathlib import Path


def read_run(path):
    run = json.loads(path.read_text(encoding="utf-8-sig"))
    if run["status"] != "exited" or run["exitCode"] or run["mode"] != "default-launch" or run.get("loadError"):
        raise ValueError(f"Incomplete default launch: {path}")
    return run


def idle_metrics(last):
    samples = [
        json.loads(line) for line in Path(last["samples"]).read_text(encoding="utf-8-sig").splitlines()
    ]
    idle = [s for s in samples if 30 <= s["elapsedSeconds"] <= 330]
    if not idle or idle[0]["elapsedSeconds"] > 35 or idle[-1]["elapsedSeconds"] < 325:
        raise ValueError("Missing five-minute idle measurement")
    if any(b["elapsedSeconds"] - a["elapsedSeconds"] > 10 for a, b in zip(idle, idle[1:])):
        raise ValueError("Incomplete idle sampling")
    if any(not any(p["name"].lower() == "msedgewebview2" for p in s["processes"]) for s in idle):
        raise ValueError("WebView child processes missing")
    def total(sample, field):
        values = [p[field] for p in sample["processes"]]
        if field == "cpuSeconds" and any(v is None for v in values):
            return None  # An inaccessible counter is unknown, not zero.
        return sum(values)
    return {
        "idleSampleCount": len(idle),
        "medianTreePrivateBytes": statistics.median(total(s, "privateBytes") for s in idle),
        "medianSummedWorkingSetBytes": statistics.median(total(s, "workingSetBytes") for s in idle),
        "treeCpuSecondsAtFirstAndLastSample": [total(s, "cpuSeconds") for s in (idle[0], idle[-1])],
    }


def summarize(paths):
    runs = sorted(map(read_run, paths), key=lambda run: run["startedUtc"])
    if len(runs) != 5 or len({run["root"] for run in runs}) != 5 or len({run["sha256"] for run in runs}) != 1:
        raise ValueError("Five independent launches of one build are required")
    if any(run.get("inkWindows") or run.get("noteWindows") for run in runs):
        raise ValueError("Use empty loads for startup measurements")
    times = [run["visibleMainMs"] for run in runs]
    return {
        "sha256": runs[-1]["sha256"], "visibleMainMs": times,
        "medianVisibleMainMs": statistics.median(times), **idle_metrics(runs[-1]),
        "nativeVisibleWindowsAtClose": [sum(w["visible"] for w in run["nativeWindows"]) for run in runs],
    }


def loads(paths):
    result = {}
    identities = set()
    for path in paths:
        run = read_run(path)
        titles = [w["title"] for w in run["nativeWindows"] if w["visible"]]
        if titles.count("QuickGen") != 1:
            raise ValueError("Main window missing")
        pair = (titles.count("便签"), titles.count("QuickGen · 桌面画笔"))
        label = {(0, 0): "empty", (1, 0): "notes", (0, 1): "ink", (1, 1): "both"}[pair]
        if label in result:
            raise ValueError(f"Duplicate load {label}")
        identities.add(run["sha256"])
        result[label] = dict(identity=path.name, noteWindows=pair[0], inkWindows=pair[1], **idle_metrics(run))
    if len(result) != 4 or len(identities) != 1:
        raise ValueError("Expected four different loads on one default build")
    return {"sha256": identities.pop(), "loads": result}


if __name__ == "__main__":
    matrix = sys.argv[1:2] == ["--loads"]
    report = loads if matrix else summarize
    print(json.dumps(report(list(map(Path, sys.argv[2:] if matrix else sys.argv[1:]))), indent=2))
