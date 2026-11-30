"""Move only the two named iris textures in an otherwise identical open-eye stack."""
import hashlib
import json

import numpy as np
from PIL import Image
from scipy.ndimage import shift

from expression_gate import ExpressionMetrics, HERE, IDENTITY, POLICY, measure


def shifted(image, dx):
    if dx == 0:
        return image
    rgba = np.asarray(image, dtype=np.float32)
    alpha = rgba[:, :, 3:4] / 255
    premul = np.concatenate([rgba[:, :, :3] * alpha, rgba[:, :, 3:4]], axis=2)
    moved = shift(premul, (0, dx, 0), order=1, prefilter=False)
    moved[:, :, :3] *= 255 / np.maximum(moved[:, :, 3:4], 1.e-8)
    return Image.fromarray(np.rint(moved).clip(0, 255).astype(np.uint8))


def check():
    player = HERE.parents[1]
    art = player / 'reference-skin'
    layers = json.loads((player.parent / 'examples/apricot/layers/manifest.json').read_text())['layers']
    images = {layer['id']: Image.open(art / layer['file']).convert('RGBA') for layer in layers}
    threshold = HERE.parent / 'temporal/results/thresholds.json'
    if hashlib.sha256(threshold.read_bytes()).hexdigest() != POLICY:
        raise ValueError('Frozen budget differs')
    budget = json.loads(threshold.read_bytes())['byHz']['60']['eye_spacing_error_iod']

    def render(left, right):
        canvas = Image.new('RGBA', images['background'].size)
        support = np.zeros((canvas.height, canvas.width), dtype=bool)
        for name, image in images.items():
            if name in ('irisLeft', 'irisRight'):
                support |= np.asarray(image)[:, :, 3] > 0
                image = shifted(image, left if name == 'irisLeft' else right)
                support |= np.asarray(image)[:, :, 3] > 0
            canvas = Image.alpha_composite(canvas, image)
        return np.asarray(canvas.convert('RGB')), support

    base, _ = render(0, 0)
    production = np.asarray(Image.open(art / 'neutral.png').convert('RGB'))
    if not np.array_equal(base, production):
        raise ValueError("Zero-offset layer stack differs from production neutral")
    observer = ExpressionMetrics(base)
    cases = []
    for amplitude in (0, 1.5, 3, 6):
        pairs = [(0, 0)] if not amplitude else [(amplitude, -amplitude), (-amplitude, amplitude),
                                                (amplitude, amplitude), (-amplitude, -amplitude)]
        for left, right in pairs:
            rgb, support = render(left, right)
            changed = np.any(rgb != base, axis=2)
            if (changed & ~support).any():
                raise ValueError('Pixels changed outside the two swept iris mattes')
            eyes = measure(rgb, IDENTITY, observer.socket_refs)['iris']
            eligible = all(e['area'] >= .85 * n['area'] for e, n in zip(eyes, observer.neutral_green['iris']))
            feat = observer.extract(rgb, IDENTITY)
            ratio = abs(feat['spacing'] - observer.reference['spacing']) / budget
            if not eligible or bool(ratio > 1) != (left != right):
                raise ValueError(f"Iris material regression: {left}, {right}, visible={eligible}, ratio={ratio}")
            cases.append(dict(leftPx=left, rightPx=right, visible=eligible, changedPixels=int(changed.sum()),
                              widthBudgetRatio=round(ratio, 4), alert=bool(ratio > 1)))
    return dict(stimulus='Open neutral. Authored 18-layer stack recomposited in Pillow; subpixel offsets '
                'apply only to premultiplied iris materials; every other layer stays in original draw order.',
                thresholdSha256=POLICY, reference='same stack at zero offset', denominatorDesignPx=124,
                neutralVsProductionMeanRgb255=round(float(np.abs(base.astype(float)-production).mean()), 6),
                maximumChangedPixelsOutsideOriginalAndShiftedIrisAlpha=0, cases=cases)


if __name__ == '__main__':
    (HERE / 'iris-layers.json').write_text(json.dumps(check(), indent=2, allow_nan=False) + '\n')
