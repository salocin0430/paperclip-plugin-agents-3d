// Documents of a company: browse (company → project → category), upload with a confirmation card,
// move / archive, and a read-only browser of the workspace the agents work in.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getOps, paperclipLoginUrl } from '../ops/api';
import { canWrite, useOps } from '../ops/state';
import { useStore, type CompanyData } from '../state/store';
import { flags, timeAgo } from '../util/env';
import { downloadFile, getDocs, type DocItem, type DocTree, type WsEntry, type WsHit } from './api';
import { categoryLabel, projectSlug, propose } from './rules';
import { closeDocs, docsChanged, fmtSize, openViewer, slug, useDocs, VIEWABLE } from './state';

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Error desconocido');
const ICON: Record<string, string> = { pdf: '📕', md: '📝', markdown: '📝', txt: '📄', csv: '📊', xlsx: '📊', xls: '📊', json: '🧾', png: '🖼', jpg: '🖼', jpeg: '🖼', gif: '🖼', webp: '🖼', svg: '🖼', docx: '📘', doc: '📘', pptx: '📙', zip: '🗜', obj: '🧊', glb: '🧊', stl: '🧊', dxf: '📐', dwg: '📐' };
const icon = (name: string) => ICON[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? '📄';
const plain = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

interface Draft { file: File; name: string; projectId: string; category: string; note: string; why: string; state: 'ready' | 'sending' | 'done' | 'error'; progress: number; error?: string; result?: { path: string; containerPath: string; name: string; renamed: boolean } }

function useTree(companyId: string) {
  const version = useDocs((s) => s.version);
  const [state, setState] = useState<{ tree: DocTree | null; error: string | null; status: number; loading: boolean }>({ tree: null, error: null, status: 0, loading: true });
  useEffect(() => {
    let alive = true;
    getDocs().tree(companyId).then(
      (tree) => {
        if (!alive) return;
        setState({ tree, error: null, status: 200, loading: false });
        const counts: Record<string, number> = {};
        for (const i of tree.items) if (!i.archived) counts[i.project] = (counts[i.project] ?? 0) + 1;
        useDocs.setState((s) => ({ counts: { ...s.counts, [companyId]: counts } }));
      },
      (e) => alive && setState({ tree: null, error: errText(e), status: (e as { status?: number }).status ?? 0, loading: false }),
    );
    return () => { alive = false; };
  }, [companyId, version]);
  return state;
}

/* ───────────── upload card ───────────── */

function UploadCard({ data, tree, files, ticketKey, projectId, onDone }: { data: CompanyData; tree: DocTree; files: File[]; ticketKey: string | null; projectId: string | null; onDone: () => void }) {
  const ticket0 = ticketKey ? data.ticketByKey.get(ticketKey) : undefined;
  const [note, setNote] = useState('');
  const [ticket, setTicket] = useState(ticketKey ?? '');
  const [notify, setNotify] = useState(true);
  const [phase, setPhase] = useState<'edit' | 'sending' | 'done'>('edit');
  const [commentState, setCommentState] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>(() => files.slice(0, tree.maxFiles).map((file) => {
    const p = propose(file.name, { projects: data.projects, selectedProjectId: projectId, ticketProjectId: ticket0?.projectId ?? null });
    return { file, name: p.name, projectId: p.projectId ?? '', category: p.category, note: '', why: p.why, state: 'ready', progress: 0, error: file.size > tree.maxFile ? `Supera el máximo de ${fmtSize(tree.maxFile)}` : undefined };
  }));
  const categories = useMemo(() => [...new Set([...tree.categories, ...tree.items.map((i) => i.category), ...drafts.map((d) => d.category)])], [tree, drafts]);
  const linked = ticket.trim().toUpperCase();
  const linkedTicket = linked ? data.ticketByKey.get(linked) : undefined;
  const set = (i: number, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d, k) => (k === i ? { ...d, ...patch } : d)));
  const sendOne = async (i: number, d: Draft): Promise<Draft> => {
    const project = data.projects.find((p) => p.id === d.projectId) ?? null;
    set(i, { state: 'sending', progress: 0, error: undefined });
    try {
      const result = await getDocs().upload(data.company.id, d.file, { project: project?.name ?? null, projectName: project?.name ?? null, projectId: project?.id ?? null, category: d.category, name: d.name, ticket: linkedTicket ? linked : null, note: d.note || note || null }, (f) => set(i, { progress: f }));
      const next: Draft = { ...d, state: 'done', progress: 1, result };
      set(i, next);
      return next;
    } catch (e) {
      const next: Draft = { ...d, state: 'error', error: errText(e) };
      set(i, next);
      return next;
    }
  };
  const announce = async (done: Draft[]) => {
    if (!linkedTicket || !notify || !done.length) return;
    // The agent is told where the files are, as the agents see them.
    const body = `Subí ${done.length === 1 ? 'un documento' : `${done.length} documentos`} para este ticket:\n\n${done.map((d) => `- \`${d.result!.containerPath}\` — ${d.note || note || categoryLabel(d.category)}`).join('\n')}`;
    try {
      await (await getOps()).addComment(linkedTicket.id, body, crypto.randomUUID());
      setCommentState(`Avisado en ${linked}.`);
    } catch (e) {
      setCommentState(`Los archivos se subieron, pero no se pudo avisar en ${linked}: ${errText(e)}`);
    }
  };
  const run = async (only?: number) => {
    setPhase('sending');
    const sent: Draft[] = [];
    for (let i = 0; i < drafts.length; i++) {
      const d = drafts[i]!;
      if (only !== undefined ? i !== only : d.state !== 'ready' || d.error) continue;
      const r = await sendOne(i, d);
      if (r.state === 'done') sent.push(r);
    }
    if (sent.length) {
      docsChanged();
      await announce(sent);
    }
    setPhase('done');
  };
  const pending = drafts.filter((d) => d.state === 'ready' && !d.error).length;
  const failed = drafts.some((d) => d.state === 'error');
  return (
    <div className="up-card" role="dialog" aria-label="Confirmar subida de documentos">
      <b>{phase === 'edit' ? `Subir ${drafts.length} ${drafts.length === 1 ? 'archivo' : 'archivos'} a ${data.company.name}` : phase === 'sending' ? 'Subiendo…' : 'Subida terminada'}</b>
      {files.length > tree.maxFiles && <div className="ops-err">Máximo {tree.maxFiles} archivos por envío: se toman los primeros {tree.maxFiles}.</div>}
      <ul className="up-list">
        {drafts.map((d, i) => (
          <li key={i} className={`up-row s-${d.state}`}>
            <div className="up-top">
              <span className="up-ico">{icon(d.file.name)}</span>
              <input aria-label={`Nombre de ${d.file.name}`} value={d.name} disabled={phase !== 'edit'} onChange={(e) => set(i, { name: e.target.value })} />
              <span className="muted small">{fmtSize(d.file.size)}</span>
            </div>
            {phase === 'edit' && (
              <div className="up-dest">
                <select aria-label={`Proyecto de ${d.file.name}`} value={d.projectId} onChange={(e) => set(i, { projectId: e.target.value })}>
                  <option value="">General (sin proyecto)</option>
                  {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <select aria-label={`Categoría de ${d.file.name}`} value={d.category} onChange={(e) => { if (e.target.value === '__new') { const n = slug(window.prompt('Nombre de la nueva categoría') ?? '', 32); if (n) set(i, { category: n }); } else set(i, { category: e.target.value }); }}>
                  {categories.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
                  <option value="__new">+ Nueva categoría…</option>
                </select>
                <input aria-label={`Descripción de ${d.file.name}`} placeholder="Qué es (opcional)" value={d.note} maxLength={200} onChange={(e) => set(i, { note: e.target.value })} />
              </div>
            )}
            <div className="up-path muted small">
              {d.state === 'done' && d.result ? <>✓ {d.result.containerPath}{d.result.renamed && ' (ya existía uno con ese nombre: se guardaron los dos)'}</>
                : d.error ? <span className="up-err" role="alert">✕ {d.error}</span>
                : <>→ docs/{projectSlug(data.projects.find((p) => p.id === d.projectId))}/{d.category}/ · <i>{d.why}</i></>}
            </div>
            {d.state === 'sending' && <progress value={d.progress} max={1} aria-label={`Progreso de ${d.name}`} />}
            {d.state === 'error' && <button className="link" onClick={() => void run(i)}>Reintentar</button>}
            {phase === 'edit' && drafts.length > 1 && <button className="link danger up-x" onClick={() => setDrafts(drafts.filter((_, k) => k !== i))} aria-label={`Quitar ${d.file.name}`}>Quitar</button>}
          </li>
        ))}
      </ul>
      {phase === 'edit' && (
        <div className="up-opts">
          <label>Nota para todos<input value={note} maxLength={200} placeholder="Opcional: para qué son" onChange={(e) => setNote(e.target.value)} /></label>
          <label>Ticket vinculado<input value={ticket} placeholder={`p. ej. ${data.company.key}-12 (opcional)`} onChange={(e) => setTicket(e.target.value)} aria-label="Ticket vinculado" /></label>
          {linked && !linkedTicket && <div className="muted small">No encuentro {linked} entre los tickets visibles: se sube sin vincular.</div>}
          {linkedTicket && <label className="chk"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> y avisar en {linked} (deja un comentario con la ruta de cada archivo para el agente)</label>}
        </div>
      )}
      {commentState && <div className="muted small" role="status">{commentState}</div>}
      <div className="v-actions">
        {phase === 'edit' && <button className="btn-primary" disabled={!pending || drafts.some((d) => !d.name.trim())} onClick={() => void run()}>Confirmar y subir{linkedTicket && notify ? ` · avisar en ${linked}` : ''}</button>}
        {phase === 'edit' && <button className="btn-soft" onClick={onDone}>Cancelar</button>}
        {phase === 'done' && <button className="btn-primary" onClick={onDone}>{failed ? 'Cerrar (quedan errores)' : 'Listo'}</button>}
      </div>
    </div>
  );
}

/* ───────────── document rows ───────────── */

function DocRow({ data, tree, item, write }: { data: CompanyData; tree: DocTree; item: DocItem; write: boolean }) {
  const [mode, setMode] = useState<null | 'move' | 'archive'>(null);
  const [busy, setBusy] = useState(false);
  const [dest, setDest] = useState({ projectId: data.projects.find((p) => projectSlug(p) === item.project)?.id ?? '', category: item.category, name: item.name });
  const wsPath = `${tree.docsDir}/${item.path}`;
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      useOps.getState().notify(ok);
      docsChanged();
      setMode(null);
    } catch (e) {
      useOps.getState().notify(errText(e), true);
    } finally {
      setBusy(false);
    }
  };
  const categories = [...new Set([...tree.categories, ...tree.items.map((i) => i.category)])];
  return (
    <li className="doc-row">
      <div className="doc-main">
        <span className="up-ico">{icon(item.name)}</span>
        <button className="doc-name" onClick={() => (VIEWABLE.test(item.name) ? openViewer({ kind: 'ws', companyId: data.company.id, path: wsPath }) : void downloadFile(data.company.id, item.path, item.name, true))} title={VIEWABLE.test(item.name) ? 'Ver' : 'Descargar'}>
          <b>{item.name}</b>
          <span className="muted small">{fmtSize(item.size)} · {timeAgo(item.uploadedAt ?? item.mtime)}{item.uploader ? ` · ${item.uploader.name}` : ' · agente'}{item.note ? ` · ${item.note}` : ''}</span>
        </button>
        {item.ticket && <button className="chip-btn" onClick={() => { closeDocs(); useStore.getState().selectTicket(item.ticket!); }} title="Abrir el ticket vinculado">{item.ticket}</button>}
        <button className="x" onClick={() => void downloadFile(data.company.id, item.path, item.name, true)} aria-label={`Descargar ${item.name}`} title="Descargar">⭳</button>
        {write && !item.archived && <button className="x" onClick={() => setMode(mode === 'move' ? null : 'move')} aria-label={`Mover o renombrar ${item.name}`} title="Mover / renombrar">✎</button>}
        {write && !item.archived && <button className="x" onClick={() => setMode(mode === 'archive' ? null : 'archive')} aria-label={`Archivar ${item.name}`} title="Archivar">🗄</button>}
      </div>
      {mode === 'move' && (
        <div className="doc-form" role="group" aria-label="Mover o renombrar">
          <select aria-label="Proyecto de destino" value={dest.projectId} onChange={(e) => setDest({ ...dest, projectId: e.target.value })}>
            <option value="">General (sin proyecto)</option>
            {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select aria-label="Categoría de destino" value={dest.category} onChange={(e) => setDest({ ...dest, category: e.target.value })}>{categories.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}</select>
          <input aria-label="Nombre nuevo" value={dest.name} onChange={(e) => setDest({ ...dest, name: e.target.value })} />
          <div className="muted small">Se moverá a docs/{projectSlug(data.projects.find((p) => p.id === dest.projectId))}/{dest.category}/{dest.name}. Si ya hay uno con ese nombre se conservan los dos.</div>
          <button className="btn-primary" disabled={busy || !dest.name.trim()} onClick={() => { const p = data.projects.find((x) => x.id === dest.projectId); void act(() => getDocs().move(data.company.id, item.path, { project: p?.name ?? null, projectName: p?.name ?? null, projectId: p?.id ?? null, category: dest.category, name: dest.name }), 'Documento movido'); }}>Confirmar</button>
          <button className="btn-soft" onClick={() => setMode(null)}>Cancelar</button>
        </div>
      )}
      {mode === 'archive' && (
        <div className="confirm" role="alertdialog" aria-label="Confirmar archivado">
          <span>¿Archivar «{item.name}»? Pasa a docs/_archivo/ (no se borra) y deja de estar entre los vigentes.</span>
          <button className="btn-primary" disabled={busy} onClick={() => void act(() => getDocs().archive(data.company.id, item.path), 'Documento archivado')}>Sí, archivar</button>
          <button className="btn-soft" onClick={() => setMode(null)}>No</button>
        </div>
      )}
    </li>
  );
}

/* ───────────── workspace browser (read-only) ───────────── */

function Workspace({ companyId }: { companyId: string }) {
  const [dir, setDir] = useState('');
  const [entries, setEntries] = useState<WsEntry[] | null>(null);
  const [recent, setRecent] = useState<WsHit[]>([]);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<WsHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setEntries(null);
    getDocs().wsList(companyId, dir).then((e) => alive && (setEntries(e), setError(null)), (e) => alive && setError(errText(e)));
    return () => { alive = false; };
  }, [companyId, dir]);
  useEffect(() => { void getDocs().wsRecent(companyId).then(setRecent, () => {}); }, [companyId]);
  useEffect(() => {
    if (q.trim().length < 2) return setHits(null);
    let alive = true;
    const t = setTimeout(() => void getDocs().wsSearch(companyId, q).then((h) => alive && setHits(h), () => {}), 250);
    return () => { alive = false; clearTimeout(t); };
  }, [q, companyId]);
  const open = (path: string) => openViewer({ kind: 'ws', companyId, path });
  const parts = dir ? dir.split('/') : [];
  const hitRow = (h: WsHit) => (
    <li key={h.path}><button className="doc-name" onClick={() => open(h.path)}><b>{icon(h.path)} {h.path.split('/').pop()}</b><span className="muted small">{h.path} · {timeAgo(h.mtime)}</span></button></li>
  );
  return (
    <div className="ws">
      <input className="doc-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nombre de archivo en el espacio de trabajo…" aria-label="Buscar archivos del espacio de trabajo" />
      {hits ? (
        <ul className="doc-list">{hits.length ? hits.map(hitRow) : <li className="muted">Ningún archivo visible con ese nombre.</li>}</ul>
      ) : (
        <>
          {!dir && recent.length > 0 && (
            <details className="doc-group" open>
              <summary>Recientes · lo último que escribieron los agentes ({recent.length})</summary>
              <ul className="doc-list">{recent.slice(0, 12).map(hitRow)}</ul>
            </details>
          )}
          <nav className="ws-crumb" aria-label="Carpeta actual">
            <button onClick={() => setDir('')}>Espacio de trabajo</button>
            {parts.map((p, i) => <button key={i} onClick={() => setDir(parts.slice(0, i + 1).join('/'))}>{p}</button>)}
          </nav>
          {error && <div className="ops-err" role="alert">{error}</div>}
          {!entries && !error && <div className="muted">Cargando…</div>}
          <ul className="doc-list">
            {(entries ?? []).map((e) => (
              <li key={e.name}>
                {e.kind === 'dir' ? <button className="doc-name" onClick={() => setDir(dir ? `${dir}/${e.name}` : e.name)}><b>📁 {e.name}</b></button>
                  : e.viewable ? <button className="doc-name" onClick={() => open(dir ? `${dir}/${e.name}` : e.name)}><b>{icon(e.name)} {e.name}</b><span className="muted small">{fmtSize(e.size ?? 0)} · {timeAgo(e.mtime)}</span></button>
                  : <span className="doc-name off"><b>{icon(e.name)} {e.name}</b><span className="muted small">no visible aquí</span></span>}
              </li>
            ))}
            {entries?.length === 0 && <li className="muted">Carpeta vacía (o sin nada que se pueda ver aquí).</li>}
          </ul>
          <div className="muted small">Solo lectura. No se muestran carpetas ocultas, dependencias, herramientas ni nada que parezca una credencial.</div>
        </>
      )}
    </div>
  );
}

/* ───────────── deliverables: what agents produced, by main ticket ───────────── */

export function DeliverableList({ data, tree, items }: { data: CompanyData; tree: DocTree; items: DocItem[] }) {
  const sorted = [...items].sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
  return (
    <ul className="doc-list">
      {sorted.map((i) => (
        <li key={i.path} className="doc-row"><div className="doc-main">
          <span className="up-ico">{icon(i.name)}</span>
          <button className="doc-name" onClick={() => (VIEWABLE.test(i.name) ? openViewer({ kind: 'ws', companyId: data.company.id, path: `${tree.docsDir}/${i.path}` }) : void downloadFile(data.company.id, i.path, i.name, true))} title={VIEWABLE.test(i.name) ? 'Ver' : 'Descargar'}>
            <b>{i.name}</b>
            <span className="muted small">{i.sub ? `${i.sub} · ` : ''}{fmtSize(i.size)} · {timeAgo(i.mtime)}</span>
          </button>
          <button className="x" onClick={() => void downloadFile(data.company.id, i.path, i.name, true)} aria-label={`Descargar ${i.name}`} title="Descargar">⭳</button>
        </div></li>
      ))}
    </ul>
  );
}
export const zipDeliverables = (companyId: string, tree: DocTree, ticket: string): void => {
  void getDocs().zip(companyId, `entregables/${ticket}`).catch((e) => useOps.getState().notify(errText(e), true));
};

function Deliverables({ data, tree }: { data: CompanyData; tree: DocTree }) {
  const groups = useMemo(() => {
    const byTicket = new Map<string, DocItem[]>();
    for (const i of tree.items) if (i.deliverable && i.ticket) byTicket.set(i.ticket, [...(byTicket.get(i.ticket) ?? []), i]);
    // Grouped under the main ticket each one hangs from.
    const byRoot = new Map<string, Array<[string, DocItem[]]>>();
    for (const [ticket, list] of byTicket) {
      let root = ticket;
      for (let guard = 0, cur = data.ticketByKey.get(ticket); guard < 12 && cur?.parentKey; guard++) { root = cur.parentKey; cur = data.ticketByKey.get(cur.parentKey); }
      byRoot.set(root, [...(byRoot.get(root) ?? []), [ticket, list]]);
    }
    const latest = (ls: Array<[string, DocItem[]]>) => ls.flatMap(([, l]) => l).reduce((m, i) => (i.mtime > m ? i.mtime : m), '');
    return [...byRoot.entries()].sort((a, b) => (latest(a[1]) < latest(b[1]) ? 1 : -1));
  }, [tree, data]);
  if (!groups.length) return <div className="muted">Los agentes todavía no han dejado entregables. Aparecen aquí solos cuando los guardan en <code>{tree.root}/entregables/&lt;TICKET&gt;/</code>.</div>;
  return (
    <div className="ws">
      {groups.map(([root, tickets]) => (
        <details key={root} className="doc-group" open>
          <summary>★ {root} <span className="muted">{data.ticketByKey.get(root)?.title ?? ''}</span></summary>
          {tickets.sort((a, b) => (a[0] === root ? -1 : b[0] === root ? 1 : a[0].localeCompare(b[0]))).map(([ticket, list]) => (
            <div key={ticket} className="doc-cat">
              <h5>
                <button className="link" onClick={() => { closeDocs(); useStore.getState().selectTicket(ticket); }}>{ticket === root ? 'En la principal' : `Subtarea ${ticket}`}</button> · {list.length}
                <button className="link" onClick={() => zipDeliverables(data.company.id, tree, ticket)}>Descargar todo (.zip)</button>
              </h5>
              <DeliverableList data={data} tree={tree} items={list} />
            </div>
          ))}
        </details>
      ))}
    </div>
  );
}

/* ───────────── panel ───────────── */

export default function DocsPanel() {
  const panel = useDocs((s) => s.panel);
  const dropped = useDocs((s) => s.dropped);
  const data = useStore((s) => s.data);
  const auth = useOps((s) => s.auth);
  const write = useOps(canWrite);
  const [tab, setTab] = useState<'docs' | 'ws' | 'del'>(panel?.tab ?? 'docs');
  const [q, setQ] = useState(panel?.query ?? '');
  const [files, setFiles] = useState<File[] | null>(null);
  const [archived, setArchived] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const companyId = panel?.companyId ?? '';
  const t = useTree(companyId);
  useEffect(() => {
    if (dropped?.length) {
      setFiles(dropped);
      useDocs.setState({ dropped: null });
    }
  }, [dropped]);
  useEffect(() => { if (panel?.query !== undefined) setQ(panel.query); if (panel?.tab) setTab(panel.tab); }, [panel?.query, panel?.tab]);
  const pick = useCallback(() => input.current?.click(), []);
  const groups = useMemo(() => {
    const items = (t.tree?.items ?? []).filter((i) => !i.deliverable && i.archived === archived && (!q.trim() || plain(`${i.name} ${i.note ?? ''} ${i.ticket ?? ''} ${i.projectName ?? i.project} ${i.category}`).includes(plain(q.trim()))));
    const by = new Map<string, Map<string, DocItem[]>>();
    for (const i of items) {
      const cats = by.get(i.project) ?? new Map<string, DocItem[]>();
      cats.set(i.category, [...(cats.get(i.category) ?? []), i]);
      by.set(i.project, cats);
    }
    return { by, n: items.length };
  }, [t.tree, q, archived]);
  if (!panel || !data || data.company.id !== companyId) return null;
  const nameOf = (s: string) => (s === '_general' ? 'General' : data.projects.find((p) => projectSlug(p) === s)?.name ?? t.tree?.items.find((i) => i.project === s)?.projectName ?? s);
  const focus = panel.projectId ? projectSlug(data.projects.find((p) => p.id === panel.projectId)) : null;
  const order = [...groups.by.keys()].sort((a, b) => (a === focus ? -1 : b === focus ? 1 : a === '_general' ? 1 : b === '_general' ? -1 : nameOf(a).localeCompare(nameOf(b), 'es')));
  const canUpload = write && !!t.tree;
  return (
    <section className={`card docs-panel${over ? ' over' : ''}`} role="dialog" aria-label="Documentos"
      onDragOver={(e) => { if (canUpload && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); if (!canUpload || !e.dataTransfer.files.length) return; e.preventDefault(); e.stopPropagation(); setFiles([...e.dataTransfer.files]); }}>
      <header className="docs-head">
        <b>Documentos · {data.company.name}</b>
        {panel.ticketKey && <span className="chip-btn">{panel.ticketKey}</span>}
        <button className="x" onClick={closeDocs} aria-label="Cerrar documentos">×</button>
      </header>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'docs'} className={tab === 'docs' ? 'cur' : ''} onClick={() => setTab('docs')}>Documentos</button>
        <button role="tab" aria-selected={tab === 'del'} className={tab === 'del' ? 'cur' : ''} onClick={() => setTab('del')}>Entregables</button>
        <button role="tab" aria-selected={tab === 'ws'} className={tab === 'ws' ? 'cur' : ''} onClick={() => setTab('ws')}>Espacio de trabajo</button>
      </div>
      <div className="docs-body">
        {auth !== 'in' ? (
          <div className="login-hint">
            <b>Inicia sesión en Paperclip</b>
            <span>Los documentos de la empresa solo se muestran y se suben con una sesión de Paperclip de alguien que pertenezca a ella.</span>
            <div><a className="btn-primary" href={paperclipLoginUrl()} target="_blank" rel="noopener noreferrer">Abrir Paperclip</a></div>
          </div>
        ) : t.error ? (
          <div className="ops-err" role="alert">{t.status === 403 ? 'No tienes acceso a los documentos de esta empresa.' : t.error}</div>
        ) : tab === 'ws' ? <Workspace companyId={companyId} /> : tab === 'del' ? (t.tree ? <Deliverables data={data} tree={t.tree} /> : <div className="muted">Cargando…</div>) : (
          <>
            {files && t.tree ? (
              <UploadCard data={data} tree={t.tree} files={files} ticketKey={panel.ticketKey ?? null} projectId={panel.projectId ?? null} onDone={() => setFiles(null)} />
            ) : canUpload ? (
              <div className={`dropzone${panel.upload ? ' hot' : ''}`}>
                <span>Arrastra archivos aquí o</span>
                <button className="btn-primary" onClick={pick}>Elegir archivos</button>
                <span className="muted small">Hasta {t.tree!.maxFiles} archivos de {fmtSize(t.tree!.maxFile)}. Antes de subir verás a dónde va cada uno.</span>
                <input ref={input} type="file" multiple hidden aria-label="Elegir archivos para subir" onChange={(e) => { if (e.target.files?.length) setFiles([...e.target.files]); e.target.value = ''; }} />
              </div>
            ) : flags.readonly ? <div className="muted ro-note">Modo de solo lectura: se puede consultar y descargar.</div> : null}
            <div className="doc-tools">
              <input className="doc-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar documento, proyecto, ticket…" aria-label="Buscar documentos" />
              <label className="chk"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Archivados</label>
            </div>
            {t.loading && !t.tree && <div className="muted">Cargando…</div>}
            {t.tree && groups.n === 0 && <div className="muted">{q ? 'Nada coincide con la búsqueda.' : archived ? 'No hay documentos archivados.' : 'Todavía no hay documentos. Sube el primero.'}</div>}
            {order.map((proj) => (
              <details key={proj} className="doc-group" open={!!q || proj === focus || order.length <= 6 || undefined}>
                <summary>{nameOf(proj)} <span className="muted">({[...groups.by.get(proj)!.values()].reduce((n, l) => n + l.length, 0)})</span></summary>
                {[...groups.by.get(proj)!.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([cat, list]) => (
                  <div key={cat} className="doc-cat">
                    <h5>{categoryLabel(cat)}</h5>
                    <ul className="doc-list">{list.map((i) => <DocRow key={i.path} data={data} tree={t.tree!} item={i} write={write} />)}</ul>
                  </div>
                ))}
              </details>
            ))}
            {t.tree && <div className="muted small">Los agentes los ven en <code>{t.tree.root}/</code> (índice: INDEX.md).</div>}
          </>
        )}
      </div>
    </section>
  );
}
