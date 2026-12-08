# Installing the node on an n8n server (Docker)

[Version française](installation.md)

This guide follows an installation actually done on 08/12/2026: n8n 2.48.8 running in Docker, with a `docker-compose.yml` file. Run the commands one at a time, and check each result before moving on.

## Before you start

- On your computer: Node.js 24 and a copy of this repository.
- SSH access to the server, with a key.
- The onOffice API user's token and secret. They are entered in n8n, never in a file.
- A slot of about one minute to restart n8n. Webhooks do not answer during that time.

## 1. Build the node on your computer

```powershell
cd <path>\custom-node-OnOffice-n8n
npm ci
npm test
```

`npm test` compiles the code into `dist/` and runs the tests. Expected result: `pass 13`, `fail 0`.

The `dist/` folder contains 3 files:
- `credentials/OnOfficeSigneApi.credentials.js`;
- `lib/onoffice.js`;
- `nodes/OnOfficeAppelSigne/OnOfficeAppelSigne.node.js`.

## 2. Check the Docker configuration (on the server)

```bash
grep -n -A4 -E "^\s*(image|container_name|volumes):" <path>/docker-compose.yml
```

This command shows only a few lines of the file, which may contain secrets. Under the n8n service, look for a line like `n8n_data:/home/node/.n8n`.

**Why:** a Docker container is recreated on every update, and only volumes survive. If `/home/node/.n8n` is not a volume, the node will disappear at the next update.

## 3. Find the container name

```bash
docker compose -f <path>/docker-compose.yml ps n8n --format "{{.Name}}"
```

With Docker Compose, the name often looks like `<project>-n8n-1`. Below, it is written `<container>`.

## 4. Check where n8n looks for custom nodes

```bash
docker exec <container> sh -c 'echo "N8N_CUSTOM_EXTENSIONS=$N8N_CUSTOM_EXTENSIONS"; ls -la /home/node/.n8n/custom'
```

- If the variable is **empty**, n8n looks in `/home/node/.n8n/custom`, the default folder.
- If it holds another path, use that path instead of `/home/node/.n8n/custom` in every step below.
- "No such file or directory" is normal on a first installation.

## 5. Send `dist/` to the server (from your computer)

```powershell
scp -r "<path>\custom-node-OnOffice-n8n\dist" root@<server>:/tmp/n8n-node-onoffice
```

Expected result: 3 lines, one per file, each at 100%.

## 6. Install into the container (on the server)

```bash
docker exec <container> mkdir -p /home/node/.n8n/custom
```

```bash
docker cp /tmp/n8n-node-onoffice <container>:/home/node/.n8n/custom/n8n-node-onoffice
```

```bash
docker exec -u root <container> sh -c 'chown -R node:node /home/node/.n8n/custom && ls -lR /home/node/.n8n/custom'
```

- The first command creates the `custom` folder.
- The second copies the node into its own subfolder.
- The third gives the files to the `node` user, which runs n8n (`docker cp` leaves them owned by `root`), then lists them.

Expected result: 3 `.js` files owned by `node node`, with the same sizes as on your computer.

## 7. Restart n8n

```bash
docker compose -f <path>/docker-compose.yml restart n8n
```

Only the n8n service restarts. The other services in the same file stay up. Workflows, credentials and execution history are kept, since they live in the volume.

The output may stay stuck on "Restarting": this does not matter. For a few seconds, n8n answers 502 while it starts.

## 8. Check that the node loaded

```bash
docker logs --since 10m <container> 2>&1 | grep -iE "custom|onoffice|skipping|error|warn|ready|accessible"
```

- Good sign: "Editor is now accessible via…", and no "Skipping custom node" line.
- Bad sign: "Skipping custom node … failed to load". n8n then runs without the node. Read the error message after that line.

## 9. Create the credential and test (in the n8n editor)

1. Add the **"onOffice : appel signé"** node to a test workflow.
2. In **Credential to connect with**, choose **Create new credential**. The type is **"onOffice API (signé)"** (technical name `onOfficeSigneApi`).
3. Fill in **Jeton API (token)** and **Secret API** from the password manager, then save.
4. Run a simple read, for example 5 properties with the fields `Id` and `objektnr_extern`. Expected result: `status.errorcode` is 0, and no `token`, `secret` or `hmac` field appears in the output.

## Updating the node

1. On your computer: `npm ci && npm test`.
2. Repeat steps 5, 6 and 7. The `docker cp` command overwrites the existing files.
3. Repeat step 8, then make a test call.

## After an n8n update

The node stays in place, since it lives in the volume. Still run step 8 and a test call: n8n may change how it loads custom nodes from one version to the next.

## Removing the node

```bash
docker exec <container> rm -rf /home/node/.n8n/custom/n8n-node-onoffice
```

Then restart n8n (step 7). Workflows that used the node will show "unknown node". Also delete the credential in n8n.
