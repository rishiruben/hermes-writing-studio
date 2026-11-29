import type React from 'react';
import { useEffect, useId, useState } from 'react';
import { atom, host, useValue } from '@hermes/plugin-sdk';
import { clearStudioFocus, sendStudioFocus } from '../api/studio-api.ts';
import { useDocumentState } from '../hooks/useDocumentState.ts';
import { ApprovalsAuditDialog } from './ApprovalsAuditDialog.tsx';
import { ExportDialog } from './ExportDialog.tsx';
import {
  ColumnsIcon,
  DownloadIcon,
  HistoryIcon,
  MaximizeIcon,
  PanelRightIcon,
  PlusIcon,
  ShieldIcon,
} from './Icons.tsx';
import { NoctowlRail } from './NoctowlRail.tsx';
import { StudioEditor, type HeadingFocusRequest } from './StudioEditor.tsx';
import { VersionsDialog } from './VersionsDialog.tsx';

export const $exportDialogSignal = atom<number>(0);

export function triggerExportDialog(): void {
  $exportDialogSignal.set($exportDialogSignal.get() + 1);
}

interface WritingStudioSurfaceProps {
  mode: 'page' | 'pane';
  onOpenFull: () => void;
  onOpenSplit: () => void;
}

export const WritingStudioSurface: React.FC<WritingStudioSurfaceProps> = ({
  mode,
  onOpenFull,
  onOpenSplit,
}) => {
  const docSelectId = useId();
  const exportSignal = useValue($exportDialogSignal);
  const activeSession = useValue(host.state.focusedStoredSessionId);
  const activeProfile = useValue(host.state.profile);

  const state = useDocumentState();
  const [auditOpen, setAuditOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(true);
  const [selectionText, setSelectionText] = useState('');
  const [focusHeading, setFocusHeading] = useState<HeadingFocusRequest | null>(null);

  useEffect(() => {
    if (exportSignal > 0) {
      setExportOpen(true);
    }
  }, [exportSignal]);

  // Publish live focus state + selection to shared backend so any agent immediately sees this document
  useEffect(() => {
    const publish = () => {
      void sendStudioFocus({
        docId: state.docId,
        title: state.title,
        mode,
        selectionText,
        activeProfile: activeProfile || '',
      }).catch(() => undefined);
    };

    const debounce = window.setTimeout(publish, 300);
    const heartbeat = window.setInterval(publish, 25_000);
    return () => {
      window.clearTimeout(debounce);
      window.clearInterval(heartbeat);
    };
  }, [state.docId, state.title, mode, selectionText, activeProfile]);

  useEffect(() => {
    return () => {
      void clearStudioFocus().catch(() => undefined);
    };
  }, []);

  const stagePromptInChat = async (prompt: string, statusNotice: string) => {
    const delivered = await host.composer.setDraft(activeSession ?? null, prompt);
    if (delivered) {
      host.composer.focus(activeSession ?? null);
      state.setStatusMessage(statusNotice);
      return;
    }

    if (mode === 'page') {
      onOpenSplit();
      window.setTimeout(() => {
        const sid = host.state.focusedStoredSessionId.get();
        void host.composer.setDraft(sid ?? null, prompt).then((ok) => {
          if (ok) {
            host.composer.focus(sid ?? null);
          }
        });
      }, 280);
      return;
    }

    host.notify({
      kind: 'info',
      title: 'Writing Studio',
      message: 'Focus a chat pane alongside Writing Studio to send prompts to your agent.',
    });
  };

  const handleSendInstructionToChat = (instruction: string) => {
    const prompt = [
      `[Writing Studio document "${state.title}" (${state.docId})]`,
      instruction,
      'Use `writing_studio_read` first to inspect exact block IDs, and apply edits through `writing_studio_insert` / `writing_studio_replace` under AIP/0.1.',
    ].join('\n\n');
    void stagePromptInChat(prompt, 'Prompt drafted into chat.');
  };

  const handlePolishDictated = (transcript: string) => {
    const prompt = [
      `Polish this freshly dictated passage from "${state.title}" (${state.docId}) while preserving my exact ideas:`,
      '',
      `"${transcript}"`,
      '',
      'Fix grammar or light phrasing only where needed; apply with `writing_studio_insert` or `writing_studio_replace` so net-new additions keep AIP/0.1 provenance.',
    ].join('\n');
    void stagePromptInChat(prompt, 'Dictated passage staged in chat.');
  };

  return (
    <div className="hws-root">
      <header className="hws-header">
        <div className="hws-header-left">
          <label htmlFor={docSelectId} className="hws-visually-hidden">
            Active document
          </label>
          <select
            id={docSelectId}
            className="hws-doc-select"
            value={state.docId}
            onChange={(e) => state.selectDoc(e.target.value)}
          >
            {state.documents.length === 0 ? (
              <option value={state.docId}>{state.title || 'Untitled Draft'}</option>
            ) : (
              state.documents.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title || 'Untitled Draft'}
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            className="hws-btn hws-btn-icon"
            aria-label="New document"
            title="New document"
            onClick={() => void state.handleNewDocument()}
          >
            <PlusIcon />
          </button>

          <span className="hws-stat-pill" title="AIP/0.1 Provenance Ratio">
            {state.stats.words}w &middot; {state.stats.aiPercent}% AI
            {state.stats.pastedWords > 0 ? ` · ${state.stats.pastedPercent}% pasted` : ''}
          </span>
        </div>

        <div className="hws-header-actions">
          {state.pendingApprovals.length > 0 && (
            <button
              type="button"
              className="hws-btn"
              style={{ borderColor: 'rgba(245, 158, 11, 0.55)', color: '#f59e0b' }}
              title="Review pending agent approvals"
              onClick={() => setAuditOpen(true)}
            >
              <ShieldIcon />
              <span>{state.pendingApprovals.length} pending</span>
            </button>
          )}

          <button type="button" className="hws-btn" aria-label="Snapshots" title="Snapshots" onClick={() => setVersionsOpen(true)}>
            <HistoryIcon />
            <span className="hws-btn-label">Snapshots</span>
          </button>

          <button type="button" className="hws-btn" aria-label="Audit log" title="Audit log" onClick={() => setAuditOpen(true)}>
            <ShieldIcon />
            <span className="hws-btn-label">Audit</span>
          </button>

          <button type="button" className="hws-btn hws-btn-primary" aria-label="Export" title="Export" onClick={() => setExportOpen(true)}>
            <DownloadIcon />
            <span className="hws-btn-label">Export</span>
          </button>

          {mode === 'page' && (
            <button
              type="button"
              className="hws-btn hws-btn-icon"
              aria-pressed={railOpen}
              aria-label="Toggle agent & outline sidebar"
              title="Toggle agent & outline sidebar"
              onClick={() => setRailOpen((v) => !v)}
            >
              <PanelRightIcon />
            </button>
          )}

          {mode === 'page' ? (
            <button
              type="button"
              className="hws-btn"
              title="Open Writing Studio side-by-side with agent chat"
              onClick={onOpenSplit}
            >
              <ColumnsIcon />
              <span className="hws-btn-label">Split with chat</span>
            </button>
          ) : (
            <button
              type="button"
              className="hws-btn"
              title="Expand Writing Studio to full screen"
              onClick={onOpenFull}
            >
              <MaximizeIcon />
              <span className="hws-btn-label">Full screen</span>
            </button>
          )}
        </div>
      </header>

      <div className="hws-body">
        <StudioEditor
          docId={state.docId}
          title={state.title}
          content={state.content}
          stats={state.stats}
          saveState={state.saveState}
          focusHeadingRequest={focusHeading}
          onTitleChange={state.handleTitleChange}
          onChange={state.handleEditorChange}
          onOutlineChange={state.setOutline}
          onSelectionChange={setSelectionText}
          onDictationRecorded={(t) => void state.handleDictationRecorded(t)}
          onPolishDictated={handlePolishDictated}
        />

        {mode === 'page' && railOpen && (
          <NoctowlRail
            docId={state.docId}
            content={state.content}
            outline={state.outline}
            dictationCount={state.dictationCount}
            pendingApprovals={state.pendingApprovals}
            handoffNotes={state.handoffNotes}
            context={state.context}
            backendOnline={state.backendOnline}
            onAgentAction={state.handleAgentAction}
            onResolveApproval={state.handleResolveApproval}
            onAddHandoffNote={state.handleAddHandoffNote}
            onSelectHeading={(item) =>
              setFocusHeading({ id: item.id, text: item.text, seq: Date.now() })
            }
            onSendToChat={handleSendInstructionToChat}
            onStatus={state.setStatusMessage}
          />
        )}
      </div>

      <p role="status" className="hws-visually-hidden">
        {state.statusMessage || (state.saveState === 'saved' ? 'Document saved.' : '')}
      </p>

      <ApprovalsAuditDialog isOpen={auditOpen} onClose={() => setAuditOpen(false)} docId={state.docId} />
      <VersionsDialog
        isOpen={versionsOpen}
        onClose={() => setVersionsOpen(false)}
        docId={state.docId}
        onRestored={() => void state.reloadDoc()}
      />
      <ExportDialog
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
        docId={state.docId}
        title={state.title}
        content={state.content}
        onExported={(msg) => {
          state.setStatusMessage(msg);
          host.notify({ kind: 'success', title: 'Writing Studio', message: msg });
        }}
      />
    </div>
  );
};
