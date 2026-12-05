"""Per-profile plugin settings (`dashboard/storage.plugin_setting`), review of c63c4010."""

from __future__ import annotations

import importlib
import importlib.util
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

DASHBOARD = Path(__file__).resolve().parent.parent / "dashboard"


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


def _load_storage():
    spec = importlib.util.spec_from_file_location("test_ws_storage", DASHBOARD / "storage.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


storage = _load_storage()


def _yaml_scalar(value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return f'"{value}"'


def _write(home: Path, **settings) -> None:
    """Write a profile config.yaml without any YAML library (PyYAML is not shipped by Hermes)."""
    home.mkdir(parents=True, exist_ok=True)
    lines = ["plugins:", "  entries:", "    writing-studio:", "      settings:"] if settings else []
    lines += [f"        {key}: {_yaml_scalar(value)}" for key, value in settings.items()]
    (home / "config.yaml").write_text("\n".join(lines) + "\n", encoding="utf-8")


class _Hermes:
    """hermes_constants stand-in whose active home can change between calls."""

    def __init__(self, home: Path):
        self.home = home
        self.module = types.ModuleType("hermes_constants")
        self.module.get_hermes_home = lambda: self.home
        self.module.get_default_hermes_root = lambda: self.home.parent.parent if self.home.parent.name == "profiles" else self.home


class TestPluginSettings(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        storage.bind_context(None)

    def tearDown(self):
        storage.bind_context(None)
        self.tmp.cleanup()

    @needs_yaml_parser
    def test_reads_active_profile_config_and_ignores_environment(self):
        a, b = self.root / "profiles" / "noctowl", self.root / "profiles" / "alakazam"
        _write(a, shared_profiles=True, db_path=str(self.root / "a.db"))
        _write(b)
        fake = _Hermes(a)
        env = {"WRITING_STUDIO_SHARED_PROFILES": "1", "HERMES_WRITING_STUDIO_DB": str(self.root / "leak.db")}
        with mock.patch.dict(sys.modules, {"hermes_constants": fake.module}), mock.patch.dict(os.environ, env):
            self.assertTrue(storage.is_cross_profile_sharing_enabled())
            self.assertEqual(storage.resolve_studio_db_path(), self.root / "a.db")
            fake.home = b  # the gateway switched profiles: no settings there, and env must not leak in
            self.assertFalse(storage.is_cross_profile_sharing_enabled())
            self.assertEqual(storage.resolve_studio_db_path(), b / "writing-studio" / "studio.db")

    @needs_yaml_parser
    def test_settings_are_re_read_on_every_call(self):
        home = self.root / "profiles" / "noctowl"
        _write(home, shared_profiles=False)
        with mock.patch.dict(sys.modules, {"hermes_constants": _Hermes(home).module}):
            self.assertFalse(storage.is_cross_profile_sharing_enabled())
            _write(home, shared_profiles=True)
            self.assertTrue(storage.is_cross_profile_sharing_enabled())

    @needs_yaml_parser
    def test_shared_db_lives_under_the_hermes_root(self):
        home = self.root / "profiles" / "noctowl"
        _write(home, shared_profiles=True)
        with mock.patch.dict(sys.modules, {"hermes_constants": _Hermes(home).module}):
            self.assertEqual(storage.resolve_studio_db_path(), self.root / "writing-studio" / "studio.db")

    def test_bound_plugin_context_wins(self):
        class Ctx:
            def get_config(self, key, default=None):
                return {"db_path": "/ctx/studio.db"}.get(key, default)

        storage.bind_context(Ctx())
        with mock.patch.dict(os.environ, {"HERMES_WRITING_STUDIO_DB": "/env/leak.db"}):
            self.assertEqual(storage.resolve_studio_db_path(), Path("/ctx/studio.db"))

    def test_environment_only_when_hermes_is_absent(self):
        with mock.patch.dict(sys.modules, {"hermes_constants": None}), \
                mock.patch.dict(os.environ, {"HERMES_WRITING_STUDIO_DB": str(self.root / "standalone.db"),
                                             "WRITING_STUDIO_SHARED_PROFILES": "yes"}):
            self.assertEqual(storage.resolve_studio_db_path(), self.root / "standalone.db")
            self.assertTrue(storage.is_cross_profile_sharing_enabled())

    # --- Dashboard backend: settings must survive without PyYAML (review of c35e8de9) ---

    @unittest.skipUnless(HAS_HERMES_YAML, "needs Hermes' hermes_yaml (put the hermes-agent checkout on PYTHONPATH)")
    def test_dashboard_reads_settings_without_pyyaml(self):
        """The dashboard backend has no plugin context and no PyYAML; core's hermes_yaml covers it."""
        home = self.root / "profiles" / "noctowl"
        db = self.root / "shared.db"
        _write(home, shared_profiles=True, db_path=str(db))
        with mock.patch.dict(sys.modules, {"hermes_constants": _Hermes(home).module, "yaml": None}):
            self.assertTrue(storage.is_cross_profile_sharing_enabled())
            self.assertEqual(storage.resolve_studio_db_path(), db)

    @needs_yaml_parser
    def test_yaml_1_1_on_is_a_true_shared_profiles(self):
        home = self.root / "profiles" / "noctowl"
        (home / "config.yaml").parent.mkdir(parents=True, exist_ok=True)
        (home / "config.yaml").write_text(
            "plugins:\n  entries:\n    writing-studio:\n      settings:\n        shared_profiles: on\n",
            encoding="utf-8")
        with mock.patch.dict(sys.modules, {"hermes_constants": _Hermes(home).module}):
            self.assertTrue(storage.is_cross_profile_sharing_enabled())

    def test_missing_yaml_parser_raises_instead_of_dropping_settings(self):
        home = self.root / "profiles" / "noctowl"
        _write(home, db_path=str(self.root / "a.db"))
        with mock.patch.dict(sys.modules, {"hermes_constants": _Hermes(home).module,
                                           "hermes_yaml": None, "yaml": None}):
            with self.assertRaises(RuntimeError):
                storage.resolve_studio_db_path()


if __name__ == "__main__":
    unittest.main()
