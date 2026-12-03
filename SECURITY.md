# Security policy

## Supported versions

Security fixes go into the latest released minor version.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private vulnerability reporting
("Security" tab → "Report a vulnerability") on https://github.com/salocin0430/paperclip-plugin-agents-3d.
We aim to acknowledge reports within 3 working days and to ship a fix or mitigation within 30 days.

## Security model

- The plugin requests only UI capabilities (`ui.page.register`, `ui.sidebar.register`,
  `ui.dashboardWidget.register`). Its worker performs no data access.
- All reads and the single write (posting a comment) go through Paperclip's REST API with the signed-in
  viewer's session, so Paperclip's own authorization applies to every request. A viewer can never see a
  company, agent or ticket that Paperclip would not show them in its own UI.
- Untrusted content (ticket titles, comments, agent names) is escaped before it reaches HTML labels, and
  comments are rendered by Paperclip's Markdown renderer (or as plain text).
- No third-party network requests; all assets are served from the plugin's own `dist/ui/`.

Things that would be in scope: a way to read data from a company the viewer is not a member of, script
injection through ticket or agent text, a write the viewer did not intend, or a request to a third party.
