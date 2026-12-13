"""Regression checks for the mirrored browser voice-demo surfaces."""

from __future__ import annotations

import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SURFACES = (ROOT / "dist", ROOT / "app" / "static")


class BrowserVoiceDemoTests(unittest.TestCase):
    def test_voice_controls_exist_on_both_surfaces(self) -> None:
        for surface in SURFACES:
            with self.subTest(surface=surface):
                html = (surface / "index.html").read_text(encoding="utf-8")
                self.assertIn('id="voiceButton"', html)
                self.assertIn('id="voiceStatus"', html)
                self.assertIn('id="voiceOutputToggle"', html)
                self.assertIn("CallFlow receives the transcript only and does not store audio", html)

    def test_voice_runtime_and_states_exist_on_both_surfaces(self) -> None:
        for surface in SURFACES:
            with self.subTest(surface=surface):
                javascript = (surface / "app.js").read_text(encoding="utf-8")
                stylesheet = (surface / "styles.css").read_text(encoding="utf-8")

                self.assertIn("window.SpeechRecognition || window.webkitSpeechRecognition", javascript)
                self.assertIn("new SpeechSynthesisUtterance", javascript)
                self.assertIn("elements.form.requestSubmit()", javascript)
                self.assertIn("stopSpeaking();", javascript)
                self.assertIn('.voice-status[data-state="listening"]', stylesheet)
                self.assertIn('.voice-status[data-state="speaking"]', stylesheet)

    def test_guided_conversation_scenarios_exist(self) -> None:
        for surface in SURFACES:
            with self.subTest(surface=surface):
                html = (surface / "index.html").read_text(encoding="utf-8")
                self.assertIn("Try a call with <em>Max.</em>", html)
                self.assertIn("Book a consultation", html)
                self.assertIn("Open a support ticket", html)
                self.assertIn("Talk to a human", html)
                self.assertIn('id="turnMetadata"', html)
                self.assertLess(html.index('id="simulator"'), html.index('id="operations"'))
                self.assertNotIn('type="tel"', html)
                self.assertNotIn('id="caller"', html)
                self.assertIn("Max · Voice concierge", html)
                self.assertNotIn("Ava · Voice concierge", html)

        demo_javascript = (ROOT / "dist" / "app.js").read_text(encoding="utf-8")
        self.assertIn('session.flow = "appointment"', demo_javascript)
        self.assertIn('session.step = "appointment_confirm"', demo_javascript)
        self.assertIn('session.flow = "support"', demo_javascript)
        self.assertIn('session.step = "support_confirm"', demo_javascript)
        self.assertIn('session.flow = "pricing"', demo_javascript)
        self.assertIn('intent === "integration"', demo_javascript)


if __name__ == "__main__":
    unittest.main()
