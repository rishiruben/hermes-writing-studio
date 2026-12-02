"""Agent bridge for Hermes Writing Studio.

Exposes the agent tools (`writing_studio_*`) and the `pre_llm_call` context-injection
hook so the active Hermes agent can inspect and co-write inside the live Writing Studio
canvas while preserving human edits and enforcing AIP/0.1 provenance. Data is per
profile; handoff context crosses profiles only when the `shared_profiles` setting is on.
"""

from __future__ import annotations

import json
import os
import re
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Optional

try:
    from .authority import DocumentAuthority, ScopedBridge, extract_outline, provenance_stats
    from .storage import StudioStorage, is_cross_profile_sharing_enabled, resolve_studio_db_path
except ImportError:  # pragma: no cover - direct sibling import fallback
    from authority import DocumentAuthority, ScopedBridge, extract_outline, provenance_stats
    from storage import StudioStorage, is_cross_profile_sharing_enabled, resolve_studio_db_path

_POLICY_PATH = Path(__file__).resolve().parent.parent / "policy" / "boundary-policy.json"
_MAX_CONTEXT_CHARS = 2400


def _active_hermes_home() -> Optional[Path]:
    """The ACTIVE profile's home, resolved on every call.

    Inside Hermes this is ``hermes_constants.get_hermes_home()``: one gateway process serves every
    profile, and ``HERMES_HOME`` / ``HERMES_PROFILE`` in ``os.environ`` hold the launch profile's
    values, so the environment is never consulted there. Standalone (tests, CLI) only, fall back to
    ``HERMES_HOME``.
    """
    try:
        from hermes_constants import get_hermes_home  # type: ignore
    except ImportError:
        raw = (os.environ.get("HERMES_HOME") or "").strip()
        return Path(raw).expanduser() if raw else None
    return Path(get_hermes_home())


def active_agent_name() -> str:
    """The active Hermes profile name, for attribution and the focus check.

    The ``profiles/<name>`` segment of the active profile's home, else ``"default"``.
    """
    home = _active_hermes_home()
    if home is not None and home.parent.name == "profiles" and home.name:
        return home.name
    return "default"


@contextmanager
def _open_runtime() -> Iterator[tuple[StudioStorage, DocumentAuthority, ScopedBridge]]:
    storage = StudioStorage(resolve_studio_db_path())
    try:
        authority = DocumentAuthority(storage)
        bridge = ScopedBridge(storage, authority, _POLICY_PATH)
        yield storage, authority, bridge
    finally:
        storage.close()


def _resolve_target_doc_id(storage: StudioStorage, requested_doc_id: Optional[str]) -> Optional[str]:
    clean = (requested_doc_id or "").strip()
    if clean:
        return clean
    focus = storage.get_focus(max_age_seconds=300.0)
    if focus and focus.get("doc_id"):
        return str(focus["doc_id"])
    docs = storage.list_documents()
    if docs:
        return str(docs[0]["id"])
    return None


def _clip(text: str, max_len: int) -> str:
    clean = re.sub(r"\s+", " ", (text or "").strip())
    if len(clean) <= max_len:
        return clean
    return clean[: max(0, max_len - 3)].rstrip() + "..."


def build_pre_llm_context(**_kwargs: Any) -> Optional[dict[str, str]]:
    """Inject live Writing Studio canvas & cross-agent handoff state on each turn.

    Returns ``None`` whenever Writing Studio has not sent a focus heartbeat
    within the last 90 seconds so unrelated chats incur zero prompt overhead.
    """
    try:
        with _open_runtime() as (storage, authority, _bridge):
            focus = storage.get_focus(max_age_seconds=90.0)
            if not focus or not focus.get("doc_id"):
                return None

            agent_name = active_agent_name()
            focus_profile = str(focus.get("active_profile") or "").strip()
            if not is_cross_profile_sharing_enabled():
                if focus_profile and focus_profile != agent_name:
                    return None

            doc_id = str(focus["doc_id"])
            row, doc_node = authority.get_or_create_document(
                doc_id, str(focus.get("title") or "Untitled Essay")
            )
            stats = provenance_stats(doc_node)
            outline = extract_outline(doc_node)
            dictations = storage.get_dictation_texts(doc_id)[-4:]
            handoff_notes = storage.get_handoff_notes(doc_id, limit=6)
            pending = storage.get_pending_approvals(doc_id)
            audits = storage.get_audit_entries(doc_id, limit=5)
            pasted_part = f", {stats.get('pastedWords', 0)} pasted ({stats.get('pastedPercent', 0)}%)" if stats.get("pastedWords") else ""
            lines: list[str] = [
                "<writing_studio_live_context>",
                f"Active user workspace: Writing Studio ({focus.get('mode') or 'pane'} view) | Current agent profile: {agent_name}",
                f"Active document: id={doc_id!r} title={row['title']!r} | {stats['words']} words ({stats['humanWords']} human, {stats['aiWords']} AI {stats['aiPercent']}%{pasted_part})",
            ]

            if pending:
                lines.append(f"Pending user approvals: {len(pending)} queued (>800-char edits awaiting Accept/Reject in Writing Studio).")

            if outline:
                headings = " | ".join(
                    f"H{item.get('level', 1)} {_clip(str(item.get('text') or 'Untitled'), 48)}"
                    for item in outline[:8]
                )
                lines.append(f"Outline: {headings}")

            selection = _clip(str(focus.get("selection_text") or ""), 400)
            if selection:
                lines.append(f'Selected passage in editor: "{selection}"')

            if dictations:
                lines.append("Recent human-dictated ideas (keep faithful & human-origin):")
                for item in dictations:
                    lines.append(f'- "{_clip(item, 180)}"')

            if handoff_notes:
                lines.append("Shared cross-agent handoff notes:")
                for n in handoff_notes:
                    lines.append(f"- [{n.get('author', 'user')} | {n.get('kind', 'handoff')}] {_clip(str(n.get('note') or ''), 200)}")

            recent_actions = [
                a for a in audits if a.get("action") in ("doc.insert", "doc.replace", "doc.edit", "doc.dictation", "doc.version")
            ][:4]
            if recent_actions:
                summary = "; ".join(
                    f"{a.get('actor', '?')}:{a.get('action', '')}({a.get('status', '')})"
                    for a in recent_actions
                )
                lines.append(f"Recent document activity: {summary}")

            lines.append(
                "Tools: use `writing_studio_read` before editing to get exact block IDs & prose; "
                "`writing_studio_insert` / `writing_studio_replace` to edit safely under AIP/0.1; "
                "and `writing_studio_add_handoff_note` after major edits so any next agent you switch to has continuity "
                '(if tools are deferred in Tier-1, discover them with `tool_search` for `"writing_studio"`). '
                "Do NOT use computer_use/screenshots to read Writing Studio."
            )
            lines.append("</writing_studio_live_context>")

            rendered = "\n".join(lines)
            if len(rendered) > _MAX_CONTEXT_CHARS:
                closing = "\n</writing_studio_live_context>"
                rendered = rendered[: _MAX_CONTEXT_CHARS - len(closing) - 3].rstrip() + "..." + closing
            return {"context": rendered}
    except Exception:
        return None


def on_pre_llm_call(**kwargs: Any) -> Optional[dict[str, str]]:
    return build_pre_llm_context(**kwargs)


# --- Tool Handlers ---


def _json_ok(payload: dict[str, Any]) -> str:
    return json.dumps({"ok": True, **payload}, ensure_ascii=False)


def _json_err(message: str, **extra: Any) -> str:
    return json.dumps({"ok": False, "error": message, **extra}, ensure_ascii=False)


def handle_get_active(args: dict[str, Any], **_kw: Any) -> str:
    _ = args
    with _open_runtime() as (storage, authority, _bridge):
        focus = storage.get_focus(max_age_seconds=300.0)
        doc_id = _resolve_target_doc_id(storage, None)
        if not doc_id:
            return _json_ok({"focus": focus, "activeDocument": None})
        row, doc_node = authority.get_or_create_document(
            doc_id, str((focus or {}).get("title") or "Untitled Essay")
        )
        return _json_ok(
            {
                "focus": focus,
                "activeDocument": {
                    "id": row["id"],
                    "title": row["title"],
                    "updated_at": row["updated_at"],
                    "stats": provenance_stats(doc_node),
                    "outline": extract_outline(doc_node),
                    "pendingApprovalsCount": len(storage.get_pending_approvals(doc_id)),
                    "dictationCount": len(storage.get_dictation_texts(doc_id)),
                    "handoffNotes": storage.get_handoff_notes(doc_id, limit=8),
                },
            }
        )


def handle_list_documents(args: dict[str, Any], **_kw: Any) -> str:
    _ = args
    with _open_runtime() as (storage, authority, _bridge):
        focus = storage.get_focus(max_age_seconds=300.0)
        active_id = focus.get("doc_id") if focus else None
        rows = storage.list_documents()
        if not rows:
            authority.get_or_create_document("doc_default", "Untitled Essay")
            rows = storage.list_documents()
        docs = []
        for row in rows:
            try:
                node = json.loads(row["content"])
                stats = provenance_stats(node)
            except Exception:
                stats = {"words": 0, "aiWords": 0, "humanWords": 0, "chars": 0, "aiChars": 0, "aiPercent": 0}
            docs.append(
                {
                    "id": row["id"],
                    "title": row["title"],
                    "updated_at": row["updated_at"],
                    "is_active": row["id"] == active_id,
                    "stats": stats,
                }
            )
        return _json_ok({"activeDocId": active_id, "documents": docs})


def handle_read(args: dict[str, Any], **_kw: Any) -> str:
    with _open_runtime() as (storage, authority, bridge):
        doc_id = _resolve_target_doc_id(storage, args.get("doc_id"))
        if not doc_id:
            return _json_err("No active document found in Writing Studio.")
        authority.get_or_create_document(doc_id)
        res = bridge.execute_action("doc.read", {"docId": doc_id}, active_agent_name())
        if not res.get("ok"):
            return _json_err(str(res.get("error") or "Unable to read document"))
        data = dict(res.get("data") or {})
        data["dictatedIdeas"] = storage.get_dictation_texts(doc_id)[-10:]
        data["handoffNotes"] = storage.get_handoff_notes(doc_id, limit=10)
        data["pendingApprovals"] = storage.get_pending_approvals(doc_id)
        focus = storage.get_focus(max_age_seconds=300.0)
        if focus and focus.get("doc_id") == doc_id and focus.get("selection_text"):
            data["selectedText"] = focus["selection_text"]
        return _json_ok(data)


def _compact_write_response(
    res: dict[str, Any],
    *,
    target_block_id: Optional[str] = None,
    extra: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Return a token-lean write response without echoing the full TipTap document."""
    doc = res.get("document") if isinstance(res.get("document"), dict) else {}
    payload: dict[str, Any] = {
        "ok": bool(res.get("ok")),
        "docId": doc.get("id") or res.get("docId"),
        "title": doc.get("title"),
        "stats": res.get("stats") or doc.get("stats"),
    }
    if target_block_id:
        payload["targetBlockId"] = target_block_id
    for key in (
        "actionId",
        "pendingApproval",
        "approvalId",
        "preserved",
        "blocked",
        "restoredAiMarks",
        "error",
    ):
        if key in res and res[key] is not None:
            payload[key] = res[key]
    if extra:
        payload.update(extra)
    return payload


def _execute_write_action(action: str, args: dict[str, Any]) -> str:
    text = str(args.get("text") or "").strip()
    if not text:
        return _json_err("text is required")
    target_block_id = (args.get("target_block_id") or args.get("targetBlockId") or "").strip() or None
    if action == "doc.replace" and not target_block_id:
        return _json_err("target_block_id is required for writing_studio_replace (call writing_studio_read first)")

    agent = active_agent_name()
    with _open_runtime() as (storage, authority, bridge):
        doc_id = _resolve_target_doc_id(storage, args.get("doc_id"))
        if not doc_id:
            return _json_err("No active document found in Writing Studio.")
        authority.get_or_create_document(doc_id)
        params: dict[str, Any] = {"docId": doc_id, "text": text}
        if target_block_id:
            params["targetBlockId"] = target_block_id

        res = bridge.execute_action(action, params, agent)
        handoff_note = str(args.get("handoff_note") or "").strip()
        if res.get("ok") and handoff_note:
            storage.add_handoff_note(doc_id, agent, handoff_note, kind="handoff")
        return json.dumps(
            _compact_write_response(res, target_block_id=target_block_id),
            ensure_ascii=False,
        )


def handle_insert(args: dict[str, Any], **_kw: Any) -> str:
    return _execute_write_action("doc.insert", args)


def handle_replace(args: dict[str, Any], **_kw: Any) -> str:
    edits = args.get("edits")
    if isinstance(edits, list) and len(edits) > 0:
        agent = active_agent_name()
        with _open_runtime() as (storage, authority, bridge):
            doc_id = _resolve_target_doc_id(storage, args.get("doc_id"))
            if not doc_id:
                return _json_err("No active document found in Writing Studio.")
            authority.get_or_create_document(doc_id)

            results: list[dict[str, Any]] = []
            last_stats: Any = None
            all_ok = True
            for idx, item in enumerate(edits):
                if not isinstance(item, dict):
                    all_ok = False
                    results.append({"index": idx, "ok": False, "error": "edit item must be an object"})
                    continue
                bid = str(item.get("target_block_id") or item.get("targetBlockId") or "").strip()
                txt = str(item.get("text") or "").strip()
                if not bid or not txt:
                    all_ok = False
                    results.append(
                        {"index": idx, "targetBlockId": bid or None, "ok": False, "error": "target_block_id and text are required"}
                    )
                    continue
                res = bridge.execute_action("doc.replace", {"docId": doc_id, "targetBlockId": bid, "text": txt}, agent)
                if not res.get("ok"):
                    all_ok = False
                if res.get("stats") is not None:
                    last_stats = res["stats"]
                elif isinstance(res.get("document"), dict) and res["document"].get("stats") is not None:
                    last_stats = res["document"]["stats"]
                entry: dict[str, Any] = {"targetBlockId": bid, "ok": bool(res.get("ok"))}
                for k in ("actionId", "pendingApproval", "approvalId", "error"):
                    if res.get(k) is not None:
                        entry[k] = res[k]
                results.append(entry)

            handoff_note = str(args.get("handoff_note") or "").strip()
            if results and any(r.get("ok") for r in results) and handoff_note:
                storage.add_handoff_note(doc_id, agent, handoff_note, kind="handoff")

            return json.dumps(
                {
                    "ok": all_ok,
                    "docId": doc_id,
                    "appliedCount": sum(1 for r in results if r.get("ok")),
                    "totalCount": len(results),
                    "stats": last_stats,
                    "results": results,
                },
                ensure_ascii=False,
            )

    return _execute_write_action("doc.replace", args)


def handle_create_document(args: dict[str, Any], **_kw: Any) -> str:
    title = str(args.get("title") or "Untitled Draft").strip() or "Untitled Draft"
    doc_id = str(args.get("doc_id") or "").strip() or None
    focus = bool(args.get("focus", True))
    agent = active_agent_name()
    with _open_runtime() as (storage, authority, _bridge):
        if not doc_id:
            import uuid

            doc_id = f"doc_{uuid.uuid4().hex[:8]}"
        row, doc_node = authority.get_or_create_document(doc_id, title)
        storage.append_audit_log("doc.create", agent, doc_id, "allowed", {"title": row["title"]})
        if focus:
            storage.set_focus(doc_id, row["title"], mode="pane", active_profile=agent)
        brief = str(args.get("brief") or "").strip()
        if brief:
            storage.add_handoff_note(doc_id, agent, brief, kind="brief")
        return _json_ok(
            {
                "document": {
                    "id": row["id"],
                    "title": row["title"],
                    "updated_at": row["updated_at"],
                    "stats": provenance_stats(doc_node),
                }
            }
        )


def handle_add_handoff_note(args: dict[str, Any], **_kw: Any) -> str:
    note = str(args.get("note") or "").strip()
    if not note:
        return _json_err("note is required")
    kind = str(args.get("kind") or "handoff").strip().lower()
    if kind not in ("brief", "handoff", "decision"):
        kind = "handoff"
    agent = active_agent_name()
    with _open_runtime() as (storage, authority, _bridge):
        doc_id = _resolve_target_doc_id(storage, args.get("doc_id"))
        if not doc_id:
            return _json_err("No active document found in Writing Studio.")
        authority.get_or_create_document(doc_id)
        entry = storage.add_handoff_note(doc_id, agent, note, kind=kind)
        storage.append_audit_log("doc.handoff", agent, doc_id, "allowed", {"kind": kind, "noteId": entry["id"]})
        return _json_ok({"entry": entry})


# --- Tool Specifications ---

TOOL_SPECS: list[tuple[str, str, dict[str, Any], Any, str]] = [
    (
        "writing_studio_get_active",
        "Inspect the currently open document, selection, outline, and cross-agent handoff notes in Hermes Desktop's Writing Studio.",
        {
            "name": "writing_studio_get_active",
            "description": "Get metadata, outline, active text selection, stats, and shared handoff notes for the currently open Writing Studio draft.",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
        handle_get_active,
        "\u270d\ufe0f",
    ),
    (
        "writing_studio_list_documents",
        "List the drafts in this profile's Writing Studio workspace (shared across profiles only when the shared_profiles setting is on).",
        {
            "name": "writing_studio_list_documents",
            "description": "List all Writing Studio documents and mark which document is currently open on screen.",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
        handle_list_documents,
        "\U0001f4da",
    ),
    (
        "writing_studio_read",
        "Read the full structured blocks (with block IDs for targeted edits), dictated human ideas, and handoff notes of a Writing Studio document.",
        {
            "name": "writing_studio_read",
            "description": "Read full blocks, block IDs, human dictated corpus, and handoff notes for a document (defaults to the active open draft).",
            "parameters": {
                "type": "object",
                "properties": {
                    "doc_id": {
                        "type": "string",
                        "description": "Optional document ID. Omit to read the active Writing Studio document.",
                    }
                },
                "required": [],
            },
        },
        handle_read,
        "\U0001f4d6",
    ),
    (
        "writing_studio_insert",
        "Insert new prose or polish dictated notes into Writing Studio with non-overridable AIP/0.1 AI provenance attribution.",
        {
            "name": "writing_studio_insert",
            "description": "Insert text into the Writing Studio document (appends at end, or inserts after target_block_id) with AIP/0.1 provenance classification.",
            "parameters": {
                "type": "object",
                "properties": {
                    "text": {"type": "string", "description": "The prose or revision to insert."},
                    "doc_id": {"type": "string", "description": "Optional document ID (defaults to active draft)."},
                    "target_block_id": {
                        "type": "string",
                        "description": "Optional block ID (e.g. 'blk_...') after which to insert. Omit to append to the end.",
                    },
                    "handoff_note": {
                        "type": "string",
                        "description": "Optional concise handoff note summarizing what was changed for future agents.",
                    },
                },
                "required": ["text"],
            },
        },
        handle_insert,
        "\u270f\ufe0f",
    ),
    (
        "writing_studio_replace",
        "Replace or reframe one or more blocks in Writing Studio (including user-typed/dictated blocks) while preserving human attribution on reframed ideas and gating replacements >800 chars.",
        {
            "name": "writing_studio_replace",
            "description": "Replace or reframe existing block(s) in Writing Studio. Pass `edits: [{target_block_id, text}, ...]` to update multiple blocks in one fast call, or `target_block_id` + `text` for a single block. Keeps human attribution when core concepts match the user's dictated/typed ideas, stamps net-new prose with AIP/0.1, and queues replacements >800 chars for approval.",
            "parameters": {
                "type": "object",
                "properties": {
                    "target_block_id": {
                        "type": "string",
                        "description": "Exact block ID from writing_studio_read to replace (for single-block edits).",
                    },
                    "text": {"type": "string", "description": "Replacement text for the block (for single-block edits)."},
                    "edits": {
                        "type": "array",
                        "description": "Batch of `{target_block_id, text}` replacements to apply in a single call.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "target_block_id": {"type": "string"},
                                "text": {"type": "string"},
                            },
                            "required": ["target_block_id", "text"],
                        },
                    },
                    "doc_id": {"type": "string", "description": "Optional document ID (defaults to active draft)."},
                    "handoff_note": {
                        "type": "string",
                        "description": "Optional concise handoff note summarizing the replacement for future agents.",
                    },
                },
                "required": [],
            },
        },
        handle_replace,
        "\U0001f501",
    ),
    (
        "writing_studio_create_document",
        "Create a new draft in the shared Writing Studio workspace and optionally focus it on screen.",
        {
            "name": "writing_studio_create_document",
            "description": "Create a new Writing Studio document and optionally record an initial shared editorial brief.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "Title of the new draft."},
                    "doc_id": {"type": "string", "description": "Optional explicit document ID."},
                    "brief": {"type": "string", "description": "Optional editorial brief shared across all agents."},
                    "focus": {"type": "boolean", "description": "Whether to focus this new document (default true)."},
                },
                "required": ["title"],
            },
        },
        handle_create_document,
        "\U0001f4dd",
    ),
    (
        "writing_studio_add_handoff_note",
        "Record a shared editorial brief, decision, or handoff note on the document so any agent switched to later has full continuity.",
        {
            "name": "writing_studio_add_handoff_note",
            "description": "Append a shared editorial brief, decision, or handoff note attached to the Writing Studio document.",
            "parameters": {
                "type": "object",
                "properties": {
                    "note": {"type": "string", "description": "Concise editorial brief, decision, or handoff note."},
                    "kind": {
                        "type": "string",
                        "enum": ["brief", "handoff", "decision"],
                        "description": "Note category (default 'handoff').",
                    },
                    "doc_id": {"type": "string", "description": "Optional document ID (defaults to active draft)."},
                },
                "required": ["note"],
            },
        },
        handle_add_handoff_note,
        "\U0001f4cc",
    ),
]
