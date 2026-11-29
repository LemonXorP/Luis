"""Versioned release policy. Higher values mean a greater deviation."""
import numpy as np

# Floors are measurement allowances in the units named by each column. The
# calibration envelopes may be larger. Fit only on valid, fault-free gestures.
MARGIN = 1.25
FLOORS = {
    'raw_full_mae_per_s': .045,
    'comp_face_mae_per_s': .12,
    'comp_left_cheek_mae_per_s': .12,
    'comp_right_cheek_mae_per_s': .12,
    'comp_jaw_mae_per_s': .12,
    'silhouette_speed_iod_s': .08,
    'silhouette_accel_iod_s2': 2.0,
    'face_contour_speed_iod_s': .08,
    'face_contour_accel_iod_s2': 2.0,
    'jaw_width_error_iod': .012,
    'jaw_asymmetry_iod': .012,
    'jaw_shape_nme': .010,
    'chin_error_iod': .012,
    'jaw_shape_mean_200ms': .010,
    'pose_error_iod': .012,
    'eye_spacing_error_iod': .012,
}
GROUPS = {
    'raw': ['raw_full_mae_per_s'],
    'aligned_rgb': [k for k in FLOORS if k.startswith('comp_')],
    'adjacent_geometry': [k for k in FLOORS if 'speed_' in k or 'accel_' in k],
    'reference_shape': ['jaw_width_error_iod', 'jaw_asymmetry_iod', 'jaw_shape_nme',
                        'chin_error_iod', 'eye_spacing_error_iod', 'jaw_shape_mean_200ms', 'pose_error_iod'],
}
GROUPS['combined'] = GROUPS['adjacent_geometry'] + GROUPS['reference_shape']

def observed(take, name):
    mask = np.isfinite(take[name])
    if name.startswith('raw_'):
        return mask
    branch = 'silhouette_valid' if name.startswith('silhouette_') else 'face_valid'
    return mask & (take[branch] == 1)


def calibrate(takes):
    if not takes:
        raise ValueError('No clean calibration takes')
    limits = {}
    for name, floor in FLOORS.items():
        maxima = []
        for take in takes:
            valid = observed(take,name)
            if not valid.any():
                raise ValueError(f'No valid {name} observations in a clean calibration take')
            maxima.append(float(take[name][valid].max()))
        limits[name] = round(max(floor, max(maxima) * MARGIN), 8)
    return limits

def assess(series, limits, group, fps, truth=None):
    names = GROUPS[group]
    times = series['time_ms']
    dt = np.diff(times, append=times[-1])
    ratios = np.stack([series[name] / limits[name] for name in names], axis=1)
    available = np.stack([observed(series, name) for name in names], axis=1)
    complete = available.all(axis=1)
    valid = available.any(axis=1)
    safe = np.where(available, ratios, 0.)
    score = np.max(safe, axis=1)
    alerts = valid & (score > 1.)
    edges = np.diff(np.r_[False, alerts, False].astype(int))
    spans = list(zip(np.flatnonzero(edges == 1), np.flatnonzero(edges == -1)))
    peak = int(np.argmax(np.where(valid, score, -1)))
    result = {
        'peakRatio': round(float(score[peak]), 4) if valid.any() else None,
        'peakMs': round(float(times[peak]), 2) if valid.any() else None,
        'peakFeature': names[int(safe[peak].argmax())] if valid.any() else None,
        'p95Ratio': round(float(np.percentile(score[valid], 95)), 4) if valid.any() else None,
        'validFrames': int(complete.sum()), 'observableFrames': int(valid.sum()), 'frameCount': len(times),
        'state': 'alert' if alerts.any() else ('review' if not complete.all() else 'clear'),
        'alertRuns': len(spans),
        'durationAboveMs': round(float(dt[alerts].sum()), 2),
        'longestRunMs': round(max((float(dt[a:b].sum()) for a,b in spans), default=0), 2),
        'excessRatioSeconds': round(float(np.sum(np.maximum(score[valid] - 1, 0) * dt[valid])) / 1000, 5),
        'firstAlertMs': round(float(times[np.argmax(alerts)]), 2) if alerts.any() else None,
    }
    if truth is not None:
        start, end = truth
        # At the first clean frame a one-frame defect still has an anomalous
        # backward difference. Credit only that one following display sample.
        inside = (times >= start - .01) & (times < end - .01)
        credit = (times >= start - .01) & (times <= end + .01)
        hits = np.flatnonzero(alerts & credit)
        result.update(hit=bool(len(hits)),
                      delayMs=round(float(times[hits[0]] - start), 2) if len(hits) else None,
                      affectedSamples=int(inside.sum()),
                      affectedSamplesFlagged=int((inside & alerts).sum()),
                      earlyAlarm=bool((alerts & (times < start - .01)).any()))
    return result
