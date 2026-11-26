import type React from 'react';
import { useEffect, useId, useState } from 'react';
import { createVersion, fetchVersions, restoreVersion, type DocVersion } from '../api/studio-api.ts';
import { CloseIcon, HistoryIcon } from './Icons.tsx';
import { ModalDialog } from './ModalDialog.tsx';

interface VersionsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  docId: string;
  onRestored: () => void;
}

export const VersionsDialog: React.FC<VersionsDialogProps> = ({ isOpen, onClose, docId, onRestored }) => {
  const titleId = useId();
  const commentId = useId();
  const [versions, setVersions] = useState<DocVersion[]>([]);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    void fetchVersions(docId)
      .then((res) => setVersions(res.versions))
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load versions.'));
  };

  useEffect(() => {
    if (isOpen) {
      setError(null);
      load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, isOpen]);

  const handleSnapshot = async () => {
    try {
      await createVersion(docId, comment.trim() || undefined);
      setComment('');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save snapshot.');
    }
  };

  const handleRestore = async (versionId: string) => {
    try {
      await restoreVersion(docId, versionId);
      onRestored();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not restore version.');
    }
  };

  return (
    <ModalDialog isOpen={isOpen} onClose={onClose} titleId={titleId}>
      <div className="hws-dialog-header">
        <h1 id={titleId} style={{ fontSize: '0.95rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <HistoryIcon />
          <span>Snapshots</span>
        </h1>
        <button type="button" className="hws-btn hws-btn-ghost" aria-label="Close snapshots dialog" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      <div className="hws-dialog-body">
        {error && (
          <div role="alert" style={{ color: 'var(--hws-danger)', fontSize: '0.8rem' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-end' }}>
          <div style={{ flex: 1 }}>
            <label htmlFor={commentId} style={{ display: 'block', fontSize: '0.75rem', marginBottom: '0.25rem' }}>
              Snapshot note
            </label>
            <input
              id={commentId}
              type="text"
              className="hws-field"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Chapter 1 draft"
            />
          </div>
          <button type="button" className="hws-btn hws-btn-primary" onClick={() => void handleSnapshot()}>
            Save snapshot
          </button>
        </div>

        {versions.length === 0 ? (
          <p style={{ fontSize: '0.8rem', color: 'var(--hws-fg-subtle)' }}>No snapshots recorded.</p>
        ) : (
          versions.map((ver) => (
            <div key={ver.id} className="hws-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
              <div>
                <div style={{ fontWeight: 600 }}>
                  v{ver.version}: {ver.comment || 'Snapshot'}
                </div>
                <div style={{ fontSize: '0.72rem', color: 'var(--hws-fg-subtle)' }}>
                  {ver.created_by} | {new Date(ver.created_at).toLocaleString()}
                </div>
              </div>
              <button type="button" className="hws-btn" onClick={() => void handleRestore(ver.id)}>
                Restore
              </button>
            </div>
          ))
        )}
      </div>

      <div className="hws-dialog-footer">
        <button type="button" className="hws-btn" onClick={onClose}>
          Close
        </button>
      </div>
    </ModalDialog>
  );
};
