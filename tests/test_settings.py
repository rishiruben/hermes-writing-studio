"""Per-profile plugin settings (`dashboard/storage.plugin_setting`), review of c63c4010."""

from __future__ import annotations

import importlib.util
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

import yaml

DASHBOARD = Path(__file__).resolve().parent.parent / "dashboard"


def _load_storage():
    spec = importlib.util.spec_from_file_location("test_ws_storage", DASHBOARD / "storage.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


storage = _load_storage()


def _write(home: Path, **settings) -> None:
    home.mkdir(parents=True, exist_ok=True)
    (home / "config.yaml").write_text(
        yaml.safe_dump({"plugins": {"entries": {"writing-studio": {"settings": settings}}}}), encoding="utf-8")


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

    def test_settings_are_re_read_on_every_call(self):
        home = self.root / "profiles" / "noctowl"
        _write(home, shared_profiles=False)
        with mock.patch.dict(sys.modules, {"hermes_constants": _Hermes(home).module}):
            self.assertFalse(storage.is_cross_profile_sharing_enabled())
            _write(home, shared_profiles=True)
            self.assertTrue(storage.is_cross_profile_sharing_enabled())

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


if __name__ == "__main__":
    unittest.main()
