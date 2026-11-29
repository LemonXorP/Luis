import hashlib
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageDraw
from frame_fit import fit


def sample(path, crown, rail, subject_at_edge=False):
    im = Image.new('RGB',(570,475),'black')
    draw = ImageDraw.Draw(im)
    draw.ellipse((90,crown,480,393),fill='#875134')
    draw.rectangle((0,rail,569,474),fill='#444444')
    if subject_at_edge:
        draw.rectangle((0,200,10,250),fill='white')
    im.save(path)


class FrameFitTest(unittest.TestCase):
    def test_fit_changes_only_an_isotropic_transform_and_keeps_original(self):
        with tempfile.TemporaryDirectory() as temp:
            first, fitted = Path(temp)/'raw.png',Path(temp)/'fit.png'
            sample(first,12,410)
            source = hashlib.sha256(first.read_bytes()).hexdigest()
            result = fit(first,fitted)
            self.assertEqual(result['status'],'framing-repaired')
            self.assertEqual(result['scaleXY'][0],result['scaleXY'][1])
            self.assertEqual(hashlib.sha256(first.read_bytes()).hexdigest(),source)
            self.assertTrue(result['after']['crownInGuideBand'])
            self.assertTrue(result['after']['bothRailEdgesInGuideBand'])

    def test_refuse_to_crop_visible_material_or_resample_an_in_band_frame(self):
        with tempfile.TemporaryDirectory() as temp:
            first, fitted = Path(temp)/'raw.png',Path(temp)/'fit.png'
            sample(first,10,412,True)
            self.assertEqual(fit(first,fitted)['status'],'subject-or-detail-at-edge')
            self.assertFalse(fitted.exists())
            sample(first,25,425)
            report = fit(first,fitted)
            self.assertEqual(report['sourceSHA256'],report['outputSHA256'])
            self.assertFalse(fitted.exists())
