// Operations panels (lazy chunk): agent control, ticket conversation, run transcripts, inbox, new task.
// Plain DOM; nothing here touches the 3D scene except through the shared store (selection).
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { STAGE_COLOR, STAGE_LABEL, roleLook } from '../scene/palette';
import { ackReply, openReply, useWatch, watchAfterComment } from '../voice/watch';
import type { Session as DictSession } from '../voice/dictate';
import { useStore, type CompanyData } from '../state/store';
import type { Stage } from '../types';
import { clockTime, flags, timeAgo } from '../util/env';
import { linkifyPaths } from '../docs/links';
import { docsEnabled, openDocs } from '../docs/state';
import TicketTree from '../tree/Tree';
import { useTreeExtra, type Flat } from '../tree/model';
import { getOps, paperclipLoginUrl } from './api';
import { renderMarkdown } from './md';
import { canWrite, onOpsEvent, recheckSession, useOps, type Overlay } from './state';
import { TranscriptBuilder } from './transcript';
import type { OpsAgent, OpsApi, OpsApproval, OpsAttachment, OpsComment, OpsInteraction, OpsIssue, OpsLiveEvent, OpsRun, QuestionAnswer, TranscriptEntry } from './types';

const RUN_STATUS_ES: Record<string, string> = { failed: 'falló', cancelled: 'cancelada', timed_out: 'se agotó el tiempo', interrupted: 'interrumpida', succeeded: 'terminó' };
const STAGES: Stage[] = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'];
const OPEN_ORDER: Stage[] = ['in_progress', 'in_review', 'blocked', 'todo', 'backlog', 'done', 'cancelled'];
const RUN_ES: Record<string, string> = { queued: 'En cola', scheduled_retry: 'Reintento programado', running: 'En ejecución', succeeded: 'Completada', interrupted: 'Interrumpida', failed: 'Fallida', cancelled: 'Cancelada', timed_out: 'Tiempo agotado' };
const AGENT_ES: Record<string, string> = { active: 'Activo', paused: 'En pausa', idle: 'Libre', running: 'Trabajando', error: 'Con error', pending_approval: 'Pendiente de aprobación', terminated: 'Dado de baja' };
const isLive = (r: OpsRun) => r.status === 'running' || r.status === 'queued';
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Error desconocido');
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}-4000-8000-000000000000`);

/* ───────────────────────────── plumbing ───────────────────────────── */

interface Async<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload(): void;
  set(next: T): void;
}

function useAsync<T>(fn: (api: OpsApi) => Promise<T>, deps: unknown[]): Async<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const seq = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const run = useCallback((quiet: boolean) => {
    const my = ++seq.current;
    if (!quiet) setState((s) => ({ ...s, loading: true }));
    getOps()
      .then((api) => fnRef.current(api))
      .then((data) => my === seq.current && setState({ data, error: null, loading: false }))
      .catch((e) => my === seq.current && setState((s) => ({ data: quiet ? s.data : null, error: errText(e), loading: false })));
  }, []);
  useEffect(() => {
    setState({ data: null, error: null, loading: true });
    run(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { ...state, reload: () => run(true), set: (next) => setState({ data: next, error: null, loading: false }) };
}

/**
 * Refetch when the live channel says something relevant changed. Without a live channel (logged-in but
 * WebSocket unavailable) the open view alone is polled every 5 s while the tab is visible.
 */
function useLive(match: (e: OpsLiveEvent) => boolean, reload: () => void): void {
  const connected = useOps((s) => s.connected);
  const ref = useRef({ match, reload });
  ref.current = { match, reload };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onOpsEvent((e) => {
      if (!ref.current.match(e)) return;
      clearTimeout(timer);
      timer = setTimeout(() => ref.current.reload(), 450);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    if (connected) return;
    const t = setInterval(() => {
      if (!document.hidden) ref.current.reload();
    }, 5000);
    return () => clearInterval(t);
  }, [connected]);
}

function Md({ text, className = '' }: { text: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  const ref = useRef<HTMLDivElement>(null);
  const companyId = useStore((s) => s.data?.company.id);
  const signedIn = useOps((s) => s.auth === 'in');
  // Workspace paths that resolve to one viewable file become links to the reader (built as DOM, never as HTML).
  useEffect(() => {
    if (ref.current && companyId && signedIn && docsEnabled() && /\.(md|markdown|txt|pdf|png|jpe?g|gif|webp|svg|csv|json|ya?ml|log)\b/i.test(text)) linkifyPaths(ref.current, companyId);
  }, [html, companyId, signedIn, text]);
  // Sanitised by renderMarkdown (marked + DOMPurify allow-list); see md.ts.
  return <div ref={ref} className={`md ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

function Busy({ a, empty, children }: { a: Async<unknown>; empty?: string; children: ReactNode }) {
  if (a.loading && a.data === null) return <div className="muted">Cargando…</div>;
  if (a.error && a.data === null) {
    return (
      <div className="ops-err">
        {a.error} <button className="link" onClick={a.reload}>Reintentar</button>
      </div>
    );
  }
  if (empty && Array.isArray(a.data) && a.data.length === 0) return <div className="muted">{empty}</div>;
  return <>{children}</>;
}

export function LoginHint({ what }: { what: string }) {
  const auth = useOps((s) => s.auth);
  if (auth === 'unknown') return <div className="muted">Comprobando sesión de Paperclip…</div>;
  return (
    <div className="login-hint">
      <b>Inicia sesión en Paperclip</b>
      <span>Para {what} hace falta tu sesión de Paperclip. La vista 3D sigue funcionando en solo lectura.</span>
      <div>
        <a className="btn-primary" href={paperclipLoginUrl()} target="_blank" rel="noopener noreferrer">Abrir Paperclip</a>
        <button className="link" onClick={recheckSession}>Ya he iniciado sesión</button>
      </div>
    </div>
  );
}

/** Paperclip issue → tree row. A parent outside the snapshot is fetched once (it gives the key and title). */
const parentAsked = new Set<string>();
function useIssueFlats(list: OpsIssue[] | null, data: CompanyData): Flat[] {
  const version = useTreeExtra((s) => s.version);
  const [keys, setKeys] = useState<Map<string, string>>(() => new Map());
  useEffect(() => {
    const missing = [...new Set((list ?? []).map((i) => i.parentId).filter((id): id is string => !!id && !data.ticketById.has(id) && !keys.has(id) && !parentAsked.has(id)))].slice(0, 20);
    if (!missing.length) return;
    missing.forEach((id) => parentAsked.add(id));
    void getOps().then((api) => Promise.all(missing.map((id) => api.issue(id).catch(() => null)))).then((found) => {
      const extra = new Map(useTreeExtra.getState().extra);
      const next = new Map(keys);
      for (const p of found) {
        if (!p?.identifier) continue;
        next.set(p.id, p.identifier);
        extra.set(p.identifier, { id: p.id, key: p.identifier, title: p.title, stage: p.status, parentKey: p.parentId ? data.ticketById.get(p.parentId)?.key ?? null : null, assigneeAgentId: p.assigneeAgentId, updatedAt: p.updatedAt, active: false });
      }
      setKeys(next);
      useTreeExtra.setState((s) => ({ extra, version: s.version + 1 }));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, data]);
  return useMemo(() => (list ?? []).filter((i) => i.identifier ?? data.ticketById.get(i.id)).map((i): Flat => {
    const scene = data.ticketById.get(i.id);
    return { id: i.id, key: i.identifier ?? scene!.key, title: i.title, stage: i.status, parentKey: i.parentId ? data.ticketById.get(i.parentId)?.key ?? keys.get(i.parentId) ?? scene?.parentKey ?? null : null, assigneeAgentId: i.assigneeAgentId, updatedAt: i.updatedAt, active: (scene?.activeAgentIds.length ?? 0) > 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [list, data, keys, version]);
}
const pickTicket = (key: string) => { useOps.getState().open(null); useStore.getState().selectTicket(key); };

function StageDot({ stage }: { stage: Stage }) {
  return <i className="dot" style={{ background: STAGE_COLOR[stage] }} title={STAGE_LABEL[stage]} />;
}

function agentName(data: CompanyData, id: string | null): string {
  return (id && data.agentById.get(id)?.name) || 'Agente';
}

function IssueRow({ issue, data }: { issue: OpsIssue; data: CompanyData }) {
  const key = issue.identifier ?? data.ticketById.get(issue.id)?.key ?? null;
  return (
    <button
      className="trow"
      disabled={!key}
      onClick={() => {
        if (!key) return;
        useOps.getState().open(null);
        useStore.getState().selectTicket(key);
      }}
    >
      <StageDot stage={issue.status} />
      <b>{key ?? '—'}</b>
      <span>{issue.title}</span>
    </button>
  );
}

function RunRow({ run, data, issueKey }: { run: OpsRun; data: CompanyData; issueKey?: string | null }) {
  const key = issueKey ?? (run.issueId ? data.ticketById.get(run.issueId)?.key : null) ?? null;
  return (
    <button className="runrow" onClick={() => useOps.getState().open({ kind: 'run', runId: run.id, issueKey: key })}>
      <i className={`rs rs-${run.status}`} />
      <span className="r-main">
        <b>{RUN_ES[run.status] ?? run.status}</b> · {agentName(data, run.agentId)}
        {key ? ` · ${key}` : ''}
      </span>
      <time>{run.startedAt ? timeAgo(run.startedAt) : run.createdAt ? timeAgo(run.createdAt) : ''}</time>
    </button>
  );
}

/* ───────────────────────────── Agent ───────────────────────────── */

function AgentOps({ data, agentId }: { data: CompanyData; agentId: string }) {
  const write = useOps(canWrite);
  const agent = useAsync((api) => api.agent(agentId), [agentId]);
  const issues = useAsync((api) => api.agentIssues(data.company.id, agentId), [agentId, data.company.id]);
  const runs = useAsync((api) => api.agentRuns(data.company.id, agentId, 12), [agentId, data.company.id]);
  const [busy, setBusy] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  useLive((e) => e.agentId === agentId || (e.kind === 'issue' && !!issues.data?.some((i) => i.id === e.issueId)), () => {
    agent.reload();
    issues.reload();
    runs.reload();
  });

  const openFlats = useIssueFlats(useMemo(() => (issues.data ?? []).filter((i) => i.status !== 'done' && i.status !== 'cancelled'), [issues.data]), data);
  const act = async (name: string, fn: (api: OpsApi) => Promise<OpsAgent | void>, ok: string) => {
    setBusy(name);
    try {
      const api = await getOps();
      const res = await fn(api);
      if (res) agent.set(res);
      useOps.getState().notify(ok);
      runs.reload();
    } catch (e) {
      useOps.getState().notify(errText(e), true);
    } finally {
      setBusy(null);
    }
  };

  const a = agent.data;
  const allPending = useOps((s) => s.pending);
  const asked = allPending.filter((p) => p.createdByAgentId === agentId);
  const live = runs.data?.find(isLive) ?? null;
  const last = runs.data?.find((r) => !isLive(r)) ?? null;
  const sorted = [...(issues.data ?? [])].sort((x, y) => OPEN_ORDER.indexOf(x.status) - OPEN_ORDER.indexOf(y.status) || (x.updatedAt < y.updatedAt ? 1 : -1));
  const open = sorted.filter((i) => i.status !== 'done' && i.status !== 'cancelled');
  const closed = sorted.filter((i) => i.status === 'done' || i.status === 'cancelled');

  return (
    <div className="ops">
      {asked.map((p) => (
        <button key={p.interactionId} className="asked" onClick={() => p.issueKey && useStore.getState().selectTicket(p.issueKey)}>
          <span className="q-badge">?</span>
          <span>
            <b>Te hizo una pregunta{p.issueKey ? ` · ${p.issueKey}` : ''}</b>
            <em>{p.firstQuestion ?? p.title ?? 'Abrir para responder'}</em>
          </span>
          <i>Responder →</i>
        </button>
      ))}
      <h4>Ahora</h4>
      <Busy a={runs}>
        {live ? (
          <button className="now live" onClick={() => useOps.getState().open({ kind: 'run', runId: live.id })}>
            <i className="pulse" />
            <span>
              <b>{RUN_ES[live.status] ?? live.status}</b>
              {live.issueId && data.ticketById.get(live.issueId) ? ` · ${data.ticketById.get(live.issueId)!.key}` : ''}
              <em>{live.startedAt ? `desde ${clockTime(live.startedAt)}` : 'esperando turno'} · ver en vivo →</em>
            </span>
          </button>
        ) : (
          <div className="now">
            <span>
              <b>Sin ejecución activa</b>
              <em>{last ? `Última: ${RUN_ES[last.status] ?? last.status}, ${last.finishedAt ? timeAgo(last.finishedAt) : ''}` : 'Aún no tiene ejecuciones registradas.'}</em>
            </span>
          </div>
        )}
      </Busy>
      {a && (a.pauseReason || a.errorReason) && <div className="ops-note">{a.errorReason ?? `En pausa (${a.pauseReason})`}</div>}

      {write && (
        <div className="ops-actions">
          <button className="btn-primary" onClick={() => useOps.getState().open({ kind: 'new', agentId })}>+ Nueva tarea</button>
          {a?.status === 'paused' ? (
            <button className="btn-soft" disabled={!!busy} onClick={() => act('resume', (api) => api.resumeAgent(agentId), 'Agente reanudado')}>Reanudar</button>
          ) : (
            <button className="btn-soft" disabled={!!busy || !a} onClick={() => act('pause', (api) => api.pauseAgent(agentId), 'Agente en pausa')}>Pausar</button>
          )}
          <button className="btn-soft" disabled={!!busy || a?.status === 'paused'} onClick={() => act('wake', (api) => api.wakeAgent(agentId), 'Se ha pedido al agente que despierte')}>Despertar</button>
        </div>
      )}

      <h4>Sus tickets abiertos ({open.length})</h4>
      <Busy a={issues} empty="No tiene tickets asignados.">
        <div className="rows">
          <TicketTree data={data} items={openFlats} viewId="agent" onPick={pickTicket} empty="Nada abierto ahora mismo." />
        </div>
        {closed.length > 0 && (
          <>
            <button className="link" onClick={() => setShowClosed(!showClosed)}>{showClosed ? 'Ocultar cerrados' : `Ver recientes cerrados (${closed.length})`}</button>
            {showClosed && <div className="rows">{closed.slice(0, 20).map((i) => <IssueRow key={i.id} issue={i} data={data} />)}</div>}
          </>
        )}
      </Busy>

      <h4>Ejecuciones recientes</h4>
      <Busy a={runs} empty="Sin ejecuciones.">
        <div className="rows">{(runs.data ?? []).slice(0, 8).map((r) => <RunRow key={r.id} run={r} data={data} />)}</div>
      </Busy>
    </div>
  );
}

/* ───────────────────────────── Questions and confirmations from agents ───────────────────────────── */

interface Question {
  id: string;
  prompt: string;
  helpText?: string | null;
  selectionMode?: 'single' | 'multi';
  required?: boolean;
  allowOther?: boolean;
  options?: Array<{ id: string; label: string; description?: string | null; freeText?: boolean }>;
}
const INT_KIND_ES: Record<string, string> = {
  ask_user_questions: 'Pregunta', request_confirmation: 'Confirmación', request_checkbox_confirmation: 'Confirmación con opciones',
  request_item_verdicts: 'Revisión por elementos', suggest_tasks: 'Tareas propuestas', connection_intent: 'Conexión de una app',
};
const INT_STATUS_ES: Record<string, string> = { pending: 'Pendiente', answered: 'Respondida', accepted: 'Aceptada', rejected: 'Rechazada', cancelled: 'Cancelada', expired: 'Caducada', failed: 'Fallida' };
const OUTCOME_ES: Record<string, string> = {
  skipped: 'Se omitió', withdrawn: 'El agente la retiró', issue_closed: 'El ticket se cerró', addressee_deleted: 'El destinatario ya no existe',
  superseded_by_comment: 'Sustituida por un comentario', superseded_by_newer_interaction: 'Sustituida por una pregunta más reciente', superseded_by_newer_request: 'Sustituida por una petición más reciente', stale_target: 'El documento cambió',
};
const OTHER = '__other__';

function paperclipIssueUrl(data: CompanyData, key: string | null): string {
  const base = paperclipLoginUrl().replace(/\/+$/, '');
  return key ? `${base}/${encodeURIComponent(data.company.key)}/issues/${encodeURIComponent(key)}` : `${base}/`;
}

/** Kinds answered here. A confirmation that gates a tool call, a secret or an app connection is left to Paperclip. */
function answerable(it: OpsInteraction): boolean {
  if (it.kind === 'ask_user_questions') return Array.isArray(it.payload.questions);
  if (it.kind === 'request_confirmation') return !it.payload.toolAction && !it.payload.secretProposal && !it.payload.connectionAuthorization;
  return it.kind === 'request_checkbox_confirmation';
}

function QuestionForm({ it, issueId, onDone }: { it: OpsInteraction; issueId: string; onDone: (next: OpsInteraction) => void }) {
  const questions = (it.payload.questions as Question[]) ?? [];
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [otherOn, setOtherOn] = useState<Record<string, boolean>>({});
  const [otherText, setOtherText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tried, setTried] = useState(false);

  const answered = (q: Question) => (picked[q.id]?.length ?? 0) > 0 || (otherOn[q.id] && !!otherText[q.id]?.trim());
  const missing = questions.filter((q) => q.required && !answered(q));

  const toggle = (q: Question, optionId: string, free: boolean) => {
    const multi = q.selectionMode === 'multi';
    if (free) {
      // The free-text choice is sent as the question's otherText, not as an option id.
      setOtherOn((o) => ({ ...o, [q.id]: !o[q.id] }));
      if (!multi) setPicked((p) => ({ ...p, [q.id]: [] }));
      return;
    }
    setPicked((p) => {
      const cur = p[q.id] ?? [];
      return { ...p, [q.id]: multi ? (cur.includes(optionId) ? cur.filter((x) => x !== optionId) : [...cur, optionId]) : [optionId] };
    });
    if (!multi) setOtherOn((o) => ({ ...o, [q.id]: false }));
  };

  const submit = async () => {
    setTried(true);
    if (missing.length) return;
    const answers: QuestionAnswer[] = questions.map((q) => {
      const text = otherOn[q.id] ? otherText[q.id]?.trim() ?? '' : '';
      return { questionId: q.id, optionIds: picked[q.id] ?? [], ...(text ? { otherText: text } : {}) };
    });
    setBusy(true);
    setErr(null);
    try {
      const api = await getOps();
      onDone(await api.respondInteraction(issueId, it.id, answers));
      useOps.getState().notify('Respuesta enviada');
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="q-form">
      {questions.map((q, n) => {
        const options = q.options ?? [];
        const hasFree = options.some((o) => o.freeText);
        const all = [...options, ...(q.allowOther !== false && !hasFree ? [{ id: OTHER, label: 'Otra respuesta', description: null, freeText: true }] : [])];
        const multi = q.selectionMode === 'multi';
        return (
          <fieldset key={q.id} className={tried && q.required && !answered(q) ? 'missing' : ''}>
            <legend>
              {questions.length > 1 && <b className="q-n">{n + 1}</b>}
              <Md text={q.prompt} />
              {q.required ? <em className="req">obligatoria</em> : <em>opcional</em>}
            </legend>
            {q.helpText && <div className="muted q-help">{q.helpText}</div>}
            {multi && !q.helpText && <div className="muted q-help">Puedes elegir varias.</div>}
            {all.map((o) => {
              const free = !!o.freeText;
              const on = free ? !!otherOn[q.id] : (picked[q.id] ?? []).includes(o.id);
              return (
                <label key={o.id} className={`q-opt${on ? ' on' : ''}`}>
                  <input type={multi ? 'checkbox' : 'radio'} name={`${it.id}:${q.id}`} checked={on} onChange={() => toggle(q, o.id, free)} />
                  <span>
                    <b>{free && o.id !== OTHER && /^(other|otro)$/i.test(o.label) ? 'Otra respuesta' : o.label}</b>
                    {o.description && <Md text={o.description} className="q-desc" />}
                  </span>
                </label>
              );
            })}
            {otherOn[q.id] && (
              <textarea rows={2} autoFocus placeholder="Escribe tu respuesta" aria-label="Otra respuesta" value={otherText[q.id] ?? ''} onChange={(e) => setOtherText((t) => ({ ...t, [q.id]: e.target.value }))} />
            )}
            {tried && q.required && !answered(q) && <div className="q-miss" role="alert">Falta responder esta pregunta.</div>}
          </fieldset>
        );
      })}
      {err && <div className="ops-err" role="alert">{err}</div>}
      <button className="btn-primary" disabled={busy} onClick={() => void submit()}>{busy ? 'Enviando…' : (typeof it.payload.submitLabel === 'string' && it.payload.submitLabel) || 'Enviar respuesta'}</button>
    </div>
  );
}

function ConfirmForm({ it, issueId, onDone }: { it: OpsInteraction; issueId: string; onDone: (next: OpsInteraction) => void }) {
  const p = it.payload as { prompt?: string; detailsMarkdown?: string | null; acceptLabel?: string | null; rejectLabel?: string | null; rejectRequiresReason?: boolean; options?: Array<{ id: string; label: string; description?: string | null }>; defaultSelectedOptionIds?: string[]; minSelected?: number; maxSelected?: number | null };
  const checkbox = it.kind === 'request_checkbox_confirmation';
  const [sel, setSel] = useState<string[]>(p.defaultSelectedOptionIds ?? []);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const min = p.minSelected ?? 0;
  const max = p.maxSelected ?? Infinity;
  const run = async (fn: (api: OpsApi) => Promise<OpsInteraction>, ok: string) => {
    setBusy(true);
    setErr(null);
    try {
      onDone(await fn(await getOps()));
      useOps.getState().notify(ok);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="q-form">
      {p.prompt && <Md text={p.prompt} />}
      {p.detailsMarkdown && <Md text={p.detailsMarkdown} className="q-desc" />}
      {checkbox && (p.options ?? []).map((o) => (
        <label key={o.id} className={`q-opt${sel.includes(o.id) ? ' on' : ''}`}>
          <input type="checkbox" checked={sel.includes(o.id)} onChange={() => setSel((c) => (c.includes(o.id) ? c.filter((x) => x !== o.id) : [...c, o.id]))} />
          <span><b>{o.label}</b>{o.description && <Md text={o.description} className="q-desc" />}</span>
        </label>
      ))}
      {checkbox && (sel.length < min || sel.length > max) && <div className="muted q-help">Elige {min === max ? min : `entre ${min} y ${max === Infinity ? 'todas' : max}`}.</div>}
      {err && <div className="ops-err" role="alert">{err}</div>}
      {rejecting ? (
        <div className="confirm" role="alertdialog" aria-label="Confirmar rechazo">
          <span>¿Responder que no?{p.rejectRequiresReason ? ' Hace falta un motivo.' : ''}</span>
          <textarea rows={2} placeholder="Motivo" aria-label="Motivo" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn-danger" disabled={busy || (!!p.rejectRequiresReason && !reason.trim())} onClick={() => run((api) => api.rejectInteraction(issueId, it.id, reason), 'Respondido: no')}>Sí, rechazar</button>
          <button className="btn-soft" onClick={() => setRejecting(false)}>Volver</button>
        </div>
      ) : (
        <div className="ops-actions">
          <button className="btn-primary" disabled={busy || (checkbox && (sel.length < min || sel.length > max))} onClick={() => run((api) => api.acceptInteraction(issueId, it.id, checkbox ? sel : undefined), 'Confirmado')}>{p.acceptLabel || 'Confirmar'}</button>
          <button className="btn-soft" disabled={busy} onClick={() => setRejecting(true)}>{p.rejectLabel || 'Rechazar'}…</button>
        </div>
      )}
    </div>
  );
}

/** What was asked and what was answered, for resolved interactions and for kinds that are not answered here. */
function InteractionSummary({ it }: { it: OpsInteraction }) {
  const questions = Array.isArray(it.payload.questions) ? (it.payload.questions as Question[]) : [];
  const answers = Array.isArray(it.result?.answers) ? (it.result!.answers as QuestionAnswer[]) : [];
  const outcome = typeof it.result?.outcome === 'string' ? it.result.outcome : typeof it.result?.expirationReason === 'string' ? it.result.expirationReason : null;
  const tasks = Array.isArray(it.payload.tasks) ? (it.payload.tasks as Array<{ title?: string }>) : [];
  const items = Array.isArray(it.payload.items) ? (it.payload.items as Array<{ label?: string }>) : [];
  const options = Array.isArray(it.payload.options) ? (it.payload.options as Array<{ id: string; label: string }>) : [];
  const chosen = Array.isArray(it.result?.selectedOptionIds) ? (it.result!.selectedOptionIds as string[]) : [];
  return (
    <div className="q-sum">
      {typeof it.payload.prompt === 'string' && <Md text={it.payload.prompt} />}
      {questions.map((q) => {
        const a = answers.find((x) => x.questionId === q.id);
        const labels = (a?.optionIds ?? []).map((id) => q.options?.find((o) => o.id === id)?.label ?? id);
        return (
          <div key={q.id} className="q-qa">
            <Md text={q.prompt} />
            {it.status !== 'pending' && (
              <div className="q-ans">
                {labels.map((l) => <span key={l} className="chip">{l}</span>)}
                {a?.otherText && <Md text={a.otherText} className="q-other" />}
                {!labels.length && !a?.otherText && <span className="muted">Sin respuesta</span>}
              </div>
            )}
          </div>
        );
      })}
      {tasks.length > 0 && <ul className="q-list">{tasks.slice(0, 12).map((t, i) => <li key={i}>{t.title ?? 'Tarea'}</li>)}</ul>}
      {items.length > 0 && <ul className="q-list">{items.slice(0, 12).map((t, i) => <li key={i}>{t.label ?? 'Elemento'}</li>)}</ul>}
      {chosen.length > 0 && <div className="q-ans">{chosen.map((id) => <span key={id} className="chip">{options.find((o) => o.id === id)?.label ?? id}</span>)}</div>}
      {typeof it.result?.reason === 'string' && it.result.reason && <div className="muted">Motivo: {it.result.reason}</div>}
      {outcome && OUTCOME_ES[outcome] && <div className="muted">{OUTCOME_ES[outcome]}.</div>}
    </div>
  );
}

export function InteractionCard({ it, data, issueId, issueKey, onChanged }: { it: OpsInteraction; data: CompanyData; issueId: string; issueKey: string | null; onChanged: (next: OpsInteraction) => void }) {
  const write = useOps(canWrite);
  const me = useOps((s) => s.session?.userId ?? null);
  const pending = it.status === 'pending';
  const can = pending && answerable(it);
  const who = it.resolvedByUserId ? (it.resolvedByUserId === me ? 'Tú' : 'Board') : it.resolvedByAgentId ? agentName(data, it.resolvedByAgentId) : null;
  return (
    <div className={`qcard ${pending ? 'pending' : 'done'} st-${it.status}`} data-interaction-id={it.id} id={`interaction-${it.id}`}>
      <div className="m-head">
        <span className="q-badge">{pending ? '?' : '✓'}</span>
        <b>{pending ? `${agentName(data, it.createdByAgentId)} te ${it.kind === 'ask_user_questions' ? 'hizo una pregunta' : 'pide una respuesta'}` : `${INT_KIND_ES[it.kind] ?? 'Petición'} · ${INT_STATUS_ES[it.status] ?? it.status}`}</b>
        <time title={it.createdAt}>{clockTime(it.createdAt)}</time>
      </div>
      {it.title && <div className="q-title">{it.title}</div>}
      {can && write ? (
        it.kind === 'ask_user_questions' ? <QuestionForm it={it} issueId={issueId} onDone={onChanged} /> : <ConfirmForm it={it} issueId={issueId} onDone={onChanged} />
      ) : (
        <>
          <InteractionSummary it={it} />
          {pending && (
            <div className="q-ro">
              {can ? (flags.readonly ? 'Modo de solo lectura.' : 'Inicia sesión para responder.') : `Este tipo de petición (${INT_KIND_ES[it.kind] ?? it.kind}) se responde en Paperclip.`}{' '}
              <a href={paperclipIssueUrl(data, issueKey)} target="_blank" rel="noopener noreferrer">Abrir en Paperclip</a>
            </div>
          )}
        </>
      )}
      {!pending && who && <div className="q-by">Respondió {who}{it.resolvedAt ? ` · ${clockTime(it.resolvedAt)}` : ''}</div>}
    </div>
  );
}

/* ───────────────────────────── Ticket conversation ───────────────────────────── */

/* ───────────────────────────── Ticket header, thread and composer ───────────────────────────── */

const AGENT_STATE_ES: Record<string, string> = { working: 'trabajando', idle: 'libre', paused: 'en pausa', error: 'con error' };
const CHAT_TOP = 'agents3d:chat-top';
const dayLabel = (iso: string): string => {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Hoy';
  if (d.toDateString() === y.toDateString()) return 'Ayer';
  return d.toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' });
};

interface PickOption { id: string; label: string; sub?: string; color?: string; current?: boolean; danger?: boolean }
/** Chip that opens a small list in place. Keyboard: Enter/Space opens, arrows move, Escape closes. */
function Picker({ label, title, color, options, onPick, disabled, up }: { label: ReactNode; title: string; color?: string; options: PickOption[]; onPick: (id: string) => void; disabled?: boolean; up?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    (ref.current?.querySelector('[role="option"][aria-selected="true"], [role="option"]') as HTMLElement | null)?.focus();
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(e.currentTarget.querySelectorAll('[role="option"]') as NodeListOf<HTMLElement>)];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return (
    <span className={`pick${open ? ' open' : ''}${up ? ' up' : ''}`} ref={ref}>
      <button className="chip-btn" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} title={title} aria-label={title} onClick={() => setOpen(!open)}>
        {color && <i className="dot" style={{ background: color }} />}
        <span>{label}</span>
        {!disabled && <i className="car">▾</i>}
      </button>
      {open && (
        <div className="pick-list" role="listbox" aria-label={title} onKeyDown={move}>
          {options.map((o) => (
            <button key={o.id} role="option" aria-selected={!!o.current} className={`${o.current ? 'cur' : ''}${o.danger ? ' danger' : ''}`} onClick={() => { setOpen(false); if (!o.current) onPick(o.id); }}>
              {o.color && <i className="dot" style={{ background: o.color }} />}
              <span>{o.label}{o.sub && <small>{o.sub}</small>}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

const BOARD = '__board';
function useIssueOps(data: CompanyData, issueId: string, issue: Async<OpsIssue>) {
  const me = useOps((s) => s.session?.userId ?? null);
  const [busy, setBusy] = useState(false);
  const key = issue.data?.identifier ?? data.ticketById.get(issueId)?.key ?? 'El ticket';
  const patch = async (p: Parameters<OpsApi['updateIssue']>[1], ok: string): Promise<boolean> => {
    setBusy(true);
    try {
      const api = await getOps();
      issue.set(await api.updateIssue(issueId, p));
      useOps.getState().notify(ok);
      return true;
    } catch (e) {
      useOps.getState().notify(errText(e), true);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const setStatus = (s: string) => patch({ status: s as Stage }, `${key} → ${STAGE_LABEL[s as Stage]}`);
  const assign = (v: string) => (v === BOARD ? patch({ assigneeAgentId: null, assigneeUserId: me }, `${key} asignado a ti`) : patch({ assigneeAgentId: v, assigneeUserId: null }, `${key} asignado a ${agentName(data, v)}`));
  const it = issue.data;
  const statusOptions: PickOption[] = STAGES.filter((s) => s !== 'cancelled').map((s) => ({ id: s, label: STAGE_LABEL[s], color: STAGE_COLOR[s], current: it?.status === s }));
  const assigneeOptions: PickOption[] = [
    { id: BOARD, label: 'A mí', sub: 'board', current: !!it && !it.assigneeAgentId && !!it.assigneeUserId },
    ...data.agents.map((a) => ({ id: a.id, label: a.name, sub: `${a.role} · ${AGENT_STATE_ES[a.state] ?? a.state}`, color: roleLook(`${a.role} ${a.name}`).vest, current: it?.assigneeAgentId === a.id })),
  ];
  const assigneeLabel = it?.assigneeAgentId ? agentName(data, it.assigneeAgentId) : it?.assigneeUserId ? 'Tú (board)' : 'Sin asignar';
  return { busy, patch, setStatus, assign, statusOptions, assigneeOptions, assigneeLabel, key };
}

function TicketHead({ data, issueId, ticketKey, onTab, onClose }: { data: CompanyData; issueId: string; ticketKey: string; onTab: (tab: string) => void; onClose: () => void }) {
  const write = useOps(canWrite);
  const issue = useAsync((api) => api.issue(issueId), [issueId]);
  const runs = useAsync((api) => api.issueRuns(issueId).catch(() => [] as OpsRun[]), [issueId]);
  useLive((e) => e.issueId === issueId, () => { issue.reload(); runs.reload(); });
  const ops = useIssueOps(data, issueId, issue);
  const [menu, setMenu] = useState(false);
  const [wide, setWide] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const scene = data.ticketById.get(issueId);
  const it = issue.data;
  const title = it?.title ?? scene?.title ?? '';
  const status = (it?.status ?? scene?.stage ?? 'todo') as Stage;
  const assignee = it?.assigneeAgentId ? data.agentById.get(it.assigneeAgentId) : undefined;
  const live = (runs.data ?? []).find((r) => r.status === 'running');
  const watched = useWatch((s) => s.list.find((w) => w.issueId === issueId));
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menu]);
  const agentAct = async (fn: (api: OpsApi) => Promise<unknown>, ok: string) => {
    setMenu(false);
    try {
      await fn(await getOps());
      useOps.getState().notify(ok);
    } catch (e) {
      useOps.getState().notify(errText(e), true);
    }
  };
  const item = (label: string, run: () => void, cls = '') => <button role="menuitem" className={cls} onClick={() => { setMenu(false); run(); }}>{label}</button>;
  return (
    <div className="t-head">
      <div className="t-row1">
        <span className="key">{ticketKey}</span>
        <button className={`t-title${wide ? ' wide' : ''}`} onClick={() => setWide(!wide)} aria-expanded={wide} title={wide ? 'Contraer el título' : 'Ver el título completo'}>{title || 'Cargando…'}</button>
        <div className="t-menu-wrap" ref={menuRef}>
          <button className="x" aria-haspopup="menu" aria-expanded={menu} aria-label="Más acciones del ticket" title="Más acciones" onClick={() => setMenu(!menu)}>⋯</button>
          {menu && (
            <div className="t-menu" role="menu" aria-label="Acciones del ticket">
              {write && item('Editar título, proyecto o padre…', () => onTab('actions'))}
              {write && item('Crear subtarea…', () => useOps.getState().open({ kind: 'new', parentKey: ticketKey, projectId: it?.projectId, agentId: it?.assigneeAgentId }))}
              {write && assignee && item(`Despertar a ${assignee.name}`, () => void agentAct((api) => api.wakeAgent(assignee.id), `Se ha pedido a ${assignee.name} que despierte`))}
              {write && assignee && (assignee.state === 'paused'
                ? item(`Reanudar a ${assignee.name}`, () => void agentAct((api) => api.resumeAgent(assignee.id), `${assignee.name} reanudado`))
                : item(`Pausar a ${assignee.name}`, () => void agentAct((api) => api.pauseAgent(assignee.id), `${assignee.name} en pausa`)))}
              {assignee && item(`Ver a ${assignee.name}`, () => useStore.getState().selectAgent(assignee.id))}
              {docsEnabled() && item('Documentos del ticket', () => onTab('docs'))}
              {item('Ir al inicio / descripción', () => { onTab('chat'); setTimeout(() => window.dispatchEvent(new CustomEvent(CHAT_TOP)), 60); })}
              <a role="menuitem" href={paperclipIssueUrl(data, ticketKey)} target="_blank" rel="noopener noreferrer" onClick={() => setMenu(false)}>Abrir en Paperclip ↗</a>
              {write && status !== 'cancelled' && item('Cancelar ticket…', () => setConfirmCancel(true), 'danger')}
            </div>
          )}
        </div>
        <button className="x" onClick={onClose} aria-label="Cerrar">×</button>
      </div>
      <div className="t-row2">
        <Picker label={STAGE_LABEL[status]} title={`Estado: ${STAGE_LABEL[status]}. Cambiar estado`} color={STAGE_COLOR[status]} options={ops.statusOptions} onPick={(s) => void ops.setStatus(s)} disabled={!write || ops.busy || !it} />
        <Picker label={ops.assigneeLabel} title={`Asignado a ${ops.assigneeLabel}. Reasignar`} color={assignee ? roleLook(`${assignee.role} ${assignee.name}`).vest : undefined} options={ops.assigneeOptions} onPick={(v) => void ops.assign(v)} disabled={!write || ops.busy || !it} />
        {live && <button className="t-live" onClick={() => useOps.getState().open({ kind: 'run', runId: live.id, issueKey: ticketKey })} title="Ver la ejecución en vivo"><i />{agentName(data, live.agentId)} está trabajando…</button>}
        {watched?.reply && <button className="t-live t-reply" onClick={() => { openReply(watched); ackReply(issueId); }} title="Ir a la respuesta (Luna deja de avisar de ella)">💬 {watched.reply.who} respondió</button>}
      </div>
      {confirmCancel && (
        <div className="confirm" role="alertdialog" aria-label="Confirmar cancelación">
          <span>¿Cancelar {ticketKey}? El agente dejará de trabajar en él.</span>
          <button className="btn-danger" disabled={ops.busy} onClick={() => void ops.patch({ status: 'cancelled' }, `${ticketKey} cancelado`).then(() => setConfirmCancel(false))}>Sí, cancelar</button>
          <button className="btn-soft" onClick={() => setConfirmCancel(false)}>No</button>
        </div>
      )}
    </div>
  );
}

interface SendOption { label: string; after: () => Promise<boolean> }
interface ComposerHandle { insert(text: string): void }
function Composer({ onSend, placeholder, quick, options, handle }: { onSend: (text: string) => Promise<boolean>; placeholder: string; quick?: ReactNode; options?: SendOption[]; handle?: { current: ComposerHandle | null } }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const grow = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(140, el.scrollHeight)}px`;
  };
  useEffect(grow, [text]);
  useEffect(() => {
    if (!handle) return;
    handle.current = { insert: (t) => { setText((cur) => (cur.trim() ? `${cur.replace(/\s+$/, '')}\n\n${t}` : t)); setTimeout(() => ref.current?.focus(), 0); } };
    return () => { handle.current = null; };
  }, [handle]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !wrap.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menu]);
  const send = async (after?: () => Promise<boolean>) => {
    const body = text.trim();
    if (!body || sending) return;
    setMenu(false);
    setSending(true);
    setText('');
    const ok = await onSend(body);
    // Rollback: a failed send puts the text back so nothing typed is lost.
    if (!ok) setText(body);
    else if (after) await after();
    setSending(false);
    ref.current?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };
  const can = !!text.trim() && !sending;
  /* Dictation: speech goes INTO the textbox (at the cursor) for review; nothing is sent by itself. */
  const [dict, setDict] = useState(false);
  const [interim, setInterim] = useState('');
  const sess = useRef<DictSession | null>(null);
  const caret = useRef<number | null>(null);
  const downAt = useRef(0);
  const canDictate = useMemo(() => { const w = window as unknown as Record<string, unknown>; return docsEnabled() && !!(w.SpeechRecognition || w.webkitSpeechRecognition); }, []);
  useEffect(() => () => sess.current?.stop(), []);
  const insertAt = (t: string) => setText((cur) => {
    const pos = Math.min(caret.current ?? cur.length, cur.length);
    const before = cur.slice(0, pos), after = cur.slice(pos);
    const pre = before && !/\s$/.test(before) ? ' ' : '';
    const post = after && !/^\s/.test(after) ? ' ' : '';
    caret.current = pos + pre.length + t.length;
    return `${before}${pre}${t}${post}${after}`;
  });
  const dictDown = async () => {
    if (sess.current) { sess.current.stop(); return; }
    downAt.current = Date.now();
    caret.current = ref.current ? ref.current.selectionStart ?? ref.current.value.length : null;
    const m = await import('../voice/dictate');
    const s = m.startDictation({
      interim: setInterim,
      final: insertAt,
      end: (err) => {
        sess.current = null;
        setDict(false);
        setInterim('');
        if (err) useOps.getState().notify(err, true);
        setTimeout(() => { const el = ref.current; if (el) { el.focus(); const c = caret.current ?? el.value.length; el.setSelectionRange(c, c); } }, 0);
      },
    }, 'hold');
    if (!s) return;
    sess.current = s;
    setDict(true);
    // Released already (a tap): from now on a pause ends it.
    if (!downAt.current) s.toTap();
  };
  const dictUp = () => {
    if (!downAt.current) return;
    const held = Date.now() - downAt.current;
    downAt.current = 0;
    if (!sess.current) return; // still starting: handled when it starts
    if (held < 450) sess.current.toTap(); else sess.current.release();
  };
  const mic = canDictate ? (
    <button type="button" className={`chip-btn dict${dict ? ' on' : ''}`} aria-pressed={dict} aria-label={dict ? 'Dejar de dictar' : 'Dictar'}
      title="Dictar: toca (termina en una pausa) o mantén pulsado. El texto queda en la caja para revisarlo; no se envía solo."
      onPointerDown={(e) => { e.preventDefault(); void dictDown(); }} onPointerUp={dictUp} onPointerLeave={() => dict && dictUp()} onContextMenu={(e) => e.preventDefault()}>
      🎙 {dict ? 'Escuchando…' : 'Dictar'}
    </button>
  ) : null;
  return (
    <div className="composer" ref={wrap}>
      {(quick || mic) && <div className="c-quick">{quick}{mic}</div>}
      {dict && <div className="c-interim" aria-live="polite" style={{ color: '#8a8f98', fontStyle: 'italic', fontSize: 13, padding: '2px 6px' }}>{interim || 'Habla… (toca 🎙 para terminar)'}</div>}
      <div className="c-row">
        <textarea ref={ref} rows={1} value={text} placeholder={placeholder} aria-label="Escribir comentario" onChange={(e) => setText(e.target.value)} onKeyDown={onKey} enterKeyHint="send" />
        <div className="split">
          <button className="send" onClick={() => void send()} disabled={!can} aria-label="Enviar">➤</button>
          {options && options.length > 0 && <button className="send more" onClick={() => setMenu(!menu)} disabled={!can} aria-haspopup="menu" aria-expanded={menu} aria-label="Enviar y…" title="Enviar y…">▴</button>}
        </div>
      </div>
      {menu && options && (
        <div className="c-menu" role="menu" aria-label="Enviar y…">
          {options.map((o) => <button key={o.label} role="menuitem" onClick={() => void send(o.after)}>{o.label}</button>)}
        </div>
      )}
    </div>
  );
}

function Attachments({ list }: { list: OpsAttachment[] }) {
  if (!list.length) return null;
  return (
    <div className="atts">
      {list.map((a) => (
        <a key={a.id} href={a.url} target="_blank" rel="noopener noreferrer">
          📎 {a.originalFilename ?? 'adjunto'} <span>{a.byteSize > 1048576 ? `${(a.byteSize / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(a.byteSize / 1024))} kB`}</span>
        </a>
      ))}
    </div>
  );
}

const LONG = 1100;
type Row = { at: string; c?: OpsComment; i?: OpsInteraction; run?: { r: OpsRun; end: boolean } };

function TicketChat({ data, issueId }: { data: CompanyData; issueId: string }) {
  const write = useOps(canWrite);
  const me = useOps((s) => s.session?.userId ?? null);
  const issue = useAsync((api) => api.issue(issueId), [issueId]);
  const comments = useAsync((api) => api.comments(issueId), [issueId]);
  const atts = useAsync((api) => api.attachments(issueId).catch(() => [] as OpsAttachment[]), [issueId]);
  const inter = useAsync((api) => api.interactions(issueId).catch(() => [] as OpsInteraction[]), [issueId]);
  const runs = useAsync((api) => api.issueRuns(issueId).catch(() => [] as OpsRun[]), [issueId]);
  const [pending, setPending] = useState<OpsComment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const [away, setAway] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const count = useRef(0);
  const composer = useRef<ComposerHandle | null>(null);
  const ops = useIssueOps(data, issueId, issue);
  useLive((e) => e.issueId === issueId, () => {
    comments.reload();
    issue.reload();
    inter.reload();
    runs.reload();
  });
  const onInteraction = (next: OpsInteraction) => {
    inter.set((inter.data ?? []).map((x) => (x.id === next.id ? next : x)));
    comments.reload();
  };
  const pendingInts = (inter.data ?? []).filter((x) => x.status === 'pending');
  const issueKey = issue.data?.identifier ?? data.ticketById.get(issueId)?.key ?? null;

  const list = useMemo(() => {
    const server = comments.data ?? [];
    const seen = new Set(server.map((c) => c.clientRequestId).filter(Boolean));
    return [...server, ...pending.filter((p) => !seen.has(p.clientRequestId))];
  }, [comments.data, pending]);
  // One chronological thread: comments, the questions agents raised, and run starts/ends as small events.
  const timeline = useMemo(() => {
    const rows: Row[] = [...list.map((c) => ({ at: c.createdAt, c })), ...(inter.data ?? []).map((i) => ({ at: i.createdAt, i }))];
    for (const r of runs.data ?? []) {
      if (r.startedAt) rows.push({ at: r.startedAt, run: { r, end: false } });
      if (r.finishedAt) rows.push({ at: r.finishedAt, run: { r, end: true } });
    }
    return rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }, [list, inter.data, runs.data]);
  const messages = list.length;

  const toEnd = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stick.current = true;
    setUnread(0);
    setAway(false);
  }, []);
  // New content: follow it only when he is already at the end; otherwise leave his place alone and count.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (stick.current) el.scrollTop = el.scrollHeight;
    else if (messages > count.current && count.current > 0) {
      const fresh = messages - count.current;
      setUnread((u) => u + fresh);
    }
    count.current = messages;
  }, [messages, timeline.length, issue.data?.id, pendingInts.length]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let last = el.scrollTop;
    const panel = el.closest('.panel') as HTMLElement | null;
    const onScroll = () => {
      const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      stick.current = atEnd;
      setAway(!atEnd);
      if (atEnd) setUnread(0);
      // The header drops its title while reading down and brings it back on the way up.
      if (panel && Math.abs(el.scrollTop - last) > 12) {
        panel.dataset.dir = el.scrollTop > last && el.scrollTop > 60 ? 'down' : 'up';
        last = el.scrollTop;
      }
    };
    const top = () => { el.scrollTop = 0; };
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener(CHAT_TOP, top);
    // Images and late layout change the height: stay at the end while he has not scrolled away.
    const ro = new ResizeObserver(() => { if (stick.current) el.scrollTop = el.scrollHeight; });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener(CHAT_TOP, top);
      ro.disconnect();
      if (panel) delete panel.dataset.dir;
    };
  }, []);

  const send = async (body: string): Promise<boolean> => {
    const clientRequestId = newId();
    const optimistic: OpsComment = { id: `pending-${clientRequestId}`, issueId, authorType: 'user', authorAgentId: null, authorUserId: me, body, createdAt: new Date().toISOString(), createdByRunId: null, clientRequestId, pending: true };
    setError(null);
    stick.current = true;
    setPending((p) => [...p, optimistic]);
    try {
      const api = await getOps();
      const saved = await api.addComment(issueId, body, clientRequestId);
      comments.set([...(comments.data ?? []).filter((c) => c.id !== saved.id), saved]);
      setPending((p) => p.filter((c) => c.clientRequestId !== clientRequestId));
      // Walkie-talkie: Luna tells him when the agent answers this comment.
      if (docsEnabled()) watchAfterComment(issueId, saved, issue.data?.identifier, issue.data?.assigneeAgentId);
      return true;
    } catch (e) {
      // Rollback the optimistic bubble and surface the server's message.
      setPending((p) => p.filter((c) => c.clientRequestId !== clientRequestId));
      setError(errText(e));
      return false;
    }
  };

  const byComment = new Map<string, OpsAttachment[]>();
  for (const a of atts.data ?? []) {
    const k = a.issueCommentId ?? '';
    byComment.set(k, [...(byComment.get(k) ?? []), a]);
  }
  const it = issue.data;
  const lastAgentId = [...list].reverse().find((c) => c.authorAgentId)?.authorAgentId ?? null;
  const backTo = it && lastAgentId && it.assigneeAgentId !== lastAgentId ? lastAgentId : null;
  const sendOptions: SendOption[] = !it ? [] : [
    ...(backTo ? [{ label: `Enviar y reasignar a ${agentName(data, backTo)}`, after: () => ops.assign(backTo) }] : []),
    ...(['todo', 'in_progress', 'in_review', 'done'] as Stage[]).filter((s) => s !== it.status && STAGE_LABEL[s]).map((s) => ({ label: `Enviar y pasar a ${STAGE_LABEL[s]}`, after: () => ops.setStatus(s) })),
  ];
  const working = (runs.data ?? []).find((r) => r.status === 'running');
  const quote = (c: OpsComment) => composer.current?.insert(`${c.body.trim().split('\n').slice(0, 6).map((l) => `> ${l}`).join('\n')}\n\n`);
  const copy = (c: OpsComment) => void navigator.clipboard?.writeText(c.body).then(() => useOps.getState().notify('Mensaje copiado'), () => useOps.getState().notify('No se pudo copiar', true));

  let prevDay = '';
  let prevAuthor = '';
  let prevAt = 0;
  return (
    <div className="chat-wrap">
      <div className="chat-scroll" ref={scroller} tabIndex={0} aria-label="Conversación del ticket">
        <div className="chat">
          <Busy a={issue}>
            {it && (
              <div className="msg desc">
                <div className="m-head"><b>Descripción</b><time>{clockTime(it.createdAt)}</time></div>
                {it.description ? <Md text={it.description} /> : <div className="muted">Sin descripción.</div>}
                <Attachments list={byComment.get('') ?? []} />
              </div>
            )}
          </Busy>
          <Busy a={comments}>
            {timeline.length === 0 && <div className="muted chat-empty">Todavía no hay comentarios en este ticket.</div>}
            {timeline.map((row, n) => {
              const day = new Date(row.at).toDateString();
              const sep = day !== prevDay ? <div key={`d-${day}`} className="day-sep"><span>{dayLabel(row.at)}</span></div> : null;
              if (sep) prevAuthor = '';
              prevDay = day;
              if (row.run) {
                prevAuthor = '';
                const { r, end } = row.run;
                return (
                  <div key={`r-${r.id}-${end ? 'e' : 's'}`} className="ev-wrap">
                    {sep}
                    <button className={`ev${end && r.status !== 'succeeded' ? ' bad' : ''}`} onClick={() => useOps.getState().open({ kind: 'run', runId: r.id, issueKey })} title="Ver la ejecución">
                      {end ? (r.status === 'succeeded' ? '✓' : '■') : '▶'} {agentName(data, r.agentId)} {end ? (r.status === 'succeeded' ? 'terminó' : `paró (${RUN_STATUS_ES[r.status] ?? r.status})`) : 'empezó a trabajar'} · {clockTime(row.at)}
                    </button>
                  </div>
                );
              }
              if (row.i) {
                prevAuthor = '';
                const q = row.i;
                // A pending one is answered in the pinned card above the composer; here it keeps its place in time.
                return (
                  <div key={q.id} className="ev-wrap">
                    {sep}
                    {q.status === 'pending' ? (
                      <div className="ev q-stub">❓ {agentName(data, q.createdByAgentId)} dejó una {q.kind === 'ask_user_questions' ? 'pregunta' : 'petición'} · {clockTime(q.createdAt)} · pendiente, abajo ↓</div>
                    ) : (
                      <InteractionCard it={q} data={data} issueId={issueId} issueKey={issueKey} onChanged={onInteraction} />
                    )}
                  </div>
                );
              }
              const c = row.c!;
              const agent = c.authorAgentId ? data.agentById.get(c.authorAgentId) : undefined;
              const sys = c.authorType === 'system';
              const mine = !c.authorAgentId && !sys;
              const who = c.authorAgentId ? agent?.name ?? 'Agente' : sys ? 'Sistema' : c.authorUserId && c.authorUserId === me ? 'Tú' : 'Board';
              if (sys) {
                prevAuthor = '';
                return <div key={c.id} className="ev-wrap">{sep}<div className="ev" data-comment-id={c.id}>{c.body.replace(/[*_`#>]/g, '').slice(0, 160)} · {clockTime(c.createdAt)}</div></div>;
              }
              const author = c.authorAgentId ?? c.authorUserId ?? 'board';
              const at = Date.parse(c.createdAt);
              const cont = author === prevAuthor && at - prevAt < 10 * 60_000;
              prevAuthor = author;
              prevAt = at;
              const long = !mine && c.body.length > LONG && !expanded.has(c.id);
              const look = agent ? roleLook(`${agent.role} ${agent.name}`).vest : undefined;
              return (
                <div key={c.id} className="ev-wrap">
                  {sep}
                  <div className={`msg ${mine ? 'mine' : 'theirs'}${c.pending ? ' pending' : ''}${cont ? ' cont' : ''}${menuFor === c.id ? ' acting' : ''}`} data-comment-id={c.id} data-n={n}
                    onContextMenu={(e) => { e.preventDefault(); setMenuFor(menuFor === c.id ? null : c.id); }}>
                    {!cont && (
                      <div className="m-head">
                        {agent && <i className="ava" style={{ background: look }}>{agent.name.slice(0, 1).toUpperCase()}</i>}
                        {c.authorAgentId ? <button className="who" onClick={() => useStore.getState().selectAgent(c.authorAgentId!)}>{who}</button> : <b>{who}</b>}
                        {agent && <span className="role">{agent.role}</span>}
                        <time title={c.createdAt}>{c.pending ? 'enviando…' : clockTime(c.createdAt)}</time>
                      </div>
                    )}
                    <div className={long ? 'm-body clipped' : 'm-body'}><Md text={c.body} /></div>
                    {!mine && c.body.length > LONG && (
                      <button className="link more" onClick={() => setExpanded((s) => { const x = new Set(s); if (x.has(c.id)) x.delete(c.id); else x.add(c.id); return x; })}>{long ? 'Ver más' : 'Ver menos'}</button>
                    )}
                    <Attachments list={byComment.get(c.id) ?? []} />
                    {c.createdByRunId && !c.pending && (
                      <button className="link run-link" onClick={() => useOps.getState().open({ kind: 'run', runId: c.createdByRunId!, issueKey: it?.identifier })}>Ver la ejecución que lo escribió</button>
                    )}
                    {!c.pending && (
                      <div className="m-acts" role="group" aria-label="Acciones del mensaje">
                        <button onClick={() => { copy(c); setMenuFor(null); }} title="Copiar mensaje" aria-label="Copiar mensaje">⧉</button>
                        {write && <button onClick={() => { quote(c); setMenuFor(null); }} title="Citar en la respuesta" aria-label="Citar mensaje">❝</button>}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </Busy>
          {error && <div className="ops-err" role="alert">No se envió: {error}</div>}
        </div>
      </div>
      {/* Pending questions stay pinned above the composer so they cannot be missed. */}
      <div className="chat-foot">
      {(away || unread > 0) && (
          <button className="to-end" onClick={toEnd} aria-label={unread ? `Ir al final: ${unread} mensajes nuevos` : 'Ir al final'}>
            ↓{unread > 0 && <b>{unread}</b>}
          </button>
        )}
        {working && (
          <button className="working" onClick={() => useOps.getState().open({ kind: 'run', runId: working.id, issueKey })}>
            <i /><i /><i /> {agentName(data, working.agentId)} está trabajando… <u>ver en vivo</u>
          </button>
        )}
        {pendingInts.length > 0 && (
          <div className="pinned" aria-label="Preguntas pendientes">
            {pendingInts.map((q) => <InteractionCard key={q.id} it={q} data={data} issueId={issueId} issueKey={issueKey} onChanged={onInteraction} />)}
          </div>
        )}
        {write ? (
          <Composer
            onSend={send}
            handle={composer}
            options={sendOptions}
            placeholder="Escribe al agente…"
            quick={it && (
              <>
                {docsEnabled() && issueKey && <button className="chip-btn" onClick={() => openDocs({ companyId: data.company.id, ticketKey: issueKey, projectId: it.projectId, upload: true })} title="Adjuntar un archivo a este ticket" aria-label="Adjuntar archivo">📎 Adjuntar</button>}
                <Picker up label={STAGE_LABEL[it.status]} title={`Estado: ${STAGE_LABEL[it.status]}. Cambiar estado`} color={STAGE_COLOR[it.status]} options={ops.statusOptions} onPick={(s) => void ops.setStatus(s)} disabled={ops.busy} />
                <Picker up label={ops.assigneeLabel} title={`Asignado a ${ops.assigneeLabel}. Reasignar`} options={ops.assigneeOptions} onPick={(v) => void ops.assign(v)} disabled={ops.busy} />
              </>
            )}
          />
        ) : flags.readonly ? (
          <div className="muted ro-note">Modo de solo lectura.</div>
        ) : null}
      </div>
    </div>
  );
}

function TicketRuns({ data, issueId, ticketKey }: { data: CompanyData; issueId: string; ticketKey: string }) {
  const runs = useAsync((api) => api.issueRuns(issueId), [issueId]);
  useLive((e) => e.issueId === issueId && (e.kind === 'run' || e.kind === 'issue'), runs.reload);
  const latest = runs.data?.find((r) => r.resultText) ?? null;
  return (
    <div className="ops">
      {latest && (
        <>
          <h4>Último resultado · {agentName(data, latest.agentId)}</h4>
          <div className="msg theirs result"><Md text={latest.resultText!} /></div>
        </>
      )}
      <h4>Ejecuciones ({runs.data?.length ?? 0})</h4>
      <Busy a={runs} empty="Este ticket todavía no tiene ejecuciones.">
        <div className="rows">{(runs.data ?? []).map((r) => <RunRow key={r.id} run={r} data={data} issueKey={ticketKey} />)}</div>
      </Busy>
    </div>
  );
}

/* ───────────────────────────── Ticket actions ───────────────────────────── */

function TicketActions({ data, issueId, ticketKey }: { data: CompanyData; issueId: string; ticketKey: string }) {
  const write = useOps(canWrite);
  const me = useOps((s) => s.session?.userId ?? null);
  const issue = useAsync((api) => api.issue(issueId), [issueId]);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [title, setTitle] = useState('');
  const [parent, setParent] = useState('');
  const [localErr, setLocalErr] = useState<string | null>(null);
  useLive((e) => e.issueId === issueId, issue.reload);
  const it = issue.data;
  useEffect(() => {
    if (it) {
      setTitle(it.title);
      const pk = it.parentId ? data.ticketById.get(it.parentId)?.key ?? '' : '';
      setParent(pk);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [it?.id, it?.title, it?.parentId]);

  const patch = async (p: Parameters<OpsApi['updateIssue']>[1], ok: string) => {
    setBusy(true);
    setLocalErr(null);
    try {
      const api = await getOps();
      issue.set(await api.updateIssue(issueId, p));
      useOps.getState().notify(ok);
    } catch (e) {
      setLocalErr(errText(e));
      useOps.getState().notify(errText(e), true);
    } finally {
      setBusy(false);
      setConfirmCancel(false);
    }
  };

  if (!write) return flags.readonly ? <div className="muted">Modo de solo lectura: las acciones están desactivadas.</div> : <LoginHint what="cambiar el ticket" />;
  return (
    <Busy a={issue}>
      {it && (
        <div className="ops form">
          {localErr && <div className="ops-err" role="alert">{localErr}</div>}
          <h4>Estado</h4>
          <div className="stage-grid">
            {STAGES.filter((s) => s !== 'cancelled').map((s) => (
              <button key={s} className={`stage${it.status === s ? ' cur' : ''}`} disabled={busy || it.status === s} onClick={() => patch({ status: s }, `${ticketKey} → ${STAGE_LABEL[s]}`)}>
                <i className="dot" style={{ background: STAGE_COLOR[s] }} />
                {STAGE_LABEL[s]}
              </button>
            ))}
          </div>
          {it.status !== 'cancelled' &&
            (confirmCancel ? (
              <div className="confirm" role="alertdialog" aria-label="Confirmar cancelación">
                <span>¿Cancelar {ticketKey}? El agente dejará de trabajar en él.</span>
                <button className="btn-danger" disabled={busy} onClick={() => patch({ status: 'cancelled' }, `${ticketKey} cancelado`)}>Sí, cancelar</button>
                <button className="btn-soft" onClick={() => setConfirmCancel(false)}>No</button>
              </div>
            ) : (
              <button className="link danger" onClick={() => setConfirmCancel(true)}>Cancelar ticket…</button>
            ))}

          <h4>Asignado a</h4>
          <select
            aria-label="Asignar a"
            disabled={busy}
            value={it.assigneeAgentId ?? (it.assigneeUserId ? '__board' : '')}
            onChange={(e) => {
              const v = e.target.value;
              if (v === '__board') void patch({ assigneeAgentId: null, assigneeUserId: me }, `${ticketKey} devuelto al board`);
              else if (v) void patch({ assigneeAgentId: v, assigneeUserId: null }, `${ticketKey} asignado a ${agentName(data, v)}`);
            }}
          >
            <option value="" disabled>Sin asignar</option>
            <option value="__board">Board (yo)</option>
            {data.agents.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.role}</option>)}
          </select>

          <h4>Título</h4>
          <div className="inline">
            <input aria-label="Título" value={title} maxLength={240} onChange={(e) => setTitle(e.target.value)} />
            <button className="btn-soft" disabled={busy || !title.trim() || title.trim() === it.title} onClick={() => patch({ title: title.trim() }, 'Título actualizado')}>Guardar</button>
          </div>

          <h4>Proyecto</h4>
          <select aria-label="Proyecto" disabled={busy} value={it.projectId ?? ''} onChange={(e) => void patch({ projectId: e.target.value || null }, 'Proyecto actualizado')}>
            <option value="">Sin proyecto (taller general)</option>
            {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>

          <h4>Ticket padre</h4>
          <div className="inline">
            <input aria-label="Ticket padre" placeholder={`p. ej. ${data.company.key}-12`} value={parent} onChange={(e) => setParent(e.target.value)} />
            <button
              className="btn-soft"
              disabled={busy}
              onClick={() => {
                const k = parent.trim().toUpperCase();
                if (!k) return void patch({ parentId: null }, 'Ticket padre quitado');
                const p = data.ticketByKey.get(k);
                if (!p) return setLocalErr(`No encuentro ${k} entre los tickets visibles (abiertos o cerrados en las últimos 7 días).`);
                if (p.id === issueId) return setLocalErr('Un ticket no puede ser su propio padre.');
                void patch({ parentId: p.id }, `Ahora cuelga de ${k}`);
              }}
            >
              Guardar
            </button>
          </div>
          <button className="btn-soft wide" onClick={() => useOps.getState().open({ kind: 'new', parentKey: ticketKey, projectId: it.projectId, agentId: it.assigneeAgentId })}>+ Crear subtarea</button>
        </div>
      )}
    </Busy>
  );
}

/* ───────────────────────────── Run transcript ───────────────────────────── */

function Entry({ e }: { e: TranscriptEntry }) {
  if (e.kind === 'assistant') return <div className="msg theirs"><Md text={e.text} /></div>;
  if (e.kind === 'user') return <div className="msg mine"><Md text={e.text} /></div>;
  if (e.kind === 'result') return <div className={`msg theirs result${e.isError ? ' bad' : ''}`}><div className="m-head"><b>{e.isError ? 'Terminó con error' : 'Resultado'}</b></div><Md text={e.text} /></div>;
  if (e.kind === 'thinking') return <details className="tr think"><summary>Razonamiento</summary><pre>{e.text}</pre></details>;
  if (e.kind === 'tool') {
    return (
      <details className={`tr tool${e.isError ? ' bad' : ''}`}>
        <summary>
          <span className="t-name">{e.name}</span>
          {e.output === null ? <em>en curso…</em> : e.isError ? <em>falló</em> : null}
        </summary>
        {e.input && <pre>{e.input}</pre>}
        {e.output !== null && <pre className="out">{e.output}</pre>}
      </details>
    );
  }
  if (e.kind === 'stderr') return <details className="tr err"><summary>Salida de error</summary><pre>{e.text}</pre></details>;
  return <div className="tr sys">{e.text}</div>;
}

function RunView({ data, runId, issueKey }: { data: CompanyData; runId: string; issueKey?: string | null }) {
  const run = useAsync((api) => api.run(runId), [runId]);
  const builder = useRef(new TranscriptBuilder());
  const offset = useRef(0);
  const [, force] = useState(0);
  const [logErr, setLogErr] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const live = !!run.data && isLive(run.data);
  const connected = useOps((s) => s.connected);
  const kind = useOps((s) => s.auth); // re-render guard only

  const pull = useCallback(async () => {
    try {
      const api = await getOps();
      // Read forward from where we are; a long log arrives in a few 256 kB pages.
      for (let i = 0; i < 8; i++) {
        const page = await api.runLog(runId, offset.current);
        if (page.content) builder.current.feed(page.content);
        const next = page.nextOffset ?? offset.current + page.content.length;
        const advanced = next > offset.current;
        offset.current = next;
        if (!advanced || !page.content) break;
      }
      setLogErr(null);
      force((n) => n + 1);
    } catch (e) {
      setLogErr(errText(e));
    }
  }, [runId]);

  useEffect(() => {
    builder.current = new TranscriptBuilder();
    offset.current = 0;
    void pull();
  }, [runId, pull]);

  // While running: live chunks when the channel is up; otherwise re-read the tail (mock: 1.5 s, real: 5 s).
  useEffect(() => {
    if (!live) return;
    const off = onOpsEvent((e) => {
      if (e.runId !== runId) return;
      if (e.kind === 'run') run.reload();
    });
    const realLive = connected && !flags.mock;
    const t = setInterval(() => {
      if (document.hidden) return;
      void pull();
      run.reload();
    }, flags.mock ? 1500 : realLive ? 15000 : 5000);
    return () => {
      off();
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, runId, connected, pull, kind]);
  useEffect(() => {
    if (!live || flags.mock) return;
    return onOpsEvent((e) => {
      if (e.kind === 'run-log' && e.runId === runId && e.chunk) {
        builder.current.chunk(e.chunk.ts, e.chunk.stream, e.chunk.chunk);
        force((n) => n + 1);
      }
    });
  }, [live, runId]);
  // When the run finishes, read whatever is left once.
  const wasLive = useRef(false);
  useEffect(() => {
    if (wasLive.current && !live) void pull();
    wasLive.current = live;
  }, [live, pull]);

  const r = run.data;
  const entries = builder.current.entries;
  const final = [...entries].reverse().find((e) => e.kind === 'result') ?? null;
  const resultText = r?.resultText ?? (final && final.kind === 'result' ? final.text : null);
  const body = entries.filter((e) => e !== final);
  const LIMIT = 120;
  const shown = showAll ? body : body.slice(-LIMIT);
  return (
    <div className="ops run">
      <div className="p-title">
        <button className="x back" onClick={() => useOps.getState().open(null)} aria-label="Volver">‹</button>
        <span className="key">Ejecución</span>
        {r && <span className={`chip run-${r.status}`}><i className={`rs rs-${r.status}`} />{RUN_ES[r.status] ?? r.status}</span>}
      </div>
      <Busy a={run}>
        {r && (
          <dl className="meta">
            <dt>Agente</dt>
            <dd><button className="link" onClick={() => { useOps.getState().open(null); useStore.getState().selectAgent(r.agentId); }}>{agentName(data, r.agentId)}</button></dd>
            {issueKey && (<><dt>Ticket</dt><dd><button className="link" onClick={() => { useOps.getState().open(null); useStore.getState().selectTicket(issueKey); }}>{issueKey}</button></dd></>)}
            <dt>Inicio</dt>
            <dd>{r.startedAt ? clockTime(r.startedAt) : 'en cola'}{r.finishedAt ? ` → ${clockTime(r.finishedAt)}` : ''}</dd>
          </dl>
        )}
        {r?.error && <div className="ops-err">{r.error}</div>}
        {/* Final result first; the step-by-step transcript follows, with tool calls collapsed. */}
        {resultText ? (
          <>
            <h4>Resultado</h4>
            <div className={`msg theirs result${final && final.kind === 'result' && final.isError ? ' bad' : ''}`}><Md text={resultText} /></div>
          </>
        ) : live ? (
          <div className="now live"><i className="pulse" /><span><b>En curso</b><em>El resultado aparecerá aquí al terminar.</em></span></div>
        ) : null}
        <h4>Transcripción{live ? ' · en vivo' : ''}</h4>
        {logErr && <div className="ops-err">{logErr} <button className="link" onClick={() => void pull()}>Reintentar</button></div>}
        {body.length > shown.length && <button className="link" onClick={() => setShowAll(true)}>Mostrar los {body.length - shown.length} pasos anteriores</button>}
        <div className="transcript">
          {shown.map((e, i) => <Entry key={body.length - shown.length + i} e={e} />)}
          {!logErr && body.length === 0 && <div className="muted">{live ? 'Esperando la primera salida…' : 'Esta ejecución no dejó transcripción.'}</div>}
        </div>
      </Busy>
    </div>
  );
}

/* ───────────────────────────── Inbox ───────────────────────────── */

const APPROVAL_ES: Record<string, string> = { hire_agent: 'Contratar agente', approve_ceo_strategy: 'Aprobar estrategia', budget_override_required: 'Ampliar presupuesto', request_board_approval: 'Aprobación del board' };

function ApprovalCard({ a, data, onDone }: { a: OpsApproval; data: CompanyData; onDone: () => void }) {
  const write = useOps(canWrite);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmReject, setConfirmReject] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const decide = async (d: 'approve' | 'reject') => {
    setBusy(true);
    setErr(null);
    try {
      const api = await getOps();
      await api.decideApproval(a.id, d, note);
      useOps.getState().notify(d === 'approve' ? 'Aprobado' : 'Rechazado');
      onDone();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
      setConfirmReject(false);
    }
  };
  const fields = Object.entries(a.payload).filter(([, v]) => typeof v === 'string' || typeof v === 'number').slice(0, 6);
  return (
    <div className="approval">
      <div className="m-head"><b>{APPROVAL_ES[a.type] ?? a.type}</b><time>{timeAgo(a.createdAt)}</time></div>
      <div className="muted">Solicita: {agentName(data, a.requestedByAgentId)}</div>
      <dl className="meta">
        {fields.map(([k, v]) => (<div key={k} className="kv"><dt>{k}</dt><dd>{String(v)}</dd></div>))}
      </dl>
      {err && <div className="ops-err" role="alert">{err}</div>}
      {write && (
        <>
          <textarea rows={2} placeholder="Nota (opcional)" aria-label="Nota de la decisión" value={note} onChange={(e) => setNote(e.target.value)} />
          {confirmReject ? (
            <div className="confirm" role="alertdialog" aria-label="Confirmar rechazo">
              <span>¿Rechazar esta solicitud?</span>
              <button className="btn-danger" disabled={busy} onClick={() => decide('reject')}>Sí, rechazar</button>
              <button className="btn-soft" onClick={() => setConfirmReject(false)}>No</button>
            </div>
          ) : (
            <div className="ops-actions">
              <button className="btn-primary" disabled={busy} onClick={() => decide('approve')}>Aprobar</button>
              <button className="btn-soft" disabled={busy} onClick={() => setConfirmReject(true)}>Rechazar…</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function InboxView({ data }: { data: CompanyData }) {
  const auth = useOps((s) => s.auth);
  const approvals = useAsync((api) => api.approvals(data.company.id), [data.company.id, auth]);
  const mine = useAsync((api) => api.inbox(data.company.id), [data.company.id, auth]);
  const mineFlats = useIssueFlats(mine.data, data);
  const questions = useOps((s) => s.pending);
  useLive((e) => e.kind === 'approval' || e.kind === 'issue', () => {
    approvals.reload();
    mine.reload();
  });
  return (
    <div className="ops inbox">
      <div className="p-title">
        <span className="key">Esperando por ti</span>
        <button className="x" onClick={() => useOps.getState().open(null)} aria-label="Cerrar">×</button>
      </div>
      {auth !== 'in' ? (
        <LoginHint what="ver lo que espera por ti" />
      ) : (
        <>
          <h4>Preguntas de los agentes ({questions.length})</h4>
          {questions.length === 0 && <div className="muted">Ningún agente espera una respuesta tuya.</div>}
          <div className="rows">
            {questions.map((p) => (
              <button key={p.interactionId} className="asked" onClick={() => { if (p.issueKey) { useOps.getState().open(null); useStore.getState().selectTicket(p.issueKey); } }}>
                <span className="q-badge">?</span>
                <span>
                  <b>{agentName(data, p.createdByAgentId)}{p.issueKey ? ` · ${p.issueKey}` : ''}</b>
                  <em>{p.firstQuestion ?? p.title ?? INT_KIND_ES[p.kind] ?? 'Petición'}</em>
                </span>
                <i>{timeAgo(p.createdAt)}</i>
              </button>
            ))}
          </div>
          <h4>Aprobaciones pendientes ({approvals.data?.length ?? 0})</h4>
          <Busy a={approvals} empty="Ninguna aprobación pendiente.">
            {(approvals.data ?? []).map((a) => <ApprovalCard key={a.id} a={a} data={data} onDone={approvals.reload} />)}
          </Busy>
          <h4>Tickets asignados a ti ({mine.data?.length ?? 0})</h4>
          <Busy a={mine} empty="Ningún ticket espera por ti.">
            <TicketTree data={data} items={mineFlats} viewId="inbox" onPick={pickTicket} />
          </Busy>
        </>
      )}
    </div>
  );
}

/* ───────────────────────────── New task ───────────────────────────── */

function NewTask({ data, preset }: { data: CompanyData; preset: Extract<Overlay, { kind: 'new' }> }) {
  const write = useOps(canWrite);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState(preset.projectId ?? useStore.getState().projectId ?? '');
  const [assignee, setAssignee] = useState(preset.agentId ?? '');
  const [parent, setParent] = useState(preset.parentKey ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    const parentKey = parent.trim().toUpperCase();
    const parentTicket = parentKey ? data.ticketByKey.get(parentKey) : undefined;
    if (parentKey && !parentTicket) return setErr(`No encuentro ${parentKey} entre los tickets visibles.`);
    setBusy(true);
    setErr(null);
    try {
      const api = await getOps();
      const created = await api.createIssue(data.company.id, { title: title.trim(), description, projectId: projectId || null, parentId: parentTicket?.id ?? null, assigneeAgentId: assignee || null });
      const key = created.identifier;
      useOps.getState().open(null);
      useOps.getState().notify(
        `Tarea creada${key ? `: ${key}` : ''}${assignee ? ` para ${agentName(data, assignee)}` : ''}`,
        false,
        key ? { label: 'Abrir', run: () => useStore.getState().selectTicket(key) } : undefined,
      );
    } catch (e) {
      // Keep the form as typed and show what Paperclip said.
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ops form newtask">
      <div className="p-title">
        <span className="key">Nueva tarea</span>
        <button className="x" onClick={() => useOps.getState().open(null)} aria-label="Cerrar">×</button>
      </div>
      {!write ? (
        flags.readonly ? <div className="muted">Modo de solo lectura.</div> : <LoginHint what="crear tareas" />
      ) : (
        <>
          <label>Título<input value={title} maxLength={240} autoFocus placeholder="Qué hay que hacer" onChange={(e) => setTitle(e.target.value)} /></label>
          <label>Descripción<textarea rows={5} value={description} placeholder="Contexto, criterios de aceptación… (admite markdown)" onChange={(e) => setDescription(e.target.value)} /></label>
          <label>Asignar a
            <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">Sin asignar</option>
              {data.agents.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.role}</option>)}
            </select>
          </label>
          <label>Proyecto
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Sin proyecto (taller general)</option>
              {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>Ticket padre (opcional)<input value={parent} placeholder={`p. ej. ${data.company.key}-12`} onChange={(e) => setParent(e.target.value)} /></label>
          {err && <div className="ops-err" role="alert">{err}</div>}
          <div className="ops-actions">
            <button className="btn-primary" disabled={busy || (!title.trim() && !description.trim())} onClick={() => void submit()}>{busy ? 'Creando…' : 'Crear tarea'}</button>
            <button className="btn-soft" onClick={() => useOps.getState().open(null)}>Descartar</button>
          </div>
          {assignee && <div className="muted small">Al crearla, Paperclip despierta a {agentName(data, assignee)} para que empiece.</div>}
        </>
      )}
    </div>
  );
}

/* ───────────────────────────── entry point ───────────────────────────── */

export type OpsViewProps =
  | { view: 'agent'; data: CompanyData; agentId: string }
  | { view: 'chat'; data: CompanyData; issueId: string }
  | { view: 'head'; data: CompanyData; issueId: string; ticketKey: string; onTab: (tab: string) => void; onClose: () => void }
  | { view: 'runs'; data: CompanyData; issueId: string; ticketKey: string }
  | { view: 'actions'; data: CompanyData; issueId: string; ticketKey: string }
  | { view: 'overlay'; data: CompanyData; overlay: Overlay };

export default function OpsView(props: OpsViewProps) {
  switch (props.view) {
    case 'agent':
      return <AgentOps data={props.data} agentId={props.agentId} />;
    case 'head':
      return <TicketHead data={props.data} issueId={props.issueId} ticketKey={props.ticketKey} onTab={props.onTab} onClose={props.onClose} />;
    case 'chat':
      return <TicketChat data={props.data} issueId={props.issueId} />;
    case 'runs':
      return <TicketRuns data={props.data} issueId={props.issueId} ticketKey={props.ticketKey} />;
    case 'actions':
      return <TicketActions data={props.data} issueId={props.issueId} ticketKey={props.ticketKey} />;
    case 'overlay':
      return props.overlay.kind === 'inbox' ? (
        <InboxView data={props.data} />
      ) : props.overlay.kind === 'run' ? (
        <RunView data={props.data} runId={props.overlay.runId} issueKey={props.overlay.issueKey} />
      ) : (
        <NewTask data={props.data} preset={props.overlay} />
      );
  }
}
