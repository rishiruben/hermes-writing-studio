import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hermesHome = join(process.env.HOME || '', '.hermes');
const desktopTarget = join(hermesHome, 'desktop-plugins', 'writing-studio');
const pluginTarget = join(hermesHome, 'plugins', 'writing-studio');

execSync('npm run build && npm run lint:desktop', { cwd: root, stdio: 'inherit' });

mkdirSync(desktopTarget, { recursive: true });
cpSync(join(root, 'dist', 'plugin.js'), join(desktopTarget, 'plugin.js'));

if (existsSync(pluginTarget)) {
  rmSync(join(pluginTarget, 'dashboard'), { recursive: true, force: true });
}
mkdirSync(join(pluginTarget, 'dashboard'), { recursive: true });
mkdirSync(join(pluginTarget, 'policy'), { recursive: true });

cpSync(join(root, 'plugin.yaml'), join(pluginTarget, 'plugin.yaml'));
cpSync(join(root, 'policy', 'boundary-policy.json'), join(pluginTarget, 'policy', 'boundary-policy.json'));
cpSync(join(root, 'dashboard'), join(pluginTarget, 'dashboard'), {
  recursive: true,
  filter: (src) => !src.includes('__pycache__') && !src.endsWith('.pyc'),
});

console.log('\nInstalled Writing Studio plugin:');
console.log(`  Desktop UI : ${join(desktopTarget, 'plugin.js')}`);
console.log(`  Agent/API  : ${pluginTarget}`);
console.log('\nNext: enable "writing-studio" in Hermes Desktop (Settings -> Plugins)');
console.log('and run `hermes plugins enable writing-studio` to mount the backend API.');
