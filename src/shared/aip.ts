/**
 * AIP — AI Provenance mark (v0.1), interoperable with byoa-writing-studio.
 */
import { Extension, Mark, mergeAttributes } from '@tiptap/core';

export const AIP_VERSION = 'AIP/0.1';
export const AIP_MARK = 'aiProvenance';
export const AIP_ATTR = 'data-ai';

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
