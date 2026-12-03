# Contributing

Thanks for helping! Bug reports, ideas and pull requests are welcome.

## Setup

Requirements: Node.js 20+ (24 recommended) and pnpm 10 (`corepack enable`).

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm demo   # standalone demo with invented data on http://localhost:4178
```

To try changes inside Paperclip, run `pnpm dev` (rebuilds `dist/` on save) and install the folder as a
local plugin (see the README). Paperclip reloads local plugins when `dist/` changes.

## Guidelines

- **Keep the capability list minimal.** The plugin reads and writes through Paperclip's REST API with the
  viewer's session so that Paperclip enforces per-user access. Do not move data access into the worker
  unless the feature cannot work otherwise, and never trust a `companyId` coming from UI params there.
- **Keep the slot entry tiny and unminified.** `src/ui/index.tsx` loads on every Paperclip page, and the
  host's loader only rewrites `from "react"` (with a space). Heavy code belongs in `src/app/`.
- **Every user-facing string goes through `t()`** in `src/app/i18n.ts`, in English and Spanish
  (`tests/i18n.spec.ts` checks both dictionaries match).
- **Untrusted text** (ticket titles, comments) is never injected as HTML. Labels escape it; comments go
  through the host's Markdown renderer or render as plain text.
- **Assets** must be CC0 (or compatible) and listed in `CREDITS.md`, ideally meshopt-compressed GLB.
- **No real data in fixtures or screenshots:** use the demo data.
- Add or update tests for logic changes (`tests/`). Visual changes: attach a screenshot from the demo.

## Screenshots

```bash
node scripts/build.mjs --demo
docker run --rm -v "$PWD":/w -w /w mcr.microsoft.com/playwright:v1.49.1-noble \
  sh -c "npm i --no-save --prefix /tmp/pw playwright@1.49.1 && NODE_PATH=/tmp/pw/node_modules node scripts/screenshots.mjs"
```

The same script also loads the plugin through a simulation of Paperclip's plugin loader (`host-sim`) and
fails on any page error.

## Commits and releases

Use clear commit messages (Conventional Commits are appreciated: `feat:`, `fix:`, `docs:`...). Add a line
to `CHANGELOG.md` under *Unreleased*. Maintainers release by tagging `vX.Y.Z` (see `docs/PUBLISHING.md`).
