import { createApp } from './server.mjs';

const env = process.env;
const [host, port] = (env.LISTEN ?? '127.0.0.1:5186').split(':');
if (!env.APP_ORIGIN_REGEX) throw new Error('APP_ORIGIN_REGEX is required');
const parse = (v) => { try { return v ? JSON.parse(v) : {}; } catch { throw new Error('mapa JSON no válido'); } };

const { server } = await createApp({
  root: env.WORKSPACES_ROOT ?? '/workspaces',
  paperclip: (env.PAPERCLIP_UPSTREAM ?? 'http://127.0.0.1:3100').replace(/\/+$/, ''),
  originRegex: env.APP_ORIGIN_REGEX,
  map: parse(env.WORKSPACE_MAP),
  docsDir: parse(env.DOCS_DIR_MAP),
  containerPrefix: env.CONTAINER_PREFIX ?? '/paperclip/workspaces',
});
process.umask(0o022);
server.listen(Number(port), host, () => console.log(`agents-3d-files en http://${host}:${port}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => process.exit(0)));
