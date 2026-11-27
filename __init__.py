"""Hermes Writing Studio directory-plugin entrypoint.

Writing Studio serves its REST and WebSocket endpoints through
``dashboard/plugin_api.py`` and its Desktop UI bundle through ``dist/plugin.js``.
Hermes CLI / gateway directory-plugin discovery requires a top-level
``__init__.py`` exposing ``register(ctx)``.
"""

from __future__ import annotations

from typing import Any


def register(ctx: Any) -> None:
    """Register directory-plugin hooks/tools with Hermes (none required)."""
    _ = ctx
