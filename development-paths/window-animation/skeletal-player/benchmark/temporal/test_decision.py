import unittest

import numpy as np

from decision import FLOORS, assess, calibrate


class TemporalDecisionTests(unittest.TestCase):
    def series(self, pulses=(), missing=()):
        rows = {key: np.zeros(8) for key in FLOORS}
        rows['time_ms'] = np.arange(8) * 1000/30
        rows['tracking_valid'] = np.ones(8)
        rows['tracking_valid'][list(missing)] = 0
        for branch in ('face_valid','silhouette_valid'):
            rows[branch] = rows['tracking_valid'].copy()
        rows['chin_error_iod'][list(pulses)] = .024
        return rows

    def test_single_fault_and_exactly_one_return_frame(self):
        for index, accepted in [(2,True),(3,True),(4,False)]:
            rows = self.series([index])
            event = tuple(rows['time_ms'][2:4])
            result = assess(rows,FLOORS,'combined',30,event)
            self.assertEqual(result['hit'],accepted)
            self.assertEqual(result['affectedSamples'],1)
            self.assertEqual(result['affectedSamplesFlagged'],int(index==2))

    def test_durations_and_reviews(self):
        rows = self.series([1,2,7])
        report = assess(rows,FLOORS,'combined',30)
        self.assertEqual(report['alertRuns'],2)
        self.assertAlmostEqual(report['longestRunMs'],66.67)
        self.assertAlmostEqual(report['durationAboveMs'],66.67)
        self.assertAlmostEqual(report['excessRatioSeconds'],.06667)
        invalid = self.series([2],[2])
        self.assertEqual(assess(invalid,FLOORS,'combined',30)['state'],'review')
        self.assertEqual(assess(invalid,FLOORS,'raw',30)['state'],'clear')

    def test_one_observable_branch_can_alarm_but_cannot_clear_both(self):
        rows = self.series()
        rows['face_valid'][3] = 0
        self.assertEqual(assess(rows,FLOORS,'combined',30)['state'],'review')
        rows['silhouette_speed_iod_s'][3] = 3*FLOORS['silhouette_speed_iod_s']
        result = assess(rows,FLOORS,'combined',30)
        self.assertEqual(result['state'],'alert')
        self.assertEqual((result['validFrames'],result['observableFrames']), (7,8))
        self.assertEqual(result['peakFeature'],'silhouette_speed_iod_s')

    def test_calibration_ignores_missing_pixels(self):
        rows = self.series([2,3],[3])
        rows['chin_error_iod'][3] = 49
        self.assertAlmostEqual(calibrate([rows])['chin_error_iod'],.03)
        rows['face_valid'][:] = 0
        with self.assertRaises(ValueError):
            calibrate([rows])


if __name__=='__main__':
    unittest.main()
