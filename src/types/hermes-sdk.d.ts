/// <reference types="vite/client" />

declare module '@hermes/plugin-sdk' {
  import type { ReactNode } from 'react';

  export interface ReadableAtom<T = unknown> {
    get(): T;
    subscribe(listener: (value: T) => void): () => void;
    listen(listener: (value: T) => void): () => void;
  }

  export interface WritableAtom<T = unknown> extends ReadableAtom<T> {
    set(value: T): void;
  }

  export interface PluginFileDialogOptions {
    defaultPath?: string;
    filters?: Array<{ extensions: string[]; name: string }>;
    title?: string;
  }

  export interface PluginStorage {
    get<T>(key: string, fallback: T): T;
    set(key: string, value: unknown): void;
    remove(key: string): void;
  }

  export interface PluginOs {
    notify: (input: { title: string; body?: string; tag?: string }) => void;
    openExternal: (url: string) => Promise<boolean>;
    revealPath: (path: string) => Promise<boolean>;
    pickSavePath: (options?: PluginFileDialogOptions) => Promise<null | string>;
    pickOpenPath: (options?: PluginFileDialogOptions) => Promise<null | string>;
    writeClipboard: (text: string) => Promise<boolean>;
  }

  export interface PluginRestOptions {
    method?: string;
    body?: unknown;
    upload?: { filename: string; contentType?: string; bytes: ArrayBuffer };
    timeoutMs?: number;
  }

  export interface PluginContribution {
    id: string;
    area: string;
    title?: string;
    order?: number;
    when?: () => boolean;
    enabled?: boolean;
    render?: () => ReactNode;
    data?: unknown;
  }

  export interface PluginContext {
    readonly source: string;
    register: (c: PluginContribution) => () => void;
    registerMany: (cs: PluginContribution[]) => () => void;
    onDispose: (fn: () => void) => void;
    onEvent: (type: string, listener: (event: unknown) => void) => () => void;
    setTimeout: (fn: () => void, ms: number) => () => void;
    setInterval: (fn: () => void, ms: number) => () => void;
    addEventListener: (
      target: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: AddEventListenerOptions | boolean
    ) => () => void;
    rest: <T>(path: string, opts?: PluginRestOptions) => Promise<T>;
    socket: (path: string, onMessage: (data: unknown) => void) => () => void;
    os: PluginOs;
    storage: PluginStorage;
  }

  export interface HermesPlugin {
    id: string;
    name?: string;
    description?: string;
    defaultEnabled?: boolean;
    capabilities?: readonly string[];
    register: (ctx: PluginContext) => void;
  }

  export interface RouteContribution {
    path: string;
  }

  export interface SidebarNavContribution {
    codicon?: string;
    label: string;
    path: string;
  }

  export interface PaletteContribution {
    id: string;
    action?: string;
    label: string;
    keywords?: string[];
    run: () => void;
  }

  export interface KeybindContribution {
    id: string;
    category?: string;
    defaults: string[];
    label: string;
    run: () => void;
  }

  export const ROUTES_AREA: string;
  export const SIDEBAR_NAV_AREA: string;
  export const PALETTE_AREA: string;
  export const KEYBINDS_AREA: string;
  export const PANES_AREA: string;
  export const STATUSBAR_AREAS: { left: string; right: string };

  export const host: {
    state: {
      activeSessionId: ReadableAtom<null | string>;
      awaitingResponse: ReadableAtom<boolean>;
      busy: ReadableAtom<boolean>;
      connectionId: ReadableAtom<null | string>;
      cwd: ReadableAtom<string>;
      focusedSessionId: ReadableAtom<null | string>;
      focusedStoredSessionId: ReadableAtom<null | string>;
      gateway: ReadableAtom<string>;
      model: ReadableAtom<string>;
      profile: ReadableAtom<string>;
    };
    notify: (input: { kind?: 'info' | 'success' | 'warning' | 'error'; title?: string; message: string }) => void;
    notifyError: (error: unknown, fallback?: string) => void;
    navigate: (path: string) => void;
    revealPane?: (paneId: string) => void;
    undismissPane?: (paneId: string) => void;
    paneVisibility?: (paneId: string) => ReadableAtom<boolean>;
    request: <T>(method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>;
    composer: {
      getDraft: (sessionId?: null | string) => Promise<null | string>;
      setDraft: (sessionId: null | string, text: string) => Promise<boolean>;
      insertText: (sessionId: null | string, text: string, opts?: { mode?: 'block' | 'inline' | 'prefix' }) => Promise<boolean>;
      submit: (sessionId: null | string, text: string) => boolean;
      focus: (sessionId?: null | string) => void;
    };
  };

  export function resolveSiblingWsUrl(
    route: { connectionId?: null | string; profile?: null | string },
    path: string,
    options?: { stripGatewayCredential?: boolean }
  ): Promise<string>;

  export function atom<T>(initial: T): WritableAtom<T>;
  export function useValue<T>(atom: ReadableAtom<T>): T;
  export function cn(...inputs: Array<string | false | null | undefined>): string;
  export function randomUuid(): string;
}
