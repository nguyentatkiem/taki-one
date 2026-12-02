// Cầu nối an toàn giữa web và năng lực desktop (contextIsolation, không lộ Node).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('takiDesktop', {
  info: () => ipcRenderer.invoke('taki:info'),
  captureScreens: () => ipcRenderer.invoke('taki:capture-screens'),
  captureWindows: () => ipcRenderer.invoke('taki:capture-windows'),
  setHotkey: (hk) => ipcRenderer.invoke('taki:set-hotkey', hk),
  chooseDataDir: () => ipcRenderer.invoke('taki:choose-data-dir'),
  relaunch: () => ipcRenderer.invoke('taki:relaunch'),
  onNativeCapture: (cb) => { const f = (_e, d) => cb(d); ipcRenderer.on('taki:native-capture', f); return () => ipcRenderer.removeListener('taki:native-capture', f); },
  onHotkeyConflict: (cb) => { const f = (_e, d) => cb(d); ipcRenderer.on('taki:hotkey-conflict', f); return () => ipcRenderer.removeListener('taki:hotkey-conflict', f); },
});
