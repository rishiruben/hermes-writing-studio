import type React from 'react';
import { useCallback, useEffect, useId, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { RemoveMarkStep } from '@tiptap/pm/transform';
import { atom, useValue } from '@hermes/plugin-sdk';
import { AiProvenance, AIP_MARK, BlockId } from '../shared/aip.ts';
import { outline as extractOutline, provenanceStats, type OutlineItem, type ProvenanceStats } from '../shared/blocks.ts';
import { useStudioVoice } from '../hooks/useStudioVoice.ts';
import { StudioToolbar } from './StudioToolbar.tsx';
import { WandIcon } from './Icons.tsx';

export const $dictateTrigger = atom<number>(0);

export function triggerStudioDictation(): void {
  $dictateTrigger.set($dictateTrigger.get() + 1);
}

const nonOverridableAipKey = new PluginKey('nonOverridableAip');

interface StudioEditorProps {
  docId: string;
  content: Record<string, unknown>;
  onChange: (content: Record<string, unknown>, stats: ProvenanceStats) => void;
  onOutlineChange: (outline: OutlineItem[]) => void;
  onDictationRecorded: (transcript: string) => void;
  onPolishDictated: (transcript: string) => void;
}

export const StudioEditor: React.FC<StudioEditorProps> = ({
  docId,
  content,
  onChange,
  onOutlineChange,
  onDictationRecorded,
  onPolishDictated,
}) => {
  const editorId = useId();
  const dictateSignal = useValue($dictateTrigger);
  const [provenanceLens, setProvenanceLens] = useState(false);
  const [lastDictated, setLastDictated] = useState('');

  const editor = useEditor({
    extensions: [
      AiProvenance,
      BlockId,
      StarterKit.configure({
        link: { openOnClick: false, autolink: true },
      }),
      TableKit.configure({ table: { resizable: false } }),
    ],
    content: content || '<p>Begin drafting or start voice dictation.</p>',
    editorProps: {
      attributes: {
        id: editorId,
        'aria-label': 'Document editor',
      },
    },
    onUpdate: ({ editor: ed }) => {
      const json = ed.getJSON() as Record<string, unknown>;
      const nextStats = provenanceStats(ed.state.doc);
      onChange(json, nextStats);
      onOutlineChange(extractOutline(ed.state.doc));
    },
  });

  // Non-overridable ProseMirror guard: rejects any RemoveMarkStep targeting aiProvenance
  useEffect(() => {
    if (!editor || nonOverridableAipKey.get(editor.state)) return;
    const guard = new Plugin({
      key: nonOverridableAipKey,
      filterTransaction(tr) {
        for (const step of tr.steps) {
          if (step instanceof RemoveMarkStep && step.mark.type.name === AIP_MARK) {
            return false;
          }
        }
        return true;
      },
    });
    const newState = editor.state.reconfigure({
      plugins: [...editor.state.plugins, guard],
    });
    editor.view.updateState(newState);
  }, [editor]);

  // Sync external document updates (initial load, backend restoration, agent edits)
  useEffect(() => {
    if (!editor || !content) return;
    const cur = JSON.stringify(editor.getJSON());
    const next = JSON.stringify(content);
    if (cur !== next) {
      editor.commands.setContent(content, { emitUpdate: false });
      onOutlineChange(extractOutline(editor.state.doc));
    }
  }, [content, editor, onOutlineChange]);

  const handleVoiceFinal = useCallback(
    (transcript: string) => {
      if (editor) {
        const { from } = editor.state.selection;
        const prevChar = from > 1 ? editor.state.doc.textBetween(from - 1, from, '\n') : '';
        const needsSpace = prevChar.length > 0 && !/\s/.test(prevChar);
        editor
          .chain()
          .focus()
          .insertContent(needsSpace ? ` ${transcript}` : transcript)
          .run();
      }
      setLastDictated((prev) => (prev ? `${prev} ${transcript}` : transcript));
      onDictationRecorded(transcript);
    },
    [editor, onDictationRecorded]
  );

  const voice = useStudioVoice({ onFinalTranscript: handleVoiceFinal });

  // Respond to global command palette / keybind dictation trigger
  useEffect(() => {
    if (dictateSignal > 0) {
      voice.toggle();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dictateSignal]);

  // Reset voice dictation preview on document switch
  useEffect(() => {
    setLastDictated('');
  }, [docId]);

  const clearFormattingSafe = useCallback(() => {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    let tr = editor.state.tr;
    editor.state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.isText) {
        for (const mark of node.marks) {
          if (mark.type.name !== AIP_MARK) {
            tr = tr.removeMark(pos, pos + node.nodeSize, mark);
          }
        }
      }
    });
    editor.view.dispatch(tr);
  }, [editor]);

  if (!editor) return null;

  const showVoiceStrip = voice.isListening || voice.isTranscribing || Boolean(voice.error) || Boolean(lastDictated);

  return (
    <div className="hws-main">
      <StudioToolbar
        editor={editor}
        editorId={editorId}
        provenanceLens={provenanceLens}
        onToggleProvenanceLens={() => setProvenanceLens((v) => !v)}
        onClearFormattingSafe={clearFormattingSafe}
        voiceSupported={voice.isSupported}
        voiceListening={voice.isListening}
        voiceTranscribing={voice.isTranscribing}
        onToggleVoice={voice.toggle}
      />

      {showVoiceStrip && (
        <div className="hws-voice-strip">
          <div className="hws-voice-text">
            {voice.error ? (
              <span role="alert" style={{ color: 'var(--hws-danger)', fontWeight: 500 }}>
                {voice.error}
              </span>
            ) : voice.isTranscribing ? (
              <span aria-live="polite" style={{ color: 'var(--hws-fg-muted)' }}>
                Transcribing recording...
              </span>
            ) : voice.isListening ? (
              <>
                <span className="hws-voice-dot" aria-hidden="true" />
                <span aria-live="polite" style={{ color: 'var(--hws-fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {voice.interimTranscript || `Listening (${voice.engine})...`}
                </span>
              </>
            ) : (
              <span style={{ color: 'var(--hws-fg-muted)' }}>Dictation saved to human corpus</span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexShrink: 0 }}>
            {voice.isListening && (
              <button type="button" className="hws-btn" onClick={voice.stop}>
                Stop
              </button>
            )}
            {!voice.isListening && !voice.isTranscribing && lastDictated && (
              <button
                type="button"
                className="hws-btn hws-btn-primary"
                onClick={() => {
                  const text = lastDictated;
                  setLastDictated('');
                  onPolishDictated(text);
                }}
              >
                <WandIcon />
                <span>Polish with Noctowl</span>
              </button>
            )}
            {!voice.isListening && (lastDictated || voice.error) && (
              <button
                type="button"
                className="hws-btn hws-btn-ghost"
                onClick={() => {
                  setLastDictated('');
                  voice.clearError();
                }}
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      <div className="hws-canvas-scroll hws-tiptap-wrap" data-provenance-lens={provenanceLens ? 'true' : 'false'}>
        <EditorContent editor={editor} />
      </div>
    </div>
  );
};
