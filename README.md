# Hermes Writing Studio

Long-form writing canvas plugin for Hermes Desktop with live Noctowl/Hermes integration, hands-free voice dictation, scoped agent editing gates, and non-overridable AI Provenance (`AIP/0.1`).

## Features

- **Route & Split Pane:** Registers `/writing-studio` (`ROUTES_AREA`), a sidebar entry (`SIDEBAR_NAV_AREA`), command palette commands (`PALETTE_AREA`), keyboard shortcuts (`KEYBINDS_AREA`), and a dockable split pane (`panes`) beside live chat.
- **AIP/0.1 Provenance:** Uses the canonical `aiProvenance` ProseMirror mark (`<span data-ai="true" class="aip">`) and deterministic `SentenceCorpus` classifier, interoperable with `byoa-writing-studio`. Client `RemoveMarkStep` filtering and server-side anti-laundering prevent stripping AI marks.
- **Voice Dictation Corpus:** Captures dictation via Hermes streaming STT (`/api/audio/transcribe-stream`), Hermes relay STT (`/api/plugins/writing-studio/audio/transcribe`), or browser Web Speech API fallback. Every dictated utterance is persisted to `SentenceCorpus` so minor fixes and close rephrases stay human-formatted while net-new AI expansions are stamped with `aiProvenance`.
- **Scoped Agent Gating & Audit:** Enforces `policy/boundary-policy.json` (`preserve_user_edits`, approval gating on `doc.replace` > 800 chars, blocked actions, 5000-char cap) with a SHA-256 hash-chained SQLite audit log.
- **Exports:** Exports to Markdown, styled HTML, and OOXML `.docx` via `ctx.os.pickSavePath` + `ctx.rest` with `AIP/0.1` annotations intact.

## Development & Installation

```bash
npm install
npm run typecheck
npm test
npm run test:py
npm run lint:desktop
npm run build
npm run install:hermes
```

`npm run install:hermes` installs:
- `~/.hermes/desktop-plugins/writing-studio/plugin.js`
- `~/.hermes/plugins/writing-studio/` (`plugin.yaml`, `dashboard/`, `policy/`)

To enable the backend router in Hermes, enable `writing-studio` in **Settings ▸ Plugins** or run `hermes plugins enable writing-studio`.

## Shortcuts

- `Mod+Alt+W`: Create a new document in Writing Studio
- `Mod+Alt+D`: Toggle voice dictation in Writing Studio
