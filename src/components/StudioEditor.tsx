import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { RemoveMarkStep } from '@tiptap/pm/transform';
import { atom, useValue } from '@hermes/plugin-sdk';
import {
  AiProvenance,
  AIP_MARK,
  BlockId,
  HumanReframed,
  PASTED_MARK,
  PastedProvenance,
  REFRAMED_MARK,
} from '../shared/aip.ts';
import { outline as extractOutline, provenanceStats, type OutlineItem, type ProvenanceStats } from '../shared/blocks.ts';
import { useStudioVoice } from '../hooks/useStudioVoice.ts';
import { StudioToolbar } from './StudioToolbar.tsx';
import { WandIcon } from './Icons.tsx';

export const $dictateTrigger = atom<number>(0);

export function triggerStudioDictation(): void {
  $dictateTrigger.set($dictateTrigger.get() + 1);
}

const nonOverridableAipKey = new PluginKey('nonOverridableAip');

export interface HeadingFocusRequest {
  id: string | null;
  text: string;
  seq: number;
}

interface StudioEditorProps {
  docId: string;
  title: string;
  content: Record<string, unknown>;
  stats: ProvenanceStats;
  saveState: 'idle' | 'saving' | 'saved' | 'error';
  focusHeadingRequest?: HeadingFocusRequest | null;
  onTitleChange: (title: string) => void;
  onChange: (content: Record<string, unknown>, stats: ProvenanceStats) => void;
  onOutlineChange: (outline: OutlineItem[]) => void;
  onSelectionChange?: (selectedText: string) => void;
  onDictationRecorded: (transcript: string) => void;
  onPolishDictated: (transcript: string) => void;
}

export const StudioEditor: React.FC<StudioEditorProps> = ({
  docId,
  title,
  content,
  stats,
  saveState,
  focusHeadingRequest,
  onTitleChange,
  onChange,
  onOutlineChange,
  onSelectionChange,
  onDictationRecorded,
  onPolishDictated,
}) => {
  const editorId = useId();
  const titleInputId = useId();
  const dictateSignal = useValue($dictateTrigger);
  const [provenanceLens, setProvenanceLens] = useState(false);
  const [lastDictated, setLastDictated] = useState('');
  const selectionCbRef = useRef(onSelectionChange);
  selectionCbRef.current = onSelectionChange;

  const editor = useEditor({
    extensions: [
      AiProvenance,
      HumanReframed,
      PastedProvenance,
      BlockId,
      StarterKit.configure({
        link: { openOnClick: false, autolink: true },
      }),
      TableKit.configure({ table: { resizable: false } }),
    ],
    content: content || '',
    editorProps: {
      attributes: {
        id: editorId,
        'aria-label': 'Document editor',
      },
      handlePaste(view, _event, slice) {
        const pastedMarkType = view.state.schema.marks[PASTED_MARK];
        if (!pastedMarkType) return false;
        const pastedMark = pastedMarkType.create({
          ts: new Date().toISOString(),
          chars: slice.content.textBetween(0, slice.content.size, ' ').length,
        });
        const stampNode = (node: PMNode): PMNode => {
          if (node.isText) {
            const hasProtected = node.marks.some(
              (m) => m.type.name === AIP_MARK || m.type.name === PASTED_MARK
            );
            if (hasProtected) return node;
            return node.mark([...node.marks, pastedMark]);
          }
          if (node.content.size > 0) {
            const children: PMNode[] = [];
            node.content.forEach((child) => children.push(stampNode(child)));
            return node.copy(Fragment.fromArray(children));
          }
          return node;
        };
        const children: PMNode[] = [];
        slice.content.forEach((child) => children.push(stampNode(child)));
        const stampedSlice = new Slice(Fragment.fromArray(children), slice.openStart, slice.openEnd);
        view.dispatch(view.state.tr.replaceSelection(stampedSlice).scrollIntoView());
        return true;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const json = ed.getJSON() as Record<string, unknown>;
      const nextStats = provenanceStats(ed.state.doc);
      onChange(json, nextStats);
      onOutlineChange(extractOutline(ed.state.doc));
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { from, to } = ed.state.selection;
      const text = from < to ? ed.state.doc.textBetween(from, to, ' ').slice(0, 600) : '';
      selectionCbRef.current?.(text);
    },
  });

  // Non-overridable ProseMirror guard: rejects any RemoveMarkStep targeting aiProvenance or pastedProvenance
  useEffect(() => {
    if (!editor || nonOverridableAipKey.get(editor.state)) return;
    const guard = new Plugin({
      key: nonOverridableAipKey,
      filterTransaction(tr) {
        for (const step of tr.steps) {
          if (
            step instanceof RemoveMarkStep &&
            (step.mark.type.name === AIP_MARK || step.mark.type.name === PASTED_MARK)
          ) {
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

  // Scroll/focus requested outline heading inside TipTap
  useEffect(() => {
    if (!editor || !focusHeadingRequest) return;
    let targetPos: number | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'heading') return true;
      if (focusHeadingRequest.id && node.attrs.id === focusHeadingRequest.id) {
        targetPos = pos + 1;
        return false;
      }
      if (targetPos === null && node.textContent === focusHeadingRequest.text) {
        targetPos = pos + 1;
      }
      return true;
    });
    if (targetPos !== null) {
      editor.chain().focus().setTextSelection(targetPos).scrollIntoView().run();
    }
  }, [editor, focusHeadingRequest]);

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
          if (
            mark.type.name !== AIP_MARK &&
            mark.type.name !== PASTED_MARK &&
            mark.type.name !== REFRAMED_MARK
          ) {
            tr = tr.removeMark(pos, pos + node.nodeSize, mark);
          }
        }
      }
    });
    editor.view.dispatch(tr);
  }, [editor]);

  if (!editor) return null;

  const showVoiceStrip = voice.isListening || voice.isTranscribing || Boolean(voice.error) || Boolean(lastDictated);
  const saveLabel = saveState === 'saving' ? 'Saving...' : saveState === 'error' ? 'Offline' : 'Saved';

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
                <span
                  aria-live="polite"
                  style={{
                    color: voice.interimTranscript ? 'var(--hws-fg)' : 'var(--hws-fg-muted)',
                    fontStyle: voice.interimTranscript ? 'italic' : 'normal',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {voice.interimTranscript ||
                    (voice.engine === 'hermes-relay' ? 'Recording audio for transcription...' : 'Listening live — speak now...')}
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
                <span>Polish with Agent</span>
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
        <div className="hws-page-header">
          <label htmlFor={titleInputId} className="hws-visually-hidden">
            Document title
          </label>
          <input
            id={titleInputId}
            type="text"
            className="hws-page-title"
            value={title}
            placeholder="Untitled draft"
            onChange={(e) => onTitleChange(e.target.value)}
          />
          <div className="hws-page-meta">
            <span>{stats.words} words</span>
            <span aria-hidden="true">&middot;</span>
            <span>{stats.humanWords} human / {stats.aiWords} AI ({stats.aiPercent}%)</span>
            {stats.pastedWords > 0 && (
              <>
                <span aria-hidden="true">&middot;</span>
                <span>{stats.pastedWords} pasted ({stats.pastedPercent}%)</span>
              </>
            )}
            <span aria-hidden="true">&middot;</span>
            <span>{saveLabel}</span>
          </div>
        </div>

        <EditorContent editor={editor} />
      </div>
    </div>
  );
};
