# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-02

### Added
- Company page slot at `/:companyPrefix/agents-3d` with a live low-poly 3D world: one office per project,
  agents as animated characters, tickets as gifts placed by stage, day/night cycle, snow and night bloom.
- Valley overview of every company the viewer can access.
- Ticket panel: journey timeline (created, assigned, stage changes, runs, comments), ticket family with
  light trails between agents, subtasks tree, conversation with reply (posted as the viewer).
- Agent panel: role, manager and team, current ticket, recent work and recent runs.
- Project panel: tickets by stage, who is working now, ticket tree.
- Sidebar link and dashboard widget.
- Live updates from Paperclip's company live-events websocket, with polling fallback.
- English and Spanish UI.
- Demo data mode (`?a3d-demo=1`, `pnpm demo`) for screenshots and trying the plugin out.
- UI-only capabilities; all data access through Paperclip's REST API with the viewer's session.

[Unreleased]: https://github.com/salocin0430/paperclip-plugin-agents-3d/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/salocin0430/paperclip-plugin-agents-3d/releases/tag/v0.1.0
