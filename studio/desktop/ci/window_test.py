import unittest
from native_window import opened_editor

class EditorEvidence(unittest.TestCase):
    def test_opened_project_and_controls(self):
        self.assertTrue(opened_editor('COBALT Finch \n Export | MEDIA'))
    def test_no_fallback_or_title_only(self):
        for text in ['First cut Media Lyrics Timeline Export', 'VerseMotion Studio', 'Cobalt Finch', 'Cobalt Finch Export']:
            self.assertFalse(opened_editor(text))

if __name__ == '__main__':
    unittest.main()
