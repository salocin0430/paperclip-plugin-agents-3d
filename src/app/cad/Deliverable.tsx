// Approval beside a deliverable: the ticket's pending question/confirmation docked next to the file, a
// "comentar sobre este archivo" box, and the list of other versions (borrador-1, borrador-2, final…) of the
// same file for an A/B comparison. Writes go through the same ops API (and the same session) as the panels.
import { useEffect, useState } from 'react';
import { InteractionCard } from '../ops/Panels';
import { getOps } from '../ops/api';
import { canWrite, useOps } from '../ops/state';
import type { OpsInteraction } from '../ops/types';
import { useStore } from '../state/store';
import { flags } from '../util/env';
import { getDocs } from '../docs/api';
import { deliverableOf } from './versions';

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

export function DeliverableDock({ companyId, path, onClose }: { companyId: string; path: string; onClose: () => void }) {
  const d = deliverableOf(path);
  const data = useStore((s) => s.data);
  const auth = useOps((s) => s.auth);
  const write = useOps(canWrite);
  const ticket = d && data?.company.id === companyId ? data.ticketByKey.get(d.key) : undefined;
  const [items, setItems] = useState<OpsInteraction[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [where, setWhere] = useState<string>(path);
  useEffect(() => {
    let alive = true;
    void getDocs().tree(companyId).then((t) => alive && setWhere(`${t.wsRoot}/${path}`), () => {});
    return () => { alive = false; };
  }, [companyId, path]);
  useEffect(() => {
    if (!ticket || auth !== 'in') return setItems([]);
    let alive = true;
    void getOps().then((o) => o.interactions(ticket.id)).then((l) => alive && setItems(l.filter((i) => i.status === 'pending')), () => alive && setItems([]));
    return () => { alive = false; };
  }, [ticket, auth]);
  if (!d || !data) return null;
  const send = async () => {
    const body = text.trim();
    if (!body || !ticket) return;
    setBusy(true); setErr(null);
    try {
      await (await getOps()).addComment(ticket.id, `Sobre \`${where}\`:\n\n${body}`, newId());
      setText(''); setSent('Comentario enviado al ticket.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No se pudo enviar el comentario');
    } finally {
      setBusy(false);
    }
  };
  return (
    <aside className="reader-dock" aria-label={`Aprobación de ${d.key}`}>
      <div className="dock-head">
        <b>Entregable de {d.key}</b>
        <button className="btn-soft small" onClick={() => useStore.getState().selectTicket(d.key)}>Abrir ticket</button>
        <button className="x" onClick={onClose} aria-label="Ocultar aprobación">×</button>
      </div>
      {ticket && <div className="muted small">{ticket.title}</div>}
      {auth !== 'in' ? <div className="muted small">Inicia sesión en Paperclip para aprobar o comentar.</div> : !ticket ? <div className="muted small">El ticket {d.key} no está cargado en esta vista.</div> : (
        <>
          {items === null && <div className="muted small">Buscando peticiones pendientes…</div>}
          {items?.length === 0 && <div className="muted small">El agente no ha pedido nada sobre este ticket.</div>}
          {items?.map((it) => <InteractionCard key={it.id} it={it} data={data} issueId={ticket.id} issueKey={d.key} onChanged={(next) => setItems((l) => (l ?? []).map((x) => (x.id === next.id ? next : x)).filter((x) => x.status === 'pending' || x.id === next.id))} />)}
          {write ? (
            <div className="dock-comment">
              <label className="small" htmlFor="dock-c">Comentar sobre este archivo</label>
              <textarea id="dock-c" rows={3} value={text} onChange={(e) => { setText(e.target.value); setSent(null); }} placeholder="Qué cambiar o qué está bien…" />
              <div className="muted small">Se publica en {d.key} citando <code>{where}</code>.</div>
              {err && <div className="ops-err small" role="alert">{err}</div>}
              {sent && <div className="ok small" role="status">{sent}</div>}
              <button className="btn-primary" disabled={busy || !text.trim()} onClick={() => void send()}>{busy ? 'Enviando…' : 'Comentar'}</button>
            </div>
          ) : flags.readonly ? <div className="muted small">Modo de solo lectura.</div> : null}
        </>
      )}
    </aside>
  );
}
