"""Archive directly measured paint and native gesture times for every repeated trial."""

import argparse
import hashlib
import json
from pathlib import Path
import zipfile

from canvas_archive import put


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def collect(runs, output, named=()):
    seen = set()
    entries = []
    with zipfile.ZipFile(output, "w") as archive:
        for name, run in [(r.name, r) for r in runs] + [(label, Path(path)) for label, path in named]:
            if not name or "/" in name or name in (".", ".."):
                raise ValueError("Invalid trial label")
            if name in seen:
                raise ValueError("Duplicate trial label: " + name)
            seen.add(name)
            data = json.loads((run / "trace.json").read_bytes())
            sources = json.loads((run / "sources.json").read_bytes())
            for filename in ["trace.json", "sources.json"]:
                put(archive, f"{name}/{filename}", (run / filename).read_bytes())
            groups = [e for e in data["events"] if e["type"] == "pointerdown"]
            entries.append(
                dict(
                    name=name,
                    paints=len(data["frames"]),
                    inputGestures=len(groups),
                    readback=data["pixels"],
                    backend=data["backend"],
                    warmupMs=data.get("renderer", {}).get("warmupMs"),
                    rendererSha256=sources["renderer.mjs"],
                    recordingSha256=digest(run / "screen.mov"),
                    traceSha256=digest(run / "trace.json"),
                )
            )
        put(
            archive,
            "index.json",
            (
                json.dumps({"schema": "luis.apricot-native-runs.v1", "runs": entries}, indent=2) + "\n"
            ).encode(),
        )
    return entries


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--also", nargs=2, action="append", default=[], metavar=("LABEL", "DIRECTORY"))
    ap.add_argument("runs", nargs="+", type=Path)
    args = ap.parse_args()
    for row in collect(args.runs, args.out, args.also):
        print(row["name"], row["paints"], row["backend"], row["warmupMs"])
