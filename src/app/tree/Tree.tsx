// Tree list of tickets: main tickets as primary rows, children nested, collapsible, with a progress summary.
import { useEffect, useMemo, useRef, useState } from 'react';
import { STAGE_COLOR, roleLook } from '../scene/palette';
import { stageLabel, t } from '../i18n';
import { useStore, type CompanyData } from '../state/store';
import type { Stage } from '../types';
import { safeStorage } from '../util/env';
import { buildForest, completeFamily, flatOf, summaryText, useTreeExtra, type Flat, type TNode } from './model';

export type TreeMode = 'main' | 'all' | 'open';
const MODES: TreeMode[] = ['main', 'all', 'open'];
const ORDER: Stage[] = ['done', 'in_review', 'in_progress', 'blocked', 'todo', 'backlog', 'cancelled'];
const PAGE = 40;

function loadSet(id: string): Set<string> {
  try { return new Set(JSON.parse(safeStorage.get(`agents3d.tree.${id}`) ?? '[]') as string[]); } catch { return new Set(); }
}

/** Lookup over everything known: the snapshot plus tickets completed on demand. */
export function useLookup(data: CompanyData): (key: string) => Flat | undefined {
  const version = useTreeExtra((s) => s.version);
  return useMemo(() => {
    const extra = useTreeExtra.getState().extra;
    return (key: string) => {
      const t = data.ticketByKey.get(key);
      return t ? flatOf(t) : extra.get(key);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, version]);
}

function Bar({ n }: { n: TNode }) {
  if (!n.sum.total) return null;
  return (
    <span className="tr-bar" aria-hidden="true">
      {ORDER.filter((s) => n.sum.byStage[s]).map((s) => <i key={s} style={{ flex: n.sum.byStage[s], background: STAGE_COLOR[s] }} title={`${stageLabel(s)}: ${n.sum.byStage[s]}`} />)}
    </span>
  );
}

interface RowProps { base: number; n: TNode; data: CompanyData; open: Set<string>; toggle: (key: string) => void; onPick: (key: string) => void; current?: string | null; forceOpen: boolean }
function Row({ base, n, data, open, toggle, onPick, current, forceOpen }: RowProps) {
  const agent = n.assigneeAgentId ? data.agentById.get(n.assigneeAgentId) : undefined;
  const main = n.depth === 0 && !n.parentKey;
  const expanded = n.children.length > 0 && (forceOpen || open.has(n.key));
  const indent = Math.min(Math.max(0, n.depth - base), 4);
  useEffect(() => {
    if (n.placeholder) completeFamily(n.key);
  }, [n.placeholder, n.key]);
  return (
    <li className={`tr-item${main ? ' main' : ' child'}${n.context ? ' ctx' : ''}${current === n.key ? ' cur' : ''}`} role="treeitem" aria-expanded={n.children.length ? expanded : undefined} aria-level={n.depth + 1}>
      <div className="tr-row" style={{ paddingLeft: indent * 14 }}>
        {n.children.length > 0 ? (
          <button className="tr-tw" onClick={() => toggle(n.key)} aria-label={expanded ? t('tree.collapse', { key: n.key }) : t('tree.expand', { key: n.key, n: n.sum.total })}>{expanded ? '▾' : '▸'}</button>
        ) : <span className="tr-tw leaf" aria-hidden="true">{main ? '' : '└'}</span>}
        <button className="tr-main" onClick={() => onPick(n.key)} disabled={n.placeholder && !n.title} title={n.title}>
          <span className="tr-l1">
            {main && <span className="tr-star" aria-label={t('tree.main')} title={t('tree.main')}>★</span>}
            {n.depth > 4 && <span className="tr-depth" title={t('tree.level', { n: n.depth + 1 })}>{n.depth + 1}</span>}
            <i className="dot" style={{ background: n.stage ? STAGE_COLOR[n.stage] : '#9aa3ad' }} title={n.stage ? stageLabel(n.stage) : t('tree.notLoaded')} />
            <b>{n.key}</b>
            <span className="tr-title">{n.placeholder && !n.title ? t('tree.parentNotLoaded') : n.title}{n.context && n.stage && (n.stage === 'done' || n.stage === 'cancelled') ? ` (${t('tree.closed')})` : ''}</span>
            {n.active && <i className="tr-live" title={t('agentState.working')} aria-label={t('agentState.working')} />}
          </span>
          {n.sum.total > 0 && (
            <span className="tr-l2">
              <Bar n={n} />
              <em>{summaryText(n.sum)}</em>
            </span>
          )}
        </button>
        {agent && <span className="tr-who" title={`${agent.name} · ${agent.role}`}><i style={{ background: roleLook(`${agent.role} ${agent.name}`).vest }} />{agent.name}</span>}
      </div>
      {expanded && (
        <ul role="group">
          {n.children.map((c) => <Row key={c.key} base={base} n={c} data={data} open={open} toggle={toggle} onPick={onPick} current={current} forceOpen={forceOpen && c.context} />)}
        </ul>
      )}
    </li>
  );
}

export interface TicketTreeProps {
  data: CompanyData;
  items: Flat[];
  /** Remembers what is expanded and the chosen filter, per list. */
  viewId: string;
  onPick?: (key: string) => void;
  filters?: boolean;
  defaultMode?: TreeMode;
  /** Highlighted row (the open ticket). */
  current?: string | null;
  /** Rows are search/filter matches: keep the ancestor chain open so each match shows in context. */
  matches?: boolean;
  empty?: string;
  /** Show only what hangs from this ticket (its subtasks), without the ticket itself. */
  under?: string;
}

export default function TicketTree({ data, items, viewId, onPick, filters, defaultMode = 'main', current, empty, under }: TicketTreeProps) {
  const lookup = useLookup(data);
  const [open, setOpen] = useState<Set<string>>(() => loadSet(viewId));
  const [mode, setMode] = useState<TreeMode>(() => {
    const m = safeStorage.get(`agents3d.tree.${viewId}.mode`);
    return m === 'main' || m === 'all' || m === 'open' ? m : defaultMode;
  });
  const [shown, setShown] = useState(PAGE);
  const more = useRef<HTMLLIElement>(null);
  const forest = useMemo(() => {
    const all = buildForest(items, lookup);
    if (!under) return all;
    const find = (ns: TNode[]): TNode | undefined => { for (const n of ns) { if (n.key === under) return n; const x = find(n.children); if (x) return x; } return undefined; };
    return find(all)?.children ?? [];
  }, [items, lookup, under]);
  const roots = useMemo(() => (filters && mode === 'open' ? forest.filter((r) => r.sum.open > 0) : forest), [forest, mode, filters]);
  const toggle = (key: string) => setOpen((s) => {
    const x = new Set(s);
    if (x.has(key)) x.delete(key); else x.add(key);
    safeStorage.set(`agents3d.tree.${viewId}`, JSON.stringify([...x].slice(-200)));
    return x;
  });
  const pick = onPick ?? ((key: string) => useStore.getState().selectTicket(key));
  // Long lists are rendered in pages as they scroll into view.
  useEffect(() => {
    const el = more.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) setShown((n) => n + PAGE); });
    io.observe(el);
    return () => io.disconnect();
  }, [roots.length, shown]);
  // "Todas" opens the first level; context chains of matches are always open.
  const effOpen = useMemo(() => (filters && mode === 'all' ? new Set([...open, ...roots.map((r) => r.key)]) : open), [open, mode, roots, filters]);
  const children = forest.reduce((n, r) => n + r.sum.total, 0);
  return (
    <div className="tree">
      {filters && (
        <div className="tr-filters" role="group" aria-label={t('tree.filter')}>
          {MODES.map((id) => (
            <button key={id} className={mode === id ? 'cur' : ''} aria-pressed={mode === id} onClick={() => { setMode(id); setShown(PAGE); safeStorage.set(`agents3d.tree.${viewId}.mode`, id); }}>{t(`tree.mode.${id}`)}</button>
          ))}
          <span className="muted">{t('tree.counts', { main: forest.length, sub: children })}</span>
        </div>
      )}
      {roots.length === 0 ? <div className="muted">{empty ?? t('tree.empty')}</div> : (
        <ul className="tr-root" role="tree">
          {roots.slice(0, shown).map((r) => <Row key={r.key} base={under ? r.depth : 0} n={r} data={data} open={effOpen} toggle={toggle} onPick={pick} current={current} forceOpen={r.context} />)}
          {roots.length > shown && <li ref={more} className="tr-more"><button className="link" onClick={() => setShown(shown + PAGE)}>{t('common.showMore', { n: roots.length - shown })}</button></li>}
        </ul>
      )}
    </div>
  );
}
