import unittest
from lib.textutil import wc, top_words
from lib.report import report


class T(unittest.TestCase):
    def test_wc(self):
        self.assertEqual(wc("a b\nc\n"), (2, 3, 6))

    def test_top_ties_alphabetical(self):
        # Ties are broken alphabetically.
        self.assertEqual(top_words("b a c b a c d", 3), [("a", 2), ("b", 2), ("c", 2)])

    def test_report(self):
        self.assertTrue(report("Hi hi there.").startswith("1 lines, 3 words"))
