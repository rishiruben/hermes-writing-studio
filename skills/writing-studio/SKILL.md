---
name: writing-studio
description: Co-write and edit live drafts in Hermes Desktop's Writing Studio with AIP/0.1 provenance and seamless cross-agent handoffs.
version: 0.1.0
author: rishiruben
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [Writing, Editorial, AIP, Co-Writing, Provenance]
---

# Hermes Writing Studio

Use the `writing_studio_*` tools whenever the user is collaborating with you alongside Hermes Desktop's **Writing Studio** split pane or asks about their active essay/book/article draft.

## Ground Rules

1. **Read the live document directly with tools — never take screenshots.**
   - Call `writing_studio_get_active` or `writing_studio_read` to inspect the active document, exact block IDs (`blk_...`), selected text, human dictations, and shared handoff notes (if plugin tools are deferred, run `tool_search("writing_studio")` first).
   - Do **not** invoke `computer_use` or desktop screenshot tools to look at Writing Studio.
2. **Respect human authorship & AIP/0.1 provenance:**
   - All text inserted or replaced via `writing_studio_insert` / `writing_studio_replace` is automatically classified against the user's dictated `SentenceCorpus` under `AIP/0.1`.
   - Light typo fixes and faithful rephrases of the user's dictated ideas stay human-attributed; net-new expansions are stamped with non-overridable `aiProvenance` attributed to your active agent profile.
   - Manual user edits in a block are protected (`preserve_user_edits`), and replacements over 800 characters automatically queue for user approval in the studio header/rail.
3. **Maintain cross-agent continuity (seamless agent switching):**
   - Documents, dictations, and `doc_handoff_notes` live in the shared cross-profile store.
   - If the user switches to a different bot (e.g., Noctowl -> Alakazam -> Mew) mid-draft, that bot automatically receives `<writing_studio_live_context>` on its first turn.
   - After substantive edits or structural decisions, leave a crisp `writing_studio_add_handoff_note` (or pass `handoff_note` to `writing_studio_insert` / `writing_studio_replace`) noting what changed and what remains.
