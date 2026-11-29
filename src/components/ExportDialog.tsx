import type React from 'react';
import { useId, useState } from 'react';
import { exportDocumentRemote, getStudioOs } from '../api/studio-api.ts';
import { exportHtmlClient, exportMarkdownClient } from '../shared/export-client.ts';
import { sharedSchema } from '../shared/schema.ts';
import { CloseIcon, DownloadIcon } from './Icons.tsx';
import { ModalDialog } from './ModalDialog.tsx';

interface ExportDialogProps {
  isOpen: boolean;
  onClose: () => void;
  docId: string;
  title: string;
  content: Record<string, unknown>;
  onExported: (message: string) => void;
}

type ExportFormat = 'markdown' | 'html' | 'docx';

const FORMAT_META: Record<ExportFormat, { label: string; ext: string; filterName: string }> = {
  markdown: { label: 'Markdown (AIP/0.1 tags)', ext: 'md', filterName: 'Markdown' },
  html: { label: 'Styled HTML (AIP/0.1 badge & tint)', ext: 'html', filterName: 'HTML' },
  docx: { label: 'Microsoft Word (.docx with AI shading)', ext: 'docx', filterName: 'Word Document' },
};

function triggerBrowserDownload(filename: string, mimeType: string, content: string, encoding: 'utf-8' | 'base64') {
  const blob =
    encoding === 'base64'
      ? new Blob([Uint8Array.from(atob(content), (c) => c.charCodeAt(0))], { type: mimeType })
      : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const ExportDialog: React.FC<ExportDialogProps> = ({
  isOpen,
  onClose,
  docId,
  title,
  content,
  onExported,
}) => {
  const titleId = useId();
  const formatSelectId = useId();
  const [format, setFormat] = useState<ExportFormat>('markdown');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleExport = async () => {
    setBusy(true);
    setError(null);
    const meta = FORMAT_META[format];
    const slug = (title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'document');
    const os = getStudioOs();

    try {
      const savePath = os
        ? await os.pickSavePath({
            title: `Export ${meta.filterName}`,
            defaultPath: `${slug}.${meta.ext}`,
            filters: [{ name: meta.filterName, extensions: [meta.ext] }],
          })
        : null;

      try {
        let res = await exportDocumentRemote(docId, format, savePath ?? undefined).catch(async (err) => {
          // On remote SSH backends, local Mac savePath isn't writable on the Linux host;
          // retry without outputPath so the backend streams the file bytes back to the client.
          if (savePath) {
            return exportDocumentRemote(docId, format);
          }
          throw err;
        });
        if (res.path) {
          onExported(`Exported ${res.filename} to ${res.path}.`);
          if (os) void os.revealPath(res.path);
        } else if (res.content) {
          triggerBrowserDownload(res.filename, res.mimeType, res.content, res.encoding ?? 'utf-8');
          onExported(`Downloaded ${res.filename}.`);
        }
        onClose();
        return;
      } catch (remoteErr) {
        if (format === 'docx') {
          throw remoteErr;
        }
        // Offline client fallback for Markdown / HTML
        const schema = sharedSchema();
        const pmNode = schema.nodeFromJSON(content);
        const local = format === 'markdown' ? exportMarkdownClient(pmNode, title) : exportHtmlClient(pmNode, title);
        triggerBrowserDownload(local.filename, local.mimeType, local.content, 'utf-8');
        onExported(`Downloaded ${local.filename} (offline AIP/0.1 export).`);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog isOpen={isOpen} onClose={onClose} titleId={titleId}>
      <div className="hws-dialog-header">
        <h1 id={titleId} style={{ fontSize: '0.95rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <DownloadIcon />
          <span>Export document</span>
        </h1>
        <button type="button" className="hws-btn hws-btn-ghost" aria-label="Close export dialog" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      <div className="hws-dialog-body">
        {error && (
          <div role="alert" style={{ color: 'var(--hws-danger)', fontSize: '0.8rem' }}>
            {error}
          </div>
        )}

        <div>
          <label htmlFor={formatSelectId} style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.35rem' }}>
            Format (AIP/0.1 annotations preserved)
          </label>
          <select
            id={formatSelectId}
            className="hws-field"
            value={format}
            onChange={(e) => setFormat(e.target.value as ExportFormat)}
          >
            <option value="markdown">{FORMAT_META.markdown.label}</option>
            <option value="html">{FORMAT_META.html.label}</option>
            <option value="docx">{FORMAT_META.docx.label}</option>
          </select>
        </div>
      </div>

      <div className="hws-dialog-footer">
        <button type="button" className="hws-btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="hws-btn hws-btn-primary"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) void handleExport();
          }}
        >
          {busy ? 'Exporting...' : 'Export'}
        </button>
      </div>
    </ModalDialog>
  );
};
