"""Fill only the two eye apertures with a smooth continuation of their skin colours."""
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage, sparse
from scipy.sparse.linalg import spsolve

here = Path(__file__).resolve().parent
face = np.asarray(Image.open(here / 'hair-face.png').convert('RGBA'))
mask = np.zeros(face.shape[:2], dtype=bool)
for side in ('Left', 'Right'):
    for material in ('lash', 'iris', 'eyeWhite'):
        layer = np.asarray(Image.open(here / f'{material}{side}.png').convert('RGBA'))
        mask |= layer[:, :, 3] > 5
mask = ndimage.binary_dilation(ndimage.binary_fill_holes(mask), iterations=3)
ys, xs = np.where(mask)
index = np.full(mask.shape, -1, dtype=int)
index[ys, xs] = np.arange(len(xs))
laplacian = sparse.eye(len(xs), format='csr') * 4
rhs = np.zeros((len(xs), 3))
for dx, dy in ((0, -1), (0, 1), (-1, 0), (1, 0)):
    nx, ny = xs + dx, ys + dy
    interior = mask[ny, nx]
    rows = np.flatnonzero(interior)
    laplacian -= sparse.csr_matrix((np.ones(len(rows)), (rows, index[ny[rows], nx[rows]])),
                                  shape=laplacian.shape)
    rhs[~interior] += face[ny[~interior], nx[~interior], :3]
result = np.zeros_like(face)
result[ys, xs, :3] = np.clip(np.rint(spsolve(laplacian, rhs)), 0, 255).astype(np.uint8)
result[ys, xs, 3] = face[ys, xs, 3]
Image.fromarray(result).save(here / 'blink-skin.png', optimize=True)
