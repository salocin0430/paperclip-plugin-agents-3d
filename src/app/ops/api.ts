// Operations the panels need beyond the scene snapshot: a ticket's conversation, replying to it, and an
// agent's recent work. Real implementation = Paperclip REST API with the viewer's session; Paperclip
// decides whether the viewer may read or comment. Nothing here stores or logs cookies or tokens.
import type { Stage } from '../types';
import { mapStage } from '../data/mapping';

export interface OpsComment {
  id: string;
  authorType: 'agent' | 'user' | 'system';
  authorAgentId: string | null;
  body: string;
  createdAt: string;
}

export interface OpsRun {
  id: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  issueId: string | null;
}

export interface OpsWorkItem {
  id: string;
  key: string;
  title: string;
  stage: Stage;
  updatedAt: string;
}

export interface OpsApi {
  comments(ticketKey: string): Promise<OpsComment[]>;
  addComment(ticketKey: string, body: string): Promise<OpsComment>;
  agentWork(companyId: string, agentId: string): Promise<OpsWorkItem[]>;
  agentRuns(companyId: string, agentId: string): Promise<OpsRun[]>;
}

export class OpsError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Json[]) : []);
const enc = encodeURIComponent;

const toComment = (j: Json): OpsComment => {
  const t = str(j.authorType);
  const agentId = str(j.authorAgentId);
  return {
    id: String(j.id),
    authorType: t === 'agent' || t === 'system' ? t : agentId ? 'agent' : 'user',
    authorAgentId: agentId,
    body: str(j.body) ?? '',
    createdAt: str(j.createdAt) ?? new Date(0).toISOString(),
  };
};

export function createRealOps(base = '/api', fetchImpl: typeof fetch = (...a) => fetch(...a)): OpsApi {
  const root = base.replace(/\/+$/, '');
  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${root}${path}`, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new OpsError('network', 0);
    }
    let payload: unknown = null;
    try {
      payload = await res.json();
    } catch {
      /* empty or non-JSON body */
    }
    if (!res.ok) {
      const p = payload && typeof payload === 'object' ? (payload as Json) : {};
      throw new OpsError(str(p.error) ?? str(p.message) ?? `HTTP ${res.status}`, res.status);
    }
    return payload as T;
  }

  const ids = new Map<string, string>();
  async function issueId(key: string): Promise<string> {
    const hit = ids.get(key);
    if (hit) return hit;
    const j = await call<Json>('GET', `/issues/${enc(key)}`);
    const id = String(j.id);
    ids.set(key, id);
    return id;
  }

  return {
    async comments(key) {
      const id = await issueId(key);
      return arr(await call<unknown>('GET', `/issues/${enc(id)}/comments?order=asc&limit=200`)).map(toComment);
    },
    async addComment(key, body) {
      const id = await issueId(key);
      const clientRequestId = `a3d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      return toComment(await call<Json>('POST', `/issues/${enc(id)}/comments`, { body, clientRequestId }));
    },
    async agentWork(companyId, agentId) {
      const rows = arr(await call<unknown>('GET', `/companies/${enc(companyId)}/issues?assigneeAgentId=${enc(agentId)}&limit=50`));
      return rows
        .map((j) => ({
          id: String(j.id),
          key: str(j.identifier) ?? String(j.id).slice(0, 8),
          title: str(j.title) ?? '',
          stage: mapStage(str(j.status)),
          updatedAt: str(j.updatedAt) ?? '',
        }))
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
        .slice(0, 20);
    },
    async agentRuns(companyId, agentId) {
      const rows = arr(await call<unknown>('GET', `/companies/${enc(companyId)}/heartbeat-runs?agentId=${enc(agentId)}&limit=10&summary=true`));
      return rows.map((j) => {
        const ctx = j.contextSnapshot && typeof j.contextSnapshot === 'object' ? (j.contextSnapshot as Json) : {};
        return {
          id: String(j.id),
          status: str(j.status) ?? 'unknown',
          startedAt: str(j.startedAt),
          finishedAt: str(j.finishedAt),
          issueId: str(j.issueId) ?? str(ctx.issueId),
        };
      });
    },
  };
}
