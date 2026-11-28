import type React from 'react';
import { useEffect, useRef } from 'react';
import type { Editor } from '@tiptap/react';
import {
  ClearFormatIcon,
  EyeIcon,
  ListBulletIcon,
  ListOrderedIcon,
  MicIcon,
  MicOffIcon,
  QuoteIcon,
  RedoIcon,
  UndoIcon,
} from './Icons.tsx';

interface StudioToolbarProps {
  editor: Editor;
  editorId: string;
  provenanceLens: boolean;
  onToggleProvenanceLens: () => void;
  onClearFormattingSafe: () => void;
  voiceSupported: boolean;
  voiceListening: boolean;
  voiceTranscribing: boolean;
  onToggleVoice: () => void;
}

export const StudioToolbar: React.FC<StudioToolbarProps> = ({
  editor,
  editorId,
  provenanceLens,
  onToggleProvenanceLens,
  onClearFormattingSafe,
  voiceSupported,
  voiceListening,
  voiceTranscribing,
  onToggleVoice,
}) => {
  const toolbarRef = useRef<HTMLDivElement>(null);

  // Roving tabindex fallback only when native `focusgroup` is unavailable
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar || 'focusGroup' in HTMLElement.prototype) return;

    const items = Array.from(bar.querySelectorAll<HTMLButtonElement>('button'));
    if (items.length === 0) return;
    items.forEach((b, i) => {
      b.tabIndex = i === 0 ? 0 : -1;
    });

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && items.includes(target as HTMLButtonElement)) {
        items.forEach((b) => {
          b.tabIndex = b === target ? 0 : -1;
        });
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const current = document.activeElement as HTMLButtonElement | null;
      const idx = current ? items.indexOf(current) : -1;
      if (idx < 0) return;
      const rtl = getComputedStyle(bar).direction === 'rtl';
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + (rtl ? -1 : 1) + items.length) % items.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx + (rtl ? 1 : -1) + items.length) % items.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = items.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        items[nextIdx].focus();
      }
    };

    bar.addEventListener('focusin', onFocusIn);
    bar.addEventListener('keydown', onKeyDown);
    return () => {
      bar.removeEventListener('focusin', onFocusIn);
      bar.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const canUndo = editor.can().undo();
  const canRedo = editor.can().redo();

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="Formatting"
      aria-controls={editorId}
      className="hws-toolbar"
      {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
    >
      <div role="group" aria-label="History" className="hws-toolbar-group">
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Undo"
          title="Undo"
          aria-disabled={!canUndo}
          onClick={() => canUndo && editor.chain().focus().undo().run()}
        >
          <UndoIcon />
        </button>
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Redo"
          title="Redo"
          aria-disabled={!canRedo}
          onClick={() => canRedo && editor.chain().focus().redo().run()}
        >
          <RedoIcon />
        </button>
      </div>

      <span role="separator" aria-orientation="vertical" className="hws-toolbar-sep" />

      <div role="group" aria-label="Headings" className="hws-toolbar-group">
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Heading 1"
          aria-pressed={editor.isActive('heading', { level: 1 })}
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
        >
          H1
        </button>
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Heading 2"
          aria-pressed={editor.isActive('heading', { level: 2 })}
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          H2
        </button>
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Heading 3"
          aria-pressed={editor.isActive('heading', { level: 3 })}
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
        >
          H3
        </button>
      </div>

      <span role="separator" aria-orientation="vertical" className="hws-toolbar-sep" />

      <div role="group" aria-label="Style" className="hws-toolbar-group">
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Bold"
          title="Bold"
          aria-pressed={editor.isActive('bold')}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <strong>B</strong>
        </button>
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Italic"
          title="Italic"
          aria-pressed={editor.isActive('italic')}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <em>I</em>
        </button>
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Inline code"
          title="Inline code"
          aria-pressed={editor.isActive('code')}
          onClick={() => editor.chain().focus().toggleCode().run()}
        >
          &lt;/&gt;
        </button>
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Blockquote"
          title="Blockquote"
          aria-pressed={editor.isActive('blockquote')}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
        >
          <QuoteIcon />
        </button>
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Bullet list"
          title="Bullet list"
          aria-pressed={editor.isActive('bulletList')}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <ListBulletIcon />
        </button>
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Numbered list"
          title="Numbered list"
          aria-pressed={editor.isActive('orderedList')}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          <ListOrderedIcon />
        </button>
        <button
          type="button"
          className="hws-tool-btn"
          aria-label="Clear formatting (keeps AI provenance)"
          title="Clear formatting (keeps AI provenance)"
          onClick={onClearFormattingSafe}
        >
          <ClearFormatIcon />
        </button>
      </div>

      <span role="separator" aria-orientation="vertical" className="hws-toolbar-sep" />

      <div role="group" aria-label="Voice and provenance" className="hws-toolbar-group" style={{ marginLeft: 'auto' }}>
        <button
          type="button"
          className="hws-tool-btn hws-tool-btn--recording"
          aria-pressed={voiceListening}
          aria-disabled={!voiceSupported || voiceTranscribing}
          title={
            !voiceSupported
              ? 'Speech recognition unavailable'
              : voiceListening
              ? 'Stop dictation'
              : 'Dictate into document'
          }
          onClick={() => {
            if (voiceSupported && !voiceTranscribing) onToggleVoice();
          }}
        >
          {voiceListening ? <MicOffIcon /> : <MicIcon />}
          <span>{voiceTranscribing ? 'Transcribing...' : voiceListening ? 'Stop' : 'Dictate'}</span>
        </button>

        <button
          type="button"
          className="hws-tool-btn"
          aria-pressed={provenanceLens}
          aria-label="Toggle AI provenance lens"
          title="Highlight human-authored paragraphs vs. AI sentences"
          onClick={onToggleProvenanceLens}
        >
          <EyeIcon />
          <span>AI lens</span>
        </button>
      </div>
    </div>
  );
};
