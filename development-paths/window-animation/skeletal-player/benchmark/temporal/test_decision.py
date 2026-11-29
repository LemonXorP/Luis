import unittest

import numpy as np

from decision import FLOORS, GROUPS, assess, calibrate


class TemporalDecisionTests(unittest.TestCase):
    def series(self, pulses=(), missing=()):
        rows = {key: np.zeros(8) for key in FLOORS}
        rows['time_ms'] = np.arange(8) * 1000/30
        rows['tracking_valid'] = np.ones(8)
        rows['tracking_valid'][list(missing)] = 0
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

    def test_calibration_ignores_missing_pixels(self):
        rows = self.series([2,3],[3])
        rows['chin_error_iod'][3] = 49
        self.assertAlmostEqual(calibrate([rows])['chin_error_iod'],.03)
        rows['tracking_valid'][:] = 0
        with self.assertRaises(ValueError):
            calibrate([rows])


if __name__=='__main__':
    unittest.main()
