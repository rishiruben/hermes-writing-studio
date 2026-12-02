"""Profile attribution in a multi-profile gateway (`dashboard/agent_bridge.active_agent_name`)."""

from __future__ import annotations

import importlib.util
import os
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

DASHBOARD = Path(__file__).resolve().parent.parent / "dashboard"


def _load_bridge():
    """Load agent_bridge standalone without leaking its sibling imports into other test modules."""
    before = set(sys.modules)
    sys.path.insert(0, str(DASHBOARD))  # agent_bridge falls back to sibling imports standalone
    try:
        spec = importlib.util.spec_from_file_location("test_ws_agent_bridge", DASHBOARD / "agent_bridge.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        sys.path.remove(str(DASHBOARD))
        for name in set(sys.modules) - before:  # drop top-level `storage`, `authority`, ...
            del sys.modules[name]


bridge = _load_bridge()


class _FakeHermesConstants:
    """Stand-in for hermes_constants whose active home can change between calls."""

    def __init__(self, home: str):
        self.home = home
        self.module = types.ModuleType("hermes_constants")
        self.module.get_hermes_home = lambda: Path(self.home)


class TestActiveAgentName(unittest.TestCase):
    def test_uses_active_profile_not_the_launch_profile_environment(self):
        fake = _FakeHermesConstants("/srv/hermes/profiles/noctowl")
        env = {"HERMES_PROFILE": "meowth", "HERMES_HOME": "/srv/hermes/profiles/meowth"}
        with mock.patch.dict(sys.modules, {"hermes_constants": fake.module}), mock.patch.dict(os.environ, env):
            self.assertEqual(bridge.active_agent_name(), "noctowl")

    def test_two_profiles_in_one_process_resolve_per_call(self):
        fake = _FakeHermesConstants("/srv/hermes/profiles/noctowl")
        with mock.patch.dict(sys.modules, {"hermes_constants": fake.module}):
            self.assertEqual(bridge.active_agent_name(), "noctowl")
            fake.home = "/srv/hermes/profiles/alakazam"  # the gateway switched profiles
            self.assertEqual(bridge.active_agent_name(), "alakazam")

    def test_default_profile_home_is_default(self):
        fake = _FakeHermesConstants("/home/user/.hermes")
        with mock.patch.dict(sys.modules, {"hermes_constants": fake.module}), \
                mock.patch.dict(os.environ, {"HERMES_PROFILE": "meowth"}):
            self.assertEqual(bridge.active_agent_name(), "default")

    def test_standalone_falls_back_to_hermes_home_only_without_hermes(self):
        with mock.patch.dict(sys.modules, {"hermes_constants": None}):  # import fails
            with mock.patch.dict(os.environ, {"HERMES_HOME": "/srv/hermes/profiles/chansey"}, clear=False):
                self.assertEqual(bridge.active_agent_name(), "chansey")
            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertEqual(bridge.active_agent_name(), "default")

    def test_hermes_profile_env_is_never_used(self):
        with mock.patch.dict(sys.modules, {"hermes_constants": None}), \
                mock.patch.dict(os.environ, {"HERMES_PROFILE": "meowth"}, clear=True):
            self.assertEqual(bridge.active_agent_name(), "default")


if __name__ == "__main__":
    unittest.main()
