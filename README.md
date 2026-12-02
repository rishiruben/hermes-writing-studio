# Hermes Writing Studio

**Co-write long-form essays, articles, and books inside Hermes Desktop — with shared cross-agent memory, voice dictation, and verifiable three-tier authorship provenance (`AIP/0.1`).**

Most AI writing tools trap you in a chatbox. Every time you ask for an edit, you lose your place in the draft; every time you switch agents, the new agent starts blind; and once an AI touches your paragraph, there is no honest record of what came from your mind versus what the model invented.

**Hermes Writing Studio** docks a distraction-free editorial canvas right next to your Hermes chat — or expands into a full-screen studio — where **any** Hermes agent can read, edit, and reframe your draft live while preserving cryptographic and visual attribution of who authored what.

![Hermes Writing Studio split-pane co-writing with Human Reframed and AI Provenance](assets/studio-human-reframed.jpg)

---

## Screenshots

| Full-Screen Studio & Voice Dictation Corpus | `>800`-Character Approval Gate |
| :---: | :---: |
| ![Full-Screen Studio & Dictation](assets/studio-full-dictation.jpg) | ![Approval Gate in Split Pane](assets/studio-approval-gate.jpg) |
| *Dictate rough thoughts directly into the human corpus (`0% AI`), then click **Polish with Agent**.* | *Large replacements (`>800` chars) automatically pause as pending approvals instead of overwriting silently.* |

| Human Idea (Voice Reframed) | Non-Overridable `AIP/0.1` AI Provenance |
| :---: | :---: |
| ![Human Reframed Tooltip](assets/studio-human-reframed.jpg) | ![AI-Origin Tooltip](assets/studio-ai-provenance.jpg) |
| *Reframed dictated concepts keep human attribution with an emerald dotted underline and hover tooltip.* | *Net-new AI phrasing is stamped with non-overridable indigo `AI` badges and agent attribution.* |

---

## Why Writing Studio?

- **Side-by-Side & Full-Screen Editorial Canvas:** Draft in a serif TipTap canvas (`H1–H3`, lists, blockquotes, tables, code, clean formatting) docked beside your active Hermes chat or expanded to full view.
- **Profile-Isolated by Default, Opt-In Cross-Profile Handoffs:** By default, each Hermes profile stores its own isolated documents, voice dictations, and `doc_handoff_notes` under its active profile home (`<HERMES_HOME>/writing-studio/studio.db`, resolved via `get_hermes_home()`). When Writing Studio is open, `pre_llm_call` injects `<writing_studio_live_context>` (active draft, outline, current text selection, recent dictations, and handoff notes) for the active profile. Turn on the per-profile `shared_profiles` plugin setting (`plugins.entries.writing-studio.settings.shared_profiles: true`, off by default) to explicitly opt in to sharing drafts and live context across profiles when switching agents mid-draft; `db_path` sets an explicit database path. Both are read per profile, never from process-wide environment variables.
- **Voice Dictation as First-Class Human Authorship:** Speak your rough thoughts directly into the studio (transcribed by Hermes' own speech-to-text; no third-party API). Every dictated utterance is stored in `SentenceCorpus` as a first-class human idea.
- **Agents Can Reframe Your Ideas Without Stealing Credit:** Agents aren't locked out of user blocks. Ask an agent to tighten, polish, or reframe your dictated thoughts into another voice — as long as the core concepts match your `SentenceCorpus`, the prose **stays human-attributed** and is subtly marked `humanReframed`.
- **Three-Tier `AIP/0.1` Provenance (Non-Overridable):**
  | Tier | Visual Marker | Attribution | How It Happens |
  | :--- | :--- | :--- | :--- |
  | **Human / Reframed** | Clean text (or emerald dotted underline when voice-reframed) | `humanWords` (`0% AI`) | Typed directly, dictated, or agent-reframed from your dictated/typed concepts |
  | **AI-Generated** | Indigo highlight + `AI` badge (`data-ai="true"`) | `aiWords` | Net-new prose, expansions, or filler introduced by an agent (non-overridable `RemoveMarkStep` guard + server-side anti-laundering) |
  | **Copy-Pasted** | Amber highlight + `Pasted` badge (`data-pasted="true"`) | `pastedWords` (excluded from `humanWords`) | External text pasted into the editor — flagged separately because its origin cannot be verified |
- **Fast Batch Edits & Safety Gates:** Agents can rewrite multiple blocks in a single `writing_studio_replace` batch call (`edits: [...]`), while replacements over `800` characters pause for your **Accept / Reject** approval. Every document mutation is recorded in a **SHA-256 hash-chained audit log** with full version snapshots.
- **Portable Provenance Exports:** Export to **Markdown**, **HTML**, or **DOCX** with `AIP/0.1` metadata headers and inline human/reframed/AI/pasted provenance tags intact.

---

## How It Works

```mermaid
flowchart LR
  User["Writer (Type / Dictate / Paste)"] --> Canvas["Writing Studio Canvas (desktop/plugin.js)"]
  Canvas -->|"Live sync + Focus heartbeat"| API["Dashboard API (dashboard/plugin_api.py)"]
  API --> DB[("Profile SQLite Store (<HERMES_HOME>/writing-studio/studio.db)")]
  DB -->|"pre_llm_call (<writing_studio_live_context>)"| AgentA["Active Agent Profile"]
  DB -.->|"Opt-in (shared_profiles setting)"| AgentB["Other Agent Profiles"]
  AgentA -->|"writing_studio_read / replace (batch) / insert"| Authority["DocumentAuthority + AIP/0.1 Classifier"]
  Authority -->|"Human / Reframed / AI / Pasted + SHA-256 Audit"| DB
```

---

## Installation

### From the Hermes Plugin Catalog *(once PR #161605 is merged)*
```bash
hermes plugins install writing-studio
hermes plugins enable writing-studio
```

### From Source (Local or Remote SSH Gateway)
```bash
git clone https://github.com/rishiruben/hermes-writing-studio.git
cd hermes-writing-studio
npm install
npm run build
npm run install:hermes
# Optional: deploy to a remote Hermes host over SSH
node scripts/install-local.mjs --ssh user@your-hermes-host
```

Then enable **Writing Studio** in Hermes Desktop (**Capabilities ▸ Plugins**) or run `hermes plugins enable writing-studio`.

---

## Agent Tools & Shortcuts

- **7 Native Tools:** `writing_studio_get_active`, `writing_studio_list_documents`, `writing_studio_read`, `writing_studio_insert`, `writing_studio_replace` (supports single or batch `edits`), `writing_studio_create_document`, `writing_studio_add_handoff_note`
- **1 Hook:** `pre_llm_call` (context injection only while Writing Studio is actively focused; zero overhead on unrelated chats)
- **Keyboard Shortcuts:**
  - `Mod+Alt+W` — Create a new document in Writing Studio
  - `Mod+Alt+D` — Toggle voice dictation in Writing Studio

---

## Development & Verification

```bash
npm run typecheck
npm test
npm run test:py
npm run lint:desktop
```

## License

MIT
