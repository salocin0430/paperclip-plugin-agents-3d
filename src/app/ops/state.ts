// Small always-loaded state for the operations layer: session, badges, the overlay that is open, and a
// live-event bus. The heavy panels (markdown, transcript) live in a lazy chunk and subscribe to this.
import { create } from 'zustand';
import { host } from '../host';
import { flags, servicesEnabled } from '../util/env';
import { getOps } from './api';
import { rt } from '../scene/runtime';
import type { OpsBadges, OpsLiveEvent, OpsPending, OpsSession } from './types';

export type Overlay =
  | { kind: 'inbox' }
  | { kind: 'run'; runId: string; issueKey?: string | null }
  | { kind: 'new'; agentId?: string | null; parentKey?: string | null; projectId?: string | null };

interface OpsState {
  /** unknown = still probing; out = no Paperclip session (read-only 3D keeps working). */
  auth: 'unknown' | 'in' | 'out';
  session: OpsSession | null;
  connected: boolean;
  badges: OpsBadges | null;
  /** Questions and confirmations from agents waiting on the board, company-wide. */
  pending: OpsPending[];
  /** Open tickets assigned to the board user. */
  mine: number;
  overlay: Overlay | null;
  toast: { id: number; text: string; error: boolean; action?: { label: string; run: () => void } } | null;
  open(o: Overlay | null): void;
  notify(text: string, error?: boolean, action?: { label: string; run: () => void }, ms?: number): void;
}

let toastSeq = 0;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

export const useOps = create<OpsState>((set) => ({
  auth: 'unknown',
  session: null,
  connected: false,
  badges: null,
  pending: [],
  mine: 0,
  overlay: null,
  toast: null,
  open: (overlay) => set({ overlay }),
  notify(text, error = false, action, ms) {
    const id = ++toastSeq;
    set({ toast: { id, text, error, action } });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => set((s) => (s.toast?.id === id ? { toast: null } : s)), ms ?? (error ? 9000 : 6000));
  },
}));

/** True when actions may be offered: signed in and not opened with ?readonly=1. */
export const canWrite = (s: OpsState): boolean => s.auth === 'in' && !flags.readonly && host.canWrite;

const listeners = new Set<(e: OpsLiveEvent) => void>();
export function onOpsEvent(cb: (e: OpsLiveEvent) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

let companyId: string | null = null;
let stopLive: (() => void) | null = null;
let badgeTimer: ReturnType<typeof setTimeout> | undefined;
let started = false;

async function probe(): Promise<void> {
  try {
    const api = await getOps();
    const session = await api.session();
    const was = useOps.getState().auth;
    useOps.setState({ auth: session ? 'in' : 'out', session });
    if (session && was !== 'in') {
      connect();
      // Ticket replies the owner asked to hear about (Luna's watch list), even with Luna closed.
      if (servicesEnabled()) void import('../voice/watch').then((m) => m.startWatch()).catch(() => {});
    }
  } catch {
    // Passthrough unreachable (e.g. dist served without the nginx proxy): treat as logged out.
    useOps.setState({ auth: 'out', session: null });
  }
}

function refreshBadges(delay = 1500, force = false): void {
  // Throttle, not debounce: a steady stream of events must not postpone the refresh forever.
  if (badgeTimer !== undefined && !force) return;
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(async () => {
    badgeTimer = undefined;
    if (!companyId || useOps.getState().auth !== 'in' || document.hidden) return;
    try {
      const api = await getOps();
      const id = companyId;
      const [badges, pending, mine] = await Promise.all([
        api.badges(id),
        api.pending(id).catch(() => [] as OpsPending[]),
        api.inbox(id).then((l) => l.length).catch(() => 0),
      ]);
      if (id !== companyId) return;
      useOps.setState({ badges, pending, mine });
      // The scene marks tickets and agents that are waiting on an answer from the owner.
      rt.waitingTickets = new Map(pending.map((p) => [p.issueId, p.issueKey]));
      rt.waitingAgents = new Set(pending.map((p) => p.createdByAgentId).filter((x): x is string => !!x));
      rt.invalidate();
    } catch {
      /* badges are a nicety */
    }
  }, delay);
}

function connect(): void {
  stopLive?.();
  stopLive = null;
  useOps.setState({ connected: false, badges: null, pending: [], mine: 0 });
  rt.waitingTickets = new Map();
  rt.waitingAgents = new Set();
  const id = companyId;
  if (!id || useOps.getState().auth !== 'in') return;
  refreshBadges(0, true);
  void getOps().then((api) => {
    if (companyId !== id) return;
    stopLive = api.live(
      id,
      (e) => {
        listeners.forEach((l) => l(e));
        if (e.kind === 'issue' || e.kind === 'approval' || e.kind === 'other') refreshBadges(2500);
      },
      (connected) => useOps.setState({ connected }),
    );
  });
}

/** Called whenever the company being viewed changes (null = the valley overview). */
export function setOpsCompany(id: string | null): void {
  if (!started) {
    started = true;
    void probe();
    // Signing in happens in another tab (Paperclip's own UI): re-probe when this tab is shown again.
    const again = () => {
      if (!document.hidden && useOps.getState().auth !== 'in') void probe();
      else if (!document.hidden) refreshBadges(500, true);
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
  }
  if (id === companyId) return;
  companyId = id;
  useOps.setState({ overlay: null });
  connect();
}

export function recheckSession(): void {
  void probe();
}
