// HTTP surface of the documents service. Every request (except /files/health) is authorised against
// Paperclip with the caller's own session cookie, which is forwarded once and never stored or logged.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { crc32 } from 'node:zlib';
import { once } from 'node:events';
import busboy from 'busboy';
import { Docs, DocError, MAX_FILE, MAX_FILES, CATEGORIES, GENERAL, ARCHIVE, DELIVERABLES } from './core.mjs';

const ZIP_MAX = 500 * 1024 * 1024;

/** Minimal streaming ZIP writer: method 0 (stored), UTF-8 names, sizes/CRC in data descriptors. */
async function zipTo(res, files) {
  const central = [];
  let offset = 0;
  const write = async (buf) => { offset += buf.length; if (!res.write(buf)) await once(res, 'drain'); };
  const dos = (iso) => { const d = new Date(iso); return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }; };
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const { time, date } = dos(f.mtime);
    const start = offset;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0808, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt16LE(name.length, 26);
    await write(Buffer.concat([local, name]));
    let crc = 0;
    let size = 0;
    for await (const chunk of createReadStream(f.abs)) { crc = crc32(chunk, crc); size += chunk.length; await write(chunk); }
    const desc = Buffer.alloc(16);
    desc.writeUInt32LE(0x08074b50, 0); desc.writeUInt32LE(crc >>> 0, 4); desc.writeUInt32LE(size, 8); desc.writeUInt32LE(size, 12);
    await write(desc);
    central.push({ name, time, date, crc, size, start });
  }
  const cdStart = offset;
  for (const c of central) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x0808, 8); h.writeUInt16LE(0, 10);
    h.writeUInt16LE(c.time, 12); h.writeUInt16LE(c.date, 14); h.writeUInt32LE(c.crc >>> 0, 16); h.writeUInt32LE(c.size, 20); h.writeUInt32LE(c.size, 24);
    h.writeUInt16LE(c.name.length, 28); h.writeUInt32LE(c.start, 42);
    await write(Buffer.concat([h, c.name]));
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10); end.writeUInt32LE(offset - cdStart, 12); end.writeUInt32LE(cdStart, 16);
  res.end(end);
}

const ROUTE = /^\/files\/c\/([A-Za-z0-9-]{1,64})\/(tree|upload|download|zip|move|archive|ws\/list|ws\/file|ws\/search|ws\/recent|ws\/resolve)$/;

/**
 * @param {{root:string, paperclip:string, originRegex:string, map?:Record<string,string>, docsDir?:Record<string,string>,
 *   containerPrefix?:string, log?:(line:string)=>void, uploadsPerMinute?:number}} cfg
 */
export async function createApp(cfg) {
  const docs = new Docs(cfg);
  await docs.init();
  const origins = new RegExp(`^(${cfg.originRegex})$`);
  const log = cfg.log ?? ((l) => console.log(l));
  const perMinute = cfg.uploadsPerMinute ?? 40;
  const recent = new Map(); // user id → upload timestamps (ms)

  const ask = async (cookie, p) => {
    const r = await fetch(`${cfg.paperclip}${p}`, { headers: { cookie, accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(8000) });
    let body = null;
    try { body = await r.json(); } catch { /* not json */ }
    return { status: r.status, body };
  };

  /** Session + company membership, both answered by Paperclip for this very cookie. */
  async function authorise(req, companyId, write) {
    const cookie = req.headers.cookie;
    if (!cookie) throw new DocError(401, 'Hace falta una sesión de Paperclip');
    const me = await ask(cookie, '/api/cli-auth/me');
    const userId = me.body?.userId;
    if (me.status !== 200 || typeof userId !== 'string' || !userId || me.body?.source === 'local_implicit') {
      throw new DocError(401, 'Hace falta una sesión de Paperclip');
    }
    // Company-scoped read: Paperclip answers 200 only to members of that company (assertCompanyAccess).
    const co = await ask(cookie, `/api/companies/${companyId}`);
    if (co.status === 401) throw new DocError(401, 'Hace falta una sesión de Paperclip');
    if (co.status !== 200 || co.body?.id !== companyId || typeof co.body?.issuePrefix !== 'string') {
      throw new DocError(403, 'No tienes acceso a esta empresa');
    }
    if (Array.isArray(me.body.companyIds) && !me.body.companyIds.includes(companyId)) throw new DocError(403, 'No tienes acceso a esta empresa');
    if (write && !me.body.isInstanceAdmin && Array.isArray(me.body.memberships)) {
      const m = me.body.memberships.find((x) => x?.companyId === companyId);
      if (!m || m.status !== 'active' || m.membershipRole === 'viewer') throw new DocError(403, 'Tu acceso a esta empresa es de solo lectura');
    }
    const name = String(me.body.user?.name || me.body.user?.email?.split('@')[0] || 'usuario').slice(0, 80);
    return { user: { id: userId, name }, key: co.body.issuePrefix };
  }

  function limit(userId) {
    const now = Date.now();
    const list = (recent.get(userId) ?? []).filter((t) => now - t < 60_000);
    if (list.length >= perMinute) throw new DocError(429, 'Demasiadas subidas seguidas: espera un minuto');
    list.push(now);
    recent.set(userId, list);
    if (recent.size > 500) for (const [k, v] of recent) if (!v.some((t) => now - t < 60_000)) recent.delete(k);
  }

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(JSON.stringify(body));
  };

  async function readJson(req) {
    if (!/^application\/json/i.test(req.headers['content-type'] ?? '')) throw new DocError(415, 'Se esperaba JSON');
    const chunks = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      if (n > 16384) throw new DocError(413, 'Petición demasiado grande');
      chunks.push(c);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new DocError(400, 'JSON no válido'); }
  }

  function upload(req, co, user) {
    return new Promise((resolve, reject) => {
      let bb;
      try {
        bb = busboy({ headers: req.headers, defParamCharset: 'utf8', limits: { fileSize: MAX_FILE, files: MAX_FILES, fields: 4, fieldSize: 65536, parts: MAX_FILES + 4 } });
      } catch { reject(new DocError(400, 'Se esperaba multipart/form-data')); return; }
      let meta = [];
      let i = 0;
      const jobs = [];
      let over = false;
      bb.on('field', (name, value) => {
        if (name !== 'meta') return;
        try { const m = JSON.parse(value); meta = Array.isArray(m) ? m : [m]; } catch { /* rules below apply defaults */ }
      });
      bb.on('file', (_field, stream, info) => {
        const m = meta[i++] ?? {};
        jobs.push(docs.store(co, stream, info.filename, m, user).then(
          (r) => ({ ok: true, ...r }),
          (e) => ({ ok: false, name: String(info.filename ?? '').slice(0, 200), status: e instanceof DocError ? e.status : 500, error: e instanceof DocError ? e.message : 'No se pudo guardar el archivo' }),
        ));
      });
      bb.on('filesLimit', () => { over = true; });
      bb.on('error', () => reject(new DocError(400, 'Subida interrumpida o mal formada')));
      req.on('aborted', () => bb.destroy(new Error('aborted')));
      bb.on('close', async () => {
        try {
          const done = await Promise.all(jobs);
          const stored = done.filter((d) => d.ok);
          if (stored.length) await docs.commit(co, (idx) => { for (const s of stored) idx.files[s.rel] = s.entry; });
          const files = done.map((d) => (d.ok
            ? { ok: true, path: d.rel, name: d.rel.split('/').pop(), renamed: d.renamed, size: d.entry.size, type: d.entry.type, containerPath: `${co.container}/${d.rel}` }
            : d));
          if (over) files.push({ ok: false, name: '', status: 413, error: `Máximo ${MAX_FILES} archivos por envío` });
          if (!files.length) reject(new DocError(400, 'No llegó ningún archivo'));
          else resolve({ files });
        } catch (e) { reject(e); }
      });
      req.pipe(bb);
    });
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/files/health') return json(res, 200, { ok: true });
    const m = ROUTE.exec(url.pathname);
    if (!m) throw new DocError(404, 'No existe');
    const [, companyId, action] = m;
    const write = action === 'upload' || action === 'move' || action === 'archive';
    if (req.method !== (write ? 'POST' : 'GET')) throw new DocError(405, 'Método no permitido');
    const origin = req.headers.origin;
    if ((origin && !origins.test(origin)) || (write && !origin)) throw new DocError(403, 'Origen no permitido');
    const who = await authorise(req, companyId, write);
    req.user = who.user.id;
    const co = await docs.company(who.key, write);

    if (action === 'tree') {
      const items = await docs.tree(co);
      return json(res, 200, { company: who.key, root: co.container, wsRoot: co.wsContainer, docsDir: co.sub, general: GENERAL, archive: ARCHIVE, categories: CATEGORIES, deliverables: DELIVERABLES, maxFile: MAX_FILE, maxFiles: MAX_FILES, items });
    }
    // Read-only workspace browser: listing, search and viewable files only; there is no write path here.
    if (action === 'ws/list') return json(res, 200, { dir: url.searchParams.get('dir') ?? '', root: co.wsContainer, entries: await docs.wsList(co, url.searchParams.get('dir') ?? '') });
    if (action === 'ws/search') return json(res, 200, { items: await docs.wsSearch(co, url.searchParams.get('q')) });
    if (action === 'ws/recent') return json(res, 200, { items: await docs.wsRecent(co) });
    if (action === 'ws/resolve') return json(res, 200, { root: co.wsContainer, paths: await docs.wsResolve(co, url.searchParams.getAll('p')) });
    if (action === 'download' || action === 'ws/file') {
      const f = action === 'download' ? await docs.file(co, url.searchParams.get('path')) : await docs.wsFile(co, url.searchParams.get('path'));
      const name = f.name ?? f.parts[f.parts.length - 1];
      res.writeHead(200, {
        'content-type': 'application/octet-stream', 'content-length': f.st.size,
        'content-disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'", 'cache-control': 'private, no-store',
      });
      createReadStream(f.abs).on('error', () => res.destroy()).pipe(res);
      return undefined;
    }
    if (action === 'zip') {
      // Zip built on the fly (stored, no compression, no temp files): a whole deliverables folder in one download.
      const dir = url.searchParams.get('dir') ?? '';
      const files = await docs.under(co, dir);
      const total = files.reduce((n, f) => n + f.size, 0);
      if (!files.length) throw new DocError(404, 'No hay archivos en esa carpeta');
      if (files.length > 2000 || total > ZIP_MAX) throw new DocError(413, 'Demasiado grande para descargarlo en un .zip (máximo 500 MB): descarga los archivos uno a uno');
      const name = `${dir.split('/').pop().replace(/[^\w.-]+/g, '_')}.zip`;
      res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${name}"`, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' });
      await zipTo(res, files);
      return undefined;
    }
    if (action === 'upload') {
      limit(who.user.id);
      return json(res, 200, await upload(req, co, who.user));
    }
    const body = await readJson(req);
    const to = action === 'move' ? await docs.move(co, body, who.user) : await docs.archive(co, body, who.user);
    return json(res, 200, { ok: true, path: to, containerPath: `${co.container}/${to}` });
  }

  const server = createServer((req, res) => {
    const started = Date.now();
    res.on('finish', () => log(`${new Date().toISOString()} ${req.method} ${(req.url ?? '').split('?')[0]} ${res.statusCode} ${Date.now() - started}ms${req.user ? ` u=${String(req.user).slice(0, 8)}` : ''}`));
    handle(req, res).catch((e) => {
      const status = e instanceof DocError ? e.status : 500;
      if (!(e instanceof DocError)) log(`error ${e?.code ?? ''} ${String(e?.message ?? e).slice(0, 200)}`);
      if (res.headersSent) { res.destroy(); return; }
      res.setHeader('connection', 'close');
      json(res, status, { error: e instanceof DocError ? e.message : 'Error interno del servicio de documentos' });
    });
  });
  server.requestTimeout = 15 * 60_000;
  server.headersTimeout = 30_000;
  return { server, docs };
}
