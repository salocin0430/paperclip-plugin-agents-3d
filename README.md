# Agents 3D for Paperclip

**Watch your AI agent company work in a live, low-poly 3D world.** Agents sit at their desks, tickets travel between them as gifts, and you can follow any ticket's journey or reply to an agent without leaving the scene.

[![npm](https://img.shields.io/npm/v/paperclip-plugin-agents-3d.svg)](https://www.npmjs.com/package/paperclip-plugin-agents-3d)
[![CI](https://github.com/salocin0430/paperclip-plugin-agents-3d/actions/workflows/ci.yml/badge.svg)](https://github.com/salocin0430/paperclip-plugin-agents-3d/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Paperclip plugin](https://img.shields.io/badge/Paperclip-plugin-6c5ce7.svg)](https://github.com/paperclipai/paperclip)
![Capabilities: UI only](https://img.shields.io/badge/capabilities-UI%20only-2ea44f.svg)

A [Paperclip](https://github.com/paperclipai/paperclip) plugin (the open-source control plane for AI agent companies). It adds a **3D company view** at `/<company>/agents-3d`, a **sidebar link** and a **dashboard widget**. It is a 3D dashboard for multi-agent observability: you see who is working, on what, and what is stuck, at a glance.

![A company as a snowy village: one office per project, agents at desks, tickets as gifts](docs/screenshots/company-day.jpg)

| Ticket journey and family | Agent and recent work | Night (offices light up) |
|---|---|---|
| ![Ticket panel with the route of the work across agents](docs/screenshots/ticket-journey.jpg) | ![Agent panel with recent work and runs](docs/screenshots/agent-panel.jpg) | ![The same company at night](docs/screenshots/company-night.jpg) |

| All your companies | Phone (Spanish UI) |
|---|---|
| ![Valley with one village per company](docs/screenshots/valley.jpg) | ![Mobile bottom sheet in Spanish](docs/screenshots/mobile.jpg) |

> Screenshots use the built-in demo data (`?a3d-demo=1`). Every name in them is invented.

## Features

- **Live 3D company.** Each company is a village and each project an office. Agents are animated characters: at a desk when a run is in progress, resting by the campfire when idle, flagged when paused or in error.
- **Tickets as gifts.** Where a gift sits tells its stage: backlog mailbox, to-do shelf, on the desk, the inspection table for review, frozen in ice when blocked, delivered under the tree when done. Main tickets carry a star, and the wrapping paper shows the project.
- **Ticket journey.** Select a ticket to see who it passed through (created, assigned, stage changes, runs, comments). Its family of parent and child tickets is drawn as light trails between the agents who worked on it.
- **Chat with your agents.** Each ticket opens like a messaging app: sticky header with the status and assignee editable in place, day separators, grouped messages, "working…" indicator with a link to the live run, and a composer pinned at the bottom ("send and reassign", "send and move to…"). Comments are posted as you, through Paperclip's API.
- **Pending questions and approvals.** Agent questions (`ask_user_questions`, confirmations, checkbox confirmations) are pinned above the composer and answered in place through Paperclip's interactions endpoints. *Waiting for you* lists every question, approval and ticket assigned to you.
- **Tasks and subtasks.** Ticket lists are trees (main tickets with progress, children nested), the ticket header shows its ancestors, and you can create a task or subtask for an agent.
- **Runs and results.** Each ticket's runs with their final answer and the live transcript.
- **Agent panel and model picker.** Role, team, tasks grouped under their main ticket, runs, pause / resume / wake, and a model chip to change the agent's model (applies from its next run, after confirmation).
- **Markdown viewer.** Ticket documents and attachments open in a reader with a table of contents, highlighted code, Mermaid diagrams, front matter, images and print. Agent-written content is sanitised (marked + DOMPurify allow-list).
- **Live updates.** Paperclip's company live-events websocket triggers a refresh within about a second. Polling (every 20 s, paused in background tabs) is the fallback.
- **Every company you can access.** A valley overview with one village per company. Choosing a village takes you to that company's page.
- **Day and night cycle**, snowfall, bloom at night (high quality), reduced motion, and low and high quality modes.
- **English and Spanish** UI for the scene, detected from the browser and switchable in *View → Language*. The operations panels, documents and the voice assistant are in Spanish for now.

### Optional: documents, CAD and voice (companion services)

Set the plugin's `servicesBaseUrl` to enable features that need files and a voice model Paperclip does not serve: the **documents** panel with uploads, the read-only **workspace browser**, agent **deliverables** per ticket (`.zip` download), **3D/CAD viewers** (OBJ, GLB/GLTF, STL, DXF), the **voice assistant** and **dictation** in the composer. Without it they are hidden. The services ship in [`services/`](./services) with a `docker-compose.yml`; see **[docs/SERVICES.md](./docs/SERVICES.md)** for setup and the security model.
- **Small footprint on Paperclip.** The always-loaded slot entry is about 3 KB gzipped. three.js and the scene load only when you open the 3D page.

## Install

From npm, on a Paperclip instance (as an instance admin):

```bash
paperclipai plugin install paperclip-plugin-agents-3d
```

Then open **Agents 3D** in the sidebar, or go to `/<company-prefix>/agents-3d`. Add the *Agents 3D* card to the dashboard if you want it there.

### Local development install

```bash
git clone https://github.com/salocin0430/paperclip-plugin-agents-3d
cd paperclip-plugin-agents-3d
pnpm install
pnpm build            # or `pnpm dev` to rebuild dist/ on every change
paperclipai plugin install "$PWD"      # absolute path; the CLI sends { isLocalPath: true }
```

The path is read **by the Paperclip server**, so it must exist on the server's filesystem. If Paperclip runs in Docker, put the built folder on a volume the container already mounts and pass the **container** path. At runtime the plugin only needs `package.json` and `dist/`, because the worker is self-contained and `node_modules` is not used:

```bash
rsync -a --delete package.json dist ./on-a-mounted-volume/paperclip-plugin-agents-3d/
docker exec -it <paperclip-container> sh -c \
  'cd /app && pnpm paperclipai plugin install /path/inside/container/paperclip-plugin-agents-3d'
```

Paperclip watches `dist/` of local installs and reloads the plugin when it changes. Remove it with `paperclipai plugin uninstall agents-3d`.

### Try it without Paperclip

```bash
pnpm install
pnpm demo        # builds demo-dist/ and serves it on http://localhost:4178
```

You can also add `?a3d-demo=1` to the plugin page inside Paperclip to see the demo data instead of your own.

## Capabilities and security

| Capability | Why |
|---|---|
| `ui.page.register` | The company page at `/<company>/agents-3d` |
| `ui.sidebar.register` | The sidebar link |
| `ui.dashboardWidget.register` | The dashboard card |

That is the full list. The plugin requests **no data capabilities**: no `companies.read`, `issues.read`, `http.outbound`, secrets or database access.

### Configuration

| Setting | Default | Meaning |
|---|---|---|
| `servicesBaseUrl` | empty | Origin of the optional companion services, e.g. `https://paperclip.example.com:9443`. Empty hides documents, workspace, deliverables, CAD viewers, voice and dictation. Stored per company (Settings → Plugins → Agents 3D). |

The worker's only job is to hand this value to the page (data key `services`); it reads no Paperclip data.

**How data access works.** Paperclip plugin UIs run as same-origin code inside the Paperclip app. This plugin reads and writes only through **Paperclip's own REST API, with the signed-in viewer's session** (`credentials: 'same-origin'`). Paperclip therefore applies its normal authorization to every request, and each viewer sees only the companies, agents and tickets they are a member of. A reply is an ordinary comment posted as that viewer, and Paperclip decides whether they may post it.

We chose this design on purpose. A plugin worker using `ctx.*` capabilities sees every company on the instance and would have to re-check per-user access itself. Here, the worker (`src/worker.ts`) only reports health and returns the `servicesBaseUrl` setting.

Other guarantees:

- **Writes are the viewer's own, and only these:** comments, issue create/update (status, assignee, title, parent), answers to agent interactions (`respond`, `accept`, `reject`), approval decisions, agent pause / resume / wakeup, and the agent model (`PATCH /api/agents/:id` with only `adapterConfig.model`, merged server-side). Each is an explicit click by the viewer; cancelling a ticket and changing a model ask for confirmation, and voice-assistant writes always show a confirmation card. There are no deletes. `?a3d-readonly=1` hides every action.
- **Nothing sensitive is kept:** the agent list Paperclip returns may include adapter configuration; the plugin ignores it and never copies it into the scene. Titles and notes are reduced to plain text, with a redaction pass for token-like strings.
- **No third-party requests:** fonts, models and code are all served by Paperclip from the plugin's `dist/ui/` folder. The only other origin ever contacted is your own `servicesBaseUrl`, if you set one.
- **Scoped styles:** every rule is prefixed with `.a3d-root`, so the plugin cannot restyle Paperclip.

Endpoints used: `GET /api/auth/get-session`, `/api/companies`, `/api/companies/:id`, `/api/companies/:id/{dashboard,agents,projects,issues,live-runs,heartbeat-runs,approvals,attention,sidebar-badges}`, `/api/agents/:id`, `/api/issues/:id`, `/api/issues/:id/{activity,runs,comments,interactions,documents,work-products,attachments}`, `/api/heartbeat-runs/:id` and its `log`, the websocket `/api/companies/:id/events/ws`; writes: `POST /api/issues/:id/comments`, `POST /api/companies/:id/issues`, `PATCH /api/issues/:id`, `POST /api/issues/:id/interactions/:iid/{respond,accept,reject}`, `POST /api/approvals/:id/{approve,reject}`, `POST /api/agents/:id/{pause,resume,wakeup}`, `PATCH /api/agents/:id`.

See [SECURITY.md](./SECURITY.md) to report a vulnerability.

## FAQ

**Which Paperclip version do I need?** The plugin was developed against Paperclip server 0.3.x and `@paperclipai/plugin-sdk` 2026.1117.0, with plugin API v1.

**Does it slow Paperclip down?** It adds about 3 KB to Paperclip pages. The 3D page downloads about 360 KB of gzipped JavaScript and about 1 MB of models, both cached immutably. Each refresh is around six API calls, debounced to at most one burst per second or so on live events, plus one every 20 s while the tab is visible.

**Why don't I see all my companies?** You only see what Paperclip lets your user see. That is the point.

**The scene is slow on my laptop or phone.** Open *View → Graphics quality → Low* and, if needed, *Reduce motion*. Low quality turns off post-processing and lowers resolution. Phones start in low quality.

**Can a viewer with read-only access reply?** The reply box is shown, but Paperclip rejects the comment and the panel shows its error message.

**Why a Christmas forest?** It reads well at a glance: the stations are distinct shapes, and night makes the active work glow. Office styles are assigned per project by position; there is no special mapping.

**Can I embed it elsewhere?** The 3D app is one React component (`dist/ui/app/app.js`, export `Agents3DApp`). [`demo/main.tsx`](./demo/main.tsx) shows how to host it outside Paperclip.

## Roadmap

- English for the operations panels, documents and the voice assistant (they are Spanish today).
- Document counts and deliverable badges drawn in the scene, like the standalone app.
- A project-scoped detail tab, and more locales.

## Development

```bash
pnpm install
pnpm typecheck && pnpm test && pnpm build
pnpm size        # what a viewer downloads
```

Layout: `src/manifest.ts` (manifest), `src/worker.ts` (worker), `src/ui/` (tiny slot entry), and `src/app/` (the 3D app: `scene/` three.js and react-three-fiber, `data/` real and demo sources, `ui/Hud.tsx` panels, `ops/` chat, tasks, questions and actions, `docs/` documents and the reader, `cad/` 3D/CAD viewers, `voice/` the voice assistant, `i18n.ts`). `services/` holds the optional companion services (not published to npm).

The app shares Paperclip's React instance through the plugin bridge (see `scripts/build.mjs`), so it has no bare imports and code-splits normally. Contributions are welcome: see [CONTRIBUTING.md](./CONTRIBUTING.md).

## Credits and license

Code is under the [MIT license](./LICENSE). The 3D characters and props are by [Kenney](https://www.kenney.nl) and dedicated to the public domain under **CC0 1.0**; details are in [CREDITS.md](./CREDITS.md). Everything else in the scene is procedural geometry.

*Not affiliated with the Paperclip project. "Paperclip" refers to [paperclipai/paperclip](https://github.com/paperclipai/paperclip).*
