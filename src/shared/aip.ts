/**
 * AIP — AI Provenance mark (v0.1), interoperable with byoa-writing-studio.
 */
import { Extension, Mark, mergeAttributes } from '@tiptap/core';

export const AIP_VERSION = 'AIP/0.1';
export const AIP_MARK = 'aiProvenance';
export const AIP_ATTR = 'data-ai';
export const REFRAMED_MARK = 'humanReframed';
export const REFRAMED_ATTR = 'data-human-reframed';
export const PASTED_MARK = 'pastedProvenance';
export const PASTED_ATTR = 'data-pasted';

export interface AipAttrs {
  agent: string;
  action: string;
  ts: string;
}

export const AiProvenance = Mark.create({
  name: AIP_MARK,
  priority: 10_000,
  inclusive: false,
  spanning: true,

  addAttributes() {
    return {
      agent: {
        default: 'agent',
        parseHTML: (el) => el.getAttribute('data-ai-agent') ?? 'agent',
        renderHTML: (a) => ({ 'data-ai-agent': a.agent }),
      },
      action: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-ai-action') ?? '',
        renderHTML: (a) => ({ 'data-ai-action': a.action }),
      },
      ts: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-ai-ts') ?? '',
        renderHTML: (a) => ({ 'data-ai-ts': a.ts }),
      },
    };
  },

  parseHTML() {
    return [{ tag: `span[${AIP_ATTR}="true"]` }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ [AIP_ATTR]: 'true', class: 'aip' }, HTMLAttributes), 0];
  },
});

export const HumanReframed = Mark.create({
  name: REFRAMED_MARK,
  priority: 8_000,
  inclusive: false,
  spanning: true,

  addAttributes() {
    return {
      agent: {
        default: 'agent',
        parseHTML: (el) => el.getAttribute('data-reframed-agent') ?? 'agent',
        renderHTML: (a) => ({ 'data-reframed-agent': a.agent }),
      },
      basis: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-reframed-basis') ?? '',
        renderHTML: (a) => (a.basis ? { 'data-reframed-basis': a.basis } : {}),
      },
      ts: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-reframed-ts') ?? '',
        renderHTML: (a) => ({ 'data-reframed-ts': a.ts }),
      },
    };
  },

  parseHTML() {
    return [{ tag: `span[${REFRAMED_ATTR}="true"]` }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ [REFRAMED_ATTR]: 'true', class: 'aip-reframed' }, HTMLAttributes), 0];
  },
});

export const PastedProvenance = Mark.create({
  name: PASTED_MARK,
  priority: 9_000,
  inclusive: false,
  spanning: true,

  addAttributes() {
    return {
      ts: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-pasted-ts') ?? '',
        renderHTML: (a) => ({ 'data-pasted-ts': a.ts }),
      },
      chars: {
        default: 0,
        parseHTML: (el) => Number(el.getAttribute('data-pasted-chars') ?? 0),
        renderHTML: (a) => ({ 'data-pasted-chars': String(a.chars ?? 0) }),
      },
    };
  },

  parseHTML() {
    return [{ tag: `span[${PASTED_ATTR}="true"]` }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ [PASTED_ATTR]: 'true', class: 'aip-pasted' }, HTMLAttributes), 0];
  },
});

export const BLOCK_TYPES = [
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'bulletList',
  'orderedList',
  'table',
  'horizontalRule',
];

export const BlockId = Extension.create({
  name: 'blockId',
  addGlobalAttributes() {
    return [
      {
        types: BLOCK_TYPES,
        attributes: {
          id: {
            default: null,
            keepOnSplit: false,
            parseHTML: (el) => el.getAttribute('data-block-id'),
            renderHTML: (a) => (a.id ? { 'data-block-id': a.id } : {}),
          },
        },
      },
    ];
  },
});
