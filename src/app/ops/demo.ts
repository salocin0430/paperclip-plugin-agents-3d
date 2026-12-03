// Demo operations: an in-memory conversation per ticket, with a canned agent reply, acting on the same
// simulated world the scene shows. Used by demo mode, screenshots and tests. Never touches the network.
import { mockBridge } from '../data/mock';
import type { OpsApi, OpsComment, OpsWorkItem } from './api';

export function createDemoOps(replyMs = 1600): OpsApi {
  const threads = new Map<string, OpsComment[]>();
  let seq = 0;

  const findTicket = (key: string) => {
    for (const w of mockBridge?.worlds ?? []) {
      const t = w.tickets.find((x) => x.key === key);
      if (t) return { w, t };
    }
    return null;
  };

  const seed = (key: string): OpsComment[] => {
    let list = threads.get(key);
    if (list) return list;
    const hit = findTicket(key);
    const agentId = hit?.t.assigneeAgentId ?? null;
    const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
    list = [
      { id: `c${++seq}`, authorType: 'user', authorAgentId: null, body: `Please take care of this: **${hit?.t.title ?? key}**.`, createdAt: at(180) },
    ];
    if (agentId) {
      list.push({
        id: `c${++seq}`,
        authorType: 'agent',
        authorAgentId: agentId,
        body: 'Picked it up. Plan:\n\n1. Reproduce the issue\n2. Write a failing test\n3. Fix and open a review',
        createdAt: at(150),
      });
      if (hit && (hit.t.stage === 'in_review' || hit.t.stage === 'done')) {
        list.push({ id: `c${++seq}`, authorType: 'agent', authorAgentId: agentId, body: 'Done: tests pass. Sent for review.', createdAt: at(40) });
      }
    }
    threads.set(key, list);
    return list;
  };

  const delay = <T,>(v: T, ms = 120) => new Promise<T>((r) => setTimeout(() => r(v), ms));

  return {
    comments: (key) => delay(seed(key).map((c) => ({ ...c }))),
    async addComment(key, body) {
      const list = seed(key);
      const c: OpsComment = { id: `c${++seq}`, authorType: 'user', authorAgentId: null, body, createdAt: new Date().toISOString() };
      list.push(c);
      const hit = findTicket(key);
      if (hit && mockBridge) {
        mockBridge.hop(hit.w, hit.t, { kind: 'comment', agentId: null, actorName: 'Board', stage: null, note: body.slice(0, 200) });
        const agentId = hit.t.assigneeAgentId;
        const agent = agentId ? hit.w.agents.find((a) => a.id === agentId) : undefined;
        if (agent) {
          setTimeout(() => {
            list.push({ id: `c${++seq}`, authorType: 'agent', authorAgentId: agent.id, body: "Thanks, got it. I'll fold this into my next run.", createdAt: new Date().toISOString() });
            mockBridge?.hop(hit.w, hit.t, { kind: 'comment', agentId: agent.id, actorName: agent.name, stage: null, note: 'Thanks, got it.' });
          }, replyMs);
        }
      }
      return delay({ ...c });
    },
    agentWork(_companyId, agentId) {
      const out: OpsWorkItem[] = [];
      for (const w of mockBridge?.worlds ?? []) {
        for (const t of w.tickets) {
          if (t.assigneeAgentId === agentId || t.activeAgentIds.includes(agentId)) out.push({ id: t.id, key: t.key, title: t.title, stage: t.stage, updatedAt: t.updatedAt });
        }
      }
      return delay(out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, 20));
    },
    agentRuns(_companyId, agentId) {
      const hops = [] as Array<{ at: string; kind: string; ticketId: string | null }>;
      for (const w of mockBridge?.worlds ?? []) {
        for (const [key, list] of w.hops) {
          const t = w.tickets.find((x) => x.key === key);
          for (const h of list) if (h.agentId === agentId && (h.kind === 'run_started' || h.kind === 'run_finished')) hops.push({ at: h.at, kind: h.kind, ticketId: t?.id ?? null });
        }
      }
      hops.sort((a, b) => (a.at < b.at ? 1 : -1));
      const seen = new Set<string | null>();
      return delay(
        hops
          .filter((h) => h.kind === 'run_started' && !seen.has(h.ticketId) && (seen.add(h.ticketId), true))
          .slice(0, 8)
          .map((h, i) => ({ id: `r${i}`, status: i === 0 ? 'running' : 'succeeded', startedAt: h.at, finishedAt: i === 0 ? null : h.at, issueId: h.ticketId })),
      );
    },
  };
}
