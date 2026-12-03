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
- **Conversation.** Read a ticket's comments, rendered by Paperclip's own Markdown renderer, and **reply** from the panel. The comment is posted as you, through Paperclip's API.
- **Agent panel.** Role, manager and team, the current ticket, recent assigned work and recent runs, with "Open in Paperclip" links.
- **Live updates.** Paperclip's company live-events websocket triggers a refresh within about a second. Polling (every 20 s, paused in background tabs) is the fallback.
- **Every company you can access.** A valley overview with one village per company. Choosing a village takes you to that company's page.
- **Day and night cycle**, snowfall, bloom at night (high quality), reduced motion, and low and high quality modes.
- **English and Spanish** UI, detected from the browser and switchable in *View → Language*.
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

**How data access works.** Paperclip plugin UIs run as same-origin code inside the Paperclip app. This plugin reads and writes only through **Paperclip's own REST API, with the signed-in viewer's session** (`credentials: 'same-origin'`). Paperclip therefore applies its normal authorization to every request, and each viewer sees only the companies, agents and tickets they are a member of. A reply is an ordinary comment posted as that viewer, and Paperclip decides whether they may post it.

We chose this design on purpose. A plugin worker using `ctx.*` capabilities sees every company on the instance and would have to re-check per-user access itself. Here, the worker (`src/worker.ts`) only reports health.

Other guarantees:

- **One write path:** `POST /api/issues/:id/comments`, with a client request id. There are no deletes, no status or assignee changes, and no agent control.
- **Nothing sensitive is kept:** the agent list Paperclip returns may include adapter configuration; the plugin ignores it and never copies it into the scene. Titles and notes are reduced to plain text, with a redaction pass for token-like strings.
- **No third-party requests:** fonts, models and code are all served by Paperclip from the plugin's `dist/ui/` folder.
- **Scoped styles:** every rule is prefixed with `.a3d-root`, so the plugin cannot restyle Paperclip.

Endpoints used: `GET /api/companies`, `/api/companies/:id`, `/api/companies/:id/{dashboard,agents,projects,issues,live-runs,heartbeat-runs}`, `/api/issues/:id`, `/api/issues/:id/{activity,runs,comments}`, the websocket `/api/companies/:id/events/ws`, and `POST /api/issues/:id/comments`.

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

These are left out of v1 because they need extra services outside Paperclip:

- **Voice assistant** (talk to the scene, hear agent replies).
- **Documents and deliverables**: uploads, workspace browser, Markdown and PDF reader.
- **3D and CAD previews** (OBJ, GLB, STL, DXF) for agent deliverables.

The extension points are already in place. The worker can register data handlers, and `src/app/host.ts` is the integration seam where host-provided services plug in. The ticket panel has tabs, so new sections slot in alongside *Journey* and *Conversation*.

Also planned: pending agent questions and approvals as "?" bubbles in the scene (the renderer already supports them), a project-scoped detail tab, and more locales.

## Development

```bash
pnpm install
pnpm typecheck && pnpm test && pnpm build
pnpm size        # what a viewer downloads
```

Layout: `src/manifest.ts` (manifest), `src/worker.ts` (worker), `src/ui/` (tiny slot entry), and `src/app/` (the 3D app: `scene/` three.js and react-three-fiber, `data/` real and demo sources, `ui/Hud.tsx` panels, `i18n.ts`).

The app shares Paperclip's React instance through the plugin bridge (see `scripts/build.mjs`), so it has no bare imports and code-splits normally. Contributions are welcome: see [CONTRIBUTING.md](./CONTRIBUTING.md).

## Credits and license

Code is under the [MIT license](./LICENSE). The 3D characters and props are by [Kenney](https://www.kenney.nl) and dedicated to the public domain under **CC0 1.0**; details are in [CREDITS.md](./CREDITS.md). Everything else in the scene is procedural geometry.

*Not affiliated with the Paperclip project. "Paperclip" refers to [paperclipai/paperclip](https://github.com/paperclipai/paperclip).*
