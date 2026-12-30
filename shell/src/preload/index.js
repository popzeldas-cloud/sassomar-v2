'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel, arg) =>
  ipcRenderer.invoke(channel, arg).then((res) => {
    if (!res || res.ok) return res ? res.data : null;
    const err = new Error(res.error || 'Erreur inconnue');
    err.raw = res;
    throw err;
  });

contextBridge.exposeInMainWorld('sass', {
  licence: {
    status: () => call('licence:status'),
    activate: (key) => call('licence:activate', key)
  },
  app: {
    info: () => call('app:info'),
    enter: () => call('app:enter')
  },
  relay: {
    onNotice: (cb) => ipcRenderer.on('relay:notice', (_e, t) => cb(t))
  },
  onLicenceChange: (cb) => ipcRenderer.on('licence:changed', (_e, s) => cb(s))
});
