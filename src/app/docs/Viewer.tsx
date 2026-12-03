// Reader for documents: Markdown (with images, tables, code, diagrams), images, PDFs and plain text.
// Everything shown here is untrusted content; see mdfull.ts for the sanitisation model.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOps } from '../ops/state';
import { safeStorage } from '../util/env';
import { downloadFile, getDocs } from './api';
import { safeRel, type FetchRel } from '../cad/common';
import { deliverableOf, versionsOf } from '../cad/versions';
import { ANCHOR, renderDocument, resolveRel, type TocEntry } from './mdfull';
import { closeViewer, fmtSize, openViewer, useDocs, VIEWABLE, type ViewerTarget } from './state';

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf' };
const extOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');
const TEXT_CAP = 400_000;
const MODEL_EXT = ['obj', 'glb', 'gltf', 'stl'];
// The 3D/CAD viewers and the approval dock are their own lazy chunks (three's loaders, dxf-parser, ops cards).
const Model3D = lazy(() => import('../cad/Model3D'));
const Dxf2D = lazy(() => import('../cad/Dxf2D'));
const Dock = lazy(() => import('../cad/Deliverable').then((m) => ({ default: m.DeliverableDock })));
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');
/** Files a model references, fetched only from below the model's own folder. */
const relFetcher = (companyId: string, path: string): FetchRel => async (rel) => {
  const r = safeRel(rel);
  if (!r) throw new Error('Ruta no permitida');
  return getDocs().wsBlob(companyId, dirOf(path) + r);
};

/**
 * DWG is a closed binary format with no safe, small, permissive browser reader (see the report): it is never
 * parsed here. We show, in this order, a same-name .dxf twin, a same-name PDF/PNG/JPG preview, or nothing.
 */
async function dwgPreview(companyId: string, path: string, name: string, track: (u: string) => string): Promise<Shown> {
  const dir = dirOf(path);
  const base = name.replace(/\.dwg$/i, '').toLowerCase();
  let entries: Awaited<ReturnType<ReturnType<typeof getDocs>['wsList']>> = [];
  try { entries = await getDocs().wsList(companyId, dir.replace(/\/$/, '')); } catch { /* no listing: no preview */ }
  const find = (exts: string[]) => entries.find((e) => e.kind === 'file' && exts.some((x) => e.name.toLowerCase() === `${base}.${x}`));
  const twin = find(['dxf']);
  if (twin) return { kind: 'dxf', blob: await getDocs().wsBlob(companyId, dir + twin.name), note: `Vista del gemelo DXF (${twin.name}). El archivo DWG original se descarga con ⭳.` };
  const pic = find(['png', 'jpg', 'jpeg', 'webp']);
  if (pic) return { kind: 'image', url: track(URL.createObjectURL(await getDocs().wsBlob(companyId, dir + pic.name))), note: `Vista previa adjunta (${pic.name}); no es el DWG en sí. El original se descarga con ⭳.` };
  const pdf = find(['pdf']);
  if (pdf) { const b = await getDocs().wsBlob(companyId, dir + pdf.name); return { kind: 'pdf', url: track(URL.createObjectURL(new Blob([b], { type: 'application/pdf' }))), size: b.size, note: `Vista previa en PDF (${pdf.name}); no es el DWG en sí.` }; }
  return { kind: 'other', message: 'Sin vista previa para este DWG — descárgalo para abrirlo en tu programa de CAD. Si el agente guarda junto a él un .dxf (o un .pdf/.png) con el mismo nombre, se verá aquí.' };
}

/** One side of an A/B comparison: loads its own file and shows it with the matching viewer. */
function ComparePane({ companyId, path, label, kind }: { companyId: string; path: string; label: string; kind: Loaded['kind'] }) {
  const [b, setB] = useState<Blob | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [html, setHtml] = useState<HTMLElement | null>(null);
  const url = useMemo(() => (b && kind === 'image' ? URL.createObjectURL(b) : null), [b, kind]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => {
    let alive = true;
    setB(null); setErr(null); setHtml(null);
    getDocs().wsBlob(companyId, path).then(async (x) => {
      if (!alive) return;
      setB(x);
      if (kind === 'md') { const r = renderDocument(await x.text()); if (alive) setHtml(r.node); }
    }, (e) => alive && setErr(e instanceof Error ? e.message : 'No se pudo abrir'));
    return () => { alive = false; };
  }, [companyId, path, kind]);
  const host = useRef<HTMLDivElement>(null);
  const fr = useMemo(() => relFetcher(companyId, path), [companyId, path]);
  useEffect(() => { if (host.current && html) host.current.replaceChildren(html); }, [html]);
  const name = path.split('/').pop()!;
  return (
    <div className="cmp-pane">
      <div className="cmp-label">{label}</div>
      {err && <div className="ops-err">{err}</div>}
      {!b && !err && <div className="muted reader-msg">Abriendo…</div>}
      {b && kind === 'model' && <Suspense fallback={<div className="muted">Cargando visor 3D…</div>}><Model3D blob={b} name={name} fetchRel={fr} compact /></Suspense>}
      {b && kind === 'dxf' && <Suspense fallback={<div className="muted">Cargando visor de planos…</div>}><Dxf2D blob={b} name={name} compact /></Suspense>}
      {url && <div className="reader-media"><img src={url} alt={name} /></div>}
      {kind === 'md' && <article className="reader-page"><div ref={host} /></article>}
      {b && kind === 'text' && <TextPreview blob={b} />}
    </div>
  );
}
function TextPreview({ blob }: { blob: Blob }) {
  const [t, setT] = useState('');
  useEffect(() => { void blob.slice(0, TEXT_CAP).text().then(setT); }, [blob]);
  return <article className="reader-page"><pre className="reader-pre">{t}</pre></article>;
}
const plainText = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

type Loaded =
  | { kind: 'md'; node: HTMLElement; toc: TocEntry[]; meta: Array<[string, string]>; hasMermaid: boolean; source: string }
  | { kind: 'image'; url: string }
  | { kind: 'pdf'; url: string; size: number }
  | { kind: 'text'; text: string; cut: boolean; lang: string }
  | { kind: 'other'; message: string }
  | { kind: 'model'; blob: Blob }
  | { kind: 'dxf'; blob: Blob };
type Shown = Loaded & { note?: string };

const titleOf = (t: ViewerTarget) => (t.kind === 'ws' ? t.path.split('/').pop()! : t.title);
const sameTarget = (a: ViewerTarget | null, b: ViewerTarget | null) => !!a && !!b && a.kind === b.kind && (a.kind === 'ws' && b.kind === 'ws' ? a.path === b.path && a.companyId === b.companyId : a === b);

let mermaidSeq = 0;
async function drawMermaid(root: HTMLElement, dark: boolean, track: (url: string) => string): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>('pre.md-mermaid')];
  if (!blocks.length) return;
  let mermaid: typeof import('mermaid').default;
  try {
    mermaid = (await import('mermaid')).default;
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'neutral', flowchart: { htmlLabels: false }, fontFamily: 'system-ui, sans-serif' });
  } catch {
    return;
  }
  for (const pre of blocks) {
    const code = pre.textContent ?? '';
    const id = `mmd${++mermaidSeq}`;
    try {
      const { svg } = await mermaid.render(id, code);
      // Shown as an <img> from a blob: nothing inside the SVG can run or reach the page.
      const img = document.createElement('img');
      img.className = 'md-diagram';
      img.alt = 'Diagrama';
      img.src = track(URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })));
      const fig = document.createElement('div');
      fig.className = 'md-figure';
      fig.append(img);
      pre.replaceWith(fig);
    } catch {
      const note = document.createElement('div');
      note.className = 'md-diagram-err';
      note.textContent = 'No se pudo dibujar el diagrama; se muestra su código.';
      pre.before(note);
      pre.className = 'md-code';
    } finally {
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
    }
  }
}

export default function Viewer() {
  const target = useDocs((s) => s.viewer);
  const scrollTo = useDocs((s) => s.scrollTo);
  const [hist, setHist] = useState<{ list: ViewerTarget[]; i: number }>({ list: [], i: -1 });
  const [state, setState] = useState<{ loading: boolean; error: string | null; doc: Shown | null }>({ loading: true, error: null, doc: null });
  const [full, setFull] = useState(false);
  const [tocOpen, setTocOpen] = useState(() => window.innerWidth > 1100);
  const [theme, setTheme] = useState<'claro' | 'oscuro'>(() => (safeStorage.get('agents3d.reader.theme') === 'claro' ? 'claro' : 'oscuro'));
  const [zoom, setZoom] = useState<string | null>(null);
  // Deliverables: other versions of the same file (A/B) and the approval dock.
  const [versions, setVersions] = useState<Array<{ label: string; path: string }>>([]);
  const [cmp, setCmp] = useState<string | null>(null);
  const [dockOpen, setDockOpen] = useState(() => window.innerWidth > 900);
  useEffect(() => {
    setCmp(null);
    setVersions([]);
    if (target?.kind !== 'ws' || !deliverableOf(target.path)) return;
    let alive = true;
    void versionsOf(target.companyId, target.path).then((v) => alive && setVersions(v), () => {});
    return () => { alive = false; };
  }, [target]);
  const fetchRel = useMemo<FetchRel>(() => (target?.kind === 'ws' ? relFetcher(target.companyId, target.path) : () => Promise.reject(new Error('Sin carpeta'))), [target]);
  const body = useRef<HTMLDivElement>(null);
  const urls = useRef<string[]>([]);
  const blob = useRef<Blob | null>(null);
  const track = useCallback((u: string) => { urls.current.push(u); return u; }, []);

  // History: anything opened from outside is pushed; back/forward only move the index.
  useEffect(() => {
    if (!target) return;
    setHist((h) => (sameTarget(h.list[h.i] ?? null, target) ? h : { list: [...h.list.slice(0, h.i + 1), target].slice(-40), i: Math.min(h.i + 1, 39) }));
  }, [target]);
  const go = (d: number) => {
    const next = hist.list[hist.i + d];
    if (!next) return;
    setHist({ ...hist, i: hist.i + d });
    openViewer(next);
  };

  useEffect(() => {
    if (!target) return;
    let alive = true;
    for (const u of urls.current) URL.revokeObjectURL(u);
    urls.current = [];
    blob.current = null;
    setState({ loading: true, error: null, doc: null });
    useDocs.setState({ text: null });
    const name = titleOf(target);
    void (async () => {
      try {
        let doc: Shown;
        const dwg = target.kind === 'ws' && extOf(name) === 'dwg';
        if (dwg && target.kind === 'ws') doc = await dwgPreview(target.companyId, target.path, name, track);
        else if (target.kind === 'text') doc = { kind: 'md', ...renderDocument(target.body), source: target.body };
        else {
          let b: Blob;
          let ext = extOf(name);
          if (target.kind === 'ws') b = await getDocs().wsBlob(target.companyId, target.path);
          else {
            const res = await fetch(target.url, { credentials: 'same-origin' });
            if (!res.ok) throw new Error(`No se pudo abrir el adjunto (${res.status})`);
            b = await res.blob();
            if (!ext) ext = Object.entries(MIME).find(([, m]) => m === target.contentType)?.[0] ?? (target.contentType.startsWith('text/') ? 'txt' : '');
          }
          blob.current = b;
          if (ext === 'md' || ext === 'markdown') {
            const source = await b.text();
            doc = source.length > 1_500_000 ? { kind: 'text', text: source.slice(0, TEXT_CAP), cut: true, lang: 'markdown' } : { kind: 'md', ...renderDocument(source), source };
          } else if (ext === 'pdf') {
            const head = new TextDecoder().decode(await b.slice(0, 5).arrayBuffer());
            doc = head.startsWith('%PDF') ? { kind: 'pdf', url: track(URL.createObjectURL(new Blob([b], { type: 'application/pdf' }))), size: b.size } : { kind: 'other', message: 'El archivo dice ser un PDF pero no lo es. Puedes descargarlo.' };
          } else if (MIME[ext]) doc = { kind: 'image', url: track(URL.createObjectURL(new Blob([b], { type: MIME[ext] }))) };
          else if (['txt', 'csv', 'json', 'yaml', 'yml', 'log'].includes(ext)) {
            let text = await b.slice(0, TEXT_CAP * 2).text();
            if (ext === 'json' && b.size < TEXT_CAP) { try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* shown as is */ } }
            doc = { kind: 'text', text: text.slice(0, TEXT_CAP), cut: b.size > TEXT_CAP, lang: ext };
          } else if (MODEL_EXT.includes(ext)) doc = { kind: 'model', blob: b };
          else if (ext === 'dxf') doc = { kind: 'dxf', blob: b };
          else doc = { kind: 'other', message: 'Este tipo de archivo no se puede ver aquí. Puedes descargarlo.' };
        }
        if (!alive) return;
        setState({ loading: false, error: null, doc });
        useDocs.setState({ text: doc.kind === 'md' ? doc.source : doc.kind === 'text' ? doc.text : null });
      } catch (e) {
        if (alive) setState({ loading: false, error: e instanceof Error ? e.message : 'No se pudo abrir el documento', doc: null });
      }
    })();
    return () => { alive = false; };
  }, [target, track]);
  useEffect(() => () => { for (const u of urls.current) URL.revokeObjectURL(u); useDocs.setState({ text: null }); }, []);

  const jump = useCallback((anchor: string) => {
    const root = body.current;
    if (!root) return false;
    let id = anchor;
    try { id = decodeURIComponent(anchor); } catch { /* as is */ }
    let el = root.querySelector<HTMLElement>(`[id="${CSS.escape(ANCHOR + id)}"]`);
    if (!el) {
      const want = plainText(id);
      el = [...root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')].find((h) => plainText(h.textContent ?? '') === want) ?? [...root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')].find((h) => want && plainText(h.textContent ?? '').includes(want)) ?? null;
    }
    if (!el) return false;
    el.scrollIntoView({ block: 'start', behavior: 'auto' });
    el.classList.add('md-flash');
    setTimeout(() => el?.classList.remove('md-flash'), 1600);
    return true;
  }, []);

  // Mount the rendered Markdown and wire images, links, copy buttons and diagrams.
  const doc = state.doc;
  useEffect(() => {
    const root = body.current;
    if (!root || !doc || doc.kind !== 'md' || !target) return;
    root.replaceChildren(doc.node);
    const docPath = target.kind === 'ws' ? target.path : null;
    const companyId = target.companyId;
    let alive = true;
    const load = async (img: HTMLImageElement, path: string) => {
      try {
        const b = await getDocs().wsBlob(companyId, path);
        if (!alive) return;
        img.src = track(URL.createObjectURL(new Blob([b], { type: MIME[extOf(path)] })));
        img.classList.remove('md-img-wait');
      } catch {
        const s = document.createElement('span');
        s.className = 'md-img-missing';
        s.textContent = `Imagen no disponible: ${img.alt || path.split('/').pop()}`;
        img.replaceWith(s);
      }
    };
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        void load(e.target as HTMLImageElement, (e.target as HTMLElement).dataset.ws!);
      }
    }, { root: root.closest('.reader-scroll'), rootMargin: '400px' });
    doc.node.querySelectorAll<HTMLImageElement>('img[data-src]').forEach((img) => {
      const src = img.getAttribute('data-src') ?? '';
      img.removeAttribute('data-src');
      if (/^https?:\/\//i.test(src)) {
        // Remote images are never fetched by the page (tracking, CSP). On request the browser opens them apart.
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'md-ext';
        b.textContent = `Imagen externa — cargar${img.alt ? ` («${img.alt}»)` : ''}`;
        b.title = src;
        b.onclick = () => window.open(src, '_blank', 'noopener,noreferrer');
        img.replaceWith(b);
        return;
      }
      const rel = docPath ? resolveRel(docPath, src) : null;
      if (!rel || !MIME[extOf(rel.path)] || extOf(rel.path) === 'pdf') {
        const s = document.createElement('span');
        s.className = 'md-img-missing';
        s.textContent = `Imagen no disponible: ${img.alt || src.split('/').pop() || ''}`;
        img.replaceWith(s);
        return;
      }
      img.classList.add('md-img', 'md-img-wait');
      img.dataset.ws = rel.path;
      img.loading = 'lazy';
      io.observe(img);
    });
    doc.node.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
      if (/^(https?:|mailto:)/i.test(a.getAttribute('href') ?? '')) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer nofollow';
        a.classList.add('md-out');
      }
    });
    const onClick = (ev: MouseEvent) => {
      const el = ev.target as HTMLElement;
      const copy = el.closest('.md-copy');
      if (copy) {
        const code = copy.parentElement?.querySelector('code')?.textContent ?? '';
        void navigator.clipboard?.writeText(code).then(() => { copy.textContent = 'Copiado'; setTimeout(() => { copy.textContent = 'Copiar'; }, 1500); }, () => { copy.textContent = 'No se pudo'; });
        return;
      }
      if (el instanceof HTMLImageElement && el.src.startsWith('blob:')) return setZoom(el.src);
      const a = el.closest('a');
      const href = a?.getAttribute('href');
      if (!a || !href || /^(https?:|mailto:)/i.test(href)) return;
      ev.preventDefault();
      if (href.startsWith('#')) return void jump(href.slice(1));
      const rel = docPath ? resolveRel(docPath, href) : null;
      if (!rel || !VIEWABLE.test(rel.path)) return useOps.getState().notify('Ese enlace apunta a algo que no se puede ver aquí.');
      openViewer({ kind: 'ws', companyId, path: rel.path, anchor: rel.anchor ?? undefined });
    };
    root.addEventListener('click', onClick);
    if (doc.hasMermaid) void drawMermaid(doc.node, theme === 'oscuro', track);
    const anchor = useDocs.getState().scrollTo;
    if (anchor) requestAnimationFrame(() => jump(anchor));
    else root.closest('.reader-scroll')?.scrollTo(0, 0);
    return () => {
      alive = false;
      io.disconnect();
      root.removeEventListener('click', onClick);
    };
    // The diagram theme is fixed when the document is mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, target, jump, track]);

  useEffect(() => {
    if (scrollTo && doc?.kind === 'md') jump(scrollTo);
  }, [scrollTo, doc, jump]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (zoom) setZoom(null);
      else closeViewer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom]);

  if (!target) return null;
  const name = titleOf(target);
  const deliverable = target.kind === 'ws' && !!deliverableOf(target.path);
  const download = () => {
    const b = blob.current ?? (target.kind === 'text' ? new Blob([target.body], { type: 'text/markdown' }) : null);
    if (!b && target.kind === 'ws') {
      // Not fetched for viewing (a DWG): download it straight from the documents tree.
      void getDocs().tree(target.companyId).then((t) => (target.path.startsWith(`${t.docsDir}/`) ? downloadFile(target.companyId, target.path.slice(t.docsDir.length + 1), name, true) : downloadFile(target.companyId, target.path, name, false)))
        .catch((e) => useOps.getState().notify(e instanceof Error ? e.message : 'No se pudo descargar', true));
      return;
    }
    if (!b) return;
    const a = document.createElement('a');
    a.href = track(URL.createObjectURL(new Blob([b], { type: 'application/octet-stream' })));
    a.download = target.kind === 'text' && !/\.\w+$/.test(name) ? `${name}.md` : name;
    a.click();
  };
  const toggleTheme = () => {
    const t = theme === 'oscuro' ? 'claro' : 'oscuro';
    setTheme(t);
    safeStorage.set('agents3d.reader.theme', t);
  };
  return (
    <section className={`reader rd-${theme}${full ? ' full' : ''}`} role="dialog" aria-label={`Documento: ${name}`}>
      <header className="reader-bar">
        <button className="x" onClick={() => go(-1)} disabled={hist.i <= 0} aria-label="Atrás" title="Atrás">←</button>
        <button className="x" onClick={() => go(1)} disabled={hist.i >= hist.list.length - 1} aria-label="Adelante" title="Adelante">→</button>
        <div className="reader-title">
          <b>{name}</b>
          <span>{target.kind === 'ws' ? target.path : target.kind === 'text' ? target.origin : 'Adjunto del ticket'}</span>
        </div>
        {doc?.kind === 'md' && doc.toc.length > 1 && <button className={`btn-soft${tocOpen ? ' on' : ''}`} onClick={() => setTocOpen(!tocOpen)} aria-pressed={tocOpen}>Índice</button>}
        {versions.length > 0 && (
          <select className="cmp-pick" value={cmp ?? ''} onChange={(e) => setCmp(e.target.value || null)} aria-label="Comparar con otra versión">
            <option value="">Comparar con…</option>
            {versions.map((v) => <option key={v.path} value={v.path}>{v.label}</option>)}
          </select>
        )}
        {deliverable && <button className={`btn-soft${dockOpen ? ' on' : ''}`} aria-pressed={dockOpen} onClick={() => setDockOpen(!dockOpen)} title="Aprobar, pedir cambios o comentar este entregable">Aprobación</button>}
        <button className="x" onClick={toggleTheme} aria-label={theme === 'oscuro' ? 'Tema claro' : 'Tema oscuro'} title={theme === 'oscuro' ? 'Tema claro' : 'Tema oscuro'}>{theme === 'oscuro' ? '☀' : '☾'}</button>
        <button className="x rd-desk" onClick={() => window.print()} aria-label="Imprimir" title="Imprimir">⎙</button>
        <button className="x" onClick={download} aria-label="Descargar" title="Descargar">⭳</button>
        <button className="x rd-desk" onClick={() => setFull(!full)} aria-label={full ? 'Salir de pantalla completa' : 'Pantalla completa'} title="Pantalla completa">{full ? '⤡' : '⤢'}</button>
        <button className="x" onClick={closeViewer} aria-label="Cerrar documento">×</button>
      </header>
      <div className="reader-main">
        {doc?.kind === 'md' && tocOpen && doc.toc.length > 1 && (
          <nav className="reader-toc" aria-label="Índice del documento">
            {doc.toc.map((t) => (
              <a key={t.id} href={`#${t.id}`} className={`l${t.level}`} onClick={(e) => { e.preventDefault(); jump(t.id); if (window.innerWidth < 800) setTocOpen(false); }}>{t.text}</a>
            ))}
          </nav>
        )}
        <div className={`reader-scroll${cmp ? ' cmp' : ''}`}>
          {cmp && target.kind === 'ws' && doc && <ComparePane companyId={target.companyId} path={cmp} label={versions.find((v) => v.path === cmp)?.label ?? 'otra versión'} kind={doc.kind} />}
          <div className={cmp ? 'cmp-pane cur' : 'reader-content'}>
          {cmp && <div className="cmp-label">{deliverableOf(target.kind === 'ws' ? target.path : '')?.rest[0] ?? 'esta versión'} (abierta)</div>}
          {doc?.note && <div className="reader-note small" role="note">{doc.note}</div>}
          {state.loading && <div className="muted reader-msg">Abriendo…</div>}
          {state.error && <div className="ops-err reader-msg" role="alert">{state.error}</div>}
          {doc?.kind === 'md' && (
            <article className="reader-page">
              {doc.meta.length > 0 && (
                <table className="md-meta"><tbody>{doc.meta.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody></table>
              )}
              <div ref={body} />
            </article>
          )}
          {doc?.kind === 'image' && <div className="reader-media"><img src={doc.url} alt={name} onClick={() => setZoom(doc.url)} /></div>}
          {doc?.kind === 'pdf' && (
            <div className="reader-msg reader-pdf">
              <b>{name}</b>
              <span className="muted">PDF · {fmtSize(doc.size)}. Se abre con el visor del navegador en otra pestaña.</span>
              <a className="btn-primary" href={doc.url} target="_blank" rel="noopener noreferrer">Abrir PDF</a>
              <button className="btn-soft" onClick={download}>Descargar</button>
            </div>
          )}
          {doc?.kind === 'text' && (
            <article className="reader-page">
              {doc.cut && <div className="muted small">Se muestra solo el principio (archivo grande). Descárgalo para verlo entero.</div>}
              <pre className="reader-pre">{doc.text}</pre>
            </article>
          )}
          {doc?.kind === 'other' && <div className="reader-msg"><span>{doc.message}</span><button className="btn-soft" onClick={download}>Descargar</button></div>}
          {doc?.kind === 'model' && <Suspense fallback={<div className="muted reader-msg">Cargando visor 3D…</div>}><Model3D blob={doc.blob} name={name} fetchRel={fetchRel} compact={!!cmp} /></Suspense>}
          {doc?.kind === 'dxf' && <Suspense fallback={<div className="muted reader-msg">Cargando visor de planos…</div>}><Dxf2D key={cmp ? 'cmp' : 'one'} blob={doc.blob} name={name} compact={!!cmp} /></Suspense>}
          </div>
        </div>
        {deliverable && dockOpen && target.kind === 'ws' && <Suspense fallback={null}><Dock companyId={target.companyId} path={target.path} onClose={() => setDockOpen(false)} /></Suspense>}
      </div>
      {zoom && (
        <div className="reader-zoom" role="dialog" aria-label="Imagen ampliada" onClick={() => setZoom(null)}>
          <img src={zoom} alt="" />
        </div>
      )}
    </section>
  );
}
