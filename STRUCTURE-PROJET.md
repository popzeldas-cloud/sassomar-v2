# SassOmar — structure du projet

Document technique de référence, mesuré sur le dépôt `D:\SassOmar locale` le 30/12/2026
(version post-relais : activation et révocation à distance). Les chiffres sont à recalibrer
si le projet évolue.

---

## 1. Ce que fait le projet

SassOmar est une **chaîne de vente de logiciels algérienne fonctionnant sans backend** : tout vit
sur le PC du vendeur ou sur celui du client. Elle produit quatre briques :

| Brique | Rôle | Livrable |
|---|---|---|
| **Console admin** (`src/`) | Le poste du vendeur : clients, appareils, émission, révocation, compilation | `release/SassOmar-Setup-1.0.0.exe`, `release/SassOmar-Portable-1.0.0.exe` |
| **Coquille** (`shell/`) | Conteneur Electron générique sous licence qui affiche l'écran d'activation puis le SaaS du client | intégrée dans chaque `.exe` produit par l'Usine |
| **Usine** (`factory/`) | Pipelines de protection + d'empaquetage d'un dossier HTML/JS/CSS en `.exe`, `.exe portable` ou `.apk` sous licence | `factory/dist/<slug>/…` |
| **Relais** (`relay/`) | Worker Cloudflare + Durable Object **optionnel** : transporte présence, clés signées et ordres de révocation signés | `https://sassomar-relais.sassomar.workers.dev` |

La signature Ed25519 se fait toujours sur le PC du vendeur (`vendor/vendor-keys.json`, jamais
publié). Le relais ne détient **aucune clé privée** : il ne peut transporter que des clés `SASSO1`
et des ordres `SASSOR1` déjà signés ; chaque poste vérifie la signature avant d'obéir. Sans relais
(configuration absente, machine hors-ligne), la Console, l'émission, l'activation manuelle et la
révocation locale (registre + scellement) fonctionnent normalement ; seules l'activation à distance
et la propagation distante d'une révocation sont indisponibles.

---

## 2. Arborescence commentée

```
D:\SassOmar locale\
├─ package.json                  Console (main = src/main/index.js) + scripts npm
├─ electron-builder.client.yml   Build de la Console elle-même (Setup + Portable)
├─ .gitignore                    exclut node_modules/, vendor/, .wrangler/, artefacts, logs
├─ README.md                     mode d'emploi commercial (vendeur + client)
├─ STRUCTURE-PROJET.md           ce document
├─ PROMPT-RECREATION.md          prompt « reconstruis le projet » à copier-coller
├─ install-et-github.bat         requirements + dépendances + tests + commit + NOUVEAU dépôt GitHub
├─ SassOmar Console.lnk          raccourci de lancement en dev (electron.exe .)
│
├─ src\                          ─── CONSOLE ADMIN ───
│  ├─ main\
│  │  ├─ index.js        (151 l.) boot Electron, fenêtre, isolation --selftest, recontrôle 6 h
│  │  ├─ ipc.js          (173 l.) canaux ipcMain, garde-fou licence, révocation -> ordres relais
│  │  ├─ license-manager.js (242 l.) scellement AES-GCM, facteurs machine, marqueur miroir JSON
│  │  ├─ store.js        (403 l.) SQLite (node:sqlite) + repli JSON : clients, devices, presence,
│  │  │                   access_log, settings
│  │  ├─ keygen.js        (78 l.) émission : charge le module vendeur paresseusement
│  │  ├─ relay.js        (176 l.) client du relais (admin) : état, envoi de clé, révocation, reset
│  │  ├─ factory.js      (154 l.) pilote la CLI de l'Usine comme processus Node enfant
│  │  └─ selftest.js     (102 l.) 21 contrôles de bout en bout
│  ├─ shared\
│  │  ├─ license.js      (219 l.) SASSO1 + ordres SASSOR1, verifyKey/verifyOrder, seal/open, tags
│  │  ├─ machine.js       (87 l.) facteurs Windows via PowerShell, code machine, dérive
│  │  ├─ vendor.js       (239 l.) registre vendeur : create/bind/issue/revoke (signe les ordres)
│  │  └─ vendor-public.json  clé PUBLIQUE du clone (générée par keys:init, ignorée par git)
│  ├─ preload\index.js    (68 l.) pont window.sass (store, factory, keygen, relay, licence)
│  ├─ assets\icon.png     icône PNG source
│  └─ renderer\
│     ├─ index.html      (422 l.) portail licence + console à 9 onglets (dont Relais)
│     ├─ app.js         (1730 l.) toute l'interface (recherche instantanée, relais, pagination)
│     └─ styles.css      (353 l.) thème papier/sable + or
│
├─ shell\                        ─── COQUILLE CLIENT ───
│  ├─ package.json               nom de l'app régénéré par l'Usine (slug, productName)
│  └─ src\
│     ├─ main\index.js  (351 l.) fenêtres gate/app, menu « Être assisté (10 min) », ordres reçus
│     ├─ main\ipc.js     (35 l.) licence:status, licence:activate, app:info, app:enter
│     ├─ main\license-manager.js (391 l.) scellement, miroir, revoked.dat, processRevoke
│     ├─ main\relay.js  (143 l.) battement présence 5 s / 60 s, /inbox, /ack, relais de révocation
│     ├─ main\relay-config.json  URL publique du relais, recopiée dans chaque exe compilé
│     ├─ main\selftest.js (90 l.) 12 contrôles de la coquille
│     ├─ shared\ (license.js 219 l., machine.js 87 l., vendor-public.json) copies autonomes
│     ├─ preload\index.js (25 l.) window.sass = { licence, app, relay.onNotice, onLicenceChange }
│     └─ renderer\ écran d'activation (index.html 36 l., app.js 142 l., styles.css 134 l.)
│  └─ payload\                   SaaS de démonstration embarqué en dev (Facturo)
│     ├─ manifest.json   { name, mark, dataDir, entry, version }
│     └─ index.html / app.js / styles.css
│
├─ relay\                        ─── RELAIS CLOUDFLARE (optionnel) ───
│  ├─ README.md                  déploiement wrangler, routes, mémoire du DO, tests
│  ├─ wrangler.toml              Worker sassomar-relais, binding RELAY -> Durable Object Relay
│  ├─ package.json               { "type": "module", "test": "node --test" }
│  ├─ src\worker.js   (391 l.)   Worker + Durable Object unique « sassomar »
│  └─ test\worker.test.mjs (390 l.) 18 tests sans réseau
│
├─ tests\                        ─── TESTS TRANSVERSAUX (node --test) ───
│  ├─ relay-main.test.cjs  (289 l.) client Console : envoi, refus, révocation, config, URL
│  ├─ shell-relay.test.cjs (160 l.) client coquille : cadences, /inbox, ack, 403, coupure
│  ├─ console-revoke.test.cjs (81 l.) registre vendeur : ordres signés à la révocation
│  └─ shell-revoke.test.cjs (232 l.) révocation distante : 403, idempotence, miroir
│
├─ factory\                      ─── USINE ───
│  ├─ build.cjs                  (176 l.) CLI d'assemblage : --input --name --entry --mark --targets
│  │                           (nsis,portable,apk) --app-version --out --no-obfuscate --skip-package
│  ├─ protect.cjs                (147 l.) minification + obfuscation du payload + refs externes
│  ├─ android\build-apk.cjs      (277 l.) APK sans Android Studio : aapt2 → d8 → zipalign → apksigner
│  ├─ android\setup.cjs           (54 l.) télécharge JDK 17 Temurin + build-tools 34 + platform 35
│  ├─ android\MainActivity.java  (378 l.) WebView + écran de blocage + lecture de clé signée
│  ├─ android\gate\ (html/css/js, 307 l.) écran d'activation natif Android
│  ├─ android\nacl-fast.min.js   vérification Ed25519 côté navigateur (tweetnacl)
│  ├─ .build\                    staging de compilation (jetable, ignoré par git)
│  └─ dist\                      .exe / .apk produits (ignorés par git)
│
├─ tools\
│  ├─ keys.cjs                   npm run keys:init → vendor/vendor-keys.json + clé publique
│  ├─ keygen-cli.cjs             new / bind / unbind / slots / list / trial / revoke / keys
│  ├─ make-icon.py               PNG → build/icon.ico
│  ├─ capture-window.ps1         capture PNG d'une fenêtre (tests d'interface)
│  ├─ smoke-packaged.ps1         smoke test des .exe produits
│  └─ android\                   chaîne téléchargée (JDK, build-tools, platform) — jamais commitée
│
├─ vendor\                       ⚠️ PRIVÉ, ignoré par git
│  ├─ vendor-keys.json           Clé PRIVÉE Ed25519 du fabricant
│  ├─ licences.json              Registre des émissions (noms, téléphones, ordres de révocation)
│  ├─ relais.json                URL + jeton admin du relais (secours des réglages Console)
│  └─ android-keystore.jks / .json  signature des APK
│
├─ demo-saas\                    payload « Mémo » minimal (3 fichiers)
├─ saas-courrier\                payload réel plus riche (+ vendor/html2pdf.bundle.min.js)
├─ docs\                         manuel-console.html + Manuel-Console-SassOmar.pdf
├─ build\icon.ico
└─ dist\ pkg\ pkg2\ release\ shots\ *.log   artefacts de build, tous ignorés par git
```

**Volume de code source** (~9 400 lignes, hors `node_modules`, artefacts, chaînes binaires,
payloads de démo et docs) :

| Ensemble | Lignes |
|---|---:|
| Console `src/` (main 1 479, shared 545, preload 68, renderer 2 505) | **4 597** |
| Coquille `shell/src/` (main 1 010, shared 306, preload 25, renderer 312) | **1 653** |
| Relais `relay/src/worker.js` | **391** |
| Usine `factory/` (hors `nacl-fast.min.js`) | **1 339** |
| Outils `tools/` (5 fichiers auteur) | **262** |
| Tests `tests/` + `relay/test/` | **1 152** |

---

## 3. La chaîne de licence (le cœur du produit)

### 3.1 Format de clé

```
SASSO1.<base64url(payload canonique)>.<base64url(signature Ed25519)>
```

* `src/shared/license.js` : `canonical()` (JSON trié par clés) → signature déterministe, vérifiée
  avec `src/shared/vendor-public.json`.
* Le payload signé contient : `v, kid, lid, customer{name,phone,city,ref}, plan, slots,
  bindings[{machine,label,at}], issued, expires, features, limits, nonce`.
* `lid` = `SO-XXXX-XXXX-XXXX` (alphabet sans `IOQ0`/`1`), `KEY_PREFIX = 'SASSO1'`,
  sel applicatif `APP_SALT`.
* Formules : `Standard 1 · Pro 2 · Business 3 · Entreprise 4` machine(s) ; `months = 0` ⇒ illimité ;
  une `binding` avec `machine: '*'` = licence d'évaluation (diffusée à tous les postes lors d'une
  révocation).
* `revoke()` régénère le `nonce` : toute réémission rend l'ancienne clé caduque pour le miroir.

### 3.2 Ordres de révocation `SASSOR1`

```
SASSOR1.<base64url(payload canonique)>.<base64url(signature Ed25519)>
payload = { type:'revoke', v:1, kid, lid, machine, issuedAt }
```

* Signé par `license.js:signOrder()` avec la même clé privée fabricant ; vérifié par
  `verifyOrder(order, publicKeyPem)` : préfixe, signature, `type === 'revoke'`, `v === 1`,
  `lid` `SO-…`, `machine` code `XXXX-XXXX-XXXX-XXXX` ou `*`, `issuedAt` entier > 0.
* `vendor.js:signRevokesFor(row)` signe **un ordre par machine liée** (y compris `*` pour une
  licence d'évaluation) ; `revoke(lid)` marque `row.revoked = true`, régénère le `nonce`, stocke les
  ordres dans `row.revokes[]` et les renvoie. Les ordres déjà signés sont conservés dans le registre
  pour être **renvoyés sans re-signer** (`id = lid + '@' + machine`, `orderId()`).
* `twinRevokeTag(factors, lid)` = HMAC-SHA256 de `lid` avec une clé HKDF dérivée de
  `APP_SALT + guid + bios` : tag de révocation **indépendant de `installId`** — effacer le dossier de
  données n'efface pas la liste `revoked` du miroir (`%APPDATA%\<Produit>Twin\marker`).
* La confiance vient de la signature Ed25519, **jamais du relais** : un relais compromis peut
  refuser de transmettre ou perdre des messages, il ne peut pas forger de licence ni d'ordre.

### 3.3 Identité machine (`src/shared/machine.js`, idem `shell/`)

Facteurs lus en PowerShell : `MachineGuid`, `UUID BIOS`, `numéro de série carte mère`,
`ProcessorId`, `numéro de série disque`, `volume serial C:`, build Windows, nom d'hôte, utilisateur.
Le **code machine** affiché (`ABCD-EFGH-IJKL-MNOP`) est un hash des 5 facteurs « cœur »
(`guid, bios, board, cpu, disk`). Tolérance : il faut ≥ 3 facteurs cœur identiques et
**`guid` + `bios` doivent correspondre** — sinon « le matériel de ce PC a trop changé ».
Si PowerShell est bloqué, repli sur le code mis en cache (`degraded: true`).

### 3.4 Scellement local (`src/main/license-manager.js`, idem `shell/`)

* `licence.dat` = AES-256-GCM, clé dérivée (scrypt) de `APP_SALT` + facteurs machine ⇒ **illisible
  sur un autre PC**, même en copiant tout le dossier de données.
* `state.json` = `installId`, `relaySecret` (32 octets hex créés au premier lancement, envoyés en
  `X-Post-Secret`), `boundCode`, `factors`, `lastRun` (plancher d'horloge : **reculer la date ne
  gagne pas de temps**), `machineDrift`, `revoked`, compteur d'activations.
* Marqueur miroir dans `%APPDATA%\<Produit>Twin\marker` (dev : `…DevTwin`, portable :
  `~/.<produit>`), format JSON `{ tag, revoked: [tags] }` :
  `tag` = HMAC(`lid|code` → `installId|nonce`) détecte la copie du dossier de données et invalide
  toute réémission ancienne ; `revoked` mémorise les révélations par tags indépendants de
  `installId`. L'ancien format (64 hex) est migré en JSON en conservant `revoked`. **Toute écriture
  du miroir** (activation, désactivation, migration) conserve la liste `revoked`.
* `revoked.dat` = liste scellée des lids révoqués localement (AES-GCM avec les facteurs machine).
* `isRevokedLid(lid)` refuse une lid présente dans `revoked.dat` **ou** dont le tag figure dans le
  miroir : `activate()` et `load()` rejettent une licence révoquée même hors-ligne, et une licence
  restaurée depuis une sauvegarde est retirée (`dropActiveLicence()`).
* Recontrôle toutes les **6 h** (`RECHECK_MS`) pendant l'utilisation, plus à chaque démarrage.
* `requestSingleInstanceLock` : deux fenêtres du même produit = refus.

### 3.5 Révocation côté poste (`processRevoke`)

Pour chaque ordre reçu (voir §4.5) : `verifyOrder()` → le code machine de l'ordre doit être `*` ou
celui de ce poste → `id = orderId(order)` ; si `id` (ou `lid`) est déjà appliqué localement,
`processRevoke` ne réapplique rien et renvoie `{ ok:true, applied:false, needsAck: !item.acked }`
(le poste renvoie alors l'ack, exigé par le protocole) ; sinon il ajoute l'entrée à `revoked.dat`
et le tag au miroir (`applied:true`). Si la licence active correspond à la `lid`, `dropActiveLicence()`
supprime `licence.dat`, efface le `tag` du miroir (la liste `revoked` survit), marque
`state.revoked = true` et `activeRevoked = true` : la coquille referme la fenêtre app, réaffiche le
gate avec « Licence révoquée » et n'efface aucune donnée du client.

### 3.6 Émission (registre vendeur)

Le module `src/shared/vendor.js` est embarqué dans la Console compilée : `keygen.js` le charge
paresseusement et le registre vendeur vit dans `%ProgramData%\SassOmarVendor\` (clé privée
`vendor-keys.json` scellée dans l'exe à la compilation via `extraResources`, copiée au 1er
lancement, + `licences.json`). En développement (`npm start`, CLI), le registre reste dans le
dossier `vendor/` du dépôt. La Console admin est en **accès libre** (`freeStatus()` : aucune
licence ni gate) et l'onglet Émission fonctionne dans l'exe.
`summary(row)` expose au rendu : `lid, name, phone, plan, slots, used, machines[], issued, expires,
expiresAt, revoked, revokes[{id,machine,issuedAt}], trial, note, lastKey`.
`bind` refuse une licence révoquée (`assertNotRevoked`), `revoke` est idempotent, `setSlots`,
`unbind`, `remove`, `create`, `issue`. Pourcentage CLI équivalente dans `tools/keygen-cli.cjs`
(`list | new | bind | unbind | slots | trial | revoke | keys`).

### 3.7 Ce qui ne doit JAMAIS être publié

`vendor/vendor-keys.json` (clé privée), `vendor/licences.json` (données clients),
`vendor/relais.json` (jeton admin du relais), `vendor/android-keystore.jks`, `tools/android/**`,
`relay/.wrangler/**` (état local wrangler), `node_modules/**`, `release/`, `dist/`, `pkg*/`,
`shots/`, `factory/.build/`, `factory/dist/`, `*.log`. Le `.gitignore` couvre tout cela ;
`install-et-github.bat` vérifie l'index avant le commit et avant tout push.
Les identités de chaîne sont **locales à chaque clone** et ignorées par git :
`src/shared/vendor-public.json`, `shell/src/shared/vendor-public.json` (générées par
`npm run keys:init`) et `shell/src/main/relay-config.json` (URL publique du relais, recopiée
dans chaque exe par l'Usine ; absente = URL par défaut). Chaque PC a sa propre chaîne : ses
exe n'acceptent que les clés signées par sa clé privée `vendor/vendor-keys.json`.

⚠️ Régénérer la clé fabricant (`node tools/keys.cjs --force`) **invalide toutes les clés déjà livrées**.

---

## 4. Le relais Cloudflare (`relay/`)

### 4.1 Déploiement (compte Cloudflare du vendeur)

`relay/wrangler.toml` : `name = "sassomar-relais"`, `main = "src/worker.js"`,
`compatibility_date = "2025-10-01"`, binding Durable Object `RELAY` → classe `Relay`
(`new_sqlite_classes = ["Relay"]`, migration `v1`).

```bash
cd relay
npx wrangler login                      # une seule fois, ouvre le navigateur (OAuth)
npx wrangler secret put ADMIN_TOKEN     # jeton long et aléatoire (32+ caractères)
npx wrangler deploy                     # URL https://sassomar-relais.<sous-domaine>.workers.dev
```

Le jeton `ADMIN_TOKEN` n'est **jamais** dans `wrangler.toml` ni dans le dépôt. Côté applications :
URL publique dans `shell/src/main/relay-config.json` (embarquée à la compilation des postes) ;
côté Console : `vendor/relais.json` (`{ url, token }`, ignoré par git) **ou** Réglages → Relais
(table `settings` de la Console, prioritaire sur le fichier ; le jeton n'est jamais réaffiché).
Changer de compte Cloudflare = redéployer, puis coller URL + jeton dans Réglages et mettre à jour
`relay-config.json` pour les prochaines compilations. Détail complet : `relay/README.md`.

### 4.2 Architecture et limites

`fetch` du Worker route tout vers **un seul Durable Object** : `env.RELAY.idFromName('sassomar')`.
Tout l'état vit dans cette instance :

* **Durable** (`ctx.storage`) : `secret:<code>` = SHA-256 du secret d'installation (jamais purgé,
  seul `/admin/reset` l'efface) ; `revoke:<machine>` (ou `revoke:*`) = liste JSON des ordres signés
  `{ id, lid, machine, issuedAt, key, ackedAt, ackedBy }` (tombstones jamais supprimés par un ack).
* **En mémoire** (perdus si le DO redémarre) : présence (TTL 10 min), enveloppes de clé
  (TTL 60 s), accusés d'activation (TTL 60 s). Une enveloppe perdue se renvoie depuis la Console.
* Limites : `/presence` 300 requêtes/min par IP (`CF-Connecting-IP`) ; anti-rebond 1 800 ms par
  code ; admin 60 requêtes/min ; corps JSON ≤ 4 096 octets ; ordre ≤ 2 000 caractères.
* Secrets : `X-Post-Secret` = secret hex 32-128 ; première présence = enregistrement durable ;
  toute autre valeur → 403. `Authorization: Bearer <ADMIN_TOKEN>` pour `/admin/*` (503 si
  `ADMIN_TOKEN` absent, 401 si faux).

### 4.3 Routes

| Route | Auth | Rôle |
|---|---|---|
| `POST /presence` | `X-Post-Secret` | battement 5 s ou 60 s ; réponse `{ ok, pending, revokes }` (en 403 aussi : ordres visant le code, y compris déjà acquittés) |
| `GET /inbox?code=` | `X-Post-Secret` | enveloppe en attente `{ deliveryId, key }`, livrée **au plus une fois** (supprimée à la lecture), expirée à 60 s |
| `POST /ack` | `X-Post-Secret` | résultat d'activation `{ code, deliveryId, lid, ok, message }` (gardé 60 s) ou `{ code, kind:'revoke', id, ok }` (durable) |
| `GET /admin/state` | Bearer | `{ ok, posts[], revokes[] }` : postes (code, app, version, platform, interval, ageMs, pending, ack) + ordres (id, machine, lid, issuedAt, ackedAt, ackedBy) |
| `POST /admin/send` | Bearer | `{ code, key, deliveryId }` ; 409 si le poste n'est pas en mode 5 s ou vu depuis ≥ 15 s |
| `POST /admin/revoke` | Bearer | `{ code, key }` : ordre `SASSOR1.` dont `machine === code` (ou `*`) ; enregistré sous `revoke:<code>` (idempotent par id) |
| `POST /admin/reset` | Bearer | efface `secret:<code>` (poste réinstallé) ; conserve les ordres et remet `ackedAt`/`ackedBy[code]` à zéro |

### 4.4 Activation à distance

1. Le poste bat toutes les **5 s** quand l'écran d'activation (gate) est affiché, ou pendant
   « **Être assisté (10 min)** » (menu `Aide` de la coquille, fenêtre app ouverte incluse) ; toutes
   les **60 s** en mode standard (licence active, app ouverte). Témoin « vu » : < 15 s en mode 5 s,
   sinon présence retenue 10 min côté DO.
2. Le poste n'appelle `/inbox` **que si** `/presence` répond `pending: true` (pas d'interrogation
   permanente). L'enveloppe est supprimée à la lecture (au plus une fois) et expire à 60 s.
3. Console → onglet **Relais** : le bouton « Activer » n'est actif que si le poste est en mode 5 s
   frais (< 15 s) **et** qu'une licence active couvre ce code. La Console vérifie d'abord la clé
   (`verifyKeyForMachine` : signature, non expirée, binding de ce code), puis `POST /admin/send`.
4. Le poste active la clé (`licensing.activate`), envoie l'ack d'activation (1 tentative + reprises
   1 s / 3 s / 9 s) puis ouvre la fenêtre app ; la Console affiche l'accord « acceptée » / « refusée »
   avec son message (`ack` gardé 60 s).
5. Si le secret du poste ne correspond plus (réinstallation, autre profil), `/presence` répond 403
   « poste non reconnu » ; la Console affiche « Réinitialiser le secret » (`/admin/reset`) et le
   poste se réenregistre à son battement suivant.

### 4.5 Révocation à distance — chaîne complète

1. **Console** (onglet Émission) : « Révoquer » + confirmation → IPC `keygen:revoke(lid)` →
   `vendor.revoke(lid)` marque la licence révoquée, régénère le nonce et signe un ordre par machine
   liée. `ipc.js` dépose chaque ordre sur le relais (`POST /admin/revoke`), compte `sent/total` et
   remonte `relayError` en cas d'échec (les ordres déjà déposés restent sur le relais).
2. **UI Émission** : statut « **Révocation diffusée — confirmée par `<codes>`** » (ordre acquitté côté
   relais) ou « **Révocation en attente de confirmation** » ; pour une licence révoquée, le bouton
   « **Renvoyer l'ordre** » rejoue les ordres stockés dans le registre sans re-signer.
3. **Relais** : `adminRevoke` vérifie le préfixe `SASSOR1.`, décode le payload (type, lid, machine),
   exige `order.machine === code`, stocke l'ordre (idempotent par `id = lid@machine`) sous
   `revoke:<machine>` (jamais purgé). Il **ne vérifie pas la signature** (il n'a pas la clé
   publique) : la vérification est faite par le poste.
4. **Réponse de présence** : chaque `/presence` porte `revokes[]` — en 200 : ordres ciblant le code non
   acquittés + tous les ordres `*` (avec `acked` = ack de ce code) ; en **403** (secret inconnu ou
   désaligné) : tous les ordres ciblant le code **y compris déjà acquittés** + tous les `*`. Le
   client coquille (`shell/src/main/relay.js`) transmet la liste à `onRevokes` **quel que soit le
   statut**, y compris 403 : un poste au secret désaligné applique sa révocation sans attendre
   `/admin/reset`.
5. **Poste** (`shell/src/main/index.js:handleRevokes` → `licensing.processRevoke`) : vérifie la
   signature et le code machine, applique de façon idempotente (§3.5). S'il s'agit de la licence
   active : la fenêtre app est fermée, le gate réapparaît avec « Licence révoquée ». L'ack
   `{ code, kind:'revoke', id, ok:true }` est envoyé dès que l'ordre est appliqué (ou déjà appliqué
   mais `acked:false` — le poste renvoie l'ack sans réappliquer). Côté relais, un ack réussi pose
   `ackedAt` (ordre ciblé) ou `ackedBy[code]` (ordre `*`, jamais acquitté globalement) ; un ack
   `ok:false` n'acquitte rien ; un id inconnu répond `ok:true` sans effet.
6. **`/admin/reset`** (poste réinstallé) : efface le secret mais **conserve** les ordres et remet
   `ackedAt`/`ackedBy[code]` à zéro → les ordres redeviennent visibles/à acquitter (`acked:false`)
   pour ce code. `/admin/state` expose tous les ordres (y compris acquittés) à la Console.

---

## 5. Console admin — détails

### 5.1 Écrans (navigation à onglets, `src/renderer/index.html`, 9 onglets)

| Onglet | `data-view` | Contenu |
|---|---|---|
| Tableau de bord | `dash` | cartes (clients, appareils, blocs & alertes, événements 7 j), boutons rapides (+ Nouveau client, Émettre une licence, Rattacher des machines, Actualiser), activité récente, « Licences à surveiller », répartition des clients par formule |
| Clients | `clients` | recherche insensible aux accents et au téléphone (nom, téléphone, ville, formule, note), formulaire inline, bascule actif/suspendu avec confirmation, export CSV, suppression avec confirmation |
| Appareils | `devices` | recherche instantanée client (nom ou téléphone, « × », aucun historique, champ vidé en quittant l'onglet), liste clients en **accordéon** (un clic déplie les machines, une seule ouverture), colonne **Licence** (`activée` / `non activée` + cause en infobulle), actions **Modifier** (édition inline, Entrée=OK, Échap=annuler) / **Retirer**, bouton « + Attacher des machines » (carte à gauche + masque « + » pour empiler plusieurs machines) |
| Relais | `relay` | état du relais + URL, filtre instantané (code, application, système), deux tableaux paginés (5/page) : **Nouveaux postes** (vus par le relais, pas encore clients → liste de clients + Rattacher) et **Postes enregistrés** (Code, Application, Système, Mode `Direct 5 s`/`Standard 60 s`/`Hors ligne`, Présence `vu <n> s`, Livraison `clé en attente`, Accusé `acceptée`/`refusée`, Actions **Activer** / **Réinitialiser le secret**). Rafraîchissement auto toutes les 3 s quand l'onglet est visible, suspendu pendant la saisie dans un champ ; « Actualiser » force |
| Usine | `factory` | dossier source, nom produit, lettre logo, point d'entrée, version, cases Setup/Portable/APK, obfuscation, journal de build en direct, artefacts produits + « Ouvrir le dossier de sortie », Annuler |
| Émission | `keygen` | recherche instantanée du client (remplit téléphone, ville, formule), machines **sans licence active**, slots, durée (mois, 0 = illimitée), clé `SASSO1…` copiable + `.txt` ; tableau « Licences émises » **paginé (5/page)** avec **recherche instantanée** (client, téléphone, n° licence, machine, formule, statut) : Client · Formule · Machines (`utilisés/slots` + appareils du client) · Expiration · Statut (`active`/`évaluation`/`révoquée` + état de diffusion de l'ordre) · Actions **Copier clé**, **Révoquer** / **Renvoyer l'ordre**, **Supprimer** |
| Journal | `log` | recherche, filtre par type d'événement, 80 / 300 / 1000 dernières lignes, Actualiser, export CSV |
| Licence | `licence` | détail de la licence du poste, machines autorisées, sécurité (horloge, marqueur, dérive matérielle), copier le code machine, saisir une nouvelle clé (inline), retirer la licence de ce PC |
| Réglages | `settings` | **Relais d'activation à distance** (URL, jeton admin jamais réaffiché, Enregistrer / Tester la connexion / Revenir à `vendor/relais.json`), **Données et sauvegarde** (sauvegarde `.db`/`.json`, ouvrir le dossier, effacer clients et appareils), **À propos** |

Plus : portail de licence si la licence du vendeur n'est pas valable, journal de bord `#toasts`,
gains de clavier, `esc()` systématique sur toute insertion HTML.

### 5.2 Persistance (`src/main/store.js`)

`node:sqlite` (`DatabaseSync`) si disponible, sinon **repli JSON** transparent (`sassomar.json`).
Tables : `clients`, `devices` (`UNIQUE(client_id, code)`), `access_log` (plafonné à 5 000 lignes),
`settings` (clé/valeur : `relay_url`, `relay_token`, identité boutique…), **`presence`** (postes vus
par le relais : code, app, version, platform, interval, first_seen, last_seen — table dédiée, jamais
dans `devices` ; purgée au-delà de 5 min). Index sur `devices(client_id)` et `access_log(ts DESC)`.
`csv()` exporte en `;` avec BOM UTF-8 (Excel FR). `backup(dest)` copie la base. `Store.close()` est
appelé par l'auto-test avant de supprimer son dossier temporaire.
`presenceSync(posts)` (appelé par `relay:state`), `presenceUnknown()` (vus mais pas encore
appareils), `presenceRemove(code)` (après rattachement via `relay:attach`).

### 5.3 Pont `window.sass` (`src/preload/index.js`)

```
licence : status | activate | deactivate | refresh
app     : info | openDir
store   : stats | clients | saveClient | deleteClient | devices | addDevice | updateDevice
          | deviceStatus | deleteDevice | logs | setting | setSetting | export | backup
factory : status | pickInput | pickRoot | build | cancel | openDist | onProgress | onDone
keygen  : status | list | create | bind | revoke | remove | saveKey
relay   : status | state | send | reset | configure | clearConfig | attach
onLicenceChange(cb)
```

Règle : **toute réponse IPC est `{ ok, data }` ou `{ ok:false, error }`** ; le `call()` du preload
transforme l'erreur en `throw`. Canaux non gardés (`guarded = false`) : `licence:*`, `app:info`,
`app:openDir`, `factory:status`, `keygen:status`, `relay:status` — ils doivent fonctionner derrière
le portail d'activation. Tous les autres exigent une licence valide (`requireLicence()` dans
`src/main/ipc.js`). `keygen:revoke(lid)` renvoie `{ licence, note, total, sent, relayError }`.
La limite de clients de la formule est appliquée dans `store:saveClient`.

### 5.4 Client relais de la Console (`src/main/relay.js`)

`makeRelay({ keygen, store })` : résolution de la configuration `storedConfig()` (settings
`relay_url` + `relay_token`) puis `vendor/relais.json` (`source: 'reglages' | 'fichier'`). Validation
`configure` : URL `https://` (ou `http://127.0.0.1` pour un test local), jeton ≥ 16 caractères
(jeton vide = conserver l'existant). `clearConfig()` efface les deux réglages.
`request()` : fetch 10 s, en-têtes `Authorization: Bearer`. Méthodes : `status()`, `state()`,
`send({ code })` (vérifie `verifyKeyForMachine` : clé `SASSO1` valide, non expirée, contenant le code
→ `POST /admin/send`, 409 = « Poste non joignable en direct… »), `revoke({ code, key })`
(`POST /admin/revoke`), `reset(code)`. Messages d'erreur clairs : jeton refusé (401), relais
injoignable (status 0), trop de requêtes (429).

---

## 6. Usine (`factory/`) — contrat et pipeline

### 6.1 Entrée

Un dossier avec au minimum le point d'entrée (`index.html`), plus `app.js`, `styles.css`, et
éventuellement des sous-dossiers. Les fichiers sous `vendor/` ou finissant par `.min.js` sont
**copiés tels quels**. `--skip-package` s'arrête après l'étape 2.

### 6.2 Les 4 étapes (`factory/build.cjs`)

1. **Protection** (`protect.cjs`) : terser → `javascript-obfuscator` (preset `controlFlowFlattening
   0.4`, `stringArray base64 0.6`, `renameGlobals:false`, `selfDefending:false`, cible `browser`),
   CSS via clean-css niveau 2, HTML via html-minifier-terser (les `<script>` inline sont d'abord
   obfusqués). Les modules ES sont minifiés **sans** obfuscation. Une **alerte** est émise pour toute
   référence `http(s)://` (hors w3.org, example, localhost) : un SaaS compilé doit rester 100 %
   hors-ligne. Écriture de `payload/manifest.json` (`name, mark, dataDir, entry, version`) — erreur
   si le point d'entrée est absent.
2. **Assemblage** : copie de `shell/src` → `factory/.build/<slug>/src` (donc
   `main/relay.js`, `main/relay-config.json` et les miroirs shared sont embarqués tels quels),
   suppression de `main/selftest.js`, `package.json` réécrit (slug, productName, version, même
   version d'Electron), jonction `node_modules`.
3. **Empaquetage** :
   * Windows : `electron-builder` programmatically → `nsis` (Setup, raccourcis, `allowElevation:false`)
     et/ou `portable`, asar, `electronDist = node_modules/electron/dist`, `npmRebuild:false`,
     noms `<Nom>-Setup-<version>.exe` et `<Nom>-Portable-<version>.exe`.
   * Android : `android/build-apk.cjs` — `aapt2` compile/link, `javac` + `d8` (`classes.dex`),
     payload dans `assets`, `MainActivity.java` (WebView + écran de blocage natif `gate/` +
     vérification Ed25519 via `nacl-fast.min.js`), `zipalign`, `apksigner` (keystore vendeur).
     `android/setup.cjs` télécharge JDK 17 Temurin, build-tools 34, platform 35 dans
     `tools/android` (curl, ≈ 560 Mo).
4. **Artefacts** : liste des fichiers, ligne `== TERMINE : <dossier>` que la Console parse pour
   afficher « Ouvrir le dossier de sortie ».

---

## 7. Coquille au démarrage (`shell/src/`)

* `main/index.js` lit `payload/manifest.json` (nom, lettre, `dataDir`, `entry`, version) ; en
  portable, `userData` est placé dans `<dossier exe>\<dataDir>-Data\.cache`.
* Fenêtre **gate** (`renderer/index.html` : code machine, collage de clé, bouton Activer, bandeau
  relais `#relay-note`, mention « Licence révoquée » le cas échéant) → puis fenêtre **app** qui
  charge `payload/<entry>` après `app:enter`.
* **Client relais** (`main/relay.js`) : URL lue dans `main/relay-config.json` (défaut
  `https://sassomar-relais.sassomar.workers.dev`) ; en exe embarquée, la surcharge de test
  `SASSOMAR_RELAY_URL` est ignorée et http est refusé ; désactivé si code ou secret invalide.
  Modes : `fast` (5 s) quand le gate est ouvert **ou** pendant « Être assisté », `slow` (60 s) quand
  seule la fenêtre app (licence valide) est ouverte, sinon `off`. Chaque battement envoie
  `POST /presence` ; applique `body.revokes` **quel que soit le statut** (y compris 403) via
  `onRevokes` ; 403 → notice « Poste non reconnu par le relais… » ; `pending` → `GET /inbox`
  seulement alors ; `sendAck()` : 1 tentative immédiate + reprises 1 s / 3 s / 9 s.
* **Menu** : `Aide → « Être assisté (10 min) »` (case à cocher) passe la coquille en mode fast
  10 minutes sans afficher le gate — permet l'activation à distance d'un poste déjà activé ou
  l'assistance en direct.
* **Reconnexion / révocation** : `handleRevokes` boucle sur les ordres reçus (`processRevoke`),
  acquitte (`POST /ack { code, kind:'revoke', id, ok }`) ; si la licence active est révoquée : la
  fenêtre app est fermée, le gate revient avec `licence:changed` et le reste de l'état du poste
  (révoqué, `state.revoked`) persiste.
* **`--activate="<clé>"`** en ligne de commande : activation sans saisie (en dev, le processus sort
  avec code 0/1 ; en exe, il ouvre l'app).
* **Pont payload** : `window.sass = { licence:{status,activate}, app:{info,enter},
  relay:{onNotice(cb)}, onLicenceChange(cb) }`. La coquille pousse aussi dans la fenêtre app
  `window.__sassLicence = { valid, lid, plan, customer, expires, daysLeft, slots, used, remaining,
  trial, machines[] }` + événement `sass:licence` (et `did-finish-load`), pour afficher « Licence
  active · Pro ».
* **Données du produit** : installé `%ProgramData%\<dataDir>\` (dev : `…Dev`), portable
  `<dossier exe>\<dataDir>-Data\` ; le miroir est dans `%APPDATA%\<dataDir>Twin\marker` (portable :
  `~/.<dataDir>` en minuscules).

---

## 8. Exécution et tests

| Commande | Effet |
|---|---|
| `npm install` | installe les 6 devDependencies (Electron, electron-builder, terser, javascript-obfuscator, clean-css, html-minifier-terser) |
| `npm start` | Console en dev (`%ProgramData%\SassOmarDev`) |
| `npm run selftest` | 21 contrôles ; **isolé dans `%TEMP%\sassomar-selftest-<pid>`** via `SASSOMAR_LICENCE_DIR` + `SASSOMAR_VENDOR_DIR` : ne touche jamais la vraie licence ni le registre vendeur |
| `npm run shell` / `npm run shell:selftest` | coquille en dev (payload Facturo) / 12 contrôles |
| `npm run test:relay` | **48 tests** `node --test` : Worker (18, sans réseau ni déploiement), client Console (15), client coquille (9), ordres de révocation côté registre (2), révocation distante côté coquille (4 : 403, idempotence, miroir, vérification d'ordre) |
| `npm run keys:init` | crée la paire fabricant (une seule fois) |
| `npm run keygen:cli` | émission en ligne de commande |
| `npm run build:app -- --input <dossier> --name <Nom>` | Usine en CLI |
| `npm run dist` | icônes + `release/SassOmar-Setup-1.0.0.exe` + `SassOmar-Portable-1.0.0.exe` |
| `npm run android:setup` | télécharge JDK 17 + build-tools 34 + platform 35 dans `tools/android` |
| `electron . --activate="SASSO1…"` | activation sans saisie (déploiement en série) |

**Prérequis machine** : Windows 10+, Node.js **≥ 22** (`node:sqlite` pour la Console et la CLI de
build, repli JSON sinon), PowerShell accessible (facteurs machine), `curl` pour Android et pour le
relais (wrangler), antivirus coopératif (exceptions de dossier). Relais : un compte Cloudflare
gratuit et `npx wrangler` (aucune dépendance locale dans `relay/`).

**Déploiement du relais** : voir §4.1 et `relay/README.md`.

**Vérification d'interface** : la Console se pilote à distance avec
`electron.exe . --remote-debugging-port=9333` puis le protocole CDP (`Runtime.evaluate`,
`Input.dispatchMouseEvent`) ; les captures passent par `tools/capture-window.ps1`.

**Installation et publication** : `install-et-github.bat` vérifie les requirements, installe les
dépendances, crée la clé fabricant, propose les auto-tests (Console, coquille, relais), la chaîne
Android, protège les fichiers sensibles, commite et crée un **nouveau** dépôt GitHub (privé
recommandé) — un ancien `origin` est simplement renommé `ancien-origin`.

---

## 9. Limites assumées

* **Pas de TPM, pas de signature de code** : un ingénieur qui débogue le processus peut contourner
  la vérification. Niveau visé : « difficile pour un utilisateur normal, impossible sans
  rétro-ingénierie ». Durcissement éventuel : certificat de signature (~100-400 €/an, enlève aussi
  l'alerte SmartScreen), `bytenode`, agent lié à la TPM 2.0.
* **Révocation distante** : elle n'atteint un poste que lorsque celui-ci contacte le relais (5 s
  écran d'activation ou « Être assisté », 60 s en mode standard). Un poste volontairement hors-ligne
  indéfiniment, ou dont on efface à la fois le dossier de données et le miroir `%APPDATA%`, ne
  reçoit pas la révocation ; le registre vendeur reste la source de vérité (plus de réémission ni de
  rattachement). Le relais est optionnel : sans lui, la révocation reste locale (refus des futures
  activations sur le PC du fabricant).
* Le relais ne vérifie pas la signature des ordres (pas de clé publique embarquée) : il assure le
  transport ; la vérification est côté poste. Un relais compromis peut bloquer ou faire lâcher des
  messages mais ne peut ni fabriquer ni modifier une clé ou un ordre.
* `ADMIN_TOKEN` non renouvelable sans redéploiement (`wrangler secret put`) ; le relais est un
  point unique (un seul Durable Object) : suffisant pour le volume visé par ce projet.
* `node:sqlite` est marqué expérimental : le bruit est filtré dans `src/main/index.js` et le repli
  JSON prend le relais s'il manque.
* La limite de slots est appliquée **à l'émission** (le registre vendeur fait foi) ; une clé signée
  ne peut pas être modifiée par le client.
* Un poste dont le BIOS/MachineGuid change (réinstallation Windows) doit être **réémis** : `unbind`
  puis `bind` du nouveau code, la place est gratuite ; côté relais, « Réinitialiser le secret » si
  le poste est réinstallé.

---

## 10. Publication GitHub

Dépôt **privé** `https://github.com/popzeldas-cloud/sassomar-v2` (branche `main`, identité locale
`popzeldas-cloud <366161924+popzeldas-cloud@users.noreply.github.com>`, aucune configuration git
globale). Le premier dépôt `popzeldas-cloud/sassomar` (commit initial `c9777a6`, avant le relais)
reste intact. Ne sont jamais publiés : `vendor/**`, `relay/.wrangler/**`, `tools/android/**`,
`node_modules/**`, `release/**`, `factory/.build/**`, `factory/dist/**`, `*.log`.

