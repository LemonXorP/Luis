import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageOps

from assess import ART, BENCH, LAYOUT, collect, freckle_candidates, scaled_eye_crop


class ApricotMeasurements(unittest.TestCase):
    def test_spot_sides_reverse_when_the_reference_is_mirrored(self):
        with tempfile.TemporaryDirectory() as tmp:
            registered = Path(tmp) / "frame.png"
            source = ART / "reference.png"
            flip = Path(tmp) / "mirrored.png"
            with Image.open(source) as img:
                ImageOps.mirror(img).save(flip)
            for original, counts in ((source, [0, 3]), (flip, [3, 0])):
                LAYOUT["register"](original, registered)
                data = collect("example", original, registered, "reference")
                with Image.open(registered) as frame:
                    crop = scaled_eye_crop(frame.convert("RGB"), data)
                components = freckle_candidates(crop)
                self.assertEqual([len(components[s]) for s in ("left", "right")], counts)

    def test_previous_window_result_and_portrait_padding(self):
        with tempfile.TemporaryDirectory() as tmp:
            registered = Path(tmp) / "frame.png"
            source = BENCH / "pilot/native/b1.png"
            LAYOUT["register"](source, registered)
            old = collect("pilot", source, registered, "control")
            self.assertEqual(old["sourceRectangleXYWH"], [0, 0, 570, 475])
            self.assertEqual(old["crownTopY"], 5)
            self.assertEqual(old["railYLeftRight"], [421, 421])
            for side, expected in (("left", 73), ("right", 72)):
                self.assertEqual(old["cheekSections"][side]["skinHeightPx"], expected)
            square = ART / "reference.png"
            LAYOUT["register"](square, registered)
            self.assertEqual(collect("square", square, registered, "control")["sourceRectangleXYWH"], [47, 0, 475, 475])


if __name__ == "__main__":
    unittest.main()
