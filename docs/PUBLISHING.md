# Publishing checklist

One-time setup
- [ ] Create the GitHub repository and replace every `OWNER` placeholder (`package.json`, `README.md`,
      `CHANGELOG.md`, `SECURITY.md`, `.github/ISSUE_TEMPLATE/config.yml`): `grep -rn OWNER --exclude-dir=node_modules .`
- [ ] Set the repository description ("Paperclip plugin: watch your AI agent company work in a live 3D world")
      and the topics from `docs/github-topics.txt`; set the social preview image to `docs/screenshots/company-day.jpg`.
- [ ] Enable private vulnerability reporting (Settings → Security).
- [ ] On npmjs.com, check the name `paperclip-plugin-agents-3d` is free, then add a **Trusted publisher**:
      GitHub Actions, this repository, workflow `release.yml`, environment `npm`. Create the `npm`
      environment in the GitHub repository settings (optionally with required reviewers).
      (First publish: if npm requires the package to exist before a trusted publisher can be added, publish
      0.1.0 once manually with `npm publish --access public` and 2FA, then configure trusted publishing.)
- [ ] Optional: set the `author` field in `package.json` and `src/manifest.ts`.

Every release
- [ ] `pnpm install && pnpm typecheck && pnpm test && pnpm build` pass locally; `npm pack --dry-run` lists
      only `dist/`, `README.md`, `LICENSE`, `CHANGELOG.md`, `CREDITS.md`, `package.json`.
- [ ] Bump the version in `package.json` **and** `src/constants.ts` (a test fails if they differ).
- [ ] Move the *Unreleased* notes in `CHANGELOG.md` under the new version and date.
- [ ] Refresh screenshots if the UI changed (`CONTRIBUTING.md` → Screenshots), demo data only.
- [ ] Test on a real Paperclip: `paperclipai plugin install <path>` → open `/<company>/agents-3d`, select a
      ticket, an agent, the valley; post a comment on a test ticket; check the sidebar link and dashboard card;
      check with a second user who is a member of only one company that the valley shows only that company.
- [ ] Commit, `git tag vX.Y.Z`, `git push && git push --tags`. The `Release` workflow publishes to npm with
      provenance and creates the GitHub release.
- [ ] Verify `paperclipai plugin install paperclip-plugin-agents-3d` on a clean instance.
