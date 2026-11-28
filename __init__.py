"""Hermes Writing Studio directory-plugin entrypoint.

Registers:
- Cross-profile agent tools (`writing_studio_*`) backed by shared SQLite WAL storage
  and `DocumentAuthority` (`AIP/0.1` provenance + scoped boundary enforcement).
- The `pre_llm_call` live handoff hook so any active agent immediately sees the
  open Writing Studio draft, selection, dictated ideas, and cross-agent notes.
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
                "provenance and seamless cross-agent handoff notes."
            ),
        )


__all__ = ["register"]
