"""Regression checks for frame timing, geometry, registration and observability."""
from pathlib import Path
import unittest

import numpy as np
from PIL import Image

from metrics import IDENTITY, IOD, TemporalMetrics


class TemporalMetricTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        master = Path(__file__).resolve().parents[2] / "reference-skin/neutral.png"
        cls.neutral = np.array(Image.open(master).convert("RGB"))

    def test_compensation_preserves_screen_jump(self):
        meter = TemporalMetrics(self.neutral)
        first = meter.push(0, self.neutral, IDENTITY)
        next_rgb = np.roll(self.neutral, 5, axis=1)
        moved = meter.push(1000/60, next_rgb, (1, 0, 0, 1, 5, 0))
        self.assertEqual(first['raw_full_mae_per_s'], 0)
        self.assertGreater(moved['raw_face_mae_per_s'], .05)
        self.assertLess(moved['comp_face_mae_per_s'], 1e-6)
        self.assertAlmostEqual(moved['silhouette_speed_iod_s'], 5*60/IOD, places=5)
        self.assertLess(moved['jaw_shape_nme'], 1e-5)
        self.assertEqual(moved['tracking_valid'], 1)

    def test_pixel_only_registration_recovers_translation(self):
        meter = TemporalMetrics(self.neutral)
        meter.push(0, self.neutral)
        frame = np.roll(self.neutral, (-3, 6), axis=(0, 1))
        output = meter.push(40, frame)
        self.assertEqual(output['tracking_valid'], 1)
        self.assertLess(output['jaw_shape_nme'], .0008)
        self.assertLess(output['comp_face_mae_per_s'], .004)
        self.assertGreater(output['raw_face_mae_per_s'], .05)

    def test_window_and_rate_use_timestamps(self):
        readings = []
        for fps in [30, 60]:
            meter = TemporalMetrics(self.neutral)
            base = meter.reference
            for frame in range(fps+1):
                seconds = frame/fps
                # Move each measured normal 1 IOD/s, independently of rendering.
                features = {**base, 'shape':base['shape'] + seconds*IOD}
                result = meter.push_features(seconds*1000, features)
            readings.append(result)
            self.assertAlmostEqual(result['face_contour_speed_iod_s'], 1)
            self.assertAlmostEqual(result['face_contour_accel_iod_s2'], 0)
            self.assertAlmostEqual(result['jaw_shape_mean_200ms'], .9)
        self.assertAlmostEqual(readings[0]['jaw_shape_nme'], readings[1]['jaw_shape_nme'])

    def test_iris_occlusion_does_not_disable_observed_silhouette(self):
        meter = TemporalMetrics(self.neutral)
        meter.push(0, self.neutral, IDENTITY)
        obscured = {**meter.reference, 'quality':0.1, 'outer':meter.reference['outer']+7}
        out = meter.push_features(20, obscured)
        self.assertEqual(out['tracking_valid'],0)
        self.assertEqual(out['silhouette_valid'],1)
        self.assertGreater(out['silhouette_speed_iod_s'],2)
        self.assertTrue(np.isnan(out['face_contour_speed_iod_s']))
        resumed = meter.push_features(40, meter.reference)
        next_frame = meter.push_features(60, meter.reference)
        self.assertTrue(np.isnan(resumed['face_contour_speed_iod_s']))
        self.assertTrue(np.isnan(next_frame['face_contour_accel_iod_s2']))
        self.assertEqual(meter.push_features(80,meter.reference)['face_contour_accel_iod_s2'],0)

    def test_missing_artwork_and_duplicate_timestamps(self):
        meter = TemporalMetrics(self.neutral)
        blank = np.zeros_like(self.neutral)
        out = meter.push(0, blank, IDENTITY)
        self.assertEqual(out['tracking_valid'], 0)
        self.assertGreater(out['missing_contour_fraction'], .8)
        with self.assertRaisesRegex(ValueError, 'strictly increasing'):
            meter.push_features(0, meter.reference)
        with self.assertRaisesRegex(ValueError, 'orientation-preserving'):
            meter.extract(self.neutral, (1,0,0,-1,0,0))


if __name__ == "__main__":
    unittest.main()
