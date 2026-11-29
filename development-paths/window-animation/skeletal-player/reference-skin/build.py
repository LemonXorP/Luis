"""Rebind Apricot's layered art to the supplied 948 x 732 screen portrait."""
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import map_coordinates
from skimage.color import rgb2gray
from skimage.registration import optical_flow_tvl1

here = Path(__file__).resolve().parent
apricot = here.parent.parent / "examples" / "apricot"
view = (24, 15, 537, 415)
source = Image.open(here / "source.png").convert("RGB")
if source.size != (948, 732):
    raise ValueError("This registration is calibrated for the supplied 948 x 732 image")
old = Image.open(apricot / "idle.png").convert("RGB")
target = old.copy()
left, top, width, height = view
target.paste(source.resize((width, height), Image.Resampling.LANCZOS), (left, top))
original = np.asarray(old, dtype=np.float32) / 255
color = np.asarray(target, dtype=np.uint8)
goal = color.astype(np.float32) / 255
# Displacement at each target pixel specifies where to fetch its old matte and concealed art.
dy, dx = optical_flow_tvl1(rgb2gray(goal), rgb2gray(original),
                          attachment=16, tightness=0.35, num_warp=5, num_iter=10, prefilter=True)
yy, xx = np.mgrid[:old.height, :old.width].astype(np.float32)
sample_points = [yy + dy, xx + dx]


def sample(channel):
    return map_coordinates(channel, sample_points, order=1, mode="nearest", prefilter=False)


def register(file):
    src = np.asarray(Image.open(apricot / "layers" / file).convert("RGBA"), dtype=np.float32)
    alpha = src[:, :, 3] / 255
    new_alpha = sample(alpha)
    out = np.zeros_like(src)
    for c in range(3):
        # Resample in premultiplied space to keep outlines clean.
        out[:, :, c] = sample(src[:, :, c] * alpha) / np.maximum(new_alpha, 1e-8)
    out[:, :, 3] = 255 * new_alpha
    return np.rint(out).clip(0, 255).astype(np.uint8)


layers = json.loads((apricot / "layers" / "manifest.json").read_text())["layers"]
remaining = np.ones((old.height, old.width), np.float32)
for layer in reversed(layers):
    tex = register(layer["file"])
    if layer["id"] == "background":
        # Provide an opaque base, including space behind the head and fingers.
        tex[tex[:, :, 3] == 0] = [0, 0, 0, 255]
        tex[:, :, 3] = 255
    visible = (remaining > 0) & (tex[:, :, 3] != 0)
    tex[visible, :3] = color[visible]
    tex[tex[:, :, 3] == 0, :3] = 0
    remaining *= 1 - tex[:, :, 3].astype(np.float32) / 255
    Image.fromarray(tex).save(here / layer["file"], optimize=True)

composite = Image.new("RGBA", old.size)
for layer in layers:
    composite = Image.alpha_composite(composite, Image.open(here / layer["file"]))
composite.convert("RGB").save(here / "neutral.png", optimize=True)
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
report = {
    "sourceFile": "source.png", "sourceSHA256": sha(here / "source.png"),
    "sourceSize": list(source.size), "canvasSize": list(old.size),
    "visibleRectXYWH": list(view), "layerCount": len(layers),
    "matteRegistration": "TV-L1 from reference to original neutral, source color on visible texels",
    "oldNeutralSHA256": sha(apricot / "idle.png"),
}
(here / "registration.json").write_text(json.dumps(report, indent=2) + "\n")
