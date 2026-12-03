// Documents tree of each company: <workspaces>/<company dir>/docs/<proyecto>/<categoría>/<archivo>.
// Everything here works on paths that were validated component by component: no "..", no absolute paths,
// no symlink anywhere, never inside a git working tree, never in a dot-folder. Nothing is deleted and
// nothing is overwritten (files land with link(2), which fails if the name is taken).
import { promises as fs, createWriteStream, constants as C } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

export const MAX_FILE = 50 * 1024 * 1024;
export const MAX_FILES = 10;
export const CATEGORIES = ['requisitos', 'diseno', 'contratos', 'datos', 'manuales', 'evidencias', 'facturas', 'otros'];
export const GENERAL = '_general';
export const ARCHIVE = '_archivo';
/** Where agents leave the files they were asked to produce: docs/entregables/<KEY-N>/[sub/]<archivo>. */
export const DELIVERABLES = 'entregables';
const BLOCKED = new Set(('exe msi msix msp bat cmd com scr pif cpl sh bash zsh ksh csh fish ps1 psm1 vbs vbe wsf wsh hta apk aab xapk ipa ' +
  'dmg pkg deb rpm appimage run bin elf jar war lnk dll so dylib sys drv app command reg scf inf gadget').split(' '));

export class DocError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new DocError(400, m);

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** Human file name → safe single path component that keeps its extension. */
export function cleanName(raw) {
  let s = String(raw ?? '').normalize('NFC').replace(CONTROL, '');
  s = s.replace(/[\\/]/g, ' ').split(/[\\/]/).pop() ?? '';
  s = s.replace(/[<>:"|?*]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (!s) throw bad('Nombre de archivo vacío o no válido');
  const dot = s.lastIndexOf('.');
  let base = dot > 0 ? s.slice(0, dot) : s;
  let ext = dot > 0 ? s.slice(dot + 1).toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 12) : '';
  base = base.replace(/[.\s]+$/, '');
  const room = 120 - (ext ? ext.length + 1 : 0);
  while (Buffer.byteLength(base) > room) base = [...base].slice(0, -1).join('');
  base = base.trim();
  if (!base) throw bad('Nombre de archivo vacío o no válido');
  return ext ? `${base}.${ext}` : base;
}

export function extOf(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function blockedExt(name) {
  const parts = name.toLowerCase().split('.').slice(1).slice(-2);
  return parts.find((p) => BLOCKED.has(p)) ?? null;
}

/** Folder slug: ascii lowercase, digits and dashes only. */
export function slug(raw, max = 48) {
  return String(raw ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
}

/** Detected type from the first bytes. `exec` marks formats that are refused whatever their name says. */
export function sniff(buf) {
  const hex = buf.subarray(0, 8).toString('hex');
  const txt = buf.subarray(0, 512).toString('latin1');
  if (hex.startsWith('7f454c46')) return { type: 'ejecutable ELF', exec: true };
  if (hex.startsWith('4d5a')) return { type: 'ejecutable Windows', exec: true };
  if (/^(feedface|feedfacf|cefaedfe|cffaedfe)/.test(hex)) return { type: 'ejecutable macOS', exec: true };
  if (txt.startsWith('#!')) return { type: 'script', exec: true };
  if (txt.startsWith('%PDF')) return { type: 'pdf' };
  if (hex.startsWith('89504e47')) return { type: 'png' };
  if (hex.startsWith('ffd8ff')) return { type: 'jpeg' };
  if (txt.startsWith('GIF8')) return { type: 'gif' };
  if (hex.startsWith('504b0304') || hex.startsWith('504b0506')) return { type: 'zip/ooxml' };
  if (hex.startsWith('d0cf11e0')) return { type: 'office-ole' };
  if (hex.startsWith('1f8b')) return { type: 'gzip' };
  if (hex.startsWith('377abcaf')) return { type: '7z' };
  if (txt.startsWith('Rar!')) return { type: 'rar' };
  if (txt.slice(4, 8) === 'ftyp') return { type: 'mp4/mov' };
  if (txt.startsWith('RIFF')) return { type: txt.slice(8, 12) === 'WEBP' ? 'webp' : 'riff' };
  if (txt.startsWith('ID3')) return { type: 'mp3' };
  const head = txt.replace(/^\xef\xbb\xbf/, '').trimStart().slice(0, 64).toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && txt.toLowerCase().includes('<svg'))) return { type: 'svg' };
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) return { type: 'html' };
  if (buf.length === 0) return { type: 'vacío' };
  if (!buf.subarray(0, 512).includes(0)) return { type: 'texto' };
  return { type: 'binario' };
}

const lstat = (p) => fs.lstat(p).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));

function checkPart(p) {
  if (typeof p !== 'string' || !p || p === '.' || p === '..' || p.startsWith('.') || /[\\/\u0000]/.test(p) || p !== p.replace(CONTROL, '') ||
    Buffer.byteLength(p) > 255) throw bad('Ruta no permitida');
  return p;
}

/** Splits a relative path sent by a client. Absolute paths, "..", dot-names and empty parts are refused. */
export function splitRel(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 1024 || rel.startsWith('/') || rel.includes('\\')) throw bad('Ruta no permitida');
  return rel.normalize('NFC').split('/').map(checkPart);
}

async function assertNoGit(dir) {
  if (await lstat(path.join(dir, '.git'))) throw bad('Destino dentro de un repositorio git: no permitido');
}

/** Walks `parts` below `base` one component at a time, refusing symlinks, files and git trees. */
async function safeDir(base, parts, create) {
  let cur = base;
  for (const part of parts) {
    cur = path.join(cur, checkPart(part));
    let st = await lstat(cur);
    if (!st && create) {
      await fs.mkdir(cur, { mode: 0o755 }).catch((e) => { if (e.code !== 'EEXIST') throw e; });
      st = await lstat(cur);
    }
    if (!st) throw new DocError(404, 'La carpeta no existe');
    if (st.isSymbolicLink()) throw bad('Ruta no permitida: enlace simbólico');
    if (!st.isDirectory()) throw bad('Ruta no permitida');
    await assertNoGit(cur);
  }
  if ((await fs.realpath(cur)) !== cur) throw bad('Ruta no permitida');
  return cur;
}

export class Docs {
  /** @param {{root:string,map?:Record<string,string>,docsDir?:Record<string,string>,containerPrefix?:string}} o */
  constructor(o) {
    this.root = o.root;
    this.map = o.map ?? {};
    this.docsDir = o.docsDir ?? {};
    this.containerPrefix = (o.containerPrefix ?? '/paperclip/workspaces').replace(/\/+$/, '');
    this.locks = new Map();
  }

  async init() {
    this.root = await fs.realpath(this.root);
  }

  /** Company key (issue prefix) → { dir name, absolute docs root }. Creates <dir>/docs when missing. */
  async company(key, create = false) {
    if (!/^[A-Za-z0-9]{1,16}$/.test(String(key))) throw bad('Empresa no válida');
    const name = this.map[key] ?? this.map[key.toUpperCase()] ?? key.toLowerCase();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(name)) throw bad('Carpeta de empresa no válida');
    const sub = this.docsDir[key] ?? 'docs';
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(sub) || ['wt', 'tools'].includes(sub)) throw bad('Carpeta de documentos no válida');
    let missing = false;
    const ws = await safeDir(this.root, [name], create).catch((e) => {
      if (e instanceof DocError && e.status === 404) { missing = true; return path.join(this.root, name); }
      throw e;
    });
    if (missing) return { dir: name, ws, sub, missing, wsMissing: true, wsContainer: `${this.containerPrefix}/${name}`, docs: path.join(ws, sub), rel: `${name}/${sub}`, container: `${this.containerPrefix}/${name}/${sub}` };
    const docs = await safeDir(ws, [sub], create).catch((e) => {
      if (e instanceof DocError && e.status === 404) { missing = true; return path.join(ws, sub); }
      throw e;
    });
    return { dir: name, ws, sub, missing, wsContainer: `${this.containerPrefix}/${name}`, docs, rel: `${name}/${sub}`, container: `${this.containerPrefix}/${name}/${sub}` };
  }

  lock(key, fn) {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.locks.set(key, next.catch(() => {}));
    return next;
  }

  async tmpDir(co) {
    return safeDir(co.docs, ['.tmp'].map((x) => x), true).catch(async (e) => {
      // checkPart refuses dot-names coming from clients; the staging folder is ours.
      if (!(e instanceof DocError)) throw e;
      const p = path.join(co.docs, '.tmp');
      let st = await lstat(p);
      if (!st) { await fs.mkdir(p, { mode: 0o755 }).catch(() => {}); st = await lstat(p); }
      if (!st || st.isSymbolicLink() || !st.isDirectory()) throw bad('Carpeta temporal no válida');
      return p;
    });
  }

  async readIndex(co) {
    const p = path.join(co.docs, '.index.json');
    const st = await lstat(p);
    if (!st) return { version: 1, files: {} };
    if (!st.isFile()) throw new DocError(500, 'Índice no válido');
    try {
      const j = JSON.parse(await fs.readFile(p, 'utf8'));
      if (j && typeof j.files === 'object' && j.files) return j;
    } catch { /* fall through */ }
    await fs.rename(p, `${p}.corrupto-${Date.now()}`).catch(() => {});
    return { version: 1, files: {} };
  }

  async atomicWrite(co, name, text) {
    const tmp = path.join(await this.tmpDir(co), `${randomUUID()}.idx`);
    await fs.writeFile(tmp, text, { mode: 0o644, flag: 'wx' });
    await fs.rename(tmp, path.join(co.docs, name));
  }

  async walk(co) {
    const out = [];
    const rec = async (dir, rel, depth) => {
      if (depth > 6 || out.length >= 5000) return;
      let names;
      try { names = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const d of names.sort((a, b) => a.name.localeCompare(b.name, 'es'))) {
        if (d.name.startsWith('.') || d.isSymbolicLink()) continue;
        const r = rel ? `${rel}/${d.name}` : d.name;
        const abs = path.join(dir, d.name);
        if (d.isDirectory()) {
          if (await lstat(path.join(abs, '.git'))) continue;
          await rec(abs, r, depth + 1);
        } else if (d.isFile()) {
          if (!rel && d.name === 'INDEX.md') continue;
          const st = await lstat(abs);
          if (st) out.push({ path: r, size: st.size, mtime: st.mtime.toISOString() });
        }
      }
    };
    await rec(co.docs, '', 0);
    return out;
  }

  describe(co, f, meta) {
    const parts = f.path.split('/');
    const archived = parts[0] === ARCHIVE;
    const p = archived ? parts.slice(2) : parts;
    const m = meta ?? {};
    return {
      path: f.path, name: parts[parts.length - 1], size: f.size, mtime: f.mtime,
      project: p.length >= 3 ? p[0] : (m.project ?? GENERAL),
      projectName: m.projectName ?? null, projectId: m.projectId ?? null,
      category: p.length >= 3 ? p[1] : (m.category ?? 'otros'),
      uploader: m.uploader ?? null, uploadedAt: m.uploadedAt ?? null, ticket: m.ticket ?? null, note: m.note ?? null,
      type: m.type ?? null, original: m.original ?? null, archived, archivedOn: archived ? parts[1] ?? null : null,
      // Written straight to disk by an agent (no upload record), e.g. docs/entregables/<KEY-N>/...
      source: m.uploader ? 'persona' : 'agente',
      deliverable: !archived && p[0] === DELIVERABLES && p.length >= 3,
      ...(p[0] === DELIVERABLES && p.length >= 3 && /^[A-Za-z0-9]{1,16}-\d{1,9}$/.test(p[1]) ? { ticket: p[1].toUpperCase(), sub: p.slice(2, -1).join('/') || null } : {}),
      containerPath: `${co.container}/${f.path}`,
    };
  }

  async tree(co) {
    if (co.missing) return [];
    const [files, idx] = await Promise.all([this.walk(co), this.readIndex(co)]);
    // Agents write deliverables directly on disk: when what is there no longer matches what INDEX.md was
    // built from, rebuild the index (cheap signature: paths, sizes, mtimes).
    const sig = createHash('sha1').update(files.map((f) => `${f.path}|${f.size}|${f.mtime}`).join('\n')).digest('hex');
    if (idx.scan !== sig && files.length) {
      this.syncing ??= new Set();
      if (!this.syncing.has(co.docs)) {
        this.syncing.add(co.docs);
        this.commit(co, (i) => { i.scan = sig; }).catch(() => {}).finally(() => this.syncing.delete(co.docs));
      }
    }
    return files.map((f) => this.describe(co, f, idx.files[f.path]));
  }

  /** Files below a folder of the docs tree (for the zip download). Same rules as the listing. */
  async under(co, rel) {
    const parts = splitRel(rel);
    await safeDir(co.docs, parts, false);
    const prefix = `${parts.join('/')}/`;
    return (await this.walk(co)).filter((f) => f.path.startsWith(prefix)).map((f) => ({ ...f, abs: path.join(co.docs, f.path), name: f.path.slice(prefix.length) }));
  }

  /** Applies `mutate(index)` under the company lock, then rewrites the sidecar and INDEX.md atomically. */
  async commit(co, mutate) {
    return this.lock(co.docs, async () => {
      const idx = await this.readIndex(co);
      const result = await mutate(idx);
      const files = await this.walk(co);
      const present = new Set(files.map((f) => f.path));
      for (const k of Object.keys(idx.files)) if (!present.has(k)) delete idx.files[k];
      idx.version = 1;
      idx.scan = createHash('sha1').update(files.map((f) => `${f.path}|${f.size}|${f.mtime}`).join('\n')).digest('hex');
      idx.updatedAt = new Date().toISOString();
      await this.atomicWrite(co, '.index.json', JSON.stringify(idx, null, 1));
      await this.atomicWrite(co, 'INDEX.md', renderIndex(co, files.map((f) => this.describe(co, f, idx.files[f.path]))));
      return result;
    });
  }

  /** Links `src` into `dir` under `name`, or under "name (2).ext", "name (3).ext"… Never overwrites. */
  async place(src, dir, name) {
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let i = 1; i <= 201; i++) {
      const candidate = i === 1 ? name : i <= 200 ? `${base} (${i})${ext}` : `${base} ${Date.now()}${ext}`;
      try {
        await fs.link(src, path.join(dir, candidate));
        return candidate;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
    }
    throw new DocError(409, 'Demasiados archivos con el mismo nombre');
  }

  target(m) {
    const project = m?.project ? slug(m.project) : GENERAL;
    const category = slug(m?.category || 'otros', 32) || 'otros';
    return { project: project === DELIVERABLES ? `${DELIVERABLES}-proyecto` : project || GENERAL, category };
  }

  /**
   * Streams one upload to a staging file in the same filesystem and links it into place.
   * @param {import('node:stream').Readable & {truncated?:boolean}} stream
   */
  async store(co, stream, rawName, m, user) {
    let name;
    const drain = () => { stream.resume(); };
    try { name = cleanName(m?.name || rawName); } catch (e) { drain(); throw e; }
    const blocked = blockedExt(name) ?? blockedExt(cleanNameSafe(rawName));
    if (blocked) { drain(); throw new DocError(415, `Tipo de archivo no permitido (.${blocked}): no se aceptan ejecutables ni instaladores`); }
    let dir;
    const { project, category } = this.target(m);
    try { dir = await safeDir(co.docs, [project, category], true); } catch (e) { drain(); throw e; }
    const tmp = path.join(await this.tmpDir(co), `${randomUUID()}.part`);
    const hash = createHash('sha256');
    let size = 0;
    let head = Buffer.alloc(0);
    const out = createWriteStream(tmp, { flags: 'wx', mode: 0o600 });
    const discard = () => fs.unlink(tmp).catch(() => {});
    try {
      await new Promise((resolve, reject) => {
        stream.on('data', (c) => {
          size += c.length;
          hash.update(c);
          if (head.length < 512) head = Buffer.concat([head, c]).subarray(0, 512);
        });
        stream.on('error', reject);
        out.on('error', reject);
        out.on('finish', resolve);
        stream.pipe(out);
      });
      if (stream.truncated) throw new DocError(413, 'El archivo supera el máximo de 50 MB');
      const kind = sniff(head);
      if (kind.exec) throw new DocError(415, `Tipo de archivo no permitido (${kind.type}): no se aceptan ejecutables ni instaladores`);
      await fs.chmod(tmp, 0o644);
      // The folder may have been swapped while the bytes were arriving: validate it again right before use.
      dir = await safeDir(co.docs, [project, category], false);
      const finalName = await this.place(tmp, dir, name);
      const rel = `${project}/${category}/${finalName}`;
      const entry = {
        original: String(rawName ?? '').normalize('NFC').replace(CONTROL, '').slice(0, 200), project, category,
        projectName: str(m?.projectName, 120), projectId: str(m?.projectId, 64), ticket: ticketKey(m?.ticket),
        note: str(m?.note, 300), type: kind.type, size, sha256: hash.digest('hex'),
        uploader: user, uploadedAt: new Date().toISOString(),
      };
      return { rel, entry, renamed: finalName !== name };
    } finally {
      await discard();
    }
  }

  /** Existing regular file addressed by a client-supplied relative path. */
  async file(co, rel) {
    const parts = splitRel(rel);
    if (parts.length === 1 && parts[0] === 'INDEX.md') {
      return { abs: path.join(co.docs, 'INDEX.md'), parts, st: await lstat(path.join(co.docs, 'INDEX.md')) ?? notFound() };
    }
    const dir = await safeDir(co.docs, parts.slice(0, -1), false);
    const abs = path.join(dir, parts[parts.length - 1]);
    const st = await lstat(abs);
    if (!st) notFound();
    if (st.isSymbolicLink() || !st.isFile()) throw bad('Ruta no permitida');
    return { abs, parts, st };
  }

  async relocate(co, from, destParts, name, note) {
    const src = await this.file(co, from);
    if (src.parts.length === 1) throw bad('Ese archivo no se puede mover');
    const dir = await safeDir(co.docs, destParts, true);
    const finalName = await this.place(src.abs, dir, name);
    await fs.unlink(src.abs); // second half of the move: the content already lives under the new name
    const to = [...destParts, finalName].join('/');
    await this.commit(co, (idx) => {
      const prev = idx.files[src.parts.join('/')] ?? {};
      delete idx.files[src.parts.join('/')];
      idx.files[to] = { ...prev, ...note, history: [...(prev.history ?? []), { from: src.parts.join('/'), at: new Date().toISOString(), by: note.by }].slice(-20) };
      delete idx.files[to].by;
    });
    return to;
  }

  async move(co, body, user) {
    const src = splitRel(body?.from);
    const { project, category } = this.target(body);
    const name = cleanName(body?.name || src[src.length - 1]);
    const blocked = blockedExt(name);
    if (blocked) throw new DocError(415, `Tipo de archivo no permitido (.${blocked})`);
    const note = { project, category, by: user.name };
    if (body?.projectName !== undefined) note.projectName = str(body.projectName, 120);
    if (body?.projectId !== undefined) note.projectId = str(body.projectId, 64);
    return this.relocate(co, body.from, [project, category], name, note);
  }

  async archive(co, body, user) {
    const src = splitRel(body?.path);
    if (src[0] === ARCHIVE) throw bad('El documento ya está archivado');
    if (src.length < 2) throw bad('Ese archivo no se puede archivar');
    const day = new Date().toISOString().slice(0, 10);
    return this.relocate(co, body.path, [ARCHIVE, day, ...src.slice(0, -1)].slice(0, 6), src[src.length - 1],
      { archivedAt: new Date().toISOString(), archivedBy: user.name, by: user.name });
  }
}

function notFound() { throw new DocError(404, 'El documento no existe'); }
function cleanNameSafe(n) { try { return cleanName(n); } catch { return ''; } }
function str(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFC').replace(CONTROL, ' ').trim().slice(0, max);
  return s || null;
}
function ticketKey(v) {
  return typeof v === 'string' && /^[A-Za-z0-9]{1,16}-\d{1,9}$/.test(v) ? v.toUpperCase() : null;
}

const cell = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|').replace(/[<>`]/g, '').trim() || '—';
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function renderIndex(co, items) {
  const row = (d) => `| \`${co.container}/${d.path.replace(/[`|\r\n]/g, '')}\` | ${cell(d.note ?? d.type)} | ${cell(d.projectName ?? d.project)} | ${cell(d.category)} | ${cell(d.ticket)} | ${cell(d.uploader?.name ?? 'agente')} | ${cell((d.uploadedAt ?? d.mtime).slice(0, 10))} | ${kb(d.size)} |`;
  const head = '| Ruta | Qué es | Proyecto | Categoría | Ticket | Origen | Fecha | Tamaño |\n|---|---|---|---|---|---|---|---|';
  const live = items.filter((d) => !d.archived);
  const old = items.filter((d) => d.archived);
  return [
    '# Documentos de la empresa', '',
    'Archivos subidos por las personas del equipo desde la app (Bosque de agentes) para que los agentes los usen.',
    `Estructura: \`${co.container}/<proyecto>/<categoría>/<archivo>\`; \`${GENERAL}\` = sin proyecto; \`${ARCHIVE}/<fecha>/\` = retirados.`,
    `Entregables de los agentes: \`${co.container}/${DELIVERABLES}/<TICKET>/[subcarpeta/]<archivo>\` (cualquier tipo de archivo; aparecen aquí solos).`,
    'Este archivo se regenera solo en cada cambio: no lo edites a mano. Los agentes pueden leer estos documentos; no los muevan ni los borren.', '',
    `## Vigentes (${live.length})`, '', live.length ? [head, ...live.map(row)].join('\n') : '_Todavía no hay documentos._', '',
    ...(old.length ? [`## Archivados (${old.length})`, '', head, ...old.map(row), ''] : []),
    `_Actualizado: ${new Date().toISOString()}_`, '',
  ].join('\n');
}

/* ───────────── read-only workspace browser ───────────── */

export const TEXT_EXT = ['md', 'markdown', 'txt', 'csv', 'json', 'yaml', 'yml', 'log'];
export const MEDIA_EXT = ['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'];
export const MAX_TEXT = 2 * 1024 * 1024;
export const MAX_MEDIA = 25 * 1024 * 1024;
// 3D models, their materials/buffers/textures, and 2D CAD drawings: parsed by the browser's viewers, never executed.
export const MODEL_EXT = ['obj', 'mtl', 'glb', 'gltf', 'bin', 'stl', 'dxf'];
export const MAX_MODEL = 60 * 1024 * 1024;
const wsMax = (kind) => (kind === 'text' ? MAX_TEXT : kind === 'model' ? MAX_MODEL : MAX_MEDIA);
const DENY_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'out', 'target', 'coverage', '__pycache__', 'venv', 'pods', 'deriveddata', 'obj', 'bower_components', 'secrets', 'secret', 'credentials', 'private', 'keys', 'certs', 'ssh']);
const DENY_NAME = /secret|credential|token|passw|private[-_ ]?key|api[-_ ]?key|apikey|keystore|htpasswd|\.env(\.|$)|^env$|^id_[a-z0-9]+|\.(pem|key|p12|pfx|jks|crt|cer|der|kdbx|gpg|asc|ovpn|ppk)(\.|$)/i;

/** Deny by default: dot-names, dependency/build folders, the root tools/ folder and anything that smells of a secret. */
export function wsVisible(name, depth, isDir) {
  if (typeof name !== 'string' || !name || name.startsWith('.') || /[\\/\u0000]/.test(name)) return false;
  if (DENY_NAME.test(name)) return false;
  if (isDir && DENY_DIRS.has(name.toLowerCase())) return false;
  if (depth === 0 && name.toLowerCase() === 'tools') return false;
  return true;
}
export function wsKind(name) {
  const e = extOf(name);
  return TEXT_EXT.includes(e) ? 'text' : MEDIA_EXT.includes(e) ? 'media' : MODEL_EXT.includes(e) ? 'model' : null;
}

function wsParts(rel) {
  const parts = splitRel(rel);
  parts.forEach((p, i) => { if (!wsVisible(p, i, i < parts.length - 1)) throw new DocError(403, 'Esa ruta no se puede ver desde aquí'); });
  return parts;
}

/** Plain walk without following anything: every component must be a real directory inside the company root. */
async function wsDir(co, parts) {
  let cur = co.ws;
  for (const p of parts) {
    cur = path.join(cur, p);
    const st = await lstat(cur);
    if (!st) throw new DocError(404, 'No existe');
    if (st.isSymbolicLink() || !st.isDirectory()) throw new DocError(403, 'Esa ruta no se puede ver desde aquí');
  }
  const real = await fs.realpath(cur);
  if (real !== cur || (real !== co.ws && !real.startsWith(co.ws + path.sep))) throw new DocError(403, 'Esa ruta no se puede ver desde aquí');
  return cur;
}

Object.assign(Docs.prototype, {
  async wsList(co, rel) {
    if (co.wsMissing && !rel) return [];
    const parts = rel ? wsParts(rel) : [];
    parts.forEach((p, i) => { if (!wsVisible(p, i, true)) throw new DocError(403, 'Esa ruta no se puede ver desde aquí'); });
    const dir = await wsDir(co, parts);
    const out = [];
    for (const d of await fs.readdir(dir, { withFileTypes: true })) {
      if (d.isSymbolicLink() || !(d.isDirectory() || d.isFile()) || !wsVisible(d.name, parts.length, d.isDirectory())) continue;
      const st = await lstat(path.join(dir, d.name));
      if (!st) continue;
      out.push(d.isDirectory()
        ? { name: d.name, kind: 'dir', mtime: st.mtime.toISOString() }
        : { name: d.name, kind: 'file', size: st.size, mtime: st.mtime.toISOString(), viewable: !!wsKind(d.name) && st.size <= wsMax(wsKind(d.name)) });
      if (out.length >= 2000) break;
    }
    out.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'es') : a.kind === 'dir' ? -1 : 1));
    return out;
  },

  async wsFile(co, rel) {
    const parts = wsParts(rel);
    const name = parts[parts.length - 1];
    const kind = wsKind(name);
    if (!kind) throw new DocError(415, 'Ese tipo de archivo no es visible aquí');
    const dir = await wsDir(co, parts.slice(0, -1));
    const abs = path.join(dir, name);
    const st = await lstat(abs);
    if (!st) throw new DocError(404, 'El archivo no existe');
    if (st.isSymbolicLink() || !st.isFile()) throw new DocError(403, 'Esa ruta no se puede ver desde aquí');
    if (st.size > wsMax(kind)) throw new DocError(413, 'El archivo es demasiado grande para verlo aquí');
    return { abs, st, name, kind };
  },

  /** Flat list of viewable files of the company (paths only), cached briefly: feeds search, recents and path resolution. */
  async wsIndex(co) {
    if (co.wsMissing) return [];
    this.wsCache ??= new Map();
    const hit = this.wsCache.get(co.ws);
    if (hit && Date.now() - hit.at < 20_000) return hit.files;
    const files = [];
    let visited = 0;
    const rec = async (dir, rel, depth) => {
      if (depth > 9 || visited > 60_000) return;
      let names;
      try { names = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const d of names) {
        visited++;
        if (d.isSymbolicLink() || !wsVisible(d.name, depth, d.isDirectory())) continue;
        const r = rel ? `${rel}/${d.name}` : d.name;
        if (d.isDirectory()) await rec(path.join(dir, d.name), r, depth + 1);
        else if (d.isFile() && wsKind(d.name)) {
          const st = await lstat(path.join(dir, d.name));
          if (st) files.push({ path: r, size: st.size, mtime: st.mtime.toISOString() });
        }
      }
    };
    await rec(co.ws, '', 0);
    this.wsCache.set(co.ws, { at: Date.now(), files });
    return files;
  },

  async wsSearch(co, q) {
    const needle = String(q ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().slice(0, 80);
    if (needle.length < 2) return [];
    const words = needle.split(/\s+/);
    const norm = (s) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return (await this.wsIndex(co)).filter((f) => { const n = norm(f.path); return words.every((w) => n.includes(w)); })
      .sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, 60);
  },

  async wsRecent(co) {
    return (await this.wsIndex(co)).filter((f) => /\.(md|markdown)$/i.test(f.path)).sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, 40);
  },

  /** Paths seen in comments/transcripts → workspace-relative path when they resolve to exactly one viewable file. */
  async wsResolve(co, list) {
    const files = await this.wsIndex(co);
    const set = new Set(files.map((f) => f.path));
    const out = {};
    for (const raw of list.slice(0, 40)) {
      if (typeof raw !== 'string' || raw.length > 400) continue;
      let p = raw.normalize('NFC').replace(/^file:\/\//, '');
      const prefix = `${co.wsContainer}/`;
      if (p.startsWith(prefix)) p = p.slice(prefix.length);
      else if (p.startsWith('/')) { out[raw] = null; continue; }
      p = p.replace(/^\.\//, '');
      if (p.split('/').some((x) => x === '..' || x === '')) { out[raw] = null; continue; }
      if (set.has(p)) { out[raw] = p; continue; }
      const hits = files.filter((f) => f.path.endsWith(`/${p}`));
      out[raw] = hits.length === 1 ? hits[0].path : null;
    }
    return out;
  },
});
