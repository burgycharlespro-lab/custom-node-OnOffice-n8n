# Nœud n8n personnalisé pour l'API onOffice

> [!NOTE]
> **Travail réalisé pendant un stage chez ADEN Immo (Berlin, 2026)**, une agence immobilière qui automatise une grande partie de ses processus avec n8n et utilise le logiciel immobilier onOffice.
> Ce dépôt contient le nœud et sa documentation. Il ne contient aucune donnée, aucun identifiant ni aucun workflow de l'entreprise.

Ce nœud n8n appelle l'API onOffice en signant chaque requête (HMAC v2) avec un jeton et un secret rangés dans un **credential chiffré de n8n**. Ces valeurs ne sont jamais visibles dans un workflow ni dans une exécution.

## Le problème

Pour chaque action, l'API onOffice exige une signature :

```
hmac = base64( HMAC-SHA256( secret, horodatage + jeton + type_de_ressource + action ) )
```

**Le jeton fait partie du texte à signer.** Avec les seuls nœuds standard de n8n, on est coincé :
- un nœud Code ou une expression **ne peut pas lire un credential** ;
- le texte à signer doit donc être construit dans les données du workflow, par exemple un nœud Code qui le prépare, puis un nœud Crypto qui le signe ;
- le jeton finit écrit en clair dans un nœud, puis recopié dans les données de **chaque exécution**, y compris dans les journaux d'erreur.

Toute personne qui peut ouvrir le workflow ou l'historique des exécutions peut alors lire le jeton.

**Les contournements habituels ne règlent rien :**
- le mettre dans une variable d'environnement du serveur : tout workflow de l'instance peut la lire ;
- passer par un coffre de secrets externe : c'est une fonction des éditions payantes de n8n.

## La solution

- Le jeton et le secret vivent dans un credential **« onOffice API (signé) »**, chiffré par n8n.
- Le nœud **« onOffice : appel signé »** lit ce credential, calcule la signature et envoie la requête lui-même. Le jeton ne passe jamais dans les données du workflow.
- Le credential n'a **pas** de bloc `authenticate` : aucun autre nœud, comme HTTP Request, ne peut s'en servir pour envoyer le jeton ailleurs.
- Le nœud accepte **n'importe quelle action** de l'API (`read`, `get`, `create`, `modify`…). On lui donne une liste d'actions, au format de la documentation onOffice.
- Les messages d'erreur sont nettoyés : le jeton et le secret y sont remplacés par `***`.

```mermaid
flowchart LR
    A["Nœud Code<br/>{ actions: [...] }"] --> B["onOffice : appel signé"]
    K[("Credential chiffré<br/>jeton + secret")] -. lu seulement par le nœud .-> B
    B -- "requête signée" --> C["API onOffice"]
    C --> B
    B --> D["{ status, results }<br/>sans jeton"]
```

## Pourquoi pas le nœud communautaire existant

Comparaison faite avec la version 0.3.3 du paquet npm `n8n-nodes-onoffice`, à partir de son code publié.

| | `n8n-nodes-onoffice` | Ce nœud |
|---|---|---|
| Actions possibles | une liste fixe d'opérations (11 ressources) | toute action de l'API |
| Plusieurs actions en un appel | non | oui, par paquets de 10 (4 en parallèle) |
| Pagination | seulement dans certaines opérations | sur toute lecture (`paginate: { pageSize, maxOffset }`) |
| Jeton | credential chiffré | credential chiffré |
| Où se fait la signature | dans le credential (bloc `authenticate`) | dans le nœud |
| Réutilisation du credential par un autre nœud | possible en principe, y compris vers une autre adresse (non testé) | impossible |
| Heure de signature | horloge du serveur n8n | heure lue chez onOffice, recalculée à chaque envoi |
| Déclencheur sur les événements onOffice | oui | non |
| Code | paquet tiers mis à jour par npm | 344 lignes en 3 fichiers, relisibles et testées |

**En résumé :** le nœud communautaire est plus confortable pour les opérations courantes. Celui-ci donne accès à toute l'API avec un seul format d'entrée, et son credential ne peut servir qu'à lui.

## Utilisation

Un nœud Code prépare les actions :

```js
const READ = 'urn:onoffice-de-ns:smart:2.5:smartml:action:read';
return [{ json: { actions: [
  { actionid: READ, resourcetype: 'estate', identifier: 'biens',
    paginate: { pageSize: 500, maxOffset: 5000 },   // facultatif : lit toutes les pages
    parameters: { data: ['Id', 'objektnr_extern'] } },
] } }];
```

Le nœud « onOffice : appel signé » répond `{ status, results }`, où `results[i]` est la réponse à la i-ème action. Une erreur onOffice, par exemple une ressource inconnue, ne fait pas planter le nœud : elle arrive dans `results[i].status`.

## Résultats mesurés

- **13 tests automatiques**, sans appel réseau ni vraie clé :
  - signature identique à un calcul de référence fait en Python (`hmac`) ;
  - découpage en paquets et ordre des réponses ;
  - pagination ;
  - erreurs ;
  - absence du jeton dans la sortie ;
  - chargement du nœud tel que n8n 2.48 le fait.
- **Sur une instance réelle** (n8n 2.48.8, 08/12/2026), en lecture seule, **8 contrôles sur 8 réussis** :
  - lecture simple ;
  - 23 actions en un appel, réponses dans l'ordre ;
  - pagination de 2 000 enregistrements sans doublon ;
  - `get` sur la liste des champs et sur des photos ;
  - mélange d'actions simples et paginées ;
  - erreur onOffice remontée sans planter ;
  - aucun champ `token`, `secret` ou `hmac` dans la sortie.

## Limites connues

- Les actions d'écriture (`create`, `modify`) n'ont pas été testées sur l'instance réelle.
- Quelqu'un qui peut modifier un workflow utilisant le credential peut toujours *faire des appels* à onOffice. Il ne peut plus *lire* le jeton.
- Pas de formulaire par opération : il faut connaître le format des actions onOffice.
- Installation par copie de fichiers sur le serveur, pas depuis l'interface de n8n.

## Ce que j'ai apporté / ce que l'agent a fait

Ce projet a été mené avec un agent IA (Claude Code).

**Ce que j'ai apporté :**
- **Le besoin et l'arbitrage** : garder toutes les possibilités de l'API tout en protégeant le jeton. Entre plusieurs options, j'ai choisi d'écrire notre propre nœud plutôt que de réinstaller le nœud communautaire.
- **La main sur la production** : sur le serveur, j'ai tapé moi-même chaque commande d'installation, une à la fois, après l'explication de l'agent.
- **Les secrets** : j'ai fait régénérer le jeton par la personne qui administre le logiciel, puis je l'ai saisi moi-même dans n8n. L'agent ne l'a jamais vu.
- **Ce qui sort de l'entreprise** : j'ai demandé que la documentation ne contienne aucune information interne avant tout partage.

**Ce que l'agent a fait :** le code, les tests, la comparaison avec le nœud communautaire, les guides d'installation, et les workflows de test sur l'instance réelle.

## Installation

Le guide pas à pas, tiré d'une installation réelle (n8n 2.48.8 sous Docker), est dans [docs/installation.md](docs/installation.md). Il existe aussi en anglais : [docs/installation.en.md](docs/installation.en.md).

```bash
npm ci
npm test        # compile dans dist/ et lance les 13 tests
```

## Contenu

| Fichier | Rôle |
|---|---|
| `src/credentials/OnOfficeSigneApi.credentials.ts` | credential « onOffice API (signé) » : jeton + secret, champs masqués |
| `src/nodes/OnOfficeAppelSigne/OnOfficeAppelSigne.node.ts` | nœud « onOffice : appel signé » |
| `src/lib/onoffice.ts` | signature, heure, paquets, pagination, indépendante de n8n |
| `test/` | tests de la logique et du chargement par n8n |
| `docs/` | installation sur un serveur n8n sous Docker (FR, EN) |
