import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('built dist/plugin.js conforms to Hermes Desktop runtime loader allowlist', () => {
  const pluginJs = join(root, 'dist', 'plugin.js');
  assert.equal(existsSync(pluginJs), true, 'dist/plugin.js must be built before running bundle-contract tests');

  const source = readFileSync(pluginJs, 'utf8');
  const allowed = new Set(['@hermes/plugin-sdk', 'react', 'react/jsx-runtime', 'react/jsx-dev-runtime']);
  const topImports = source.match(/^import\b[^;]+;/gm) ?? [];
  assert.ok(topImports.length > 0, 'Expected ESM imports in dist/plugin.js');

  for (const stmt of topImports) {
    const match = /from\s*(['"])([^'"]+)\1/.exec(stmt) || /import\s*(['"])([^'"]+)\1/.exec(stmt);
    assert.ok(match, `Unexpected import syntax: ${stmt}`);
    assert.equal(allowed.has(match[2]), true, `Disallowed runtime import specifier: ${match[2]}`);
  }

  assert.match(source, /export\s*\{[^}]*as\s+default/, 'Expected default HermesPlugin export in dist/plugin.js');
});
