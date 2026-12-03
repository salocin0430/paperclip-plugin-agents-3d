// "Walkie-talkie": after the owner (or Luna for him) comments on a ticket, the app watches that ticket for the
// agent's reply and tells him — at a natural gap in a conversation, or with a toast + earcon when Luna is not
// in a conversation (and then at the start of the next one). Detection runs in the browser with the owner's
// session, never through the brain: a live `issue.comment_added` activity for a watched ticket (Paperclip's
// company WebSocket, see ops/api.ts) triggers a re-fetch of its comments; watched tickets are also polled
// every ~30 s while the tab is visible (covers other companies and a dropped live channel).
// Agent text is untrusted: it is only flattened to plain speech and read back, never sent as an instruction.
import { create } from 'zustand';
import { getOps } from '../ops/api';
import { onOpsEvent, useOps } from '../ops/state';
import type { OpsComment } from '../ops/types';
import { useStore } from '../state/store';
import { params, safeStorage } from '../util/env';
import { earcon } from './earcons';

export interface Reply { commentId: string; agentId: string; who: string; body: string; at: string }
export interface Watch {
  issueId: string;
  key: string;
  /** Assignee when the watch was set (the one expected to answer); any agent's comment counts. */
  agentId: string | null;
  who: string | null;
  /** Server time of the owner's comment (or of the newest comment when set by voice): replies are newer. */
  since: string;
  added: number;
  reply: Reply | null;
  /** The reply arrived while no conversation was open: "Mientras no estabas…". */
  away: boolean;
  announced: number | null;
  /** "después": not before this time. */
  later: number | null;
}

const KEY = 'agents3d.voice.watch';
const TTL = 48 * 3600_000;
const POLL = Number(params.get('watchPollMs')) || 30_000;

function load(): Watch[] {
  try {
    const raw = JSON.parse(safeStorage.get(KEY) ?? '[]') as Watch[];
    return Array.isArray(raw) ? raw.filter((w) => w && typeof w.issueId === 'string' && typeof w.key === 'string' && Date.now() - w.added < TTL) : [];
  } catch {
    return [];
  }
}

export const useWatch = create<{ list: Watch[] }>(() => ({ list: load() }));
const save = (list: Watch[]) => {
  useWatch.setState({ list });
  try { safeStorage.set(KEY, JSON.stringify(list)); } catch { /* memory only */ }
};
const patch = (issueId: string, p: Partial<Watch>) => save(useWatch.getState().list.map((w) => (w.issueId === issueId ? { ...w, ...p } : w)));
export const watchOf = (issueId: string): Watch | undefined => useWatch.getState().list.find((w) => w.issueId === issueId);
export const watchByKey = (key: string): Watch | undefined => useWatch.getState().list.find((w) => w.key === key.toUpperCase());

/* ───────────── names ───────────── */

const names = new Map<string, string>();
function nameNow(agentId: string | null | undefined): string | null {
  if (!agentId) return null;
  return useStore.getState().data?.agentById.get(agentId)?.name ?? names.get(agentId) ?? null;
}
async function nameOf(agentId: string): Promise<string> {
  const n = nameNow(agentId);
  if (n) return n;
  try {
    const a = await (await getOps()).agent(agentId);
    names.set(agentId, a.name);
    return a.name;
  } catch {
    return 'Un agente';
  }
}

/* ───────────── plain speech ───────────── */

/** Agent markdown → something that can be said: no code, paths, links, tables or markup read aloud. */
export function speakable(body: string): string {
  return body
    .replace(/```[\s\S]*?(```|$)/g, ' (incluye un bloque de código) ')
    .replace(/`([^`\n]{1,40})`/g, (_, x: string) => (/[\/\\.:=(){}<>]/.test(x) ? ' ' : x))
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' un enlace ')
    .replace(/(?:^|[\s(])(?:~?\/[\w.@-]|\.{1,2}\/|[\w.@-]+\/[\w.@-]+\/|[\w-]+\/[\w.-]+\.\w{1,5}\b)[\w.@\/-]*/g, ' una ruta ')
    .replace(/^\s{0,3}#{1,6}\s*(.*?)\s*$/gm, (_, h: string) => (h && !/[.!?:]$/.test(h) ? `${h}.` : h))
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\|/g, ', ')
    .replace(/^[\s,:-]+$/gm, '')
    .replace(/[*_~#>]/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/(una ruta\s*){2,}/g, 'unas rutas ')
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Sentences; a ? or . inside «…» or before a closing quote does not end one. */
const sentences = (text: string): string[] => text.match(/[\s\S]+?(?:[.!?…]+(?=\s|$)|$)/g)?.filter((x) => x.trim()) ?? [text];

/** First one or two sentences, short enough to say in an announcement. */
export function firstSentences(text: string, n = 2, max = 260): string {
  const parts = sentences(text);
  let out = '';
  for (const p of parts.slice(0, n)) {
    if ((out + p).length > max && out) break;
    out += p;
  }
  out = out.trim();
  return out.length > max ? `${out.slice(0, max).replace(/\s+\S*$/, '')}…` : out;
}

/** Pieces of at most ~460 characters, cut at sentence ends: the relay speaks one `say` of up to 500. */
export function chunks(text: string, size = 460): string[] {
  const parts = sentences(text);
  const out: string[] = [];
  let cur = '';
  for (const p of parts) {
    if ((cur + p).length > size && cur) { out.push(cur.trim()); cur = ''; }
    cur += p;
    while (cur.length > size) { out.push(cur.slice(0, size)); cur = cur.slice(size); }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/* ───────────── registering ───────────── */

let lastKey: string | null = null;
/** The ticket last talked about here ("esa", "de esa"). */
export const lastWatchKey = (): string | null => lastKey;

/** Watch a ticket for an agent's reply newer than `since` (server time). Re-arms an existing watch. */
export function watchTicket(o: { issueId: string; key: string; agentId?: string | null; since?: string | null }): Watch {
  const t = useStore.getState().data?.ticketById.get(o.issueId);
  const agentId = o.agentId ?? t?.assigneeAgentId ?? null;
  const w: Watch = { issueId: o.issueId, key: o.key.toUpperCase(), agentId, who: nameNow(agentId), since: o.since || new Date().toISOString(), added: Date.now(), reply: null, away: false, announced: null, later: null };
  save([...useWatch.getState().list.filter((x) => x.issueId !== o.issueId), w]);
  lastKey = w.key;
  if (agentId && !w.who) void nameOf(agentId).then((n) => watchOf(o.issueId) && patch(o.issueId, { who: n }));
  ensureRunning();
  return w;
}

/** After a comment the owner posted (voice card or panel composer). */
export function watchAfterComment(issueId: string, saved: Pick<OpsComment, 'createdAt'> | null, key?: string | null, agentId?: string | null): Watch | null {
  const k = key ?? useStore.getState().data?.ticketById.get(issueId)?.key ?? null;
  if (!k) return null;
  return watchTicket({ issueId, key: k, agentId, since: saved?.createdAt || new Date().toISOString() });
}

/** Watch by voice ("avísame cuando responda"): replies newer than the newest comment already there. */
export async function watchFromNow(issueId: string, key: string, agentId?: string | null): Promise<Watch> {
  let since = new Date().toISOString();
  try {
    const list = await (await getOps()).comments(issueId);
    const newest = list.map((c) => c.createdAt).filter(Boolean).sort().pop();
    if (newest) since = newest;
  } catch { /* browser time */ }
  return watchTicket({ issueId, key, agentId, since });
}

export function unwatch(issueId: string): boolean {
  const had = !!watchOf(issueId);
  save(useWatch.getState().list.filter((w) => w.issueId !== issueId));
  return had;
}
/** Heard and dealt with: no longer watched (a new comment re-arms it). */
export const ackReply = (issueId: string): void => { unwatch(issueId); };
export const markAnnounced = (issueId: string): void => { const w = watchOf(issueId); if (w) { lastKey = w.key; patch(issueId, { announced: Date.now(), later: null }); } };
export const deferReply = (issueId: string, ms: number): void => patch(issueId, { announced: null, later: Date.now() + ms });

/** Replies not yet announced (and not deferred into the future), oldest first. */
export function nextReply(): Watch | undefined {
  const now = Date.now();
  return useWatch.getState().list.filter((w) => w.reply && !w.announced && (!w.later || w.later <= now)).sort((a, b) => (a.reply!.at < b.reply!.at ? -1 : 1))[0];
}
/** Replies the owner has not dealt with yet (for "qué me espera"). */
export const unheardReplies = (): Watch[] => useWatch.getState().list.filter((w) => w.reply);

/* ───────────── detection ───────────── */

/** Set by the announcer: true while a hands-free conversation can speak. */
let liveFn: () => boolean = () => false;
let onNew: ((w: Watch) => void) | null = null;
export function bindAnnouncer(live: () => boolean, cb: ((w: Watch) => void) | null): void {
  liveFn = cb ? live : () => false;
  onNew = cb;
}

const inflight = new Map<string, ReturnType<typeof setTimeout>>();
/** Re-fetch one watched ticket's comments (debounced): the newest agent comment after `since` is the reply. */
const again = new Set<string>();
export function checkTicket(issueId: string, delay = 500): void {
  if (!watchOf(issueId)) return;
  // A fetch already under way may have started before this comment existed: check once more after it.
  if (inflight.has(issueId)) { again.add(issueId); return; }
  inflight.set(issueId, setTimeout(() => {
    void fetchReply(issueId).finally(() => {
      inflight.delete(issueId);
      if (again.delete(issueId)) checkTicket(issueId, 300);
    });
  }, delay));
}

async function fetchReply(issueId: string): Promise<void> {
  const w = watchOf(issueId);
  if (!w || useOps.getState().auth !== 'in') return;
  let list: OpsComment[];
  try {
    list = await (await getOps()).comments(issueId);
  } catch {
    return;
  }
  const since = Date.parse(w.since) || 0;
  // Written by an agent (not the owner/board, not system events), after the watch time.
  const fromAgents = list.filter((c) => c.authorType === 'agent' && !!c.authorAgentId && (Date.parse(c.createdAt) || 0) > since && c.body.trim());
  const c = fromAgents[fromAgents.length - 1];
  const now = watchOf(issueId);
  if (!c || !now || now.reply?.commentId === c.id) return;
  const who = await nameOf(c.authorAgentId!);
  const away = !liveFn();
  patch(issueId, { reply: { commentId: c.id, agentId: c.authorAgentId!, who, body: c.body.slice(0, 20_000), at: c.createdAt }, announced: null, later: null, away });
  const fresh = watchOf(issueId)!;
  if (away) {
    // Luna is not in a conversation: a visible note + the cue now; she tells him when the next one starts.
    earcon('reply');
    useOps.getState().notify(`💬 ${who} respondió en ${fresh.key}`, false, { label: 'Ver', run: () => { openReply(fresh); } }, 15_000);
  }
  onNew?.(fresh);
}

/** Opens the ticket and brings the reply into view. */
export function openReply(w: Watch): void {
  lastKey = w.key;
  useStore.getState().selectTicket(w.key);
  const id = w.reply?.commentId;
  if (!id) return;
  let n = 0;
  const find = () => {
    const el = document.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(id)}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.style.outline = '2px solid #f5c542';
      setTimeout(() => { el.style.outline = ''; }, 4000);
    } else if (n++ < 25) setTimeout(find, 200);
  };
  setTimeout(find, 300);
}

let running = false;
let pollTimer: ReturnType<typeof setInterval> | undefined;
function ensureRunning(): void {
  if (running) return;
  running = true;
  // Live: a comment activity on a watched ticket (Paperclip logs `issue.comment_added`, entity = the issue).
  onOpsEvent((e) => {
    if (!e.issueId || !watchOf(e.issueId)) return;
    if (e.kind === 'issue' && (!e.action || /comment/.test(e.action))) checkTicket(e.issueId);
    else if (e.kind === 'run') checkTicket(e.issueId, 2500);
  });
  // Fallback: poll only the watched tickets still waiting, while the app is visible.
  pollTimer = setInterval(() => {
    const list = useWatch.getState().list;
    const keep = list.filter((w) => Date.now() - w.added < TTL);
    if (keep.length !== list.length) save(keep);
    if (document.hidden) return;
    for (const w of keep) if (!w.reply) checkTicket(w.issueId, 0);
  }, POLL);
  for (const w of useWatch.getState().list) if (!w.reply) checkTicket(w.issueId, 1500);
}

/** Started once the owner is signed in (ops/state.ts), so it runs with Luna closed too. */
export function startWatch(): void {
  if (useWatch.getState().list.length) ensureRunning();
}

// Debug / test hook (no secrets).
(window as unknown as Record<string, unknown>).__agents3dWatch = { list: () => useWatch.getState().list, check: (id: string) => checkTicket(id, 0), after: watchAfterComment, stop: () => clearInterval(pollTimer) };
