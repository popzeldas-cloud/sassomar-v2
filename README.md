# SassOmar Console — poste administrateur (accès libre)

La Console admin est l'application de bureau (Electron) du vendeur. Elle est livrée en **deux
formats** et fonctionne en **accès libre** : toute personne qui possède l'exe dispose de toutes
les fonctions (Clients, Appareils, Relais, Usine, **Émission**, Journal, Réglages), sur n'importe
quel PC, sans clé ni activation.

| Livrable | Fichier | Usage |
|---|---|---|
| Installateur | `release/SassOmar-Setup-1.0.0.exe` | Double-clic, raccourci Bureau + Démarrer, désinstallation propre |
| Portable | `release/SassOmar-Portable-1.0.0.exe` | Un seul fichier à copier n'importe où, sans installation ni droits admin |

La protection par licence par PC s'applique aux **SaaS clients compilés par l'Usine** (coquille
`shell/`), pas à la Console elle-même.

---

## 1. Chaque clone génère sa clé (à faire une fois par PC)

Le dépôt est partagé, mais **chaque clone a sa propre chaîne de licence** : chaque PC
(toi, Omar…) génère sa paire de clés, compile ses exe et émet ses clés. Une clé `SASSO1…`
émise sur un PC ne fonctionne que sur les exe compilés depuis ce même clone.

```bash
cd "D:\SassOmar locale"
npm install
npm run keys:init        # cree la cle Ed25519 de CE clone (une seule fois)
```

`keys:init` écrit :

- `vendor/vendor-keys.json` → **ta clé privée**. Ne l'envoie jamais, ne la mets dans aucun zip
  client, sauvegarde-la sur une clé USB ou un disque chiffré.
- `src/shared/vendor-public.json` → la clé publique de CE clone, intégrée dans l'application
  (copie identique dans `shell/src/shared/` pour les SaaS compilés).

Ces identités locales ne sont **pas suivies par git** (`.gitignore`) :
`src/shared/vendor-public.json`, `shell/src/shared/vendor-public.json` et
`shell/src/main/relay-config.json` (URL du relais recopiée dans chaque exe compilé : écrire
`{ "url": "https://..." }` sur chaque clone, ou laisser le fichier absent pour utiliser
l'URL par défaut). `git pull` ne remplace donc jamais la clé d'un PC par celle d'un autre.

⚠️ Si tu perds `vendor-keys.json`, tu ne peux plus émettre de clés pour les versions déjà livrées.
⚠️ Si tu régénères la clé (`--force`), toutes les clés précédemment livrées par CE clone deviennent invalides.
⚠️ `npm run dist` exige `vendor/vendor-keys.json` (lancer `keys:init` avant) : la clé privée est
**scellée dans l'exe compilé** (`resources/vendor-keys.json`) pour que l'onglet **Émission**
fonctionne dans la Console exe. Conséquence : toute personne qui possède cet exe peut émettre
des clés SASSO1 valables pour les SaaS compilés depuis ce clone.
⚠️ Dans l'exe, le registre vendeur vit dans `%ProgramData%\SassOmarVendor\` (clé copiée au
1er lancement + `licences.json`) ; `npm start` utilise le dossier `vendor/` du dépôt.
⚠️ Relais : chaque Console a son **espace personnel** sur le relais partagé. Au 1er lancement,
la Console génère une identité (`relais.json` : `tenant` + jeton admin) dans
`%ProgramData%\SassOmarVendor\` — rien à configurer, aucun compte Cloudflare. L'espace
s'inscrit tout seul au 1er appel ; ses postes, clés en attente et révocations sont isolés
des autres Consoles. Les applications compilées par cette Console reçoivent son `tenant`
(`SASSOMAR_RELAY_TENANT` → `relay-config.json`) et parlent au même espace. Un fichier
`relais.json` existant (ex. `vendor/relais.json` en dev) est conservé et reçoit son tenant.
**Réglages → Relais** reste disponible pour pointer vers un autre relais (prioritaire).

## 2. Émettre une licence pour un client

Dans la **Console SassOmar**, onglet **Émission** (recommandé) :

1. Enregistrer le client (onglet **Clients**) et sa machine (onglet **Appareils**).
2. Dans **Émission** : choisir le **client**, choisir sa **machine** (le code machine se
   remplit tout seul), la formule (Standard 1 machine, Pro 2, Business 3, Entreprise 4),
   la durée en mois (0 = illimitée) → **Créer et attacher la machine**.
3. La clé `SASSO1…` est générée : **Copier la clé** ou **Enregistrer (.txt)**, puis l'envoyer
   au client (WhatsApp, e-mail).
4. **Révoquer** annule la licence dans le registre (elle ne peut plus être ré-émise ni
   rattachée) ; **✕** retire une ligne créée par erreur.

Tout est local : pas de serveur, la clé est signée sur le PC du fabricant.

Ligne de commande, équivalent :

```bash
node tools/keygen-cli.cjs new --name "Boulangerie Nour" --phone +213661000011 --plan Pro --months 12
node tools/keygen-cli.cjs bind SO-XXXX-XXXX-XXXX PH7U-84M2-PS4H-VXGH --label "PC comptoir"
node tools/keygen-cli.cjs list
node tools/keygen-cli.cjs unbind SO-XXXX-XXXX-XXXX PH7U-84M2-PS4H-VXGH   # libere une place
node tools/keygen-cli.cjs slots  SO-XXXX-XXXX-XXXX 3                     # augmente les places
node tools/keygen-cli.cjs trial  --days 7 --name "Demo"                  # cle d'evaluation
node tools/keygen-cli.cjs revoke SO-XXXX-XXXX-XXXX                       # marque revoquee
```

Un poste **ne peut pas** prendre deux places : le quota est bloquant côté émetteur, et chaque
clé est signée (impossible d'ajouter une machine soi-même).

## 3. Le client : activer un SaaS compilé par l'Usine

La Console admin ne demande aucune activation. L'écran d'activation concerne les **SaaS clients
compilés par l'Usine** (coquille `shell/` + clé publique du clone) :

1. Le client reçoit l'exe du SaaS compilé depuis ton clone.
2. Double-clic → l'application s'ouvre sur l'**écran d'activation**.
3. Il copie son **code machine** et te l'envoie.
4. Tu lui renvoies une clé `SASSO1…` émise depuis ta Console (onglet Émission), liée à ce code.
5. Il colle la clé reçue, clique **Activer la licence**. Une seule fois.
6. Après ça, l'application démarre directement sur le SaaS.

Aucune connexion Internet n'est nécessaire à cette étape.

**Activation sans saisie (poste technique, déploiement en série).** La même vérification
s'applique, seulement déclenchée en ligne de commande :

```
"MonSaaS.exe" --activate="SASSO1.xxxxx.xxxxx"
```

Le résultat est écrit dans le journal de l'application et le SaaS s'ouvre normalement.

## 4. Ce qui est protégé, et comment (SaaS clients)

| Menace | Réponse |
|---|---|
| Clé inventée / modifiée | Signature **Ed25519** vérifiée à chaque démarrage avec la clé publique du fabricant |
| Clé légitime utilisée sur 5 PC | La clé contient la **liste des machines** ; une machine absente = refus |
| Copier le fichier de licence sur un autre PC | Fichier `licence.dat` chiffré **AES-256-GCM** avec une clé dérivée du PC (MachineGuid + UUID BIOS) → illisible ailleurs |
| Copier tout le dossier `SassOmar-Data` | Même cause : le scellement ne suit pas la copie |
| Reculer l'horloge pour gagner du temps | Horloge monotone : la date du dernier démarrage sert de plancher |
| Deux fenêtres en même temps | Instance unique (`requestSingleInstanceLock`) |
| Client qui revend/clone | Marqueur miroir dans `%APPDATA%` + `nonce` de licence : une réémission invalide l'ancienne clé |
| Re-contrôle pendant l'utilisation | Contrôle local refait toutes les 6 heures (licence, PC, date, état) |

**Honnête sur les limites.** Il n'y a pas de puce TPM sur ce type de poste et l'application
n'est pas chiffrée contre l'analyse : un utilisateur très compétent qui lit le paquet
`app.asar` et débogue le processus peut contourner la vérification. Le niveau actuel est
« difficile pour un utilisateur normal, impossible sans outil de rétro-ingénierie ». Pour du
durcissement réel : signature de code (certificat ~ 100-400 €/an, enlève aussi l'alerte
SmartScreen), obfuscation `bytenode`, ou agent matériel lié à la TPM 2.0.

## 5. Où sont les données

| Emplacement | Contenu |
|---|---|
| `%ProgramData%\SassOmar\` (installé) ou `<dossier du .exe>\SassOmar-Data\` (portable) | `sassomar.db` (clients, appareils, journal de la Console) ; côté SaaS client : `licence.dat` scellé, `state.json` |
| `%ProgramData%\SassOmarVendor\` (Console exe) | `vendor-keys.json` copié depuis l'exe au 1er lancement + `licences.json` (registre vendeur / Émission) |
| `%APPDATA%\SassOmarTwin\marker` | marqueur anti-copie (SaaS client) |
| `vendor\` (dépôt, npm start / CLI) | clés fabricant + historique des émissions en développement |

Les clients de l'application (son fichier à lui) ne sortent jamais de son PC.

## 6. Reconstruire après une modification

```bash
npm run selftest         # 21 controles de la chaine de licence (Console)
npm run shell:selftest   # 12 controles de la coquille client
npm run dist             # icones + Setup.exe + Portable.exe dans release/
npm run android:setup    # (optionnel) chaine Android pour la cible APK de l Usine
```

Sorties attendues : `release/SassOmar-Setup-1.0.0.exe` (~97 Mo) et
`release/SassOmar-Portable-1.0.0.exe` (~90 Mo).

**Si le build échoue** avec `EPERM … win-unpacked` ou `EBUSY … default_app.asar` : ce sont les
poignées laissées par une application Electron encore fermée récemment (ou par l'antivirus).
Ferme toutes les fenêtres SassOmar, puis reconstruis dans un dossier vierge :

```bash
npx electron-builder --config electron-builder.client.yml -c.directories.output=release2
```

Ne lance jamais deux builds en parallèle sur le même dossier de sortie.

## 7. Dépannage

| Symptôme | Cause probable | Solution |
|---|---|---|
| « Cette machine ne fait pas partie de la licence » | code machine mal recopié | redemander le code affiché à l'écran |
| « Licence appartenant à un autre PC » | dossier copié | réémettre pour la nouvelle machine |
| « Windows a été réinstallé » | nouveau `MachineGuid` | réémettre (place gratuite, pas de nouveau client) |
| « Le matériel de ce PC a trop changé » | ≥ 3 composants changés | `unbind` puis `bind` du nouveau code |
| Écran noir au démarrage | antivirus | ajouter une exception au dossier |
| Alerte SmartScreen | application non signée | « Informations complémentaires → Exécuter » |
