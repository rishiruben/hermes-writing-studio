import type React from 'react';
import { useEffect, useId, useState } from 'react';
import { atom, host, useValue } from '@hermes/plugin-sdk';
import { useDocumentState } from '../hooks/useDocumentState.ts';
import { ApprovalsAuditDialog } from './ApprovalsAuditDialog.tsx';
import { ExportDialog } from './ExportDialog.tsx';
import { DownloadIcon, HistoryIcon, PlusIcon, ShieldIcon } from './Icons.tsx';
import { NoctowlRail } from './NoctowlRail.tsx';
import { StudioEditor } from './StudioEditor.tsx';
import { VersionsDialog } from './VersionsDialog.tsx';

export const $exportDialogSignal = atom<number>(0);

export function triggerExportDialog(): void {
  $exportDialogSignal.set($exportDialogSignal.get() + 1);
}

interface WritingStudioSurfaceProps {
  mode: 'page' | 'pane';
}

export const WritingStudioSurface: React.FC<WritingStudioSurfaceProps> = ({ mode }) => {
  const docSelectId = useId();
  const titleInputId = useId();
  const exportSignal = useValue($exportDialogSignal);
  const activeSession = useValue(host.state.focusedStoredSessionId);

  const state = useDocumentState();
  const [auditOpen, setAuditOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  useEffect(() => {
    if (exportSignal > 0) {
      setExportOpen(true);
    }
  }, [exportSignal]);

  const handlePolishDictated = async (transcript: string) => {
    const prompt = [
      `Polish this freshly dictated passage from "${state.title}" (${state.docId}) while preserving my exact ideas:`,
      '',
      `"${transcript}"`,
      '',
      'Fix grammar or light phrasing only where needed; any net-new transitions or expansions must stay separable for AIP/0.1 attribution.',
    ].join('\n');

    const ok = await host.composer.setDraft(activeSession ?? null, prompt);
    if (ok) {
      host.composer.focus(activeSession ?? null);
      state.setStatusMessage('Dictated passage staged in Noctowl chat.');
    } else {
      host.notify({
        kind: 'info',
        title: 'Writing Studio',
        message: 'Open a chat pane alongside Writing Studio to polish with Noctowl.',
      });
    }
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
              <option value={state.docId}>{state.title}</option>
            ) : (
              state.documents.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))
            )}
          </select>

          <label htmlFor={titleInputId} className="hws-visually-hidden">
            Document title
          </label>
          <input
            id={titleInputId}
            type="text"
            className="hws-title-input"
            value={state.title}
            onChange={(e) => state.handleTitleChange(e.target.value)}
          />
        </div>

        <div className="hws-header-actions">
          <span className="hws-stat-pill" title="AIP/0.1 Provenance Ratio">
            {state.stats.words} words | {state.stats.aiPercent}% AI
          </span>

          <button type="button" className="hws-btn" title="New document" onClick={() => void state.handleNewDocument()}>
            <PlusIcon />
            <span>New</span>
          </button>

          <button type="button" className="hws-btn" title="Snapshots" onClick={() => setVersionsOpen(true)}>
            <HistoryIcon />
            <span>Snapshots</span>
          </button>

          <button type="button" className="hws-btn" title="Audit log" onClick={() => setAuditOpen(true)}>
            <ShieldIcon />
            <span>Audit</span>
          </button>

          <button type="button" className="hws-btn hws-btn-primary" onClick={() => setExportOpen(true)}>
            <DownloadIcon />
            <span>Export</span>
          </button>

          {mode === 'page' ? (
            <button
              type="button"
              className="hws-btn"
              onClick={() => {
                host.undismissPane?.('writing-studio:canvas');
                host.revealPane?.('writing-studio:canvas');
                host.navigate('/');
              }}
            >
              Dock split pane
            </button>
          ) : (
            <button type="button" className="hws-btn" onClick={() => host.navigate('/writing-studio')}>
              Full view
            </button>
          )}
        </div>
      </header>

      <div className="hws-body">
        <StudioEditor
          docId={state.docId}
          content={state.content}
          onChange={state.handleEditorChange}
          onOutlineChange={state.setOutline}
          onDictationRecorded={(t) => void state.handleDictationRecorded(t)}
          onPolishDictated={(t) => void handlePolishDictated(t)}
        />

        {mode === 'page' && (
          <NoctowlRail
            docId={state.docId}
            title={state.title}
            outline={state.outline}
            dictationCount={state.dictationCount}
            pendingApprovals={state.pendingApprovals}
            context={state.context}
            backendOnline={state.backendOnline}
            onAgentAction={state.handleAgentAction}
            onResolveApproval={state.handleResolveApproval}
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
