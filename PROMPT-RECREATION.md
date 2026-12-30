# Prompt de recréation du projet SassOmar

Comment l'utiliser : copier **tout le bloc** ci-dessous dans une nouvelle session d'agent (Qoder,
Claude, Cursor, etc.) travaillant dans un dossier vide. Le prompt est autoportant : il ne suppose
aucune connaissance du dépôt existant. Pour un travail incrémental, ajouter à la fin
« ne supprime rien de l'existant, ajoute seulement ».

Variante courte, si vous voulez seulement un morceau : garder les sections 0, 1, 2, 3 + la section
ciblée (4 Console, 5 Relais, 6 Usine/coquille) et l'appel à la fin.

---

```text
Tu es l'ingénieur qui construit « SassOmar », une chaîne de vente de logiciels fonctionnant sans
backend pour un vendeur algérien (Alger). Tu écris le code, tu le testes, tu ne le déploies pas :
le propriétaire compile lui-même les .exe et .apk depuis l'interface ; le relais (optionnel) est
déployé sur le compte Cloudflare du propriétaire.

## 0. Contraintes non négociables
- Aucun backend obligatoire, aucune base distante. Tout vit sur le PC du vendeur ou du client.
  Seule exception, optionnelle et pilotée par le vendeur : un relais Cloudflare (Worker + un seul
  Durable Object) qui transporte présence, clés signées et ordres de révocation signés.
- Le relais ne détient AUCUNE clé privée : il ne peut pas fabriquer de licence ni d'ordre de
  révocation ; chaque poste vérifie la signature Ed25519 avant d'obéir.
- Langue de toute l'interface et de tous les messages : FRANÇAIS (accents corrects, étapes numérotées).
- Le vendeur n'a pas de certificat de signature : assume une alerte SmartScreen.
- Windows 10+ uniquement ; Node.js >= 22 ; Electron ; pas de Docker, pas de serveur de licence.
- Ne JAMAIS écrire la clé privée fabricant ailleurs que dans `vendor/vendor-keys.json` (ignorée par git).
- Ne JAMAIS mettre le jeton admin du relais (`ADMIN_TOKEN`) dans le dépôt : seulement via
  `npx wrangler secret put ADMIN_TOKEN`, `vendor/relais.json` (ignoré) ou les Réglages de la Console.
- L'auto-test (`--selftest`) ne doit jamais toucher la licence réelle, le registre vendeur ni la base
  de la Console : il travaille dans un dossier jetable de `%TEMP%` et le supprime à la fin.
- Les fichiers `vendor/**`, `node_modules/**`, `.wrangler/**`, `release/**`, `dist/**`, `pkg*/**`,
  `shots/**`, `tools/android/**`, `factory/.build/**`, `factory/dist/**`, `*.log` sont hors dépôt
  (`.gitignore`). En revanche `shell/src/main/relay-config.json` (URL publique du relais seulement)
  est versionné.

## 1. Les quatre briques à produire
1. **Console admin** (`src/`) : l'application du vendeur (clients, appareils, relais, émission,
   révocation, compilation).
2. **Coquille** (`shell/`) : conteneur Electron générique sous licence qui affiche l'écran
   d'activation, puis le SaaS du client ; il parle au relais (présence, activation et révocation à
   distance).
3. **Usine** (`factory/`) : pipeline qui prend un dossier HTML/JS/CSS et produit un
   `Setup.exe`, un `Portable.exe` et un `APK` sous licence.
4. **Relais** (`relay/`) : Worker Cloudflare + Durable Object unique (`sassomar`) pour l'activation
   et la révocation à distance. Optionnel : sans lui, tout le reste fonctionne.

## 2. Chaîne de licence (cœur du produit)
- Clé au format `SASSO1.<base64url(payload)>.<base64url(signature Ed25519)>`.
- Payload signé, sérialisé en JSON **canonique** (clés triées) : `v, kid, lid, customer{name,phone,
  city,ref}, plan, slots, bindings[{machine,label,at}], issued, expires, features, limits, nonce`.
- `lid` = `SO-XXXX-XXXX-XXXX` sur un alphabet sans `I O Q 0 1`. Formules : Standard 1, Pro 2,
  Business 3, Entreprise 4 machines ; durée en mois, `0` = illimitée ; binding `machine:"*"` = évaluation.
- **Ordres de révocation** : format `SASSOR1.<base64url(payload)>.<base64url(signature Ed25519)>`,
  payload `{ type:'revoke', v:1, kid, lid, machine, issuedAt }`. `signRevokesFor(row)` signe un ordre
  par machine liée (y compris `*` pour une évaluation) ; `revoke(lid)` marque `row.revoked = true`,
  régénère le `nonce`, stocke les ordres dans `row.revokes[]` (réutilisés tels quels pour
  « Renvoyer l'ordre », id = `lid@machine`). `verifyOrder(order, pem)` vérifie préfixe, signature,
  type, version, lid, machine, date. La confiance vient de la signature, jamais du relais.
- Identité machine : lire en PowerShell `MachineGuid` (HKLM\SOFTWARE\Microsoft\Cryptography),
  `Win32_ComputerSystemProduct.UUID`, `Win32_BaseBoard.SerialNumber`, `Win32_Processor.ProcessorId`,
  1er `Win32_DiskDrive.SerialNumber`, volume serial C:, build Windows, hostname, username.
  Code machine affiché = hash (base32-like, groupes de 4 caractères × 4) des 5 facteurs cœur
  `guid, bios, board, cpu, disk`. Tolérance : >= 3 facteurs cœur égaux ET `guid`+`bios` obligatoires ;
  sinon « le matériel de ce PC a trop changé ». Si PowerShell échoue, réutiliser le code caché.
- Scellement local : `licence.dat` chiffré AES-256-GCM avec une clé dérivée (scrypt) d'un sel
  applicatif + facteurs machine => copier le fichier sur un autre PC ne sert à rien.
  `state.json` conserve `installId`, `relaySecret` (32 octets hex créés au premier lancement, envoyés
  en en-tête `X-Post-Secret` au relais), `boundCode`, `factors`, `lastRun` (plancher d'horloge :
  reculer la date ne doit pas prolonger la licence), `machineDrift`, `revoked`, compteur d'activations.
- Marqueur miroir dans `%APPDATA%\<Produit>Twin\marker` (portable : `~/.<produit>`) au format JSON
  `{ tag, revoked: [tags] }` : `tag` = HMAC(`lid|code` → `installId|nonce`) détecte la copie du
  dossier de données et invalide toute réémission ancienne ; `revoked` = tags de révocation
  `HMAC(lid)` avec une clé HKDF(`APP_SALT + guid + bios`) indépendante de `installId` (effacer le
  dossier de données n'efface pas la révocation). Migrer l'ancien format (64 hex) en JSON.
  **Toute écriture du miroir** (activation, désactivation, migration) conserve `revoked`.
- `revoked.dat` = liste scellée (même scellement que `licence.dat`) des lids révoquées localement.
  `activate()` et `load()` refusent une licence dont la lid est dans `revoked.dat` ou dont le tag
  figure dans le miroir (message « Cette licence a été révoquée par le fabricant… ») ; une licence
  restaurée depuis une sauvegarde après révocation est retirée. `deactivate()` ne supprime que
  `licence.dat` et le `tag` du miroir, jamais `revoked`.
- `processRevoke(item)` : vérifie l'ordre (signature, `machine` = code du poste ou `*`) ;
  idempotent : si l'ordre (id ou lid) est déjà appliqué, ne réapplique rien et renvoie
  `{ ok:true, applied:false, needsAck: !item.acked }` (le poste renvoie alors l'ack sans réappliquer) ;
  sinon enregistre dans `revoked.dat` + tag miroir (`applied:true`) ; si la licence active correspond,
  `dropActiveLicence()` (supprime `licence.dat`, efface le tag, `state.revoked = true`) et renvoie
  `activeRevoked:true` => la coquille referme l'app et réaffiche le gate « Licence révoquée ».
- Contrôle à chaque démarrage + toutes les 6 h pendant l'usage ; `requestSingleInstanceLock`.
- Registre vendeur (`vendor/licences.json`) : c'est LUI qui compte les places. Émettre = créer la
  ligne, `bind` d'un code machine, `issue` de la clé signée. `revoke` marque révoquée (plus
  ré-émisible ni rattachable), `remove` supprime une ligne créée par erreur, `unbind` libère une
  place, `setSlots` augmente les places (jamais en dessous de l'usage). Le module qui signe (clé
  privée) est chargé paresseusement : absent du poste, l'émission affiche un message clair et le
  reste de l'application fonctionne.
- CLI équivalente (`tools/keygen-cli.cjs`) : `list | new | bind | unbind | slots | trial | revoke | keys`.

## 3. Socle technique
- `package.json` (Console) scripts : `start`, `selftest`, `shell`, `shell:selftest`, `test:relay`
  (`node --test tests/*.test.cjs relay/test/*.test.mjs`), `build:app`, `icons`, `keys:init`,
  `keygen:cli`, `dist:client`, `dist`, `android:setup`.
- devDependencies : electron ^38, electron-builder ^26, terser, javascript-obfuscator, clean-css,
  html-minifier-terser (+ Python/Pillow pour les icônes, optionnel).
- Persistance Console : `node:sqlite` (`DatabaseSync`) avec **repli JSON transparent** si indisponible.
  Tables : `clients`, `devices` avec `UNIQUE(client_id, code)`, `presence` (postes vus par le relais :
  code, app, version, platform, interval, first_seen, last_seen ; purgée après 5 min), `access_log`
  (plafonné 5000 lignes), `settings` (dont `relay_url` et `relay_token`) ; index sur
  `devices(client_id)` et `access_log(ts DESC)` ; export CSV en `;` avec BOM. Fournir `Store.close()`,
  `backup(dest)`, `presenceSync/presenceUnknown/presenceRemove`.
- Fenêtre Electron : `sandbox:true`, `contextIsolation:true`, `nodeIntegration:false`, CSP
  `default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:;`, pont
  `contextBridge` nommé `window.sass`.
- Convention IPC : chaque handler renvoie `{ ok:true, data }` ou `{ ok:false, error }` ; le pont
  convertit l'erreur en `throw`. Canaux `licence:*`, `app:info`, `app:openDir`, `factory:status`,
  `keygen:status`, `relay:status` doivent répondre même licence invalide ; tout le reste est bloqué
  tant que la licence n'est pas valide.
- Emplacements de données : installé `%ProgramData%\<Produit>\` (dev : `<Produit>Dev`), portable
  `<dossier de l'exe>\<Produit>-Data\` (via `PORTABLE_EXECUTABLE_DIR`).

## 4. Console admin — écrans (navigation à onglets, un seul fichier HTML + app.js + styles.css)
Écran d'abord : si la licence du vendeur n'est pas valable, afficher un **portail** (code machine,
collage de clé, bouton Activer) ; sinon la console. **9 onglets** :
1. **Tableau de bord** : cartes (clients, appareils, blocs & alertes, événements des 7 derniers
   jours), boutons rapides (+ Nouveau client, Émettre une licence, Rattacher des machines,
   Actualiser), activité récente, « Licences à surveiller » (révoquées, expirées, expirant bientôt),
   répartition des clients par formule.
2. **Clients** : recherche insensible aux accents et au téléphone, formulaire inline
   (nom*, téléphone, ville, formule, statut, note), bascule actif/suspendu avec confirmation,
   export CSV, suppression avec confirmation.
3. **Appareils** : PAS de liste déroulante de clients. Un champ de **recherche instantanée**
   (nom ou téléphone) qui affiche les résultats juste en dessous, sélection au clic ou sur Entrée,
   un « × » dans le champ pour tout vider, aucun historique de saisie conservé (le champ se vide en
   quittant l'onglet, `autocomplete="off"`). La liste montre SEULEMENT les clients ; un clic sur une
   ligne déplie les machines de ce client sous la ligne (accordéon, une seule ouverture à la fois),
   la colonne « code machine » disparaît de la liste principale. Colonnes de la sous-liste :
   Code machine · Libellé · Système · **Licence** · Dernière activité · Actions. La colonne Licence
   affiche `activée` si une licence non révoquée et non expirée du registre couvre le code machine,
   sinon `non activée` (infobulle : expirée / révoquée / aucune licence). Actions = **Modifier**
   (ligne d'édition inline : code, libellé, système ; Entrée = enregistrer, Échap = annuler, refus
   d'un code déjà utilisé par le même client) et **Retirer**. Le bouton « + Attacher des machines »
   ouvre une carte à gauche (largeur ~50 % de la page) montrant le client choisi avec son téléphone
   dessous, et un petit bouton « + » qui ouvre un **masque adjacent** pour empiler plusieurs
   machines avant de tout attacher.
4. **Relais** : état du relais (URL, actualisé à HH:MM:SS) ou « Relais non configuré… » ; bouton
   Actualiser ; **filtre instantané** (code machine, application, système) ; deux tableaux **paginés
   à 5 lignes** (Précédent / Page x / y / Suivant) :
   * **Nouveaux postes** : codes vus par le relais qui ne sont encore machines d'aucun client :
     Code machine · Application · Système · Cadence · Vu · liste des clients + bouton Rattacher
     (`relay:attach` ajoute l'appareil au client et retire le code de `presence`).
   * **Postes enregistrés** : Code machine · Application · Système · Mode (`Direct 5 s`,
     `Standard 60 s`, `Hors ligne`) · Présence (`vu` + âge en s) · Livraison (`clé en attente`) ·
     Accusé du poste (`acceptée`/`refusée` + message) · Actions : **Activer** (désactivé avec
     infobulle explicative si poste hors ligne / trop ancien / mode 60 s / aucune licence active) et
     **Réinitialiser le secret** (confirmation). Rafraîchissement automatique toutes les 3 s quand
     l'onglet est visible et qu'aucun champ du tableau n'a le focus ; « Actualiser » force.
5. **Usine** : choix du dossier source, nom du produit, lettre du logo, point d'entrée (défaut
   `index.html`), version, cases Installateur / Portable / Android (APK), obfuscation, bouton
   Compiler, journal de compilation en direct (progression par étapes), liste des artefacts
   produits + « Ouvrir le dossier de sortie », bouton Annuler pendant le build. Si la chaîne
   d'outils n'est pas trouvée, bouton « Indiquer le dossier du dépôt ».
6. **Émission** : client = champ de recherche instantanée (nom ou téléphone) ; la sélection remplit
   téléphone, ville et formule ; la liste des machines propose uniquement code + libellé + système
   des machines **sans licence active** ; nombre de slots (avec rappel du nombre d'appareils réels du
   client) ; durée en mois (0 = illimitée) ; sortie = clé `SASSO1…` copiable + export `.txt`.
   Tableau « Licences émises » : Client · Formule · Machines · Expiration · Statut · Actions (PAS de
   colonne clé complète), **paginé à 5 lignes avec pagination Précédent/Suivant** et **recherche
   instantanée** (client, téléphone, n° licence, machine, formule, statut). Statut : `active`,
   `évaluation`, ou `révoquée` + lignes d'état de la diffusion (« Révocation diffusée — confirmée
   par <codes> » / « Révocation en attente de confirmation »). Actions : **Copier la clé**,
   **Révoquer** (confirmation explicite : chaque poste lié sera renvoyé à l'écran d'activation à son
   prochain contact avec le relais ; `keygen:revoke` marque le registre, signe un ordre SASSOR1 par
   machine et les dépose sur le relais `POST /admin/revoke`, toast avec `sent/total`, erreur relais
   affichée sans annuler la révocation locale), **Renvoyer l'ordre** (licence révoquée dont les
   ordres existent, re-dépose sans re-signer), **Supprimer** (✕, confirmation rappelant qu'une clé
   déjà remise reste valable : utiliser Révoquer).
7. **Journal** : recherche instantanée, filtre par type d'événement, 80 / 300 / 1000 dernières
   lignes, actualisation manuelle, export CSV.
8. **Licence** : détail de la licence du poste, machines autorisées, sécurité (horloge, marqueur,
   dérive matérielle), copier le code machine, saisir une nouvelle clé (zone inline), retirer la
   licence de ce poste.
9. **Réglages** : **Relais d'activation à distance** (URL + jeton admin en `type=password` jamais
   réaffiché, Enregistrer le relais, Tester la connexion, Revenir à `vendor/relais.json` :
   `relay:configure` valide l'URL `https://` (ou `http://127.0.0.1`) et un jeton >= 16 caractères,
   les réglages Console sont prioritaires sur `vendor/relais.json`), **Données et sauvegarde**
   (identité boutique, sauvegarde `.db`/`.json`, ouvrir le dossier, effacer clients et appareils),
   **À propos** (version, mode).
Plus : journal de bord `#toasts`, gains de clavier, `esc()` systématique sur toute insertion HTML.

## 5. Relais Cloudflare — protocole (dossier `relay/`, Worker + UN Durable Object)
- `relay/wrangler.toml` : `name = "sassomar-relais"`, `main = "src/worker.js"`,
  `compatibility_date = "2025-10-01"`, binding Durable Object `RELAY` → classe `Relay`,
  `new_sqlite_classes = ["Relay"]`. `relay/package.json` : `type: module`, `test: node --test`.
- Déploiement : `npx wrangler login`, `npx wrangler secret put ADMIN_TOKEN` (jeton long aléatoire,
  jamais dans le dépôt), `npx wrangler deploy`. URL par défaut dans
  `shell/src/main/relay-config.json` (`{ "url": "https://sassomar-relais.<sous-domaine>.workers.dev" }`,
  surchargeable en mettant à jour ce fichier puis en recompilant). Côté Console : `vendor/relais.json`
  `{ url, token }` (ignoré) ou Réglages (prioritaires).
- Le Worker route TOUTES les requêtes vers un seul Durable Object : `env.RELAY.idFromName('sassomar')`.
- État du DO : **durable** `secret:<code>` = SHA-256 hex du secret d'installation (jamais purgé, seul
  `/admin/reset` l'efface) ; `revoke:<machine>` (ou `revoke:*`) = liste JSON
  `{ id, lid, machine, issuedAt, key, ackedAt, ackedBy }` (tombstones jamais supprimés par un ack).
  **En mémoire** (perdus si le DO redémarre) : présence (TTL 10 min), enveloppes (TTL 60 s), acks
  d'activation (TTL 60 s). Une enveloppe perdue se renvoie depuis la Console.
- Limites : `/presence` 300/min par IP (`CF-Connecting-IP`) ; anti-rebond 1800 ms par code ; admin
  60/min ; corps JSON <= 4096 octets ; ordre <= 2000 caractères. Admin : `Authorization: Bearer
  <ADMIN_TOKEN>` (503 si `ADMIN_TOKEN` absent, 401 si faux). Poste : en-tête `X-Post-Secret`
  (hex 32-128) ; première présence = enregistrement durable ; toute autre valeur → 403.
- Routes :
  * `POST /presence` (poste) : `{ code, app, version, platform, interval }` (interval 5 ou 60).
    403 (secret invalide/inconnu/désaligné) : « poste non reconnu » **avec quand même**
    `revokes` = tous les ordres visant ce code **y compris déjà acquittés** + tous les `*` (un poste
    au secret désaligné applique sa révocation sans attendre `/admin/reset`). 200 :
    `{ ok:true, pending, revokes }` où `revokes` = ordres ciblant le code **non acquittés** + tous
    les `*` (champ `acked` = ack de CE code) ; 429 si trop fréquent (< 1,8 s) ou limite IP.
  * `GET /inbox?code=` (poste) : enveloppe en attente `{ deliveryId, key }`, **supprimée à la
    lecture** (livraison au plus une fois), expirée à 60 s (null sinon) ; le poste n'appelle
    `/inbox` que si `/presence` a répondu `pending:true`.
  * `POST /ack` (poste) : `{ code, deliveryId, lid, ok, message }` (ack d'activation, gardé 60 s)
    ou `{ code, kind:'revoke', id, ok:true }` (durable) : ordre ciblé → `ackedAt = now` ; ordre `*` →
    `ackedBy[code] = now` (jamais acquitté globalement) ; `ok:false` n'acquitte rien ; id inconnu →
    `{ ok:true }` sans effet.
  * `GET /admin/state` : `{ ok:true, posts[], revokes[] }` ; chaque poste = `{ code, app, version,
    platform, interval, ageMs (null si hors ligne), registered, pending, ack }` ; chaque ordre =
    `{ id, machine, lid, issuedAt, ackedAt, ackedBy }` (y compris acquittés).
  * `POST /admin/send` : `{ code, key, deliveryId }` ; 400 si format invalide ; **409** si le poste
    n'est pas en mode 5 s vu depuis < 15 s ; sinon dépose l'enveloppe (TTL 60 s).
  * `POST /admin/revoke` : `{ code, key }` ; `key` doit commencer par `SASSOR1.`, payload décodé
    (type revoke, v 1, lid, machine, issuedAt) et `order.machine === code` (code `*` accepté) ;
    ajout idempotent par `id = lid@machine` ; le relais NE vérifie PAS la signature (la vérification
    est côté poste).
  * `POST /admin/reset` : `{ code }` ; efface `secret:<code>` (et présence, enveloppe, ack en
    mémoire) ; **conserve** les ordres de révocation et remet `ackedAt` / `ackedBy[code]` à zéro
    pour ce code.
- Client Console (`src/main/relay.js`) : `status`, `configure`, `clearConfig`, `state`, `send`,
  `revoke`, `reset` ; fetch 10 s ; `verifyKeyForMachine(key, code)` avant tout `/admin/send`
  (signature SASSO1, non expirée, binding de ce code) ; 409 → message « Poste non joignable en
  direct (60 s ou trop ancien) — demandez au client d'ouvrir « Être assisté ». » ; `keygen:revoke`
  boucle les ordres et remonte `{ total, sent, relayError }`.
- Client coquille (`shell/src/main/relay.js`) : cadence `fast` 5 s (gate affiché OU session
  « Être assisté ») / `slow` 60 s (fenêtre app avec licence valide) / `off` ; URL lue dans
  `relay-config.json`, en exe embarqué la surcharge `SASSOMAR_RELAY_URL` est ignorée et http refusé ;
  désactivé si code ou secret invalide ; chaque `/presence` applique `body.revokes` **quel que soit
  le statut (y compris 403)** ; 403 → notice « Poste non reconnu par le relais : contactez le
  fabricant pour réinitialiser ce poste. » ; `pending` → `/inbox` ; `sendAck` = 1 tentative + reprises
  1 s / 3 s / 9 s.
- Coquille (`shell/src/main/index.js`) : menu applicatif `Aide → Être assisté (10 min)` (case à
  cocher, passe le relais en `fast` 10 min sans afficher le gate) ; `handleEnvelope` (active la clé,
  ack, puis `enterApp`) ; `handleRevokes` (boucle `processRevoke`, ack `{ code, kind:'revoke', id,
  ok:true }` dès que `res.ok` et `res.needsAck`, et si `activeRevoked` : ferme la fenêtre app,
  recrée/affiche le gate avec `licence:changed`) ; bandeau `relay:notice` dans le gate ;
  recontrôle licence toutes les 6 h ; `--activate="<clé>"` en ligne de commande.
- Tests : `relay/test/worker.test.mjs` (18 tests, sans réseau ni déploiement), `tests/relay-main.test.cjs`
  (15), `tests/shell-relay.test.cjs` (9), `tests/console-revoke.test.cjs` (2),
  `tests/shell-revoke.test.cjs` (4 : ordre reçu en 403 appliqué puis ack sans réapplication, liste
  `revoked` du miroir conservée sur activation/désactivation/migration, effacement du dossier de
  données qui n'efface pas le miroir, vérification de signature/type/lid/machine).

## 6. Usine et coquille
- `factory/build.cjs --input <dossier> --name <Nom> [--entry index.html] [--mark C] [--app-version]
  [--targets nsis,portable,apk] [--out] [--no-obfuscate] [--skip-package]`, sortie finale marquée
  par la ligne `== TERMINE : <dossier>` que la Console parse.
- Étape 1 `factory/protect.cjs` : terser puis javascript-obfuscator (controlFlowFlattening 0.4,
  stringArray base64 0.6, `renameGlobals:false`, `selfDefending:false`, cible navigateur) ;
  clean-css niveau 2 ; html-minifier (les `<script>` inline sont obfusqués d'abord). Les modules ES
  sont minifiés sans obfuscation. Les fichiers sous `vendor/` ou `*.min.js` sont copiés tels quels.
  Alerter sur toute référence `http(s)://` (le SaaS compilé doit rester 100 % hors-ligne).
  Écrire `payload/manifest.json` = `{ name, mark, dataDir, entry, version }` ; erreur si l'entrée manque.
- Étape 2 : copier `shell/src` (tel quel, donc `main/relay.js` et `main/relay-config.json` avec) dans
  un dossier de staging, retirer son `selftest.js`, réécrire le `package.json` (slug, productName,
  version, même version d'Electron), créer une jonction `node_modules`.
- Étape 3 Windows : electron-builder programmatically (asar, `npmRebuild:false`,
  `electronDist: node_modules/electron/dist`) -> `nsis` (raccourcis bureau/Démarrer,
  `allowElevation:false`, `perMachine:false`) et/ou `portable`, noms
  `<Nom>-Setup-<version>.exe` et `<Nom>-Portable-<version>.exe`.
- Étape 3 Android : sans Android Studio. Chaîne dans `tools/android` (JDK 17 Temurin, build-tools 34,
  platform 35, téléchargées par `factory/android/setup.cjs`) ; `aapt2` compile/link, `javac` + `d8`
  -> `classes.dex`, payload copié dans `assets/`, `MainActivity.java` = WebView + écran de blocage
  natif (`gate/`) + vérification Ed25519 en JS via `nacl-fast.min.js`, puis `zipalign` + `apksigner`
  avec le keystore du vendeur.
- `src/main/factory.js` de la Console lance `build.cjs` avec le **Node système** en processus enfant,
  relaie chaque ligne de sortie au rendu (`factory:progress`), puis `factory:done` avec code,
  artefacts (.exe/.apk listés dans le dossier de sortie) et la fin du journal.
- Coquille : fenêtre **gate** (code machine + collage de clé + bouton Activer + bandeau relais) puis
  fenêtre **app** qui charge `payload/<entry>`. Pont
  `window.sass = { licence:{status,activate}, app:{info,enter}, relay:{onNotice}, onLicenceChange }`.
  La coquille pousse aussi `window.__sassLicence = { valid, lid, plan, customer, expires, daysLeft,
  slots, used, remaining, trial, machines[] }` + événement `sass:licence` dans la fenêtre app.
  Recontrôle licence 6 h : si la licence tombe, le gate revient ; ordres de révocation traités à
  chaque battement. `--activate="<clé>"` en ligne de commande pour l'activation sans saisie.

## 7. Exigences d'interface
- Thème « papier » : fond crème, panneaux blancs, accents vert profond et or, coins arrondis 10-14 px,
  ombres discrètes, typographie système (aucune police en ligne).
- Densité : les formulaires tiennent sur la moitié de la page ; les listes sont des tableaux
  compacts ; jamais de modale bloquante pour une action simple.
- Toute saisie filtrée côté rendu est échappée ; aucune injection HTML depuis les données.
- Recherche instantanée : résultats sous le champ, max 8 lignes, libellé + téléphone, message
  explicite « Aucun client trouvé » / « Aucun client enregistré ».
- Pagination : 5 lignes par page (`PAGE_SIZE = 5`) pour « Licences émises » et les deux tableaux
  du Relais (Précédent / Page x / y / Suivant, masquée s'il n'y a qu'une page) ; la recherche
  instantanée ramène la page à 1.

## 8. Tests à écrire et à faire passer
- `npm run selftest` : 21 contrôles couvrant clé publique chargée, émission + signature, machine
  comptée, vérification, clé falsifiée rejetée, contenu modifié rejeté, format invalide rejeté,
  scellement d'une autre machine illisible, scellement local relisible, activation, relecture,
  identités affichées, machine reconnue « ici », clé expirée refusée, quota appliqué, création
  client, machine ajoutée une seule fois, journal écrit, CSV généré, suppression en cascade,
  désactivation nettoie. Bilan `== RESULTAT : N OK / M FAIL ==`, code de sortie 0 si tout passe.
- `npm run shell:selftest` : 12 contrôles de la coquille (identité, clé de démo trouvée dans le
  registre, gate affiché avec le code machine, activation, licence valide, payload chargé avec
  contenu interactif, localStorage, sandbox sans Node, désactivation nettoie).
- `npm run test:relay` : 48 tests `node --test` sans réseau (Worker 18 avec DO simulé en mémoire ;
  client Console 15 ; client coquille 9 ; registre 2 ; révocation distante 4 — ordre reçu en 403
  appliqué puis ack sans réapplication, `revoked` conservé par le miroir sur activation,
  désactivation et migration de l'ancien format, effacement du dossier de données sans effet sur le
  miroir, signature/type/lid/machine vérifiés).
- Vérification d'interface réelle : lancer `electron . --remote-debugging-port=9333` et piloter en
  CDP (`Runtime.evaluate`, `Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`) pour prouver les
  clics, la recherche instantanée, l'accordéon, l'édition d'appareil, l'émission, la pagination.
  Les données de test créées pendant la vérification sont supprimées après.
- Captures : script PowerShell de capture de la fenêtre du produit pour preuve visuelle.

## 9. Ordre d'exécution proposé
1. `.gitignore`, `package.json`, outillage (`tools/keys.cjs`, `tools/keygen-cli.cjs`).
2. `src/shared/` : license.js (SASSO1 + SASSOR1), machine.js, vendor.js + test CLI de signature/vérification.
3. `src/main/` : license-manager.js, store.js, ipc.js, index.js, selftest.js -> faire passer l'auto-test.
4. `src/renderer/` : portail licence, puis les onglets Clients -> Appareils -> Émission -> Usine ->
   Journal -> Licence -> Réglages -> Relais -> Tableau de bord (pagination + recherche).
5. `factory/protect.cjs` puis `factory/build.cjs` (`--skip-package` d'abord), `electron-builder`.
6. `shell/` : gate + chargement du payload + `selftest`, puis un payload de démonstration 100 %
   hors-ligne qui lit `window.sass.licence.status()`.
7. `relay/` : Worker + DO, tests ; puis clients `src/main/relay.js` + `shell/src/main/relay.js`,
   `relay-config.json`, ordres de révocation dans license-manager/vendor, `tests/*.test.cjs`.
8. `factory/android/` : setup de la chaîne puis build APK.
9. `electron-builder.client.yml` pour la Console elle-même (Setup + Portable dans `release/`).
10. Docs : README commercial, `STRUCTURE-PROJET.md`, ce prompt, `install-et-github.bat`
    (requirements + tests + nouveau dépôt GitHub).

## 10. Critères d'acceptation
- Une clé émise pour le code machine X fonctionne sur X, échoue sur Y avec un message français clair.
- Copier le dossier de données sur un autre PC ne débloque rien ; reculer l'horloge ne prolonge pas.
- Le quota de slots est bloquant à l'émission ; révoquer empêche toute nouvelle émission.
- Révoquer une licence dans la Console dépose un ordre `SASSOR1` par machine sur le relais ; le poste
  lié, à son prochain battement (même en 403), vérifie la signature, retire sa licence, revient au
  gate « Licence révoquée », renvoie l'ack une seule fois (sans réappliquer un ordre déjà appliqué)
  et l'ordre reste conservé côté relais (tombstone).
- Effacer le dossier de données, ou restaurer une ancienne licence, ne fait pas revenir une licence
  révoquée si le miroir `%APPDATA%` subsiste.
- Activation à distance : un poste en mode direct (gate ouvert ou « Être assisté ») reçoit la clé au
  battement suivant (<= 5 s) et l'active ; un poste en mode 60 s renvoie 409 avec un message explicite.
- `--selftest` laisse la licence réelle et le registre vendeur intacts (à prouver).
- Un dossier HTML/JS/CSS quelconque devient un `Setup.exe`, un `Portable.exe` et un `APK` qui
  demandent la licence avant d'afficher l'application, avec le nom et le logo demandés.
- `npm install` puis `npm start` sur un poste neuf suffit à ouvrir la Console ; sans relais
  configuré, la Console et les activations manuelles fonctionnent.

Écris un code sobre, sans dépendance inutile, sans commentaire superflu, sans abstraction
prématurée. Signale honnêtement les limites (absence de TPM, pas de signature de code, révocation
distante conditionnée à un contact réseau du poste) au lieu de sur-promettre. Termine par la liste
des commandes à lancer pour vérifier.
```

---

## Points de vigilance lors de la recréation

| Risque | Garde-fou |
|---|---|
| L'auto-test efface la licence du poste | variables d'environnement `SASSOMAR_LICENCE_DIR` / `SASSOMAR_VENDOR_DIR` + dossier temporaire + `Store.close()` avant suppression |
| Obfuscation d'un module ES qui casse l'app | détecter `import`/`export` et ne pas obfusquer ces fichiers |
| Payload qui charge une police/CDN | avertissement explicite à la compilation, le client final est hors-ligne |
| Deux builds en parallèle sur la même sortie | verrou : une compilation à la fois dans `factory.js` |
| `EPERM`/`EBUSY` sur `win-unpacked` | fermer les Electron ouverts, builder dans un dossier de sortie vierge |
| Publication de la clé privée ou du jeton relais sur GitHub | `.gitignore` (`vendor/`, `.wrangler/`) + contrôles avant commit/push (voir `install-et-github.bat`) |
| Jeton `ADMIN_TOKEN` écrit dans le dépôt | uniquement `npx wrangler secret put ADMIN_TOKEN`, `vendor/relais.json` ou réglages Console ; `shell/src/main/relay-config.json` = URL seule |
| Relais qui forge ou altère une licence/ordre | aucune clé privée côté relais ; le poste vérifie `verifyKey`/`verifyOrder` avant toute action ; la confiance vient de la signature |
| Poste réinstallé bloqué en 403 | `POST /admin/reset` (bouton « Réinitialiser le secret ») : efface le secret, conserve les ordres et les remet en attente |
| Révocation perdue au redémarrage du DO | ordres stockés en `ctx.storage` (`revoke:<machine>`, `revoke:*`), jamais supprimés par un ack |
| Miroir écrasé par une activation | toute écriture du miroir (activation, désactivation, migration) relit et conserve la liste `revoked` |
| Restaurer une licence révoquée depuis une sauvegarde | `load()`/`activate()` consultent `revoked.dat` + les tags du miroir et retirent la licence |

