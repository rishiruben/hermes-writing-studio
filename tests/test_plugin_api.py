"""Tests for Hermes Writing Studio Python backend (`dashboard/plugin_api.py`)."""

from __future__ import annotations

import base64
import importlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import threading
import types
import unittest
import zipfile
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

PLUGIN_DIR = Path(__file__).resolve().parent.parent
API_PATH = PLUGIN_DIR / "dashboard" / "plugin_api.py"


def _importable(name: str) -> bool:
    try:
        importlib.import_module(name)
    except ImportError:
        return False
    return True


# storage.plugin_setting parses config.yaml with core's hermes_yaml (PyYAML only as a fallback).
# Without either, it raises by design, so tests that read config.yaml skip instead of erroring.
HAS_HERMES_YAML = _importable("hermes_yaml")
HAS_YAML_PARSER = HAS_HERMES_YAML or _importable("yaml")
needs_yaml_parser = unittest.skipUnless(
    HAS_YAML_PARSER, "needs Hermes' hermes_yaml (put the hermes-agent checkout on PYTHONPATH) or PyYAML")


def _load_api_module():
    spec = importlib.util.spec_from_file_location("test_ws_plugin_api", API_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["test_ws_plugin_api"] = mod
    spec.loader.exec_module(mod)
    return mod


def _write_plugin_settings(home: Path, **settings) -> None:
    """Per-profile plugin settings, exactly where Hermes keeps them (plugins.entries.<id>.settings).

    Written as literal YAML: Hermes does not ship PyYAML, so the tests must not need it either.
    """
    home.mkdir(parents=True, exist_ok=True)
    lines = ["plugins:", "  entries:", "    writing-studio:", "      settings:"] if settings else []
    for key, value in settings.items():
        scalar = ("true" if value else "false") if isinstance(value, bool) else f'"{value}"'
        lines.append(f"        {key}: {scalar}")
    (home / "config.yaml").write_text("\n".join(lines) + "\n", encoding="utf-8")


class TestWritingStudioPluginApi(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "studio.db"
        self.hermes_home = Path(self.tmp.name) / "hermes-home"
        self.hermes_home.mkdir(parents=True, exist_ok=True)
        (self.hermes_home / "SOUL.md").write_text("# Noctowl\nCareful long-form editor.", encoding="utf-8")
        mem_dir = self.hermes_home / "memories"
        mem_dir.mkdir(exist_ok=True)
        (mem_dir / "style.md").write_text("Prefer crisp active prose.", encoding="utf-8")

        _write_plugin_settings(self.hermes_home, db_path=str(self.db_path))
        os.environ["HERMES_HOME"] = str(self.hermes_home)

        self.api_mod = _load_api_module()
        self.api_mod._STORES.clear()

        app = FastAPI()
        app.include_router(self.api_mod.router, prefix="/api/plugins/writing-studio")
        self.client = TestClient(app)

    def tearDown(self) -> None:
        for storage, _, _ in self.api_mod._STORES.values():
            storage.close()
        self.api_mod._STORES.clear()
        os.environ.pop("HERMES_HOME", None)
        self.tmp.cleanup()

    @needs_yaml_parser
    def test_health_and_context(self) -> None:
        r = self.client.get("/api/plugins/writing-studio/health")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["standard"], "AIP/0.1")

        ctx = self.client.get("/api/plugins/writing-studio/context")
        self.assertEqual(ctx.status_code, 200)
        body = ctx.json()
        self.assertTrue(body["soul"]["present"])
        self.assertIn("Noctowl", body["soul"]["preview"])
        self.assertEqual(body["memories"]["count"], 1)
        self.assertEqual(body["policy"]["replaceLargeThresholdChars"], 800)

    @needs_yaml_parser
    def test_dictation_corpus_and_provenance_classification(self) -> None:
        created = self.client.post("/api/plugins/writing-studio/documents", json={"title": "Essay"})
        self.assertEqual(created.status_code, 200)
        doc_id = created.json()["document"]["id"]

        # Record spoken human idea into SentenceCorpus
        dic = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/dictation",
            json={
                "transcript": "Local writing studios protect human authorship with cryptographic provenance.",
                "source": "editor",
            },
        )
        self.assertEqual(dic.status_code, 200)
        self.assertEqual(dic.json()["dictationCount"], 1)

        # Agent performs an action containing:
        # 1) minor correction of the dictated sentence (human-origin)
        # 2) net-new AI filler sentence (must be stamped with aiProvenance)
        act = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/actions",
            json={
                "action": "doc.insert",
                "agentName": "noctowl",
                "params": {
                    "text": (
                        "Local writing studios protect human authorship with cryptographic provenance! "
                        "Furthermore, distributed silicon architectures accelerate tomorrow's creative frontier."
                    )
                },
            },
        )
        self.assertEqual(act.status_code, 200)
        res = act.json()
        self.assertTrue(res["ok"])
        classified = res["data"]["classified"]
        self.assertEqual(len(classified), 2)
        self.assertIn(classified[0]["origin"], ("human", "correction", "rephrase"))
        self.assertEqual(classified[1]["origin"], "ai")

        # Verify stored TipTap JSON has aiProvenance ONLY on the net-new AI sentence
        doc = self.client.get(f"/api/plugins/writing-studio/documents/{doc_id}").json()["document"]
        paragraphs = doc["content"]["content"]
        last_para_inlines = paragraphs[-1]["content"]
        ai_inlines = [n for n in last_para_inlines if any(m.get("type") == "aiProvenance" for m in n.get("marks", []))]
        self.assertTrue(any("distributed silicon" in n["text"] for n in ai_inlines))
        human_inlines = [n for n in last_para_inlines if not any(m.get("type") == "aiProvenance" for m in n.get("marks", []))]
        self.assertTrue(any("cryptographic provenance" in n["text"] for n in human_inlines))

    @needs_yaml_parser
    def test_anti_laundering_and_preserve_user_edits(self) -> None:
        doc_id = "doc_guard"
        self.client.post("/api/plugins/writing-studio/documents", json={"id": doc_id, "title": "Guard Test"})

        # Insert net-new AI sentence
        act = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/actions",
            json={
                "action": "doc.insert",
                "params": {"text": "Autonomous telemetry loops synthesize latent narrative arcs seamlessly."},
            },
        )
        self.assertTrue(act.json()["ok"])
        doc_res = self.client.get(f"/api/plugins/writing-studio/documents/{doc_id}").json()
        blocks = doc_res["document"]["content"]["content"]
        ai_block_id = blocks[-1]["attrs"]["id"]

        # Simulate user attempting to strip aiProvenance mark in incoming JSON
        stripped_doc = {
            "type": "doc",
            "content": [
                {
                    "type": "paragraph",
                    "attrs": {"id": ai_block_id},
                    "content": [
                        {"type": "text", "text": "Autonomous telemetry loops synthesize latent narrative arcs seamlessly."}
                    ],
                }
            ],
        }
        put = self.client.put(
            f"/api/plugins/writing-studio/documents/{doc_id}",
            json={"title": "Guard Test", "content": stripped_doc},
        )
        self.assertEqual(put.status_code, 200)
        put_data = put.json()
        self.assertTrue(put_data["restoredAiMarks"])
        rebuilt_marks = put_data["document"]["content"]["content"][0]["content"][0].get("marks", [])
        self.assertTrue(any(m.get("type") == "aiProvenance" for m in rebuilt_marks))

        # Agents CAN overwrite/reframe user-edited blocks (preserve_user_edits is False)
        allowed = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/actions",
            json={
                "action": "doc.replace",
                "params": {"targetBlockId": ai_block_id, "text": "Short replacement."},
            },
        )
        self.assertTrue(allowed.json()["ok"])

    @needs_yaml_parser
    def test_voice_reframed_and_pasted_provenance(self) -> None:
        doc_id = "doc_three_tier"
        self.client.post("/api/plugins/writing-studio/documents", json={"id": doc_id, "title": "Three Tier"})

        # Record user dictation / human thought
        dict_res = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/dictation",
            json={
                "transcript": "Writing tools feel like chatboxes because every prompt resets your train of thought instead of editing the draft directly.",
                "source": "editor",
            },
        )
        self.assertEqual(dict_res.status_code, 200)

        doc_res = self.client.get(f"/api/plugins/writing-studio/documents/{doc_id}").json()
        blk_id = doc_res["document"]["content"]["content"][0]["attrs"]["id"]

        # Agent reframes user's dictated idea in a different voice -> stays human-attributed & marked humanReframed
        reframe = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/actions",
            json={
                "action": "doc.replace",
                "params": {
                    "targetBlockId": blk_id,
                    "text": "Traditional AI writing tools act like isolated chatboxes, resetting your train of thought rather than editing the draft directly.",
                },
            },
        )
        self.assertTrue(reframe.json()["ok"])
        after_reframe_res = self.client.get(f"/api/plugins/writing-studio/documents/{doc_id}").json()
        after_reframe = after_reframe_res["document"]
        self.assertEqual(after_reframe_res["stats"]["aiWords"], 0)
        self.assertGreater(after_reframe_res["stats"]["humanWords"], 0)
        marks = after_reframe["content"]["content"][0]["content"][0].get("marks", [])
        self.assertTrue(any(m.get("type") == "humanReframed" for m in marks))

        # External copy-pasted text is flagged with pastedProvenance and excluded from humanWords
        pasted_doc = {
            "type": "doc",
            "content": [
                after_reframe["content"]["content"][0],
                {
                    "type": "paragraph",
                    "attrs": {"id": "blk_pasted"},
                    "content": [
                        {
                            "type": "text",
                            "text": "Copied external paragraph.",
                            "marks": [{"type": "pastedProvenance", "attrs": {"ts": "2026-11-29T00:00:00Z", "chars": 26}}],
                        }
                    ],
                },
            ],
        }
        put_res = self.client.put(
            f"/api/plugins/writing-studio/documents/{doc_id}",
            json={"title": "Three Tier", "content": pasted_doc},
        )
        self.assertEqual(put_res.status_code, 200)
        stats = put_res.json()["stats"]
        self.assertEqual(stats["pastedWords"], 3)
        self.assertGreater(stats["pastedPercent"], 0)

        # Exports preserve pasted and reframed markers
        md_exp = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/export",
            json={"format": "markdown"},
        ).json()
        self.assertIn('data-human-reframed="true"', md_exp["content"])
        self.assertIn('data-pasted="true"', md_exp["content"])

    @needs_yaml_parser
    def test_large_replace_approval_and_hash_chained_audit(self) -> None:
        doc_id = "doc_gate"
        self.client.post("/api/plugins/writing-studio/documents", json={"id": doc_id, "title": "Gate Test"})
        doc_res = self.client.get(f"/api/plugins/writing-studio/documents/{doc_id}").json()
        blk_id = doc_res["document"]["content"]["content"][0]["attrs"]["id"]

        # Blocked action check
        blocked = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/actions",
            json={"action": "doc.delete_all", "params": {}},
        )
        self.assertFalse(blocked.json()["ok"])
        self.assertTrue(blocked.json()["blocked"])

        # Large replace (>800 chars) requires approval
        large_text = " ".join(["Telemetry-driven narrative expansion sentence."] * 25)
        self.assertGreater(len(large_text), 800)
        gated = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/actions",
            json={"action": "doc.replace", "params": {"targetBlockId": blk_id, "text": large_text}},
        )
        self.assertEqual(gated.status_code, 200)
        gjson = gated.json()
        self.assertFalse(gjson["ok"])
        self.assertTrue(gjson["requires_approval"])
        approval_id = gjson["approvalId"]

        # Resolve approval
        resolved = self.client.post(
            f"/api/plugins/writing-studio/approvals/{approval_id}/resolve",
            json={"status": "approved"},
        )
        self.assertEqual(resolved.status_code, 200)
        self.assertTrue(resolved.json()["ok"])
        self.assertTrue(resolved.json()["result"]["ok"])

        # Verify hash-chained audit integrity
        audit = self.client.get(f"/api/plugins/writing-studio/documents/{doc_id}/audit").json()
        self.assertTrue(audit["verification"]["valid"])
        self.assertGreaterEqual(audit["verification"]["checked"], 3)

    @needs_yaml_parser
    def test_exports_markdown_html_and_docx(self) -> None:
        doc_id = "doc_export"
        self.client.post("/api/plugins/writing-studio/documents", json={"id": doc_id, "title": "My Book Chapter"})
        doc_payload = {
            "type": "doc",
            "content": [
                {
                    "type": "heading",
                    "attrs": {"id": "blk_h1", "level": 2},
                    "content": [{"type": "text", "text": "Opening"}],
                },
                {
                    "type": "paragraph",
                    "attrs": {"id": "blk_p1"},
                    "content": [
                        {"type": "text", "text": "Human premise. "},
                        {
                            "type": "text",
                            "text": "Agent transition sentence.",
                            "marks": [
                                {
                                    "type": "aiProvenance",
                                    "attrs": {"agent": "noctowl", "action": "act_1", "ts": "2026-11-26T00:00:00Z"},
                                }
                            ],
                        },
                    ],
                },
            ],
        }
        self.client.put(
            f"/api/plugins/writing-studio/documents/{doc_id}",
            json={"title": "My Book Chapter", "content": doc_payload},
        )

        md = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/export",
            json={"format": "markdown"},
        ).json()
        self.assertIn("Standard: AIP/0.1", md["content"])
        self.assertIn('<span data-ai="true" class="aip" data-ai-agent="noctowl">Agent transition sentence.</span>', md["content"])

        html_res = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/export",
            json={"format": "html"},
        ).json()
        self.assertIn('name="aip-version" content="0.1"', html_res["content"])
        self.assertIn('class="aip-badge">AI</sup>', html_res["content"])

        docx_out = Path(self.tmp.name) / "chapter.docx"
        docx_res = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/export",
            json={"format": "docx", "outputPath": str(docx_out)},
        ).json()
        self.assertTrue(docx_res["ok"])
        self.assertTrue(docx_out.is_file())
        with zipfile.ZipFile(docx_out, "r") as zf:
            names = set(zf.namelist())
            self.assertIn("word/document.xml", names)
            doc_xml = zf.read("word/document.xml").decode("utf-8")
            self.assertIn("EEF2FF", doc_xml)
            self.assertIn("Agent transition sentence. [AI]", doc_xml)

    def test_plugin_init_entrypoint(self) -> None:
        init_path = PLUGIN_DIR / "__init__.py"
        self.assertTrue(init_path.is_file())
        pkg_name = "test_ws_plugin_pkg"
        pkg = types.ModuleType(pkg_name)
        pkg.__path__ = [str(PLUGIN_DIR)]
        pkg.__package__ = pkg_name
        sys.modules[pkg_name] = pkg

        spec = importlib.util.spec_from_file_location(f"{pkg_name}", init_path, submodule_search_locations=[str(PLUGIN_DIR)])
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        mod.__package__ = pkg_name
        sys.modules[pkg_name] = mod
        spec.loader.exec_module(mod)
        register = getattr(mod, "register", None)
        self.assertTrue(callable(register))
        self.assertIsNone(register(None))

        class _FakeCtx:
            def __init__(self) -> None:
                self.tools: list[str] = []
                self.hooks: list[str] = []
                self.skills: list[str] = []

            def register_tool(self, *, name: str, **_kw) -> None:
                self.tools.append(name)

            def register_hook(self, hook_name: str, _cb) -> None:
                self.hooks.append(hook_name)

            def register_skill(self, *, name: str, **_kw) -> None:
                self.skills.append(name)

        fake = _FakeCtx()
        register(fake)
        self.assertIn("writing_studio_read", fake.tools)
        self.assertIn("writing_studio_insert", fake.tools)
        self.assertIn("writing_studio_add_handoff_note", fake.tools)
        self.assertEqual(len(fake.tools), 7)
        self.assertIn("pre_llm_call", fake.hooks)
        self.assertIn("writing-studio", fake.skills)

    @needs_yaml_parser
    def test_focus_handoff_and_cross_agent_switch_context(self) -> None:
        from dashboard import agent_bridge

        doc_id = "doc_switch"
        self.client.post("/api/plugins/writing-studio/documents", json={"id": doc_id, "title": "On Agent Memory"})
        self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/dictation",
            json={"transcript": "Shared document context replaces fragile single-bot history.", "source": "editor"},
        )
        focus_res = self.client.post(
            "/api/plugins/writing-studio/focus",
            json={
                "docId": doc_id,
                "title": "On Agent Memory",
                "mode": "pane",
                "selectionText": "Shared document context",
                "activeProfile": "noctowl",
            },
        )
        self.assertEqual(focus_res.status_code, 200)
        self.assertEqual(self.client.get("/api/plugins/writing-studio/focus").json()["focus"]["doc_id"], doc_id)

        storage, _, _ = self.api_mod._runtime()
        fp_before = storage.get_sync_fingerprint()

        # Both agent profiles point at the same database via their own per-profile db_path setting
        for profile in ("noctowl", "alakazam"):
            _write_plugin_settings(self.hermes_home / "profiles" / profile, db_path=str(self.db_path))

        # First agent (noctowl) inserts prose and leaves a handoff note
        os.environ["HERMES_HOME"] = str(self.hermes_home / "profiles" / "noctowl")
        insert_res = json.loads(
            agent_bridge.handle_insert(
                {
                    "text": "Moreover, decoupled storage allows seamless handoffs across specialized personas.",
                    "handoff_note": "Added opening transition; next pass should tighten conclusion.",
                }
            )
        )
        self.assertTrue(insert_res["ok"])
        self.assertNotIn("document", insert_res)
        self.assertNotEqual(storage.get_sync_fingerprint(), fp_before)

        # Default (profile isolation): a different profile does NOT receive profile A's focus context
        os.environ["WRITING_STUDIO_SHARED_PROFILES"] = "1"  # process env must NOT enable sharing
        os.environ["HERMES_HOME"] = str(self.hermes_home / "profiles" / "alakazam")
        self.assertIsNone(agent_bridge.on_pre_llm_call(user_message="Continue this draft."))
        os.environ.pop("WRITING_STUDIO_SHARED_PROFILES", None)

        # When both profiles opt in via the shared_profiles plugin setting, the second gets handoff context
        for profile in ("noctowl", "alakazam"):
            _write_plugin_settings(self.hermes_home / "profiles" / profile, shared_profiles=True, db_path=str(self.db_path))
        try:
            os.environ["HERMES_HOME"] = str(self.hermes_home / "profiles" / "noctowl")
            self.client.post("/api/plugins/writing-studio/documents", json={"id": doc_id, "title": "On Agent Memory"})
            self.client.post(
                f"/api/plugins/writing-studio/documents/{doc_id}/dictation",
                json={"transcript": "Shared document context replaces fragile single-bot history.", "source": "editor"},
            )
            self.client.post(
                "/api/plugins/writing-studio/focus",
                json={
                    "docId": doc_id,
                    "title": "On Agent Memory",
                    "mode": "pane",
                    "selectionText": "Shared document context",
                    "activeProfile": "noctowl",
                },
            )
            agent_bridge.handle_insert(
                {
                    "text": "Moreover, decoupled storage allows seamless handoffs across specialized personas.",
                    "handoff_note": "Added opening transition; next pass should tighten conclusion.",
                }
            )
            os.environ["HERMES_HOME"] = str(self.hermes_home / "profiles" / "alakazam")
            injected = agent_bridge.on_pre_llm_call(user_message="Continue this draft.")
            self.assertIsNotNone(injected)
            ctx_text = injected["context"]  # type: ignore[index]
            self.assertIn("Current agent profile: alakazam", ctx_text)
            self.assertIn("On Agent Memory", ctx_text)
            self.assertIn('Selected passage in editor: "Shared document context"', ctx_text)
            self.assertIn("Shared document context replaces fragile single-bot history.", ctx_text)
            self.assertIn("[noctowl | handoff] Added opening transition", ctx_text)

            # Tool read works for second agent with block IDs intact
            read_res = json.loads(agent_bridge.handle_read({}))
            self.assertTrue(read_res["ok"])
            self.assertEqual(read_res["id"], doc_id)
            self.assertTrue(any("moreover" in b["text"].lower() for b in read_res["blocks"]))

            # Batch replace updates multiple blocks in one compact call without returning full document JSON
            target_ids = [b["id"] for b in read_res["blocks"][:2]]
            batch_res = json.loads(
                agent_bridge.handle_replace(
                    {
                        "edits": [
                            {"target_block_id": target_ids[0], "text": "Shared document context replaces fragile single-bot history cleanly."},
                            {"target_block_id": target_ids[1], "text": "Moreover, decoupled storage lets specialized personas hand off effortlessly."},
                        ],
                        "handoff_note": "Batch-tightened two paragraphs in one pass.",
                    }
                )
            )
            self.assertTrue(batch_res["ok"])
            self.assertEqual(batch_res["appliedCount"], 2)
            self.assertNotIn("document", batch_res)

            # Clear focus -> unrelated chats get zero injection
            del_res = self.client.delete("/api/plugins/writing-studio/focus")
            self.assertEqual(del_res.status_code, 200)
            self.assertIsNone(agent_bridge.on_pre_llm_call(user_message="Unrelated chat"))
        finally:
            for profile in ("noctowl", "alakazam"):
                _write_plugin_settings(self.hermes_home / "profiles" / profile)

    def test_concurrent_plugin_api_sibling_imports(self) -> None:
        for name in list(sys.modules):
            if name == "writing_studio_backend" or name.startswith("writing_studio_backend."):
                sys.modules.pop(name, None)

        barrier = threading.Barrier(8)
        errors: list[Exception] = []
        loaded: list[tuple[Any, Any]] = []
        guard = threading.Lock()

        def _worker(idx: int) -> None:
            try:
                spec = importlib.util.spec_from_file_location(f"test_ws_concurrent_{idx}", API_PATH)
                assert spec and spec.loader
                mod = importlib.util.module_from_spec(spec)
                barrier.wait(timeout=5)
                spec.loader.exec_module(mod)
                with guard:
                    loaded.append((mod.DocumentAuthority, mod.StudioStorage))
            except Exception as exc:  # pragma: no cover - regression assertion
                with guard:
                    errors.append(exc)

        threads = [threading.Thread(target=_worker, args=(i,)) for i in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        self.assertEqual(errors, [])
        self.assertEqual(len(loaded), 8)


    # --- dictation is Hermes-only (review of c63c4010, item 1) ---

    _AUDIO = "data:audio/webm;base64," + base64.b64encode(b"\x1aE\xdf\xa3fake-webm-audio").decode()

    def _no_network(self):
        """Patch socket connect so any outbound connection attempt is recorded and refused."""
        import socket
        from unittest import mock

        attempts = []

        def refuse(sock, address, *a, **k):
            attempts.append(address)
            raise OSError("network disabled in test")

        return attempts, mock.patch.object(socket.socket, "connect", refuse)

    def test_transcribe_without_hermes_stt_is_503_and_never_calls_out(self) -> None:
        attempts, patch = self._no_network()
        os.environ["OPENAI_API_KEY"] = "sk-test-should-never-be-used"
        try:
            with patch:
                r = self.client.post("/api/plugins/writing-studio/audio/transcribe",
                                     json={"data_url": self._AUDIO, "mime_type": "audio/webm"})
        finally:
            os.environ.pop("OPENAI_API_KEY", None)
        self.assertEqual(r.status_code, 503)
        self.assertIn("Hermes", r.json()["detail"])
        self.assertEqual(attempts, [])  # no third-party request, with or without a key present

    def _client_with_native(self, status: int, body: dict) -> TestClient:
        from fastapi.responses import JSONResponse

        app = FastAPI()

        @app.post("/api/audio/transcribe")
        async def native(_payload: dict):  # stands in for Hermes' own STT route
            return JSONResponse(body, status_code=status)

        app.include_router(self.api_mod.router, prefix="/api/plugins/writing-studio")
        return TestClient(app)

    def test_transcribe_uses_hermes_native_stt(self) -> None:
        client = self._client_with_native(200, {"ok": True, "transcript": "hello world", "provider": "hermes"})
        attempts, patch = self._no_network()
        with patch:
            r = client.post("/api/plugins/writing-studio/audio/transcribe",
                            json={"data_url": self._AUDIO, "mime_type": "audio/webm"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["transcript"], "hello world")
        self.assertEqual(attempts, [])

    def test_transcribe_native_unavailable_is_503_not_a_fallback(self) -> None:
        client = self._client_with_native(404, {"detail": "no stt configured"})
        attempts, patch = self._no_network()
        with patch:
            r = client.post("/api/plugins/writing-studio/audio/transcribe",
                            json={"data_url": self._AUDIO, "mime_type": "audio/webm"})
        self.assertEqual(r.status_code, 503)
        self.assertIn("HTTP 404", r.json()["detail"])
        self.assertEqual(attempts, [])

    # --- export writes are confined to a plausible save-dialog pick (review of c63c4010) ---

    def _export(self, path: str, fmt: str = "markdown"):
        doc_id = "doc_export_confine"
        self.client.post("/api/plugins/writing-studio/documents", json={"id": doc_id, "title": "Export Me"})
        return self.client.post(f"/api/plugins/writing-studio/documents/{doc_id}/export",
                                json={"format": fmt, "outputPath": path})

    @needs_yaml_parser
    def test_export_writes_to_a_valid_picked_path(self) -> None:
        out = Path(self.tmp.name) / "exports"
        out.mkdir()
        r = self._export(str(out / "draft.md"))
        self.assertEqual(r.status_code, 200, r.text)
        self.assertTrue((out / "draft.md").is_file())

    @needs_yaml_parser
    def test_export_refuses_paths_outside_the_rules(self) -> None:
        out = Path(self.tmp.name) / "exports"
        out.mkdir()
        (out / "real.md").write_text("x", encoding="utf-8")
        (out / "link.md").symlink_to(out / "real.md")
        (out / "folder.md").mkdir()
        bad = {
            "wrong extension": str(out / "evil.sh"),
            "no extension": str(out / ".bashrc"),
            "relative": "draft.md",
            "missing folder": str(out / "new" / "deep" / "draft.md"),
            "symlink": str(out / "link.md"),
            "directory": str(out / "folder.md"),
            "inside hermes home": str(self.hermes_home / "notes.md"),
        }
        for why, path in bad.items():
            with self.subTest(why=why):
                self.assertEqual(self._export(path).status_code, 400)
        self.assertFalse((out / "new").exists())  # no directory creation
        self.assertEqual((out / "real.md").read_text(encoding="utf-8"), "x")  # symlink target untouched

    @needs_yaml_parser
    def test_export_extension_must_match_format(self) -> None:
        out = Path(self.tmp.name) / "exports"
        out.mkdir()
        self.assertEqual(self._export(str(out / "draft.md"), fmt="html").status_code, 400)
        self.assertEqual(self._export(str(out / "draft.html"), fmt="html").status_code, 200)

if __name__ == "__main__":
    unittest.main()
