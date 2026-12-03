import { create } from 'zustand';
import type { Agent, CompanySummary, Hop, LiveEvent, Project, Ticket, TicketJourney } from '../types';
import { getDataSource, sourceConfig, type LinkStatus } from '../data/source';
import { initialQuality, safeStorage, type Quality } from '../util/env';

export interface TickerItem {
  id: number;
  ticketKey: string;
  hop: Hop;
}

export interface CompanyData {
  company: CompanySummary;
  agents: Agent[];
  projects: Project[];
  tickets: Ticket[];
  agentById: Map<string, Agent>;
  ticketById: Map<string, Ticket>;
  ticketByKey: Map<string, Ticket>;
}

interface State {
  booted: boolean;
  error: string | null;
  sourceKind: 'demo' | 'real';
  companies: CompanySummary[];
  /** Company the camera is inside of (level 2+). null = the forest valley (overview). */
  companyId: string | null;
  data: CompanyData | null;
  link: LinkStatus;
  projectId: string | null;
  ticketKey: string | null;
  agentId: string | null;
  journey: TicketJourney | null;
  journeyState: 'idle' | 'loading' | 'error';
  ticker: TickerItem[];
  quality: Quality;
  embed: boolean;
  legendOpen: boolean;

  boot(opts?: { companyId?: string | null }): Promise<void>;
  /** Stops timers and live updates (the page unmounted). */
  teardown(): void;
  /** Retry after an error: reload the company list and the current company. */
  refresh(): Promise<void>;
  enterCompany(idOrKey: string, then?: { project?: string | null; ticket?: string | null; agent?: string | null }, initial?: boolean): void;
  exitCompany(): void;
  selectProject(id: string | null): void;
  selectTicket(key: string | null): void;
  selectAgent(id: string | null): void;
  clearSelection(): void;
  setQuality(q: Quality): void;
  toggleLegend(): void;
}

let unsubscribe: (() => void) | null = null;
let session = 0;
let tickerSeq = 0;
let pending: LiveEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let companiesTimer: ReturnType<typeof setInterval> | undefined;

/** Host integration: lets the plugin page move the host to another company instead of switching in place. */
export const storeHooks = {
  navigateCompany: null as null | ((c: CompanySummary) => boolean),
};

function index(company: CompanySummary, agents: Agent[], projects: Project[], tickets: Ticket[]): CompanyData {
  return {
    company,
    agents,
    projects,
    tickets,
    agentById: new Map(agents.map((a) => [a.id, a])),
    ticketById: new Map(tickets.map((t) => [t.id, t])),
    ticketByKey: new Map(tickets.map((t) => [t.key, t])),
  };
}

const isOpen = (t: Ticket) => t.stage !== 'done' && t.stage !== 'cancelled';

export const useStore = create<State>((set, get) => {
  /** Events are applied in small batches so a burst from the server causes one layout pass, not hundreds. */
  const flush = () => {
    flushTimer = undefined;
    const events = pending;
    pending = [];
    const st = get();
    let data = st.data;
    let agents: Map<string, Agent> | null = null;
    let tickets: Map<string, Ticket> | null = null;
    let ticker = st.ticker;
    let journey = st.journey;

    for (const e of events) {
      if (e.type === 'snapshot') {
        const s = e.snapshot;
        data = index(s.company, s.agents, s.projects, s.tickets);
        agents = null;
        tickets = null;
      } else if (e.type === 'agent' && data) {
        agents ??= new Map(data.agentById);
        agents.set(e.agent.id, e.agent);
      } else if (e.type === 'ticket' && data) {
        tickets ??= new Map(data.ticketById);
        tickets.set(e.ticket.id, e.ticket);
        if (journey && journey.ticket.key === e.ticket.key) journey = { ...journey, ticket: e.ticket };
      } else if (e.type === 'hop') {
        ticker = [{ id: ++tickerSeq, ticketKey: e.ticketKey, hop: e.hop }, ...ticker].slice(0, 40);
        if (journey && journey.ticket.key === e.ticketKey && !journey.hops.some((h) => h.at === e.hop.at && h.kind === e.hop.kind)) {
          journey = { ...journey, hops: [...journey.hops, e.hop] };
        }
      }
    }
    if (data && (agents || tickets)) {
      const a = agents ? [...agents.values()] : data.agents;
      const t = tickets ? [...tickets.values()] : data.tickets;
      const company: CompanySummary = {
        ...data.company,
        agentCount: a.length,
        workingCount: a.filter((x) => x.state === 'working').length,
        openTicketCount: t.filter(isOpen).length,
      };
      const projects = tickets
        ? data.projects.map((p) => ({ ...p, openTicketCount: t.filter((k) => k.projectId === p.id && isOpen(k)).length }))
        : data.projects;
      data = index(company, a, projects, t);
    }
    const patch: Partial<State> = {};
    if (data !== st.data) {
      patch.data = data;
      if (data) patch.companies = st.companies.map((c) => (c.id === data!.company.id ? data!.company : c));
    }
    if (ticker !== st.ticker) patch.ticker = ticker;
    if (journey !== st.journey) patch.journey = journey;
    set(patch);
  };

  const push = (e: LiveEvent) => {
    pending.push(e);
    if (e.type === 'snapshot') {
      clearTimeout(flushTimer);
      flush();
    } else if (!flushTimer) flushTimer = setTimeout(flush, 220);
  };

  const refreshCompanies = async () => {
    try {
      const src = await getDataSource();
      const list = await src.listCompanies();
      const cur = get().data?.company;
      set({ companies: list.map((c) => (cur && c.id === cur.id ? cur : c)), error: null });
      if (!list.length) set({ error: 'error.noCompanies' });
    } catch (err) {
      const login = err instanceof Error && /HTTP 401|HTTP 403/.test(err.message);
      if (login) set({ companies: [], data: null, error: 'error.signIn' });
      else if (!get().companies.length) set({ error: 'error.connect' });
    }
  };

  const loadJourney = async (key: string) => {
    set({ journeyState: 'loading' });
    try {
      const src = await getDataSource();
      const j = await src.getJourney(key, get().companyId ?? undefined);
      if (get().ticketKey === key) set({ journey: j, journeyState: 'idle' });
    } catch {
      if (get().ticketKey === key) set({ journeyState: 'error' });
    }
  };

  return {
    booted: false,
    error: null,
    sourceKind: sourceConfig().demo ? 'demo' : 'real',
    companies: [],
    companyId: null,
    data: null,
    link: 'connecting',
    projectId: null,
    ticketKey: null,
    agentId: null,
    journey: null,
    journeyState: 'idle',
    ticker: [],
    quality: initialQuality(),
    embed: false,
    legendOpen: false,

    async boot(opts) {
      if (get().booted) return;
      set({ booted: true, sourceKind: sourceConfig().demo ? 'demo' : 'real' });
      await refreshCompanies();
      clearInterval(companiesTimer);
      companiesTimer = setInterval(() => {
        // The valley's counters are decoration: refresh them slowly, and only while the valley is shown.
        if (!document.hidden && !get().companyId) void refreshCompanies();
      }, 60_000);

      // Deep link inside the plugin page: ?ticket=ACME-874 / ?agent=<id> / ?project=<id>.
      const q = new URLSearchParams(window.location.search);
      const ticket = q.get('ticket');
      let company = opts?.companyId ?? null;
      if (!company && ticket && ticket.includes('-')) company = ticket.slice(0, ticket.lastIndexOf('-'));
      if (!company && get().companies.length === 1) company = get().companies[0]!.id;
      if (company) get().enterCompany(company, { project: q.get('project'), ticket, agent: q.get('agent') }, true);
    },

    async refresh() {
      set({ error: null });
      await refreshCompanies();
      const id = get().companyId;
      if (id) {
        set({ companyId: null });
        get().enterCompany(id, undefined, true);
      }
    },

    teardown() {
      session++;
      unsubscribe?.();
      unsubscribe = null;
      pending = [];
      clearTimeout(flushTimer);
      flushTimer = undefined;
      clearInterval(companiesTimer);
      set({ booted: false, companyId: null, data: null, projectId: null, ticketKey: null, agentId: null, journey: null, ticker: [], error: null, companies: [] });
    },

    enterCompany(idOrKey, then, initial) {
      const q = idOrKey.toLowerCase();
      const c = get().companies.find((x) => x.id === idOrKey || x.key.toLowerCase() === q || x.name.toLowerCase() === q);
      if (!c) return;
      if (!initial && storeHooks.navigateCompany?.(c)) return;
      if (get().companyId === c.id) {
        if (then?.ticket) get().selectTicket(then.ticket);
        return;
      }
      const my = ++session;
      unsubscribe?.();
      unsubscribe = null;
      pending = [];
      set({ companyId: c.id, data: null, link: 'connecting', projectId: null, ticketKey: null, agentId: null, journey: null, ticker: [] });

      let applied = false;
      const applyThen = () => {
        if (applied || my !== session) return;
        const d = get().data;
        if (!d) return;
        applied = true;
        if (then?.project) {
          const pq = then.project.toLowerCase();
          const p = d.projects.find((x) => x.id === then.project || x.name.toLowerCase() === pq);
          if (p) set({ projectId: p.id });
        }
        if (then?.ticket) get().selectTicket(then.ticket);
        else if (then?.agent) {
          const aq = then.agent.toLowerCase();
          const a = d.agents.find((x) => x.id === then.agent || x.name.toLowerCase() === aq);
          if (a) get().selectAgent(a.id);
        }
      };

      void getDataSource().then((src) => {
        if (my !== session) return;
        unsubscribe = src.subscribe(
          c.id,
          (e) => {
            if (my !== session) return;
            push(e);
            if (e.type === 'snapshot') applyThen();
          },
          (s) => my === session && set({ link: s }),
        );
        // The stream sends a snapshot on connect, but fetch one too so the scene appears even if SSE is slow or blocked.
        src
          .getSnapshot(c.id)
          .then((s) => {
            if (my !== session || get().data) return;
            push({ type: 'snapshot', snapshot: s });
            applyThen();
          })
          .catch(() => {
            if (my === session && !get().data) set({ error: 'error.company' });
          });
      });
    },

    exitCompany() {
      session++;
      unsubscribe?.();
      unsubscribe = null;
      pending = [];
      set({ companyId: null, data: null, projectId: null, ticketKey: null, agentId: null, journey: null, ticker: [], error: null });
      void refreshCompanies();
    },

    selectProject(id) {
      set({ projectId: id, ticketKey: null, agentId: null, journey: null, journeyState: 'idle' });
    },

    selectTicket(key) {
      if (!key) {
        set({ ticketKey: null, journey: null, journeyState: 'idle' });
        return;
      }
      const d = get().data;
      const known = d?.ticketByKey.get(key) ?? [...(d?.ticketByKey.values() ?? [])].find((t) => t.key.toLowerCase() === key.toLowerCase());
      const realKey = known?.key ?? key.toUpperCase();
      if (get().ticketKey === realKey && get().journey) return;
      set({
        ticketKey: realKey,
        agentId: null,
        journey: null,
        projectId: known ? known.projectId : get().projectId,
      });
      void loadJourney(realKey);
    },

    selectAgent(id) {
      set({ agentId: id, ticketKey: null, journey: null, journeyState: 'idle' });
    },

    clearSelection() {
      set({ ticketKey: null, agentId: null, journey: null, journeyState: 'idle' });
    },

    setQuality(q) {
      safeStorage.set('agents3d.quality', q);
      set({ quality: q });
    },

    toggleLegend() {
      set({ legendOpen: !get().legendOpen });
    },
  };
});

/**
 * Reflects the selection in the page URL (`?ticket=…`, `?agent=…`, `?project=…`) so a view can be shared.
 * Uses replaceState and keeps the host router's history state untouched. Returns a stop function.
 */
export function startUrlSync(): () => void {
  let prev = '';
  return useStore.subscribe((s) => {
    if (!s.booted || !s.companyId) return;
    const sig = `${s.projectId}|${s.ticketKey}|${s.agentId}`;
    if (sig === prev) return;
    prev = sig;
    try {
      const url = new URL(window.location.href);
      const p = url.searchParams;
      const setOrDel = (k: string, v: string | null | undefined) => (v ? p.set(k, v) : p.delete(k));
      setOrDel('ticket', s.ticketKey);
      setOrDel('agent', s.ticketKey ? null : s.agentId);
      setOrDel('project', s.ticketKey || s.agentId ? null : s.projectId);
      const next = url.pathname + (p.toString() ? `?${p.toString()}` : '') + url.hash;
      if (next !== window.location.pathname + window.location.search + window.location.hash) window.history.replaceState(window.history.state, '', next);
    } catch {
      /* sandboxed frame without history access */
    }
  });
}
