// Bridge between the game page and the Windows side (electron/main.js).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  ensure: (lang) => ipcRenderer.invoke('whisper:ensure', lang),
  transcribe: (wav, opts) => ipcRenderer.invoke('whisper:transcribe', wav, opts),
  log: (line) => ipcRenderer.send('log', String(line)),
});
