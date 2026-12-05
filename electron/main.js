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
// whisper.cpp built with Vulkan: runs on the graphics card (about 5x faster than the CPU).
// If it cannot start or crashes on this PC, the CPU build in WHISPER is used instead.
const WHISPER_GPU = path.join(ROOT, 'whisper-gpu');
// English has its own smaller-vocabulary model; Arabic and Korean use the multilingual one
const MODELS = { en: 'ggml-base.en-q5_1.bin', ar: 'ggml-base-q5_1.bin', ko: 'ggml-base-q5_1.bin' };
const langOf = (l) => (MODELS[l] ? l : 'en');
const VAD_MODEL = path.join(WHISPER, 'ggml-silero-v5.1.2.bin');
let gpuFailed = false;

// ---- log file (helps when something does not work on a player's PC) ----
let logFile = null;
function log(line) {
  const s = `[${new Date().toISOString()}] ${line}\n`;
  process.stdout.write(s);
  try { if (logFile) fs.appendFileSync(logFile, s); } catch { /* ignore */ }
}

// ---- whisper.cpp server ----
let server = null; // { proc, port, lang, gpu, stopping, ready: Promise<{ ok, error? }> }
const EXE = process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server';

function freePort() {
  return new Promise((resolve, reject) => {
    const s = require('net').createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

/** true once the server answers; false if it exits first or does not answer within ms */
function waitUp(port, ms, exited) {
  const until = Date.now() + ms;
  return new Promise((resolve) => {
    const tryOnce = () => {
      if (exited()) return resolve(false);
      const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 1000 }, (res) => { res.resume(); resolve(true); });
      req.on('error', () => (Date.now() > until || exited() ? resolve(false) : setTimeout(tryOnce, 250)));
      req.on('timeout', () => req.destroy());
    };
    tryOnce();
  });
}

function stopServer() {
  const s = server;
  server = null;
  if (s) s.stopping = true;
  if (s?.proc && !s.proc.killed) { try { s.proc.kill(); } catch { /* ignore */ } }
}

/** Start one whisper-server (GPU or CPU build) for `s`; resolves to whether it came up. */
async function startOne(s, dir, gpu, model) {
  const port = await freePort();
  const threads = gpu ? 4 : Math.max(2, Math.min(8, require('os').cpus().length - 1));
  const args = ['-m', model, '--host', '127.0.0.1', '--port', String(port), '-t', String(threads), '-l', s.lang];
  // Silero voice detection: noise or silence gives no text instead of a made-up sentence
  // ("أكثر من أكثر من …" when nobody spoke). The padding keeps word edges, so results match no-VAD.
  if (fs.existsSync(VAD_MODEL)) args.push('--vad', '-vm', VAD_MODEL, '-vp', '300', '-vspd', '100', '-vsd', '300');
  log(`starting whisper-server (${gpu ? 'gpu' : 'cpu'}) ${args.join(' ')}`);
  let exited = false;
  const proc = spawn(path.join(dir, EXE), args, { cwd: dir, windowsHide: true });
  proc.stdout.on('data', (d) => log('whisper: ' + String(d).trim().slice(0, 300)));
  proc.stderr.on('data', (d) => log('whisper: ' + String(d).trim().slice(0, 300)));
  proc.on('error', (e) => { exited = true; log('whisper-server failed to start ' + e); });
  proc.on('exit', (code) => {
    exited = true;
    log(`whisper-server (${gpu ? 'gpu' : 'cpu'}) exited ${code}`);
    // a crash of the GPU build (driver problem, no Vulkan): use the CPU build from now on
    if (gpu && !s.stopping) { gpuFailed = true; log('GPU recognizer stopped working: switching to the CPU one'); }
    if (s.proc === proc && server === s) server = null;
  });
  s.proc = proc; s.port = port; s.gpu = gpu;
  const up = await waitUp(port, 60000, () => exited || s.stopping);
  if (!up && !exited) { try { proc.kill(); } catch { /* ignore */ } }
  if (up && gpu) await warmUp(port);
  return up && !exited;
}

/**
 * 1 s 440 Hz tone, faded in and out -> 16 kHz 16-bit mono WAV.
 * Not silence: on silence the multilingual model (Arabic, Korean) hallucinates long text and the
 * warm-up took 25 s or more; on this tone it returns at once.
 */
function warmupWav() {
  const n = 16000, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / 16000;
    b.writeInt16LE(Math.round(0.3 * Math.sin(Math.PI * t) * Math.sin(2 * Math.PI * 440 * t) * 32767), 44 + i * 2);
  }
  return b;
}

/** The GPU build prepares its shaders on the first request (~4 s): do that before the player speaks. */
async function warmUp(port) {
  const t0 = Date.now();
  try {
    const form = new FormData();
    form.append('file', new Blob([warmupWav()], { type: 'audio/wav' }), 'warmup.wav');
    form.append('response_format', 'json');
    form.append('temperature', '0');
    form.append('temperature_inc', '0');
    form.append('vad', 'false'); // the tone is not speech: without this the encoder would not run
    await fetch(`http://127.0.0.1:${port}/inference`, { method: 'POST', body: form });
    log(`whisper warm-up ${Date.now() - t0} ms`);
  } catch (e) { log('whisper warm-up failed ' + e); }
}

function ensureServer(lang) {
  lang = langOf(lang);
  if (server && server.lang === lang) return server.ready;
  stopServer();
  const model = path.join(WHISPER, MODELS[lang]);
  const cpuExe = path.join(WHISPER, EXE);
  if (!fs.existsSync(cpuExe) || !fs.existsSync(model)) {
    log(`missing whisper files: ${cpuExe} ${fs.existsSync(cpuExe)} / ${model} ${fs.existsSync(model)}`);
    return Promise.resolve({ ok: false, error: 'missing-files' });
  }
  const s = { proc: null, port: 0, lang, gpu: false, stopping: false, ready: null };
  server = s;
  s.ready = (async () => {
    if (!gpuFailed && fs.existsSync(path.join(WHISPER_GPU, EXE))) {
      if (await startOne(s, WHISPER_GPU, true, model)) return { ok: true };
      if (s.stopping) return { ok: false, error: 'stopped' };
      gpuFailed = true;
      log('GPU recognizer did not start: using the CPU one');
    }
    if (await startOne(s, WHISPER, false, model)) return { ok: true };
    return { ok: false, error: 'server-did-not-start' };
  })();
  return s.ready;
}

async function transcribe(wav, opts, retried = false) {
  const lang = langOf(opts?.lang);
  const st = await ensureServer(lang);
  if (!st.ok || !server) return { text: '', ms: 0, error: st.error || 'no-server' };
  const s = server;
  const t0 = Date.now();
  const form = new FormData();
  form.append('file', new Blob([Buffer.from(wav)], { type: 'audio/wav' }), 'round.wav');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  // no retries at higher temperatures: on noise they made one recording take 15 s
  form.append('temperature_inc', '0');
  form.append('language', lang);
  if (opts?.prompt) form.append('prompt', opts.prompt);
  form.append('no_timestamps', 'true');
  // a single beat (about 1 s): encode ~7 s instead of the full 30 s window, much faster on the CPU
  if (opts?.short) form.append('audio_ctx', '384');
  try {
    const res = await fetch(`http://127.0.0.1:${s.port}/inference`, { method: 'POST', body: form });
    const body = await res.text();
    let text = '';
    try { text = JSON.parse(body).text || ''; } catch { text = ''; }
    if (!res.ok) return { text: '', ms: Date.now() - t0, error: `http ${res.status} ${body.slice(0, 200)}` };
    return { text, ms: Date.now() - t0, gpu: s.gpu };
  } catch (e) {
    // the GPU server died while recognizing: try this recording once more on the CPU
    if (s.gpu && !retried) {
      gpuFailed = true;
      log('GPU recognizer failed during a request: retrying on the CPU ' + e);
      if (server === s) stopServer();
      return transcribe(wav, opts, true);
    }
    return { text: '', ms: Date.now() - t0, error: String(e) };
  }
}

// ---- pronunciation checker (pron/pron-server.exe, Pronunciada) ----
// Hears the sounds of one beat and says which of the round's look-alike words they fit.
// English and Korean only; if it is missing or fails, the game falls back to Whisper.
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
    // loading the model and both languages takes a few seconds on the first start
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

  ipcMain.handle('whisper:ensure', (_e, lang) => ensureServer(lang));
  ipcMain.handle('whisper:transcribe', (_e, wav, opts) => transcribe(wav, opts));
  ipcMain.handle('pron:match', (_e, audio, lang, words) => pronMatch(audio, lang, words));
  ipcMain.on('log', (_e, line) => log('game: ' + line));

  createWindow();
  ensureServer('en'); // warm up while the menu is showing
  startPron();
});

app.on('window-all-closed', () => { stopServer(); stopPron(); app.quit(); });
app.on('before-quit', () => { stopServer(); stopPron(); });
