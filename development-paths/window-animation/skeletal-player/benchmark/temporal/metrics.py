"""Temporal image measurements for Apricot, calibrated in the 570 x 475 master.

TemporalMetrics.extract reads pixels, push_features differentiates them on the
caller's presentation timestamps. A supplied skull affine maps neutral to screen
coordinates. Omitting it estimates a rigid transform from visible texture.
"""
from collections import deque

import numpy as np
from scipy.signal import fftconvolve


WIDTH, HEIGHT = 570, 475
# Half-open source-coordinate boxes. chin and jaw are deliberately separate
# from the soft cheeks and side locks that artists are allowed to deform.
ROIS = {
    "crown": (145, 46, 413, 226),
    "face": (172, 238, 404, 390),
    "left_cheek": (178, 301, 250, 343),
    "right_cheek": (326, 301, 398, 343),
    "jaw": (190, 343, 384, 396),
    "sill": (244, 417, 326, 427),
}
# Immutable patches come from the lower iris and star, away from the two
# closing lids. Only translations are searched inside each small patch.
ANCHORS = ((227, 284, 10, 7), (351, 284, 10, 7), (414, 179, 10, 10))
IDENTITY = (1., 0., 0., 1., 0., 0.)
IOD = float(ANCHORS[1][0] - ANCHORS[0][0])
WINDOW_MS = 200.


def image_rgb(frame):
    rgb = np.asarray(frame)
    if rgb.ndim != 3 or rgb.shape[:2] != (HEIGHT, WIDTH) or rgb.shape[2] not in (3, 4):
        raise ValueError("Expected 570 x 475 RGB or RGBA")
    if rgb.dtype != np.uint8:
        raise ValueError("Expected RGB channel data in uint8")
    return rgb[:, :, :3]


def sample(rgb, grid, m):
    """Bilinear sample pixel centres using the canvas affine convention."""
    x, y = grid
    a, b, c, d, e, f = m
    sx = np.clip(a*(x+.5) + c*(y+.5) + e-.5, 0, WIDTH-1.001)
    sy = np.clip(b*(x+.5) + d*(y+.5) + f-.5, 0, HEIGHT-1.001)
    ix, iy = sx.astype(np.intp), sy.astype(np.intp)
    fx, fy = (sx-ix).astype('f')[..., None], (sy-iy).astype('f')[..., None]
    upper = rgb[iy, ix]*(1-fx) + rgb[iy, ix+1]*fx
    lower = rgb[iy+1, ix]*(1-fx) + rgb[iy+1, ix+1]*fx
    return upper*(1-fy) + lower*fy


def grid(xs, ys):
    return np.meshgrid(np.asarray(xs, dtype='f'), np.asarray(ys, dtype='f'))


def texture(rgb):
    return rgb[..., 1].astype('f')*.625 + rgb[..., 0].astype('f')*.375


def box_sums(a, h, w):
    # Float64 accumulation preserves NCC variance even on almost flat plates.
    ii = np.pad(a.cumsum(axis=0, dtype='d').cumsum(axis=1), ((1, 0), (1, 0)))
    return ii[h:, w:] + ii[:-h, :-w] - ii[:-h, w:] - ii[h:, :-w]


def parabolic(left, center, right):
    denominator = 2*center-left-right
    return float(np.clip(.5*(right-left)/denominator, -.5, .5)) if denominator > 1e-7 else 0.


def track(rgb, center, template, radius):
    h, w = template.shape
    cx, cy = np.rint(center).astype(int)
    x0, y0 = max(0, cx-w//2-radius), max(0, cy-h//2-radius)
    area = texture(rgb[y0:min(HEIGHT, cy+h//2+radius+1), x0:min(WIDTH, cx+w//2+radius+1)])
    if area.shape[0] < h or area.shape[1] < w:
        return np.asarray(center, dtype='d'), 0.
    numerator = fftconvolve(area, template[::-1, ::-1], mode='valid')
    variance = box_sums(area*area, h, w) - box_sums(area, h, w)**2/(h*w)
    scores = numerator/np.sqrt(np.maximum(variance, 1.e-6))
    y, x = np.unravel_index(np.argmax(scores), scores.shape)
    dx = parabolic(*scores[y, x-1:x+2]) if 0 < x < scores.shape[1]-1 else 0.
    dy = parabolic(*scores[y-1:y+2, x]) if 0 < y < scores.shape[0]-1 else 0.
    return np.array([x0+x+w//2+dx, y0+y+h//2+dy]), float(np.clip(scores[y, x], 0, 1))


def rigid_fit(source, dest):
    a, b = source-source.mean(axis=0), dest-dest.mean(axis=0)
    u, _, vt = np.linalg.svd(a.T @ b)
    # Row-vector Procrustes. Do not fit scale: a globally collapsing skull
    # must not be 'explained' away by the registration.
    diag = np.diag([1., np.linalg.det(u @ vt)])
    rot = u @ diag @ vt
    t = dest.mean(axis=0) - source.mean(axis=0) @ rot
    return (rot[0, 0], rot[0, 1], rot[1, 0], rot[1, 1], *t)


def transform_points(points, matrix):
    a, b, c, d, e, f = matrix
    return points @ np.array([[a, b], [c, d]]) + [e, f]


def skin_margin(rgb):
    r, g, b = np.moveaxis(rgb, -1, 0)
    return np.minimum.reduce((r-180, g-105, b-75, 112-r+g))


def first_edge(margin, coords, minimum_run=2):
    """First sustained inside-to-outside crossing along each directed scan."""
    outside = margin < 0
    stable = outside[:, :outside.shape[1]-minimum_run+1].copy()
    for offset in range(1, minimum_run):
        stable &= outside[:, offset:offset+stable.shape[1]]
    idx = stable.argmax(axis=1)
    ok = (idx > 0) & stable.any(axis=1)
    before = np.maximum(0, idx-1)
    rows = np.arange(len(idx))
    v0, v1 = margin[rows, before], margin[rows, idx]
    frac = np.clip(v0/np.maximum(1.e-4, v0-v1), 0, 1)
    return coords[before] + frac*(coords[idx]-coords[before]), ok


def silhouette(rgb):
    # Scan in screen coordinates, across the dark surround into brown hair.
    # Row bounds omit the cropped shoulders, window and fixed hands.
    row = rgb[67:378:6, 31:548, 0].astype('f') - 38.
    edges, checks = [], []
    for profile, xs in ((row, np.arange(31, 548)), (row[:, ::-1], np.arange(547, 30, -1))):
        x, valid = first_edge(-profile, xs, 3)
        edges.append(x)
        checks.append(valid)
    return np.concatenate(edges), np.concatenate(checks)


class TemporalMetrics:
    def __init__(self, neutral_rgb):
        rgb = image_rgb(neutral_rgb)
        self.roi_grids = {k: grid(range(l, r, 3), range(t, b, 3)) for k, (l,t,r,b) in ROIS.items()}
        self.x_left, self.x_right = np.arange(279, 138, -1), np.arange(297, 435)
        self.jaw_rows = np.arange(344, 380, 3)
        self.left_grid, self.right_grid = (grid(xs, self.jaw_rows) for xs in (self.x_left, self.x_right))
        self.chin_ys = np.arange(345, 417)
        self.chin_grid = grid(np.arange(260, 314, 4), self.chin_ys)
        self.centers = np.asarray([a[:2] for a in ANCHORS], dtype='d')
        self.templates = []
        for x, y, rx, ry in ANCHORS:
            patch = texture(rgb[y-ry:y+ry+1, x-rx:x+rx+1])
            patch -= patch.mean()
            scale = np.linalg.norm(patch)
            if scale < 10:
                raise ValueError("Neutral image lacks Apricot's calibrated texture anchors")
            self.templates.append(patch/scale)
        self.reference = self.extract(rgb, IDENTITY)
        self.previous = self.previous_velocity = self.last_time = self.previous_dt = None
        self.history = deque()

    def extract(self, rgb, skull=None):
        rgb = image_rgb(rgb)
        if skull is not None:
            skull = np.asarray(skull, dtype='d')
            if skull.shape != (6,) or not np.all(np.isfinite(skull)) or np.linalg.det(skull[:4].reshape(2,2)) < .05:
                raise ValueError("Expected a finite, orientation-preserving six-component skull affine")
        centers = self.centers if skull is None else transform_points(self.centers, skull)
        found = [track(rgb, p, t, 27 if skull is None else 8) for p,t in zip(centers,self.templates)]
        points = np.asarray([p for p,_ in found])
        quality = min(q for _,q in found)
        mat = rigid_fit(self.centers, points) if skull is None else skull
        # Express observed landmark discrepancy in the same coordinate space as registration.
        prediction = transform_points(self.centers, mat)
        pose_error = np.max(np.linalg.norm(points-prediction, axis=1))/IOD
        def read(g):
            return sample(rgb, g, mat)
        left,lok = first_edge(skin_margin(read(self.left_grid)), self.x_left)
        right,rok = first_edge(skin_margin(read(self.right_grid)), self.x_right)
        chin,cok = first_edge(skin_margin(read(self.chin_grid)).T, self.chin_ys)
        shape = np.concatenate((left,right,chin))
        valid = np.concatenate((lok,rok,cok))
        outer,sv = silhouette(rgb)
        raw = {k: rgb[t:b:3,l:r:3].astype('f') for k,(l,t,r,b) in ROIS.items()}
        aligned = {k:raw[k] if k=='sill' else read(g) for k,g in self.roi_grids.items()}
        return dict(shape=shape, valid=valid, outer=outer, outer_valid=sv, raw=raw, aligned=aligned,
                    full=rgb[::5, ::5].astype('f'), quality=quality, pose_error=pose_error,
                    spacing=np.linalg.norm(points[1]-points[0])/IOD)

    def push(self, time_ms, rgb, skull=None):
        return self.push_features(time_ms, self.extract(rgb, skull))

    def push_features(self, time_ms, features):
        time_ms = float(time_ms)
        if not np.isfinite(time_ms) or (self.last_time is not None and time_ms <= self.last_time):
            raise ValueError("Presentation timestamps must be finite and strictly increasing")
        cur, ref, prev = features, self.reference, self.previous
        dt = (time_ms-self.last_time)/1000 if prev is not None else 0.
        out = {'time_ms':time_ms, 'dt_ms':1000*dt}
        out['raw_full_mae_per_s'] = float(np.abs(cur['full']-prev['full']).mean()/(255*dt)) if dt else 0.
        for mode, group in [('raw','raw'), ('comp','aligned')]:
            for roi in ROIS:
                rate = np.abs(cur[group][roi]-prev[group][roi]).mean()/(255*dt) if dt else 0.
                out[f'{mode}_{roi}_mae_per_s'] = float(rate)
        valid = cur['valid'] & ref['valid']
        # Missing/occluded boundaries are scored separately, never silently accepted.
        shape = np.where(valid, cur['shape'], ref['shape'])
        shape_delta = (shape-ref['shape'])/IOD
        n = len(self.jaw_rows)
        left, right, chin = shape_delta[:n], shape_delta[n:2*n], shape_delta[2*n:]
        out.update(
            jaw_width_error_iod=float(abs(right-left).max()),
            jaw_asymmetry_iod=float(abs((left+right)/2).max()),
            jaw_shape_nme=float(np.mean(np.abs(shape_delta))),
            chin_error_iod=float(np.abs(chin).max()),
            eye_spacing_error_iod=float(abs(cur['spacing']-ref['spacing'])),
            pose_error_iod=float(cur['pose_error']),
            anchor_min_ncc=float(cur['quality']),
            missing_contour_fraction=float(1-min(valid.mean(),cur['outer_valid'].mean())),
            tracking_valid=float(valid.all() and cur['outer_valid'].all() and cur['quality']>=.65),
        )
        outer_ok = cur['outer_valid'] & ref['outer_valid']
        outer = np.where(outer_ok, cur['outer'], ref['outer'])
        out['silhouette_ref_iod'] = float(np.percentile(np.abs(outer-ref['outer']),90)/IOD)
        vel = {}
        for key, series, field in [('silhouette',outer,'outer'), ('face_contour',shape,'shape')]:
            vel[key] = (series-prev[field])/(dt*IOD) if dt else np.zeros_like(series)
            out[key+'_speed_iod_s'] = float(np.percentile(abs(vel[key]),90))
            acceleration = ((vel[key]-self.previous_velocity[key])/((dt+self.previous_dt)/2)
                            if self.previous_dt else np.zeros_like(series))
            out[key+'_accel_iod_s2'] = float(np.percentile(abs(acceleration),90))
        out['silhouette_valid'] = float(cur['outer_valid'].all() and ref['outer_valid'].all())
        out['face_valid'] = float(valid.all() and cur['quality'] >= .65)
        # An edge reacquired after occlusion has no observed preceding position.
        # Keep the screen RGB stream available, but withhold unsupported shape
        # derivatives and restart the rolling shape integral at reacquisition.
        observed = {'silhouette': bool(out['silhouette_valid']), 'face_contour': bool(out['face_valid'])}
        pair_valid = {}
        for key, current_valid in observed.items():
            pair_valid[key] = current_valid and (prev is None or prev['observed'][key])
            if not pair_valid[key]:
                out[key+'_speed_iod_s'] = float('nan')
            if not pair_valid[key] or (prev is not None and not prev['pair_valid'][key]):
                out[key+'_accel_iod_s2'] = float('nan')
        if not pair_valid['face_contour']:
            self.history.clear()
        # A time-weighted trailing integral. Include the sample before the cutoff
        # to integrate the partial interval (trapezoid + linear interpolation).
        self.history.append((time_ms,out['jaw_shape_nme']))
        cutoff = time_ms-WINDOW_MS
        while len(self.history)>1 and self.history[1][0] <= cutoff:
            self.history.popleft()
        times, values = np.asarray(self.history).T
        if times[0] < cutoff:
            values[0] = np.interp(cutoff, times[:2], values[:2])
            times[0] = cutoff
        span = times[-1]-times[0]
        integral = np.sum((values[:-1]+values[1:])*.5*np.diff(times))
        out['jaw_shape_mean_200ms'] = float(integral/span if span else values[0])
        self.previous = {**cur,'outer':outer,'shape':shape,'observed':observed,'pair_valid':pair_valid}
        self.previous_velocity, self.previous_dt, self.last_time = vel, dt, time_ms
        return out
