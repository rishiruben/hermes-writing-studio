import type { Node as PMNode } from '@tiptap/pm/model';
import { AIP_MARK, PASTED_MARK, REFRAMED_MARK } from './aip.ts';
import { blockToText, provenanceStats, type ProvenanceStats } from './blocks.ts';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'document'
  );
}

export interface ClientExportPayload {
  mimeType: string;
  filename: string;
  content: string;
  stats: ProvenanceStats;
}

export function exportMarkdownClient(docNode: PMNode, title: string): ClientExportPayload {
  const stats = provenanceStats(docNode);
  const pastedMeta = stats.pastedWords > 0 ? ` | ${stats.pastedWords} pasted (${stats.pastedPercent}%)` : '';
  let md = `# ${title}\n\n`;
  md += `<!-- AIP Metadata: ${stats.words} words | ${stats.aiWords} AI (${stats.aiPercent}%)${pastedMeta} | Standard: AIP/0.1 -->\n\n`;

  docNode.forEach((block) => {
    if (block.isTextblock) {
      let blockMd = '';
      if (block.type.name === 'heading') {
        blockMd += '#'.repeat(block.attrs.level || 1) + ' ';
      }
      block.forEach((child) => {
        const aiMark = child.marks.find((m) => m.type.name === AIP_MARK);
        const pastedMark = child.marks.find((m) => m.type.name === PASTED_MARK);
        const reframedMark = child.marks.find((m) => m.type.name === REFRAMED_MARK);
        let text = child.text || '';
        if (child.marks.some((m) => m.type.name === 'bold')) text = `**${text}**`;
        if (child.marks.some((m) => m.type.name === 'italic')) text = `*${text}*`;
        if (child.marks.some((m) => m.type.name === 'code')) text = `\`${text}\``;
        if (aiMark) {
          const agent = escapeHtml(String(aiMark.attrs?.agent || 'agent'));
          blockMd += `<span data-ai="true" class="aip" data-ai-agent="${agent}">${text}</span>`;
        } else if (pastedMark) {
          blockMd += `<span data-pasted="true" class="aip-pasted">${text}</span>`;
        } else if (reframedMark) {
          blockMd += `<span data-human-reframed="true" class="aip-reframed">${text}</span>`;
        } else {
          blockMd += text;
        }
      });
      md += blockMd + '\n\n';
    } else {
      md += blockToText(block) + '\n\n';
    }
  });

  return {
    mimeType: 'text/markdown',
    filename: `${slugify(title)}.md`,
    content: md.trim() + '\n',
    stats,
  };
}

export function exportHtmlClient(docNode: PMNode, title: string): ClientExportPayload {
  const stats = provenanceStats(docNode);
  const safeTitle = escapeHtml(title);
  let body = '';

  docNode.forEach((block) => {
    const tag = block.type.name === 'heading' ? `h${block.attrs.level || 1}` : 'p';
    body += `<${tag}>`;
    block.forEach((child) => {
      const aiMark = child.marks.find((m) => m.type.name === AIP_MARK);
      const pastedMark = child.marks.find((m) => m.type.name === PASTED_MARK);
      const reframedMark = child.marks.find((m) => m.type.name === REFRAMED_MARK);
      let inner = escapeHtml(child.text || '');
      if (child.marks.some((m) => m.type.name === 'bold')) inner = `<strong>${inner}</strong>`;
      if (child.marks.some((m) => m.type.name === 'italic')) inner = `<em>${inner}</em>`;
      if (child.marks.some((m) => m.type.name === 'code')) inner = `<code>${inner}</code>`;
      if (aiMark) {
        const agent = escapeHtml(String(aiMark.attrs?.agent || 'agent'));
        body += `<span data-ai="true" class="aip" data-ai-agent="${agent}" title="AI-origin (${agent})">${inner}<sup class="aip-badge">AI</sup></span>`;
      } else if (pastedMark) {
        body += `<span data-pasted="true" class="aip-pasted" title="Pasted from external source (unverified origin)">${inner}<sup class="aip-pasted-badge">PASTED</sup></span>`;
      } else if (reframedMark) {
        body += `<span data-human-reframed="true" class="aip-reframed" title="Human idea (voice reframed)">${inner}</span>`;
      } else {
        body += inner;
      }
    });
    body += `</${tag}>\n`;
  });

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${safeTitle}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="aip-version" content="0.1">
  <style>
    body { font-family: "Crimson Pro", Georgia, serif; line-height: 1.75; color: #1e293b; max-width: 760px; margin: 40px auto; padding: 0 20px; }
    .aip { background-color: rgba(99, 102, 241, 0.12); border-bottom: 1.5px dashed #6366f1; border-radius: 3px; padding: 1px 4px; }
    .aip-badge { font-family: sans-serif; font-size: 0.65rem; font-weight: 700; color: #4f46e5; margin-left: 2px; }
    .aip-reframed { border-bottom: 1.5px dotted #10b981; border-radius: 2px; padding: 1px 2px; }
    .aip-pasted { background-color: rgba(245, 158, 11, 0.14); border-bottom: 1.5px dashed #d97706; border-radius: 3px; padding: 1px 4px; }
    .aip-pasted-badge { font-family: sans-serif; font-size: 0.65rem; font-weight: 700; color: #b45309; margin-left: 2px; }
    .aip-header { font-family: sans-serif; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 16px; margin-bottom: 2rem; font-size: 0.85rem; color: #64748b; display: flex; justify-content: space-between; }
    .aip-pill { background: #e0e7ff; color: #3730a3; padding: 3px 8px; border-radius: 9999px; font-weight: 600; font-size: 0.75rem; }
    .aip-pasted-pill { background: #fef3c7; color: #b45309; padding: 3px 8px; border-radius: 9999px; font-weight: 600; font-size: 0.75rem; margin-left: 6px; }
  </style>
</head>
<body>
  <div class="aip-header">
    <div><strong>Document Provenance</strong> (AIP/0.1 Standard): ${stats.words} words total</div>
    <div><span class="aip-pill">${stats.aiPercent}% AI (${stats.aiWords} words)</span>${stats.pastedWords > 0 ? `<span class="aip-pasted-pill">${stats.pastedPercent}% pasted (${stats.pastedWords} words)</span>` : ''}</div>
  </div>
  <h1>${safeTitle}</h1>
  ${body}
</body>
</html>`;

  return {
    mimeType: 'text/html',
    filename: `${slugify(title)}.html`,
    content: html,
    stats,
  };
}
