// Real operations client. Every call goes to Paperclip's own API through the same-origin /papi passthrough
// and is authorised by the board user's Paperclip session cookie (credentials: 'same-origin'). This module
// never reads, stores or logs cookies or tokens.
import { getDataSource } from '../data/source';
import { flags } from '../util/env';
import type {
  IssuePatch, NewIssueInput, OpsAgent, OpsApi, OpsApproval, OpsAttachment, OpsDocument, OpsWorkProduct, OpsBadges, OpsComment, OpsInteraction, OpsIssue, OpsLiveEvent, OpsPending, OpsRun, OpsRunLog, OpsSession, QuestionAnswer,
} from './types';
import { OpsError } from './types';
import type { Stage } from '../types';

type Json = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const rec = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Json[]) : []);
const STAGES: Stage[] = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'];

/** Base of the passthrough, relative to wherever the app is deployed. */
const toDocument = (j: Record<string, unknown>): OpsDocument => ({ key: String(j.key ?? ''), title: typeof j.title === 'string' ? j.title : null, format: typeof j.format === 'string' ? j.format : 'markdown', updatedAt: typeof j.updatedAt === 'string' ? j.updatedAt : null, body: typeof j.body === 'string' ? j.body : undefined });

export function papiBase(): string {
  // Inside the plugin the page is Paperclip itself: same-origin /api with the viewer's session.
  return `${typeof window === 'undefined' ? '' : window.location.origin}/api`;
}

/** Where to send the viewer to sign in: Paperclip's own UI. */
export function paperclipLoginUrl(): string {
  return `${window.location.origin}/`;
}

async function call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${papiBase()}${path}`, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new OpsError('No se pudo contactar con Paperclip.', 0);
  }
  if (res.status === 204) return undefined as T;
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    // Show the server's own message; validation errors carry per-field details.
    const p = rec(payload);
    let message = str(p?.error) ?? str(p?.message) ?? `Paperclip respondió ${res.status}`;
    const detail = arr(p?.details)[0];
    if (detail && str(detail.message)) message += `: ${str(detail.message)}${Array.isArray(detail.path) && detail.path.length ? ` (${detail.path.join('.')})` : ''}`;
    throw new OpsError(message, res.status);
  }
  return payload as T;
}

function toIssue(j: Json): OpsIssue {
  const status = str(j.status) as Stage | null;
  return {
    id: String(j.id),
    companyId: str(j.companyId) ?? '',
    identifier: str(j.identifier),
    title: str(j.title) ?? '',
    description: str(j.description),
    status: status && STAGES.includes(status) ? status : 'backlog',
    priority: str(j.priority),
    projectId: str(j.projectId),
    parentId: str(j.parentId),
    assigneeAgentId: str(j.assigneeAgentId),
    assigneeUserId: str(j.assigneeUserId),
    createdAt: str(j.createdAt) ?? '',
    updatedAt: str(j.updatedAt) ?? '',
  };
}

function toAgent(j: Json): OpsAgent {
  const cfg = rec(j.adapterConfig);
  return {
    id: String(j.id),
    companyId: str(j.companyId) ?? '',
    name: str(j.name) ?? '',
    role: str(j.role) ?? '',
    title: str(j.title),
    status: (str(j.status) ?? 'idle') as OpsAgent['status'],
    reportsTo: str(j.reportsTo),
    adapterType: str(j.adapterType) ?? '',
    model: str(cfg?.model),
    pauseReason: str(j.pauseReason),
    errorReason: str(j.errorReason),
    lastHeartbeatAt: str(j.lastHeartbeatAt),
  };
}

function toComment(j: Json): OpsComment {
  return {
    id: String(j.id),
    issueId: str(j.issueId) ?? '',
    authorType: str(j.authorType) ?? (j.authorAgentId ? 'agent' : 'user'),
    authorAgentId: str(j.authorAgentId) ?? str(j.derivedAuthorAgentId),
    authorUserId: str(j.authorUserId),
    body: str(j.body) ?? '',
    createdAt: str(j.createdAt) ?? '',
    createdByRunId: str(j.createdByRunId) ?? str(j.derivedCreatedByRunId),
    clientRequestId: str(j.clientRequestId),
  };
}

/** A run's final answer lives in resultJson under adapter-dependent keys; fall back to the stdout excerpt. */
function resultText(j: Json): string | null {
  const r = rec(j.resultJson);
  if (r) {
    for (const k of ['summary', 'result', 'text', 'message', 'output', 'finalMessage']) {
      const v = r[k];
      if (typeof v === 'string' && v.trim()) return v;
      const nested = rec(v);
      if (nested) for (const k2 of ['summary', 'text', 'message']) if (typeof nested[k2] === 'string' && (nested[k2] as string).trim()) return nested[k2] as string;
    }
  }
  return str(j.stdoutExcerpt);
}

function toRun(j: Json): OpsRun {
  const ctx = rec(j.contextSnapshot);
  return {
    id: String(j.id ?? j.runId),
    agentId: str(j.agentId) ?? '',
    status: str(j.status) ?? 'queued',
    invocationSource: str(j.invocationSource),
    startedAt: str(j.startedAt),
    finishedAt: str(j.finishedAt),
    createdAt: str(j.createdAt),
    error: str(j.error),
    resultText: resultText(j),
    issueId: str(j.issueId) ?? str(j.contextIssueId) ?? str(ctx?.issueId),
  };
}

function toApproval(j: Json): OpsApproval {
  return {
    id: String(j.id),
    companyId: str(j.companyId) ?? '',
    type: str(j.type) ?? '',
    status: str(j.status) ?? '',
    requestedByAgentId: str(j.requestedByAgentId),
    payload: rec(j.payload) ?? {},
    decisionNote: str(j.decisionNote),
    createdAt: str(j.createdAt) ?? '',
  };
}

export function toInteraction(j: Json): OpsInteraction {
  return {
    id: String(j.id),
    issueId: str(j.issueId) ?? '',
    kind: str(j.kind) ?? '',
    status: str(j.status) ?? 'pending',
    title: str(j.title),
    summary: str(j.summary),
    createdByAgentId: str(j.createdByAgentId),
    resolvedByUserId: str(j.resolvedByUserId),
    resolvedByAgentId: str(j.resolvedByAgentId),
    createdAt: str(j.createdAt) ?? '',
    resolvedAt: str(j.resolvedAt),
    payload: rec(j.payload) ?? {},
    result: rec(j.result),
  };
}

const enc = encodeURIComponent;
const OPEN = 'backlog,todo,in_progress,in_review,blocked';

export function createRealOps(): OpsApi {
  return {
    kind: 'real',

    // GET /api/auth/get-session → { session: { id, userId }, user: { id, email, name, image } } | 401
    async session(): Promise<OpsSession | null> {
      if (flags.readonlyForcedLoggedOut) return null;
      try {
        const j = await call<Json>('GET', '/auth/get-session');
        const user = rec(j?.user);
        const session = rec(j?.session);
        const userId = str(user?.id) ?? str(session?.userId);
        return userId ? { userId, name: str(user?.name), email: str(user?.email) } : null;
      } catch (err) {
        if (err instanceof OpsError && (err.status === 401 || err.status === 403)) return null;
        throw err;
      }
    },

    agent: async (id) => toAgent(await call<Json>('GET', `/agents/${enc(id)}`)),
    agentIssues: async (companyId, agentId) =>
      arr(await call<unknown>('GET', `/companies/${enc(companyId)}/issues?assigneeAgentId=${enc(agentId)}&limit=100`)).map(toIssue),
    agentRuns: async (companyId, agentId, limit = 15) =>
      arr(await call<unknown>('GET', `/companies/${enc(companyId)}/heartbeat-runs?agentId=${enc(agentId)}&limit=${limit}`)).map(toRun),
    pauseAgent: async (id) => toAgent(await call<Json>('POST', `/agents/${enc(id)}/pause`, {})),
    resumeAgent: async (id) => toAgent(await call<Json>('POST', `/agents/${enc(id)}/resume`, {})),
    async wakeAgent(id) {
      await call<unknown>('POST', `/agents/${enc(id)}/wakeup`, { source: 'on_demand', triggerDetail: 'manual', reason: 'Woken from Agents 3D' });
    },

    // PATCH /api/agents/:id { adapterConfig: { model } } — WITHOUT replaceAdapterConfig. The route
    // (server/src/routes/agents.ts, router.patch("/agents/:id")) then merges on the server against the stored,
    // unredacted config: `{ ...existingAdapterConfig, ...requested }`, so env, cwd, command, instructions*,
    // timeoutSec… are kept as stored. We never send a read-modify-write of the (redacted) GET body.
    async setAgentModel(id, model) {
      const m = model.trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,99}$/.test(m)) throw new OpsError('Identificador de modelo no válido.', 0);
      return toAgent(await call<Json>('PATCH', `/agents/${enc(id)}`, { adapterConfig: { model: m } }));
    },

    issue: async (id) => toIssue(await call<Json>('GET', `/issues/${enc(id)}`)),
    comments: async (issueId) => arr(await call<unknown>('GET', `/issues/${enc(issueId)}/comments?order=asc&limit=500`)).map(toComment),
    attachments: async (issueId) =>
      arr(await call<unknown>('GET', `/issues/${enc(issueId)}/attachments`)).map(
        (j): OpsAttachment => ({
          id: String(j.id),
          issueCommentId: str(j.issueCommentId),
          contentType: str(j.contentType) ?? '',
          byteSize: typeof j.byteSize === 'number' ? j.byteSize : 0,
          originalFilename: str(j.originalFilename),
          url: `${papiBase()}/attachments/${enc(String(j.id))}/content`,
        }),
      ),
    // GET /api/issues/:id/documents, /documents/:key and /work-products (server/src/routes/issues.ts).
    documents: async (issueId) => arr(await call<unknown>('GET', `/issues/${enc(issueId)}/documents`)).map(toDocument),
    document: async (issueId, key) => toDocument(await call<Json>('GET', `/issues/${enc(issueId)}/documents/${enc(key)}`)),
    workProducts: async (issueId) =>
      arr(await call<unknown>('GET', `/issues/${enc(issueId)}/work-products`)).map((j): OpsWorkProduct => ({ id: String(j.id), title: str(j.title) ?? 'Entregable', type: str(j.type) ?? '', url: str(j.url), status: str(j.status) ?? '', summary: str(j.summary) })),
    addComment: async (issueId, body, clientRequestId) => toComment(await call<Json>('POST', `/issues/${enc(issueId)}/comments`, { body, clientRequestId })),

    createIssue: async (companyId, input: NewIssueInput) =>
      toIssue(
        await call<Json>('POST', `/companies/${enc(companyId)}/issues`, {
          title: input.title,
          ...(input.description.trim() ? { description: input.description } : {}),
          ...(input.projectId ? { projectId: input.projectId } : {}),
          ...(input.parentId ? { parentId: input.parentId } : {}),
          ...(input.assigneeAgentId ? { assigneeAgentId: input.assigneeAgentId } : {}),
          // Explicit so an assigned task is immediately actionable (Paperclip wakes the assignee on create).
          status: 'todo',
        }),
      ),
    updateIssue: async (id, patch: IssuePatch) => toIssue(await call<Json>('PATCH', `/issues/${enc(id)}`, patch)),

    issueRuns: async (issueId) => arr(await call<unknown>('GET', `/issues/${enc(issueId)}/runs`)).map(toRun),
    run: async (runId) => toRun(await call<Json>('GET', `/heartbeat-runs/${enc(runId)}`)),
    async runLog(runId, offset): Promise<OpsRunLog> {
      const j = await call<Json>('GET', `/heartbeat-runs/${enc(runId)}/log?offset=${offset}&limitBytes=256000`);
      return { content: str(j?.content) ?? '', nextOffset: typeof j?.nextOffset === 'number' ? j.nextOffset : null };
    },

    inbox: async (companyId) => arr(await call<unknown>('GET', `/companies/${enc(companyId)}/issues?assigneeUserId=me&status=${enc(OPEN)}&limit=100`)).map(toIssue),
    approvals: async (companyId) => arr(await call<unknown>('GET', `/companies/${enc(companyId)}/approvals?status=pending`)).map(toApproval),
    decideApproval: async (id, decision, note) => toApproval(await call<Json>('POST', `/approvals/${enc(id)}/${decision}`, { decisionNote: note.trim() || null })),
    async badges(companyId): Promise<OpsBadges> {
      const j = await call<Json>('GET', `/companies/${enc(companyId)}/sidebar-badges`);
      const n = (v: unknown) => (typeof v === 'number' ? v : 0);
      return { inbox: n(j?.inbox), approvals: n(j?.approvals), failedRuns: n(j?.failedRuns) };
    },

    // GET /api/issues/:id/interactions → IssueThreadInteraction[]
    interactions: async (issueId) => arr(await call<unknown>('GET', `/issues/${enc(issueId)}/interactions`)).map(toInteraction),
    // POST …/respond { answers: [{ questionId, optionIds, otherText? }] }  (ask_user_questions)
    respondInteraction: async (issueId, id, answers: QuestionAnswer[]) =>
      toInteraction(await call<Json>('POST', `/issues/${enc(issueId)}/interactions/${enc(id)}/respond`, { answers })),
    // POST …/accept { selectedOptionIds? }  (request_confirmation / request_checkbox_confirmation)
    acceptInteraction: async (issueId, id, selectedOptionIds) =>
      toInteraction(await call<Json>('POST', `/issues/${enc(issueId)}/interactions/${enc(id)}/accept`, selectedOptionIds ? { selectedOptionIds } : {})),
    // POST …/reject { reason? }
    rejectInteraction: async (issueId, id, reason) =>
      toInteraction(await call<Json>('POST', `/issues/${enc(issueId)}/interactions/${enc(id)}/reject`, reason.trim() ? { reason: reason.trim() } : {})),
    // GET /api/companies/:id/attention?all=true → { items: AttentionItem[] }; pending thread interactions are
    // the items with sourceKind "issue_thread_interaction" (entry rule: status = 'pending').
    async pending(companyId): Promise<OpsPending[]> {
      const j = await call<Json>('GET', `/companies/${enc(companyId)}/attention?all=true`);
      const out: OpsPending[] = [];
      for (const item of arr(j?.items)) {
        if (str(item.sourceKind) !== 'issue_thread_interaction') continue;
        const subject = rec(item.subject) ?? {};
        const meta = rec(subject.metadata) ?? {};
        const related = rec(item.relatedIssue) ?? {};
        const detail = rec(item.detail) ?? {};
        const issueId = str(meta.issueId) ?? str(related.id);
        if (!issueId) continue;
        out.push({
          interactionId: String(subject.id),
          kind: str(meta.kind) ?? '',
          issueId,
          issueKey: str(related.identifier),
          issueTitle: str(related.title),
          title: str(subject.title),
          firstQuestion: str(detail.firstQuestionText) ?? str(detail.promptExcerpt) ?? str(detail.firstTaskTitle),
          createdByAgentId: str(meta.createdByAgentId),
          createdAt: str(item.createdAt) ?? '',
        });
      }
      return out;
    },

    // WebSocket /api/companies/:id/events/ws — each message is one LiveEvent { id, companyId, type, createdAt, payload }.
    live(companyId, onEvent, onState) {
      let ws: WebSocket | null = null;
      let closed = false;
      let attempt = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const open = () => {
        if (closed) return;
        try {
          const url = new URL(`${papiBase()}/companies/${enc(companyId)}/events/ws`, window.location.href);
          url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
          ws = new WebSocket(url.toString());
        } catch {
          onState(false);
          return;
        }
        ws.onopen = () => {
          attempt = 0;
          onState(true);
        };
        ws.onmessage = (m) => {
          try {
            const e = JSON.parse(String(m.data)) as { type?: string; payload?: Json };
            const p = e.payload ?? {};
            const type = e.type ?? '';
            const base: OpsLiveEvent = { kind: 'other', issueId: str(p.issueId), agentId: str(p.agentId), runId: str(p.runId) };
            if (type === 'heartbeat.run.log') {
              onEvent({ ...base, kind: 'run-log', chunk: { ts: str(p.ts) ?? '', stream: str(p.stream) ?? 'stdout', chunk: str(p.chunk) ?? '' } });
            } else if (type.startsWith('heartbeat.run.')) onEvent({ ...base, kind: 'run' });
            else if (type === 'agent.status') onEvent({ ...base, kind: 'agent', agentId: base.agentId ?? str(p.id) });
            else if (type === 'activity.logged') {
              const entityType = str(p.entityType);
              const entityId = str(p.entityId);
              if (entityType === 'issue') onEvent({ ...base, kind: 'issue', issueId: entityId, action: str(p.action) });
              else if (entityType === 'approval') onEvent({ ...base, kind: 'approval' });
              else if (entityType === 'agent') onEvent({ ...base, kind: 'agent', agentId: entityId });
              else onEvent(base);
            }
          } catch {
            /* ignore malformed frame */
          }
        };
        const retry = () => {
          onState(false);
          if (closed) return;
          ws = null;
          clearTimeout(timer);
          // Slow backoff: a 403 here just means "logged out"; the panels fall back to polling the open thread.
          timer = setTimeout(open, Math.min(60000, 3000 * 2 ** Math.min(attempt++, 4)));
        };
        ws.onclose = retry;
        ws.onerror = () => ws?.close();
      };
      open();
      return () => {
        closed = true;
        clearTimeout(timer);
        if (ws) {
          ws.onclose = null;
          ws.close();
        }
      };
    },
  };
}

let instance: Promise<OpsApi> | null = null;
export function getOps(): Promise<OpsApi> {
  if (!instance) {
    // The mock operations act on the simulator's world, so that world must exist first.
    const made = flags.mock
      ? getDataSource().then(() => import('./mockOps')).then((m) => m.createMockOps())
      : Promise.resolve(createRealOps());
    instance = made;
    made.catch(() => {
      if (instance === made) instance = null;
    });
  }
  return instance;
}
