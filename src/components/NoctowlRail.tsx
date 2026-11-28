import type React from 'react';
import { useMemo, useState } from 'react';
import { host, useValue } from '@hermes/plugin-sdk';
import type { ActionResponse, HermesContextPayload, PendingApproval } from '../api/studio-api.ts';
import type { OutlineItem } from '../shared/blocks.ts';
import { ShieldIcon } from './Icons.tsx';

interface NoctowlRailProps {
  docId: string;
  content: Record<string, unknown>;
  outline: OutlineItem[];
  dictationCount: number;
  pendingApprovals: PendingApproval[];
  context: HermesContextPayload | null;
  backendOnline: boolean;
  onAgentAction: (action: string, params: Record<string, unknown>) => Promise<ActionResponse>;
  onResolveApproval: (approvalId: string, status: 'approved' | 'rejected') => Promise<unknown>;
  onSelectHeading: (item: OutlineItem) => void;
  onSendToChat: (instruction: string) => void;
  onStatus: (msg: string) => void;
}

interface SectionOption {
  id: string;
  label: string;
}

function extractTextFromNode(node: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof node.text === 'string') {
    parts.push(node.text);
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      if (child && typeof child === 'object') {
        parts.push(extractTextFromNode(child as Record<string, unknown>));
      }
    }
  }
  return parts.join('');
}

function buildSectionOptions(content: Record<string, unknown>): SectionOption[] {
  const blocks = Array.isArray(content?.content) ? content.content : [];
  const options: SectionOption[] = [];
  blocks.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') return;
    const node = raw as Record<string, unknown>;
    const attrs = (node.attrs && typeof node.attrs === 'object' ? node.attrs : {}) as Record<string, unknown>;
    const id = typeof attrs.id === 'string' && attrs.id ? attrs.id : '';
    if (!id) return;
    const text = extractTextFromNode(node).replace(/\s+/g, ' ').trim();
    const preview = text ? (text.length > 38 ? `${text.slice(0, 38)}...` : text) : `Empty ${String(node.type || 'block')} #${idx + 1}`;
    options.push({ id, label: preview });
  });
  return options;
}

export const NoctowlRail: React.FC<NoctowlRailProps> = ({
  docId,
  content,
  outline,
  dictationCount,
  pendingApprovals,
  context,
  backendOnline,
  onAgentAction,
  onResolveApproval,
  onSelectHeading,
  onSendToChat,
  onStatus,
}) => {
  const activeProfile = useValue(host.state.profile);
  const activeModel = useValue(host.state.model);

  const [agentText, setAgentText] = useState('');
  const [targetBlockId, setTargetBlockId] = useState('');
  const [busy, setBusy] = useState(false);

  const sectionOptions = useMemo(() => buildSectionOptions(content), [content]);

  const runScopedInsert = async (action: 'doc.insert' | 'doc.replace') => {
    if (!agentText.trim() || busy) return;
    setBusy(true);
    try {
      const res = await onAgentAction(action, {
        text: agentText.trim(),
        ...(targetBlockId ? { targetBlockId } : {}),
      });
      if (res.ok) {
        setAgentText('');
        onStatus(`Applied ${action} with AIP/0.1 provenance.`);
      } else if (res.requires_approval) {
        onStatus('Large replacement queued for approval.');
      } else if (res.preserved) {
        onStatus('Selected section was edited by you and preserved.');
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
          <span>Noctowl</span>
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
            <span aria-hidden="true"> &middot; </span>
            Dictations: <strong style={{ color: 'var(--hws-fg)' }}>{dictationCount}</strong>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', marginTop: '0.65rem' }}>
          <button
            type="button"
            className="hws-btn"
            style={{ justifyContent: 'flex-start' }}
            onClick={() => onSendToChat('Outline the current draft and identify weak transitions.')}
          >
            Review structure in chat
          </button>
          <button
            type="button"
            className="hws-btn"
            style={{ justifyContent: 'flex-start' }}
            onClick={() => onSendToChat('Draft the next paragraph matching my SOUL.md voice and memories.')}
          >
            Draft next paragraph in chat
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
          <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
            {outline.map((item, idx) => (
              <li key={`${item.id ?? idx}-${item.text}`}>
                <button
                  type="button"
                  className="hws-outline-item"
                  style={{ paddingLeft: `${0.35 + Math.max(0, item.level - 1) * 0.65}rem` }}
                  onClick={() => onSelectHeading(item)}
                >
                  {item.text || 'Untitled heading'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="hws-rail-section">
        <details className="hws-disclosure">
          <summary className="hws-disclosure-summary">
            <span>Insert AI text</span>
            <span style={{ fontFamily: 'var(--hws-font-mono)', fontSize: '0.68rem', color: 'var(--hws-fg-subtle)' }}>
              AIP/0.1
            </span>
          </summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', marginTop: '0.6rem' }}>
            <label htmlFor={`hws-agent-text-${docId}`} className="hws-visually-hidden">
              AI prose payload
            </label>
            <textarea
              id={`hws-agent-text-${docId}`}
              rows={3}
              className="hws-field"
              value={agentText}
              onChange={(e) => setAgentText(e.target.value)}
              placeholder="Paste AI prose to classify against your dictations and insert..."
            />
            <label htmlFor={`hws-target-blk-${docId}`} className="hws-visually-hidden">
              Target section
            </label>
            <select
              id={`hws-target-blk-${docId}`}
              className="hws-field"
              value={targetBlockId}
              onChange={(e) => setTargetBlockId(e.target.value)}
            >
              <option value="">Append to end</option>
              {sectionOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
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
        </details>
      </section>
    </aside>
  );
};
