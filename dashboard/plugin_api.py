"""Writing Studio dashboard plugin API — mounted at /api/plugins/writing-studio/."""

from __future__ import annotations

import asyncio
import base64
import binascii
import hmac
import importlib.util
import json
import os
import sys
import threading
import types
import uuid
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

_HERE = Path(__file__).resolve().parent
_PKG_NAME = "writing_studio_backend"
_INIT_LOCK = threading.RLock()

with _INIT_LOCK:
    _pkg = sys.modules.get(_PKG_NAME)
    if _pkg is None:
        _pkg = types.ModuleType(_PKG_NAME)
        _pkg.__path__ = [str(_HERE)]
        _pkg.__package__ = _PKG_NAME
        _pkg._load_lock = threading.RLock()  # type: ignore[attr-defined]
        _pkg = sys.modules.setdefault(_PKG_NAME, _pkg)
    _LOAD_LOCK: threading.RLock = getattr(_pkg, "_load_lock", _INIT_LOCK)


def _load_sibling(module_name: str):
    qualified = f"{_PKG_NAME}.{module_name}"
    with _LOAD_LOCK:
        existing = sys.modules.get(qualified)
        if existing is not None and getattr(existing, "__ws_loaded__", False):
            return existing
        path = _HERE / f"{module_name}.py"
        spec = importlib.util.spec_from_file_location(qualified, path)
        if spec is None or spec.loader is None:
            raise ImportError(f"Cannot load sibling module {path}")
        mod = importlib.util.module_from_spec(spec)
        mod.__package__ = _PKG_NAME
        sys.modules[qualified] = mod
        try:
            spec.loader.exec_module(mod)
        except Exception:
            sys.modules.pop(qualified, None)
            raise
        setattr(mod, "__ws_loaded__", True)
        return mod


with _LOAD_LOCK:
    _storage_mod = _load_sibling("storage")
    _aip_mod = _load_sibling("aip_classifier")
    _authority_mod = _load_sibling("authority")
    _exporter_mod = _load_sibling("exporter")

StudioStorage = _storage_mod.StudioStorage
DocumentAuthority = _authority_mod.DocumentAuthority
ScopedBridge = _authority_mod.ScopedBridge
extract_outline = _authority_mod.extract_outline
provenance_stats = _authority_mod.provenance_stats
export_markdown = _exporter_mod.export_markdown
export_html = _exporter_mod.export_html
export_docx = _exporter_mod.export_docx

router = APIRouter()

_MAX_AUDIO_BYTES = 25 * 1024 * 1024

_STORES: dict[str, tuple[Any, Any, Any]] = {}
_WS_CLIENTS: set[WebSocket] = set()


def _resolve_hermes_home() -> Path:
    try:
        from hermes_constants import get_hermes_home

        return Path(get_hermes_home())
    except Exception:
        return Path.home() / ".hermes"


def _db_path() -> Path:
    return _storage_mod.resolve_studio_db_path()


def _runtime():
    path = _db_path()
    key = str(path)
    if key not in _STORES:
        storage = StudioStorage(key)
        authority = DocumentAuthority(storage)
        bridge = ScopedBridge(storage, authority, _HERE.parent / "policy" / "boundary-policy.json")
        _STORES[key] = (storage, authority, bridge)
    return _STORES[key]


def _broadcast_event(event: dict[str, Any]) -> None:
    if not _WS_CLIENTS:
        return
    payload = json.dumps(event)
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    for ws in list(_WS_CLIENTS):
        async def _send(target: WebSocket = ws) -> None:
            try:
                await target.send_text(payload)
            except Exception:
                _WS_CLIENTS.discard(target)

        loop.create_task(_send())


def _ws_upgrade_authorized(ws: WebSocket) -> bool:
    """Validate same-origin/loopback and optional app-level bearer token for WS upgrades."""
    origin = (ws.headers.get("origin") or "").strip()
    if origin:
        try:
            origin_host = (urlparse(origin).hostname or "").strip().lower()
        except ValueError:
            return False
        req_host = (ws.headers.get("host") or "").split(":")[0].strip().lower()
        loopback = {"localhost", "127.0.0.1", "::1"}
        if origin_host and origin_host != req_host and origin_host not in loopback:
            return False

    app = ws.scope.get("app")
    app_state = getattr(app, "state", None)
    if app_state is not None and getattr(app_state, "auth_required", False):
        expected = str(getattr(app_state, "access_token", "") or "").strip()
        if expected:
            auth_hdr = (ws.headers.get("authorization") or "").strip()
            bearer = auth_hdr[7:].strip() if auth_hdr.lower().startswith("bearer ") else ""
            token = bearer or (ws.query_params.get("token") or "").strip()
            if not token or not hmac.compare_digest(token, expected):
                return False
    return True


# --- Request models ---


class CreateDocumentBody(BaseModel):
    id: Optional[str] = None
    title: str = "Untitled Document"


class UpdateDocumentBody(BaseModel):
    title: str = "Untitled Document"
    content: dict[str, Any]


class DictationBody(BaseModel):
    transcript: str
    source: str = "editor"


class ActionBody(BaseModel):
    action: str
    params: dict[str, Any] = Field(default_factory=dict)
    agentName: str = "hermes"
    userMessages: list[str] = Field(default_factory=list)


class ApprovalResolveBody(BaseModel):
    status: str  # 'approved' | 'rejected'


class CreateVersionBody(BaseModel):
    comment: Optional[str] = None


class ExportBody(BaseModel):
    format: str = "markdown"
    outputPath: Optional[str] = None


class TranscribeBody(BaseModel):
    data_url: str
    mime_type: Optional[str] = None


class FocusBody(BaseModel):
    docId: str
    title: str = ""
    mode: str = "pane"
    selectionText: str = ""
    activeProfile: str = ""


class HandoffNoteBody(BaseModel):
    note: str
    kind: str = "handoff"
    author: str = "user"


# --- Routes ---


@router.get("/health")
def get_health():
    return {"ok": True, "standard": "AIP/0.1", "version": "0.1.0"}


@router.get("/focus")
def get_focus():
    storage, _, _ = _runtime()
    return {"focus": storage.get_focus(max_age_seconds=90.0)}


@router.post("/focus")
def set_focus(payload: FocusBody):
    doc_id = (payload.docId or "").strip()
    if not doc_id:
        raise HTTPException(status_code=400, detail="docId is required")
    storage, _, _ = _runtime()
    focus = storage.set_focus(
        doc_id=doc_id,
        title=payload.title,
        mode=payload.mode,
        selection_text=payload.selectionText,
        active_profile=payload.activeProfile,
    )
    return {"ok": True, "focus": focus}


@router.delete("/focus")
def clear_focus():
    storage, _, _ = _runtime()
    storage.clear_focus()
    return {"ok": True}


@router.get("/context")
def get_hermes_context():
    """Return read-only persona (SOUL.md) & memory index from the active HERMES_HOME."""
    home = _resolve_hermes_home()
    soul_path = home / "SOUL.md"
    soul_preview = ""
    has_soul = False
    if soul_path.is_file():
        has_soul = True
        try:
            soul_preview = soul_path.read_text(encoding="utf-8", errors="replace")[:1200]
        except OSError:
            soul_preview = ""

    memories_dir = home / "memories"
    memory_files: list[dict[str, Any]] = []
    if memories_dir.is_dir():
        for entry in sorted(memories_dir.iterdir(), key=lambda p: p.name):
            if entry.is_file() and not entry.name.startswith("."):
                try:
                    memory_files.append({"name": entry.name, "bytes": entry.stat().st_size})
                except OSError:
                    continue

    _, _, bridge = _runtime()
    return {
        "hermesHome": str(home),
        "soul": {"present": has_soul, "preview": soul_preview},
        "memories": {"count": len(memory_files), "files": memory_files[:25]},
        "policy": {
            "standard": bridge.policy["enforcement"]["provenance"]["standard"],
            "replaceLargeThresholdChars": bridge.policy["enforcement"]["replace_large_threshold_chars"],
            "preserveUserEdits": bridge.policy["boundary_policy"]["must_adhere"]["preserve_user_edits"],
        },
    }


@router.get("/documents")
def list_documents():
    storage, authority, _ = _runtime()
    rows = storage.list_documents()
    if not rows:
        authority.get_or_create_document("doc_default", "Untitled Essay")
        rows = storage.list_documents()
    out = []
    for row in rows:
        try:
            doc = json.loads(row["content"])
            stats = provenance_stats(doc)
        except Exception:
            stats = {"words": 0, "aiWords": 0, "humanWords": 0, "chars": 0, "aiChars": 0, "aiPercent": 0}
        out.append(
            {
                "id": row["id"],
                "title": row["title"],
                "updated_at": row["updated_at"],
                "created_at": row["created_at"],
                "stats": stats,
            }
        )
    return {"documents": out}


@router.post("/documents")
def create_document(payload: CreateDocumentBody):
    _, authority, _ = _runtime()
    doc_id = (payload.id or "").strip() or f"doc_{uuid.uuid4().hex[:8]}"
    title = (payload.title or "Untitled Document").strip() or "Untitled Document"
    row, doc_node = authority.get_or_create_document(doc_id, title)
    return {
        "document": {
            "id": row["id"],
            "title": row["title"],
            "content": doc_node,
            "stats": provenance_stats(doc_node),
            "outline": extract_outline(doc_node),
            "updated_at": row["updated_at"],
        }
    }


@router.get("/documents/{doc_id}")
def get_document(doc_id: str):
    storage, authority, _ = _runtime()
    row, doc_node = authority.get_or_create_document(doc_id)
    return {
        "document": {
            "id": row["id"],
            "title": row["title"],
            "content": doc_node,
            "updated_at": row["updated_at"],
            "created_at": row["created_at"],
            "userEditedBlocks": json.loads(row.get("user_edited_block_ids") or "[]"),
        },
        "stats": provenance_stats(doc_node),
        "outline": extract_outline(doc_node),
        "pendingApprovals": storage.get_pending_approvals(doc_id),
        "dictationCount": len(storage.get_dictation_texts(doc_id)),
        "handoffNotes": storage.get_handoff_notes(doc_id, limit=12),
    }


@router.put("/documents/{doc_id}")
def update_document(doc_id: str, payload: UpdateDocumentBody):
    storage, authority, bridge = _runtime()
    prov = bridge.policy["enforcement"]["provenance"]
    res = authority.apply_user_update(
        doc_id,
        payload.title,
        payload.content,
        float(prov.get("laundering_similarity", 0.85)),
        int(prov.get("laundering_min_chars", 24)),
    )
    _broadcast_event({"type": "doc_updated", "docId": doc_id})
    return {
        "document": {
            "id": res["docRow"]["id"],
            "title": res["docRow"]["title"],
            "content": res["docNode"],
            "updated_at": res["docRow"]["updated_at"],
            "userEditedBlocks": json.loads(res["docRow"].get("user_edited_block_ids") or "[]"),
        },
        "stats": provenance_stats(res["docNode"]),
        "outline": extract_outline(res["docNode"]),
        "restoredAiMarks": res["restoredAiMarks"],
        "userEditedBlocks": res["userEditedBlocks"],
        "pendingApprovals": storage.get_pending_approvals(doc_id),
    }


@router.delete("/documents/{doc_id}")
def delete_document(doc_id: str):
    storage, _, _ = _runtime()
    deleted = storage.delete_document(doc_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Document {doc_id!r} not found")
    storage.append_audit_log("doc.delete", "user", doc_id, "allowed", {"docId": doc_id})
    return {"ok": True, "id": doc_id}


@router.post("/documents/{doc_id}/dictation")
def record_dictation(doc_id: str, payload: DictationBody):
    transcript = payload.transcript.strip()
    if not transcript:
        raise HTTPException(status_code=400, detail="transcript is required")
    storage, authority, _ = _runtime()
    authority.get_or_create_document(doc_id)
    entry = storage.add_dictation(doc_id, transcript, payload.source)
    storage.append_audit_log(
        "doc.dictation",
        "user",
        doc_id,
        "allowed",
        {"chars": len(transcript), "source": payload.source},
    )
    _broadcast_event({"type": "dictation_recorded", "docId": doc_id})
    return {"ok": True, "entry": entry, "dictationCount": len(storage.get_dictation_texts(doc_id))}


@router.post("/documents/{doc_id}/actions")
def execute_agent_action(doc_id: str, payload: ActionBody):
    _, _, bridge = _runtime()
    params = {**payload.params, "docId": doc_id}
    result = bridge.execute_action(payload.action, params, payload.agentName, payload.userMessages)
    if result.get("ok"):
        _broadcast_event({"type": "doc_updated", "docId": doc_id, "action": payload.action})
    elif result.get("requires_approval"):
        _broadcast_event({"type": "approval_updated", "docId": doc_id, "approvalId": result.get("approvalId")})
    return result


@router.get("/documents/{doc_id}/handoff")
def list_handoff_notes(doc_id: str):
    storage, _, _ = _runtime()
    return {"notes": storage.get_handoff_notes(doc_id, limit=20)}


@router.post("/documents/{doc_id}/handoff")
def create_handoff_note(doc_id: str, payload: HandoffNoteBody):
    note = (payload.note or "").strip()
    if not note:
        raise HTTPException(status_code=400, detail="note is required")
    kind = payload.kind.strip().lower()
    if kind not in ("brief", "handoff", "decision"):
        kind = "handoff"
    author = (payload.author or "user").strip() or "user"
    storage, authority, _ = _runtime()
    authority.get_or_create_document(doc_id)
    entry = storage.add_handoff_note(doc_id, author=author, note=note, kind=kind)
    storage.append_audit_log("doc.handoff", author, doc_id, "allowed", {"kind": kind, "noteId": entry["id"]})
    _broadcast_event({"type": "handoff_updated", "docId": doc_id})
    return {"ok": True, "entry": entry}


@router.get("/documents/{doc_id}/approvals")
def list_approvals(doc_id: str):
    storage, _, _ = _runtime()
    return {"approvals": storage.get_pending_approvals(doc_id)}


@router.post("/approvals/{approval_id}/resolve")
def resolve_approval(approval_id: str, payload: ApprovalResolveBody):
    if payload.status not in ("approved", "rejected"):
        raise HTTPException(status_code=400, detail="status must be 'approved' or 'rejected'")
    storage, _, bridge = _runtime()
    existing = storage.get_approval(approval_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Approval not found")
    if existing["status"] != "pending":
        raise HTTPException(status_code=409, detail=f"Approval already {existing['status']}")

    resolved = storage.resolve_approval(approval_id, payload.status)
    doc_id = existing["doc_id"]
    storage.append_audit_log(
        existing["action"],
        "user",
        doc_id,
        payload.status,
        {"approvalId": approval_id, "description": existing["description"]},
    )

    execution_result = None
    if payload.status == "approved":
        stored_payload = json.loads(existing["payload_json"])
        params = {**stored_payload.get("params", {}), "docId": doc_id, "approvedByToken": True}
        execution_result = bridge.execute_action(
            existing["action"],
            params,
            stored_payload.get("agentName", "hermes"),
        )
        _broadcast_event({"type": "doc_updated", "docId": doc_id, "approvalId": approval_id})
    else:
        _broadcast_event({"type": "approval_updated", "docId": doc_id, "approvalId": approval_id})

    return {"ok": True, "approval": resolved, "result": execution_result}


@router.get("/documents/{doc_id}/versions")
def list_versions(doc_id: str):
    storage, _, _ = _runtime()
    return {"versions": storage.get_versions(doc_id)}


@router.post("/documents/{doc_id}/versions")
def create_version(doc_id: str, payload: CreateVersionBody):
    storage, authority, _ = _runtime()
    row, _ = authority.get_or_create_document(doc_id)
    versions = storage.get_versions(doc_id)
    ver = storage.create_version(
        doc_id,
        len(versions) + 1,
        row["content"],
        "user",
        payload.comment or "Manual snapshot",
    )
    storage.append_audit_log("doc.version", "user", doc_id, "allowed", {"version": ver["version"]})
    return {"ok": True, "version": ver}


@router.post("/documents/{doc_id}/versions/{version_id}/restore")
def restore_version(doc_id: str, version_id: str):
    storage, authority, _ = _runtime()
    ver = storage.get_version(version_id)
    if not ver or ver["doc_id"] != doc_id:
        raise HTTPException(status_code=404, detail="Version not found")
    row, _ = authority.get_or_create_document(doc_id)
    content = json.loads(ver["content"])
    res = authority.apply_user_update(doc_id, row["title"], content)
    storage.append_audit_log("doc.restore", "user", doc_id, "allowed", {"versionId": version_id, "version": ver["version"]})
    _broadcast_event({"type": "doc_updated", "docId": doc_id})
    return {
        "ok": True,
        "document": {
            "id": res["docRow"]["id"],
            "title": res["docRow"]["title"],
            "content": res["docNode"],
            "updated_at": res["docRow"]["updated_at"],
        },
        "stats": provenance_stats(res["docNode"]),
    }


@router.get("/documents/{doc_id}/audit")
def get_audit(doc_id: str, limit: int = 100):
    storage, _, _ = _runtime()
    return {
        "entries": storage.get_audit_entries(doc_id, limit=min(max(limit, 1), 500)),
        "verification": storage.verify_audit_log(),
    }


@router.get("/audit/verify")
def verify_audit():
    storage, _, _ = _runtime()
    return storage.verify_audit_log()


_EXPORT_SUFFIXES = {"markdown": {".md", ".markdown"}, "html": {".html", ".htm"}, "docx": {".docx"}}


def _export_target(raw_path: str, fmt: str) -> Path:
    """Confine export writes to a plausible save-dialog pick.

    Only an absolute path whose extension matches the export format, inside a folder that
    already exists (no directory creation), never a symlink or non-regular file, and never
    under the Hermes home (configs and secrets live there). Anything else is refused, and the
    Desktop client falls back to streaming the file back for a browser download.
    """
    if "\x00" in raw_path:
        raise HTTPException(status_code=400, detail="Invalid export path")
    target = Path(raw_path).expanduser()
    if not target.is_absolute():
        raise HTTPException(status_code=400, detail="Export path must be absolute")
    kind = "markdown" if fmt in ("md", "markdown") else fmt
    if target.suffix.lower() not in _EXPORT_SUFFIXES.get(kind, set()):
        raise HTTPException(status_code=400, detail=f"Export path must end in {', '.join(sorted(_EXPORT_SUFFIXES.get(kind, set())))}")
    if not target.parent.is_dir():
        raise HTTPException(status_code=400, detail="Export folder does not exist")
    if target.is_symlink() or (target.exists() and not target.is_file()):
        raise HTTPException(status_code=400, detail="Export path must be a regular file")
    resolved = target.parent.resolve() / target.name
    try:
        from hermes_constants import get_default_hermes_root

        hermes_root = Path(get_default_hermes_root()).resolve()
    except Exception:
        hermes_root = (Path.home() / ".hermes").resolve()
    if resolved == hermes_root or hermes_root in resolved.parents:
        raise HTTPException(status_code=400, detail="Export path may not be inside the Hermes home")
    return resolved


def _write_export(path: Path, data: bytes) -> None:
    """Write without following a symlink planted after validation (O_NOFOLLOW)."""
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags, 0o644)
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)


@router.post("/documents/{doc_id}/export")
def export_document(doc_id: str, payload: ExportBody):
    storage, authority, _ = _runtime()
    row, doc_node = authority.get_or_create_document(doc_id)
    fmt = payload.format.strip().lower()
    if fmt in ("md", "markdown"):
        exported = export_markdown(doc_node, row["title"])
    elif fmt == "html":
        exported = export_html(doc_node, row["title"])
    elif fmt == "docx":
        exported = export_docx(doc_node, row["title"])
    else:
        raise HTTPException(status_code=400, detail=f"Unsupported export format: {payload.format}")

    storage.append_audit_log(
        "doc.export",
        "user",
        doc_id,
        "allowed",
        {"format": fmt, "hasOutputPath": bool(payload.outputPath)},
    )

    content = exported["content"]
    if payload.outputPath:
        out_path = _export_target(payload.outputPath, fmt)
        raw_bytes = content if isinstance(content, (bytes, bytearray)) else str(content).encode("utf-8")
        try:
            _write_export(out_path, bytes(raw_bytes))
        except OSError as exc:
            raise HTTPException(status_code=400, detail=f"Could not write export: {exc.strerror or exc}") from exc
        return {
            "ok": True,
            "path": str(out_path),
            "filename": exported["filename"],
            "mimeType": exported["mimeType"],
            "bytes": len(raw_bytes),
            "stats": exported["stats"],
        }

    if isinstance(content, (bytes, bytearray)):
        encoded = base64.b64encode(content).decode("ascii")
        return {
            "ok": True,
            "filename": exported["filename"],
            "mimeType": exported["mimeType"],
            "encoding": "base64",
            "content": encoded,
            "stats": exported["stats"],
        }

    return {
        "ok": True,
        "filename": exported["filename"],
        "mimeType": exported["mimeType"],
        "encoding": "utf-8",
        "content": content,
        "stats": exported["stats"],
    }


@router.post("/audio/transcribe")
async def transcribe_audio(payload: TranscribeBody, request: Request):
    data_url = (payload.data_url or "").strip()
    if not data_url.startswith("data:") or "," not in data_url:
        raise HTTPException(status_code=400, detail="Invalid audio payload")
    header, encoded = data_url.split(",", 1)
    if ";base64" not in header:
        raise HTTPException(status_code=400, detail="Audio payload must be base64 encoded")
    mime_type = (payload.mime_type or header[5:].split(";", 1)[0] or "audio/webm").strip().split(";", 1)[0].lower()
    if not (mime_type.startswith("audio/") or mime_type == "video/webm"):
        raise HTTPException(status_code=400, detail="Payload must be an audio recording")
    try:
        audio_bytes = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=400, detail="Audio payload is not valid base64")
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Audio recording is empty")
    if len(audio_bytes) > _MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Audio recording is too large")

    # Prefer Hermes' native /api/audio/transcribe route in-process (inherits Nous Audio Gateway / configured STT)
    has_native_audio = any(
        getattr(r, "path", None) == "/api/audio/transcribe" and "POST" in (getattr(r, "methods", None) or set())
        for r in getattr(request.app, "routes", ())
    )
    unavailable = "Hermes speech-to-text route not found (needs Hermes with /api/audio/transcribe)"
    if has_native_audio:
        try:
            import httpx

            fwd_headers = {
                k: v
                for k, v in request.headers.items()
                if k.lower() not in ("content-length", "content-type", "transfer-encoding", "accept-encoding")
            }
            profile_q = (request.query_params.get("profile") or "").strip()
            params = {"profile": profile_q} if profile_q else None
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=request.app),
                base_url="http://127.0.0.1",
                timeout=60.0,
            ) as client:
                resp = await client.post(
                    "/api/audio/transcribe",
                    json={"data_url": data_url, "mime_type": mime_type},
                    headers=fwd_headers,
                    params=params,
                )
            if resp.status_code == 200:
                return resp.json()
            if resp.status_code in (401, 403, 404):
                unavailable = f"Hermes speech-to-text is not available (HTTP {resp.status_code})"
            else:
                detail = resp.text[:300]
                try:
                    j = resp.json()
                    detail = str(j.get("detail") or j.get("error") or detail)
                except Exception:
                    pass
                raise HTTPException(status_code=resp.status_code, detail=detail)
        except HTTPException:
            raise
        except Exception as exc:
            unavailable = f"Hermes speech-to-text failed: {type(exc).__name__}"

    # Transcription is Hermes-only: no third-party fallback, so no API key or audio ever leaves
    # through this plugin. Configure speech-to-text in Hermes to enable dictation.
    raise HTTPException(status_code=503, detail=f"{unavailable}. Configure speech-to-text in Hermes to use dictation.")


@router.websocket("/events")
async def events_ws(ws: WebSocket):
    if not _ws_upgrade_authorized(ws):
        await ws.close(code=4401)
        return
    await ws.accept()
    _WS_CLIENTS.add(ws)
    stop = asyncio.Event()

    async def _watch_external_changes() -> None:
        storage, _, _ = _runtime()
        last_fp = storage.get_sync_fingerprint()
        while not stop.is_set():
            await asyncio.sleep(1.0)
            if stop.is_set():
                break
            try:
                cur_fp = await asyncio.to_thread(storage.get_sync_fingerprint)
            except Exception:
                continue
            if cur_fp != last_fp:
                last_fp = cur_fp
                try:
                    await ws.send_text(json.dumps({"type": "sync", "fingerprint": cur_fp}))
                except Exception:
                    break

    watcher = asyncio.create_task(_watch_external_changes())
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        stop.set()
        watcher.cancel()
        try:
            await watcher
        except (asyncio.CancelledError, Exception):
            pass
        _WS_CLIENTS.discard(ws)
