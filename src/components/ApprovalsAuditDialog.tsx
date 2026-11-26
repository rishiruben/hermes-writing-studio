import type React from 'react';
import { useEffect, useId, useState } from 'react';
import { fetchAudit, type AuditResponse } from '../api/studio-api.ts';
import { CloseIcon, ShieldIcon } from './Icons.tsx';
import { ModalDialog } from './ModalDialog.tsx';

interface ApprovalsAuditDialogProps {
  isOpen: boolean;
  onClose: () => void;
  docId: string;
}

export const ApprovalsAuditDialog: React.FC<ApprovalsAuditDialogProps> = ({ isOpen, onClose, docId }) => {
  const titleId = useId();
  const [data, setData] = useState<AuditResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    void fetchAudit(docId, 50)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load audit log.'));
  }, [docId, isOpen]);

  return (
    <ModalDialog isOpen={isOpen} onClose={onClose} titleId={titleId}>
      <div className="hws-dialog-header">
        <h1 id={titleId} style={{ fontSize: '0.95rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <ShieldIcon />
          <span>Audit log and hash chain</span>
        </h1>
        <button type="button" className="hws-btn hws-btn-ghost" aria-label="Close audit dialog" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      <div className="hws-dialog-body">
        {error && (
          <div role="alert" style={{ color: 'var(--hws-danger)', fontSize: '0.8rem' }}>
            {error}
          </div>
        )}

        {data?.verification && (
          <div className="hws-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>
              SHA-256 chain: <strong>{data.verification.valid ? 'Verified' : 'Broken'}</strong>
            </span>
            <span style={{ fontFamily: 'var(--hws-font-mono)', fontSize: '0.72rem', color: 'var(--hws-fg-subtle)' }}>
              {data.verification.checked} entries
            </span>
          </div>
        )}

        {data?.entries.length === 0 && (
          <p style={{ fontSize: '0.8rem', color: 'var(--hws-fg-subtle)' }}>No audit entries recorded yet.</p>
        )}

        {data?.entries.map((entry) => (
          <div key={entry.id} className="hws-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
              <strong>
                #{entry.entryIndex} {entry.action}
              </strong>
              <span style={{ fontFamily: 'var(--hws-font-mono)', fontSize: '0.7rem' }}>{entry.status}</span>
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--hws-fg-subtle)', fontFamily: 'var(--hws-font-mono)' }}>
              {entry.actor} | {entry.entryHash.slice(0, 16)}...
            </div>
          </div>
        ))}
      </div>

      <div className="hws-dialog-footer">
        <button type="button" className="hws-btn" onClick={onClose}>
          Close
        </button>
      </div>
    </ModalDialog>
  );
};
