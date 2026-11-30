"""Pack or restore actual 570×475 UIKit/WKWebView render samples with SHA-256 verification."""

import argparse
import hashlib
import io
import json
import re
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

SIZE = (570, 475)
SCHEMA = "luis.apricot-canvas.rgba-delta.v1"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def put(archive, name, data):
    member = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
    member.compress_type = zipfile.ZIP_DEFLATED
    archive.writestr(member, data, compresslevel=6)


def pack(run, output):
    trace_bytes = (run / "trace.json").read_bytes()
    trace = json.loads(trace_bytes)
    if not trace["pixels"]:
        raise ValueError("The recording must include original canvas pixels")
    source_frames = sorted({(f["sourceId"], f["png"]) for f in trace["frames"]})
    previous = np.zeros((SIZE[1], SIZE[0], 4), dtype=np.uint8)
    members = []
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "w") as archive:
        for source_id, name in source_frames:
            if name != f"frames/{source_id:05d}.png":
                raise ValueError("Unexpected source PNG path")
            encoded = (run / name).read_bytes()
            with Image.open(io.BytesIO(encoded)) as im:
                if im.size != SIZE or im.mode != "RGBA":
                    raise ValueError("Expected original full RGBA canvas")
                current = np.asarray(im)
            member = f"deltas/{source_id:05d}.rgba"
            put(archive, member, np.subtract(current, previous, dtype=np.uint8).tobytes())
            members.append(
                dict(
                    sourceId=source_id,
                    png=name,
                    delta=member,
                    rgbaSha256=digest(current.tobytes()),
                    originalPngFileSha256=digest(encoded),
                )
            )
            previous = current
        index = dict(
            schema=SCHEMA,
            width=SIZE[0],
            height=SIZE[1],
            components="RGBA uint8, row-major",
            difference="For each listed source, add its delta modulo 256 to the preceding decoded source. The initial source is all zeros.",
            timeMapping="trace.json maps each callback id and its actual timestamps to one sourceId; held frames may share a source.",
            traceSha256=digest(trace_bytes),
            nativeMovSha256=digest((run / "screen.mov").read_bytes()),
            paints=len(trace["frames"]),
            sources=members,
        )
        put(archive, "index.json", (json.dumps(index, indent=2) + "\n").encode())
        put(archive, "trace.json", trace_bytes)
        put(archive, "sources.json", (run / "sources.json").read_bytes())


def restore(archive_path, output=None, compare=None):
    if output:
        output.mkdir(parents=True, exist_ok=False)
        (output / "frames").mkdir()
    with zipfile.ZipFile(archive_path) as archive:
        index = json.loads(archive.read("index.json"))
        trace = archive.read("trace.json")
        if (
            index["schema"] != SCHEMA
            or (index["width"], index["height"]) != SIZE
            or digest(trace) != index["traceSha256"]
        ):
            raise ValueError("Invalid archive format or trace digest")
        pixels = np.zeros((SIZE[1], SIZE[0], 4), dtype=np.uint8)
        expected = {f["sourceId"] for f in json.loads(trace)["frames"]}
        restored = set()
        for source in index["sources"]:
            key = source["sourceId"]
            name = source["png"]
            if (
                name != f"frames/{key:05d}.png"
                or not re.fullmatch(r"frames/[0-9]{5}\.png", name)
                or key in restored
            ):
                raise ValueError("Invalid source mapping")
            delta = np.frombuffer(archive.read(source["delta"]), np.uint8).reshape(pixels.shape)
            np.add(pixels, delta, out=pixels)
            if digest(pixels.tobytes()) != source["rgbaSha256"]:
                raise ValueError(f"Raw pixel digest failed at source {key}")
            if compare:
                encoded = (compare / name).read_bytes()
                if digest(encoded) != source["originalPngFileSha256"]:
                    raise ValueError("Original PNG file digest differs")
                with Image.open(io.BytesIO(encoded)) as ref:
                    if not np.array_equal(np.asarray(ref), pixels):
                        raise ValueError("Independent source PNG differs")
            if output:
                Image.fromarray(pixels).save(output / name)
            restored.add(key)
        if restored != expected:
            raise ValueError("Missing or unmapped original source")
        if output:
            (output / "trace.json").write_bytes(trace)
            (output / "sources.json").write_bytes(archive.read("sources.json"))
    print(f'{len(restored)} RGBA sources, {index["paints"]} timestamped paint callbacks verified', flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    commands = ap.add_subparsers(required=True, dest="cmd")
    packer = commands.add_parser("pack")
    packer.add_argument("run", type=Path)
    packer.add_argument("archive", type=Path)
    unpack = commands.add_parser("restore")
    unpack.add_argument("archive", type=Path)
    unpack.add_argument("--out", type=Path, help="New directory for restored PNG files. Omit to verify only.")
    unpack.add_argument(
        "--compare",
        type=Path,
        help="Independently compare decoded RGBA against the original capture directory.",
    )
    args = ap.parse_args()
    if args.cmd == "pack":
        pack(args.run, args.archive)
        restore(args.archive, compare=args.run)
    else:
        restore(args.archive, args.out, args.compare)
