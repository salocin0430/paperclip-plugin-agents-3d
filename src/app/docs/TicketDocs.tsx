// "Documentos" tab of a ticket: what Paperclip keeps on the ticket (documents, work products, attachments)
// and the files uploaded for it into the company docs tree.
import { useEffect, useState } from 'react';
import { getOps } from '../ops/api';
import { canWrite, useOps } from '../ops/state';
import type { OpsAttachment, OpsDocument, OpsWorkProduct } from '../ops/types';
import type { CompanyData } from '../state/store';
import { timeAgo } from '../util/env';
import { downloadFile, getDocs, type DocItem, type DocTree } from './api';
import { DeliverableList, zipDeliverables } from './Panel';
import { docsEnabled, fmtSize, openDocs, openViewer, useDocs, VIEWABLE } from './state';

export default function TicketDocs({ data, issueId, ticketKey }: { data: CompanyData; issueId: string; ticketKey: string }) {
  const write = useOps(canWrite);
  const version = useDocs((s) => s.version);
  const [docs, setDocs] = useState<OpsDocument[] | null>(null);
  const [products, setProducts] = useState<OpsWorkProduct[]>([]);
  const [atts, setAtts] = useState<OpsAttachment[]>([]);
  const [tree, setTree] = useState<DocTree | null>(null);
  const [error, setError] = useState<string | null>(null);
  const companyId = data.company.id;
  useEffect(() => {
    let alive = true;
    void getOps().then(async (api) => {
      const [d, p, a] = await Promise.all([api.documents(issueId).catch(() => []), api.workProducts(issueId).catch(() => []), api.attachments(issueId).catch(() => [])]);
      if (alive) { setDocs(d); setProducts(p); setAtts(a); }
    });
    return () => { alive = false; };
  }, [issueId]);
  useEffect(() => {
    if (!docsEnabled()) return;
    let alive = true;
    getDocs().tree(companyId).then((t) => alive && setTree(t), (e) => alive && setError(e instanceof Error ? e.message : 'No se pudieron leer los documentos'));
    return () => { alive = false; };
  }, [companyId, version]);
  const linked: DocItem[] = (tree?.items ?? []).filter((i) => i.ticket === ticketKey && !i.archived && !i.deliverable);
  // Deliverables of this ticket and of everything that hangs from it, grouped by subtask.
  const family = new Set<string>([ticketKey]);
  for (let grew = true, guard = 0; grew && guard < 12; guard++) {
    grew = false;
    for (const t of data.tickets) if (t.parentKey && family.has(t.parentKey) && !family.has(t.key)) { family.add(t.key); grew = true; }
  }
  const delivered = new Map<string, DocItem[]>();
  for (const i of tree?.items ?? []) if (i.deliverable && i.ticket && family.has(i.ticket)) delivered.set(i.ticket, [...(delivered.get(i.ticket) ?? []), i]);
  const deliveredCount = [...delivered.values()].reduce((n, l) => n + l.length, 0);
  const openDoc = async (d: OpsDocument) => {
    try {
      const full = await (await getOps()).document(issueId, d.key);
      openViewer({ kind: 'text', companyId, title: full.title ?? d.key, body: full.body ?? '', origin: `Documento de ${ticketKey} en Paperclip` });
    } catch (e) {
      useOps.getState().notify(e instanceof Error ? e.message : 'No se pudo abrir', true);
    }
  };
  const viewableAtt = (a: OpsAttachment) => /^(image\/(png|jpeg|gif|webp)|text\/(markdown|plain)|application\/pdf)/.test(a.contentType) || VIEWABLE.test(a.originalFilename ?? '');
  return (
    <div className="ops t-docs">
      {docsEnabled() && <>
      <h4>Entregables del agente ({tree ? deliveredCount : '…'})</h4>
      {tree && deliveredCount === 0 && <div className="muted">Todavía no hay entregables. El agente los deja en <code>{tree.root}/entregables/{ticketKey}/</code> y aparecen aquí solos.</div>}
      {tree && [...delivered.entries()].sort((a, b) => (a[0] === ticketKey ? -1 : b[0] === ticketKey ? 1 : a[0].localeCompare(b[0]))).map(([k, list]) => (
        <div key={k} className="doc-cat">
          <h5>{k === ticketKey ? 'De este ticket' : `Subtarea ${k} · ${data.ticketByKey.get(k)?.title ?? ''}`} <button className="link" onClick={() => zipDeliverables(companyId, tree, k)}>Descargar todo (.zip)</button></h5>
          <DeliverableList data={data} tree={tree} items={list} />
        </div>
      ))}
      </>}
      <h4>Documentos del ticket en Paperclip ({docs?.length ?? '…'})</h4>
      <ul className="doc-list">
        {(docs ?? []).map((d) => (
          <li key={d.key}><button className="doc-name" onClick={() => void openDoc(d)}><b>📝 {d.title ?? d.key}</b><span className="muted small">{d.key}{d.updatedAt ? ` · ${timeAgo(d.updatedAt)}` : ''}</span></button></li>
        ))}
        {docs?.length === 0 && <li className="muted">El agente no ha dejado documentos en este ticket.</li>}
      </ul>
      {products.length > 0 && (
        <>
          <h4>Productos de trabajo ({products.length})</h4>
          <ul className="doc-list">
            {products.map((p) => (
              <li key={p.id}>{p.url && /^https?:\/\//.test(p.url)
                ? <a className="doc-name" href={p.url} target="_blank" rel="noopener noreferrer"><b>🔗 {p.title}</b><span className="muted small">{p.type} · {p.status}{p.summary ? ` · ${p.summary}` : ''}</span></a>
                : <span className="doc-name off"><b>📦 {p.title}</b><span className="muted small">{p.type} · {p.status}{p.summary ? ` · ${p.summary}` : ''}</span></span>}</li>
            ))}
          </ul>
        </>
      )}
      {atts.length > 0 && (
        <>
          <h4>Adjuntos ({atts.length})</h4>
          <ul className="doc-list">
            {atts.map((a) => (
              <li key={a.id}>{viewableAtt(a)
                ? <button className="doc-name" onClick={() => openViewer({ kind: 'url', companyId, title: a.originalFilename ?? 'adjunto', url: a.url, contentType: a.contentType })}><b>📎 {a.originalFilename ?? 'adjunto'}</b><span className="muted small">{fmtSize(a.byteSize)}</span></button>
                : <a className="doc-name" href={a.url} target="_blank" rel="noopener noreferrer"><b>📎 {a.originalFilename ?? 'adjunto'}</b><span className="muted small">{fmtSize(a.byteSize)} · descargar</span></a>}</li>
            ))}
          </ul>
        </>
      )}
      {docsEnabled() && <>
      <h4>Archivos subidos para este ticket ({linked.length})</h4>
      {error && <div className="muted small">{error}</div>}
      <ul className="doc-list">
        {linked.map((i) => (
          <li key={i.path} className="doc-row"><div className="doc-main">
            <button className="doc-name" onClick={() => (VIEWABLE.test(i.name) ? openViewer({ kind: 'ws', companyId, path: `${tree!.docsDir}/${i.path}` }) : void downloadFile(companyId, i.path, i.name, true))}><b>{i.name}</b><span className="muted small">{fmtSize(i.size)} · {timeAgo(i.uploadedAt ?? i.mtime)}{i.uploader ? ` · ${i.uploader.name}` : ''}</span></button>
            <button className="x" onClick={() => void downloadFile(companyId, i.path, i.name, true)} aria-label={`Descargar ${i.name}`} title="Descargar">⭳</button>
          </div></li>
        ))}
        {tree && linked.length === 0 && <li className="muted">Nada subido para {ticketKey} todavía.</li>}
      </ul>
      <div className="ops-actions">
        {write && <button className="btn-primary" onClick={() => openDocs({ companyId, ticketKey, projectId: data.ticketByKey.get(ticketKey)?.projectId, upload: true })}>📎 Subir documento a {ticketKey}</button>}
        <button className="btn-soft" onClick={() => openDocs({ companyId, ticketKey, query: ticketKey })}>Ver todos los documentos</button>
      </div>
      </>}
    </div>
  );
}
