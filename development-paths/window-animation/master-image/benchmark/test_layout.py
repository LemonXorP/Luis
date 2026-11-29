import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageDraw

from layout import SIZE, measure, register


class LayoutTests(unittest.TestCase):
    def test_measure_real_registered_control(self):
        control = Path(__file__).resolve().parents[2] / "examples/apricot/idle.png"
        values = measure(control)
        self.assertEqual(values["crownTopY"], 24)
        self.assertEqual(values["railYLeftRight"], [419, 419])

    def test_top_and_sill_checks_are_independent(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "test.png"
            img = Image.new("RGB", SIZE, "black")
            pen = ImageDraw.Draw(img)
            pen.rectangle((150, 3, 380, 320), fill="#854820")
            pen.rectangle((0, 426, 569, 474), fill="gray")
            img.save(file)
            self.assertFalse(measure(file)["crownInGuideBand"])
            self.assertTrue(measure(file)["bothRailEdgesInGuideBand"])
            pen.rectangle((0, 0, 17, 474), fill="gray")
            img.save(file)
            self.assertEqual(measure(file)["railYLeftRight"], [None, 426])
            self.assertIsNone(measure(file)["bothRailEdgesInGuideBand"])

    def test_registration_retains_full_frame_and_opacity_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            src, dst = Path(tmp) / "src.png", Path(tmp) / "frame.png"
            Image.new("RGB", (100, 100), "white").save(src)
            register(src, dst)
            with Image.open(dst) as out:
                self.assertEqual(out.size, SIZE)
                self.assertEqual(out.getbbox(), (47, 0, 522, 475))
            Image.new("RGBA", (10, 10), (0, 0, 0, 0)).save(src)
            with self.assertRaises(ValueError):
                register(src, dst)


if __name__ == "__main__":
    unittest.main()
