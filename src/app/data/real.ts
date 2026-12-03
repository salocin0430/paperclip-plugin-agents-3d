// Real data source: Paperclip's own REST API, called from the browser with the viewer's session.
// Paperclip authorises every request, so a viewer only ever sees the companies they are a member of.
// Live updates: Paperclip's company live-events websocket is used as a "something changed" nudge
// (debounced re-fetch), with visibility-aware polling as a fallback when the socket is unavailable.
import type { Agent, AgentState, CompanySnapshot, CompanySummary, FamilyNode, Hop, LiveEvent, Project, Stage, Ticket, TicketJourney } from '../types';
import { cleanNote, cleanTitle, isClosed, mapAgentState, mapStage, themeFor } from './mapping';
import type { DataSource, LinkStatus } from './source';

type Json = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const rec = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Json[]) : []);
const enc = encodeURIComponent;

export class HttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface RealSourceOptions {
  /** API base, default `/api` (same origin as the Paperclip UI). */
  base?: string;
  fetchImpl?: typeof fetch;
  /** Fallback polling interval while the tab is visible. */
  pollMs?: number;
  /** Set false to skip the live websocket (tests, proxies without websocket support). */
  websocket?: boolean;
  /** Closed tickets stay in the scene this long (the "delivered" pile). */
  closedWindowMs?: number;
}

const OPEN_STATUSES = 'backlog,todo,in_progress,in_review,blocked';

export function createRealSource(opts: RealSourceOptions = {}): DataSource & { get: <T>(path: string) => Promise<T> } {
  const base = (opts.base ?? '/api').replace(/\/+$/, '');
  const doFetch = opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const pollMs = opts.pollMs ?? 20_000;
  const closedWindowMs = opts.closedWindowMs ?? 7 * 24 * 3600_000;

  async function get<T>(path: string): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    try {
      const res = await doFetch(`${base}${path}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: ctrl.signal,
      });
      if (!res.ok) throw new HttpError(`HTTP ${res.status}`, res.status);
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Keeps project order (and so office style and wrapping colour) stable across refreshes. */
  const toProject = (j: Json, index: number): Project => ({
    id: String(j.id),
    name: str(j.name) ?? 'Project',
    theme: themeFor(String(j.id), index),
    openTicketCount: 0,
  });

  const toTicket = (j: Json, keyById: Map<string, string>, active: Map<string, string[]>): Ticket => {
    const id = String(j.id);
    const parentId = str(j.parentId);
    return {
      id,
      key: str(j.identifier) ?? id.slice(0, 8),
      title: cleanTitle(str(j.title)),
      stage: mapStage(str(j.status)),
      projectId: str(j.projectId),
      parentKey: parentId ? keyById.get(parentId) ?? null : null,
      assigneeAgentId: str(j.assigneeAgentId),
      activeAgentIds: active.get(id) ?? [],
      createdAt: str(j.createdAt) ?? new Date(0).toISOString(),
      updatedAt: str(j.updatedAt) ?? str(j.createdAt) ?? new Date(0).toISOString(),
    };
  };

  async function companyRow(j: Json): Promise<CompanySummary> {
    const id = String(j.id);
    const summary: CompanySummary = { id, key: str(j.issuePrefix) ?? id.slice(0, 4).toUpperCase(), name: str(j.name) ?? 'Company', agentCount: 0, workingCount: 0, openTicketCount: 0 };
    try {
      const d = await get<Json>(`/companies/${enc(id)}/dashboard`);
      const agents = rec(d.agents) ?? {};
      summary.agentCount = Object.values(agents).reduce<number>((n, v) => n + (typeof v === 'number' ? v : 0), 0);
      summary.workingCount = typeof agents.running === 'number' ? agents.running : 0;
      const tasks = rec(d.tasks);
      summary.openTicketCount = typeof tasks?.open === 'number' ? tasks.open : 0;
    } catch {
      /* counts are decoration: a company the viewer can list but not summarise still shows */
    }
    return summary;
  }

  async function listCompanies(): Promise<CompanySummary[]> {
    const list = arr(await get<unknown>('/companies')).filter((c) => str(c.status) !== 'archived');
    // Bounded fan-out: the valley shows at most 24 villages.
    return Promise.all(list.slice(0, 24).map(companyRow));
  }

  async function getSnapshot(companyId: string): Promise<CompanySnapshot> {
    const id = enc(companyId);
    const since = new Date(Date.now() - closedWindowMs).toISOString();
    const [company, agentsRaw, projectsRaw, openRaw, recentRaw, liveRaw] = await Promise.all([
      get<Json>(`/companies/${id}`),
      get<unknown>(`/companies/${id}/agents`),
      get<unknown>(`/companies/${id}/projects`),
      get<unknown>(`/companies/${id}/issues?status=${OPEN_STATUSES}&limit=1000`),
      get<unknown>(`/companies/${id}/issues?status=done,cancelled&updatedSince=${enc(since)}&limit=300`).catch(() => [] as unknown),
      get<unknown>(`/companies/${id}/live-runs`).catch(() => [] as unknown),
    ]);

    // Runs in progress: agent → issue, issue → agents.
    const runningIssueByAgent = new Map<string, string | null>();
    const activeByIssue = new Map<string, string[]>();
    for (const r of arr(liveRaw)) {
      const status = str(r.status);
      if (status !== 'running' && status !== 'queued') continue;
      const agentId = str(r.agentId);
      if (!agentId || status !== 'running') continue;
      const issueId = str(r.issueId);
      runningIssueByAgent.set(agentId, issueId);
      if (issueId) activeByIssue.set(issueId, [...(activeByIssue.get(issueId) ?? []), agentId]);
    }

    const issueRows = [...arr(openRaw), ...arr(recentRaw)];
    const keyById = new Map(issueRows.map((j) => [String(j.id), str(j.identifier) ?? String(j.id).slice(0, 8)]));
    const seen = new Set<string>();
    const tickets: Ticket[] = [];
    for (const j of issueRows) {
      const t = toTicket(j, keyById, activeByIssue);
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      // Hidden/archived execution issues are not part of the board.
      if (j.hiddenAt) continue;
      tickets.push(t);
    }
    // Parents outside the snapshot keep their link through the identifier the API returns, when present.
    for (const j of issueRows) {
      const t = tickets.find((x) => x.id === String(j.id));
      const parentId = str(j.parentId);
      if (t && parentId && !t.parentKey) {
        const ancestors = arr(j.ancestors);
        const direct = ancestors.find((a) => String(a.id) === parentId);
        t.parentKey = str(direct?.identifier) ?? null;
      }
    }

    const agents: Agent[] = arr(agentsRaw)
      .filter((a) => str(a.status) !== 'terminated')
      .map((a) => {
        const aid = String(a.id);
        const running = runningIssueByAgent.has(aid) || str(a.status) === 'running';
        const state: AgentState = mapAgentState(str(a.status), running);
        return {
          id: aid,
          name: str(a.name) ?? 'Agent',
          role: [str(a.title), str(a.role)].filter(Boolean).join(' · ') || 'agent',
          model: null,
          state,
          currentTicketId: runningIssueByAgent.get(aid) ?? null,
          reportsToId: str(a.reportsTo),
        };
      });

    const projects = arr(projectsRaw)
      .filter((p) => !p.archivedAt)
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || String(a.id).localeCompare(String(b.id)))
      .map(toProject);
    for (const p of projects) p.openTicketCount = tickets.filter((t) => t.projectId === p.id && !isClosed(t.stage)).length;

    const summary: CompanySummary = {
      id: companyId,
      key: str(company.issuePrefix) ?? companyId.slice(0, 4).toUpperCase(),
      name: str(company.name) ?? 'Company',
      agentCount: agents.length,
      workingCount: agents.filter((a) => a.state === 'working').length,
      openTicketCount: tickets.filter((t) => !isClosed(t.stage)).length,
    };
    return { company: summary, agents, projects, tickets, generatedAt: new Date().toISOString() };
  }

  /** Activity rows → journey hops. Only scalar fields of `details` are read. */
  function hopsFromActivity(rows: Json[], names: Map<string, string>): Hop[] {
    const out: Hop[] = [];
    for (const r of rows) {
      const action = str(r.action) ?? '';
      const agentId = str(r.agentId) ?? (str(r.actorType) === 'agent' ? str(r.actorId) : null);
      const actorName = agentId ? names.get(agentId) ?? 'Agent' : str(r.actorType) === 'system' ? 'System' : 'Board';
      const at = str(r.createdAt) ?? new Date(0).toISOString();
      const d = rec(r.details) ?? {};
      const changes = rec(d.changes);
      if (action === 'issue.created') {
        out.push({ at, kind: 'created', agentId, actorName, stage: str(d.status) ? mapStage(str(d.status)) : null, note: null });
        continue;
      }
      if (action === 'issue.comment_added') {
        out.push({ at, kind: 'comment', agentId, actorName, stage: null, note: cleanNote(str(d.bodySnippet) ?? str(d.snippet)) });
        continue;
      }
      if (action !== 'issue.updated' && action !== 'issue.checked_out') continue;
      const st = rec(changes?.status);
      const to = str(st?.to) ?? (changes ? null : str(d.status));
      const from = str(st?.from) ?? str(rec(d._previous)?.status);
      if (to && to !== from) {
        const stage = mapStage(to);
        out.push({ at, kind: 'stage', agentId, actorName, stage, note: from ? `${mapStage(from)} → ${stage}` : null });
      }
      const as = rec(changes?.assigneeAgentId);
      if (as) {
        const target = str(as.to);
        const toName = target ? names.get(target) ?? 'Agent' : null;
        out.push({ at, kind: 'assigned', agentId, actorName, toAgentId: target, toName, stage: null, note: null });
      } else if (rec(changes?.assigneeUserId) && str(rec(changes?.assigneeUserId)?.to)) {
        out.push({ at, kind: 'assigned', agentId, actorName, toAgentId: null, toName: 'Board', stage: null, note: null });
      }
    }
    return out;
  }

  function hopsFromRuns(rows: Json[], names: Map<string, string>): Hop[] {
    const out: Hop[] = [];
    for (const r of rows) {
      const agentId = str(r.agentId);
      if (!agentId) continue;
      const actorName = names.get(agentId) ?? 'Agent';
      const started = str(r.startedAt);
      const finished = str(r.finishedAt);
      if (started) out.push({ at: started, kind: 'run_started', agentId, actorName, stage: null, note: null });
      if (finished) out.push({ at: finished, kind: 'run_finished', agentId, actorName, stage: null, note: cleanNote(str(r.status)) });
    }
    return out;
  }

  async function getJourney(key: string, companyId?: string): Promise<TicketJourney> {
    const issue = await get<Json>(`/issues/${enc(key)}`);
    const issueId = String(issue.id);
    const cid = str(issue.companyId) ?? companyId ?? '';
    const [activity, runs, agentsRaw] = await Promise.all([
      get<unknown>(`/issues/${enc(issueId)}/activity`).catch(() => [] as unknown),
      get<unknown>(`/issues/${enc(issueId)}/runs`).catch(() => [] as unknown),
      cid ? get<unknown>(`/companies/${enc(cid)}/agents`).catch(() => [] as unknown) : Promise.resolve([] as unknown),
    ]);
    const names = new Map(arr(agentsRaw).map((a) => [String(a.id), str(a.name) ?? 'Agent']));
    const keyById = new Map<string, string>();
    const ticket = toTicket(issue, keyById, new Map());
    const ancestors = arr(issue.ancestors);
    const parentId = str(issue.parentId);
    if (parentId) ticket.parentKey = str(ancestors.find((a) => String(a.id) === parentId)?.identifier) ?? null;

    const hops = [...hopsFromActivity(arr(activity), names), ...hopsFromRuns(arr(runs), names)].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

    // Family: root ancestor, then descendants (two levels, bounded) so the route of the work is visible.
    const family: FamilyNode[] = [];
    try {
      const rootId = ancestors.length ? String(ancestors[ancestors.length - 1]!.id) : issueId;
      const root = rootId === issueId ? issue : await get<Json>(`/issues/${enc(rootId)}`);
      const runAgents = new Map<string, string[]>();
      for (const r of arr(runs)) {
        const a = str(r.agentId);
        if (a) runAgents.set(issueId, [...new Set([...(runAgents.get(issueId) ?? []), a])]);
      }
      const node = (j: Json, depth: number): FamilyNode => {
        const t = toTicket(j, keyById, new Map());
        const agentIds = runAgents.get(t.id) ?? (t.assigneeAgentId ? [t.assigneeAgentId] : []);
        return { ticket: t, depth, agentIds, firstRunAt: null, lastRunAt: null };
      };
      keyById.set(String(root.id), str(root.identifier) ?? '');
      family.push(node(root, 0));
      const walk = async (parent: Json, depth: number) => {
        if (depth > 3 || family.length > 120) return;
        const kids = arr(await get<unknown>(`/companies/${enc(cid)}/issues?parentId=${enc(String(parent.id))}&limit=100`).catch(() => [] as unknown));
        for (const k of kids) {
          keyById.set(String(k.id), str(k.identifier) ?? '');
          family.push(node(k, depth));
          await walk(k, depth + 1);
        }
      };
      if (cid) await walk(root, 1);
    } catch {
      /* the journey is still useful without its family */
    }
    return { ticket, hops, family: family.length > 1 ? family : undefined };
  }

  function subscribe(companyId: string, onEvent: (e: LiveEvent) => void, onStatus: (s: LinkStatus) => void): () => void {
    let closed = false;
    let prev: CompanySnapshot | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let ws: WebSocket | null = null;
    let wsRetry: ReturnType<typeof setTimeout> | undefined;
    let wsAttempt = 0;
    let inFlight = false;
    let again = false;

    const refresh = async () => {
      if (closed) return;
      if (inFlight) {
        again = true;
        return;
      }
      inFlight = true;
      try {
        const snap = await getSnapshot(companyId);
        if (closed) return;
        if (!prev) onEvent({ type: 'snapshot', snapshot: snap });
        else for (const e of diffSnapshots(prev, snap)) onEvent(e);
        prev = snap;
        onStatus('live');
      } catch (err) {
        if (!closed) onStatus(err instanceof HttpError && err.status === 401 ? 'offline' : 'reconnecting');
      } finally {
        inFlight = false;
        if (again && !closed) {
          again = false;
          schedule(500);
        }
      }
    };
    const schedule = (ms = 1500) => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => void refresh(), ms);
    };

    const openSocket = () => {
      if (closed || opts.websocket === false || typeof WebSocket === 'undefined' || typeof location === 'undefined') return;
      try {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${proto}//${location.host}${base}/companies/${enc(companyId)}/events/ws`);
      } catch {
        ws = null;
        return;
      }
      ws.onopen = () => {
        wsAttempt = 0;
      };
      ws.onmessage = (m) => {
        let type = '';
        try {
          type = String((JSON.parse(String(m.data)) as Json).type ?? '');
        } catch {
          return;
        }
        if (/^(heartbeat\.run\.(queued|status)|agent\.status|activity\.logged)$/.test(type)) schedule(1200);
      };
      ws.onclose = () => {
        ws = null;
        if (closed) return;
        wsAttempt++;
        clearTimeout(wsRetry);
        wsRetry = setTimeout(openSocket, Math.min(60_000, 2000 * 2 ** Math.min(wsAttempt, 5)));
      };
    };

    const onVisible = () => {
      if (!document.hidden) schedule(200);
    };

    onStatus('connecting');
    void refresh();
    openSocket();
    pollTimer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) void refresh();
    }, pollMs);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);

    return () => {
      closed = true;
      clearTimeout(refreshTimer);
      clearTimeout(wsRetry);
      clearInterval(pollTimer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
      ws = null;
    };
  }

  return { kind: 'real', listCompanies, getSnapshot, getJourney, subscribe, get };
}

const sameAgent = (a: Agent, b: Agent) =>
  a.state === b.state && a.currentTicketId === b.currentTicketId && a.name === b.name && a.role === b.role && a.reportsToId === b.reportsToId;
const sameTicket = (a: Ticket, b: Ticket) =>
  a.stage === b.stage && a.title === b.title && a.projectId === b.projectId && a.assigneeAgentId === b.assigneeAgentId &&
  a.parentKey === b.parentKey && a.updatedAt === b.updatedAt && a.activeAgentIds.join() === b.activeAgentIds.join();

/**
 * Turns two consecutive snapshots into incremental events so the scene animates changes instead of
 * rebuilding. A change of projects or a removed agent/ticket falls back to a full snapshot.
 */
export function diffSnapshots(prev: CompanySnapshot, next: CompanySnapshot): LiveEvent[] {
  const projectsChanged =
    prev.projects.length !== next.projects.length || prev.projects.some((p, i) => p.id !== next.projects[i]?.id || p.name !== next.projects[i]?.name);
  const nextAgents = new Map(next.agents.map((a) => [a.id, a]));
  const nextTickets = new Map(next.tickets.map((t) => [t.id, t]));
  const removed = prev.agents.some((a) => !nextAgents.has(a.id)) || prev.tickets.some((t) => !nextTickets.has(t.id) && !isClosed(t.stage));
  if (projectsChanged || removed) return [{ type: 'snapshot', snapshot: next }];
  const out: LiveEvent[] = [];
  const prevAgents = new Map(prev.agents.map((a) => [a.id, a]));
  const prevTickets = new Map(prev.tickets.map((t) => [t.id, t]));
  for (const a of next.agents) {
    const p = prevAgents.get(a.id);
    if (!p || !sameAgent(p, a)) out.push({ type: 'agent', agent: a });
  }
  for (const t of next.tickets) {
    const p = prevTickets.get(t.id);
    if (!p || !sameTicket(p, t)) {
      out.push({ type: 'ticket', ticket: t });
      // A visible step for the activity ticker.
      if (!p) out.push({ type: 'hop', ticketKey: t.key, hop: { at: t.updatedAt, kind: 'created', agentId: null, actorName: 'Board', stage: t.stage, note: null } });
      else if (p.stage !== t.stage) {
        const actor = t.activeAgentIds[0] ?? p.activeAgentIds[0] ?? t.assigneeAgentId;
        const name = actor ? nextAgents.get(actor)?.name ?? 'Agent' : 'Board';
        out.push({ type: 'hop', ticketKey: t.key, hop: { at: t.updatedAt, kind: 'stage', agentId: actor ?? null, actorName: name, stage: t.stage, note: `${p.stage} → ${t.stage}` } });
      } else if (!p.activeAgentIds.length && t.activeAgentIds.length) {
        const actor = t.activeAgentIds[0]!;
        out.push({ type: 'hop', ticketKey: t.key, hop: { at: new Date().toISOString(), kind: 'run_started', agentId: actor, actorName: nextAgents.get(actor)?.name ?? 'Agent', stage: null, note: null } });
      }
    }
  }
  return out;
}

export type { Stage };
