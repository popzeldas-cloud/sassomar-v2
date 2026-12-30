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
    activate: (key) => call('licence:activate', key),
    deactivate: () => call('licence:deactivate'),
    refresh: () => call('licence:refresh')
  },
  app: {
    info: () => call('app:info'),
    openDir: () => call('app:openDir')
  },
  store: {
    stats: () => call('store:stats'),
    clients: (q) => call('store:clients', q),
    saveClient: (input) => call('store:saveClient', input),
    deleteClient: (id) => call('store:deleteClient', id),
    devices: (clientId) => call('store:devices', clientId),
    addDevice: (input) => call('store:addDevice', input),
    updateDevice: (input) => call('store:updateDevice', input),
    deviceStatus: (input) => call('store:deviceStatus', input),
    deleteDevice: (input) => call('store:deleteDevice', input),
    logs: (limit) => call('store:logs', limit),
    setting: (key) => call('store:setting', key),
    setSetting: (key, value) => call('store:setSetting', { key, value }),
    export: (kind) => call('store:export', kind),
    backup: () => call('store:backup')
  },
  factory: {
    status: () => call('factory:status'),
    pickInput: () => call('factory:pickInput'),
    pickRoot: () => call('factory:pickRoot'),
    build: (opts) => call('factory:build', opts),
    cancel: () => call('factory:cancel'),
    openDist: (dir) => call('factory:openDist', dir),
    onProgress: (cb) => ipcRenderer.on('factory:progress', (_e, p) => cb(p)),
    onDone: (cb) => ipcRenderer.on('factory:done', (_e, p) => cb(p))
  },
  keygen: {
    status: () => call('keygen:status'),
    list: () => call('keygen:list'),
    create: (opts) => call('keygen:create', opts),
    bind: (input) => call('keygen:bind', input),
    revoke: (lid) => call('keygen:revoke', lid),
    remove: (lid) => call('keygen:delete', lid),
    saveKey: (input) => call('keygen:saveKey', input)
  },
  relay: {
    status: () => call('relay:status'),
    state: () => call('relay:state'),
    send: (input) => call('relay:send', input),
    reset: (code) => call('relay:reset', code),
    configure: (input) => call('relay:configure', input),
    clearConfig: () => call('relay:clearConfig'),
    attach: (input) => call('relay:attach', input)
  },
  onLicenceChange: (cb) => ipcRenderer.on('licence:changed', (_e, s) => cb(s))
});
