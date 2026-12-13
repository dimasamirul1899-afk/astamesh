// AstaMesh desktop: starts the engine as a sidecar (Electron's Node runtime),
// then opens the SPA served same-origin by the engine.
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const crypto = require('node:crypto');

let serverProc = null;
let mainWindow = null;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function resourcesDir() {
  return app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..');
}

function serverEntry() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'server', 'dist', 'main.js')
    : path.join(__dirname, '..', 'server', 'dist', 'main.js');
}

function webDist() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'web-dist')
    : path.join(__dirname, '..', 'web', 'dist');
}

function loadOrCreatePassphrase(userData) {
  const file = path.join(userData, 'engine-passphrase.txt');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const pass = crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(file, pass, { mode: 0o600 });
  return pass;
}

async function startServer() {
  const userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    ASTAMESH_DB: path.join(userData, 'astamesh.db'),
    ASTAMESH_PASSPHRASE: loadOrCreatePassphrase(userData),
    ASTAMESH_WEB_DIST: webDist(),
    NODE_PATH: app.isPackaged ? path.join(process.resourcesPath, 'server', 'node_modules') : '',
  };
  const nodeBin = app.isPackaged
    ? path.join(process.resourcesPath, 'server', 'runtime', process.platform === 'win32' ? 'node.exe' : 'node')
    : process.env.ASTAMESH_NODE ?? 'node';
  serverProc = spawn(nodeBin, [serverEntry()], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  serverProc.stdout.on('data', (d) => console.log('[engine]', String(d).trim()));
  serverProc.stderr.on('data', (d) => console.error('[engine]', String(d).trim()));
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return url;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Engine AstaMesh tidak kunjung siap dalam 30 detik.');
}

async function createWindow() {
  const url = await startServer();
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0f1517',
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  await mainWindow.loadURL(url);
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    void shell.openExternal(target);
    return { action: 'deny' };
  });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: 'AstaMesh', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }] },
      { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: 'Tampilan', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
      { label: 'Jendela', submenu: [{ role: 'minimize' }, { role: 'close' }] },
    ]),
  );
  try {
    await createWindow();
  } catch (err) {
    dialog.showErrorBox('AstaMesh gagal dimulai', String(err && err.message ? err.message : err));
    app.quit();
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (serverProc) serverProc.kill();
});
