# Companion services (optional)

The plugin works with Paperclip alone: the 3D scene, chat with agents, tasks and subtasks, pending agent
questions, approvals, runs, the model picker and the Markdown viewer for ticket documents and attachments
all use Paperclip's own API with the viewer's session.

A few features need files and a voice model that Paperclip does not serve. They live in two small
services in [`services/`](../services), plus an nginx gateway that puts both behind one origin:

| Service | What it adds in the plugin | Folder |
|---|---|---|
| **files** | *Documents* panel (upload, browse, move, archive), the read-only **workspace browser**, agent **deliverables** per ticket (with `.zip` download), the **3D/CAD viewers** (OBJ/MTL, GLB/GLTF, STL, DXF), Markdown/PDF/image/CSV preview of workspace files, workspace paths in comments turned into viewer links | `services/files` |
| **voice** | **Luna**, the voice assistant (microphone button), spoken announcements of new agent questions and replies, and **dictation** in the chat composer | `services/voice` |
| **gateway** | One origin for both, with the CSRF and CORS rules below | `services/gateway` |

When the plugin setting `servicesBaseUrl` is empty, all of the above is hidden. Nothing else changes.

The services are **not** part of the npm package; clone the repository to run them.

## Requirements

- Linux host with Docker and Docker Compose v2 (the compose file uses host networking).
- The services run on the **same host as Paperclip** and reach it on loopback (`PAPERCLIP_URL`).
- A TLS terminator (Caddy, nginx, Traefik, `tailscale serve`, …) that publishes the gateway over
  https **on the same hostname as Paperclip, on another port**. Example: Paperclip at
  `https://paperclip.example.com`, services at `https://paperclip.example.com:9443`.
  This matters: Paperclip's session cookie is host-only, so the browser sends it to another port of the
  same hostname (same site) but not to another hostname.
- For documents: the folder that holds the agents' workspaces, owned by the uid/gid you run the services as.
- For voice: either a Claude login folder (a Claude Code subscription login) or an Anthropic API key.
  The assistant speaks Spanish by default; text to speech uses the free Edge read-aloud voices.
- Browser: dictation and voice input need the Web Speech API (Chrome, Edge, Safari). Firefox shows the
  text box only.

## Start them

The whole setup is five steps: clone, fill `.env`, give the voice model access, start, publish with TLS.

### 1. Clone and fill `.env`

```bash
git clone https://github.com/salocin0430/paperclip-plugin-agents-3d
cd paperclip-plugin-agents-3d/services
cp .env.example .env
$EDITOR .env            # see the table below
```

The values you must change: `ALLOWED_ORIGINS` and `ALLOWED_ORIGIN_REGEX` (your Paperclip origin),
`WORKSPACES_DIR`, `WORKSPACE_MAP`, and `SERVICES_UID` / `SERVICES_GID` (`stat -c '%u:%g' <workspaces folder>`).

### 2. Give the voice model access

Pick one. Skip this step if you only want documents: start just those with
`docker compose up -d --build files gateway` (the gateway then answers 502 for voice).

**a) Claude subscription login (default, `VOICE_AUTH=login`).** The login lives in a folder on the host
that only the voice container mounts. Create it and log in once with the Claude Code that ships in the image:

```bash
sudo mkdir -p /srv/claude-login                       # the CLAUDE_LOGIN_DIR in .env
sudo chown 1000:1000 /srv/claude-login                # your SERVICES_UID:SERVICES_GID
sudo chmod 700 /srv/claude-login
docker compose build voice
docker compose run --rm voice claude                  # type /login, open the link, paste the code, then /exit
ls -la /srv/claude-login/.credentials.json            # must exist now
```

If Claude Code is already logged in for the same user on this host, copying its credentials file works too:
`install -m 600 ~/.claude/.credentials.json /srv/claude-login/`. The folder holds a secret: keep it mode 700,
out of backups you share, and never in the repository.

**b) Anthropic API key.** In `.env` set `VOICE_AUTH=api_key` and `ANTHROPIC_API_KEY=...`, and point
`CLAUDE_LOGIN_DIR` at an empty folder owned by the same uid. Keep `.env` mode 600 (`chmod 600 .env`).

### 3. Start

```bash
docker compose up -d --build
docker compose ps                                     # files, voice and gateway must be "running"
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8090/files/c/x/tree    # 401 = up, and refusing without a session
```

| Variable | Meaning |
|---|---|
| `PAPERCLIP_URL` | Paperclip as the services reach it, usually `http://127.0.0.1:3100` |
| `ALLOWED_ORIGINS` | The origin of the Paperclip page, exact, comma separated (e.g. `https://paperclip.example.com`) |
| `ALLOWED_ORIGIN_REGEX` | The same list as a regex alternation, dots escaped (`https://paperclip\.example\.com`) |
| `GATEWAY_PORT` | Loopback port of the gateway (default 8090); publish it with TLS |
| `WORKSPACES_DIR` | Host folder with every company workspace (the only folder mounted read-write) |
| `WORKSPACE_MAP` | JSON, company issue prefix → workspace folder (default: prefix in lower case) |
| `DOCS_DIR_MAP` | JSON, company prefix → documents sub-folder (default `docs`) |
| `CONTAINER_PREFIX` | How agents see the workspaces folder, used in the paths shown to them |
| `SERVICES_UID` / `SERVICES_GID` | Owner of the workspaces folder |
| `CLAUDE_LOGIN_DIR` | Claude login folder for the voice model (mounted at `~/.claude`) |
| `VOICE_AUTH` | `login` (default; refuses to start if an API key is set) or `api_key` |
| `ANTHROPIC_API_KEY` | Only with `VOICE_AUTH=api_key` |
| `VOICE_MODEL` | Model alias for the assistant (default `haiku`) |
| `VOICE_LANGUAGE` | Language the assistant speaks (default `español colombiano`) |
| `VOICE_TTS_VOICES` | JSON, key → Edge neural voice name; `VOICE_DEFAULT` picks the default key |

### 4. Publish the gateway with TLS

Same hostname as Paperclip, another port. WebSocket upgrades must pass (voice uses one).

With Caddy:

```
paperclip.example.com:9443 {
  reverse_proxy 127.0.0.1:8090
}
```

With Tailscale (Paperclip already served on the tailnet name of this machine):

```bash
tailscale serve --bg --https=9443 http://127.0.0.1:8090
tailscale serve status
```

The services origin is then `https://<machine>.<tailnet>.ts.net:9443`, and `ALLOWED_ORIGINS` is the origin
you open Paperclip at (for example `https://<machine>.<tailnet>.ts.net` or the same name with its port).

With nginx, inside a `server { listen 9443 ssl; server_name paperclip.example.com; ... }` block:

```
location / {
  proxy_pass http://127.0.0.1:8090;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_read_timeout 3600s;
  client_max_body_size 60m;
}
```

Check it (no session, so both must refuse):

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H 'Origin: https://paperclip.example.com' https://paperclip.example.com:9443/files/c/x/tree   # 401
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Origin: https://evil.example' https://paperclip.example.com:9443/files/c/x/move  # 403
```

## 5. Turn them on in the plugin

The plugin has one setting, `servicesBaseUrl` (instance config, stored per company). In Paperclip open
**Settings → Plugins → Agents 3D**, set *Companion services base URL* to the gateway origin, e.g.
`https://paperclip.example.com:9443`, and save. Do it for each company that should have the features.
Reload the Agents 3D page: *Documents*, the ticket *Documents* tab (deliverables, uploads), the
microphone and *Dictate* appear.

Over the API (instance admin): `POST /api/plugins/<plugin id>/config` with
`{"companyId":"<company id>","configJson":{"servicesBaseUrl":"https://paperclip.example.com:9443"}}`.

Only an absolute `http(s)` URL without credentials, query or fragment is accepted; anything else counts
as unset.

## Update or remove

```bash
cd paperclip-plugin-agents-3d && git pull && cd services && docker compose up -d --build   # update
docker compose down                                                                        # stop and remove
```

Removing the services deletes nothing in the workspaces folder. Clear `servicesBaseUrl` in the plugin
settings to hide the features again.

## Security model

- **The viewer's own session, every time.** The browser sends its Paperclip cookie to the services
  (same site, `credentials: 'include'`). The files service asks Paperclip who the cookie belongs to and
  whether that user can read the company (`GET /api/companies/:id` must answer 200) before every request.
  The voice relay checks the session before opening a model session. Cookies are forwarded only for that
  check and are never stored or logged.
- **Origin allow-list.** Writes and WebSocket upgrades without an allowed `Origin` are refused by the
  gateway and again by each service. CORS (with credentials) is granted only to the exact origins in
  `ALLOWED_ORIGINS`; preflights are answered by the gateway.
- **No deletes.** The gateway refuses `DELETE`; the files service has no delete route. "Archive" moves a
  file to `docs/_archivo/<date>/`. Uploads never overwrite (a ` (2)` suffix is added).
- **Containment.** Only the workspaces folder is mounted. Paths are resolved with `realpath` and must stay
  inside the company workspace; symlinks, dot-files, `node_modules`, build outputs and secret-looking
  names (`*.pem`, `*.key`, `*.env`, `*secret*`, `*token*`, `*credentials*`, …) are never listed or served.
  Uploads: 50 MB per file, 10 files per request, executable/installer types refused, magic bytes checked,
  per-user rate limit. Viewer reads have size caps.
- **Hardened containers.** Read-only root, all capabilities dropped, `no-new-privileges`, memory, CPU and
  pid limits, loopback-only listeners.
- **The voice model has no tools of its own.** Its tools run in the viewer's browser through the plugin.
  Every write it proposes is shown as a confirmation card that the viewer must accept, and Paperclip
  authorises it as that viewer. Ticket text is treated as data, never as instructions.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| No *Documents* button or microphone | `servicesBaseUrl` not set for this company, or not a valid https URL. Reload after saving. |
| "Hace falta una sesión de Paperclip" (401) | The cookie did not reach the services: they are on another hostname, or not https. Use the same hostname as Paperclip with another port. |
| 403 "origin not allowed" | `ALLOWED_ORIGINS` / `ALLOWED_ORIGIN_REGEX` does not contain the exact Paperclip origin (scheme, host and port). |
| CORS error in the browser console | The request did not reach the gateway (TLS terminator path), or the origin is not in `ALLOWED_ORIGINS`. |
| Company has no documents | Its workspace folder is missing or `WORKSPACE_MAP` maps it to the wrong folder. |
| Voice: "Sin conexión" | Relay not running, or the WebSocket is blocked by the TLS terminator (enable upgrades). |
| Voice exits at start | `VOICE_AUTH` and `ANTHROPIC_API_KEY` disagree, or the Claude login folder is empty. `docker compose logs voice`. |
| Microphone never asks for permission | The page's `Permissions-Policy` forbids `microphone`, or the browser has no Web Speech API. |
| Paperclip sets a Content-Security-Policy | It must allow `connect-src` to the services origin (https and wss) and `blob:` for media; otherwise the viewers and voice cannot connect. |

## Optional extras

- **CAD tool chain.** The DXF viewer handles lines, arcs, polylines, text, dimensions, hatches and
  multileaders in the browser. DWG files are not parsed: the viewer shows a same-name `.dxf` twin or a
  sibling PDF/PNG preview if your agents produce one (for example with a LibreDWG or ODA converter in
  their own tool chain).
- **doc2md.** If your agents convert Office/PDF documents to Markdown next to the original, the reader
  opens the `.md` directly; no service change is needed.
