import { getSchema, type AnyExtension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { AiProvenance, BlockId, HumanReframed, PastedProvenance } from './aip.ts';

export function schemaExtensions(): AnyExtension[] {
  return [
    AiProvenance,
    HumanReframed,
    PastedProvenance,
    StarterKit.configure({
      link: { openOnClick: false, autolink: true },
    }),
    TableKit.configure({ table: { resizable: false } }),
    BlockId,
  ];
}

let cached: ReturnType<typeof getSchema> | null = null;
export function sharedSchema() {
  if (!cached) cached = getSchema(schemaExtensions());
  return cached;
}

export const EMPTY_DOC = {
  type: 'doc',
  content: [{ type: 'paragraph' }],
};
