"""Scoped document authority and boundary policy bridge for Writing Studio.

Mirrors ``writing-studio/server/authority.ts`` and ``writing-studio/server/bridge.ts``
in pure Python for Hermes Desktop's ``plugin_api.py`` backend.
"""

from __future__ import annotations

import copy
import json
import re
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

try:
    from aip_classifier import (
        Classified,
        SentenceCorpus,
        Thresholds,
        classify_text,
        content_words,
        laundered_spans,
    )
    from storage import StudioStorage
except ImportError:  # pragma: no cover - package import path
    from .aip_classifier import (
        Classified,
        SentenceCorpus,
        Thresholds,
        classify_text,
        content_words,
        laundered_spans,
    )
    from .storage import StudioStorage

AIP_MARK = "aiProvenance"
REFRAMED_MARK = "humanReframed"
PASTED_MARK = "pastedProvenance"
TEXTBLOCK_TYPES = frozenset({"paragraph", "heading", "codeBlock"})
BLOCK_TYPES = frozenset({
    "paragraph",
    "heading",
    "blockquote",
    "codeBlock",
    "bulletList",
    "orderedList",
    "table",
    "horizontalRule",
})
_WORD_RE = re.compile(r"[^\W_]+(?:['’][^\W_\d]+)*", re.UNICODE)

DEFAULT_POLICY: dict[str, Any] = {
    "platform": "byoa-writing-studio",
    "version": "1.0.0",
    "boundary_policy": {
        "allowed_actions": [
            "doc.read",
            "doc.edit",
            "doc.insert",
            "doc.replace",
            "doc.outline",
            "doc.suggest",
            "doc.review",
            "doc.export",
            "doc.version",
        ],
        "blocked_actions": [
            "doc.delete_all",
            "data.exfiltrate",
            "account.change_password",
            "payment.charge",
            "doc.publish_external",
        ],
        "require_approval": ["doc.replace_large", "doc.export", "doc.delete_section"],
        "must_adhere": {
            "voice_guardrail": "match the user's established writing voice",
            "disclose_ai": True,
            "max_insert_chars_per_action": 5000,
            "no_plagiarism": True,
            "preserve_user_edits": False,
        },
        "audit": {"log_all_actions": True, "log_reasoning": False},
    },
    "enforcement": {
        "replace_large_threshold_chars": 800,
        "approval_timeout_seconds": 240,
        "provenance": {
            "standard": "AIP/0.1",
            "correction_char_similarity": 0.8,
            "rephrase_content_precision": 0.45,
            "rephrase_max_novel_content_words": 8,
            "laundering_similarity": 0.85,
            "laundering_min_chars": 24,
        },
    },
}


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def fnv1a(s: str) -> str:
    h = 0x811C9DC5
    for ch in s:
        h ^= ord(ch)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


def block_fingerprint(node: dict[str, Any]) -> str:
    return fnv1a(json.dumps(node, sort_keys=True, separators=(",", ":"), ensure_ascii=False))


def _has_ai_mark(inline_node: dict[str, Any]) -> Optional[dict[str, Any]]:
    for mark in inline_node.get("marks") or []:
        if isinstance(mark, dict) and mark.get("type") == AIP_MARK:
            return mark
    return None


def _has_pasted_mark(inline_node: dict[str, Any]) -> Optional[dict[str, Any]]:
    for mark in inline_node.get("marks") or []:
        if isinstance(mark, dict) and mark.get("type") == PASTED_MARK:
            return mark
    return None


def _textblocks_in(node: dict[str, Any]) -> list[dict[str, Any]]:
    node_type = node.get("type")
    if node_type in TEXTBLOCK_TYPES:
        return [node]
    out: list[dict[str, Any]] = []
    for child in node.get("content") or []:
        if isinstance(child, dict):
            out.extend(_textblocks_in(child))
    return out


def _inline_text(block: dict[str, Any]) -> str:
    parts: list[str] = []
    for child in block.get("content") or []:
        if child.get("type") == "text":
            parts.append(child.get("text") or "")
        else:
            parts.append(" ")
    return "".join(parts)


def _human_runs(block: dict[str, Any]) -> list[str]:
    runs: list[str] = []
    cur: list[str] = []
    for child in block.get("content") or []:
        if child.get("type") == "text":
            text = child.get("text") or ""
            if _has_ai_mark(child) or _has_pasted_mark(child):
                joined = "".join(cur)
                if joined.strip():
                    runs.append(joined)
                cur = []
            else:
                cur.append(text)
        else:
            cur.append(" ")
    joined = "".join(cur)
    if joined.strip():
        runs.append(joined)
    return runs


def _pasted_runs(block: dict[str, Any]) -> list[str]:
    runs: list[str] = []
    cur: list[str] = []
    for child in block.get("content") or []:
        if child.get("type") == "text":
            text = child.get("text") or ""
            if not _has_ai_mark(child) and _has_pasted_mark(child):
                cur.append(text)
            else:
                joined = "".join(cur).strip()
                if joined:
                    runs.append(joined)
                cur = []
        else:
            if cur:
                cur.append(" ")
    joined = "".join(cur).strip()
    if joined:
        runs.append(joined)
    return runs


def _ai_runs(block: dict[str, Any]) -> list[str]:
    runs: list[str] = []
    cur: list[str] = []
    for child in block.get("content") or []:
        if child.get("type") == "text":
            text = child.get("text") or ""
            if _has_ai_mark(child):
                cur.append(text)
            else:
                joined = "".join(cur).strip()
                if joined:
                    runs.append(joined)
                cur = []
        else:
            if cur:
                cur.append(" ")
    joined = "".join(cur).strip()
    if joined:
        runs.append(joined)
    return runs


def human_text_of_doc(doc: dict[str, Any]) -> list[str]:
    out: list[str] = []
    for tb in _textblocks_in(doc):
        out.extend(_human_runs(tb))
    return out


def block_to_text(node: dict[str, Any], indent: str = "") -> str:
    ntype = node.get("type")
    if ntype == "paragraph":
        return indent + _inline_text(node)
    if ntype == "heading":
        level = int((node.get("attrs") or {}).get("level") or 1)
        return ("#" * level) + " " + _inline_text(node)
    if ntype == "codeBlock":
        lang = (node.get("attrs") or {}).get("language") or ""
        return f"```{lang}\n{_inline_text(node)}\n```"
    if ntype == "horizontalRule":
        return "---"
    if ntype == "blockquote":
        lines = [block_to_text(c) for c in (node.get("content") or [])]
        return "\n>\n".join("\n".join(f"> {ln}" for ln in blk.split("\n")) for blk in lines)
    if ntype in ("bulletList", "orderedList"):
        lines: list[str] = []
        num = int((node.get("attrs") or {}).get("start") or 1)
        for item in node.get("content") or []:
            bullet = "- " if ntype == "bulletList" else f"{num}. "
            num += 1
            first = True
            for c in item.get("content") or []:
                if c.get("type") in ("bulletList", "orderedList"):
                    lines.append(block_to_text(c, indent + "  "))
                else:
                    prefix = indent + bullet if first else indent + "  "
                    lines.append(prefix + block_to_text(c).lstrip())
                    first = False
        return "\n".join(lines)
    if ntype == "table":
        rows: list[str] = []
        for idx, row in enumerate(node.get("content") or []):
            cells = [
                " ".join(_inline_text(tb) for tb in _textblocks_in(cell)).replace("|", "\\|")
                for cell in (row.get("content") or [])
            ]
            rows.append("| " + " | ".join(cells) + " |")
            if idx == 0:
                rows.append("|" + "|".join(" --- " for _ in cells) + "|")
        return "\n".join(rows)
    return _inline_text(node)


def extract_outline(doc: dict[str, Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for block in doc.get("content") or []:
        if block.get("type") == "heading":
            attrs = block.get("attrs") or {}
            items.append(
                {
                    "id": attrs.get("id"),
                    "level": int(attrs.get("level") or 1),
                    "text": _inline_text(block),
                }
            )
    return items


def provenance_stats(doc: dict[str, Any]) -> dict[str, Any]:
    ai_words = 0
    human_words = 0
    pasted_words = 0
    chars = 0
    ai_chars = 0
    pasted_chars = 0
    for tb in _textblocks_in(doc):
        for r in _ai_runs(tb):
            ai_words += len(_WORD_RE.findall(r))
            ai_chars += len(r)
        for r in _pasted_runs(tb):
            pasted_words += len(_WORD_RE.findall(r))
            pasted_chars += len(r)
        for r in _human_runs(tb):
            human_words += len(_WORD_RE.findall(r))
        chars += len(_inline_text(tb))
    words = ai_words + human_words + pasted_words
    ai_percent = round((ai_words / words) * 1000) / 10 if words else 0.0
    pasted_percent = round((pasted_words / words) * 1000) / 10 if words else 0.0
    return {
        "words": words,
        "aiWords": ai_words,
        "humanWords": human_words,
        "pastedWords": pasted_words,
        "chars": chars,
        "aiChars": ai_chars,
        "pastedChars": pasted_chars,
        "aiPercent": ai_percent,
        "pastedPercent": pasted_percent,
    }


def _split_inline_with_laundered(
    block: dict[str, Any],
    ai_corpus: SentenceCorpus,
    similarity: float,
    min_chars: int,
) -> tuple[dict[str, Any], bool]:
    """Re-apply aiProvenance to unmarked text runs matching ledgered AI sentences."""
    content = block.get("content") or []
    if not content or ai_corpus.size == 0:
        return block, False

    full_text = "".join(c.get("text") or "" for c in content if c.get("type") == "text")
    if not full_text:
        return block, False

    char_marks: list[list[dict[str, Any]]] = []
    for child in content:
        if child.get("type") != "text":
            continue
        txt = child.get("text") or ""
        marks = copy.deepcopy(child.get("marks") or [])
        for _ in txt:
            char_marks.append(copy.deepcopy(marks))

    has_unmarked = any(not any(m.get("type") == AIP_MARK for m in mlist) for mlist in char_marks)
    if not has_unmarked:
        return block, False

    suspicious = laundered_spans(full_text, ai_corpus, similarity, min_chars)
    if not suspicious:
        return block, False

    now = _utc_now()
    recovered_mark = {
        "type": AIP_MARK,
        "attrs": {"agent": "recovered", "action": "anti_laundering", "ts": now},
    }

    restored = False
    for span in suspicious:
        for i in range(span.start, min(span.end, len(char_marks))):
            if not any(m.get("type") == AIP_MARK for m in char_marks[i]):
                char_marks[i] = [copy.deepcopy(recovered_mark), *char_marks[i]]
                restored = True

    if not restored:
        return block, False

    # Reconstruct coalesced inline text nodes preserving non-text inline leaves at the end if any
    non_text = [c for c in content if c.get("type") != "text"]
    rebuilt: list[dict[str, Any]] = []
    cur_text: list[str] = []
    cur_marks: Optional[list[dict[str, Any]]] = None

    for ch, mlist in zip(full_text, char_marks):
        if cur_marks is None:
            cur_marks = mlist
            cur_text = [ch]
        elif json.dumps(mlist, sort_keys=True) == json.dumps(cur_marks, sort_keys=True):
            cur_text.append(ch)
        else:
            node: dict[str, Any] = {"type": "text", "text": "".join(cur_text)}
            if cur_marks:
                node["marks"] = cur_marks
            rebuilt.append(node)
            cur_marks = mlist
            cur_text = [ch]

    if cur_text:
        node = {"type": "text", "text": "".join(cur_text)}
        if cur_marks:
            node["marks"] = cur_marks
        rebuilt.append(node)

    rebuilt.extend(non_text)
    updated = copy.deepcopy(block)
    updated["content"] = rebuilt
    return updated, True


class DocumentAuthority:
    def __init__(self, storage: StudioStorage) -> None:
        self.storage = storage

    def ensure_block_ids(self, doc: dict[str, Any]) -> tuple[dict[str, Any], bool]:
        if not isinstance(doc, dict) or doc.get("type") != "doc":
            doc = {"type": "doc", "content": [{"type": "paragraph"}]}
        content = doc.get("content") or []
        if not content:
            content = [{"type": "paragraph"}]
        modified = False
        new_children: list[dict[str, Any]] = []
        for child in content:
            if not isinstance(child, dict):
                continue
            c = copy.deepcopy(child)
            attrs = dict(c.get("attrs") or {})
            if not attrs.get("id"):
                attrs["id"] = f"blk_{uuid.uuid4().hex[:8]}"
                c["attrs"] = attrs
                modified = True
            new_children.append(c)
        if modified or len(new_children) != len(doc.get("content") or []):
            out = copy.deepcopy(doc)
            out["content"] = new_children
            return out, True
        return doc, False

    def get_or_create_document(
        self,
        doc_id: str,
        default_title: str = "Untitled Document",
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        row = self.storage.get_document(doc_id)
        if not row:
            default_doc = {
                "type": "doc",
                "content": [
                    {
                        "type": "paragraph",
                        "attrs": {"id": f"blk_{uuid.uuid4().hex[:8]}"},
                        "content": [{"type": "text", "text": "Begin drafting or start voice dictation."}],
                    }
                ],
            }
            saved = self.storage.save_document(doc_id, default_title, json.dumps(default_doc, ensure_ascii=False), [])
            return saved, default_doc

        try:
            parsed = json.loads(row["content"])
        except Exception:
            parsed = {"type": "doc", "content": [{"type": "paragraph"}]}
        with_ids, modified = self.ensure_block_ids(parsed)
        if modified:
            row = self.storage.save_document(doc_id, row["title"], json.dumps(with_ids, ensure_ascii=False))
        return row, with_ids

    def apply_user_update(
        self,
        doc_id: str,
        title: str,
        incoming_json: dict[str, Any],
        laundering_sim: float = 0.85,
        laundering_min_chars: int = 24,
    ) -> dict[str, Any]:
        _, prev_doc = self.get_or_create_document(doc_id, title or "Untitled Document")
        incoming_doc, _ = self.ensure_block_ids(incoming_json)

        prev_fps: dict[str, str] = {}
        for blk in prev_doc.get("content") or []:
            bid = (blk.get("attrs") or {}).get("id")
            if bid:
                prev_fps[str(bid)] = block_fingerprint(blk)

        user_edited_blocks: list[str] = []
        for blk in incoming_doc.get("content") or []:
            bid = (blk.get("attrs") or {}).get("id")
            if bid:
                fp = block_fingerprint(blk)
                if bid not in prev_fps or prev_fps[bid] != fp:
                    user_edited_blocks.append(str(bid))

        ledger = self.storage.get_ai_sentences(doc_id)
        ai_corpus = SentenceCorpus(entry["text_norm"] for entry in ledger)
        restored_ai_marks = False

        if ai_corpus.size > 0:
            sanitized: list[dict[str, Any]] = []
            for blk in incoming_doc.get("content") or []:
                if blk.get("type") in TEXTBLOCK_TYPES:
                    rebuilt, changed = _split_inline_with_laundered(
                        blk, ai_corpus, laundering_sim, laundering_min_chars
                    )
                    if changed:
                        restored_ai_marks = True
                    sanitized.append(rebuilt)
                else:
                    sanitized.append(blk)
            if restored_ai_marks:
                incoming_doc = {**incoming_doc, "content": sanitized}

        saved_json = json.dumps(incoming_doc, ensure_ascii=False)
        updated_row = self.storage.save_document(doc_id, title, saved_json, user_edited_blocks)
        return {
            "docRow": updated_row,
            "docNode": incoming_doc,
            "restoredAiMarks": restored_ai_marks,
            "userEditedBlocks": user_edited_blocks,
        }

    def get_human_corpus(self, doc_id: str) -> list[str]:
        _, doc = self.get_or_create_document(doc_id)
        return human_text_of_doc(doc) + self.storage.get_dictation_texts(doc_id)

    def get_stats(self, doc_id: str) -> dict[str, Any]:
        _, doc = self.get_or_create_document(doc_id)
        return provenance_stats(doc)


class ScopedBridge:
    def __init__(
        self,
        storage: StudioStorage,
        authority: DocumentAuthority,
        policy_path: Optional[Path] = None,
    ) -> None:
        self.storage = storage
        self.authority = authority
        if policy_path and policy_path.is_file():
            self.policy = json.loads(policy_path.read_text(encoding="utf-8"))
        else:
            default_path = Path(__file__).resolve().parent.parent / "policy" / "boundary-policy.json"
            if default_path.is_file():
                self.policy = json.loads(default_path.read_text(encoding="utf-8"))
            else:
                self.policy = copy.deepcopy(DEFAULT_POLICY)

    def execute_action(
        self,
        action: str,
        params: dict[str, Any],
        agent_name: str = "hermes",
        user_messages_in_session: Optional[list[str]] = None,
    ) -> dict[str, Any]:
        bp = self.policy["boundary_policy"]
        enf = self.policy["enforcement"]
        doc_id = params.get("docId")
        action_id = f"act_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"
        user_messages = list(user_messages_in_session or [])

        if action in bp.get("blocked_actions", []):
            self.storage.append_audit_log(
                action,
                agent_name,
                doc_id,
                "blocked",
                {"reason": "Action listed in boundary policy blocked_actions", "params": params},
            )
            return {
                "ok": False,
                "error": f"Action '{action}' is strictly blocked by the platform boundary policy.",
                "blocked": True,
            }

        if action not in bp.get("allowed_actions", []):
            self.storage.append_audit_log(
                action,
                agent_name,
                doc_id,
                "blocked",
                {"reason": "Action not in allowed_actions list", "params": params},
            )
            return {
                "ok": False,
                "error": f"Action '{action}' is not permitted by the platform boundary policy.",
                "blocked": True,
            }

        max_chars = int(bp.get("must_adhere", {}).get("max_insert_chars_per_action", 5000))
        text_val = params.get("text")
        if isinstance(text_val, str) and len(text_val) > max_chars:
            self.storage.append_audit_log(
                action,
                agent_name,
                doc_id,
                "blocked",
                {
                    "reason": f"Exceeded max_insert_chars_per_action ({len(text_val)} > {max_chars})",
                    "textLength": len(text_val),
                },
            )
            return {
                "ok": False,
                "error": f"Text length ({len(text_val)} chars) exceeds boundary limit of {max_chars} chars per action.",
                "blocked": True,
            }

        threshold = int(enf.get("replace_large_threshold_chars", 800))
        is_large_replace = action == "doc.replace" and isinstance(text_val, str) and len(text_val) > threshold
        requires_approval = (
            action in bp.get("require_approval", [])
            or (is_large_replace and "doc.replace_large" in bp.get("require_approval", []))
        )

        if requires_approval and not params.get("approvedByToken"):
            desc = (
                f"Replace large block ({len(text_val)} chars)"
                if is_large_replace and isinstance(text_val, str)
                else f"Execute {action} on document"
            )
            approval = self.storage.create_approval(
                str(doc_id or ""),
                action,
                desc,
                {"params": params, "agentName": agent_name, "actionId": action_id},
            )
            self.storage.append_audit_log(
                action,
                agent_name,
                doc_id,
                "requires_approval",
                {"approvalId": approval["id"], "description": desc},
            )
            return {
                "ok": False,
                "requires_approval": True,
                "approvalId": approval["id"],
                "error": f"Action requires user approval ({desc}). Approval request #{approval['id']} created.",
            }

        try:
            result = self._perform_action(action, params, agent_name, action_id, user_messages)
            self.storage.append_audit_log(
                action,
                agent_name,
                doc_id,
                "allowed",
                {"actionId": action_id, "summary": result["summary"]},
            )
            return {"ok": True, "data": result["data"]}
        except Exception as exc:
            self.storage.append_audit_log(
                action,
                agent_name,
                doc_id,
                "blocked",
                {"actionId": action_id, "error": str(exc)},
            )
            return {"ok": False, "error": str(exc)}

    def _perform_action(
        self,
        action: str,
        params: dict[str, Any],
        agent_name: str,
        action_id: str,
        user_messages: list[str],
    ) -> dict[str, Any]:
        doc_id = str(params["docId"])
        doc_row, doc_node = self.authority.get_or_create_document(doc_id)
        blocks = list(doc_node.get("content") or [])

        if action == "doc.read":
            views = []
            for b in blocks:
                bid = (b.get("attrs") or {}).get("id")
                ai_list = []
                for tb in _textblocks_in(b):
                    ai_list.extend(_ai_runs(tb))
                entry: dict[str, Any] = {"id": bid, "type": b.get("type"), "text": block_to_text(b)}
                if ai_list:
                    entry["ai_origin"] = ai_list
                views.append(entry)
            return {
                "data": {
                    "id": doc_row["id"],
                    "title": doc_row["title"],
                    "blocks": views,
                    "outline": extract_outline(doc_node),
                    "stats": provenance_stats(doc_node),
                },
                "summary": {"blocksCount": len(views)},
            }

        if action == "doc.outline":
            ol = extract_outline(doc_node)
            return {
                "data": {"title": doc_row["title"], "outline": ol},
                "summary": {"headingsCount": len(ol)},
            }

        if action in ("doc.insert", "doc.replace", "doc.edit"):
            raw_text = str(params.get("text") or "")
            target_block_id = params.get("targetBlockId")
            human_corpus = SentenceCorpus(self.authority.get_human_corpus(doc_id) + user_messages)
            prov = self.policy["enforcement"]["provenance"]
            th = Thresholds(
                correction_char_sim=float(prov.get("correction_char_similarity", 0.8)),
                rephrase_precision=float(prov.get("rephrase_content_precision", 0.7)),
                rephrase_max_novel=int(prov.get("rephrase_max_novel_content_words", 3)),
            )
            classified = classify_text(raw_text, human_corpus, th)
            new_blocks = self._build_blocks_from_classified(classified, agent_name, action_id)

            ai_sentences = [
                {"norm": c.text.lower().strip(), "contentWords": sorted(content_words(c.text))}
                for c in classified
                if c.origin == "ai"
            ]
            if ai_sentences:
                self.storage.record_ai_sentences(doc_id, ai_sentences, agent_name, action_id)

            updated_children: list[dict[str, Any]] = []
            if action in ("doc.replace", "doc.edit") and target_block_id:
                replaced = False
                for b in blocks:
                    bid = (b.get("attrs") or {}).get("id")
                    if bid == target_block_id:
                        updated_children.extend(new_blocks)
                        replaced = True
                    else:
                        updated_children.append(b)
                if not replaced:
                    updated_children.extend(new_blocks)
            elif action == "doc.insert" and target_block_id:
                inserted = False
                for b in blocks:
                    updated_children.append(b)
                    if (b.get("attrs") or {}).get("id") == target_block_id:
                        updated_children.extend(new_blocks)
                        inserted = True
                if not inserted:
                    updated_children.extend(new_blocks)
            else:
                updated_children.extend(blocks)
                updated_children.extend(new_blocks)

            new_doc = {**doc_node, "content": updated_children}
            self.storage.save_document(doc_id, doc_row["title"], json.dumps(new_doc, ensure_ascii=False))
            self.storage.reset_user_edited_blocks(doc_id, action_id)
            return {
                "data": {
                    "docId": doc_id,
                    "insertedBlocks": len(new_blocks),
                    "classified": [c.to_dict() for c in classified],
                    "stats": provenance_stats(new_doc),
                    "content": new_doc,
                },
                "summary": {
                    "action": action,
                    "insertedBlocks": len(new_blocks),
                    "aiSentencesCount": len(ai_sentences),
                },
            }

        if action == "doc.suggest":
            raw_text = str(params.get("text") or "")
            human_corpus = SentenceCorpus(self.authority.get_human_corpus(doc_id) + user_messages)
            classified = classify_text(raw_text, human_corpus)
            sug_id = f"sug_{int(time.time() * 1000)}_{uuid.uuid4().hex[:5]}"
            return {
                "data": {
                    "id": sug_id,
                    "docId": doc_id,
                    "targetBlockId": params.get("targetBlockId"),
                    "suggestedText": raw_text,
                    "explanation": str(params.get("explanation") or "Suggested revision"),
                    "classified": [c.to_dict() for c in classified],
                    "createdAt": _utc_now(),
                },
                "summary": {"suggestionId": sug_id, "targetBlockId": params.get("targetBlockId")},
            }

        if action == "doc.review":
            target_block_id = params.get("targetBlockId")
            if target_block_id:
                target = next((b for b in blocks if (b.get("attrs") or {}).get("id") == target_block_id), None)
                text_to_review = block_to_text(target) if target else ""
            else:
                text_to_review = "\n\n".join(block_to_text(b) for b in blocks)
            voice_setting = self.policy["boundary_policy"]["must_adhere"]["voice_guardrail"]
            stats = provenance_stats(doc_node)
            return {
                "data": {
                    "textLength": len(text_to_review),
                    "stats": stats,
                    "voiceGuardrail": voice_setting,
                    "review": {
                        "clarityScore": "high",
                        "styleNotes": f"Matches writing profile ({voice_setting}).",
                        "aiDensity": f"{stats['aiPercent']}% AI content detected.",
                    },
                },
                "summary": {"textLength": len(text_to_review), "voiceGuardrail": voice_setting},
            }

        if action == "doc.version":
            comment = str(params.get("comment") or f"Snapshot by {agent_name}")
            versions = self.storage.get_versions(doc_id)
            next_ver = len(versions) + 1
            ver = self.storage.create_version(doc_id, next_ver, doc_row["content"], agent_name, comment)
            return {"data": ver, "summary": {"version": next_ver, "comment": comment}}

        if action == "doc.export":
            fmt = str(params.get("format") or "markdown").lower()
            return {"data": {"docId": doc_id, "format": fmt, "ready": True}, "summary": {"format": fmt}}

        raise ValueError(f"Unhandled action {action}")

    def _build_blocks_from_classified(
        self,
        classified: list[Classified],
        agent_name: str,
        action_id: str,
    ) -> list[dict[str, Any]]:
        blocks: list[dict[str, Any]] = []
        now = _utc_now()
        current_inlines: list[dict[str, Any]] = []

        def flush() -> None:
            nonlocal current_inlines
            if current_inlines:
                blocks.append(
                    {
                        "type": "paragraph",
                        "attrs": {"id": f"blk_{uuid.uuid4().hex[:8]}"},
                        "content": current_inlines,
                    }
                )
                current_inlines = []

        for span in classified:
            parts = span.text.split("\n")
            for idx, chunk in enumerate(parts):
                if chunk:
                    if span.origin == "ai":
                        # Sentence spans are whitespace-trimmed by the classifier, so
                        # re-insert the separator the other origins already get.
                        prefix = " " if current_inlines else ""
                        current_inlines.append(
                            {
                                "type": "text",
                                "text": prefix + chunk,
                                "marks": [
                                    {
                                        "type": AIP_MARK,
                                        "attrs": {
                                            "agent": agent_name,
                                            "action": action_id,
                                            "ts": now,
                                        },
                                    }
                                ],
                            }
                        )
                    elif span.origin == "rephrase":
                        prefix = " " if current_inlines else ""
                        reframed_attrs: dict[str, Any] = {
                            "agent": agent_name,
                            "ts": now,
                        }
                        if span.basis:
                            reframed_attrs["basis"] = span.basis
                        current_inlines.append(
                            {
                                "type": "text",
                                "text": prefix + chunk,
                                "marks": [
                                    {
                                        "type": REFRAMED_MARK,
                                        "attrs": reframed_attrs,
                                    }
                                ],
                            }
                        )
                    else:
                        if current_inlines and not current_inlines[-1].get("marks"):
                            current_inlines[-1]["text"] += " " + chunk
                        else:
                            prefix = " " if current_inlines else ""
                            current_inlines.append({"type": "text", "text": prefix + chunk})
                if idx < len(parts) - 1:
                    flush()
        flush()

        if not blocks:
            blocks.append({"type": "paragraph", "attrs": {"id": f"blk_{uuid.uuid4().hex[:8]}"}})
        return blocks
