import unittest
from PIL import Image
import main

class FakeReader:
    def __init__(self): self.calls = 0
    def readtext(self, image, detail=1):
        self.calls += 1
        # Normal pass is noise; the first bounded rotated retry has an identifier.
        return [([], '8', .53)] if self.calls == 1 else [([], 'ZX90Q1', .91)]

class OcrLogicTests(unittest.TestCase):
    def test_isolated_low_value_characters_are_excluded(self):
        tokens = main.normalize_ocr_results([{'text': '8', 'confidence': .53}, {'text': '1', 'confidence': .11}, {'text': 'AB12CD34', 'confidence': .91}])
        self.assertEqual([token['token'] for token in tokens], ['ab12cd34'])
        self.assertEqual(tokens[0]['type'], 'identifier')

    def test_common_brand_alone_is_not_ocr_evidence(self):
        score, evidence = main.ocr_similarity(['doms'], ['doms'])
        self.assertIsNone(score)
        self.assertFalse(evidence['used'])

    def test_exact_identifier_is_strong_evidence(self):
        score, evidence = main.ocr_similarity(['ab12cd34'], ['ab12cd34'])
        self.assertEqual(score, 1.0)
        self.assertTrue(evidence['identifier_match'])

    def test_vertical_retry_is_bounded_after_no_useful_normal_text(self):
        previous = main.ocr_reader
        reader = FakeReader(); main.ocr_reader = reader
        try:
            result = main.run_ocr(Image.new('RGB', (120, 320), 'white'))
        finally:
            main.ocr_reader = previous
        self.assertEqual(result['status'], 'Completed')
        self.assertEqual(result['useful_tokens'][0]['token'], 'zx90q1')
        self.assertGreaterEqual(reader.calls, 2)
        self.assertLessEqual(reader.calls, 4)

if __name__ == '__main__': unittest.main()
