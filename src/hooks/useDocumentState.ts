import { useCallback, useEffect, useRef, useState } from 'react';
import { atom, useValue } from '@hermes/plugin-sdk';
import {
  createDocument,
  deleteDocument,
  fetchDocument,
  fetchDocuments,
  fetchHermesContext,
  getStudioStorage,
  recordDictation,
  resolveApproval,
  runAgentAction,
  saveDocument,
  type ActionResponse,
  type HermesContextPayload,
  type PendingApproval,
  type StudioDocSummary,
} from '../api/studio-api.ts';
import type { OutlineItem, ProvenanceStats } from '../shared/blocks.ts';
import { EMPTY_DOC } from '../shared/schema.ts';

export const $activeDocId = atom<string>('doc_default');
export const $activeStats = atom<ProvenanceStats>({
  words: 0,
  aiWords: 0,
  humanWords: 0,
  chars: 0,
  aiChars: 0,
  aiPercent: 0,
});
export const $docVersionTick = atom<number>(0);

export function bumpStudioSync(): void {
  $docVersionTick.set($docVersionTick.get() + 1);
}

const LOCAL_DOCS_KEY = 'localDocs.v1';

interface LocalDocRecord {
  id: string;
  title: string;
  content: Record<string, unknown>;
  updated_at: string;
  dictations: string[];
}

function readLocalDocs(): Record<string, LocalDocRecord> {
  const storage = getStudioStorage();
  if (!storage) return {};
  const raw = storage.get<Record<string, LocalDocRecord>>(LOCAL_DOCS_KEY, {});
  return raw && typeof raw === 'object' ? raw : {};
}

function writeLocalDoc(rec: LocalDocRecord): void {
  const storage = getStudioStorage();
  if (!storage) return;
  const all = readLocalDocs();
  all[rec.id] = rec;
  storage.set(LOCAL_DOCS_KEY, all);
}

export function useDocumentState() {
  const docId = useValue($activeDocId);
  const syncTick = useValue($docVersionTick);

  const [documents, setDocuments] = useState<StudioDocSummary[]>([]);
  const [title, setTitle] = useState('Untitled Essay');
  const [content, setContent] = useState<Record<string, unknown>>(EMPTY_DOC);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [stats, setStats] = useState<ProvenanceStats>($activeStats.get());
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  const [dictationCount, setDictationCount] = useState(0);
  const [userEditedBlocks, setUserEditedBlocks] = useState<string[]>([]);
  const [context, setContext] = useState<HermesContextPayload | null>(null);
  const [backendOnline, setBackendOnline] = useState(true);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [statusMessage, setStatusMessage] = useState('');

  const saveTimerRef = useRef<number | null>(null);
  const titleRef = useRef(title);
  titleRef.current = title;
  const contentRef = useRef(content);
  contentRef.current = content;

  const refreshListAndContext = useCallback(async () => {
    try {
      const [docsRes, ctxRes] = await Promise.all([fetchDocuments(), fetchHermesContext().catch(() => null)]);
      setDocuments(docsRes.documents);
      if (ctxRes) setContext(ctxRes);
      setBackendOnline(true);
    } catch {
      setBackendOnline(false);
      const local = readLocalDocs();
      const entries = Object.values(local);
      if (entries.length > 0) {
        setDocuments(
          entries.map((d) => ({
            id: d.id,
            title: d.title,
            updated_at: d.updated_at,
            created_at: d.updated_at,
            stats: $activeStats.get(),
          }))
        );
      }
    }
  }, []);

  const loadDoc = useCallback(async (id: string) => {
    try {
      const res = await fetchDocument(id);
      setTitle(res.document.title);
      setContent(res.document.content);
      setStats(res.stats);
      $activeStats.set(res.stats);
      setOutline(res.outline);
      setPendingApprovals(res.pendingApprovals ?? []);
      setDictationCount(res.dictationCount ?? 0);
      setUserEditedBlocks(res.document.userEditedBlocks ?? []);
      setBackendOnline(true);
    } catch {
      setBackendOnline(false);
      const local = readLocalDocs()[id];
      if (local) {
        setTitle(local.title);
        setContent(local.content);
        setDictationCount(local.dictations.length);
      } else {
        setTitle('Untitled Essay');
        setContent(EMPTY_DOC);
        setDictationCount(0);
      }
    }
  }, []);

  useEffect(() => {
    void refreshListAndContext();
  }, [refreshListAndContext, syncTick]);

  useEffect(() => {
    void loadDoc(docId);
  }, [docId, loadDoc, syncTick]);

  const persistNow = useCallback(
    async (nextTitle: string, nextContent: Record<string, unknown>) => {
      setSaveState('saving');
      try {
        const res = await saveDocument(docId, nextTitle, nextContent);
        setStats(res.stats);
        $activeStats.set(res.stats);
        setOutline(res.outline);
        setPendingApprovals(res.pendingApprovals ?? []);
        setUserEditedBlocks(res.document.userEditedBlocks ?? []);
        setBackendOnline(true);
        setSaveState('saved');
        if (res.restoredAiMarks) {
          setContent(res.document.content);
          setStatusMessage('AI provenance marks restored.');
        }
        writeLocalDoc({
          id: docId,
          title: nextTitle,
          content: res.document.content,
          updated_at: res.document.updated_at,
          dictations: readLocalDocs()[docId]?.dictations ?? [],
        });
      } catch {
        setBackendOnline(false);
        writeLocalDoc({
          id: docId,
          title: nextTitle,
          content: nextContent,
          updated_at: new Date().toISOString(),
          dictations: readLocalDocs()[docId]?.dictations ?? [],
        });
        setSaveState('saved');
      }
    },
    [docId]
  );

  const scheduleSave = useCallback(
    (nextTitle: string, nextContent: Record<string, unknown>) => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void persistNow(nextTitle, nextContent);
      }, 450);
    },
    [persistNow]
  );

  const handleEditorChange = useCallback(
    (nextContent: Record<string, unknown>, nextStats?: ProvenanceStats) => {
      setContent(nextContent);
      if (nextStats) {
        setStats(nextStats);
        $activeStats.set(nextStats);
      }
      scheduleSave(titleRef.current, nextContent);
    },
    [scheduleSave]
  );

  const handleTitleChange = useCallback(
    (nextTitle: string) => {
      setTitle(nextTitle);
      scheduleSave(nextTitle, contentRef.current);
    },
    [scheduleSave]
  );

  const handleNewDocument = useCallback(
    async (customTitle = 'Untitled Draft') => {
      const id = `doc_${Date.now().toString(36)}`;
      try {
        const res = await createDocument(customTitle, id);
        $activeDocId.set(res.document.id);
        await refreshListAndContext();
        setStatusMessage(`Created "${res.document.title}".`);
      } catch {
        writeLocalDoc({
          id,
          title: customTitle,
          content: EMPTY_DOC,
          updated_at: new Date().toISOString(),
          dictations: [],
        });
        $activeDocId.set(id);
        await refreshListAndContext();
        setStatusMessage(`Created "${customTitle}" locally.`);
      }
    },
    [refreshListAndContext]
  );

  const handleDeleteDocument = useCallback(
    async (targetId: string) => {
      try {
        await deleteDocument(targetId);
        const list = await fetchDocuments();
        setDocuments(list.documents);
        if (targetId === docId && list.documents[0]) {
          $activeDocId.set(list.documents[0].id);
        }
        setStatusMessage('Document deleted.');
      } catch (err) {
        setStatusMessage(err instanceof Error ? err.message : 'Delete failed.');
      }
    },
    [docId]
  );

  const handleDictationRecorded = useCallback(
    async (transcript: string) => {
      const existing = readLocalDocs()[docId];
      writeLocalDoc({
        id: docId,
        title: titleRef.current,
        content: contentRef.current,
        updated_at: new Date().toISOString(),
        dictations: [...(existing?.dictations ?? []), transcript],
      });
      try {
        const res = await recordDictation(docId, transcript, 'editor');
        setDictationCount(res.dictationCount);
      } catch {
        setDictationCount((c) => c + 1);
      }
    },
    [docId]
  );

  const handleAgentAction = useCallback(
    async (action: string, params: Record<string, unknown>): Promise<ActionResponse> => {
      const res = await runAgentAction(docId, action, params, 'noctowl', []);
      if (res.ok && res.data?.content) {
        setContent(res.data.content);
        if (res.data.stats) {
          setStats(res.data.stats);
          $activeStats.set(res.data.stats);
        }
        await loadDoc(docId);
      } else if (res.requires_approval) {
        await loadDoc(docId);
      }
      return res;
    },
    [docId, loadDoc]
  );

  const handleResolveApproval = useCallback(
    async (approvalId: string, status: 'approved' | 'rejected') => {
      const res = await resolveApproval(approvalId, status);
      await loadDoc(docId);
      setStatusMessage(status === 'approved' ? 'Agent change approved and applied.' : 'Agent change rejected.');
      return res;
    },
    [docId, loadDoc]
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  return {
    docId,
    selectDoc: (id: string) => $activeDocId.set(id),
    documents,
    title,
    content,
    outline,
    stats,
    pendingApprovals,
    dictationCount,
    userEditedBlocks,
    context,
    backendOnline,
    saveState,
    statusMessage,
    setStatusMessage,
    setOutline,
    refreshListAndContext,
    reloadDoc: () => loadDoc(docId),
    handleEditorChange,
    handleTitleChange,
    handleNewDocument,
    handleDeleteDocument,
    handleDictationRecorded,
    handleAgentAction,
    handleResolveApproval,
  };
}
