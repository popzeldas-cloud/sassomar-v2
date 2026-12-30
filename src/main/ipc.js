'use strict';
const { ipcMain, dialog, shell, app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { makeFactory } = require('./factory');
const { makeKeygen } = require('./keygen');
const { makeRelay } = require('./relay');

function registerIpc({ licensing, store, getState, setState }) {
  const factory = makeFactory({ store });
  const keygen = makeKeygen();
  const relay = makeRelay({ keygen, store });
  const requireLicence = () => {
    const s = getState();
    if (!s.valid) {
      throw new Error(s.errors[0] || 'Licence invalide : l\'application est verrouillee.');
    }
    return s;
  };

  const handle = (channel, fn, guarded = true) => {
    ipcMain.handle(channel, async (event, input) => {
      try {
        if (guarded) requireLicence();
        return { ok: true, data: await fn(input) };
      } catch (e) {
        return { ok: false, error: String(e && e.message ? e.message : e) };
      }
    });
  };

  handle('licence:status', () => licensing.status(), false);
  handle('licence:activate', async (key) => {
    const res = await licensing.activate(key);
    if (res.ok) {
      const s = await licensing.status();
      setState(s);
      store.logAccess({ result: 'activation', reason: s.licence ? s.licence.lid : '' });
      return { ...res, status: s };
    }
    return res;
  }, false);
  handle('licence:deactivate', () => {
    const res = licensing.deactivate();
    setState({ valid: false, activated: false, errors: [], warnings: [] });
    return res;
  }, false);
  handle('licence:refresh', async () => {
    const s = await licensing.status();
    setState(s);
    return s;
  }, false);
  handle('app:info', () => ({
    version: app.getVersion(),
    releaseName: licensing.mode,
    portable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR)
  }), false);
  handle('app:openDir', () => {
    shell.openPath(licensing.dir);
    return true;
  }, false);

  handle('store:stats', () => ({ stats: store.stats(), limits: (getState().licence || {}).limits || {} }));
  handle('store:clients', (q) => store.listClients(q));
  handle('store:saveClient', (input) => {
    const state = getState();
    const limit = Number(((state.licence || {}).limits || {}).clients);
    if (limit > 0 && !input.id && store.clientCount() >= limit) {
      throw new Error('Limite de ' + limit + ' clients atteinte pour la formule ' + state.licence.plan + '.');
    }
    return store.saveClient(input);
  });
  handle('store:deleteClient', (id) => store.deleteClient(id));
  handle('store:devices', (clientId) => store.listDevices(clientId));
  handle('store:addDevice', (input) => store.addDevice(input));
  handle('store:updateDevice', (input) => store.updateDevice(input));
  handle('store:deviceStatus', (input) => store.setDeviceStatus(input.id, input.status, input.clientId, input.code));
  handle('store:deleteDevice', (input) => store.deleteDevice(input.id, input.clientId, input.code));
  handle('store:logs', (limit) => store.logs(limit));
  handle('store:setting', (key) => store.getSetting(key));
  handle('store:setSetting', ({ key, value }) => store.setSetting(key, value));
  handle('store:export', async ({ kind }) => {
    const names = { clients: 'sassomar-clients.csv', devices: 'sassomar-appareils.csv', journal: 'sassomar-journal.csv' };
    const name = names[kind] || names.devices;
    const win = require('electron').BrowserWindow.getFocusedWindow();
    const res = await dialog.showSaveDialog(win, {
      title: 'Exporter',
      defaultPath: path.join(app.getPath('documents'), name),
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    });
    if (res.canceled || !res.filePath) return { saved: false };
    fs.writeFileSync(res.filePath, store.csv(kind), 'utf8');
    return { saved: true, file: res.filePath };
  });
  handle('store:backup', async () => {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const win = require('electron').BrowserWindow.getFocusedWindow();
    const res = await dialog.showSaveDialog(win, {
      title: 'Sauvegarder la base de la Console',
      defaultPath: path.join(app.getPath('documents'), 'sassomar-sauvegarde-' + stamp + (store.jsonMode ? '.json' : '.db')),
      filters: [{ name: 'Base SassOmar', extensions: ['db', 'json'] }]
    });
    if (res.canceled || !res.filePath) return { saved: false };
    store.backup(res.filePath);
    return { saved: true, file: res.filePath };
  });

  /* ---------- Usine : compiler un SaaS en .exe ---------- */
  handle('factory:status', () => factory.status(), false);
  handle('factory:pickInput', () => factory.pickInput());
  handle('factory:pickRoot', () => factory.pickRoot());
  handle('factory:openDist', (dir) => factory.openDist(dir));
  handle('factory:cancel', () => factory.cancel());
  ipcMain.handle('factory:build', async (event, input) => {
    try {
      requireLicence();
      return { ok: true, data: factory.build(input || {}, event.sender) };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  });

  /* ---------- Emission : generer les cles client ---------- */
  handle('keygen:status', () => keygen.status(), false);
  handle('keygen:list', () => keygen.list());
  handle('keygen:create', (opts) => keygen.create(opts));
  handle('keygen:bind', (input) => keygen.bind(input));
  handle('keygen:revoke', async (lid) => {
    const res = keygen.revoke(lid);
    const orders = res.orders || [];
    let sent = 0;
    let relayError = '';
    for (const o of orders) {
      try {
        await relay.revoke({ code: o.machine, key: o.key });
        sent += 1;
      } catch (e) {
        relayError = e.message || String(e);
        break;
      }
    }
    return { licence: res.licence, note: res.note, total: orders.length, sent, relayError };
  });
  handle('keygen:delete', (lid) => keygen.remove(lid));
  handle('keygen:saveKey', (input) => keygen.saveKey(input));

  /* ---------- Relais : activation a distance ---------- */
  handle('relay:status', () => relay.status(), false);
  handle('relay:state', async () => {
    const info = relay.status();
    const res = await relay.state();
    if (!res.configured) return { configured: false, url: '', posts: [], revokes: [], unknown: [] };
    store.presenceSync(res.posts || []);
    return { configured: true, url: info.url, posts: res.posts || [], revokes: res.revokes || [], unknown: store.presenceUnknown() };
  });
  handle('relay:send', (input) => relay.send(input || {}));
  handle('relay:reset', (code) => relay.reset(code));
  handle('relay:configure', (input) => relay.configure(input || {}));
  handle('relay:clearConfig', () => relay.clearConfig());
  handle('relay:attach', ({ code, clientId, label }) => {
    const up = String(code || '').trim().toUpperCase();
    if (!/^[A-Z0-9-]{4,40}$/.test(up)) throw new Error('Code machine invalide.');
    if (!store.client(clientId)) throw new Error('Choisissez un client.');
    const row = (store.presenceUnknown() || []).find((r) => String(r.code).toUpperCase() === up) || {};
    const sys = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[String(row.platform || '').toLowerCase()] || 'Autre';
    const device = store.addDevice({ clientId: Number(clientId), code: up, label: label || '', platform: sys });
    store.presenceRemove(up);
    store.logAccess({ clientId: Number(clientId), code: up, result: 'rattache', reason: 'poste relais rattache' });
    return device;
  });
}

module.exports = { registerIpc };
