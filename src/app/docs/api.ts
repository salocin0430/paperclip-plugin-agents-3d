// Client of the documents service (/files/, same origin; authorised by the Paperclip session cookie that the
// browser attaches by itself) and its in-memory twin for ?mock=1.
import { useStore } from '../state/store';
import { getServicesBase } from '../util/env';
import { slug } from './state';
import { cadSamples, cadTicketKey } from '../cad/samples';

export interface DocItem {
  path: string;
  name: string;
  size: number;
  mtime: string;
  project: string;
  projectName: string | null;
  category: string;
  uploader: { id: string; name: string } | null;
  uploadedAt: string | null;
  ticket: string | null;
  note: string | null;
  type: string | null;
  archived: boolean;
  /** Path as the agents see it. */
  containerPath: string;
  /** 'agente' = written straight to disk by an agent; 'persona' = uploaded from the app. */
  source?: 'agente' | 'persona';
  /** Lives under docs/entregables/<TICKET>/ (what an agent was asked to produce). */
  deliverable?: boolean;
  /** Sub-folder inside the ticket's deliverables (e.g. "borrador-1"). */
  sub?: string | null;
}
export interface DocTree {
  root: string;
  wsRoot: string;
  docsDir: string;
  categories: string[];
  maxFile: number;
  maxFiles: number;
  items: DocItem[];
}
export interface WsEntry { name: string; kind: 'dir' | 'file'; size?: number; mtime: string; viewable?: boolean }
export interface WsHit { path: string; size: number; mtime: string }
export interface UploadMeta { project?: string | null; projectName?: string | null; projectId?: string | null; category: string; name: string; ticket?: string | null; note?: string | null }
export interface Uploaded { path: string; name: string; containerPath: string; renamed: boolean; type: string | null }
export interface MoveDest { project?: string | null; projectName?: string | null; projectId?: string | null; category: string; name?: string }

export class DocsError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export interface DocsApi {
  kind: 'real' | 'mock';
  tree(companyId: string): Promise<DocTree>;
  upload(companyId: string, file: File, meta: UploadMeta, onProgress: (fraction: number) => void): Promise<Uploaded>;
  move(companyId: string, from: string, dest: MoveDest): Promise<{ path: string }>;
  archive(companyId: string, path: string): Promise<{ path: string }>;
  wsList(companyId: string, dir: string): Promise<WsEntry[]>;
  wsSearch(companyId: string, q: string): Promise<WsHit[]>;
  wsRecent(companyId: string): Promise<WsHit[]>;
  wsResolve(companyId: string, paths: string[]): Promise<Record<string, string | null>>;
  /** Raw bytes of a viewable workspace file. The caller decides how to show them. */
  wsBlob(companyId: string, path: string): Promise<Blob>;
  /** Mock only: the file as a download (no viewing allow-list), like the service's docs download. */
  rawBlob?(companyId: string, path: string): Promise<Blob>;
  /** Downloads a whole folder of the docs tree as one .zip. */
  zip(companyId: string, dir: string): Promise<void>;
}

const base = (): string => `${getServicesBase() ?? ''}/files`;
const enc = encodeURIComponent;

async function fail(res: Response): Promise<never> {
  let message = res.status === 401 ? 'Hace falta una sesión de Paperclip' : `Error ${res.status}`;
  try {
    const j = (await res.json()) as { error?: string };
    if (j?.error) message = j.error;
  } catch { /* not json */ }
  throw new DocsError(message, res.status);
}
async function get<T>(path: string): Promise<T> {
  let res: Response;
  try { res = await fetch(`${base()}${path}`, { credentials: 'include', headers: { accept: 'application/json' } }); } catch { throw new DocsError('No se pudo contactar el servicio de documentos', 0); }
  if (!res.ok) return fail(res);
  return (await res.json()) as T;
}
async function post<T>(path: string, body: unknown): Promise<T> {
  let res: Response;
  try { res = await fetch(`${base()}${path}`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); } catch { throw new DocsError('No se pudo contactar el servicio de documentos', 0); }
  if (!res.ok) return fail(res);
  return (await res.json()) as T;
}

const real: DocsApi = {
  kind: 'real',
  tree: (c) => get<DocTree>(`/c/${enc(c)}/tree`),
  upload: (c, file, meta, onProgress) =>
    new Promise<Uploaded>((resolve, reject) => {
      const fd = new FormData();
      // The service reads the destination before the bytes: meta goes first.
      fd.append('meta', JSON.stringify([meta]));
      fd.append('file', file, file.name);
      const xhr = new XMLHttpRequest();
      xhr.withCredentials = true;
      xhr.open('POST', `${base()}/c/${enc(c)}/upload`);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      xhr.onerror = () => reject(new DocsError('Se cortó la conexión durante la subida', 0));
      xhr.onload = () => {
        let j: { error?: string; files?: Array<Uploaded & { ok: boolean; error?: string; status?: number }> } = {};
        try { j = JSON.parse(xhr.responseText) as typeof j; } catch { /* not json (e.g. nginx 413) */ }
        const f = j.files?.[0];
        if (xhr.status === 200 && f?.ok) resolve(f);
        else reject(new DocsError(f?.error ?? j.error ?? (xhr.status === 413 ? 'El archivo supera el máximo permitido' : `Error ${xhr.status}`), f?.status ?? xhr.status));
      };
      xhr.send(fd);
    }),
  move: (c, from, dest) => post(`/c/${enc(c)}/move`, { from, ...dest }),
  archive: (c, path) => post(`/c/${enc(c)}/archive`, { path }),
  wsList: async (c, dir) => (await get<{ entries: WsEntry[] }>(`/c/${enc(c)}/ws/list?dir=${enc(dir)}`)).entries,
  wsSearch: async (c, q) => (await get<{ items: WsHit[] }>(`/c/${enc(c)}/ws/search?q=${enc(q)}`)).items,
  wsRecent: async (c) => (await get<{ items: WsHit[] }>(`/c/${enc(c)}/ws/recent`)).items,
  wsResolve: async (c, paths) => (paths.length ? (await get<{ paths: Record<string, string | null> }>(`/c/${enc(c)}/ws/resolve?${paths.map((p) => `p=${enc(p)}`).join('&')}`)).paths : {}),
  wsBlob: async (c, path) => {
    let res: Response;
    try { res = await fetch(`${base()}/c/${enc(c)}/ws/file?path=${enc(path)}`, { credentials: 'include' }); } catch { throw new DocsError('No se pudo contactar el servicio de documentos', 0); }
    if (!res.ok) return fail(res);
    return res.blob();
  },
  zip: async (c, dir) => {
    const a = document.createElement('a');
    a.href = `${base()}/c/${enc(c)}/zip?dir=${enc(dir)}`;
    a.download = `${dir.split('/').pop()}.zip`;
    document.body.append(a);
    a.click();
    a.remove();
  },
};

/* ───────────── mock ───────────── */

interface MockFile { data: string | Uint8Array; mtime: string; meta?: Partial<DocItem> }
const worlds = new Map<string, Map<string, MockFile>>();
const BLOCKED = /\.(exe|msi|bat|cmd|com|scr|sh|ps1|apk|dmg|pkg|jar|deb|rpm|appimage)$/i;
const HIDDEN = /(^|\/)(\.|node_modules\/|vendor\/|dist\/|build\/)|secret|credential|token|\.(pem|key|env)$|(^|\/)tools\//i;
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const svg = (label: string, color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="300" viewBox="0 0 640 300"><rect width="640" height="300" rx="14" fill="${color}"/><g fill="#fff" font-family="sans-serif"><rect x="40" y="60" width="150" height="70" rx="8" fill="#ffffff33"/><rect x="245" y="60" width="150" height="70" rx="8" fill="#ffffff33"/><rect x="450" y="60" width="150" height="70" rx="8" fill="#ffffff33"/><path d="M190 95h55M395 95h55" stroke="#fff" stroke-width="3"/><text x="115" y="100" text-anchor="middle" font-size="16">Navegador</text><text x="320" y="100" text-anchor="middle" font-size="16">API</text><text x="525" y="100" text-anchor="middle" font-size="16">Base de datos</text><text x="320" y="220" text-anchor="middle" font-size="26">${label}</text></g></svg>`;
const PNG = Uint8Array.from(atob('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'), (c) => c.charCodeAt(0));

const GUIDE = `---
titulo: Guía de frontend
responsable: Aurora
version: 2.3
---

# Guía de frontend

Cómo construimos las pantallas del **Portal Clientes**. Léela antes de tocar el código[^1].

> [!NOTE]
> Esta guía la mantienen los agentes de frontend. Si algo no coincide con el repositorio, gana el repositorio.

## Arquitectura

![Diagrama de arquitectura](img/arquitectura.svg "Las tres capas")

\`\`\`mermaid
flowchart LR
  A[Pantalla] --> B{¿Tiene caché?}
  B -- sí --> C[Mostrar]
  B -- no --> D[Pedir a la API] --> C
\`\`\`

## Convenciones

| Tema | Regla | Ejemplo |
|---|---|---|
| Componentes | Un archivo por componente | \`TicketCard.tsx\` |
| Estado | Nada global salvo sesión | \`useSession()\` |
| Estilos | Variables, sin colores sueltos | \`var(--verde)\` |

- [x] Lint sin avisos
- [x] Pruebas de humo en verde
- [ ] Revisión de accesibilidad ~~opcional~~ obligatoria

### Ejemplo

\`\`\`ts
export async function cargarTickets(empresa: string): Promise<Ticket[]> {
  const res = await fetch(\`/api/empresas/\${empresa}/tickets\`);
  if (!res.ok) throw new Error('No se pudo cargar');
  return (await res.json()) as Ticket[];
}
\`\`\`

## Capturas

![Captura de la lista](img/captura.png)

## Más

- Decisión de arquitectura: [ADR-001 — Caché en el cliente](adr/ADR-001.md)
- Datos de ejemplo: [clientes.csv](../../datos/clientes.csv)
- Referencia externa: <https://developer.mozilla.org/es/>

![Imagen de fuera](https://example.com/rastreador.png)

[^1]: Y vuelve a leerla cuando cambie de versión.
`;
const ADR = `# ADR-001 — Caché en el cliente

**Estado:** aceptada · **Fecha:** 2026-11-12

## Contexto

La lista de tickets tarda en cargar con conexiones lentas.

## Decisión

Guardar la última respuesta en memoria y refrescar en segundo plano.

## Consecuencias

1. La pantalla abre al instante.
2. Puede mostrar datos de hace unos segundos.

Volver a la [guía de frontend](<../Guía de frontend.md#convenciones>).
`;
const HOSTILE = `# Prueba hostil

<script>window.__pwned = 1</script>
<img src=x onerror="window.__pwned = 2">
<iframe src="https://example.com"></iframe>
<svg onload="window.__pwned = 3"><script>window.__pwned = 4</script></svg>

[enlace js](javascript:window.__pwned=5) · [enlace data](data:text/html,<script>window.__pwned=6</script>)

![fuga](../../../.env) ![fuga2](../../../../../etc/passwd) ![svg hostil](img/hostil.svg)

![data](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9IndpbmRvdy5fX3B3bmVkPTciLz4=)

<a href="#" onclick="window.__pwned = 8">clic</a>

<style>body { display: none }</style>

Texto normal después: **sigue funcionando**.
`;

function seed(companyId: string): Map<string, MockFile> {
  const m = new Map<string, MockFile>();
  const data = useStore.getState().data;
  const projects = data && data.company.id === companyId ? data.projects : [];
  const key = data?.company.key ?? 'DOC';
  const p0 = projects[0]?.name ?? 'Proyecto';
  const p1 = projects[1]?.name ?? p0;
  const s0 = slug(p0);
  const s1 = slug(p1);
  const up = (name: string, min: number) => ({ uploader: { id: 'mock-user', name }, uploadedAt: ago(min) });
  m.set(`docs/${s0}/manuales/Guía de frontend.md`, { data: GUIDE, mtime: ago(90), meta: { projectName: p0, note: 'Convenciones del frontend', type: 'texto', ...up('Aurora', 90) } });
  m.set(`docs/${s0}/manuales/adr/ADR-001.md`, { data: ADR, mtime: ago(300), meta: { projectName: p0, type: 'texto' } });
  m.set(`docs/${s0}/manuales/img/arquitectura.svg`, { data: svg('Arquitectura', '#2f6f4f'), mtime: ago(300) });
  m.set(`docs/${s0}/manuales/img/captura.png`, { data: PNG, mtime: ago(300) });
  m.set(`docs/${s0}/manuales/img/hostil.svg`, { data: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40" onload="window.__pwned=9"><script>window.__pwned=10</script><rect width="80" height="40" fill="#a33"/></svg>', mtime: ago(300) });
  m.set(`docs/${s0}/requisitos/Requisitos del portal v2.pdf`, { data: '%PDF-1.4\n% documento de demostración\n', mtime: ago(1500), meta: { projectName: p0, ticket: `${key}-103`, note: 'Requisitos firmados por el cliente', type: 'pdf', ...up('Marta', 1500) } });
  m.set(`docs/${s0}/datos/clientes.csv`, { data: 'cliente,ciudad,tickets\nAcme,Bogotá,12\nGlobex,Medellín,7\nInitech,Cali,3\n', mtime: ago(700), meta: { projectName: p0, type: 'texto', ...up('Marta', 700) } });
  m.set(`docs/${s1}/contratos/Contrato marco 2026.pdf`, { data: '%PDF-1.4\n', mtime: ago(4000), meta: { projectName: p1, type: 'pdf', note: 'Contrato marco', ...up('Marta', 4000) } });
  m.set(`docs/${s1}/evidencias/Informe de QA.md`, { data: `# Informe de QA — ${p1}\n\n| Caso | Resultado |\n|---|---|\n| Alta de factura | ✅ |\n| Anulación | ❌ falla con IVA 0 |\n\n## Pendiente\n\n- Repetir la anulación tras el arreglo.\n`, mtime: ago(25), meta: { projectName: p1, ticket: `${key}-104`, type: 'texto', ...up('Bruno', 25) } });
  m.set('docs/_general/otros/Prueba hostil.md', { data: HOSTILE, mtime: ago(5000), meta: { type: 'texto', note: 'Markdown malicioso de prueba' } });
  m.set('docs/_general/otros/Tabla enorme.md', { data: `# Tabla enorme\n\n| n | a | b | c |\n|---|---|---|---|\n${Array.from({ length: 3000 }, (_, i) => `| ${i} | ${'x'.repeat(12)} | ${i * 7} | fila ${i} |`).join('\n')}\n`, mtime: ago(6000), meta: { type: 'texto' } });
  // Deliverables: what agents were asked to produce, written by them straight into docs/entregables/<TICKET>/.
  const child = data?.tickets.find((t) => t.parentKey === `${key}-103`)?.key ?? `${key}-117`;
  m.set(`docs/entregables/${key}-103/borrador-1/Informe de alcance.md`, { data: `# Informe de alcance (borrador 1)\n\nPrimera versión.\n\n- Alcance: modo sin conexión\n- Riesgos: sincronización\n`, mtime: ago(600) });
  m.set(`docs/entregables/${key}-103/final/Informe de alcance.md`, { data: `# Informe de alcance\n\nVersión final revisada.\n\n| Tema | Decisión |\n|---|---|\n| Caché | En el cliente |\n| Sincronización | Al reconectar |\n`, mtime: ago(35) });
  m.set(`docs/entregables/${key}-103/final/estimacion.csv`, { data: 'tarea,dias\nCaché,3\nSincronización,5\nPruebas,2\n', mtime: ago(34) });
  m.set(`docs/entregables/${key}-103/final/instalar.sh`, { data: '#!/bin/sh\necho "script de ejemplo"\n', mtime: ago(33) });
  m.set(`docs/entregables/${child}/pruebas.md`, { data: `# Pruebas de ${child}\n\nTodo en verde.\n`, mtime: ago(20) });
  // 3D / CAD deliverables (viewer samples) of another main ticket.
  const cad = cadTicketKey(data?.tickets ?? [], key);
  for (const [p, d, min] of cadSamples(PNG)) m.set(`docs/entregables/${cad}/${p}`, { data: d, mtime: ago(min) });
  m.set('portal/README.md', { data: `# Portal\n\nRepositorio del portal. La documentación vive en [docs/arquitectura.md](docs/arquitectura.md).\n\n\`\`\`bash\nnpm install\nnpm run dev\n\`\`\`\n`, mtime: ago(60) });
  m.set('portal/docs/arquitectura.md', { data: '# Arquitectura del portal\n\nTres capas: interfaz, API y datos.\n\n## Despliegue\n\nContenedores detrás de un proxy.\n', mtime: ago(12) });
  m.set('portal/src/main.ts', { data: 'console.log("hola")', mtime: ago(12) });
  m.set('portal/config.json', { data: '{\n  "entorno": "pruebas",\n  "reintentos": 3\n}\n', mtime: ago(900) });
  m.set('portal/.env', { data: 'CLAVE=no-visible', mtime: ago(900) });
  m.set('qa_reports/2026-11-27-regresion.md', { data: '# Regresión del 27 de noviembre\n\nTodo en verde salvo el caso de anulación.\n', mtime: ago(40) });
  return m;
}
const world = (c: string): Map<string, MockFile> => {
  let w = worlds.get(c);
  if (!w) {
    // The sample documents are named after the company's projects: wait until that company is loaded.
    if (useStore.getState().data?.company.id !== c) return new Map();
    worlds.set(c, (w = seed(c)));
  }
  return w;
};
const wait = <T,>(v: T, ms = 120): Promise<T> => new Promise((r) => setTimeout(() => r(v), ms));
const size = (f: MockFile) => (typeof f.data === 'string' ? new TextEncoder().encode(f.data).length : f.data.length);
const ROOT = (c: string) => `/paperclip/workspaces/${(useStore.getState().data?.company.id === c ? useStore.getState().data?.company.key : c)?.toLowerCase() ?? 'demo'}`;

function mockItems(c: string): DocItem[] {
  const out: DocItem[] = [];
  for (const [p, f] of world(c)) {
    if (!p.startsWith('docs/') || /\/(img|adr)\//.test(p) && !f.meta?.uploader && !p.endsWith('.md')) continue;
    const rel = p.slice(5);
    const parts = rel.split('/');
    const archived = parts[0] === '_archivo';
    const q = archived ? parts.slice(2) : parts;
    out.push({
      path: rel, name: parts[parts.length - 1]!, size: size(f), mtime: f.mtime, project: q[0] ?? '_general', projectName: f.meta?.projectName ?? null, category: q[1] ?? 'otros',
      uploader: f.meta?.uploader ?? null, uploadedAt: f.meta?.uploadedAt ?? null, ticket: q[0] === 'entregables' && q.length >= 3 ? q[1]! : f.meta?.ticket ?? null, note: f.meta?.note ?? null, type: f.meta?.type ?? null, archived,
      containerPath: `${ROOT(c)}/docs/${rel}`, source: f.meta?.uploader ? 'persona' : 'agente', deliverable: !archived && q[0] === 'entregables' && q.length >= 3, sub: q[0] === 'entregables' ? q.slice(2, -1).join('/') || null : null,
    });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path, 'es'));
}
function freeName(w: Map<string, MockFile>, dir: string, name: string): string {
  const dot = name.lastIndexOf('.');
  const b = dot > 0 ? name.slice(0, dot) : name;
  const e = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; ; i++) {
    const n = i === 1 ? name : `${b} (${i})${e}`;
    if (!w.has(`${dir}/${n}`)) return n;
  }
}

const mock: DocsApi = {
  kind: 'mock',
  tree: (c) => wait({ root: `${ROOT(c)}/docs`, wsRoot: ROOT(c), docsDir: 'docs', categories: ['requisitos', 'diseno', 'contratos', 'datos', 'manuales', 'evidencias', 'facturas', 'otros'], maxFile: 50 * 1024 * 1024, maxFiles: 10, items: mockItems(c) }),
  async upload(c, file, meta, onProgress) {
    if (BLOCKED.test(meta.name) || BLOCKED.test(file.name)) throw new DocsError(`Tipo de archivo no permitido (${(/\.[^.]+$/.exec(file.name)?.[0] ?? '').toLowerCase()}): no se aceptan ejecutables ni instaladores`, 415);
    if (file.size > 50 * 1024 * 1024) throw new DocsError('El archivo supera el máximo de 50 MB', 413);
    for (const f of [0.3, 0.7, 1]) { await wait(null, 90); onProgress(f); }
    if (/falla/i.test(file.name) && !mockRetry.has(file.name)) { mockRetry.add(file.name); throw new DocsError('Se cortó la conexión durante la subida', 0); }
    const w = world(c);
    const dir = `docs/${meta.project ? slug(meta.project) || '_general' : '_general'}/${slug(meta.category, 32) || 'otros'}`;
    const name = freeName(w, dir, meta.name);
    const session = (window as unknown as { __agents3d?: { ops?: { getState(): { session: { name?: string } | null } } } }).__agents3d?.ops?.getState().session;
    w.set(`${dir}/${name}`, { data: new Uint8Array(await file.arrayBuffer()), mtime: new Date().toISOString(), meta: { projectName: meta.projectName ?? null, ticket: meta.ticket ?? null, note: meta.note ?? null, type: file.type || null, uploader: { id: 'mock-user', name: session?.name ?? 'Tú' }, uploadedAt: new Date().toISOString() } });
    const path = `${dir.slice(5)}/${name}`;
    return { path, name, containerPath: `${ROOT(c)}/docs/${path}`, renamed: name !== meta.name, type: file.type || null };
  },
  async move(c, from, dest) {
    const w = world(c);
    const f = w.get(`docs/${from}`);
    if (!f) throw new DocsError('El documento no existe', 404);
    const dir = `docs/${dest.project ? slug(dest.project) || '_general' : '_general'}/${slug(dest.category, 32) || 'otros'}`;
    const name = freeName(w, dir, dest.name || from.split('/').pop()!);
    w.delete(`docs/${from}`);
    w.set(`${dir}/${name}`, { ...f, meta: { ...f.meta, projectName: dest.projectName ?? null } });
    return wait({ path: `${dir.slice(5)}/${name}` });
  },
  async archive(c, path) {
    const w = world(c);
    const f = w.get(`docs/${path}`);
    if (!f) throw new DocsError('El documento no existe', 404);
    if (path.startsWith('_archivo/')) throw new DocsError('El documento ya está archivado', 400);
    const parts = path.split('/');
    const dir = `docs/_archivo/${new Date().toISOString().slice(0, 10)}/${parts.slice(0, -1).join('/')}`;
    const name = freeName(w, dir, parts[parts.length - 1]!);
    w.delete(`docs/${path}`);
    w.set(`${dir}/${name}`, f);
    return wait({ path: `${dir.slice(5)}/${name}` });
  },
  wsList(c, dir) {
    const prefix = dir ? `${dir}/` : '';
    const seen = new Map<string, WsEntry>();
    for (const [p, f] of world(c)) {
      if (!p.startsWith(prefix) || HIDDEN.test(p)) continue;
      const rest = p.slice(prefix.length);
      const name = rest.split('/')[0]!;
      if (rest.includes('/')) seen.set(name, { name, kind: 'dir', mtime: f.mtime });
      else seen.set(name, { name, kind: 'file', size: size(f), mtime: f.mtime, viewable: /\.(md|markdown|txt|csv|json|ya?ml|log|pdf|png|jpe?g|gif|webp|svg|obj|mtl|glb|gltf|bin|stl|dxf)$/i.test(name) });
    }
    return wait([...seen.values()].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'es') : a.kind === 'dir' ? -1 : 1)));
  },
  wsSearch(c, q) {
    const n = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const words = n(q).split(/\s+/).filter(Boolean);
    return wait([...world(c)].filter(([p]) => !HIDDEN.test(p) && /\.(md|markdown|txt|csv|json|ya?ml|log|pdf|png|jpe?g|gif|webp|svg)$/i.test(p) && words.every((w) => n(p).includes(w))).map(([p, f]) => ({ path: p, size: size(f), mtime: f.mtime })).sort((a, b) => b.mtime.localeCompare(a.mtime)));
  },
  wsRecent(c) {
    return wait([...world(c)].filter(([p]) => !HIDDEN.test(p) && /\.md$/i.test(p)).map(([p, f]) => ({ path: p, size: size(f), mtime: f.mtime })).sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, 40));
  },
  wsResolve(c, paths) {
    const all = [...world(c).keys()].filter((p) => !HIDDEN.test(p));
    const out: Record<string, string | null> = {};
    for (const raw of paths) {
      let p = raw;
      const prefix = `${ROOT(c)}/`;
      if (p.startsWith(prefix)) p = p.slice(prefix.length);
      else if (p.startsWith('/')) { out[raw] = null; continue; }
      const hits = all.includes(p) ? [p] : all.filter((x) => x.endsWith(`/${p}`));
      out[raw] = hits.length === 1 && !p.split('/').includes('..') ? hits[0]! : null;
    }
    return wait(out, 60);
  },
  wsBlob(c, path) {
    const parts = path.split('/');
    if (path.startsWith('/') || parts.some((x) => x === '..' || x === '' || x.startsWith('.')) || HIDDEN.test(path)) return Promise.reject(new DocsError('Esa ruta no se puede ver desde aquí', 403));
    // Same allow-list as the service: a DWG is never served for viewing (only downloaded).
    if (/\.dwg$/i.test(path)) return Promise.reject(new DocsError('Ese tipo de archivo no es visible aquí', 415));
    return this.rawBlob!(c, path);
  },
  rawBlob(c, path) {
    if (path.split('/').some((x) => x === '..' || x.startsWith('.'))) return Promise.reject(new DocsError('Esa ruta no se puede ver desde aquí', 403));
    const f = world(c).get(path);
    if (!f) return Promise.reject(new DocsError('El archivo no existe', 404));
    return wait(new Blob([f.data as BlobPart]), 80);
  },
  async zip(c, dir) {
    const files = [...world(c)].filter(([p]) => p.startsWith(`docs/${dir}/`)).map(([p, f]) => ({ name: p.slice(`docs/${dir}/`.length), data: typeof f.data === 'string' ? new TextEncoder().encode(f.data) : f.data }));
    if (!files.length) throw new DocsError('No hay archivos en esa carpeta', 404);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(storedZip(files));
    a.download = `${dir.split('/').pop()}.zip`;
    document.body.append(a);
    a.click();
    a.remove();
  },
};
const mockRetry = new Set<string>();

/** Tiny stored (uncompressed) zip for the simulation; the real service streams its own. */
function storedZip(files: Array<{ name: string; data: Uint8Array }>): Blob {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (d: Uint8Array) => { let c = 0xffffffff; for (const b of d) c = table[(c ^ b) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const parts: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = new TextEncoder().encode(f.name);
    const sum = crc(f.data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint32(14, sum, true); h.setUint32(18, f.data.length, true); h.setUint32(22, f.data.length, true); h.setUint16(26, name.length, true);
    parts.push(h.buffer, name as BlobPart, f.data as BlobPart);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true); cd.setUint32(16, sum, true); cd.setUint32(20, f.data.length, true); cd.setUint32(24, f.data.length, true); cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...(central as BlobPart[]), end.buffer], { type: 'application/zip' });
}

export const getDocs = (): DocsApi => (useStore.getState().sourceKind === 'demo' ? mock : real);

/** Download as a file. `docsPath` is relative to the docs tree; anything there can be downloaded by a member. */
export async function downloadFile(companyId: string, path: string, name: string, inDocs: boolean): Promise<void> {
  const api = getDocs();
  const a = document.createElement('a');
  a.download = name;
  if (api.kind === 'real' && inDocs) a.href = `${base()}/c/${enc(companyId)}/download?path=${enc(path)}`;
  else {
    const tree = inDocs ? await api.tree(companyId) : null;
    const p = tree ? `${tree.docsDir}/${path}` : path;
    const blob = api.rawBlob && inDocs ? await api.rawBlob(companyId, p) : await api.wsBlob(companyId, p);
    a.href = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  }
  document.body.append(a);
  a.click();
  a.remove();
}
