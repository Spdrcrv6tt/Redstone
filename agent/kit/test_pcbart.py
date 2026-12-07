"""Checks for pcbart that need no KiCad: python -m unittest test_pcbart (toolbox Python)."""
import unittest

from pcbart import Board, text


class PcbArt(unittest.TestCase):
    def test_letter_holes(self):
        g = text("o8", cap=3)
        self.assertEqual(sum(len(p.interiors) for p in g.geoms), 3)  # o has one hole, 8 has two

    def test_cap_height(self):
        g = text("H", cap=3.0, weight="Bold")
        self.assertAlmostEqual(g.bounds[3] - g.bounds[1], 3.0, delta=0.05)

    def test_off_the_edge_is_refused(self):
        b = Board(88.9, 50.8)
        b.add(b.place(text("someone@example.com", cap=2), left=70, bottom=45), "silk", label="email")
        problems = b.check()
        self.assertTrue(any("email" in p and "edge margin" in p for p in problems), problems)
        with self.assertRaises(ValueError):
            b.save("unused.kicad_pcb")

    def test_tiny_text_is_flagged(self):
        b = Board(88.9, 50.8)
        b.add(b.place(text("tiny", cap=0.4), left=10, top=10), "silk", label="tiny")
        self.assertTrue(any("thinner" in p for p in b.check()))

    def test_silk_on_gold_is_flagged(self):
        b = Board(88.9, 50.8)
        b.add(b.rect(10, 10, 20, 10), "gold")
        b.add(b.place(text("x", cap=3), left=15, top=12), "silk")
        self.assertTrue(any("overlaps gold" in p for p in b.check()))

    def test_back_is_mirrored(self):
        b = Board(88.9, 50.8)
        g = b.add(b.rect(5, 5, 10, 10), "silk", side="back")
        self.assertAlmostEqual(g.bounds[2], 88.9 - 5, places=3)


if __name__ == "__main__":
    unittest.main()
