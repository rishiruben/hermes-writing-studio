import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState, Plugin, PluginKey } from '@tiptap/pm/state';
import { RemoveMarkStep } from '@tiptap/pm/transform';
import { AIP_MARK } from '../src/shared/aip.ts';
import { provenanceStats } from '../src/shared/blocks.ts';
import { exportHtmlClient, exportMarkdownClient } from '../src/shared/export-client.ts';
import { sharedSchema } from '../src/shared/schema.ts';

test('non-overridable ProseMirror guard blocks RemoveMarkStep on aiProvenance while allowing bold removal', () => {
  const schema = sharedSchema();
  const aiMark = schema.marks[AIP_MARK].create({
    agent: 'noctowl',
    action: 'act_1',
    ts: '2026-11-26T00:00:00Z',
  });
  const boldMark = schema.marks.bold.create();

  const doc = schema.nodes.doc.create({}, [
    schema.nodes.paragraph.create({ id: 'blk_1' }, [
      schema.text('Human idea. '),
      schema.text('AI expansion.', [aiMark, boldMark]),
    ]),
  ]);

  const guardKey = new PluginKey('nonOverridableAip');
  const guard = new Plugin({
    key: guardKey,
    filterTransaction(tr) {
      for (const step of tr.steps) {
        if (step instanceof RemoveMarkStep && step.mark.type.name === AIP_MARK) {
          return false;
        }
      }
      return true;
    },
  });

  const state = EditorState.create({ doc, plugins: [guard] });

  // Attempt to remove aiProvenance -> rejected
  const stripAiTr = state.tr.removeMark(1, doc.content.size - 1, aiMark);
  const afterStripAi = state.apply(stripAiTr);
  const statsAfterStrip = provenanceStats(afterStripAi.doc);
  assert.equal(statsAfterStrip.aiWords, 2);
  assert.equal(statsAfterStrip.humanWords, 2);

  // Attempt to remove bold -> allowed, aiProvenance preserved
  const stripBoldTr = state.tr.removeMark(1, doc.content.size - 1, boldMark);
  const afterStripBold = state.apply(stripBoldTr);
  const statsAfterBold = provenanceStats(afterStripBold.doc);
  assert.equal(statsAfterBold.aiWords, 2);

  // Client Markdown & HTML exports preserve AIP/0.1 tags
  const md = exportMarkdownClient(afterStripBold.doc, 'Draft');
  assert.match(md.content, /Standard: AIP\/0\.1/);
  assert.match(md.content, /<span data-ai="true" class="aip" data-ai-agent="noctowl">AI expansion\.<\/span>/);

  const html = exportHtmlClient(afterStripBold.doc, 'Draft');
  assert.match(html.content, /name="aip-version" content="0\.1"/);
  assert.match(html.content, /<sup class="aip-badge">AI<\/sup>/);
});
