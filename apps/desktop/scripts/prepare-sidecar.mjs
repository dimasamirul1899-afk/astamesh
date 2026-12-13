// Assemble the engine sidecar: server dist + prod node_modules + @astamesh/core.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = join(here, '..');
const root = join(desktop, '..', '..');
const sidecar = join(desktop, 'sidecar');
rmSync(sidecar, { recursive: true, force: true });
mkdirSync(sidecar, { recursive: true });

const serverPkg = JSON.parse(readFileSync(join(root, 'apps/server/package.json'), 'utf8'));
const deps = { ...serverPkg.dependencies };
delete deps['@astamesh/core'];
writeFileSync(join(sidecar, 'package.json'), JSON.stringify({
  name: 'astamesh-engine', version: serverPkg.version, private: true, type: 'module', dependencies: deps,
}, null, 2));
execSync('npm install --omit=dev --no-audit --no-fund', { cwd: sidecar, stdio: 'inherit' });

// @astamesh/core as a real package inside node_modules (ESM resolution).
const coreDest = join(sidecar, 'node_modules', '@astamesh', 'core');
mkdirSync(coreDest, { recursive: true });
cpSync(join(root, 'packages/core/dist'), join(coreDest, 'dist'), { recursive: true });
cpSync(join(root, 'packages/core/package.json'), join(coreDest, 'package.json'));

cpSync(join(root, 'apps/server/dist'), join(sidecar, 'dist'), { recursive: true });
if (!existsSync(join(sidecar, 'dist', 'main.js'))) throw new Error('sidecar dist/main.js missing — build server first');
console.log('[sidecar] siap:', sidecar);
