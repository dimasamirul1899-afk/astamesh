// Assemble the local-engine sidecar for Tauri: server dist + prod
// node_modules + @astamesh/core + pinned Node runtime as externalBin.
// Output (under src-tauri/):
//   sidecar/server/{dist,node_modules,package.json}
//   sidecar/web-dist/            (SPA served by the local engine, parity)
//   binaries/astamesh-node-<target-triple>[.exe]
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..');
const root = join(app, '..', '..');
const srcTauri = join(app, 'src-tauri');
const sidecar = join(srcTauri, 'sidecar');
const binaries = join(srcTauri, 'binaries');
rmSync(sidecar, { recursive: true, force: true });
mkdirSync(join(sidecar, 'server'), { recursive: true });
mkdirSync(binaries, { recursive: true });

// --- server payload -------------------------------------------------------
const serverPkg = JSON.parse(readFileSync(join(root, 'apps/server/package.json'), 'utf8'));
const deps = { ...serverPkg.dependencies };
delete deps['@astamesh/core'];
writeFileSync(join(sidecar, 'server', 'package.json'), JSON.stringify({
  name: 'astamesh-engine', version: serverPkg.version, private: true, type: 'module', dependencies: deps,
}, null, 2));
execSync('npm install --omit=dev --no-audit --no-fund', { cwd: join(sidecar, 'server'), stdio: 'inherit' });

// WireShade ships all supported native builds in one npm package. Bundle
// only the target runtime and fail early if that binding is missing.
const platform = process.env.SIDECAR_PLATFORM ?? process.platform;
const arch = process.env.SIDECAR_ARCH ?? 'x64';
const wireShade = join(sidecar, 'server', 'node_modules', 'wireshade');
const binding = platform === 'win32'
  ? `wireshade.win32-${arch}-msvc.node`
  : `wireshade.linux-${arch}-gnu.node`;
if (!existsSync(join(wireShade, binding))) throw new Error('Missing WireShade binding: ' + binding);
for (const file of readdirSync(wireShade)) {
  if (file.endsWith('.node') && file !== binding) rmSync(join(wireShade, file));
}

const coreDest = join(sidecar, 'server', 'node_modules', '@astamesh', 'core');
mkdirSync(coreDest, { recursive: true });
cpSync(join(root, 'packages/core/dist'), join(coreDest, 'dist'), { recursive: true });
cpSync(join(root, 'packages/core/package.json'), join(coreDest, 'package.json'));
cpSync(join(root, 'apps/server/dist'), join(sidecar, 'server', 'dist'), {
  recursive: true,
  // tsc leaves old outputs behind after deleting the manual proxy module.
  filter: path => !/[\\/]muse-proxy\.(js|js\.map|d\.ts)$/.test(path),
});
cpSync(join(root, 'apps/web/dist'), join(sidecar, 'web-dist'), { recursive: true });

// --- pinned Node runtime (engine needs node:sqlite from Node >= 22) -------
const NODE_VERSION = 'v24.11.1';
const triple = platform === 'win32' ? 'x86_64-pc-windows-msvc' : 'x86_64-unknown-linux-gnu';
const binName = platform === 'win32' ? `astamesh-node-${triple}.exe` : `astamesh-node-${triple}`;
const binPath = join(binaries, binName);
if (platform === 'win32') {
  execSync(`curl -fsSL https://nodejs.org/dist/${NODE_VERSION}/win-${arch}/node.exe -o "${binPath}"`, { stdio: 'inherit' });
} else {
  const tarball = `node-${NODE_VERSION}-${platform}-${arch}.tar.xz`;
  execSync(`curl -fsSL https://nodejs.org/dist/${NODE_VERSION}/${tarball} -o "${join(binaries, tarball)}"`, { stdio: 'inherit' });
  execSync(`tar --no-same-owner -xJf "${join(binaries, tarball)}" -C "${binaries}" --strip-components=2 "node-${NODE_VERSION}-${platform}-${arch}/bin/node"`, { stdio: 'inherit' });
  execSync(`mv "${join(binaries, 'node')}" "${binPath}"`, { stdio: 'inherit' });
  execSync(`chmod +x "${binPath}"`, { stdio: 'inherit' });
  rmSync(join(binaries, tarball));
}
console.log('[sidecar] runtime node', NODE_VERSION, '->', binName);
if (!existsSync(join(sidecar, 'server', 'dist', 'main.js'))) throw new Error('sidecar server/dist/main.js missing — build server first');
console.log('[sidecar] siap:', sidecar);
