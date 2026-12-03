// In-browser demo data: same contract as the real source, plus a simulator that keeps the forest alive.
// Every name here is invented. Used by `?demo=1`, the standalone demo page, screenshots and tests.
import type { Agent, CompanySnapshot, CompanySummary, FamilyNode, Hop, LiveEvent, Project, Stage, Ticket, TicketJourney } from '../types';
import { rng } from '../util/env';
import type { DataSource, LinkStatus } from './source';

export interface World {
  summary: CompanySummary;
  agents: Agent[];
  projects: Project[];
  tickets: Ticket[];
  hops: Map<string, Hop[]>; // by ticket key
  nextNumber: number;
  listeners: Set<(e: LiveEvent) => void>;
}

const FIRST = ['Alder', 'Birch', 'Cedar', 'Dahlia', 'Elm', 'Fern', 'Gale', 'Hazel', 'Iris', 'Juniper', 'Kestrel', 'Laurel', 'Maple', 'Nutmeg', 'Olive', 'Pine', 'Quill', 'Rowan', 'Sage', 'Thyme', 'Umber', 'Violet', 'Willow', 'Xyla', 'Yarrow', 'Zinnia'];
const ROLES = ['Backend Dev', 'Frontend Dev', 'QA', 'DevOps', 'Backend Dev', 'Designer', 'Analyst', 'QA', 'Frontend Dev', 'Tech Writer', 'Security', 'Data Engineer'];
const MODELS = ['model-large', 'model-medium', 'model-small'];
const VERBS = ['Fix', 'Implement', 'Review', 'Migrate', 'Optimize', 'Document', 'Design', 'Validate', 'Integrate', 'Refactor'];
const SUBJECTS: Record<string, string[]> = {
  workshop: ['customer sign-up', 'login flow', 'orders dashboard', 'search', 'shopping cart', 'help page', 'email notifications', 'user profile', 'contact form', 'wishlist'],
  treehouse: ['invoice generation', 'tax calculation', 'payment reconciliation', 'accounting export', 'credit notes', 'recurring billing', 'monthly report', 'payment gateway', 'payment reminders', 'period close'],
  cottage: ['home screen', 'metrics panel', 'deploy pipeline', 'user management', 'nightly sync', 'public API', 'push notifications', 'offline mode', 'backups', 'integration tests'],
  none: ['planning meeting', 'permissions policy', 'quarterly budget', 'agent onboarding', 'vendor review'],
};

const STAGE_NOTE: Record<Stage, string> = {
  backlog: 'Moved to backlog',
  todo: 'Ready to start',
  in_progress: 'Work in progress',
  in_review: 'Sent for review',
  blocked: 'Blocked: missing information',
  done: 'Completed and delivered',
  cancelled: 'Cancelled',
};

function buildWorld(
  seed: number,
  def: { id: string; key: string; name: string; agents: number; tickets: number; projects: Array<[string, Project['theme']]>; leads: Array<[string, string]> },
): World {
  const r = rng(seed);
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(r() * arr.length)]!;
  const now = Date.now();
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();

  const agents: Agent[] = [];
  def.leads.forEach(([name, role], i) => {
    agents.push({ id: `${def.id}-a${i}`, name, role, model: 'model-large', state: 'idle', currentTicketId: null, reportsToId: i === 0 ? null : `${def.id}-a0` });
  });
  for (let i = def.leads.length; i < def.agents; i++) {
    const base = FIRST[(i * 7 + seed) % FIRST.length]!;
    const n = Math.floor(i / FIRST.length);
    agents.push({
      id: `${def.id}-a${i}`,
      name: n ? `${base} ${n + 1}` : base,
      role: ROLES[i % ROLES.length]!,
      model: pick(MODELS),
      state: 'idle',
      currentTicketId: null,
      reportsToId: `${def.id}-a${Math.min(def.leads.length - 1, 1 + (i % Math.max(1, def.leads.length - 1)))}`,
    });
  }

  const projects: Project[] = def.projects.map(([name, theme], i) => ({ id: `${def.id}-p${i}`, name, theme, openTicketCount: 0 }));
  const weights = projects.map((p) => (p.theme === 'workshop' ? 3.2 : p.theme === 'treehouse' ? 2.6 : 1.4));
  const wSum = weights.reduce((a, b) => a + b, 0);

  const tickets: Ticket[] = [];
  const hops = new Map<string, Hop[]>();
  const stageDist: Array<[Stage, number]> = [
    ['backlog', 0.34], ['todo', 0.22], ['in_progress', 0.12], ['in_review', 0.09], ['blocked', 0.05], ['done', 0.14], ['cancelled', 0.04],
  ];
  const workers = agents.slice(Math.min(2, def.leads.length));
  for (let i = 0; i < def.tickets; i++) {
    let project: Project | null = null;
    if (r() > 0.07) {
      let x = r() * wSum;
      for (let p = 0; p < projects.length; p++) {
        x -= weights[p]!;
        if (x <= 0) { project = projects[p]!; break; }
      }
      project ??= projects[0] ?? null;
    }
    let stage: Stage = 'backlog';
    let x = r();
    for (const [s, w] of stageDist) { x -= w; if (x <= 0) { stage = s; break; } }
    const theme = project ? project.theme : 'none';
    const key = `${def.key}-${100 + i}`;
    // One family hangs from a parent that is not in the snapshot (closed long ago), and one goes three levels deep.
    const parentKey = i === 30 || i === 31 ? `${def.key}-56` : i === 33 ? `${def.key}-${100 + 32}` : i === 34 ? `${def.key}-${100 + 33}` : i >= 12 && r() < 0.2 ? `${def.key}-${100 + Math.floor(r() * 12)}` : i >= 40 && r() < 0.05 ? `${def.key}-${100 + 12 + Math.floor(r() * 20)}` : null;
    // Children are where the work actually happens, so most of them have already been run by someone.
    if (parentKey) stage = (['in_progress', 'in_review', 'done', 'done', 'in_review', 'blocked', 'todo', 'done'] as Stage[])[Math.floor(r() * 8)]!;
    if (i < 12) stage = (['in_progress', 'in_review', 'blocked', 'in_progress'] as Stage[])[i % 4]!;
    const ageMs = (2 + r() * 70) * 3600_000;
    const assignee = i < 12 ? agents[Math.min(agents.length - 1, 1 + (i % Math.max(1, def.leads.length - 1)))]! : stage === 'backlog' && r() < 0.7 ? null : pick(workers);
    const t: Ticket = {
      id: `${def.id}-t${i}`,
      key,
      title: `${pick(VERBS)} ${pick(SUBJECTS[theme]!)}`,
      stage,
      projectId: project ? project.id : null,
      // Work fans out through child tickets: the first dozen are parents (a lead's), each with several one-agent children.
      parentKey,
      assigneeAgentId: assignee ? assignee.id : null,
      activeAgentIds: [],
      createdAt: iso(ageMs),
      updatedAt: iso(ageMs * 0.1 * r()),
    };
    tickets.push(t);

    // Plausible back-story consistent with the current stage.
    const h: Hop[] = [];
    let cursor = ageMs;
    const step = () => { cursor = cursor * (0.55 + r() * 0.3); return iso(cursor); };
    const lead = agents[Math.min(agents.length - 1, 1)]!;
    h.push({ at: t.createdAt, kind: 'created', agentId: null, actorName: 'Board', stage: 'backlog', note: 'Ticket created' });
    const path: Stage[] =
      stage === 'backlog' ? [] :
      stage === 'todo' ? ['todo'] :
      stage === 'in_progress' ? ['todo', 'in_progress'] :
      stage === 'in_review' ? ['todo', 'in_progress', 'in_review'] :
      stage === 'blocked' ? ['todo', 'in_progress', 'blocked'] :
      stage === 'done' ? (r() < 0.3 ? ['todo', 'in_progress', 'in_review', 'in_progress', 'in_review', 'done'] : ['todo', 'in_progress', 'in_review', 'done']) :
      ['todo', 'cancelled'];
    const reviewer = pick(agents.filter((a) => /qa|lead/i.test(a.role)).concat(lead));
    for (const s of path) {
      if (s === 'todo') {
        if (assignee) h.push({ at: step(), kind: 'assigned', agentId: lead.id, actorName: lead.name, stage: null, note: `Assigned to ${assignee.name}`, toAgentId: assignee.id, toName: assignee.name });
        h.push({ at: step(), kind: 'stage', agentId: lead.id, actorName: lead.name, stage: 'todo', note: STAGE_NOTE.todo });
      } else if (s === 'in_progress' && assignee) {
        h.push({ at: step(), kind: 'run_started', agentId: assignee.id, actorName: assignee.name, stage: 'in_progress', note: 'Starts working' });
      } else if (s === 'in_review' && assignee) {
        h.push({ at: step(), kind: 'run_finished', agentId: assignee.id, actorName: assignee.name, stage: 'in_review', note: STAGE_NOTE.in_review });
        h.push({ at: step(), kind: 'comment', agentId: reviewer.id, actorName: reviewer.name, stage: null, note: 'Reviewing changes and tests' });
      } else if (s === 'blocked' && assignee) {
        h.push({ at: step(), kind: 'stage', agentId: assignee.id, actorName: assignee.name, stage: 'blocked', note: STAGE_NOTE.blocked });
      } else if (s === 'done') {
        h.push({ at: step(), kind: 'stage', agentId: reviewer.id, actorName: reviewer.name, stage: 'done', note: STAGE_NOTE.done });
      } else if (s === 'cancelled') {
        h.push({ at: step(), kind: 'stage', agentId: null, actorName: 'Board', stage: 'cancelled', note: STAGE_NOTE.cancelled });
      }
    }
    // A handful of busy tickets carry very long run/comment histories, like the real data.
    if (assignee && path.includes('in_progress') && i % 9 === 0) {
      const last = h.pop()!;
      const n = 60 + Math.floor(r() * 340);
      const t0 = Date.parse(h[h.length - 1]!.at);
      const t1 = Date.parse(last.at) > t0 ? Date.parse(last.at) : t0 + 3600_000;
      for (let k = 0; k < n; k++) {
        const at = new Date(t0 + ((t1 - t0) * (k + 1)) / (n + 2)).toISOString();
        const kind = k % 3 === 0 ? 'run_started' : k % 3 === 1 ? 'comment' : 'run_finished';
        const who = k % 40 === 39 ? reviewer : assignee;
        h.push({ at, kind, agentId: who.id, actorName: who.name, stage: null, note: kind === 'comment' ? 'Progress: tests and fixes' : null });
      }
      h.push(last);
    }
    hops.set(key, h);
  }

  // Put roughly half of the crew to work on in-progress / in-review tickets.
  const busy = tickets.filter((t) => t.stage === 'in_progress' || t.stage === 'in_review');
  let b = 0;
  for (const a of workers) {
    if (b >= busy.length || r() < 0.45) continue;
    const t = busy[b++]!;
    a.state = 'working';
    a.currentTicketId = t.id;
    t.activeAgentIds = [a.id];
    if (t.stage === 'in_progress') t.assigneeAgentId = a.id;
  }
  if (workers.length > 6) {
    workers[workers.length - 1]!.state = 'paused';
    workers[workers.length - 2]!.state = 'error';
  }

  const w: World = {
    summary: { id: def.id, key: def.key, name: def.name, agentCount: agents.length, workingCount: 0, openTicketCount: 0 },
    agents, projects, tickets, hops, nextNumber: 100 + def.tickets, listeners: new Set(),
  };
  recount(w);
  return w;
}

/** Lets the demo operations API (src/app/ops/demoOps.ts) act on the same in-memory world the scene is watching. */
export interface MockBridge {
  worlds: World[];
  emit(w: World, e: LiveEvent): void;
  hop(w: World, t: Ticket, h: Omit<Hop, 'at'>): void;
  touchTicket(w: World, t: Ticket): void;
  recount(w: World): void;
}
export let mockBridge: MockBridge | null = null;

const isOpen = (s: Stage) => s !== 'done' && s !== 'cancelled';

function recount(w: World) {
  w.summary.workingCount = w.agents.filter((a) => a.state === 'working').length;
  w.summary.openTicketCount = w.tickets.filter((t) => isOpen(t.stage)).length;
  for (const p of w.projects) p.openTicketCount = w.tickets.filter((t) => t.projectId === p.id && isOpen(t.stage)).length;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export function createMockSource(seed: number, frozen: boolean): DataSource {
  const worlds: World[] = [
    buildWorld(seed + 1, {
      id: 'c-north', key: 'NPL', name: 'North Pole Labs', agents: 9, tickets: 46,
      projects: [['Infrastructure', 'cottage'], ['Automations', 'treehouse']],
      leads: [['Ada', 'CEO'], ['Basil', 'CTO'], ['Clover', 'TechLead']],
    }),
    buildWorld(seed + 2, {
      id: 'c-acme', key: 'ACME', name: 'Acme Robotics', agents: 40, tickets: 300,
      projects: [['Customer Portal', 'workshop'], ['Billing', 'treehouse'], ['Mobile App', 'cottage'], ['Platform', 'cottage']],
      leads: [['Aurora', 'CEO'], ['Bramble', 'CTO'], ['Cypress', 'TechLead'], ['Dune', 'TechLead'], ['Ember', 'PM']],
    }),
    buildWorld(seed + 3, {
      id: 'c-glade', key: 'GLD', name: 'Glade Studio', agents: 7, tickets: 28,
      projects: [['Operations', 'treehouse'], ['Website', 'workshop']],
      leads: [['Sol', 'CEO'], ['Tamsin', 'TechLead']],
    }),
  ];
  const r = rng(seed * 31 + 5);
  const pick = <T,>(arr: readonly T[]): T | undefined => (arr.length ? arr[Math.floor(r() * arr.length)] : undefined);

  const emit = (w: World, e: LiveEvent) => {
    const copy = clone(e);
    w.listeners.forEach((l) => l(copy));
  };
  const hop = (w: World, t: Ticket, h: Omit<Hop, 'at'>) => {
    const full: Hop = { ...h, at: new Date().toISOString() };
    const list = w.hops.get(t.key) ?? [];
    list.push(full);
    w.hops.set(t.key, list);
    emit(w, { type: 'hop', ticketKey: t.key, hop: full });
  };
  const touchTicket = (w: World, t: Ticket) => {
    t.updatedAt = new Date().toISOString();
    emit(w, { type: 'ticket', ticket: t });
  };

  function tick(w: World) {
    const idle = w.agents.filter((a) => a.state === 'idle');
    const working = w.agents.filter((a) => a.state === 'working');
    const ratio = working.length / Math.max(1, w.agents.length);
    const x = r();

    if (x < 0.07) {
      // Board unblocks a ticket or files a new one.
      const blocked = pick(w.tickets.filter((t) => t.stage === 'blocked'));
      if (blocked && r() < 0.6) {
        blocked.stage = 'todo';
        hop(w, blocked, { kind: 'stage', agentId: null, actorName: 'Board', stage: 'todo', note: 'Unblocked by the board' });
        touchTicket(w, blocked);
      } else {
        const project = r() < 0.92 ? pick(w.projects) ?? null : null;
        const theme = project ? project.theme : 'none';
        const t: Ticket = {
          id: `${w.summary.id}-t${w.nextNumber}`, key: `${w.summary.key}-${w.nextNumber}`,
          title: `${pick(VERBS)} ${pick(SUBJECTS[theme]!)}`, stage: 'todo', projectId: project ? project.id : null, parentKey: null,
          assigneeAgentId: null, activeAgentIds: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        };
        w.nextNumber++;
        w.tickets.push(t);
        emit(w, { type: 'ticket', ticket: t });
        hop(w, t, { kind: 'created', agentId: null, actorName: 'Board', stage: 'todo', note: 'Ticket created' });
      }
    } else if ((x < 0.55 && ratio < 0.62) || working.length === 0) {
      // An idle agent picks up work: review first, then todo, then backlog.
      const a = pick(idle);
      if (!a) return;
      const free = (s: Stage) => w.tickets.filter((t) => t.stage === s && t.activeAgentIds.length === 0);
      const isQa = /qa|lead|cto/i.test(a.role);
      const t = (isQa || r() < 0.2 ? pick(free('in_review')) : undefined) ?? pick(free('todo')) ?? pick(free('backlog'));
      if (!t) return;
      a.state = 'working';
      a.currentTicketId = t.id;
      t.activeAgentIds = [a.id];
      if (t.stage !== 'in_review') {
        if (t.assigneeAgentId !== a.id) {
          t.assigneeAgentId = a.id;
          hop(w, t, { kind: 'assigned', agentId: a.id, actorName: a.name, stage: null, note: `Assigned to ${a.name}`, toAgentId: a.id, toName: a.name });
        }
        t.stage = 'in_progress';
        hop(w, t, { kind: 'run_started', agentId: a.id, actorName: a.name, stage: 'in_progress', note: 'Starts working' });
      } else {
        hop(w, t, { kind: 'run_started', agentId: a.id, actorName: a.name, stage: 'in_review', note: 'Starts the review' });
      }
      emit(w, { type: 'agent', agent: a });
      touchTicket(w, t);
    } else {
      // A working agent finishes its run.
      const a = pick(working);
      if (!a) return;
      const t = w.tickets.find((k) => k.id === a.currentTicketId);
      a.state = 'idle';
      a.currentTicketId = null;
      emit(w, { type: 'agent', agent: a });
      if (!t) return;
      t.activeAgentIds = t.activeAgentIds.filter((id) => id !== a.id);
      const y = r();
      let next: Stage;
      if (t.stage === 'in_review') next = y < 0.72 ? 'done' : 'in_progress';
      else next = y < 0.66 ? 'in_review' : y < 0.78 ? 'blocked' : y < 0.9 ? 'done' : y < 0.94 ? 'cancelled' : 'in_progress';
      const notes: Partial<Record<Stage, string>> = { in_progress: t.stage === 'in_review' ? 'Changes requested in review' : 'Partial progress, continuing' };
      t.stage = next;
      hop(w, t, { kind: 'run_finished', agentId: a.id, actorName: a.name, stage: next, note: notes[next] ?? STAGE_NOTE[next] });
      touchTicket(w, t);
    }
    recount(w);
  }

  mockBridge = { worlds, emit, hop, touchTicket, recount };

  if (!frozen) {
    // Busy company ticks faster; unobserved companies still evolve so the overview counters move.
    const schedule = (w: World, base: number) => {
      const loop = () => {
        if (typeof document === 'undefined' || !document.hidden) tick(w);
        setTimeout(loop, base * (0.6 + r() * 0.8));
      };
      setTimeout(loop, base);
    };
    worlds.forEach((w) => schedule(w, w.agents.length > 20 ? 1300 : 3200));
  }

  /** Root ancestor first, then every descendant depth-first — same shape the real server returns. */
  const family = (w: World, t: Ticket): FamilyNode[] => {
    const byKey = new Map(w.tickets.map((k) => [k.key, k]));
    let root = t;
    for (let guard = 0; guard < 20 && root.parentKey && byKey.has(root.parentKey); guard++) root = byKey.get(root.parentKey)!;
    const out: FamilyNode[] = [];
    const walk = (node: Ticket, depth: number) => {
      const runs = (w.hops.get(node.key) ?? []).filter((h) => h.agentId && (h.kind === 'run_started' || h.kind === 'run_finished'));
      const agentIds: string[] = [];
      for (const h of runs) if (!agentIds.includes(h.agentId!)) agentIds.push(h.agentId!);
      out.push({ ticket: node, depth, agentIds, firstRunAt: runs[0]?.at ?? null, lastRunAt: runs[runs.length - 1]?.at ?? null });
      if (depth < 6) for (const c of w.tickets) if (c.parentKey === node.key) walk(c, depth + 1);
    };
    walk(root, 0);
    return out;
  };

  const find = (idOrKey: string) => worlds.find((w) => w.summary.id === idOrKey || w.summary.key === idOrKey);
  const snapshot = (w: World): CompanySnapshot =>
    clone({ company: w.summary, agents: w.agents, projects: w.projects, tickets: w.tickets, generatedAt: new Date().toISOString() });
  const delay = <T,>(v: T) => new Promise<T>((res) => setTimeout(() => res(v), 60));

  return {
    kind: 'demo',
    listCompanies: () => delay(clone(worlds.map((w) => w.summary))),
    getSnapshot(id) {
      const w = find(id);
      return w ? delay(snapshot(w)) : Promise.reject(new Error('Company not found'));
    },
    subscribe(id, onEvent, onStatus: (s: LinkStatus) => void) {
      const w = find(id);
      if (!w) {
        onStatus('offline');
        return () => {};
      }
      w.listeners.add(onEvent);
      const t = setTimeout(() => {
        onStatus('live');
        onEvent({ type: 'snapshot', snapshot: snapshot(w) });
      }, 30);
      return () => {
        clearTimeout(t);
        w.listeners.delete(onEvent);
      };
    },
    getJourney(key) {
      for (const w of worlds) {
        const t = w.tickets.find((k) => k.key === key);
        if (t) return delay<TicketJourney>(clone({ ticket: t, hops: w.hops.get(key) ?? [], family: family(w, t) }));
      }
      // A parent closed long ago: not in the snapshot, but its journey (and family) can still be read.
      const old = /^([A-Z]+)-56$/.exec(key);
      const ow = old && worlds.find((w) => w.summary.key === old[1]);
      if (ow) {
        const parent: Ticket = { id: `old-${key}`, key, title: 'Initial migration (closed last month)', stage: 'done', projectId: ow.projects[0]?.id ?? null, parentKey: null, assigneeAgentId: null, activeAgentIds: [], createdAt: new Date(Date.now() - 40 * 86_400_000).toISOString(), updatedAt: new Date(Date.now() - 30 * 86_400_000).toISOString() };
        const node = (ticket: Ticket, depth: number): FamilyNode => ({ ticket, depth, agentIds: [], firstRunAt: null, lastRunAt: null });
        return delay<TicketJourney>(clone({ ticket: parent, hops: [], family: [node(parent, 0), ...ow.tickets.filter((t) => t.parentKey === key).map((t) => node(t, 1))] }));
      }
      return Promise.reject(new Error('Ticket not found'));
    },
  };
}
