import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pluginJs = join(root, 'dist', 'plugin.js');

if (!existsSync(pluginJs)) {
  console.error('dist/plugin.js not found. Run `npm run build` first.');
  process.exit(1);
}

const source = readFileSync(pluginJs, 'utf8');
const allowed = new Set(['@hermes/plugin-sdk', 'react', 'react/jsx-runtime', 'react/jsx-dev-runtime']);

// Check static ESM imports/exports at top-level or anywhere in bundle
const importRe = /(?:from\s*|import\s*\(\s*|import\s+)(['"])([^'"]+)\1/g;
const badImports = new Set();
for (const match of source.matchAll(importRe)) {
  const spec = match[2];
  // Only check real import syntax outside strings by filtering known non-specifiers via AST-free prefix check:
  // Rollup emits `import ... from "<spec>"` at top of bundle.
  if (spec.startsWith('.') || spec.startsWith('/') || /^[a-zA-Z][\w+.-]*:/.test(spec)) {
    badImports.add(spec);
  }
}

// Verify all top-level module imports match allowlist
const topImports = source.match(/^import\b[^;]+;/gm) ?? [];
for (const line of topImports) {
  const m = /from\s*(['"])([^'"]+)\1/.exec(line) || /import\s*(['"])([^'"]+)\1/.exec(line);
  if (m && !allowed.has(m[2])) {
    badImports.add(m[2]);
  }
}

if (badImports.size > 0) {
  console.error('Unsupported external imports in dist/plugin.js:', [...badImports]);
  process.exit(1);
}

const hermesRoot = join(process.env.HOME || '', '.hermes', 'hermes-agent');
const pyBin = join(hermesRoot, 'venv', 'bin', 'python');
const python = existsSync(pyBin) ? pyBin : 'python3';

if (existsSync(join(hermesRoot, 'hermes_cli', 'plugin_validate_desktop.py'))) {
  const script = `
import sys
sys.path.insert(0, ${JSON.stringify(hermesRoot)})
from pathlib import Path
from hermes_cli.plugin_validate_desktop import desktop_surface_findings, desktop_review_findings
src = Path(${JSON.stringify(pluginJs)}).read_text(encoding='utf-8')
refused = desktop_surface_findings(src)
review = desktop_review_findings(src)
print('desktop_surface_findings:', refused)
print('desktop_review_findings:', review)
assert not refused, f'Refused desktop findings: {refused}'
assert not review, f'Review cues found: {review}'
`;
  execFileSync(python, ['-c', script], { stdio: 'inherit' });
} else {
  console.log('Hermes validator not found locally; skipping Python desktop_surface_findings check.');
}

console.log('Desktop bundle contract & admission lint passed.');
