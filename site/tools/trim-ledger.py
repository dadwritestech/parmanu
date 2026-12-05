"""Copy a parmanu run ledger into the site, keeping only what the home page replays.

Machine paths are dropped: a Docker test command becomes `anu-test <lang>`, and tool output is cut short.
Usage: python -X utf8 site/tools/trim-ledger.py <ledger.jsonl> <exercise> <model> <date> <out.jsonl>
"""
import json
import re
import sys

src, exercise, model, date, out = sys.argv[1:6]
evs = [json.loads(l) for l in open(src, encoding="utf8") if l.strip()]


def clean_cmd(cmd: str) -> str:
    m = re.search(r"anu-test (\w+)", cmd or "")
    return f"anu-test {m.group(1)}" if m else (cmd or "")


rows = []
start = next((e["ts"] for e in evs if e.get("ts")), None)
for e in evs:
    if "task" in e:
        first = next((l.strip() for l in e["task"].splitlines() if l.strip() and not l.startswith("#")), "")
        rows.append({"task": first, "exercise": exercise, "model": model, "date": date, "start": start})
    elif e.get("t") == "llm":
        rows.append({k: e[k] for k in ("t", "turn", "prompt", "completion", "ts")})
    elif e.get("name") and e.get("turn"):
        args = e.get("args") or {}
        keep = {"path": args["path"]} if "path" in args else {}
        if "_truncated" in args:
            m = re.search(r'"path":"([^"]+)"', args["_truncated"])
            if m:
                keep["path"] = m.group(1)
        if "cmd" in args:
            keep["cmd"] = clean_cmd(args["cmd"])
        if "what" in args:
            keep["what"] = args["what"]
        out_text = e.get("output") or ""
        rows.append({"t": "tool", "turn": e["turn"], "name": e["name"], "args": keep, "ok": e.get("ok"),
                     "exit": (re.match(r"exit code (\d+)", out_text) or [None, None])[1],
                     "ts": e.get("ts")})
    elif e.get("t") in ("check", "green", "project_check", "end"):
        r = {k: v for k, v in e.items() if k in ("t", "turn", "code", "files", "verified", "ts")}
        rows.append(r)
    elif "status" in e:
        rows.append({k: e.get(k) for k in ("status", "verified", "changed", "falseClaims", "asks")})

with open(out, "w", encoding="utf8", newline="\n") as f:
    for r in rows:
        f.write(json.dumps(r) + "\n")
print(len(rows), "events")
