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

// Standalone Node 24 runtime for the sidecar: Electron's embedded Node (20.x)
// lacks node:sqlite, so the engine runs on its own pinned runtime.
const NODE_VERSION = 'v24.11.1';
const platform = process.env.SIDECAR_PLATFORM ?? process.platform;
const arch = process.env.SIDECAR_ARCH ?? 'x64';
const runtimeDir = join(sidecar, 'runtime');
mkdirSync(runtimeDir, { recursive: true });
if (platform === 'win32') {
  const url = `https://nodejs.org/dist/${NODE_VERSION}/win-${arch}/node.exe`;
  execSync(`curl -fsSL ${url} -o "${join(runtimeDir, 'node.exe')}"`, { stdio: 'inherit' });
} else {
  const tarball = `node-${NODE_VERSION}-${platform}-${arch}.tar.xz`;
  execSync(`curl -fsSL https://nodejs.org/dist/${NODE_VERSION}/${tarball} -o "${join(runtimeDir, tarball)}"`, { stdio: 'inherit' });
  execSync(`tar --no-same-owner -xJf "${join(runtimeDir, tarball)}" -C "${runtimeDir}" --strip-components=2 "node-${NODE_VERSION}-${platform}-${arch}/bin/node"`, { stdio: 'inherit' });
  rmSync(join(runtimeDir, tarball));
}
console.log('[sidecar] runtime node', NODE_VERSION, platform, arch);
if (!existsSync(join(sidecar, 'dist', 'main.js'))) throw new Error('sidecar dist/main.js missing — build server first');
console.log('[sidecar] siap:', sidecar);
