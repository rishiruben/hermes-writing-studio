import type React from 'react';
import { useState } from 'react';
import { host, useValue } from '@hermes/plugin-sdk';
import type { ActionResponse, HermesContextPayload, PendingApproval } from '../api/studio-api.ts';
import type { OutlineItem } from '../shared/blocks.ts';
import { ShieldIcon } from './Icons.tsx';

interface NoctowlRailProps {
  docId: string;
  title: string;
  outline: OutlineItem[];
  dictationCount: number;
  pendingApprovals: PendingApproval[];
  context: HermesContextPayload | null;
  backendOnline: boolean;
  onAgentAction: (action: string, params: Record<string, unknown>) => Promise<ActionResponse>;
  onResolveApproval: (approvalId: string, status: 'approved' | 'rejected') => Promise<unknown>;
  onStatus: (msg: string) => void;
}

export const NoctowlRail: React.FC<NoctowlRailProps> = ({
  docId,
  title,
  outline,
  dictationCount,
  pendingApprovals,
  context,
  backendOnline,
  onAgentAction,
  onResolveApproval,
  onStatus,
}) => {
  const activeProfile = useValue(host.state.profile);
  const activeModel = useValue(host.state.model);
  const activeSession = useValue(host.state.focusedStoredSessionId);

  const [agentText, setAgentText] = useState('');
  const [targetBlockId, setTargetBlockId] = useState('');
  const [busy, setBusy] = useState(false);

  const sendToNoctowlChat = async (instruction: string) => {
    const prompt = [
      `[Writing Studio document "${title}" (${docId})]`,
      instruction,
      'Follow AIP/0.1: keep corrections and close rephrases faithful to my dictated ideas, and clearly separate any net-new additions.',
    ].join('\n\n');

    const delivered = await host.composer.setDraft(activeSession ?? null, prompt);
    if (delivered) {
      host.composer.focus(activeSession ?? null);
      onStatus('Drafted prompt into Noctowl chat.');
    } else {
      host.notify({ kind: 'info', title: 'Writing Studio', message: 'Open a chat pane to send prompts to Noctowl.' });
    }
  };

  const runScopedInsert = async (action: 'doc.insert' | 'doc.replace') => {
    if (!agentText.trim() || busy) return;
    setBusy(true);
    try {
      const res = await onAgentAction(action, {
        text: agentText.trim(),
        ...(targetBlockId.trim() ? { targetBlockId: targetBlockId.trim() } : {}),
      });
      if (res.ok) {
        setAgentText('');
        onStatus(`Applied ${action} with AIP/0.1 provenance.`);
      } else if (res.requires_approval) {
        onStatus('Large replacement queued for approval.');
      } else if (res.preserved) {
        onStatus('Target block was edited by you and preserved.');
      } else {
        onStatus(res.error || 'Action blocked by boundary policy.');
      }
    } catch (err) {
      onStatus(err instanceof Error ? err.message : 'Scoped action failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside aria-label="Noctowl workspace" className="hws-rail">
      {pendingApprovals.length > 0 && (
        <section className="hws-rail-section" aria-label="Pending approvals">
          <div className="hws-rail-heading">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', color: '#f59e0b' }}>
              <ShieldIcon />
              <span>Pending approval ({pendingApprovals.length})</span>
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {pendingApprovals.map((appr) => (
              <div key={appr.id} className="hws-approval-card">
                <div style={{ fontWeight: 600, marginBottom: '0.25rem' }}>{appr.action}</div>
                <p style={{ color: 'var(--hws-fg-muted)', marginBottom: '0.5rem' }}>{appr.description}</p>
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  <button
                    type="button"
                    className="hws-btn hws-btn-primary"
                    style={{ flex: 1 }}
                    onClick={() => void onResolveApproval(appr.id, 'approved')}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="hws-btn"
                    style={{ flex: 1 }}
                    onClick={() => void onResolveApproval(appr.id, 'rejected')}
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="hws-rail-section">
        <div className="hws-rail-heading">
          <span>Noctowl context</span>
          <span style={{ fontFamily: 'var(--hws-font-mono)', fontSize: '0.7rem', color: 'var(--hws-fg-subtle)' }}>
            {activeProfile || 'default'}
          </span>
        </div>
        <div className="hws-card" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
          <div style={{ color: 'var(--hws-fg-muted)' }}>
            Model: <strong style={{ color: 'var(--hws-fg)' }}>{activeModel || 'active'}</strong>
          </div>
          <div style={{ color: 'var(--hws-fg-muted)' }}>
            Persona (SOUL.md):{' '}
            <strong style={{ color: 'var(--hws-fg)' }}>
              {context?.soul.present ? 'Loaded' : backendOnline ? 'Not found' : 'Offline'}
            </strong>
          </div>
          <div style={{ color: 'var(--hws-fg-muted)' }}>
            Memories: <strong style={{ color: 'var(--hws-fg)' }}>{context?.memories.count ?? 0}</strong>
          </div>
          <div style={{ color: 'var(--hws-fg-muted)' }}>
            Dictated ideas: <strong style={{ color: 'var(--hws-fg)' }}>{dictationCount}</strong>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginTop: '0.6rem' }}>
          <button
            type="button"
            className="hws-btn"
            style={{ justifyContent: 'flex-start' }}
            onClick={() => void sendToNoctowlChat('Outline the current draft and identify weak transitions.')}
          >
            Ask Noctowl for structure review
          </button>
          <button
            type="button"
            className="hws-btn"
            style={{ justifyContent: 'flex-start' }}
            onClick={() => void sendToNoctowlChat('Draft the next paragraph matching my SOUL.md voice and memories.')}
          >
            Send draft prompt to chat
          </button>
        </div>
      </section>

      <section className="hws-rail-section">
        <div className="hws-rail-heading">
          <span>Outline</span>
          <span style={{ fontFamily: 'var(--hws-font-mono)', fontSize: '0.7rem', color: 'var(--hws-fg-subtle)' }}>
            {outline.length}
          </span>
        </div>
        {outline.length === 0 ? (
          <p style={{ fontSize: '0.75rem', color: 'var(--hws-fg-subtle)' }}>Add headings to build an outline.</p>
        ) : (
          <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
            {outline.map((item, idx) => (
              <li
                key={`${item.id ?? idx}-${item.text}`}
                style={{
                  fontSize: '0.76rem',
                  color: 'var(--hws-fg-muted)',
                  paddingLeft: `${Math.max(0, item.level - 1) * 0.65}rem`,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {item.text || 'Untitled heading'}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="hws-rail-section">
        <div className="hws-rail-heading">
          <span>Scoped agent edit</span>
          <span style={{ fontFamily: 'var(--hws-font-mono)', fontSize: '0.68rem', color: 'var(--hws-fg-subtle)' }}>
            AIP/0.1
          </span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
          <label htmlFor={`hws-agent-text-${docId}`} className="hws-visually-hidden">
            Agent text payload
          </label>
          <textarea
            id={`hws-agent-text-${docId}`}
            rows={3}
            className="hws-field"
            value={agentText}
            onChange={(e) => setAgentText(e.target.value)}
            placeholder="Paste or stage agent prose to classify and insert..."
          />
          <label htmlFor={`hws-target-blk-${docId}`} className="hws-visually-hidden">
            Target block ID (optional)
          </label>
          <input
            id={`hws-target-blk-${docId}`}
            type="text"
            className="hws-field"
            value={targetBlockId}
            onChange={(e) => setTargetBlockId(e.target.value)}
            placeholder="Target block ID (optional)"
          />
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            <button
              type="button"
              className="hws-btn hws-btn-primary"
              style={{ flex: 1 }}
              aria-disabled={!agentText.trim() || busy || !backendOnline}
              onClick={() => void runScopedInsert('doc.insert')}
            >
              Insert
            </button>
            <button
              type="button"
              className="hws-btn"
              style={{ flex: 1 }}
              aria-disabled={!agentText.trim() || busy || !backendOnline}
              onClick={() => void runScopedInsert('doc.replace')}
            >
              Replace
            </button>
          </div>
        </div>
      </section>
    </aside>
  );
};
