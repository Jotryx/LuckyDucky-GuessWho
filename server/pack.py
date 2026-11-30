#!/usr/bin/env python3
"""Makes server.zip to upload on the host ("Upload source .zip").

    python pack.py           code + the private Guess the Gender files
    python pack.py --seed    also copy the current counts from Cloudflare D1 into seed.json
                             (needs `npx wrangler login`; only used the very first time the
                             server starts, when it has no data/stats.json yet)

The zip holds the private files from ../worker/private, so never share it or commit it.
"""
import json, subprocess, sys, time, zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PRIVATE = HERE.parent / "worker" / "private"


def d1(sql):
    out = subprocess.run(f'npx wrangler d1 execute guesswho-stats --remote --json --command "{sql}"',
                         cwd=HERE.parent / "worker", shell=True, capture_output=True, text=True, encoding="utf-8")
    if out.returncode:
        sys.exit("wrangler failed:\n" + out.stderr[-2000:])
    return json.loads(out.stdout[out.stdout.index("["):])[0]["results"]


def seed():
    tallies = {}
    for row in d1("SELECT k, j FROM tallies"):   # flatten every row into one object, like the old /stats did
        k = row["k"]
        for key, v in json.loads(row["j"]).items():
            key = key if k in ("all", "totals") else f"min:{key}" if k == "least" else f"{k}:{key}"
            tallies[key] = min(tallies.get(key, v), v) if key.startswith("min:") else tallies.get(key, 0) + v
    players = {r["h"]: [r["first_day"], r["last_day"], r["last_visit"]]
               for r in d1("SELECT h, first_day, last_day, last_visit FROM players")}
    (HERE / "seed.json").write_text(json.dumps({"tallies": tallies, "players": players, "exported": int(time.time() * 1000)}), encoding="utf-8")
    print(f"seed.json: {len(tallies)} counters, {len(players)} players")


if "--seed" in sys.argv:
    seed()
zip_path = HERE / "server.zip"
with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
    for f in ("index.js", "gtg-stats.js", "package.json"):
        z.write(HERE / f, f)
    if "--seed" in sys.argv:   # only when asked: a seed in a normal update is never needed
        z.write(HERE / "seed.json", "seed.json")
    for f in ("gender.js", "gender.css", "gender-stats.js", "genders.txt"):
        z.write(PRIVATE / f, f"private/{f}")
print(f"wrote {zip_path} ({', '.join(z.namelist())})")
