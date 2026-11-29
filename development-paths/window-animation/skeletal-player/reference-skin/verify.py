"""Check the default framing against the original attachment, channel by channel."""
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

root = Path(__file__).resolve().parent
registration = json.loads((root / "registration.json").read_text())
original_file = root / registration["sourceFile"]
if hashlib.sha256(original_file.read_bytes()).hexdigest() != registration["sourceSHA256"]:
    raise ValueError("Input attachment digest mismatch")
x, y, width, height = registration["visibleRectXYWH"]
expected = Image.open(original_file).convert("RGB").resize((width, height), Image.Resampling.LANCZOS)
neutral = Image.open(root / "neutral.png").convert("RGBA").crop((x, y, x + width, y + height))
if neutral.getchannel("A").getextrema() != (255, 255):
    raise ValueError("Visible area contains transparency")
diff = np.abs(np.asarray(neutral.convert("RGB"), np.int16) - np.asarray(expected, np.int16))
mismatches = int(np.any(diff != 0, axis=2).sum())
print(f"Reference crop {width} x {height}: {mismatches} mismatched pixels. Maximum channel error {diff.max()}.")
if mismatches:
    raise SystemExit(1)
