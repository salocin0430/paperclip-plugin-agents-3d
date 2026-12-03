// Ticket hierarchy. Almost all work fans out through child tickets, so every list in the app is a forest:
// main (root) tickets first, children nested under them. A parent that is not loaded is kept as a
// placeholder row — a child is never promoted to root just because its parent is missing.
import { create } from 'zustand';
import { useStore } from '../state/store';

const useStoreCompany = (): string | undefined => useStore.getState().companyId ?? undefined;
import { getDataSource } from '../data/source';
import type { Stage, Ticket } from '../types';
import { t } from '../i18n';

export interface Flat {
  id: string | null;
  key: string;
  title: string;
  stage: Stage | null;
  parentKey: string | null;
  assigneeAgentId: string | null;
  updatedAt: string;
  active: boolean;
}
export interface Summary { total: number; done: number; blocked: number; open: number; working: number; byStage: Partial<Record<Stage, number>>; latest: string }
export interface TNode extends Flat {
  children: TNode[];
  depth: number;
  /** Not part of the listed set: shown only as context for a descendant that is. */
  context: boolean;
  /** Parent known only by key (not in the snapshot and not fetched yet). */
  placeholder: boolean;
  /** Descendants (not counting the node itself). */
  sum: Summary;
}

export const flatOf = (t: Ticket): Flat => ({ id: t.id, key: t.key, title: t.title, stage: t.stage, parentKey: t.parentKey, assigneeAgentId: t.assigneeAgentId, updatedAt: t.updatedAt, active: t.activeAgentIds.length > 0 });
const CLOSED = (s: Stage | null) => s === 'done' || s === 'cancelled';

/** Tickets learnt outside the snapshot (closed parents, siblings), keyed by ticket key. */
export const useTreeExtra = create<{ extra: Map<string, Flat>; version: number }>(() => ({ extra: new Map(), version: 0 }));
const asked = new Set<string>();

/**
 * Completes a missing ancestor from its journey (its `family` carries the tree, including tickets
 * closed long ago). One request per unknown key, cached.
 */
export function completeFamily(key: string): void {
  if (asked.has(key) || asked.size > 400) return;
  asked.add(key);
  void getDataSource()
    .then((src) => src.getJourney(key, useStoreCompany()))
    .then((j) => {
      const extra = new Map(useTreeExtra.getState().extra);
      for (const n of [{ ticket: j.ticket }, ...(j.family ?? [])]) if (n?.ticket) extra.set(n.ticket.key, flatOf(n.ticket));
      useTreeExtra.setState((s) => ({ extra, version: s.version + 1 }));
    })
    .catch(() => {});
}

/**
 * Builds the forest for `items`. `lookup` resolves any known ticket (snapshot + completed extras) so
 * ancestors that are not in `items` can be shown as context rows above their descendants.
 */
export function buildForest(items: Flat[], lookup: (key: string) => Flat | undefined): TNode[] {
  const nodes = new Map<string, TNode>();
  const make = (f: Flat, context: boolean, placeholder = false): TNode => ({ ...f, children: [], depth: 0, context, placeholder, sum: { total: 0, done: 0, blocked: 0, open: 0, working: 0, byStage: {}, latest: f.updatedAt } });
  for (const f of items) nodes.set(f.key, make(f, false));
  for (const f of items) {
    let cur: Flat = f;
    for (let guard = 0; guard < 12 && cur.parentKey && !nodes.has(cur.parentKey); guard++) {
      const p = lookup(cur.parentKey);
      if (p) {
        nodes.set(p.key, make(p, true));
        cur = p;
      } else {
        nodes.set(cur.parentKey, make({ id: null, key: cur.parentKey, title: '', stage: null, parentKey: null, assigneeAgentId: null, updatedAt: '', active: false }, true, true));
        break;
      }
    }
  }
  const roots: TNode[] = [];
  for (const n of nodes.values()) {
    const p = n.parentKey ? nodes.get(n.parentKey) : undefined;
    if (p && p !== n) p.children.push(n);
    else roots.push(n);
  }
  const visit = (n: TNode, depth: number, seen: Set<TNode>): Summary => {
    n.depth = depth;
    seen.add(n);
    for (const c of n.children) {
      if (seen.has(c)) continue;
      const s = visit(c, depth + 1, seen);
      n.sum.total += 1 + s.total;
      n.sum.done += (c.stage === 'done' ? 1 : 0) + s.done;
      n.sum.blocked += (c.stage === 'blocked' ? 1 : 0) + s.blocked;
      n.sum.open += (c.stage && !CLOSED(c.stage) ? 1 : 0) + s.open;
      n.sum.working += (c.active ? 1 : 0) + s.working;
      if (c.stage) n.sum.byStage[c.stage] = (n.sum.byStage[c.stage] ?? 0) + 1;
      for (const [k, v] of Object.entries(s.byStage)) n.sum.byStage[k as Stage] = (n.sum.byStage[k as Stage] ?? 0) + v;
      const latest = s.latest > c.updatedAt ? s.latest : c.updatedAt;
      if (latest > n.sum.latest) n.sum.latest = latest;
    }
    n.children.sort((a, b) => (a.sum.latest < b.sum.latest ? 1 : -1));
    return n.sum;
  };
  const seen = new Set<TNode>();
  for (const r of roots) visit(r, 0, seen);
  // Main tickets ordered by the latest activity anywhere in their subtree.
  return roots.sort((a, b) => (a.sum.latest < b.sum.latest ? 1 : a.sum.latest > b.sum.latest ? -1 : a.key.localeCompare(b.key)));
}

/** "5/7 done · 1 blocked · 2 working" */
export function summaryText(s: Summary): string {
  if (!s.total) return '';
  const parts = [t('tree.sumDone', { done: s.done, total: s.total })];
  if (s.blocked) parts.push(t('tree.sumBlocked', { n: s.blocked }));
  if (s.working) parts.push(t('tree.sumWorking', { n: s.working }));
  return parts.join(' · ');
}

/** Root ancestor key of a ticket within the known set (itself when it has no known parent). */
export function rootKeyOf(key: string, lookup: (key: string) => Flat | undefined): string {
  let cur = key;
  for (let guard = 0; guard < 12; guard++) {
    const p = lookup(cur)?.parentKey;
    if (!p) break;
    cur = p;
  }
  return cur;
}
