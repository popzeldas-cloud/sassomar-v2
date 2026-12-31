# Relais SassOmar (Cloudflare Workers + Durable Object)

Transport de présence et de clés SASSO1 déjà signées. **Aucune clé privée ici** : même
compromis, le relais ne peut pas fabriquer de licence (le poste vérifie la signature).

## Déploiement

```bash
cd relay
npx wrangler login                      # une seule fois, ouvre le navigateur
npx wrangler secret put ADMIN_TOKEN     # colle un jeton long et aléatoire (32+ caractères)
npx wrangler deploy                     # affiche l'URL https://sassomar-relais.<sous-domaine>.workers.dev
```

Une fois déployé, **aucune configuration par utilisateur** : chaque Console qui embarque ce relais
génère sa propre identité (`tenant` + jeton admin) au 1er lancement et s'inscrit seule sur son
espace (`POST /t/<tenant>/admin/enroll`). Les espaces sont isolés (un Durable Object chacun).

- URL publique : `shell/src/main/relay-config.json` (recopiée par l'Usine dans chaque exe compilé ;
  l'Usine y ajoute le `tenant` de la Console qui compile). Pour changer de compte Cloudflare,
  modifier ce fichier puis recompiler.
- Ancien mode global (clients compilés avant les espaces personnels) : les routes sans préfixe
  `/t/<tenant>` restent servies par le DO `sassomar` avec `ADMIN_TOKEN`. Sur le PC du fabricant,
  `vendor/relais.json` (jamais commité) ou **Réglages → Relais d'activation à distance**
  (URL + jeton, prioritaires sur l'identité personnelle, jeton jamais réaffiché).

## Routes

Toutes les routes ci-dessous existent aussi préfixées par `/t/<tenant>` (espace personnel d'une
Console, DO dédié, jeton admin propre inscrit par `/admin/enroll`).

| Route | Auth | Rôle |
|---|---|---|
| `POST /presence` | `X-Post-Secret` | battement 5 s ou 60 s ; réponse `{ ok, pending, revokes }` (même en 403 : ordres signés visant le code, y compris acquittés) |
| `GET /inbox?code=` | `X-Post-Secret` | récupère l'enveloppe en attente (livraison au plus une fois) |
| `POST /ack` | `X-Post-Secret` | résultat d'activation (gardé 60 s) ou `{ kind: 'revoke', id, ok }` (durable) |
| `GET /admin/state` | `Authorization: Bearer` | liste des postes, âge, mode, en attente, ack + ordres de révocation |
| `POST /admin/send` | `Authorization: Bearer` | dépose `{ code, key, deliveryId }` (409 si poste en 60 s ou trop ancien) |
| `POST /admin/revoke` | `Authorization: Bearer` | dépose `{ code, key }` : ordre `SASSOR1.` signé par la Console, conservé jusqu'à l'ack puis en tombstone |
| `POST /admin/reset` | `Authorization: Bearer` | efface le secret enregistré d'un poste réinstallé ; conserve les ordres et les remet en attente |
| `POST /admin/enroll` | `{ token }` (tenant seulement) | inscrit l'empreinte du jeton admin de l'espace ; idempotent (200 si même jeton, 409 si déjà inscrit avec un autre) |

## Mémoire du Durable Object

- **Durable** (`storage`, clé `admin:hash`, espaces locataires) : SHA-256 du jeton admin inscrit
  par `/admin/enroll`. Le DO global lit toujours `env.ADMIN_TOKEN`.
- **Durable** (`storage`, clé `secret:<code>`) : SHA-256 du secret d'installation. Jamais purgé ;
  seul `/admin/reset` l'efface.
- **Durable** (`storage`, clé `revoke:<machine>` ou `revoke:*`) : ordres de révocation signés.
  Jamais supprimés par un ack (tombstones) ; un ordre `*` n'est jamais acquitté globalement, seul
  `ackedBy[code]` est renseigné. `/admin/reset` remet `ackedAt`/`ackedBy[code]` à zéro pour ce code.
- **En mémoire** (perdus si le DO redémarre) : présence, enveloppes (TTL 60 s), acks d'activation (TTL 60 s).
  Une enveloppe perdue se renvoie depuis la Console.

## Tests automatiques (sans réseau ni déploiement)

Depuis la racine du dépôt :

```bash
npm run test:relay
```

Couvre le Worker (`relay/test/worker.test.mjs` : secret durable, anti-rebond, limites, enveloppe
livrée une fois puis expirée à 60 s, ack 60 s, reset, redémarrage du DO), le module Console
(`tests/relay-main.test.cjs` : jeton, coupure réseau, clé d'une autre machine, clé expirée) et le
client de la coquille (`tests/shell-relay.test.cjs` : cadences 5 s / 60 s, `/inbox` seulement si
`pending`, reprise d'ack, surcharge d'URL ignorée en exe).

## Test rapide sur le relais déployé

```bash
curl -s -X POST https://sassomar-relais.<sous-domaine>.workers.dev/presence \
  -H "content-type: application/json" -H "X-Post-Secret: <secret-hex>" \
  -d '{"code":"ABCD-EFGH-IJKL-MNOP","app":"Facturo","version":"1.0.0","platform":"win32","interval":5}'
curl -s https://sassomar-relais.<sous-domaine>.workers.dev/admin/state -H "Authorization: Bearer <ADMIN_TOKEN>"
```
