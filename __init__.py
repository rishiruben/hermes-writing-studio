"""Hermes Writing Studio directory-plugin entrypoint.

Registers:
- Agent tools (`writing_studio_*`) backed by per-profile SQLite WAL storage and
  `DocumentAuthority` (`AIP/0.1` provenance + scoped boundary enforcement). Storage is
  isolated per Hermes profile; sharing across profiles is an opt-in plugin setting
  (`shared_profiles`, default off).
- The `pre_llm_call` live context hook so the active agent sees the open Writing Studio
  draft, selection, dictated ideas and handoff notes for its own profile.
- The bundled `writing-studio` skill (`skills/writing-studio/SKILL.md`).

REST and WebSocket endpoints for the Hermes Desktop canvas live in
``dashboard/plugin_api.py`` and its Desktop UI bundle lives in ``dist/plugin.js``.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

_HERE = Path(__file__).resolve().parent
_SKILL_MD = _HERE / "skills" / "writing-studio" / "SKILL.md"


def register(ctx: Any) -> None:
    """Register Writing Studio tools, live pre_llm_call context hook, and skill."""
    if ctx is None:
        return

    from .dashboard.agent_bridge import TOOL_SPECS, on_pre_llm_call
    from .dashboard.storage import bind_context

    bind_context(ctx)  # per-profile plugin settings come from ctx.get_config

    for name, description, schema, handler, emoji in TOOL_SPECS:
        ctx.register_tool(
            name=name,
            toolset="writing_studio",
            schema=schema,
            handler=handler,
            description=description,
            emoji=emoji,
        )

    if hasattr(ctx, "register_hook"):
        ctx.register_hook("pre_llm_call", on_pre_llm_call)

    if hasattr(ctx, "register_skill") and _SKILL_MD.is_file():
        ctx.register_skill(
            name="writing-studio",
            path=_SKILL_MD,
            description=(
                "Live co-writing inside Hermes Desktop's Writing Studio with AIP/0.1 "
                "provenance and handoff notes between agents."
            ),
        )


__all__ = ["register"]
