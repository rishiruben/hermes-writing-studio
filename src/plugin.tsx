import {
  type HermesPlugin,
  host,
  type KeybindContribution,
  KEYBINDS_AREA,
  PALETTE_AREA,
  type PaletteContribution,
  PANES_AREA,
  type RouteContribution,
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  type SidebarNavContribution,
  STATUSBAR_AREAS,
  useValue,
} from '@hermes/plugin-sdk';
import { bindStudioRuntime, createDocument } from './api/studio-api.ts';
import { triggerStudioDictation } from './components/StudioEditor.tsx';
import { triggerExportDialog, WritingStudioSurface } from './components/WritingStudioSurface.tsx';
import { $activeDocId, $activeStats, bumpStudioSync } from './hooks/useDocumentState.ts';
import studioCss from './styles/studio.css?inline';

const STYLE_ELEMENT_ID = 'hermes-writing-studio-styles';

function mountPluginStyles(): () => void {
  if (typeof document === 'undefined') return () => undefined;
  let styleEl = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ELEMENT_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = studioCss;
  return () => {
    const existing = document.getElementById(STYLE_ELEMENT_ID);
    existing?.remove();
  };
}

function StatusbarProvenancePill() {
  const stats = useValue($activeStats);
  if (stats.words === 0) return null;

  return (
    <button
      type="button"
      onClick={() => host.navigate('/writing-studio')}
      title="Open Writing Studio"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '0.35rem',
        height: '100%',
        padding: '0 0.45rem',
        border: 'none',
        background: 'transparent',
        color: 'var(--ui-text-tertiary)',
        fontSize: '0.6875rem',
        cursor: 'pointer',
      }}
    >
      <span>{stats.words}w</span>
      <span>{stats.aiPercent}% AI</span>
    </button>
  );
}

const plugin: HermesPlugin = {
  id: 'writing-studio',
  name: 'Writing Studio',
  description: 'Long-form writing canvas with live Noctowl collaboration, voice dictation, and AIP/0.1 provenance.',
  defaultEnabled: true,
  register(ctx) {
    ctx.onDispose(mountPluginStyles());
    ctx.onDispose(bindStudioRuntime(ctx));

    // Live sync from Python backend plugin_api.py /events WebSocket
    ctx.onDispose(
      ctx.socket('/events', (frame) => {
        if (frame && typeof frame === 'object') {
          bumpStudioSync();
        }
      })
    );

    const openSplitPane = () => {
      host.undismissPane?.('writing-studio:canvas');
      host.revealPane?.('writing-studio:canvas');
    };

    const createNewDraft = () => {
      const id = `doc_${Date.now().toString(36)}`;
      void createDocument('Untitled Draft', id)
        .then((res) => {
          $activeDocId.set(res.document.id);
          bumpStudioSync();
        })
        .catch(() => {
          $activeDocId.set(id);
        });
      host.navigate('/writing-studio');
    };

    const toggleDictation = () => {
      openSplitPane();
      triggerStudioDictation();
    };

    ctx.registerMany([
      {
        id: 'page',
        area: ROUTES_AREA,
        data: { path: '/writing-studio' } satisfies RouteContribution,
        render: () => <WritingStudioSurface mode="page" />,
      },
      {
        id: 'nav',
        area: SIDEBAR_NAV_AREA,
        order: 55,
        data: {
          codicon: 'book',
          label: 'Writing Studio',
          path: '/writing-studio',
        } satisfies SidebarNavContribution,
      },
      {
        id: 'canvas',
        area: PANES_AREA,
        title: 'Writing Studio',
        data: {
          placement: 'main',
          dock: { pane: 'workspace', pos: 'right' },
          minWidth: '24rem',
          defaultCollapsed: true,
        },
        render: () => <WritingStudioSurface mode="pane" />,
      },
      {
        id: 'status',
        area: STATUSBAR_AREAS.right,
        order: 78,
        render: () => <StatusbarProvenancePill />,
      },
      {
        id: 'open',
        area: PALETTE_AREA,
        data: {
          id: 'writing-studio.open',
          label: 'Open Writing Studio',
          keywords: ['writing', 'studio', 'editor', 'book', 'essay', 'aip'],
          run: () => host.navigate('/writing-studio'),
        } satisfies PaletteContribution,
      },
      {
        id: 'open-pane',
        area: PALETTE_AREA,
        data: {
          id: 'writing-studio.openPane',
          label: 'Open Writing Studio split pane',
          keywords: ['writing', 'split', 'pane', 'noctowl'],
          run: openSplitPane,
        } satisfies PaletteContribution,
      },
      {
        id: 'new-doc',
        area: PALETTE_AREA,
        data: {
          id: 'writing-studio.newDoc',
          action: 'writing-studio.newDoc',
          label: 'New document in Writing Studio',
          keywords: ['writing', 'new', 'draft', 'document'],
          run: createNewDraft,
        } satisfies PaletteContribution,
      },
      {
        id: 'dictate',
        area: PALETTE_AREA,
        data: {
          id: 'writing-studio.dictate',
          action: 'writing-studio.dictate',
          label: 'Toggle voice dictation in Writing Studio',
          keywords: ['voice', 'dictate', 'mic', 'writing'],
          run: toggleDictation,
        } satisfies PaletteContribution,
      },
      {
        id: 'export',
        area: PALETTE_AREA,
        data: {
          id: 'writing-studio.export',
          label: 'Export document from Writing Studio',
          keywords: ['export', 'markdown', 'html', 'docx', 'aip'],
          run: () => {
            host.navigate('/writing-studio');
            triggerExportDialog();
          },
        } satisfies PaletteContribution,
      },
      {
        id: 'new-doc-keybind',
        area: KEYBINDS_AREA,
        data: {
          id: 'writing-studio.newDoc',
          category: 'view',
          defaults: ['mod+alt+w'],
          label: 'New document in Writing Studio',
          run: createNewDraft,
        } satisfies KeybindContribution,
      },
      {
        id: 'dictate-keybind',
        area: KEYBINDS_AREA,
        data: {
          id: 'writing-studio.dictate',
          category: 'view',
          defaults: ['mod+alt+d'],
          label: 'Toggle voice dictation in Writing Studio',
          run: toggleDictation,
        } satisfies KeybindContribution,
      },
    ]);
  },
};

export default plugin;
