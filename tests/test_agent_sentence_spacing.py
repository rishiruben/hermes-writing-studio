"""Agent-written text keeps the space between sentences (`ScopedBridge._build_blocks_from_classified`).

The classifier trims whitespace from every sentence span, so the block builder has to put the
separator back. AI-origin sentences used to be appended without one and were stored as
``"First sentence.Second sentence."``.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

DASHBOARD = Path(__file__).resolve().parent.parent / "dashboard"


def _load_authority():
    """Import the dashboard modules standalone without leaking them into other test modules."""
    before = set(sys.modules)
    sys.path.insert(0, str(DASHBOARD))
    try:
        import authority  # type: ignore
        import storage  # type: ignore

        return authority, storage
    finally:
        sys.path.remove(str(DASHBOARD))
        for name in set(sys.modules) - before:
            del sys.modules[name]


authority, storage = _load_authority()

DOC_ID = "doc_spacing"
HUMAN = "The harbour ferry leaves at nine every weekday morning."
AI_ONE = "Tickets are sold from a small kiosk beside the pier."
AI_TWO = "Return crossings stop when the fog signal sounds."


class TestAgentSentenceSpacing(unittest.TestCase):
    def setUp(self):
        self.storage = storage.StudioStorage()
        self.addCleanup(self.storage.close)
        doc_authority = authority.DocumentAuthority(self.storage)
        doc_authority.get_or_create_document(DOC_ID, "Spacing")
        self.bridge = authority.ScopedBridge(self.storage, doc_authority)

    def _act(self, action, user_messages=None, **params):
        res = self.bridge.execute_action(action, {"docId": DOC_ID, **params}, "hermes", user_messages)
        self.assertTrue(res["ok"], res)
        return res["data"]

    def _blocks(self):
        return self._act("doc.read")["blocks"]

    def test_inserted_ai_sentences_keep_their_separating_space(self):
        text = f"{AI_ONE} {AI_TWO} Timetables are posted at both landings."
        self._act("doc.insert", text=text)
        block = self._blocks()[-1]
        self.assertEqual(block["text"], text)
        self.assertEqual(block["ai_origin"], [text])

    def test_replaced_ai_sentences_keep_their_separating_space(self):
        target = self._blocks()[0]["id"]
        text = f"{AI_ONE} {AI_TWO}"
        self._act("doc.replace", targetBlockId=target, text=text)
        self.assertEqual([b["text"] for b in self._blocks()], [text])

    def test_closing_quotes_question_marks_and_list_numbers(self):
        cases = [
            '"Mind the gap." Nobody on the platform moved! Was the signal broken? It was.',
            "1. Check the tide table before the first crossing.",
        ]
        for text in cases:
            with self.subTest(text=text):
                self._act("doc.insert", text=text)
                self.assertEqual(self._blocks()[-1]["text"], text)

    def test_ai_sentences_next_to_human_sentences_get_exactly_one_space(self):
        text = f"{AI_ONE} {HUMAN} {AI_TWO}"
        self._act("doc.insert", user_messages=[HUMAN], text=text)
        block = self._blocks()[-1]
        self.assertEqual(block["text"], text)
        self.assertEqual(block["ai_origin"], [AI_ONE, AI_TWO])

    def test_whitespace_runs_between_sentences_collapse_to_one_space(self):
        self._act("doc.insert", text=f"{AI_ONE}   {AI_TWO}")
        self.assertEqual(self._blocks()[-1]["text"], f"{AI_ONE} {AI_TWO}")

    def test_single_sentence_gets_no_leading_space(self):
        self._act("doc.insert", text=AI_ONE)
        self.assertEqual(self._blocks()[-1]["text"], AI_ONE)


if __name__ == "__main__":
    unittest.main()
