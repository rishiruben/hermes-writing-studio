import { execFileSync, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hermesHome = join(process.env.HOME || '', '.hermes');
const desktopTarget = join(hermesHome, 'desktop-plugins', 'writing-studio');
const pluginTarget = join(hermesHome, 'plugins', 'writing-studio');

function parseSshTarget(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--ssh') {
      const target = argv[i + 1];
      if (!target || target.startsWith('-')) {
        throw new Error('Missing remote target after --ssh (expected user@host)');
      }
      return target;
    }
    if (arg.startsWith('--ssh=')) {
      const target = arg.slice('--ssh='.length);
      if (!target) {
        throw new Error('Missing remote target after --ssh=');
      }
      return target;
    }
  }
  return null;
}

const sshTarget = parseSshTarget(process.argv.slice(2));

execSync('npm run build && npm run lint:desktop', { cwd: root, stdio: 'inherit' });

mkdirSync(desktopTarget, { recursive: true });
cpSync(join(root, 'dist', 'plugin.js'), join(desktopTarget, 'plugin.js'));

if (existsSync(pluginTarget)) {
  rmSync(join(pluginTarget, 'dashboard'), { recursive: true, force: true });
}
mkdirSync(join(pluginTarget, 'dashboard'), { recursive: true });
mkdirSync(join(pluginTarget, 'policy'), { recursive: true });

cpSync(join(root, 'plugin.yaml'), join(pluginTarget, 'plugin.yaml'));
cpSync(join(root, '__init__.py'), join(pluginTarget, '__init__.py'));
cpSync(join(root, 'policy', 'boundary-policy.json'), join(pluginTarget, 'policy', 'boundary-policy.json'));
cpSync(join(root, 'dashboard'), join(pluginTarget, 'dashboard'), {
  recursive: true,
  filter: (src) => !src.includes('__pycache__') && !src.endsWith('.pyc'),
});

if (sshTarget) {
  const remoteScript = [
    'set -e',
    'PLUGIN_DIR="$HOME/.hermes/plugins/writing-studio"',
    'rm -rf "$PLUGIN_DIR/dashboard"',
    'mkdir -p "$PLUGIN_DIR/dashboard" "$PLUGIN_DIR/policy"',
    'tar -xf - -C "$PLUGIN_DIR"',
    'if command -v hermes >/dev/null 2>&1; then',
    '  hermes plugins enable writing-studio || true',
    'elif [ -x "$HOME/.local/bin/hermes" ]; then',
    '  "$HOME/.local/bin/hermes" plugins enable writing-studio || true',
    'fi',
  ].join('\n');

  const tarBuffer = execFileSync(
    'tar',
    ['--exclude=__pycache__', '--exclude=*.pyc', '-cf', '-', 'plugin.yaml', '__init__.py', 'policy/boundary-policy.json', 'dashboard'],
    { cwd: root }
  );

  execFileSync('ssh', [sshTarget, remoteScript], {
    input: tarBuffer,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
}

console.log('\nInstalled Writing Studio plugin:');
console.log(`  Desktop UI : ${join(desktopTarget, 'plugin.js')}`);
console.log(`  Agent/API  : ${pluginTarget}`);
if (sshTarget) {
  console.log(`  Remote SSH : ${sshTarget}:~/.hermes/plugins/writing-studio`);
}
console.log('\nNext: enable "Writing Studio" in Hermes Desktop (Capabilities -> Plugins)');
console.log('and run `hermes plugins enable writing-studio` to mount the backend API.');
