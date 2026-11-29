import assert from 'node:assert/strict';
import test from 'node:test';
import { SentenceCorpus, classifyText, launderedSpans } from '../src/shared/classifier.ts';

test('dictated human ideas keep corrections and close rephrases human-origin while net-new filler is AI', () => {
  const corpus = new SentenceCorpus([
    'Local writing studios protect human authorship through verifiable provenance marks.',
  ]);

  const output = classifyText(
    'Local writing studios protect human authorship through verifiable provenance mark. ' +
      'Furthermore, next-generation neural pipelines unlock unprecedented creative synergy.',
    corpus
  );

  assert.equal(output.length, 2);
  assert.equal(output[0].origin, 'correction');
  assert.equal(output[1].origin, 'ai');
});

test('close rephrase of dictated idea remains human-origin', () => {
  const corpus = new SentenceCorpus([
    'Authors keep ownership when local models polish typos without inventing new arguments.',
  ]);

  const output = classifyText(
    'Local models polishing typos without inventing new arguments preserves author ownership.',
    corpus
  );

  assert.equal(output.length, 1);
  assert.equal(output[0].origin, 'rephrase');
});

test('voice-reframed dictated idea with shared core concepts remains human-origin', () => {
  const corpus = new SentenceCorpus([
    'Writing tools feel like chatboxes because every prompt resets your train of thought instead of editing the draft directly.',
  ]);

  const output = classifyText(
    'Traditional AI writing tools act like isolated chatboxes, resetting your train of thought rather than editing the draft directly.',
    corpus
  );

  assert.equal(output.length, 1);
  assert.equal(output[0].origin, 'rephrase');
});

test('anti-laundering catches unmarked paste of ledgered AI sentences', () => {
  const ledger = new SentenceCorpus([
    'Autonomous telemetry loops synthesize latent narrative arcs across chapters.',
  ]);

  const hits = launderedSpans(
    'My own opening thought. Autonomous telemetry loops synthesize latent narrative arcs across chapters.',
    ledger,
    0.85,
    24
  );

  assert.equal(hits.length, 1);
  assert.match(hits[0].text, /Autonomous telemetry loops/);
});
