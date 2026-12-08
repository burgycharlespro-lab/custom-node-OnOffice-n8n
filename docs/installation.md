# Installation du nœud sur un serveur n8n (Docker)

[English version](installation.en.md)

Ce guide reprend une installation réellement faite le 08/12/2026 : n8n 2.48.8 dans Docker, avec un fichier `docker-compose.yml`. Les commandes se tapent une à une, et chacune se vérifie avant de passer à la suivante.

## Ce qu'il faut avant de commencer

- Sur le poste : Node.js 24 et une copie de ce dépôt.
- Un accès SSH au serveur, par clé.
- Le jeton et le secret de l'utilisateur API onOffice. Ils seront saisis dans n8n, jamais dans un fichier.
- Un créneau d'environ une minute pour redémarrer n8n. Pendant ce temps, les webhooks ne répondent pas.

## 1. Construire le nœud sur le poste

```powershell
cd <chemin>\custom-node-OnOffice-n8n
npm ci
npm test
```

`npm test` compile le code dans `dist/` et lance les tests : le résultat attendu est `pass 13`, `fail 0`.

Le dossier `dist/` contient 3 fichiers :
- `credentials/OnOfficeSigneApi.credentials.js` ;
- `lib/onoffice.js` ;
- `nodes/OnOfficeAppelSigne/OnOfficeAppelSigne.node.js`.

## 2. Vérifier la configuration Docker (sur le serveur)

```bash
grep -n -A4 -E "^\s*(image|container_name|volumes):" <chemin>/docker-compose.yml
```

Cette commande n'affiche que quelques lignes du fichier, qui peut contenir des secrets. Il faut y trouver, sous le service n8n, une ligne du type `n8n_data:/home/node/.n8n`.

**Pourquoi :** un conteneur Docker est recréé à chaque mise à jour, et seuls les volumes survivent. Si `/home/node/.n8n` n'est pas un volume, le nœud disparaîtra à la prochaine mise à jour.

## 3. Trouver le nom du conteneur

```bash
docker compose -f <chemin>/docker-compose.yml ps n8n --format "{{.Name}}"
```

Avec Docker Compose, le nom est souvent de la forme `<projet>-n8n-1`. Dans la suite, on le note `<conteneur>`.

## 4. Vérifier où n8n cherche les nœuds personnels

```bash
docker exec <conteneur> sh -c 'echo "N8N_CUSTOM_EXTENSIONS=$N8N_CUSTOM_EXTENSIONS"; ls -la /home/node/.n8n/custom'
```

- Si la variable est **vide**, n8n cherche dans `/home/node/.n8n/custom`, le dossier par défaut.
- Si elle contient un autre chemin, remplacer `/home/node/.n8n/custom` par ce chemin dans toutes les étapes suivantes.
- « No such file or directory » est normal lors d'une première installation.

## 5. Envoyer `dist/` sur le serveur (depuis le poste)

```powershell
scp -r "<chemin>\custom-node-OnOffice-n8n\dist" root@<serveur>:/tmp/n8n-node-onoffice
```

Le résultat attendu : 3 lignes, une par fichier, chacune à 100 %.

## 6. Installer dans le conteneur (sur le serveur)

```bash
docker exec <conteneur> mkdir -p /home/node/.n8n/custom
```

```bash
docker cp /tmp/n8n-node-onoffice <conteneur>:/home/node/.n8n/custom/n8n-node-onoffice
```

```bash
docker exec -u root <conteneur> sh -c 'chown -R node:node /home/node/.n8n/custom && ls -lR /home/node/.n8n/custom'
```

- La première commande crée le dossier `custom` ;
- la deuxième copie le nœud dans son propre sous-dossier ;
- la troisième donne les fichiers à l'utilisateur `node`, celui qui fait tourner n8n (`docker cp` les dépose au nom de `root`), puis les affiche.

Le résultat attendu : 3 fichiers `.js` au nom de `node node`, avec les mêmes tailles que sur le poste.

## 7. Redémarrer n8n

```bash
docker compose -f <chemin>/docker-compose.yml restart n8n
```

Seul le service n8n redémarre : les autres services du même fichier restent allumés. Les workflows, les credentials et l'historique sont conservés, puisqu'ils sont dans le volume.

L'affichage peut rester figé sur « Restarting » : c'est sans conséquence. Pendant quelques secondes, n8n répond 502, le temps de démarrer.

## 8. Vérifier le chargement

```bash
docker logs --since 10m <conteneur> 2>&1 | grep -iE "custom|onoffice|skipping|error|warn|ready|accessible"
```

- Bon signe : « Editor is now accessible via… », et aucune ligne « Skipping custom node ».
- Mauvais signe : « Skipping custom node … failed to load ». n8n tourne alors sans le nœud. Lire le message d'erreur qui suit cette ligne.

## 9. Créer le credential et tester (dans l'éditeur n8n)

1. Ajouter le nœud **« onOffice : appel signé »** dans un workflow de test.
2. Dans **Credential to connect with**, choisir **Create new credential**. Le type s'appelle **« onOffice API (signé) »** (nom technique `onOfficeSigneApi`).
3. Remplir **Jeton API (token)** et **Secret API** depuis le gestionnaire de mots de passe, puis enregistrer.
4. Lancer une lecture simple, par exemple 5 biens avec les champs `Id` et `objektnr_extern`. Le résultat attendu : `status.errorcode` à 0, et aucun champ `token`, `secret` ou `hmac` dans la sortie.

## Mettre à jour le nœud

1. Sur le poste : `npm ci && npm test`.
2. Refaire les étapes 5, 6 et 7. La commande `docker cp` remplace les fichiers existants.
3. Refaire l'étape 8, puis un appel de test.

## Après une mise à jour de n8n

Le nœud reste en place, puisqu'il est dans le volume. Relancer tout de même l'étape 8 et un appel de test : n8n peut changer sa façon de charger les nœuds personnels d'une version à l'autre.

## Retirer le nœud

```bash
docker exec <conteneur> rm -rf /home/node/.n8n/custom/n8n-node-onoffice
```

Redémarrer ensuite n8n (étape 7). Les workflows qui utilisaient le nœud afficheront « nœud inconnu ». Supprimer aussi le credential dans n8n.
