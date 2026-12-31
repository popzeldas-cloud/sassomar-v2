'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { app, dialog, shell, BrowserWindow } = require('electron');

// L'usine reutilise le moteur CLI du depot (factory/build.cjs) lance comme processus Node enfant.
// En dev, la racine est le depot. Une fois la Console emballee, l'utilisateur indique le dossier
// qui contient la chaine d'outils (factory/ + node_modules) via un reglage persistant.
const NODE = process.env.SASSOMAR_NODE || 'node';

function nodeAvailable() {
  try {
    const r = spawnSync(NODE, ['--version'], { windowsHide: true, timeout: 8000 });
    return r.status === 0;
  } catch {
    return false;
  }
}

function devRoot() {
  return path.join(__dirname, '..', '..');
}

function makeFactory({ store, relay }) {
  let child = null;

  const getRoot = () => {
    if (!app.isPackaged) return devRoot();
    return store.getSetting('factoryRoot') || devRoot();
  };

  const status = () => {
    const root = getRoot();
    const script = path.join(root, 'factory', 'build.cjs');
    const builder = path.join(root, 'node_modules', 'electron-builder');
    const toolchain = fs.existsSync(script) && fs.existsSync(builder);
    const nodeOk = nodeAvailable();
    const available = toolchain && nodeOk;
    let reason = '';
    if (!toolchain) reason = "Chaine d'outils introuvable. Indiquez le dossier du depot SassOmar (factory/ + node_modules).";
    else if (!nodeOk) reason = "Node.js est introuvable sur ce PC. Installez Node.js (ou definissez SASSOMAR_NODE) pour compiler.";
    return { root, script, available, nodeOk, packaged: app.isPackaged, running: Boolean(child), reason };
  };

  const pickInput = async () => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await dialog.showOpenDialog(win, {
      title: 'Choisir le dossier du SaaS (HTML/JS/CSS)',
      properties: ['openDirectory']
    });
    if (res.canceled || !res.filePaths[0]) return null;
    return res.filePaths[0];
  };

  const pickRoot = async () => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await dialog.showOpenDialog(win, {
      title: 'Choisir le dossier du depot SassOmar (factory/ + node_modules)',
      properties: ['openDirectory']
    });
    if (res.canceled || !res.filePaths[0]) return null;
    store.setSetting('factoryRoot', res.filePaths[0]);
    return status();
  };

  const build = (opts, sender) => {
    if (child) throw new Error('Une compilation est deja en cours. Attendez la fin.');
    const st = status();
    if (!st.available) throw new Error(st.reason);
    const inputDir = path.resolve(String(opts.input || ''));
    if (!opts.input || !fs.existsSync(inputDir)) throw new Error('Dossier source introuvable : ' + inputDir);
    const name = String(opts.name || '').trim() || path.basename(inputDir);

    const args = [st.script, '--input', inputDir, '--name', name];
    if (opts.entry) args.push('--entry', String(opts.entry));
    if (opts.mark) args.push('--mark', String(opts.mark));
    if (opts.version) args.push('--app-version', String(opts.version));
    if (opts.out) args.push('--out', path.resolve(String(opts.out)));
    const targets = (opts.targets && opts.targets.length ? opts.targets : ['nsis', 'portable']).join(',');
    args.push('--targets', targets);
    if (opts.obfuscate === false) args.push('--no-obfuscate');
    if (opts.skipPackage) args.push('--skip-package');

    const send = (channel, payload) => {
      if (sender && !sender.isDestroyed()) sender.send(channel, payload);
    };

    // L'application compilee parle a l'espace personnel de cette Console (tenant transmis a l'Usine).
    const env = { ...process.env };
    delete env.SASSOMAR_RELAY_TENANT;
    try {
      const tenant = relay && relay.tenant ? relay.tenant() : '';
      if (tenant) env.SASSOMAR_RELAY_TENANT = tenant;
    } catch { /* identite indisponible : build sur l'espace global */ }

    // Node systeme : le fs patche d'Electron (ELECTRON_RUN_AS_NODE) casse la copie de la
    // distribution Electron a travers la jonction node_modules (ENOTDIR). Le depot vendeur a Node.
    child = spawn(NODE, args, {
      cwd: st.root,
      env,
      windowsHide: true
    });

    let dist = null;
    let tail = '';
    const onLine = (line, stream) => {
      tail += line + '\n';
      const m = line.match(/TERMINE\s*:\s*(.+)$/);
      if (m) dist = m[1].trim();
      send('factory:progress', { line, stream });
    };
    const wire = (buf, stream) => {
      buf.setEncoding('utf8');
      let pending = '';
      buf.on('data', (chunk) => {
        pending += chunk;
        let idx;
        while ((idx = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, idx).replace(/\r$/, '');
          pending = pending.slice(idx + 1);
          if (line.length) onLine(line, stream);
        }
      });
      buf.on('end', () => { if (pending.trim()) onLine(pending.replace(/\r$/, ''), stream); });
    };
    wire(child.stdout, 'out');
    wire(child.stderr, 'err');

    child.on('error', (e) => {
      send('factory:done', { code: -1, error: String(e.message || e), artifacts: [], dist: null });
      child = null;
    });
    child.on('close', (code) => {
      let artifacts = [];
      if (code === 0 && dist && fs.existsSync(dist)) {
        artifacts = fs.readdirSync(dist)
          .filter((f) => /\.(exe|apk)$/i.test(f))
          .map((f) => path.join(dist, f));
      }
      send('factory:done', { code, artifacts, dist, tail: tail.slice(-4000) });
      child = null;
    });

    return { started: true, name, targets: targets.split(',') };
  };

  const cancel = () => {
    if (!child) return { cancelled: false };
    try { child.kill(); } catch { /* ignore */ }
    return { cancelled: true };
  };

  const openDist = (dir) => {
    if (dir && fs.existsSync(dir)) shell.openPath(dir);
    return true;
  };

  return { status, pickInput, pickRoot, build, cancel, openDist };
}

module.exports = { makeFactory };
