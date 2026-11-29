/** Pure ProseMirror helpers shared by the editor, provenance stats, and client exports. */
import type { Node as PMNode } from '@tiptap/pm/model';
import { AIP_MARK, PASTED_MARK } from './aip.ts';

export const OBJ = '\uFFFC';

export function inlineString(block: PMNode): string {
  let s = '';
  block.forEach((child) => {
    s += child.isText ? (child.text ?? '') : OBJ.repeat(child.nodeSize);
  });
  return s;
}

export function aiMask(block: PMNode): boolean[] {
  const mask: boolean[] = [];
  block.forEach((child) => {
    const isAi = child.marks.some((m) => m.type.name === AIP_MARK);
    for (let i = 0; i < child.nodeSize; i++) mask.push(isAi);
  });
  return mask;
}

export function nonHumanMask(block: PMNode): boolean[] {
  const mask: boolean[] = [];
  block.forEach((child) => {
    const isNonHuman = child.marks.some((m) => m.type.name === AIP_MARK || m.type.name === PASTED_MARK);
    for (let i = 0; i < child.nodeSize; i++) mask.push(isNonHuman);
  });
  return mask;
}

export interface TopBlock {
  node: PMNode;
  pos: number;
  index: number;
  id: string | null;
}

export function topLevelBlocks(doc: PMNode): TopBlock[] {
  const out: TopBlock[] = [];
  doc.forEach((node, offset, index) => out.push({ node, pos: offset, index, id: node.attrs.id ?? null }));
  return out;
}

export interface TextblockRef {
  node: PMNode;
  pos: number;
  contentStart: number;
}

export function textblocksIn(node: PMNode, basePos: number): TextblockRef[] {
  const out: TextblockRef[] = [];
  if (node.isTextblock) return [{ node, pos: basePos, contentStart: basePos + 1 }];
  node.descendants((child, rel) => {
    if (child.isTextblock) {
      const pos = basePos + 1 + rel;
      out.push({ node: child, pos, contentStart: pos + 1 });
      return false;
    }
    return true;
  });
  return out;
}

export function humanRuns(block: PMNode): string[] {
  const s = inlineString(block);
  const mask = nonHumanMask(block);
  const runs: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (mask[i]) {
      if (cur.trim()) runs.push(cur);
      cur = '';
    } else cur += s[i] === OBJ ? ' ' : s[i];
  }
  if (cur.trim()) runs.push(cur);
  return runs;
}

export function aiRuns(block: PMNode): string[] {
  const s = inlineString(block);
  const mask = aiMask(block);
  const runs: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (!mask[i]) {
      if (cur.trim()) runs.push(cur.trim());
      cur = '';
    } else cur += s[i] === OBJ ? ' ' : s[i];
  }
  if (cur.trim()) runs.push(cur.trim());
  return runs;
}

export function humanTextOfDoc(doc: PMNode): string[] {
  const out: string[] = [];
  for (const tb of textblocksIn(doc, -1)) out.push(...humanRuns(tb.node));
  return out;
}

function plain(block: PMNode): string {
  return inlineString(block).replace(new RegExp(OBJ, 'g'), ' ');
}

export function blockToText(node: PMNode, indent = ''): string {
  switch (node.type.name) {
    case 'paragraph':
      return indent + plain(node);
    case 'heading':
      return '#'.repeat(node.attrs.level ?? 1) + ' ' + plain(node);
    case 'codeBlock':
      return '```' + (node.attrs.language ?? '') + '\n' + node.textContent + '\n```';
    case 'horizontalRule':
      return '---';
    case 'blockquote': {
      const lines: string[] = [];
      node.forEach((c) => lines.push(blockToText(c).split('\n').map((l) => '> ' + l).join('\n')));
      return lines.join('\n>\n');
    }
    case 'bulletList':
    case 'orderedList': {
      const lines: string[] = [];
      let n = node.attrs.start ?? 1;
      node.forEach((item) => {
        const bullet = node.type.name === 'bulletList' ? '- ' : `${n++}. `;
        let first = true;
        item.forEach((c) => {
          if (c.type.name === 'bulletList' || c.type.name === 'orderedList') lines.push(blockToText(c, indent + '  '));
          else {
            lines.push((first ? indent + bullet : indent + '  ') + blockToText(c).trimStart());
            first = false;
          }
        });
      });
      return lines.join('\n');
    }
    case 'table': {
      const rows: string[] = [];
      node.forEach((row, _o, ri) => {
        const cells: string[] = [];
        row.forEach((cell) => cells.push(cell.textContent.replace(/\|/g, '\\|')));
        rows.push('| ' + cells.join(' | ') + ' |');
        if (ri === 0) rows.push('|' + cells.map(() => ' --- ').join('|') + '|');
      });
      return rows.join('\n');
    }
    default:
      return node.textContent;
  }
}

export interface OutlineItem {
  id: string | null;
  level: number;
  text: string;
}

export function outline(doc: PMNode): OutlineItem[] {
  return topLevelBlocks(doc)
    .filter((b) => b.node.type.name === 'heading')
    .map((b) => ({ id: b.id, level: b.node.attrs.level as number, text: b.node.textContent }));
}

export interface ProvenanceStats {
  words: number;
  aiWords: number;
  humanWords: number;
  pastedWords: number;
  chars: number;
  aiChars: number;
  pastedChars: number;
  aiPercent: number;
  pastedPercent: number;
}

const wordCount = (s: string) => (s.match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) ?? []).length;

export function provenanceStats(doc: PMNode): ProvenanceStats {
  let aiWords = 0;
  let humanWords = 0;
  let pastedWords = 0;
  let chars = 0;
  let aiChars = 0;
  let pastedChars = 0;
  for (const tb of textblocksIn(doc, -1)) {
    const s = inlineString(tb.node);
    const ai = aiRuns(tb.node);
    const hu = humanRuns(tb.node);
    const pastedMask: boolean[] = [];
    tb.node.forEach((child) => {
      const isAi = child.marks.some((m) => m.type.name === AIP_MARK);
      const isPasted = !isAi && child.marks.some((m) => m.type.name === PASTED_MARK);
      for (let i = 0; i < child.nodeSize; i++) pastedMask.push(isPasted);
    });
    let curPasted = '';
    for (let i = 0; i < s.length; i++) {
      if (pastedMask[i]) curPasted += s[i] === OBJ ? ' ' : s[i];
      else if (curPasted.trim()) {
        pastedWords += wordCount(curPasted);
        pastedChars += curPasted.trim().length;
        curPasted = '';
      } else {
        curPasted = '';
      }
    }
    if (curPasted.trim()) {
      pastedWords += wordCount(curPasted);
      pastedChars += curPasted.trim().length;
    }
    for (const r of ai) {
      aiWords += wordCount(r);
      aiChars += r.length;
    }
    for (const r of hu) humanWords += wordCount(r);
    chars += tb.node.textContent.length;
  }
  const words = aiWords + humanWords + pastedWords;
  return {
    words,
    aiWords,
    humanWords,
    pastedWords,
    chars,
    aiChars,
    pastedChars,
    aiPercent: words ? Math.round((aiWords / words) * 1000) / 10 : 0,
    pastedPercent: words ? Math.round((pastedWords / words) * 1000) / 10 : 0,
  };
}

export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function blockFingerprint(node: PMNode): string {
  return fnv1a(JSON.stringify(node.toJSON()));
}
