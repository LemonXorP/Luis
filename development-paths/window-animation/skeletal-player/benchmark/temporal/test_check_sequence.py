"""Exercise the public PNG-sequence CLI with cropped visibility and shot changes."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image


HERE = Path(__file__).resolve().parent
NEUTRAL = HERE.parents[1]/'reference-skin/neutral.png'


class SequenceCliTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.base = Path(scratch.name)
        self.manifest = self.base/'clips'/'manifest.json'
        self.manifest.parent.mkdir()
        self.report = self.base/'scored.json'

    def call(self,frames):
        self.manifest.write_text(json.dumps({'frames':frames}))
        return subprocess.run([sys.executable,str(HERE/'check_sequence.py'),'--out','scored.json',
            '--manifest','clips/manifest.json','--image-root','.','--fps','60'],cwd=self.base,capture_output=True,text=True)

    def test_normal_jump_missing_and_cut(self):
        with Image.open(NEUTRAL) as source:
            master = np.asarray(source.convert('RGB'))
        for name,image in [('neutral',master),('offset',np.roll(master,8,axis=1)),('blank',np.zeros_like(master))]:
            Image.fromarray(image).save(self.base/(name+'.png'))
        frames = []
        for shot,names in [('clean',['neutral']*4),('jump',['neutral','offset','neutral','neutral']),
                           ('missing',['blank']*4),('one',['offset'])]:
            for name in names:
                frames.append(dict(tMs=len(frames)*1000/60,image=name+'.png',shot=shot))
        out = self.call(frames)
        self.assertEqual(out.returncode,0,out.stderr)
        report = json.loads(self.report.read_text())
        clean,jump,missing,single = report['segments']
        self.assertEqual(clean['groups']['combined']['state'],'clear')
        self.assertEqual(jump['groups']['combined']['state'],'alert')
        self.assertEqual(missing['groups']['combined']['state'],'review')
        self.assertEqual(missing['faceMissingFrames'],4)
        self.assertIsNone(missing['frames'][1]['metrics']['jaw_shape_nme'])
        self.assertIsNotNone(missing['frames'][1]['metrics']['raw_full_mae_per_s'])
        self.assertIsNone(single['frames'][0]['metrics']['raw_full_mae_per_s'])
        self.assertEqual(single['groups']['raw']['state'],'review')
        self.assertIsNone(single['groups']['raw']['peakRatio'])
        self.assertEqual(sum(s['withinShotPairs'] for s in report['segments']),len(frames)-4)

    def test_rejects_empty_or_unsorted(self):
        for frames in [[],[{'image':'a.png','tMs':3},{'image':'b.png','tMs':2,'shot':'next'}]]:
            out = self.call(frames)
            self.assertEqual(out.returncode,2)
            self.assertFalse(self.report.exists())


if __name__ == '__main__':
    unittest.main()
