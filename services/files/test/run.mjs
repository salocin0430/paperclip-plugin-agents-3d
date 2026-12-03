// Service tests against a throw-away tree and a stubbed Paperclip. Never point TEST_ROOT at real workspaces.
import { createServer } from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createApp } from '../src/server.mjs';
import { cleanName, wsVisible } from '../src/core.mjs';

const root = await fs.mkdtemp(path.join(process.env.TEST_ROOT ?? os.tmpdir(), 'a3dfiles-'));
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const users = {
  owner: { userId: 'u-owner', user: { name: 'Dueña Prueba' }, companyIds: [A, B], memberships: [{ companyId: A, status: 'active', membershipRole: 'owner' }, { companyId: B, status: 'active', membershipRole: 'owner' }], source: 'session' },
  colab: { userId: 'u-colab', user: { name: 'Colab' }, companyIds: [B], memberships: [{ companyId: B, status: 'active', membershipRole: 'member' }], source: 'session' },
  viewer: { userId: 'u-viewer', user: { name: 'Mira' }, companyIds: [A], memberships: [{ companyId: A, status: 'active', membershipRole: 'viewer' }], source: 'session' },
  implicit: { userId: 'local', user: { name: 'x' }, companyIds: [A], source: 'local_implicit' },
};
const companies = { [A]: { id: A, issuePrefix: 'TST', name: 'Prueba' }, [B]: { id: B, issuePrefix: 'OTR', name: 'Otra' } };
let seenCookies = 0;
const stub = createServer((req, res) => {
  const who = users[/sess=(\w+)/.exec(req.headers.cookie ?? '')?.[1]];
  if (req.headers.cookie) seenCookies++;
  const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
  if (!who) return send(401, { error: 'Unauthorized' });
  if (req.url === '/api/cli-auth/me') return send(200, who);
  const m = /^\/api\/companies\/([\w-]+)$/.exec(req.url);
  if (m) return who.companyIds.includes(m[1]) && companies[m[1]] ? send(200, companies[m[1]]) : send(403, { error: 'User does not have access to this company' });
  return send(404, {});
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const logs = [];
const { server } = await createApp({ root, paperclip: `http://127.0.0.1:${stub.address().port}`, originRegex: 'http://app\\.test', map: { TST: 'tst' }, log: (l) => logs.push(l), uploadsPerMinute: 1000 });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const ORIGIN = 'http://app.test';

let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : `  ${extra}`}`); };
const call = async (p, { who = 'owner', method = 'GET', origin = ORIGIN, body, headers = {} } = {}) => {
  const h = { ...headers };
  if (who) h.cookie = `sess=${who}`;
  if (origin) h.origin = origin;
  if (body && !(body instanceof FormData)) { h['content-type'] = 'application/json'; body = JSON.stringify(body); }
  const r = await fetch(base + p, { method, headers: h, body });
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString()); } catch { /* binary */ }
  return { status: r.status, json, buf, headers: r.headers };
};
const up = (files, meta, opt = {}) => {
  const fd = new FormData();
  if (meta !== undefined) fd.append('meta', JSON.stringify(meta));
  for (const [name, data] of files) fd.append('file', new Blob([data]), name);
  return call(`/files/c/${opt.company ?? A}/upload`, { method: 'POST', body: fd, ...opt });
};
const docs = path.join(root, 'tst', 'docs');
const exists = (p) => fs.lstat(p).then(() => true, () => false);
const listAll = async (dir) => { const out = []; const rec = async (d) => { for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) { const p = path.join(d, e.name); if (e.isDirectory()) await rec(p); else out.push(path.relative(root, p)); } }; await rec(dir); return out; };

/* ── auth ── */
t('health needs no session', (await call('/files/health', { who: null, origin: null })).status === 200);
t('no cookie → 401', (await call(`/files/c/${A}/tree`, { who: null })).status === 401);
t('unknown session → 401', (await call(`/files/c/${A}/tree`, { who: 'nadie' })).status === 401);
t('implicit local actor is not a session → 401', (await call(`/files/c/${A}/tree`, { who: 'implicit' })).status === 401);
t('member of another company → 403', (await call(`/files/c/${A}/tree`, { who: 'colab' })).status === 403);
t('non-member upload → 403, nothing written', (await up([['a.txt', 'hola']], [{}], { who: 'colab' })).status === 403 && !(await exists(path.join(root, 'tst'))));
t('foreign origin on GET → 403', (await call(`/files/c/${A}/tree`, { origin: 'https://evil.test' })).status === 403);
t('foreign origin on upload → 403', (await up([['a.txt', 'hola']], [{}], { origin: 'https://evil.test' })).status === 403);
t('missing origin on a write → 403', (await up([['a.txt', 'hola']], [{}], { origin: null })).status === 403);
t('viewer can read', (await call(`/files/c/${A}/tree`, { who: 'viewer' })).status === 200);
t('viewer cannot upload → 403', (await up([['a.txt', 'hola']], [{}], { who: 'viewer' })).status === 403);
t('reading does not create folders', !(await exists(docs)));
t('DELETE is not a method here → 405/404', [404, 405].includes((await call(`/files/c/${A}/tree`, { method: 'DELETE' })).status));
t('no delete route', (await call(`/files/c/${A}/delete`, { method: 'POST', body: { path: 'x' } })).status === 404);
t('bad company id → 404', (await call('/files/c/..%2F..%2Fetc/tree')).status === 404);

/* ── upload ── */
let r = await up([['Requisitos  Portal: v2?.PDF', '%PDF-1.7 contenido']], [{ project: 'Portal 2.0', projectName: 'Portal 2.0', category: 'requisitos', ticket: 'tst-12', note: 'Requisitos firmados' }]);
t('upload ok, lands in docs/<proyecto>/<categoría>/', r.status === 200 && r.json.files[0].path === 'portal-2-0/requisitos/Requisitos Portal v2.pdf', JSON.stringify(r.json));
t('container path reported', r.json.files[0].containerPath === '/paperclip/workspaces/tst/docs/portal-2-0/requisitos/Requisitos Portal v2.pdf');
t('magic bytes recorded', r.json.files[0].type === 'pdf');
let st = await fs.stat(path.join(docs, 'portal-2-0/requisitos/Requisitos Portal v2.pdf'));
t('file mode 0644, dirs 0755', (st.mode & 0o777) === 0o644 && ((await fs.stat(path.join(docs, 'portal-2-0'))).mode & 0o777) === 0o755);
r = await up([['Requisitos Portal v2.pdf', '%PDF-otro']], [{ project: 'Portal 2.0', category: 'requisitos' }]);
t('name clash keeps both (" (2)")', r.json.files[0].path.endsWith('Requisitos Portal v2 (2).pdf') && r.json.files[0].renamed && (await fs.readFile(path.join(docs, 'portal-2-0/requisitos/Requisitos Portal v2.pdf'), 'utf8')).includes('contenido'));
r = await up([['nota.txt', 'hola']], undefined);
t('no project/category → _general/otros', r.json.files[0].path === '_general/otros/nota.txt');
r = await call(`/files/c/${A}/tree`);
const item = r.json.items.find((i) => i.path.startsWith('portal-2-0/requisitos/Requisitos Portal v2.pdf'));
t('tree lists uploader, ticket, project, category', item?.uploader?.name === 'Dueña Prueba' && item.ticket === 'TST-12' && item.projectName === 'Portal 2.0' && item.category === 'requisitos' && r.json.items.length === 3, JSON.stringify(item));
let index = await fs.readFile(path.join(docs, 'INDEX.md'), 'utf8');
t('INDEX.md in sync with uploads', index.includes('/paperclip/workspaces/tst/docs/portal-2-0/requisitos/Requisitos Portal v2.pdf') && index.includes('TST-12') && index.includes('Requisitos firmados') && index.includes('Vigentes (3)'));
t('no staging leftovers', (await fs.readdir(path.join(docs, '.tmp'))).length === 0);

for (const bad of ['setup.exe', 'install.msi', 'run.bat', 'x.cmd', 'deploy.sh', 'app.apk', 'mac.dmg', 'saver.scr', 'lib.jar', 'doble.exe.txt', 'x.ps1']) {
  r = await up([[bad, 'inofensivo']], [{}]);
  t(`blocked extension ${bad}`, r.status === 200 && r.json.files[0].ok === false && r.json.files[0].status === 415 && /no permitido/.test(r.json.files[0].error), JSON.stringify(r.json));
}
r = await up([['inocente.pdf', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3])], ['win.txt', 'MZ\x90\x00binario'], ['s.txt', '#!/bin/sh\nrm -rf /']], [{}, {}, {}]);
t('executables disguised by name are refused by magic bytes', r.json.files.every((f) => f.ok === false && f.status === 415), JSON.stringify(r.json));
r = await up([['grande.dat', Buffer.alloc(50 * 1024 * 1024 + 10, 65)]], [{}]);
t('oversize (>50 MB) refused and not left behind', r.json?.files?.[0]?.status === 413 && !(await listAll(docs)).some((p) => p.includes('grande')), JSON.stringify(r.json));
r = await up(Array.from({ length: 12 }, (_, i) => [`m${i}.txt`, 'x']), Array.from({ length: 12 }, () => ({ category: 'datos' })));
t('per-request file cap (10)', r.json.files.filter((f) => f.ok).length === 10 && r.json.files.some((f) => f.status === 413));
t('no staging leftovers after refusals', (await fs.readdir(path.join(docs, '.tmp'))).length === 0);

/* ── traversal on upload ── */
const before = await listAll(root);
const evil = [
  [{ name: '../../../../escapado.txt' }, 'x.txt'], [{ name: '/etc/passwd' }, 'x.txt'], [{ name: '..\\..\\x.txt' }, 'x.txt'],
  [{ project: '../../..', category: '../..' }, 'p.txt'], [{ project: '/abs', category: '/tmp' }, 'p2.txt'], [{ project: '..%2f..%2f', category: '%2e%2e' }, 'p3.txt'],
  [{ project: '．．/．．', category: '‥' }, 'p4.txt'], [{ project: '.git', category: '.ssh' }, 'p5.txt'], [{ name: '.env' }, 'x'], [{ name: '.​./x.txt' }, 'y.txt'],
  [{}, '../../fuera.txt'], [{}, '..\\..\\fuera2.txt'], [{ project: '_archivo', category: 'x' }, 'p6.txt'], [{ name: 'a\u0000b.txt' }, 'z.txt'],
];
for (const [m, fname] of evil) await up([[fname, 'malo']], [m]);
const after = await listAll(root);
const added = after.filter((p) => !before.includes(p));
t('traversal attempts (../, absolute, encoded, unicode, dot-names) never leave docs/<slug>/<slug>/', added.every((p) => /^tst\/docs\/[a-z0-9_-]+\/[a-z0-9-]+\/[^/]+$/.test(p) && !p.split('/').some((x) => x.startsWith('.'))), JSON.stringify(added));
t('nothing written outside the company docs tree', (await fs.readdir(root)).join() === 'tst' && (await fs.readdir(path.join(root, 'tst'))).join() === 'docs');
t('cleanName: keeps extension, no leading dot, caps length, strips controls', cleanName('..‮gpj.exe\u0007.Txt') === 'gpj.exe.txt' && Buffer.byteLength(cleanName(`${'ñ'.repeat(300)}.pdf`)) <= 120 && cleanName(`${'a'.repeat(300)}.pdf`).endsWith('.pdf'));

/* ── symlinks and git trees ── */
const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'a3dout-'));
await fs.symlink(outside, path.join(docs, 'enlace'));
r = await up([['x.txt', 'x']], [{ project: 'enlace', category: 'otros' }]);
t('planted symlink as project folder → refused, target untouched', r.json.files[0].ok === false && (await fs.readdir(outside)).length === 0, JSON.stringify(r.json));
await fs.mkdir(path.join(docs, 'proj'), { recursive: true });
await fs.symlink(outside, path.join(docs, 'proj', 'datos'));
r = await up([['x.txt', 'x']], [{ project: 'proj', category: 'datos' }]);
t('planted symlink as category folder → refused', r.json.files[0].ok === false && (await fs.readdir(outside)).length === 0);
await fs.writeFile(path.join(outside, 'secreto.txt'), 'top secret');
await fs.symlink(path.join(outside, 'secreto.txt'), path.join(docs, '_general', 'otros', 'link.txt'));
t('download through a symlinked file → refused', (await call(`/files/c/${A}/download?path=${encodeURIComponent('_general/otros/link.txt')}`)).status === 400);
t('download via symlinked dir → refused', (await call(`/files/c/${A}/download?path=${encodeURIComponent('enlace/secreto.txt')}`)).status === 400);
t('symlinks are not listed', !(await call(`/files/c/${A}/tree`)).json.items.some((i) => /link\.txt|enlace/.test(i.path)));
await fs.mkdir(path.join(docs, 'repo', '.git'), { recursive: true });
r = await up([['x.txt', 'x']], [{ project: 'repo', category: 'otros' }]);
t('target inside a git working tree → refused', r.json.files[0].ok === false && /git/.test(r.json.files[0].error) && !(await exists(path.join(docs, 'repo', 'otros'))), JSON.stringify(r.json));
r = await call(`/files/c/${A}/move`, { method: 'POST', body: { from: '_general/otros/nota.txt', project: 'repo', category: 'otros' } });
t('move into a git working tree → refused', r.status === 400 && (await exists(path.join(docs, '_general/otros/nota.txt'))));
// company folder that is itself a symlink
await fs.symlink(outside, path.join(root, 'otr'));
r = await up([['x.txt', 'x']], [{}], { company: B });
t('company workspace that is a symlink → refused', r.status === 400 && (await fs.readdir(outside)).join() === 'secreto.txt', `${r.status}`);
await fs.unlink(path.join(root, 'otr'));
r = await up([['x.txt', 'x']], [{}], { company: B });
t('company without a workspace folder → created as lowercase key', r.status === 200 && (await exists(path.join(root, 'otr', 'docs', '_general', 'otros', 'x.txt'))));

/* ── download ── */
for (const p of ['../../../etc/passwd', '/etc/passwd', '..%2f..%2fetc%2fpasswd', '_general/otros/../../../../etc/passwd', '.index.json', '.tmp/x', '_general//otros/nota.txt', '%2e%2e/%2e%2e/etc/passwd']) {
  r = await call(`/files/c/${A}/download?path=${encodeURIComponent(p)}`);
  t(`download traversal refused: ${p}`, r.status === 400 || r.status === 404, `${r.status}`);
}
await up([['pagina.html', '<html><script>alert(1)</script></html>'], ['dibujo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>']], [{ category: 'diseño' }, { category: 'diseño' }]);
r = await call(`/files/c/${A}/download?path=${encodeURIComponent('_general/diseno/pagina.html')}`);
t('HTML is served as an attachment, never inline', r.status === 200 && /^attachment/.test(r.headers.get('content-disposition')) && r.headers.get('content-type') === 'application/octet-stream' && r.headers.get('x-content-type-options') === 'nosniff');
r = await call(`/files/c/${A}/download?path=${encodeURIComponent('_general/diseno/dibujo.svg')}`);
t('SVG is served as an attachment with nosniff', /^attachment/.test(r.headers.get('content-disposition')) && r.headers.get('content-type') === 'application/octet-stream' && r.headers.get('x-content-type-options') === 'nosniff');
t('download of another company\'s file by a non-member → 403', (await call(`/files/c/${A}/download?path=${encodeURIComponent('_general/otros/nota.txt')}`, { who: 'colab' })).status === 403);

/* ── move / archive ── */
r = await call(`/files/c/${A}/move`, { method: 'POST', body: { from: '_general/otros/nota.txt', project: 'Portal 2.0', category: 'manuales', name: 'Nota de arranque.txt' } });
t('move + rename', r.status === 200 && r.json.path === 'portal-2-0/manuales/Nota de arranque.txt' && !(await exists(path.join(docs, '_general/otros/nota.txt'))) && (await fs.readFile(path.join(docs, r.json.path), 'utf8')) === 'hola', JSON.stringify(r.json));
await up([['Nota de arranque.txt', 'segunda']], [{}]);
r = await call(`/files/c/${A}/move`, { method: 'POST', body: { from: '_general/otros/Nota de arranque.txt', project: 'Portal 2.0', category: 'manuales' } });
t('move onto an existing name keeps both', r.json.path === 'portal-2-0/manuales/Nota de arranque (2).txt' && (await fs.readFile(path.join(docs, 'portal-2-0/manuales/Nota de arranque.txt'), 'utf8')) === 'hola');
for (const b of [{ from: '../../etc/passwd', project: 'x' }, { from: 'portal-2-0/manuales/Nota de arranque.txt', project: '../..', category: '..', name: '../../x' }, { from: 'INDEX.md', project: 'x' }, { from: '.index.json', project: 'x' }, { from: 'portal-2-0/manuales/Nota de arranque.txt', name: 'malo.sh' }]) {
  r = await call(`/files/c/${A}/move`, { method: 'POST', body: b });
  const escaped = (await fs.readdir(root)).length !== 2 || (await fs.readdir(os.tmpdir())).includes('x');
  t(`hostile move ${JSON.stringify(b).slice(0, 60)}`, !escaped && (r.status >= 400 || /^[a-z0-9_-]+\/[a-z0-9-]+\/[^/]+$/.test(r.json.path)), JSON.stringify(r.json));
}
t('viewer cannot move/archive', (await call(`/files/c/${A}/archive`, { who: 'viewer', method: 'POST', body: { path: 'portal-2-0/manuales/Nota de arranque.txt' } })).status === 403);
r = await call(`/files/c/${A}/archive`, { method: 'POST', body: { path: 'portal-2-0/requisitos/Requisitos Portal v2 (2).pdf' } });
const day = new Date().toISOString().slice(0, 10);
t('archivar moves to _archivo/<fecha>/…', r.status === 200 && r.json.path === `_archivo/${day}/portal-2-0/requisitos/Requisitos Portal v2 (2).pdf` && (await exists(path.join(docs, r.json.path))), JSON.stringify(r.json));
t('archiving twice → refused', (await call(`/files/c/${A}/archive`, { method: 'POST', body: { path: r.json.path } })).status === 400);
index = await fs.readFile(path.join(docs, 'INDEX.md'), 'utf8');
const tree = (await call(`/files/c/${A}/tree`)).json.items;
const sidecar = JSON.parse(await fs.readFile(path.join(docs, '.index.json'), 'utf8'));
t('INDEX.md and sidecar in sync after move/archive', tree.every((i) => index.includes(`${i.containerPath}`)) && index.includes('## Archivados (1)') && Object.keys(sidecar.files).every((k) => tree.some((i) => i.path === k)) && tree.find((i) => i.archived)?.uploader?.name === 'Dueña Prueba');
t('metadata follows a moved file', tree.find((i) => i.path === 'portal-2-0/manuales/Nota de arranque (2).txt')?.uploader?.name === 'Dueña Prueba');

/* ── atomicity / concurrency ── */
const many = await Promise.all(Array.from({ length: 12 }, (_, i) => up([['igual.txt', `contenido ${i}`]], [{ project: 'carrera', category: 'datos' }])));
const names = (await fs.readdir(path.join(docs, 'carrera', 'datos'))).sort();
const contents = new Set(await Promise.all(names.map((n) => fs.readFile(path.join(docs, 'carrera', 'datos', n), 'utf8'))));
t('12 concurrent uploads of the same name: 12 distinct files, none overwritten', many.every((m) => m.status === 200) && names.length === 12 && contents.size === 12, names.join());
const idx2 = JSON.parse(await fs.readFile(path.join(docs, '.index.json'), 'utf8'));
t('index consistent after concurrent writes', names.every((n) => idx2.files[`carrera/datos/${n}`]) && (await fs.readFile(path.join(docs, 'INDEX.md'), 'utf8')).split('carrera/datos/igual').length - 1 === 12);
// aborted upload leaves nothing
await new Promise((resolve) => {
  const boundary = 'xxBOUNDxx';
  import('node:http').then(({ request }) => {
    const req = request(`${base}/files/c/${A}/upload`, { method: 'POST', headers: { cookie: 'sess=owner', origin: ORIGIN, 'content-type': `multipart/form-data; boundary=${boundary}` } });
    req.on('error', () => {});
    req.write(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a-medias.txt"\r\nContent-Type: text/plain\r\n\r\n${'z'.repeat(70000)}`);
    setTimeout(() => { req.destroy(); setTimeout(resolve, 400); }, 300);
  });
});
t('aborted upload: no partial file, no staging leftover', !(await listAll(docs)).some((p) => p.includes('a-medias')) && (await fs.readdir(path.join(docs, '.tmp'))).length === 0);

/* ── read-only workspace browser ── */
const ws = path.join(root, 'tst');
const mk = async (rel, data = 'x') => { await fs.mkdir(path.dirname(path.join(ws, rel)), { recursive: true }); await fs.writeFile(path.join(ws, rel), data); };
await mk('repo1/README.md', '# Repo 1'); await mk('repo1/docs/adr/ADR-001.md', '# ADR'); await mk('repo1/docs/img/a.png', Buffer.from('89504e470d0a1a0a', 'hex'));
await mk('repo1/src/main.dart', 'void main(){}'); await mk('repo1/.git/config', '[core]'); await mk('repo1/.env', 'K=1'); await mk('repo1/.env.local', 'K=1');
await mk('repo1/node_modules/pkg/README.md', 'x'); await mk('repo1/vendor/x.md', 'x'); await mk('repo1/build/out.md', 'x'); await mk('repo1/dist/out.md', 'x');
await mk('tools/README.md', 'x'); await mk('.claude/settings.json', '{}'); await mk('.cursor/rules.md', 'x'); await mk('repo1/secrets/notes.md', 'x');
await mk('repo1/config/server.pem', 'x'); await mk('repo1/config/server.key', 'x'); await mk('repo1/id_rsa', 'x'); await mk('repo1/aws-credentials.json', '{}');
await mk('repo1/prod.env', 'x'); await mk('repo1/my-secret-plan.md', 'x'); await mk('repo1/api_token.txt', 'x'); await mk('repo1/grande.md', Buffer.alloc(2 * 1024 * 1024 + 5, 97));
await mk('repo1/docs/guia frontend.md', '# Guía'); await mk('repo2/docs/adr/ADR-001.md', '# otro'); await mk('repo2/unico/informe-qa.md', '# QA');
await fs.symlink(outside, path.join(ws, 'repo1', 'docs', 'fuera'));
await fs.symlink(path.join(outside, 'secreto.txt'), path.join(ws, 'repo1', 'docs', 'enlace.md'));
const lst = async (dir) => (await call(`/files/c/${A}/ws/list?dir=${encodeURIComponent(dir)}`)).json?.entries?.map((e) => e.name) ?? null;
const rootNames = await lst('');
t('ws list (root): no dot-folders, no tools/', rootNames.includes('repo1') && rootNames.includes('docs') && !rootNames.some((n) => n.startsWith('.') || n === 'tools'), rootNames.join());
const r1 = await lst('repo1');
t('ws list: hides .git, .env*, node_modules, vendor, build, dist, secrets, keys, credentials, token/secret names', ['README.md', 'docs', 'src', 'grande.md'].every((n) => r1.includes(n)) && r1.length === 5 && r1.includes('config'), r1.join());
t('ws list: key/cert files hidden', (await lst('repo1/config')).length === 0);
t('ws list: symlinks hidden', !(await lst('repo1/docs')).some((n) => n === 'fuera' || n === 'enlace.md'));
const src = (await call(`/files/c/${A}/ws/list?dir=repo1/src`)).json.entries[0];
t('ws list: other types listed as not viewable', src.name === 'main.dart' && src.viewable === false);
const wf = (p, o) => call(`/files/c/${A}/ws/file?path=${encodeURIComponent(p)}`, o);
t('ws file: markdown served (attachment + nosniff)', (r = await wf('repo1/docs/adr/ADR-001.md')).status === 200 && r.buf.toString() === '# ADR' && /^attachment/.test(r.headers.get('content-disposition')) && r.headers.get('x-content-type-options') === 'nosniff');
t('ws file: image served', (await wf('repo1/docs/img/a.png')).status === 200);
await mk('repo1/cad/pieza.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'); await mk('repo1/cad/pieza.mtl', 'newmtl a\nKd 1 0 0\n'); await mk('repo1/cad/plano.dxf', '0\nEOF\n'); await mk('repo1/cad/plano.dwg', 'AC1032');
t('ws file: 3D/CAD sources viewable (obj, mtl, dxf); dwg is not', (await wf('repo1/cad/pieza.obj')).status === 200 && (await wf('repo1/cad/pieza.mtl')).status === 200 && (await wf('repo1/cad/plano.dxf')).status === 200 && (await wf('repo1/cad/plano.dwg')).status === 415);
t('ws list: models marked viewable', (await call(`/files/c/${A}/ws/list?dir=repo1/cad`)).json.entries?.filter((e) => e.viewable).map((e) => e.name).sort().join() === "pieza.mtl,pieza.obj,plano.dxf");
t('ws file: docs tree readable through the same endpoint',(await wf('docs/portal-2-0/manuales/Nota de arranque (2).txt')).status === 200);
for (const p of ['repo1/.git/config', 'repo1/.env', 'repo1/.env.local', '.claude/settings.json', '.cursor/rules.md', 'repo1/node_modules/pkg/README.md', 'repo1/vendor/x.md', 'repo1/build/out.md', 'repo1/dist/out.md',
  'tools/README.md', 'repo1/secrets/notes.md', 'repo1/config/server.pem', 'repo1/config/server.key', 'repo1/id_rsa', 'repo1/aws-credentials.json', 'repo1/prod.env', 'repo1/my-secret-plan.md', 'repo1/api_token.txt',
  'repo1/src/main.dart', 'repo1/grande.md', 'repo1/docs/enlace.md', 'repo1/docs/fuera/secreto.txt', '../otr/docs/_general/otros/x.txt', '../../etc/passwd', '/etc/passwd', 'repo1/docs/../../../otr/docs/_general/otros/x.txt', 'docs/.index.json', 'repo1/docs/img/../../.env']) {
  r = await wf(p);
  t(`ws file refused: ${p}`, [400, 403, 413, 415].includes(r.status) && !r.buf.toString().includes('top secret'), `${r.status}`);
}
for (const d of ['repo1/.git', '.claude', 'tools', 'repo1/node_modules', 'repo1/secrets', '..', '../otr', 'repo1/docs/fuera', '/etc']) {
  r = await call(`/files/c/${A}/ws/list?dir=${encodeURIComponent(d)}`);
  t(`ws list refused: ${d}`, [400, 403].includes(r.status), `${r.status}`);
}
t('ws: non-member → 403', (await wf('repo1/README.md', { who: 'colab' })).status === 403 && (await call(`/files/c/${A}/ws/list?dir=`, { who: 'colab' })).status === 403);
t('ws: no session → 401', (await wf('repo1/README.md', { who: null })).status === 401);
t('ws: no write methods', (await call(`/files/c/${A}/ws/file?path=repo1/README.md`, { method: 'POST', body: {} })).status === 405 && (await call(`/files/c/${A}/ws/file?path=repo1/README.md`, { method: 'PUT', body: {} })).status === 405);
await new Promise((res) => setTimeout(res, 50));
r = await call(`/files/c/${A}/ws/search?q=${encodeURIComponent('guia frontend')}`);
t('ws search by file name (accent-insensitive)', r.json.items.length === 1 && r.json.items[0].path === 'repo1/docs/guia frontend.md');
r = await call(`/files/c/${A}/ws/search?q=md`);
t('ws search never returns excluded paths', r.json.items.length > 3 && r.json.items.every((i) => i.path.split('/').every((part, k, a) => wsVisible(part, k, k < a.length - 1))) && !r.json.items.some((i) => /secret|token|node_modules|\.git|tools\/|vendor|enlace/.test(i.path)), JSON.stringify(r.json.items.map((i) => i.path)));
r = await call(`/files/c/${A}/ws/recent`);
t('ws recientes: only markdown, newest first', r.json.items.length >= 4 && r.json.items.every((i) => /\.md$/.test(i.path)) && r.json.items[0].mtime >= r.json.items[r.json.items.length - 1].mtime);
const q = ['/paperclip/workspaces/tst/repo1/docs/adr/ADR-001.md', 'unico/informe-qa.md', 'docs/adr/ADR-001.md', '/paperclip/workspaces/otr/docs/_general/otros/x.txt', '/etc/passwd', '../../x.md', 'repo1/.env', 'no/existe.md'];
r = await call(`/files/c/${A}/ws/resolve?${q.map((p) => `p=${encodeURIComponent(p)}`).join('&')}`);
t('ws resolve: container path, unique suffix; ambiguous/foreign/absent → null', r.json.paths[q[0]] === 'repo1/docs/adr/ADR-001.md' && r.json.paths[q[1]] === 'repo2/unico/informe-qa.md' && q.slice(2).every((p) => r.json.paths[p] === null), JSON.stringify(r.json.paths));

/* ── entregables: files agents write straight to disk ── */
await mk('docs/entregables/TST-915/final/plano.dwg', Buffer.from('AC1032 binario'));
await mk('docs/entregables/TST-915/final/plano.dxf', '0\nSECTION\n0\nEOF\n');
await mk('docs/entregables/TST-915/borrador-1/modelo.obj', 'v 0 0 0\n');
await mk('docs/entregables/TST-915/instalar.sh', '#!/bin/sh\necho hola\n');
await mk('docs/entregables/TST-916/informe.md', '# Informe');
r = await call(`/files/c/${A}/tree`);
const del = r.json.items.filter((i) => i.deliverable);
t('entregables: discovered by scanning, with ticket, sub-folder and source = agente', del.length === 5 && del.every((i) => i.source === 'agente' && !i.uploader) && del.filter((i) => i.ticket === 'TST-915').length === 4 && del.find((i) => i.name === 'plano.dwg').sub === 'final', JSON.stringify(del.map((i) => [i.path, i.ticket, i.sub])));
await new Promise((res) => setTimeout(res, 700));
index = await fs.readFile(path.join(docs, 'INDEX.md'), 'utf8');
t('entregables: INDEX.md picks them up on its own (origen "agente")', index.includes('/paperclip/workspaces/tst/docs/entregables/TST-915/final/plano.dwg') && /plano\.dwg.*\| agente \|/.test(index));
r = await call(`/files/c/${A}/download?path=${encodeURIComponent('entregables/TST-915/instalar.sh')}`);
t('entregables: any file type can be downloaded by a member (attachment, nosniff)', r.status === 200 && r.buf.toString().startsWith('#!/bin/sh') && /^attachment/.test(r.headers.get('content-disposition')) && r.headers.get('x-content-type-options') === 'nosniff');
t('entregables: non-member cannot download', (await call(`/files/c/${A}/download?path=${encodeURIComponent('entregables/TST-915/instalar.sh')}`, { who: 'colab' })).status === 403);
r = await up([['x.txt', 'x']], [{ project: 'Entregables', category: 'otros' }]);
t('an upload cannot land in the agents\' entregables folder', r.json.files[0].path.startsWith('entregables-proyecto/'), JSON.stringify(r.json));
r = await call(`/files/c/${A}/zip?dir=${encodeURIComponent('entregables/TST-915')}`);
const zipNames = []; for (let i = 0; i + 46 < r.buf.length; i++) if (r.buf.readUInt32LE(i) === 0x02014b50) { const n = r.buf.readUInt16LE(i + 28); zipNames.push(r.buf.subarray(i + 46, i + 46 + n).toString()); }
t('zip: whole deliverables folder streamed as one archive', r.status === 200 && r.headers.get('content-type') === 'application/zip' && zipNames.sort().join() === 'borrador-1/modelo.obj,final/plano.dwg,final/plano.dxf,instalar.sh' && r.buf.readUInt32LE(r.buf.length - 22) === 0x06054b50 && r.buf.includes(Buffer.from('AC1032 binario')), zipNames.join());
for (const d of ['../../repo1', '/etc', 'entregables/../../repo1', 'enlace', '.tmp']) t(`zip refused: ${d}`, [400, 404].includes((await call(`/files/c/${A}/zip?dir=${encodeURIComponent(d)}`)).status));
t('zip: non-member → 403; no temp files left', (await call(`/files/c/${A}/zip?dir=entregables/TST-915`, { who: 'colab' })).status === 403 && (await fs.readdir(path.join(docs, '.tmp'))).length === 0);

/* ── hygiene ── */
t('Paperclip was asked with the caller\'s cookie', seenCookies > 0);
t('logs carry no cookie or query string', logs.length > 20 && !logs.some((l) => /sess=|cookie|\?path=/.test(l)));
console.log(`\n${pass} passed, ${fail} failed`);
server.close(); stub.close();
await fs.rm(root, { recursive: true, force: true }); await fs.rm(outside, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
