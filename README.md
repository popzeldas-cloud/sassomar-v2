# SassOmar Console — application Windows sous licence

Application de bureau (Electron) livrée en **deux formats** et protégée contre l'usage multiple :

| Livrable | Fichier | Usage |
|---|---|---|
| Installateur | `dist/SassOmar-Setup-1.0.0.exe` | Double-clic, raccourci Bureau + Démarrer, désinstallation propre |
| Portable | `dist/SassOmar-Portable-1.0.0.exe` | Un seul fichier à copier n'importe où, sans installation ni droits admin |

Dans les deux cas **la licence est attachée au PC** : copier le fichier `.exe` ou le dossier de
données sur une autre machine ne donne pas accès à l'application.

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
⚠️ L'onglet **Émission** n'existe que quand la Console tourne depuis les sources (`npm start`)
sur le PC qui possède `vendor/vendor-keys.json` ; l'exe compilé l'exclut volontairement.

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

## 3. Le client : installer et activer

1. Il reçoit le `Setup…exe` (ou le `Portable…exe`) — par clé USB, WhatsApp, WeTransfer.
2. Double-clic → l'application s'ouvre sur l'**écran d'activation**.
3. Il copie son **code machine** et te l'envoie.
4. Il colle la clé reçue, clique **Activer la licence**. Une seule fois.
5. Après ça, l'application démarre directement sur la console.

Aucune connexion Internet n'est nécessaire à cette étape.

**Activation sans saisie (poste technique, déploiement en série).** La même vérification
s'applique, seulement déclenchée en ligne de commande :

```
"SassOmar.exe" --activate="SASSO1.xxxxx.xxxxx"
```

Le résultat est écrit dans le journal de l'application et la console s'ouvre normalement.

## 4. Ce qui est protégé, et comment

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
| `%ProgramData%\SassOmar\` (installé) ou `<dossier du .exe>\SassOmar-Data\` (portable) | `licence.dat` scellé, `state.json`, `sassomar.db` (clients, appareils, journal) |
| `%APPDATA%\SassOmarTwin\marker` | marqueur anti-copie |
| `vendor\` (ton PC uniquement) | clés fabricant + historique des émissions |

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
