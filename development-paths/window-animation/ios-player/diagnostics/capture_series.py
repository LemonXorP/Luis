"""Use two isolated, prebuilt test bundles for balanced light trials on one simulator."""

import argparse
from pathlib import Path
import tempfile
import time
from capture import capture_run, prepare


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--before", required=True)
    ap.add_argument("--after", required=True)
    ap.add_argument("--device", required=True)
    ap.add_argument("--compare-vtuber", action="store_true", help="Force off for before and on for after")
    ap.add_argument("--out", type=Path, required=True, help="New output directory")
    ap.add_argument("--start-after-file", type=Path)
    args = ap.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(prefix="apricot-series-") as temp:
        builds = {}
        modes = {"before": "off", "after": "on"} if args.compare_vtuber else {"before": None, "after": None}
        for version, ref in [("before", args.before), ("after", args.after)]:
            if version == "after" and args.compare_vtuber and args.before == args.after:
                builds[version] = builds["before"]
                continue
            source = Path(temp) / version
            source.mkdir()
            builds[version] = prepare(source, ref, "light", args.device, out / (version + "-build.log"))
        print("Both builds ready", flush=True)
        if args.start_after_file:
            while not args.start_after_file.exists():
                time.sleep(0.5)
        counts = {"before": 0, "after": 0}
        # Alternating order within each pair balances which version runs first.
        for version in ("after", "before", "before", "after", "after", "before"):
            counts[version] += 1
            dest = out / (version + "-light-" + str(counts[version]))
            dest.mkdir()
            capture_run(*builds[version], dest, "light", args.device, vtuber=modes[version])
        for version in ("before", "after"):
            dest = out / (version + "-long-light")
            dest.mkdir()
            capture_run(*builds[version], dest, "light", args.device, "testLongTrace", vtuber=modes[version])


if __name__ == "__main__":
    main()
