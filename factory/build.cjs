#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { protectPayload } = require('./protect.cjs');

const ROOT = path.join(__dirname, '..');
const SHELL = path.join(ROOT, 'shell');
const BUNDLED_BUILDER_CACHE = path.join(ROOT, '.electron-builder-cache');
if (!process.env.ELECTRON_BUILDER_CACHE && fs.existsSync(BUNDLED_BUILDER_CACHE)) process.env.ELECTRON_BUILDER_CACHE = BUNDLED_BUILDER_CACHE;

function parseArgs(argv) {
  const args = { obfuscate: true, targets: ['nsis', 'portable', 'apk'] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--input' || a === '-i') args.input = next();
    else if (a === '--name' || a === '-n') args.name = next();
    else if (a === '--entry' || a === '-e') args.entry = next();
    else if (a === '--mark') args.mark = next();
    else if (a === '--out' || a === '-o') args.out = next();
    else if (a === '--app-version') args.appVersion = next();
    else if (a === '--targets') args.targets = next().split(',').map((s) => s.trim());
    else if (a === '--no-obfuscate') args.obfuscate = false;
    else if (a === '--skip-package') args.skipPackage = true;
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function ascii(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function usage() {
  console.log(`Usine SassOmar — emballe un SaaS hors-ligne en .exe sous licence.

  node factory/build.cjs --input <dossier> --name <Nom> [options]

Options :
  --input, -i      Dossier source (HTML/JS/CSS) du SaaS. Obligatoire.
  --name, -n       Nom du produit (ex. "Facturo"). Defaut : nom du dossier.
  --entry, -e      Point d'entree. Defaut : index.html.
  --mark           Lettre du logo (defaut : initiale du nom).
  --out, -o        Dossier de sortie des .exe. Defaut : factory/dist/<slug>.
  --app-version    Version du produit. Defaut : 1.0.0.
  --targets        cibles separees par des virgules : nsis,portable,apk. Defaut : les trois.
  --no-obfuscate   minifie seulement (sans obfuscation).
  --skip-package   protege et assemble sans produire les .exe (rapide).
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.input) { usage(); process.exit(args.help ? 0 : 1); }

  const inputDir = path.resolve(args.input);
  const name = args.name || path.basename(inputDir);
  const slug = ascii(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
  const entry = args.entry || 'index.html';
  const mark = args.mark || name.charAt(0).toUpperCase();
  const version = args.appVersion || '1.0.0';
  const staging = path.join(__dirname, '.build', slug);
  const dist = args.out ? path.resolve(args.out) : path.join(__dirname, 'dist', slug);

  console.log('== USINE SASOMAR ==');
  console.log('  source  : ' + inputDir);
  console.log('  produit : ' + name + '  (slug ' + slug + ', v' + version + ')');

  fs.rmSync(staging, { recursive: true, force: true });
  const payloadOut = path.join(staging, 'payload');
  fs.mkdirSync(payloadOut, { recursive: true });
  const manifest = { name, mark, dataDir: ascii(name).replace(/[^A-Za-z0-9]/g, '') || 'App', entry, version };

  console.log('  [1/4] protection du code (minification + obfuscation)...');
  const res = await protectPayload({ inputDir, outDir: payloadOut, manifest, obfuscate: args.obfuscate });
  console.log('        ' + res.files + ' fichiers : ' + res.stats.js + ' js, ' + res.stats.css + ' css, ' + res.stats.html + ' html, ' + res.stats.copied + ' autres');
  console.log('        taille : ' + (res.stats.bytesIn / 1024).toFixed(1) + ' Ko -> ' + (res.stats.bytesOut / 1024).toFixed(1) + ' Ko');
  for (const w of res.warnings) console.log('        INFO ' + w);
  if (res.warnings.length) console.log('        (references en ligne : internet requis au demarrage ; vérifier la CSP du payload)');

  const targets = (args.targets || []).filter((t) => ['nsis', 'portable', 'apk'].includes(t));
  if (!targets.length) { console.error('ECHEC : aucune cible valide (nsis, portable, apk).'); process.exit(1); }
  const exeTargets = targets.filter((t) => t !== 'apk');
  const wantApk = targets.includes('apk');

  if (exeTargets.length) {
    console.log('  [2/4] assemblage de la coquille...');
    copyDir(path.join(SHELL, 'src'), path.join(staging, 'src'));
    fs.rmSync(path.join(staging, 'src', 'main', 'selftest.js'), { force: true });
    // Espace personnel de la Console qui compile : recopie dans le relay-config.json du client.
    const tenant = String(process.env.SASSOMAR_RELAY_TENANT || '').trim().toLowerCase();
    if (/^[a-f0-9]{16,40}$/.test(tenant)) {
      const cfgFile = path.join(staging, 'src', 'main', 'relay-config.json');
      let cfg = {};
      try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch { /* fichier absent */ }
      fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, tenant }, null, 2));
    }
    const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(SHELL, 'package.json'), 'utf8'));
    pkg.name = slug;
    pkg.productName = name;
    pkg.version = version;
    pkg.description = name + ' — application sous licence SassOmar.';
    pkg.devDependencies = { electron: rootPkg.devDependencies.electron };
    fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify(pkg, null, 2));

    const nm = path.join(staging, 'node_modules');
    if (!fs.existsSync(nm)) fs.symlinkSync(path.join(ROOT, 'node_modules'), nm, 'junction');
  } else {
    console.log('  [2/4] coquille Windows ignoree (cible APK uniquement).');
  }

  if (args.skipPackage) {
    console.log('  [3/4] empaquetage ignore (--skip-package).');
    console.log('== ASSEMBLAGE PRET : ' + staging);
    return;
  }

  const artifacts = [];

  if (exeTargets.length) {
    console.log('  [3/4] empaquetage electron-builder (' + exeTargets.join(', ') + ')...');
    const builder = require('electron-builder');
    const iconPath = path.join(ROOT, 'build', 'icon.ico');
    const cfg = {
      appId: 'com.sassomar.' + slug.replace(/-/g, ''),
      productName: name,
      directories: { output: dist, buildResources: path.join(ROOT, 'build') },
      asar: true,
      compression: 'normal',
      npmRebuild: false,
      electronDist: 'node_modules/electron/dist',
      files: ['src/**/*', 'payload/**/*', 'package.json', '!**/*.map'],
      win: {
        icon: iconPath,
        requestedExecutionLevel: 'asInvoker',
        target: exeTargets
      },
      nsis: {
        oneClick: false,
        perMachine: false,
        allowToChangeInstallationDirectory: true,
        allowElevation: false,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: name,
        artifactName: name + '-Setup-${version}.exe'
      },
      portable: { artifactName: name + '-Portable-${version}.exe' }
    };
    const built = await builder.build({ projectDir: staging, config: cfg });
    for (const a of built) artifacts.push(a);
  }

  if (wantApk) {
    console.log('  [3/4] compilation Android (APK)...');
    const { buildApk } = require('./android/build-apk.cjs');
    const apk = await buildApk({
      name, slug, version,
      payloadDir: payloadOut,
      distDir: dist,
      log: (m) => console.log(m)
    });
    artifacts.push(apk);
  }

  console.log('  [4/4] artefacts :');
  for (const a of artifacts) console.log('        ' + a);
  console.log('== TERMINE : ' + dist);
}

main().catch((e) => {
  console.error('ECHEC : ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
