import type { PluginContext, PluginOs, PluginRestOptions, PluginStorage } from '@hermes/plugin-sdk';
import type { OutlineItem, ProvenanceStats } from '../shared/blocks.ts';
import type { Classified } from '../shared/classifier.ts';

export interface StudioDocSummary {
  id: string;
  title: string;
  updated_at: string;
  created_at: string;
  stats: ProvenanceStats;
}

export interface StudioDocument {
  id: string;
  title: string;
  content: Record<string, unknown>;
  updated_at: string;
  created_at?: string;
  userEditedBlocks?: string[];
}

export interface PendingApproval {
  id: string;
  doc_id: string;
  action: string;
  description: string;
  payload_json: string;
  status: 'pending' | 'approved' | 'rejected' | 'timeout';
  created_at: string;
  resolved_at: string | null;
}

export interface HandoffNote {
  id: string;
  doc_id: string;
  author: string;
  kind: string;
  note: string;
  created_at: string;
}

export interface DocumentPayload {
  document: StudioDocument;
  stats: ProvenanceStats;
  outline: OutlineItem[];
  pendingApprovals: PendingApproval[];
  dictationCount: number;
  handoffNotes?: HandoffNote[];
}

export interface HermesContextPayload {
  hermesHome: string;
  soul: { present: boolean; preview: string };
  memories: { count: number; files: Array<{ name: string; bytes: number }> };
  policy: {
    standard: string;
    replaceLargeThresholdChars: number;
    preserveUserEdits: boolean;
  };
}

export interface AuditEntry {
  id: string;
  entryIndex: number;
  action: string;
  actor: string;
  docId: string | null;
  status: string;
  details: Record<string, unknown>;
  prevHash: string;
  entryHash: string;
  timestamp: string;
}

export interface AuditResponse {
  entries: AuditEntry[];
  verification: { valid: boolean; checked: number; error?: string };
}

export interface DocVersion {
  id: string;
  doc_id: string;
  version: number;
  content: string;
  created_by: string;
  comment: string;
  created_at: string;
}

export interface ActionResponse {
  ok: boolean;
  data?: {
    docId?: string;
    insertedBlocks?: number;
    classified?: Classified[];
    stats?: ProvenanceStats;
    content?: Record<string, unknown>;
    blocks?: Array<{ id: string | null; type: string; text: string; ai_origin?: string[] }>;
    outline?: OutlineItem[];
    review?: { clarityScore: string; styleNotes: string; aiDensity: string };
  };
  error?: string;
  blocked?: boolean;
  preserved?: boolean;
  requires_approval?: boolean;
  approvalId?: string;
}

export interface ExportResponse {
  ok: boolean;
  path?: string;
  filename: string;
  mimeType: string;
  encoding?: 'utf-8' | 'base64';
  content?: string;
  bytes?: number;
  stats: ProvenanceStats;
}

type RestFn = <T>(path: string, opts?: PluginRestOptions) => Promise<T>;

let boundRest: RestFn | null = null;
let boundStorage: PluginStorage | null = null;
let boundOs: PluginOs | null = null;

export function bindStudioRuntime(ctx: PluginContext): () => void {
  boundRest = ctx.rest;
  boundStorage = ctx.storage;
  boundOs = ctx.os;
  return () => {
    boundRest = null;
    boundStorage = null;
    boundOs = null;
  };
}

export function getStudioOs(): PluginOs | null {
  return boundOs;
}

export function getStudioStorage(): PluginStorage | null {
  return boundStorage;
}

export async function studioRest<T>(path: string, opts?: PluginRestOptions): Promise<T> {
  if (!boundRest) {
    throw new Error('Writing Studio REST bridge unavailable');
  }
  return boundRest<T>(path, opts);
}

export const fetchHealth = () => studioRest<{ ok: boolean; standard: string; version: string }>('/health');

export const fetchHermesContext = () => studioRest<HermesContextPayload>('/context');

export const fetchDocuments = () => studioRest<{ documents: StudioDocSummary[] }>('/documents');

export const createDocument = (title: string, id?: string) =>
  studioRest<{ document: StudioDocument; stats?: ProvenanceStats }>('/documents', {
    method: 'POST',
    body: { title, ...(id ? { id } : {}) },
  });

export const fetchDocument = (docId: string) =>
  studioRest<DocumentPayload>(`/documents/${encodeURIComponent(docId)}`);

export const saveDocument = (docId: string, title: string, content: Record<string, unknown>) =>
  studioRest<DocumentPayload & { restoredAiMarks?: boolean; userEditedBlocks?: string[] }>(
    `/documents/${encodeURIComponent(docId)}`,
    { method: 'PUT', body: { title, content } }
  );

export const deleteDocument = (docId: string) =>
  studioRest<{ ok: boolean; id: string }>(`/documents/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
  });

export const recordDictation = (docId: string, transcript: string, source = 'editor') =>
  studioRest<{ ok: boolean; dictationCount: number }>(`/documents/${encodeURIComponent(docId)}/dictation`, {
    method: 'POST',
    body: { transcript, source },
  });

export const runAgentAction = (
  docId: string,
  action: string,
  params: Record<string, unknown>,
  agentName = 'noctowl',
  userMessages: string[] = []
) =>
  studioRest<ActionResponse>(`/documents/${encodeURIComponent(docId)}/actions`, {
    method: 'POST',
    body: { action, params, agentName, userMessages },
  });

export const resolveApproval = (approvalId: string, status: 'approved' | 'rejected') =>
  studioRest<{ ok: boolean; approval: PendingApproval; result?: ActionResponse }>(
    `/approvals/${encodeURIComponent(approvalId)}/resolve`,
    { method: 'POST', body: { status } }
  );

export const fetchAudit = (docId: string, limit = 100) =>
  studioRest<AuditResponse>(`/documents/${encodeURIComponent(docId)}/audit?limit=${limit}`);

export const fetchVersions = (docId: string) =>
  studioRest<{ versions: DocVersion[] }>(`/documents/${encodeURIComponent(docId)}/versions`);

export const createVersion = (docId: string, comment?: string) =>
  studioRest<{ ok: boolean; version: DocVersion }>(`/documents/${encodeURIComponent(docId)}/versions`, {
    method: 'POST',
    body: { comment },
  });

export const restoreVersion = (docId: string, versionId: string) =>
  studioRest<{ ok: boolean; document: StudioDocument; stats: ProvenanceStats }>(
    `/documents/${encodeURIComponent(docId)}/versions/${encodeURIComponent(versionId)}/restore`,
    { method: 'POST', body: {} }
  );

export const exportDocumentRemote = (docId: string, format: 'markdown' | 'html' | 'docx', outputPath?: string) =>
  studioRest<ExportResponse>(`/documents/${encodeURIComponent(docId)}/export`, {
    method: 'POST',
    body: { format, ...(outputPath ? { outputPath } : {}) },
  });

export const transcribeAudioRelay = (dataUrl: string, mimeType: string) =>
  studioRest<{ ok: boolean; transcript: string; provider?: string }>('/audio/transcribe', {
    method: 'POST',
    body: { data_url: dataUrl, mime_type: mimeType },
    timeoutMs: 60_000,
  });

export const sendStudioFocus = (payload: {
  docId: string;
  title: string;
  mode: 'page' | 'pane';
  selectionText?: string;
  activeProfile?: string;
}) =>
  studioRest<{ ok: boolean }>('/focus', {
    method: 'POST',
    body: payload,
  });

export const clearStudioFocus = () =>
  studioRest<{ ok: boolean }>('/focus', {
    method: 'DELETE',
  });

export const fetchHandoff = (docId: string) =>
  studioRest<{ notes: HandoffNote[] }>(`/documents/${encodeURIComponent(docId)}/handoff`);

export const addHandoffNote = (docId: string, note: string, kind: 'brief' | 'handoff' | 'decision' = 'handoff', author = 'user') =>
  studioRest<{ ok: boolean; entry: HandoffNote }>(`/documents/${encodeURIComponent(docId)}/handoff`, {
    method: 'POST',
    body: { note, kind, author },
  });
