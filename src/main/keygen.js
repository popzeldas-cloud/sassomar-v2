'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, dialog, BrowserWindow } = require('electron');

// Le module vendeur (cle privee Ed25519) n'est pas embarque dans la Console livree au client.
// On le charge paresseusement : l'emission n'est disponible que sur le PC du fabricant, la ou
// le depot (vendor/vendor-keys.json) est present.
function loadVendor() {
  try {
    return require('../shared/vendor');
  } catch {
    return null;
  }
}

function makeKeygen() {
  const status = () => {
    const vendor = loadVendor();
    if (!vendor) return { available: false, reason: "Module vendeur absent de cette installation (reserve au PC du fabricant)." };
    try {
      const keys = vendor.loadKeys();
      return { available: true, kid: keys.kid, dir: vendor.dir };
    } catch (e) {
      return { available: false, reason: String(e.message || e) };
    }
  };

  const withVendor = (fn) => {
    const vendor = loadVendor();
    if (!vendor) throw new Error("Emission indisponible : cle fabricant absente de ce PC.");
    return fn(vendor);
  };

  const list = () => withVendor((vendor) => vendor.loadDb().licences.map(vendor.summary));

  const create = (opts) => withVendor((vendor) => {
    const row = vendor.create({
      name: opts.name, phone: opts.phone, city: opts.city, plan: opts.plan || 'Standard',
      slots: opts.slots, months: opts.months, features: opts.features, note: opts.note,
      clientRef: opts.ref
    });
    return vendor.summary(row);
  });

  const bind = ({ lid, machine, label }) => withVendor((vendor) => {
    const { row, key } = vendor.bind(lid, machine, label);
    return { licence: vendor.summary(row), key };
  });

  const revoke = (lid) => withVendor((vendor) => {
    const res = vendor.revoke(lid);
    return { licence: vendor.summary(res.row), note: res.note, orders: res.orders || [] };
  });

  const remove = (lid) => withVendor((vendor) => {
    vendor.remove(lid);
    return { lid };
  });

  const saveKey = async ({ key, lid }) => {
    if (!key) throw new Error('Aucune cle a enregistrer.');
    const win = BrowserWindow.getFocusedWindow();
    const res = await dialog.showSaveDialog(win, {
      title: 'Enregistrer la cle de licence',
      defaultPath: path.join(app.getPath('documents'), 'licence-' + (lid || 'sassomar') + '.txt'),
      filters: [{ name: 'Cle de licence', extensions: ['txt', 'lic'] }]
    });
    if (res.canceled || !res.filePath) return { saved: false };
    // Le fichier ne contient QUE la cle : le client la copie en entier dans l'application.
    fs.writeFileSync(res.filePath, String(key).trim() + '\n', 'utf8');
    return { saved: true, file: res.filePath };
  };

  return { status, list, create, bind, revoke, remove, saveKey };
}

module.exports = { makeKeygen };
