'use strict';
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...args) => {
  if (String(warning).includes('SQLite is an experimental feature')) return;
  return emitWarning.call(process, warning, ...args);
};

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { app, BrowserWindow, session, Menu } = require('electron');

const APP_NAME = 'SassOmar';
const RECHECK_MS = 6 * 60 * 60 * 1000;
const SELFTEST = process.argv.includes('--selftest');
const SELFTEST_ROOT = SELFTEST ? path.join(os.tmpdir(), 'sassomar-selftest-' + process.pid) : null;

// L'auto-test travaille dans un dossier jetable : il ne doit jamais toucher la licence,
// le registre vendeur ni la base de la Console reelle.
if (SELFTEST) {
  fs.rmSync(SELFTEST_ROOT, { recursive: true, force: true });
  fs.mkdirSync(SELFTEST_ROOT, { recursive: true });
  process.env.SASSOMAR_LICENCE_DIR = path.join(SELFTEST_ROOT, 'licence');
  process.env.SASSOMAR_VENDOR_DIR = path.join(SELFTEST_ROOT, 'vendor');
  const vendorSrc = path.join(__dirname, '..', '..', 'vendor');
  if (fs.existsSync(vendorSrc)) fs.cpSync(vendorSrc, process.env.SASSOMAR_VENDOR_DIR, { recursive: true });
}

const { LicenseManager } = require('./license-manager');
const { Store } = require('./store');
const { registerIpc } = require('./ipc');

if (process.env.PORTABLE_EXECUTABLE_DIR) {
  const cache = path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'SassOmar-Data', '.cache');
  fs.mkdirSync(cache, { recursive: true });
  app.setPath('userData', cache);
}
app.setName(APP_NAME);

const gotLock = app.requestSingleInstanceLock({ ts: Date.now() });
if (!gotLock) {
  app.quit();
} else {
  let win = null;
  let licensing = null;
  let store = null;
  let state = { valid: false, activated: false, errors: [], warnings: [] };

  const createWindow = () => {
    win = new BrowserWindow({
      width: 1320,
      height: 850,
      minWidth: 1000,
      minHeight: 680,
      title: APP_NAME + ' — Console',
      backgroundColor: '#0f1a22',
      show: false,
      autoHideMenuBar: true,
      icon: path.join(__dirname, '..', 'assets', 'icon.png'),
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false
      }
    });
    win.once('ready-to-show', () => win.show());
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) session.defaultSession.openExternal(url).catch(() => {});
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith('file:')) e.preventDefault();
    });
    if (process.env.SASSOMAR_DEBUG === '1') win.webContents.openDevTools({ mode: 'detach' });
    win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
    win.on('focus', () => {
      if (Date.now() - (state.nextCheck || 0) > 0) scheduleCheck();
    });
    win.on('closed', () => { win = null; });
  };

  let checkTimer = null;
  const scheduleCheck = async () => {
    if (!licensing || !licensing.payload) return;
    state.nextCheck = Date.now() + 10 * 60 * 1000;
    try {
      state = await licensing.status();
      if (win && !win.isDestroyed()) win.webContents.send('licence:changed', state);
    } catch {
      /* erreur de lecture : on garde le dernier etat connu */
    }
  };

  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(false));
    licensing = new LicenseManager();
    store = new Store(licensing.dir);
    state = await licensing.freeStatus();
    registerIpc({
      licensing,
      store,
      getState: () => state,
      setState: (s) => { state = s; }
    });
    if (SELFTEST) {
      const { runSelfTest } = require('./selftest');
      let code = 1;
      try {
        code = await runSelfTest({ licensing, store });
      } finally {
        store.close();
        try { fs.rmSync(SELFTEST_ROOT, { recursive: true, force: true }); } catch { /* nettoyage au prochain demarrage */ }
      }
      app.exit(code);
      return;
    }
    createWindow();
    store.logAccess({ result: state.valid ? 'demarrage' : 'demarrage-verrouille', reason: (state.errors || [])[0] || '' });
    setInterval(scheduleCheck, RECHECK_MS).unref();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    try { licensing && licensing.writeState(); } catch { /* ignore */ }
  });
}
