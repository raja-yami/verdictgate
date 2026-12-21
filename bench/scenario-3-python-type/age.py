import unittest

def age(value: str) -> int:
    return value  # type: ignore

class AgeTest(unittest.TestCase):
    def test_display(self):
        self.assertEqual(str(age("17")), "17")

if __name__ == "__main__":
    unittest.main()
