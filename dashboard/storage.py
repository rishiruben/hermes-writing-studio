"""SQLite persistence for Hermes Writing Studio.

Stores documents, versions, dictation corpus (first-class human utterances),
AI sentence anti-laundering ledger, pending approvals, and a SHA-256
hash-chained audit log.
"""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

GENESIS_HASH = "GENESIS_" + ("0" * 64)
_INIT_PATHS_LOCK = threading.Lock()
_INITIALIZED_DB_PATHS: set[str] = set()


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


PLUGIN_ID = "writing-studio"

# Plugin context bound by register() in the gateway. Its get_config re-reads the ACTIVE profile's
# config on every call, so it does not matter which profile's load bound it last.
_CTX: Optional[Any] = None


def bind_context(ctx: Any) -> None:
    global _CTX
    _CTX = ctx


def _load_config_yaml(text: str) -> Any:
    """Parse a ``config.yaml`` document the way Hermes core does.

    Core's ``hermes_yaml`` (ruamel, YAML 1.1 policy) is what the gateway and
    ``hermes_cli.config`` use, so it is the parser here too; the Desktop canvas and the agent
    tools then read the same settings and open the same database. ``hermes_yaml`` ships with
    every Hermes this plugin supports (``requires_hermes: ">=0.21.6"``); PyYAML, which Hermes
    does not ship, is only a last-resort fallback for older cores. Standalone mode (no Hermes)
    never gets here: it reads environment variables. When neither parser is importable this
    raises instead of returning ``None``, because silently dropping ``shared_profiles`` /
    ``db_path`` splits the writer onto a second database.
    """
    try:
        from hermes_yaml import safe_load
    except ImportError:
        try:
            from yaml import safe_load  # pre-0.21.6 cores only; Hermes never ships PyYAML
        except ImportError as exc:  # pragma: no cover - exercised by the settings tests
            raise RuntimeError(
                "Writing Studio cannot read the profile config.yaml: neither Hermes' hermes_yaml "
                "nor PyYAML is importable, so plugins.entries.writing-studio.* settings would be "
                "ignored. Run inside Hermes, or install PyYAML for a standalone deployment."
            ) from exc
    return safe_load(text)


def plugin_setting(key: str, env_name: Optional[str] = None) -> Any:
    """A per-profile plugin setting: ``plugins.entries.writing-studio.settings.<key>``.

    * Gateway (agent tools, hook): ``ctx.get_config``.
    * Dashboard backend (no plugin context): the active profile's ``config.yaml`` from
      ``get_hermes_home()``, read on every call, mirroring what ``ctx.get_config`` reads.
    * Standalone only (Hermes not importable: CLI, isolated tests): the environment variable.

    Environment variables are process-wide; in a multi-profile gateway they belong to the
    launch profile, so they are never consulted while Hermes is present.
    """
    if _CTX is not None:
        return _CTX.get_config(key)
    try:
        from hermes_constants import get_hermes_home
    except ImportError:
        return os.environ.get(env_name) if env_name else None
    try:
        text = (Path(get_hermes_home()) / "config.yaml").read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    data = _load_config_yaml(text) or {}
    entry = (((data.get("plugins") or {}).get("entries") or {}).get(PLUGIN_ID)) or {}
    for section in ("settings", "config"):  # "config" is Hermes' legacy settings subtree
        values = entry.get(section)
        if isinstance(values, dict) and key in values:
            return values[key]
    return None


def is_cross_profile_sharing_enabled() -> bool:
    """True only when the ``shared_profiles`` plugin setting is explicitly turned on (default off)."""
    raw = plugin_setting("shared_profiles", "WRITING_STUDIO_SHARED_PROFILES")
    if isinstance(raw, bool):
        return raw
    return str(raw or "").strip().lower() in ("1", "true", "yes", "on")


def resolve_studio_db_path() -> Path:
    """Resolve the SQLite database path for Writing Studio.

    By default, data is isolated per active Hermes profile via ``get_hermes_home()``. The
    ``shared_profiles`` plugin setting opts in to one DB shared across profiles; ``db_path``
    sets an explicit path. Both are per-profile plugin settings, resolved on every call.
    """
    override = str(plugin_setting("db_path", "HERMES_WRITING_STUDIO_DB") or "").strip()
    if override:
        return Path(override).expanduser()

    if is_cross_profile_sharing_enabled():
        try:
            from hermes_constants import get_default_hermes_root

            root = Path(get_default_hermes_root())
        except Exception:
            hermes_home = (os.environ.get("HERMES_HOME") or "").strip()
            if hermes_home:
                candidate = Path(hermes_home).expanduser()
                root = candidate.parent.parent if candidate.parent.name == "profiles" else candidate
            else:
                root = Path.home() / ".hermes"
        return root / "writing-studio" / "studio.db"

    try:
        from hermes_constants import get_hermes_home

        profile_home = Path(get_hermes_home())
    except Exception:
        hermes_home = (os.environ.get("HERMES_HOME") or "").strip()
        profile_home = Path(hermes_home).expanduser() if hermes_home else (Path.home() / ".hermes")
    return profile_home / "writing-studio" / "studio.db"


class StudioStorage:
    def __init__(self, db_path: str | Path = ":memory:") -> None:
        self.db_path = str(db_path)
        self._lock = threading.RLock()
        if self.db_path != ":memory:":
            Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA busy_timeout = 5000")
        self.conn.execute("PRAGMA foreign_keys = ON")
        if self.db_path == ":memory:":
            self._init_tables()
        else:
            with _INIT_PATHS_LOCK:
                if self.db_path not in _INITIALIZED_DB_PATHS or not Path(self.db_path).exists():
                    self.conn.execute("PRAGMA journal_mode = WAL")
                    self._init_tables()
                    _INITIALIZED_DB_PATHS.add(self.db_path)

    def _init_tables(self) -> None:
        with self._lock:
            self.conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS documents (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    last_agent_action_id TEXT,
                    user_edited_block_ids TEXT DEFAULT '[]'
                );

                CREATE TABLE IF NOT EXISTS doc_versions (
                    id TEXT PRIMARY KEY,
                    doc_id TEXT NOT NULL,
                    version INTEGER NOT NULL,
                    content TEXT NOT NULL,
                    created_by TEXT NOT NULL,
                    comment TEXT,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS dictation_corpus (
                    id TEXT PRIMARY KEY,
                    doc_id TEXT NOT NULL,
                    transcript TEXT NOT NULL,
                    source TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_dictation_doc ON dictation_corpus (doc_id);

                CREATE TABLE IF NOT EXISTS ai_sentences_ledger (
                    id TEXT PRIMARY KEY,
                    doc_id TEXT NOT NULL,
                    text_norm TEXT NOT NULL,
                    content_words TEXT NOT NULL,
                    agent TEXT NOT NULL,
                    action_id TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_ledger_norm ON ai_sentences_ledger (text_norm);
                CREATE INDEX IF NOT EXISTS idx_ledger_doc ON ai_sentences_ledger (doc_id);

                CREATE TABLE IF NOT EXISTS audit_log (
                    id TEXT PRIMARY KEY,
                    entry_index INTEGER NOT NULL,
                    action TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    doc_id TEXT,
                    status TEXT NOT NULL,
                    details_json TEXT NOT NULL,
                    prev_hash TEXT NOT NULL,
                    entry_hash TEXT NOT NULL,
                    timestamp TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_audit_idx ON audit_log (entry_index);

                CREATE TABLE IF NOT EXISTS pending_approvals (
                    id TEXT PRIMARY KEY,
                    doc_id TEXT NOT NULL,
                    action TEXT NOT NULL,
                    description TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    resolved_at TEXT
                );

                CREATE TABLE IF NOT EXISTS studio_focus (
                    id TEXT PRIMARY KEY,
                    doc_id TEXT,
                    title TEXT,
                    mode TEXT,
                    selection_text TEXT,
                    active_profile TEXT,
                    updated_at TEXT NOT NULL,
                    updated_epoch REAL NOT NULL
                );

                CREATE TABLE IF NOT EXISTS doc_handoff_notes (
                    id TEXT PRIMARY KEY,
                    doc_id TEXT NOT NULL,
                    author TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    note TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_handoff_doc ON doc_handoff_notes (doc_id, created_at);
                """
            )
            self.conn.commit()

    def close(self) -> None:
        with self._lock:
            self.conn.close()

    # --- Hash-Chained Audit Log ---

    def append_audit_log(
        self,
        action: str,
        actor: str,
        doc_id: Optional[str],
        status: str,
        details: dict[str, Any],
    ) -> dict[str, Any]:
        with self._lock:
            last = self.conn.execute(
                "SELECT entry_index, entry_hash FROM audit_log ORDER BY entry_index DESC LIMIT 1"
            ).fetchone()
            entry_index = (int(last["entry_index"]) if last else 0) + 1
            prev_hash = str(last["entry_hash"]) if last else GENESIS_HASH
            timestamp = _utc_now()
            entry_id = f"audit_{int(time.time() * 1000)}_{entry_index}"
            details_json = json.dumps(details, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
            hash_input = f"{entry_index}|{action}|{actor}|{doc_id or ''}|{status}|{details_json}|{prev_hash}|{timestamp}"
            entry_hash = hashlib.sha256(hash_input.encode("utf-8")).hexdigest()

            self.conn.execute(
                """
                INSERT INTO audit_log
                (id, entry_index, action, actor, doc_id, status, details_json, prev_hash, entry_hash, timestamp)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (entry_id, entry_index, action, actor, doc_id, status, details_json, prev_hash, entry_hash, timestamp),
            )
            self.conn.commit()
            return {
                "id": entry_id,
                "entryIndex": entry_index,
                "action": action,
                "actor": actor,
                "docId": doc_id,
                "status": status,
                "details": details,
                "prevHash": prev_hash,
                "entryHash": entry_hash,
                "timestamp": timestamp,
            }

    def verify_audit_log(self) -> dict[str, Any]:
        with self._lock:
            rows = self.conn.execute("SELECT * FROM audit_log ORDER BY entry_index ASC").fetchall()
        prev_hash = GENESIS_HASH
        for i, row in enumerate(rows):
            if int(row["entry_index"]) != i + 1:
                return {
                    "valid": False,
                    "checked": i,
                    "error": f"Index mismatch at position {i}: expected {i + 1}, got {row['entry_index']}",
                }
            if row["prev_hash"] != prev_hash:
                return {
                    "valid": False,
                    "checked": i,
                    "error": f"Chain broken at index {row['entry_index']}: prevHash mismatch",
                }
            hash_input = (
                f"{row['entry_index']}|{row['action']}|{row['actor']}|{row['doc_id'] or ''}|"
                f"{row['status']}|{row['details_json']}|{row['prev_hash']}|{row['timestamp']}"
            )
            expected = hashlib.sha256(hash_input.encode("utf-8")).hexdigest()
            if expected != row["entry_hash"]:
                return {
                    "valid": False,
                    "checked": i,
                    "error": f"Tamper detected at index {row['entry_index']}: hash mismatch",
                }
            prev_hash = row["entry_hash"]
        return {"valid": True, "checked": len(rows)}

    def get_audit_entries(self, doc_id: Optional[str] = None, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            if doc_id:
                rows = self.conn.execute(
                    "SELECT * FROM audit_log WHERE doc_id = ? OR doc_id IS NULL ORDER BY entry_index DESC LIMIT ?",
                    (doc_id, limit),
                ).fetchall()
            else:
                rows = self.conn.execute(
                    "SELECT * FROM audit_log ORDER BY entry_index DESC LIMIT ?",
                    (limit,),
                ).fetchall()
        return [
            {
                "id": r["id"],
                "entryIndex": r["entry_index"],
                "action": r["action"],
                "actor": r["actor"],
                "docId": r["doc_id"],
                "status": r["status"],
                "details": json.loads(r["details_json"]),
                "prevHash": r["prev_hash"],
                "entryHash": r["entry_hash"],
                "timestamp": r["timestamp"],
            }
            for r in rows
        ]

    # --- Documents ---

    def get_document(self, doc_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            row = self.conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        return dict(row) if row else None

    def list_documents(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT id, title, content, updated_at, created_at FROM documents ORDER BY updated_at DESC"
            ).fetchall()
        return [dict(r) for r in rows]

    def save_document(
        self,
        doc_id: str,
        title: str,
        content_json: str,
        edited_block_ids: Optional[list[str]] = None,
    ) -> dict[str, Any]:
        now = _utc_now()
        with self._lock:
            existing = self.get_document(doc_id)
            if existing:
                user_edited = json.loads(existing.get("user_edited_block_ids") or "[]")
                if edited_block_ids:
                    for bid in edited_block_ids:
                        if bid not in user_edited:
                            user_edited.append(bid)
                self.conn.execute(
                    """
                    UPDATE documents
                    SET title = ?, content = ?, updated_at = ?, user_edited_block_ids = ?
                    WHERE id = ?
                    """,
                    (title, content_json, now, json.dumps(user_edited), doc_id),
                )
                self.conn.commit()
            else:
                self.conn.execute(
                    """
                    INSERT INTO documents
                    (id, title, content, created_at, updated_at, last_agent_action_id, user_edited_block_ids)
                    VALUES (?, ?, ?, ?, ?, NULL, ?)
                    """,
                    (doc_id, title, content_json, now, now, json.dumps(edited_block_ids or [])),
                )
                self.conn.commit()
                self.create_version(doc_id, 1, content_json, "user", "Initial creation")
            return self.get_document(doc_id)  # type: ignore[return-value]

    def delete_document(self, doc_id: str) -> bool:
        with self._lock:
            cur = self.conn.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
            self.conn.execute("DELETE FROM ai_sentences_ledger WHERE doc_id = ?", (doc_id,))
            self.conn.execute("DELETE FROM pending_approvals WHERE doc_id = ?", (doc_id,))
            self.conn.commit()
            return cur.rowcount > 0

    def reset_user_edited_blocks(self, doc_id: str, last_agent_action_id: str) -> None:
        with self._lock:
            self.conn.execute(
                "UPDATE documents SET user_edited_block_ids = '[]', last_agent_action_id = ? WHERE id = ?",
                (last_agent_action_id, doc_id),
            )
            self.conn.commit()

    # --- Versions ---

    def create_version(
        self,
        doc_id: str,
        version_number: int,
        content_json: str,
        created_by: str,
        comment: str,
    ) -> dict[str, Any]:
        ver_id = f"ver_{doc_id}_{version_number}_{int(time.time() * 1000)}"
        now = _utc_now()
        with self._lock:
            self.conn.execute(
                """
                INSERT INTO doc_versions (id, doc_id, version, content, created_by, comment, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (ver_id, doc_id, version_number, content_json, created_by, comment, now),
            )
            self.conn.commit()
        return {
            "id": ver_id,
            "doc_id": doc_id,
            "version": version_number,
            "content": content_json,
            "created_by": created_by,
            "comment": comment,
            "created_at": now,
        }

    def get_versions(self, doc_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT * FROM doc_versions WHERE doc_id = ? ORDER BY version DESC",
                (doc_id,),
            ).fetchall()
        return [dict(r) for r in rows]

    def get_version(self, version_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            row = self.conn.execute("SELECT * FROM doc_versions WHERE id = ?", (version_id,)).fetchone()
        return dict(row) if row else None

    # --- Dictation Corpus ---

    def add_dictation(self, doc_id: str, transcript: str, source: str = "editor") -> dict[str, Any]:
        entry_id = f"dic_{uuid.uuid4().hex[:12]}"
        now = _utc_now()
        with self._lock:
            self.conn.execute(
                "INSERT INTO dictation_corpus (id, doc_id, transcript, source, created_at) VALUES (?, ?, ?, ?, ?)",
                (entry_id, doc_id, transcript, source, now),
            )
            self.conn.commit()
        return {"id": entry_id, "doc_id": doc_id, "transcript": transcript, "source": source, "created_at": now}

    def get_dictation_texts(self, doc_id: str) -> list[str]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT transcript FROM dictation_corpus WHERE doc_id = ? ORDER BY created_at ASC",
                (doc_id,),
            ).fetchall()
        return [str(r["transcript"]) for r in rows]

    # --- AI Sentences Ledger (Anti-Laundering) ---

    def record_ai_sentences(
        self,
        doc_id: str,
        sentences: list[dict[str, Any]],
        agent: str,
        action_id: str,
    ) -> None:
        now = _utc_now()
        with self._lock:
            for s in sentences:
                norm = str(s["norm"])
                sid = f"ai_{hashlib.md5(f'{doc_id}:{norm}'.encode('utf-8')).hexdigest()}"
                self.conn.execute(
                    """
                    INSERT OR IGNORE INTO ai_sentences_ledger
                    (id, doc_id, text_norm, content_words, agent, action_id, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (sid, doc_id, norm, json.dumps(s["contentWords"]), agent, action_id, now),
                )
            self.conn.commit()

    def get_ai_sentences(self, doc_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT text_norm, content_words FROM ai_sentences_ledger WHERE doc_id = ?",
                (doc_id,),
            ).fetchall()
        return [
            {"text_norm": r["text_norm"], "content_words": json.loads(r["content_words"])}
            for r in rows
        ]

    # --- Pending Approvals ---

    def create_approval(
        self,
        doc_id: str,
        action: str,
        description: str,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        appr_id = f"appr_{int(time.time() * 1000)}_{uuid.uuid4().hex[:5]}"
        now = _utc_now()
        payload_json = json.dumps(payload, ensure_ascii=False)
        with self._lock:
            self.conn.execute(
                """
                INSERT INTO pending_approvals (id, doc_id, action, description, payload_json, status, created_at)
                VALUES (?, ?, ?, ?, ?, 'pending', ?)
                """,
                (appr_id, doc_id, action, description, payload_json, now),
            )
            self.conn.commit()
        return {
            "id": appr_id,
            "doc_id": doc_id,
            "action": action,
            "description": description,
            "payload_json": payload_json,
            "status": "pending",
            "created_at": now,
            "resolved_at": None,
        }

    def get_approval(self, approval_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            row = self.conn.execute("SELECT * FROM pending_approvals WHERE id = ?", (approval_id,)).fetchone()
        return dict(row) if row else None

    def resolve_approval(self, approval_id: str, status: str) -> Optional[dict[str, Any]]:
        now = _utc_now()
        with self._lock:
            self.conn.execute(
                "UPDATE pending_approvals SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'",
                (status, now, approval_id),
            )
            self.conn.commit()
            return self.get_approval(approval_id)

    def get_pending_approvals(self, doc_id: Optional[str] = None) -> list[dict[str, Any]]:
        with self._lock:
            if doc_id:
                rows = self.conn.execute(
                    "SELECT * FROM pending_approvals WHERE doc_id = ? AND status = 'pending' ORDER BY created_at ASC",
                    (doc_id,),
                ).fetchall()
            else:
                rows = self.conn.execute(
                    "SELECT * FROM pending_approvals WHERE status = 'pending' ORDER BY created_at ASC"
                ).fetchall()
        return [dict(r) for r in rows]

    # --- Live Active Focus ---

    def set_focus(
        self,
        doc_id: str,
        title: str = "",
        mode: str = "pane",
        selection_text: str = "",
        active_profile: str = "",
    ) -> dict[str, Any]:
        now = _utc_now()
        epoch = time.time()
        clean_sel = (selection_text or "")[:1200]
        with self._lock:
            self.conn.execute(
                """
                INSERT INTO studio_focus
                (id, doc_id, title, mode, selection_text, active_profile, updated_at, updated_epoch)
                VALUES ('active', ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    doc_id = excluded.doc_id,
                    title = excluded.title,
                    mode = excluded.mode,
                    selection_text = excluded.selection_text,
                    active_profile = excluded.active_profile,
                    updated_at = excluded.updated_at,
                    updated_epoch = excluded.updated_epoch
                """,
                (doc_id, title, mode, clean_sel, active_profile, now, epoch),
            )
            self.conn.commit()
        return {
            "id": "active",
            "doc_id": doc_id,
            "title": title,
            "mode": mode,
            "selection_text": clean_sel,
            "active_profile": active_profile,
            "updated_at": now,
            "updated_epoch": epoch,
        }

    def clear_focus(self) -> None:
        with self._lock:
            self.conn.execute("DELETE FROM studio_focus WHERE id = 'active'")
            self.conn.commit()

    def get_focus(self, max_age_seconds: float = 90.0) -> Optional[dict[str, Any]]:
        with self._lock:
            row = self.conn.execute("SELECT * FROM studio_focus WHERE id = 'active'").fetchone()
        if not row:
            return None
        data = dict(row)
        if time.time() - float(data.get("updated_epoch") or 0.0) > max_age_seconds:
            return None
        return data

    # --- Cross-Agent Document Handoff Notes ---

    def add_handoff_note(
        self,
        doc_id: str,
        author: str,
        note: str,
        kind: str = "handoff",
    ) -> dict[str, Any]:
        entry_id = f"note_{uuid.uuid4().hex[:12]}"
        now = _utc_now()
        clean_note = (note or "").strip()[:1500]
        clean_kind = (kind or "handoff").strip() or "handoff"
        clean_author = (author or "user").strip() or "user"
        with self._lock:
            self.conn.execute(
                """
                INSERT INTO doc_handoff_notes (id, doc_id, author, kind, note, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (entry_id, doc_id, clean_author, clean_kind, clean_note, now),
            )
            self.conn.commit()
        return {
            "id": entry_id,
            "doc_id": doc_id,
            "author": clean_author,
            "kind": clean_kind,
            "note": clean_note,
            "created_at": now,
        }

    def get_handoff_notes(self, doc_id: str, limit: int = 12) -> list[dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT * FROM doc_handoff_notes WHERE doc_id = ? ORDER BY created_at DESC LIMIT ?",
                (doc_id, limit),
            ).fetchall()
        return [dict(r) for r in reversed(rows)]

    # --- Sync Fingerprint (for out-of-process agent updates) ---

    def get_sync_fingerprint(self) -> str:
        with self._lock:
            doc_row = self.conn.execute(
                "SELECT COUNT(*) AS cnt, COALESCE(MAX(updated_at), '') AS latest FROM documents"
            ).fetchone()
            audit_row = self.conn.execute(
                "SELECT COALESCE(MAX(entry_index), 0) AS max_idx FROM audit_log"
            ).fetchone()
            appr_row = self.conn.execute(
                "SELECT SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending, COUNT(*) AS total FROM pending_approvals"
            ).fetchone()
            note_row = self.conn.execute(
                "SELECT COUNT(*) AS cnt, COALESCE(MAX(created_at), '') AS latest FROM doc_handoff_notes"
            ).fetchone()
            dic_row = self.conn.execute(
                "SELECT COUNT(*) AS cnt FROM dictation_corpus"
            ).fetchone()
        raw = "|".join(
            [
                str(doc_row["cnt"] if doc_row else 0),
                str(doc_row["latest"] if doc_row else ""),
                str(audit_row["max_idx"] if audit_row else 0),
                str(appr_row["pending"] if appr_row and appr_row["pending"] is not None else 0),
                str(appr_row["total"] if appr_row else 0),
                str(note_row["cnt"] if note_row else 0),
                str(note_row["latest"] if note_row else ""),
                str(dic_row["cnt"] if dic_row else 0),
            ]
        )
        return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]
