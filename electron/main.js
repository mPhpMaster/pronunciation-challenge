// Windows app shell: shows the static game (out/) and runs the pronunciation checker
// (Pronunciada, pron-server.exe) locally, so speech is checked on this PC without internet.
const { app, BrowserWindow, ipcMain, protocol, net, session, shell } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const ROOT = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');
const WEB = path.join(ROOT, 'out');
// ---- log file (helps when something does not work on a player's PC) ----
let logFile = null;
function log(line) {
  const s = `[${new Date().toISOString()}] ${line}\n`;
  process.stdout.write(s);
  try { if (logFile) fs.appendFileSync(logFile, s); } catch { /* ignore */ }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = require('net').createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

// ---- pronunciation checker (pron/pron-server.exe, Pronunciada) ----
// Hears the sounds of a clip and says which of a few expected words they fit (the round's
// look-alike words, or the colors in "Don't read"). English only.
const PRON = path.join(ROOT, 'pron');
const PRON_EXE = path.join(PRON, process.platform === 'win32' ? 'pron-server.exe' : 'pron-server');
let pron = null; // { proc, port, ready: Promise<boolean> }

function startPron() {
  if (pron) return pron.ready;
  if (!fs.existsSync(PRON_EXE)) { log('pronunciation checker not found: ' + PRON_EXE); pron = { ready: Promise.resolve(false) }; return pron.ready; }
  const p = { proc: null, port: 0, ready: null };
  pron = p;
  p.ready = (async () => {
    p.port = await freePort();
    let exited = false;
    log(`starting pronunciation checker on ${p.port}`);
    const env = { ...process.env, PRONUNCIADA_CACHE: path.join(PRON, 'cache'), OMP_NUM_THREADS: '4' };
    const proc = spawn(PRON_EXE, [String(p.port)], { cwd: PRON, windowsHide: true, env });
    p.proc = proc;
    proc.stderr.on('data', (d) => log('pron: ' + String(d).trim().slice(0, 300)));
    proc.stdout.on('data', (d) => log('pron: ' + String(d).trim().slice(0, 300)));
    proc.on('error', (e) => { exited = true; log('pronunciation checker failed to start ' + e); });
    proc.on('exit', (code) => { exited = true; log('pronunciation checker exited ' + code); if (pron === p) pron = { ready: Promise.resolve(false) }; });
    // loading the model takes a few seconds on the first start
    const until = Date.now() + 90000;
    while (!exited && Date.now() < until) {
      try { const r = await fetch(`http://127.0.0.1:${p.port}/health`); if (r.ok) { log('pronunciation checker ready'); return true; } } catch { /* not yet */ }
      await new Promise((r) => setTimeout(r, 300));
    }
    log('pronunciation checker did not come up');
    return false;
  })();
  return p.ready;
}

async function pronMatch(audio, lang, words) {
  const t0 = Date.now();
  if (!(await startPron()) || !pron?.port) return { error: 'no-checker' };
  try {
    const f32 = audio instanceof Float32Array ? audio : new Float32Array(audio);
    const q = `lang=${encodeURIComponent(lang)}&words=${encodeURIComponent(words.join('|'))}`;
    const res = await fetch(`http://127.0.0.1:${pron.port}/score?${q}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength),
    });
    const out = await res.json();
    if (!res.ok) return { error: out.error || `http ${res.status}` };
    out.ms = Date.now() - t0;
    return out;
  } catch (e) { return { error: String(e) }; }
}

function stopPron() { const p = pron; pron = null; if (p?.proc && !p.proc.killed) { try { p.proc.kill(); } catch { /* ignore */ } } }

// ---- serve the game from out/ on app://game (Next.js uses absolute /_next/ paths) ----
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

function createWindow() {
  const win = new BrowserWindow({
    width: 520, height: 900, minWidth: 380, minHeight: 640,
    backgroundColor: '#7c3aed', autoHideMenuBar: true, title: 'Pronunciation Challenge',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2) log('page: ' + message); });
  win.loadURL('app://game/index.html');
}

app.whenReady().then(() => {
  logFile = path.join(app.getPath('userData'), 'game.log');
  try { fs.writeFileSync(logFile, ''); } catch { /* ignore */ }
  log(`start ${app.getVersion()} packaged=${app.isPackaged} root=${ROOT}`);

  protocol.handle('app', (req) => {
    let p = decodeURIComponent(new URL(req.url).pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.normalize(path.join(WEB, p));
    if (!file.startsWith(WEB)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(fs.existsSync(file) ? file : path.join(WEB, '404.html')).toString());
  });

  // the game may use the microphone without asking every time
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');

  ipcMain.handle('pron:ready', () => startPron());
  ipcMain.handle('pron:match', (_e, audio, lang, words) => pronMatch(audio, lang, words));
  ipcMain.on('log', (_e, line) => log('game: ' + line));

  createWindow();
  startPron(); // load the model while the menu is showing
});

app.on('window-all-closed', () => { stopPron(); app.quit(); });
app.on('before-quit', stopPron);
