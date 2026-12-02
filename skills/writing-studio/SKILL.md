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

1. **Read and edit directly with `writing_studio_*` tools — stay fast:**
   - Call `writing_studio_get_active` or `writing_studio_read` to inspect the active document, exact block IDs (`blk_...`), selected text, human dictations, and shared handoff notes (if plugin tools are deferred, run `tool_search("writing_studio")` first).
   - **Trust the `writing_studio_*` tool responses.** Do **not** inspect plugin source code, `studio.db`, or backend files with `terminal`/`read_file`/`execute_code`, do **not** run `computer_use`/screenshots, and do **not** create extra skills via `skill_manage` — just read, edit, and reply.
2. **Respect human ideas, reframing, & three-tier provenance (`AIP/0.1`):**
   - You **can** polish, rewrite, or reframe user-typed or dictated blocks using `writing_studio_replace` (user blocks are not immutable). Pass `edits: [{ target_block_id, text }, ...]` to update multiple blocks in one call instead of calling `writing_studio_replace` repeatedly.
   - All text inserted or replaced via `writing_studio_insert` / `writing_studio_replace` is automatically classified against the user's dictated/typed `SentenceCorpus`:
     - Faithful corrections or voice-reframed versions of the user's core concepts stay **human-attributed** (`humanReframed` mark).
     - Net-new AI expansions or transitions are stamped with non-overridable `aiProvenance` attributed to your active agent profile.
     - Copy-pasted external text is flagged separately (`pastedProvenance`) and excluded from human attribution.
   - Replacements over 800 characters automatically queue for user approval in the studio header/rail.
3. **Maintain editorial continuity:**
   - Documents, dictations, and `doc_handoff_notes` are stored per active profile by default (and can be shared across profiles when the `shared_profiles` plugin setting is turned on for those profiles).
   - While Writing Studio is focused, the active agent automatically receives `<writing_studio_live_context>` on each turn.
   - After substantive edits or structural decisions, leave a crisp `writing_studio_add_handoff_note` (or pass `handoff_note` to `writing_studio_insert` / `writing_studio_replace`) noting what changed and what remains.
