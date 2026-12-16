const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayBridge', {
  onData: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('voice-overlay:data', handler);
    return () => ipcRenderer.removeListener('voice-overlay:data', handler);
  },
});
