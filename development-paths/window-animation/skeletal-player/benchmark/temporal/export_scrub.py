"""Produce lossless scrub thumbnails from the frames and cases used for review.

Run after run.py. Each cell is one RGB crop of the 570 × 475 design canvas;
its predecessor is always the previous presented sample of the same take.
"""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

from fixtures import apply_case, cases_for

# Keep the same half-open design-pixel rectangles as the original-size montages.
REGIONS = {
    'character': (24, 15, 561, 430),
    'lower-face': (137, 288, 440, 414),
    'eyes': (151, 215, 427, 315),
}
THUMB_WIDTH = 208
COLS = 8
ROWS = 8


def region_for(kind):
    if kind in ('chin_drift', 'jaw_collapse', 'cheek_shear'):
        return 'lower-face'
    if kind == 'eye_spacing':
        return 'eyes'
    return 'character'


def digest(data):
    return hashlib.sha256(data).hexdigest()


class Atlas:
    """Deduplicate identical post-resize pixels across every case with this crop."""
    def __init__(self, name, box):
        self.name = name
        self.box = box
        self.size = THUMB_WIDTH, round(THUMB_WIDTH * (box[3] - box[1]) / (box[2] - box[0]))
        self.images = []
        self.indices = {}

    def add(self, rgb):
        crop = Image.fromarray(rgb).crop(self.box).resize(self.size, Image.Resampling.LANCZOS)
        key = digest(crop.tobytes())
        if key not in self.indices:
            self.indices[key] = len(self.images)
            self.images.append(crop)
        return self.indices[key]

    def export(self, out):
        w, h = self.size
        capacity = COLS * ROWS
        pages = []
        for start in range(0, len(self.images), capacity):
            cells = self.images[start:start + capacity]
            cols = min(COLS, len(cells))
            rows = (len(cells) + cols - 1) // cols
            image = Image.new('RGB', (cols * w, rows * h))
            for i, cell in enumerate(cells):
                image.paste(cell, ((i % cols) * w, (i // cols) * h))
            filename = f'{self.name}-{len(pages):02d}.webp'
            target = out / filename
            image.save(target, 'WEBP', lossless=True, method=6)
            # Confirm the encoded atlas retains every channel of the preview.
            with Image.open(target) as decoded:
                assert decoded.convert('RGB').tobytes() == image.tobytes(), filename
            pages.append({'file': filename, 'sha256': digest(target.read_bytes()), 'columns': cols,
                          'cells': len(cells), 'size': list(image.size)})
        return {'crop': self.box, 'cellSize': self.size, 'capacity': capacity, 'pages': pages}


def build(root, review_file, out):
    root = root.resolve()
    raw_manifest = (root / 'manifest.json').read_bytes()
    capture = json.loads(raw_manifest)
    review_bytes = review_file.read_bytes()
    review = json.loads(review_bytes)
    clip = next(c for c in capture['clips'] if c['id'] == review['clip'])
    if capture['fps'] % review['fps']:
        raise ValueError('Review rate must divide capture rate')
    frames = clip['frames'][::capture['fps'] // review['fps']]
    fixtures = {c['id']: c for c in cases_for(clip, review['fps'])}
    atlas = {name: Atlas(name, box) for name, box in REGIONS.items()}
    source = {}
    cases = {}
    for sample in review['cases']:
        case = fixtures[sample['id']]
        name = region_for(case['kind'])
        if len(frames) != len(sample['times']):
            raise ValueError('Missing review frames: ' + sample['id'])
        refs = []
        for frame, time in zip(frames, sample['times']):
            if abs(frame['tMs'] - time) > 0.0001:
                raise ValueError('Time mismatch: ' + sample['id'])
            file = frame['file']
            if file not in source:
                with Image.open(root / file) as im:
                    if digest(im.convert('RGBA').tobytes()) != frame['rgbaSha256']:
                        raise ValueError('Unexpected capture pixels: ' + file)
                    source[file] = np.asarray(im.convert('RGB'))
            candidate = apply_case(source[file], case, frame['tMs'])
            refs.append(atlas[name].add(candidate))
        cases[sample['id']] = {'region': name, 'frames': refs}
    out.mkdir(parents=True, exist_ok=True)
    assets = {name: item.export(out) for name, item in atlas.items()}
    result = {'version': 1, 'clip': clip['id'], 'fps': review['fps'],
              'captureManifestSha256': digest(raw_manifest), 'reviewSha256': digest(review_bytes),
              'canvasSize': [capture['width'], capture['height']], 'regions': assets, 'cases': cases}
    (out / 'index.json').write_text(json.dumps(result, ensure_ascii=False, separators=(',', ':')) + '\n')
    count = sum(len(a.images) for a in atlas.values())
    filenames = ['index.json'] + [p['file'] for r in assets.values() for p in r['pages']]
    print(f'{len(cases)} cases, {count} unique thumbnail cells, {len(filenames)-1} atlases, '
          f'{sum((out/f).stat().st_size for f in filenames):,} bytes')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--captures', required=True, type=Path)
    parser.add_argument('--review', default=Path('results/review.json'), type=Path)
    parser.add_argument('--out', default=Path('results/scrub'), type=Path)
    args = parser.parse_args()
    build(args.captures, args.review, args.out)
