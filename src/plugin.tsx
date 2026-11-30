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
const SPLIT_PANE_ID = 'writing-studio:canvas';

function isStudioRoute(): boolean {
  if (typeof window === 'undefined') return false;
  return /^#\/writing-studio(?:[/?#]|$)/.test(window.location.hash);
}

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
        color: 'var(--ui-text-secondary)',
        fontSize: '0.6875rem',
        cursor: 'pointer',
      }}
    >
      <span>{stats.words}w</span>
      <span>{stats.aiPercent}% AI</span>
      {stats.pastedWords > 0 && <span>{stats.pastedPercent}% pasted</span>}
    </button>
  );
}

const plugin: HermesPlugin = {
  id: 'writing-studio',
  name: 'Writing Studio',
  description: 'Long-form writing canvas with live Hermes agent collaboration, voice dictation, and AIP/0.1 provenance.',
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

    let splitPaneDisposer: (() => void) | null = null;

    const closeSplitPane = () => {
      if (splitPaneDisposer) {
        splitPaneDisposer();
        splitPaneDisposer = null;
      }
    };

    const openFullPage = () => {
      closeSplitPane();
      host.navigate('/writing-studio');
    };

    const openSplitBesideChat = () => {
      if (isStudioRoute()) {
        host.navigate('/');
      }
      if (!splitPaneDisposer) {
        splitPaneDisposer = ctx.register({
          id: 'canvas',
          area: PANES_AREA,
          title: 'Writing Studio',
          data: {
            placement: 'main',
            dock: { pane: 'workspace', pos: 'right' },
            minWidth: '24rem',
          },
          render: () => <WritingStudioSurface mode="pane" onOpenFull={openFullPage} onOpenSplit={openSplitBesideChat} />,
        });
      }
      host.undismissPane?.(SPLIT_PANE_ID);
      host.revealPane?.(SPLIT_PANE_ID);
    };

    // Enforce mutual exclusivity: navigating to /writing-studio closes the split pane
    const syncRouteExclusivity = () => {
      if (isStudioRoute()) {
        closeSplitPane();
      }
    };
    ctx.onDispose(ctx.addEventListener(window, 'hashchange', syncRouteExclusivity));
    ctx.onDispose(ctx.addEventListener(window, 'popstate', syncRouteExclusivity));
    ctx.onDispose(closeSplitPane);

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
      if (!splitPaneDisposer) {
        openFullPage();
      }
    };

    const toggleDictation = () => {
      if (!splitPaneDisposer && !isStudioRoute()) {
        openFullPage();
      }
      triggerStudioDictation();
    };

    ctx.registerMany([
      {
        id: 'page',
        area: ROUTES_AREA,
        data: { path: '/writing-studio' } satisfies RouteContribution,
        render: () => <WritingStudioSurface mode="page" onOpenFull={openFullPage} onOpenSplit={openSplitBesideChat} />,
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
          run: openFullPage,
        } satisfies PaletteContribution,
      },
      {
        id: 'open-pane',
        area: PALETTE_AREA,
        data: {
          id: 'writing-studio.openPane',
          label: 'Open Writing Studio beside chat',
          keywords: ['writing', 'split', 'pane', 'agent', 'chat'],
          run: openSplitBesideChat,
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
            if (!splitPaneDisposer) {
              openFullPage();
            }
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
