// Windows app shell: shows the static game (out/) and runs whisper.cpp's server locally,
// so speech is recognized on this PC without a browser or internet.
const { app, BrowserWindow, ipcMain, protocol, net, session, shell } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { pathToFileURL } = require('url');

const ROOT = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');
const WEB = path.join(ROOT, 'out');
const WHISPER = path.join(ROOT, 'whisper');
const MODELS = { en: 'ggml-base.en-q5_1.bin', ar: 'ggml-base-q5_1.bin' };

// ---- log file (helps when something does not work on a player's PC) ----
let logFile = null;
function log(line) {
  const s = `[${new Date().toISOString()}] ${line}\n`;
  process.stdout.write(s);
  try { if (logFile) fs.appendFileSync(logFile, s); } catch { /* ignore */ }
}

// ---- whisper.cpp server ----
let server = null; // { proc, port, lang, ready: Promise }

function freePort() {
  return new Promise((resolve, reject) => {
    const s = require('net').createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

function waitUp(port, ms) {
  const until = Date.now() + ms;
  return new Promise((resolve) => {
    const tryOnce = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 1000 }, (res) => { res.resume(); resolve(true); });
      req.on('error', () => (Date.now() > until ? resolve(false) : setTimeout(tryOnce, 250)));
      req.on('timeout', () => req.destroy());
    };
    tryOnce();
  });
}

function stopServer() {
  if (server?.proc && !server.proc.killed) { try { server.proc.kill(); } catch { /* ignore */ } }
  server = null;
}

async function ensureServer(lang) {
  lang = lang === 'ar' ? 'ar' : 'en';
  if (server && server.lang === lang) return server.ready;
  stopServer();
  const exe = path.join(WHISPER, process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server');
  const model = path.join(WHISPER, MODELS[lang]);
  if (!fs.existsSync(exe) || !fs.existsSync(model)) {
    log(`missing whisper files: ${exe} ${fs.existsSync(exe)} / ${model} ${fs.existsSync(model)}`);
    return { ok: false, error: 'missing-files' };
  }
  const port = await freePort();
  const threads = Math.max(2, Math.min(8, require('os').cpus().length - 1));
  const args = ['-m', model, '--host', '127.0.0.1', '--port', String(port), '-t', String(threads), '-l', lang];
  log(`starting whisper-server ${args.join(' ')}`);
  const proc = spawn(exe, args, { cwd: WHISPER, windowsHide: true });
  proc.stdout.on('data', (d) => log('whisper: ' + String(d).trim().slice(0, 300)));
  proc.stderr.on('data', (d) => log('whisper: ' + String(d).trim().slice(0, 300)));
  proc.on('exit', (code) => { log(`whisper-server exited ${code}`); if (server?.proc === proc) server = null; });
  const s = { proc, port, lang, ready: null };
  s.ready = waitUp(port, 60000).then((up) => (up ? { ok: true } : { ok: false, error: 'server-did-not-start' }));
  server = s;
  return s.ready;
}

async function transcribe(wav, opts) {
  const lang = opts?.lang === 'ar' ? 'ar' : 'en';
  const st = await ensureServer(lang);
  if (!st.ok) return { text: '', ms: 0, error: st.error };
  const t0 = Date.now();
  const form = new FormData();
  form.append('file', new Blob([Buffer.from(wav)], { type: 'audio/wav' }), 'round.wav');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  form.append('language', lang);
  if (opts?.prompt) form.append('prompt', opts.prompt);
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/inference`, { method: 'POST', body: form });
    const body = await res.text();
    let text = '';
    try { text = JSON.parse(body).text || ''; } catch { text = ''; }
    if (!res.ok) return { text: '', ms: Date.now() - t0, error: `http ${res.status} ${body.slice(0, 200)}` };
    return { text, ms: Date.now() - t0 };
  } catch (e) {
    return { text: '', ms: Date.now() - t0, error: String(e) };
  }
}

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

  ipcMain.handle('whisper:ensure', (_e, lang) => ensureServer(lang));
  ipcMain.handle('whisper:transcribe', (_e, wav, opts) => transcribe(wav, opts));
  ipcMain.on('log', (_e, line) => log('game: ' + line));

  createWindow();
  ensureServer('en'); // warm up while the menu is showing
});

app.on('window-all-closed', () => { stopServer(); app.quit(); });
app.on('before-quit', stopServer);
