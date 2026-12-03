// Everything drawn over the canvas: top bar, project list, activity ticker and the side panel
// (ticket journey + conversation, agent and recent work, project). All strings go through i18n.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { host } from '../host';
import { LOCALES, setLocale, stageLabel, t, useLocale, type Locale } from '../i18n';
import type { OpsComment, OpsRun, OpsWorkItem } from '../ops/api';
import { useTime, type TimeMode, type TimeSpeed } from '../scene/daynight';
import { toggleFamilyGroup, useFamilyUi } from '../scene/family';
import { ALL_ROLE_LOOKS, STAGE_COLOR, companyColor, roleLook } from '../scene/palette';
import { rt } from '../scene/runtime';
import { useStore, type CompanyData } from '../state/store';
import TicketTree, { useLookup } from '../tree/Tree';
import { buildForest, completeFamily, flatOf, rootKeyOf, summaryText, useTreeExtra } from '../tree/model';
import type { Agent, FamilyNode, Hop, Stage, Ticket } from '../types';
import { clockTime, flags, timeAgo } from '../util/env';

const STAGES: Stage[] = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'];

function hopText(h: Hop): string {
  const to = h.stage ? ` → ${stageLabel(h.stage)}` : '';
  switch (h.kind) {
    case 'created':
      return t('hop.created');
    case 'assigned':
      return h.toName ? t('hop.assignedTo', { name: h.toName }) : h.toAgentId === null && h.toName === null ? t('hop.unassigned') : t('hop.reassigned');
    case 'stage':
      return h.stage ? t('hop.movedTo', { stage: stageLabel(h.stage) }) : t('hop.stageChanged');
    case 'run_started':
      return t('hop.runStarted') + to;
    case 'run_finished':
      return t('hop.runFinished') + to;
    case 'comment':
      return t('hop.commented');
  }
}

function StageChip({ stage }: { stage: Stage }) {
  return (
    <span className="chip" style={{ background: `${STAGE_COLOR[stage]}22` }}>
      <i style={{ background: STAGE_COLOR[stage] }} />
      {stageLabel(stage)}
    </span>
  );
}

function AgentChip({ agent, name, onClick }: { agent?: Agent; name?: string; onClick?: () => void }) {
  const look = roleLook(agent ? `${agent.role} ${agent.name}` : name ?? '');
  return (
    <button type="button" className="chip agent" onClick={onClick} disabled={!onClick} title={agent?.role}>
      <i style={{ background: agent ? look.vest : '#9aa3ad' }} />
      {agent?.name ?? name ?? '—'}
    </button>
  );
}

/** "Open in Paperclip" for a host path; hidden in the standalone demo. */
function HostLink({ path, children }: { path: string; children: ReactNode }) {
  if (!host.href) return null;
  const href = host.href(path);
  return (
    <a
      className="link host-link"
      href={href}
      onClick={(e) => {
        if (!host.navigate || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        host.navigate(path);
      }}
    >
      {children}
    </a>
  );
}

/* ───────────────────────────── Top bar ───────────────────────────── */

function Breadcrumb() {
  const companies = useStore((s) => s.companies);
  const companyId = useStore((s) => s.companyId);
  const data = useStore((s) => s.data);
  const projectId = useStore((s) => s.projectId);
  const ticketKey = useStore((s) => s.ticketKey);
  const agentId = useStore((s) => s.agentId);
  const st = useStore.getState();
  const company = companies.find((c) => c.id === companyId) ?? (data && data.company.id === companyId ? data.company : undefined);
  const project = data?.projects.find((p) => p.id === projectId);
  const agent = agentId ? data?.agentById.get(agentId) : undefined;
  return (
    <nav className="crumbs" aria-label={t('nav.label')}>
      {companies.length > 1 || !company ? (
        <button type="button" className={!company ? 'cur' : ''} onClick={() => st.exitCompany()} title={t('nav.valleyHint')}>
          <span className="ico" aria-hidden="true">❄</span>
          <span className="t">{t('nav.valley')}</span>
        </button>
      ) : null}
      {company && (
        <>
          {companies.length > 1 && <span className="sep">›</span>}
          <button
            type="button"
            className={!project && !ticketKey && !agent ? 'cur' : ''}
            onClick={() => {
              st.selectProject(null);
              rt.fly = { target: [0, 0, 8], distance: -1 };
              rt.invalidate();
            }}
          >
            <i style={{ background: companyColor(company.key) }} />
            <span className="t">{company.name}</span>
          </button>
        </>
      )}
      {company && project && (
        <>
          <span className="sep">›</span>
          <button type="button" className={!ticketKey && !agent ? 'cur' : ''} onClick={() => st.selectProject(project.id)}>
            <span className="t">{project.name}</span>
          </button>
        </>
      )}
      {company && (ticketKey || agent) && (
        <>
          <span className="sep">›</span>
          <button type="button" className="cur">
            <span className="t">{ticketKey ?? agent?.name}</span>
          </button>
        </>
      )}
    </nav>
  );
}

function useOutsideClose(open: boolean, close: () => void) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const f = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) close();
    };
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', f);
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('pointerdown', f);
      window.removeEventListener('keydown', k);
    };
  }, [open, close]);
  return box;
}

function Search() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const data = useStore((s) => s.data);
  const companies = useStore((s) => s.companies);
  const box = useOutsideClose(open, () => setOpen(false));
  const st = useStore.getState();

  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    const out: Array<{ id: string; label: string; sub: string; color: string; go: () => void }> = [];
    if (data) {
      const lookup = (k: string) => {
        const x = data.ticketByKey.get(k);
        return x ? flatOf(x) : undefined;
      };
      for (const tk of data.tickets) {
        if (out.length >= 7) break;
        if (tk.key.toLowerCase().includes(s) || tk.title.toLowerCase().includes(s)) {
          out.push({ id: tk.id, label: tk.key, sub: tk.parentKey ? `${tk.title} · ↳ ${rootKeyOf(tk.key, lookup)}` : `★ ${tk.title}`, color: STAGE_COLOR[tk.stage], go: () => st.selectTicket(tk.key) });
        }
      }
      for (const a of data.agents) {
        if (out.length >= 10) break;
        if (a.name.toLowerCase().includes(s) || a.role.toLowerCase().includes(s)) out.push({ id: a.id, label: a.name, sub: a.role, color: roleLook(`${a.role} ${a.name}`).vest, go: () => st.selectAgent(a.id) });
      }
      for (const p of data.projects) if (p.name.toLowerCase().includes(s)) out.push({ id: p.id, label: p.name, sub: t('search.project'), color: '#64748b', go: () => st.selectProject(p.id) });
    }
    for (const c of companies) if (c.name.toLowerCase().includes(s) || c.key.toLowerCase() === s) out.push({ id: c.id, label: c.name, sub: t('search.company'), color: companyColor(c.key), go: () => st.enterCompany(c.id) });
    // A full ticket key always works, even for tickets closed long ago.
    const m = /^([a-z][a-z0-9]*)-(\d+)$/i.exec(q.trim());
    if (m && data && !out.some((r) => r.label.toLowerCase() === s) && data.company.key.toLowerCase() === m[1]!.toLowerCase()) {
      const key = q.trim().toUpperCase();
      out.unshift({ id: key, label: key, sub: t('search.openJourney'), color: '#64748b', go: () => st.selectTicket(key) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, data, companies]);

  const pick = (go: () => void) => {
    go();
    setQ('');
    setOpen(false);
  };

  return (
    <div className="search" ref={box}>
      <input
        type="search"
        enterKeyHint="search"
        placeholder={data ? t('search.placeholder') : t('search.placeholderValley')}
        aria-label={t('search.label')}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && results[0]) pick(results[0].go);
        }}
      />
      {open && q.trim() && (
        <div className="results">
          {results.length === 0 && <div className="empty">{t('search.none')}</div>}
          {results.map((r) => (
            <button type="button" key={r.id + r.label} onClick={() => pick(r.go)}>
              <i style={{ background: r.color }} />
              <b>{r.label}</b>
              <span>{r.sub}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Legend() {
  return (
    <div className="card legend" role="dialog" aria-label={t('legend.title')}>
      <h4>{t('legend.giftsTitle')}</h4>
      <ul>
        {STAGES.map((s) => (
          <li key={s}>
            <i style={{ background: STAGE_COLOR[s] }} />
            <b>{stageLabel(s)}</b>
            <span>{t(`legend.stage.${s}`)}</span>
          </li>
        ))}
      </ul>
      <h4>{t('legend.forestTitle')}</h4>
      <p>{t('legend.forest')}</p>
      <h4>{t('legend.crewTitle')}</h4>
      <ul className="roles">
        {ALL_ROLE_LOOKS.map((r) => (
          <li key={r.id}>
            <i style={{ background: r.vest }} />
            {t(`role.${r.id}`)}
          </li>
        ))}
      </ul>
      <h4>{t('legend.trailsTitle')}</h4>
      <p>
        <i className="line" style={{ background: '#ffc93a' }} /> {t('legend.trailFamily')} · <i className="line" style={{ background: '#e8eef5' }} /> {t('legend.trailStages')} ·{' '}
        <i className="line" style={{ background: '#4fe3ff' }} /> {t('legend.trailAgents')}
      </p>
      <p className="muted small">{t('legend.credits')}</p>
    </div>
  );
}

const TIME_ICON: Record<TimeMode, string> = { auto: '◐', day: '☀', dusk: '◓', night: '☾' };

function fullscreenTarget(el: HTMLElement | null): HTMLElement | null {
  return (el?.closest('.a3d-root') as HTMLElement | null) ?? null;
}

function Settings() {
  const [open, setOpen] = useState(false);
  const box = useOutsideClose(open, () => setOpen(false));
  const time = useTime();
  const quality = useStore((s) => s.quality);
  const locale = useLocale((s) => s.locale);
  const group = useFamilyUi((s) => s.group);
  const [fs, setFs] = useState(false);
  useEffect(() => {
    const f = () => setFs(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', f);
    return () => document.removeEventListener('fullscreenchange', f);
  }, []);
  const toggleFs = () => {
    try {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void fullscreenTarget(box.current)?.requestFullscreen?.();
    } catch {
      /* not allowed here */
    }
  };
  return (
    <div className="settings" ref={box}>
      <button type="button" className={`btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={t('settings.title')} title={t('settings.title')}>
        <span className="ico" aria-hidden="true">{TIME_ICON[time.mode]}</span>
        <span className="t">{t('settings.short')}</span>
      </button>
      {open && (
        <div className="card menu" role="dialog" aria-label={t('settings.title')}>
          <h4>{t('settings.time')}</h4>
          <div className="seg" role="radiogroup" aria-label={t('settings.time')}>
            {(['auto', 'day', 'dusk', 'night'] as TimeMode[]).map((m) => (
              <button type="button" key={m} role="radio" aria-checked={time.mode === m} className={time.mode === m ? 'cur' : ''} onClick={() => time.setMode(m)}>
                <span aria-hidden="true">{TIME_ICON[m]}</span> {t(`time.${m}`)}
              </button>
            ))}
          </div>
          <h4>{t('settings.speed')}</h4>
          <div className="seg" role="radiogroup" aria-label={t('settings.speed')}>
            {(['slow', 'normal', 'fast', 'paused'] as TimeSpeed[]).map((sp) => (
              <button type="button" key={sp} role="radio" aria-checked={time.speed === sp} className={time.speed === sp ? 'cur' : ''} disabled={time.mode !== 'auto'} onClick={() => time.setSpeed(sp)}>
                {t(`speed.${sp}`)}
              </button>
            ))}
          </div>
          <h4>{t('settings.quality')}</h4>
          <div className="seg" role="radiogroup" aria-label={t('settings.quality')}>
            {(['high', 'low'] as const).map((q) => (
              <button type="button" key={q} role="radio" aria-checked={quality === q} className={quality === q ? 'cur' : ''} onClick={() => useStore.getState().setQuality(q)}>
                {t(`quality.${q}`)}
              </button>
            ))}
          </div>
          <h4>{t('settings.language')}</h4>
          <div className="seg" role="radiogroup" aria-label={t('settings.language')}>
            {LOCALES.map((l: Locale) => (
              <button type="button" key={l} role="radio" aria-checked={locale === l} className={locale === l ? 'cur' : ''} onClick={() => setLocale(l)}>
                {t(`lang.${l}`)}
              </button>
            ))}
          </div>
          <label className="chk">
            <input type="checkbox" checked={time.reduced} onChange={(e) => time.setReduced(e.target.checked)} /> {t('settings.reduce')}
          </label>
          <label className="chk">
            <input type="checkbox" checked={group} onChange={toggleFamilyGroup} /> {t('settings.families')}
          </label>
          {typeof document !== 'undefined' && document.fullscreenEnabled && (
            <button type="button" className="btn-soft wide" onClick={toggleFs}>
              {fs ? t('settings.exitFullscreen') : t('settings.fullscreen')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function TopBar() {
  const link = useStore((s) => s.link);
  const companyId = useStore((s) => s.companyId);
  const sourceKind = useStore((s) => s.sourceKind);
  const legendOpen = useStore((s) => s.legendOpen);
  const st = useStore.getState();
  const status =
    sourceKind === 'demo'
      ? { cls: 'demo', text: t('status.demo') }
      : !companyId
        ? null
        : link === 'live'
          ? { cls: 'live', text: t('status.live') }
          : link === 'offline'
            ? { cls: 'off', text: t('status.offline') }
            : { cls: 'wait', text: link === 'connecting' ? t('status.connecting') : t('status.reconnecting') };
  return (
    <header className="top">
      <Breadcrumb />
      <div className="tools">
        <Search />
        {status && (
          <span className={`pill ${status.cls}`}>
            <i />
            <span className="t">{status.text}</span>
          </span>
        )}
        <button type="button" className={`btn${legendOpen ? ' on' : ''}`} onClick={() => st.toggleLegend()} aria-expanded={legendOpen}>
          {t('legend.button')}
        </button>
        <Settings />
      </div>
      {legendOpen && <Legend />}
    </header>
  );
}

/* ───────────────────────────── Project list & ticker ───────────────────────────── */

function projectStats(data: CompanyData) {
  const ids = new Set(data.projects.map((p) => p.id));
  const rows = data.projects.map((p) => ({ id: p.id as string | null, name: p.name, working: 0, open: 0 }));
  const general = { id: null as string | null, name: t('zone.general'), working: 0, open: 0 };
  const byId = new Map(rows.map((r) => [r.id, r]));
  let hasGeneral = false;
  for (const tk of data.tickets) {
    const row = tk.projectId && ids.has(tk.projectId) ? byId.get(tk.projectId)! : general;
    if (row === general && tk.stage !== 'cancelled') hasGeneral = true;
    if (tk.stage !== 'done' && tk.stage !== 'cancelled') row.open++;
  }
  for (const a of data.agents) {
    if (a.state !== 'working' || !a.currentTicketId) continue;
    const tk = data.ticketById.get(a.currentTicketId);
    if (!tk) continue;
    (tk.projectId && ids.has(tk.projectId) ? byId.get(tk.projectId)! : general).working++;
  }
  return hasGeneral ? [...rows, general] : rows;
}

function ProjectList() {
  const data = useStore((s) => s.data);
  const projectId = useStore((s) => s.projectId);
  const selected = useStore((s) => !!(s.ticketKey || s.agentId));
  const rows = useMemo(() => (data ? projectStats(data) : []), [data]);
  if (!data || selected) return null;
  const working = data.agents.filter((a) => a.state === 'working').length;
  return (
    <aside className="card projects">
      <div className="p-head">
        <b>{data.company.name}</b>
        <span>{t('projects.working', { n: working, total: data.agents.length })}</span>
      </div>
      <div className="p-rows">
        {rows.map((r) => (
          <button
            type="button"
            key={r.id ?? 'general'}
            className={r.id && r.id === projectId ? 'cur' : ''}
            onClick={() => {
              if (r.id) useStore.getState().selectProject(r.id);
              else {
                const z = rt.layout?.zoneById.get('__general');
                if (z) {
                  rt.fly = { target: [z.cx, 0, z.cz], distance: 92 };
                  rt.invalidate();
                }
              }
            }}
          >
            <span className="n">{r.name}</span>
            <span className={`w${r.working ? ' on' : ''}`} title={t('projects.workingNow')}>
              {r.working} ⚑
            </span>
            <span className="o" title={t('projects.open')}>
              {r.open}
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
}

function Ticker() {
  const ticker = useStore((s) => s.ticker);
  const inCompany = useStore((s) => !!s.companyId);
  const [, force] = useState(0);
  useEffect(() => {
    const id = setInterval(() => force((n) => n + 1), 20000);
    return () => clearInterval(id);
  }, []);
  if (!inCompany) return null;
  return (
    <section className="card ticker" aria-label={t('ticker.title')}>
      <h4>
        <i className="dot" /> {t('ticker.title')}
      </h4>
      {ticker.length === 0 && <div className="empty">{t('ticker.empty')}</div>}
      <ul>
        {ticker.slice(0, 6).map((it) => (
          <li key={it.id}>
            <button type="button" onClick={() => useStore.getState().selectTicket(it.ticketKey)}>
              <i style={{ background: it.hop.stage ? STAGE_COLOR[it.hop.stage] : '#9aa3ad' }} />
              <b>{it.ticketKey}</b>
              <span>
                {it.hop.actorName} {hopText(it.hop)}
              </span>
              <time>{timeAgo(it.hop.at)}</time>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ───────────────────────────── Ticket panel ───────────────────────────── */

interface TimelineItem {
  major: boolean;
  hops: Hop[];
}

/** Collapses the noise (runs and comments in a row by the same actor); stage changes and assignments stay prominent. */
export function groupHops(hops: Hop[]): TimelineItem[] {
  const out: TimelineItem[] = [];
  let stage: Stage | null = null;
  for (const h of hops) {
    const stageChanged = !!h.stage && h.stage !== stage;
    if (h.stage) stage = h.stage;
    const major = h.kind === 'created' || h.kind === 'assigned' || h.kind === 'stage' || stageChanged;
    const last = out[out.length - 1];
    if (!major && last && !last.major && last.hops[0]!.actorName === h.actorName) last.hops.push(h);
    else out.push({ major, hops: [h] });
  }
  return out;
}

function Timeline({ hops, agents }: { hops: Hop[]; agents: Map<string, Agent> }) {
  const items = useMemo(() => groupHops(hops), [hops]);
  const [shown, setShown] = useState(30);
  const [open, setOpen] = useState<number | null>(null);
  const start = Math.max(0, items.length - shown);
  const st = useStore.getState();
  return (
    <ol className="timeline">
      {start > 0 && (
        <li className="more">
          <button type="button" className="link" onClick={() => setShown(shown + 40)}>
            {t('timeline.earlier', { n: Math.min(40, start), hidden: start })}
          </button>
        </li>
      )}
      {items.slice(start).map((it, idx) => {
        const i = start + idx;
        const h = it.hops[0]!;
        const lastHop = it.hops[it.hops.length - 1]!;
        const agent = h.agentId ? agents.get(h.agentId) : undefined;
        const color = h.stage ? STAGE_COLOR[h.stage] : it.major ? '#64748b' : '#c3cad2';
        const who = (
          <span className="who" onClick={agent ? () => st.selectAgent(agent.id) : undefined} role={agent ? 'button' : undefined}>
            {h.actorName}
          </span>
        );
        if (it.major || it.hops.length === 1) {
          return (
            <li key={i} className={it.major ? 'major' : ''}>
              <i style={{ background: color }} />
              <div>
                {who} {hopText(h)}
                {h.note && h.kind !== 'created' && <p>{h.note}</p>}
                <time title={h.at}>{clockTime(h.at)}</time>
              </div>
            </li>
          );
        }
        const runs = it.hops.filter((x) => x.kind === 'run_started').length || it.hops.filter((x) => x.kind === 'run_finished').length;
        const comments = it.hops.filter((x) => x.kind === 'comment').length;
        const parts = [runs ? t('timeline.runs', { n: runs }) : '', comments ? t('timeline.comments', { n: comments }) : ''].filter(Boolean).join(' · ');
        return (
          <li key={i} className="group">
            <i style={{ background: color }} />
            <div>
              {who} · {parts}{' '}
              <button type="button" className="link" onClick={() => setOpen(open === i ? null : i)}>
                {open === i ? t('common.hide') : t('common.show')}
              </button>
              <time>
                {clockTime(h.at)} → {clockTime(lastHop.at)}
              </time>
              {open === i && (
                <ul className="sub">
                  {it.hops.slice(-25).map((x, k) => (
                    <li key={k}>
                      <time>{clockTime(x.at)}</time> {hopText(x)}
                      {x.note ? ` — ${x.note}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function FamilyTree({ family, current, agents }: { family: FamilyNode[]; current: string; agents: Map<string, Agent> }) {
  const [all, setAll] = useState(false);
  const st = useStore.getState();
  const LIMIT = 14;
  const idx = Math.max(0, family.findIndex((n) => n.ticket.key === current));
  const from = all ? 0 : Math.max(0, Math.min(idx - 4, family.length - LIMIT));
  const rows = all ? family : family.slice(from, from + LIMIT);
  const agentCount = new Set(family.flatMap((n) => n.agentIds)).size;
  return (
    <div className="family">
      <div className="f-sum">{t('family.summary', { tickets: family.length, agents: agentCount })}</div>
      {from > 0 && <div className="muted f-gap">… {t('family.before', { n: from })}</div>}
      <ul>
        {rows.map((n) => (
          <li key={n.ticket.id} className={n.ticket.key === current ? 'cur' : ''} style={{ paddingLeft: 6 + Math.min(n.depth, 5) * 12 }}>
            <button type="button" onClick={() => st.selectTicket(n.ticket.key)} title={n.ticket.title}>
              <i style={{ background: STAGE_COLOR[n.ticket.stage] }} />
              <b>{n.ticket.key}</b>
              <span>{n.ticket.title}</span>
            </button>
            {n.agentIds.length > 0 && (
              <div className="f-agents">
                {n.agentIds.slice(0, 4).map((id) => (
                  <AgentChip key={id} agent={agents.get(id)} name={agents.get(id) ? undefined : t('family.otherAgent')} onClick={agents.get(id) ? () => st.selectAgent(id) : undefined} />
                ))}
                {n.agentIds.length > 4 && <span className="muted">+{n.agentIds.length - 4}</span>}
              </div>
            )}
          </li>
        ))}
      </ul>
      {family.length > LIMIT && (
        <button type="button" className="link" onClick={() => setAll(!all)}>
          {all ? t('common.showLess') : t('family.showAll', { n: family.length })}
        </button>
      )}
    </div>
  );
}

/** Ancestors as a breadcrumb (tap to go up) and the subtasks of the open ticket as a compact tree. */
function Family({ data, ticketKey }: { data: CompanyData; ticketKey: string }) {
  const lookup = useLookup(data);
  const journey = useStore((s) => s.journey);
  const version = useTreeExtra((s) => s.version);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!journey || journey.ticket.key !== ticketKey) return;
    const extra = new Map(useTreeExtra.getState().extra);
    for (const n of [{ ticket: journey.ticket }, ...(journey.family ?? [])]) if (n?.ticket && !data.ticketByKey.has(n.ticket.key)) extra.set(n.ticket.key, flatOf(n.ticket));
    useTreeExtra.setState((s) => ({ extra, version: s.version + 1 }));
  }, [journey, ticketKey, data]);
  const me = lookup(ticketKey);
  const chain: Array<{ key: string; title: string; known: boolean }> = [];
  for (let cur = me?.parentKey ?? null, guard = 0; cur && guard < 10; guard++) {
    const p = lookup(cur);
    chain.unshift({ key: cur, title: p?.title ?? '', known: !!p });
    if (!p) completeFamily(cur);
    cur = p?.parentKey ?? null;
  }
  const kids = useMemo(() => {
    const all = [...data.tickets.map(flatOf), ...useTreeExtra.getState().extra.values()];
    const byParent = new Map<string, typeof all>();
    for (const f of all) if (f.parentKey && f.key !== f.parentKey) byParent.set(f.parentKey, [...(byParent.get(f.parentKey) ?? []), f]);
    const out = new Map<string, (typeof all)[number]>();
    const walk = (k: string, d: number) => {
      if (d < 10) for (const c of byParent.get(k) ?? []) if (!out.has(c.key)) {
        out.set(c.key, c);
        walk(c.key, d + 1);
      }
    };
    walk(ticketKey, 0);
    return [...out.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, ticketKey, version]);
  const own = useMemo(() => {
    if (!me || !kids.length) return undefined;
    const find = (ns: ReturnType<typeof buildForest>): ReturnType<typeof buildForest>[number] | undefined => {
      for (const n of ns) {
        if (n.key === ticketKey) return n;
        const x = find(n.children);
        if (x) return x;
      }
      return undefined;
    };
    return find(buildForest([me, ...kids], lookup))?.sum;
  }, [me, kids, lookup, ticketKey]);
  if (!chain.length && !kids.length) return null;
  const st = useStore.getState();
  return (
    <div className="fam">
      {chain.length > 0 && (
        <nav className="fam-crumb" aria-label={t('family.parents')}>
          {chain.map((c, i) => (
            <button type="button" key={c.key} onClick={() => st.selectTicket(c.key)} title={c.title || c.key}>
              {i === 0 && <span className="tr-star">★</span>}
              <b>{c.key}</b>
              {c.title ? <span>{c.title}</span> : <span className="muted">{c.known ? '' : `(${t('tree.notLoaded')})`}</span>}
            </button>
          ))}
          <span className="fam-here">↳ {t('family.subtask')}</span>
        </nav>
      )}
      {kids.length > 0 && (
        <div className="fam-kids">
          <button type="button" className="fam-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? '▾' : '▸'} {t('family.subtasks', { n: kids.length })}
            {own ? <em> · {summaryText(own)}</em> : null}
          </button>
          {open && (
            <div className="fam-tree">
              <TicketTree data={data} items={kids} viewId="subtasks" under={ticketKey} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CommentBody({ body }: { body: string }) {
  const Md = host.Markdown;
  if (Md) return <Md content={body} className="md" />;
  return <p className="plain">{body}</p>;
}

/** The ticket's conversation, newest at the bottom, with a reply box when the viewer may write. */
function Conversation({ data, ticketKey }: { data: CompanyData; ticketKey: string }) {
  const [list, setList] = useState<OpsComment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const ops = host.ops;

  useEffect(() => {
    if (!ops) return;
    let alive = true;
    const load = () =>
      ops
        .comments(ticketKey)
        .then((c) => {
          if (alive) {
            setList(c);
            setError(null);
          }
        })
        .catch((e: unknown) => alive && setError(e instanceof Error && /40[13]/.test(e.message) ? t('chat.noAccess') : t('chat.loadError')));
    void load();
    const id = setInterval(() => {
      if (!document.hidden) void load();
    }, 8000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [ops, ticketKey]);

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' });
  }, [list?.length]);

  if (!ops) return <div className="muted">{t('chat.unavailable')}</div>;

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      const c = await ops.addComment(ticketKey, body);
      setList((l) => [...(l ?? []), c]);
      setDraft('');
    } catch (e) {
      setError(e instanceof Error && e.message && e.message !== 'network' ? t('chat.sendErrorDetail', { detail: e.message }) : t('chat.sendError'));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="chat">
      {list === null && !error && <div className="muted">{t('common.loading')}</div>}
      {list && list.length === 0 && <div className="muted">{t('chat.empty')}</div>}
      <ul className="msgs">
        {(list ?? []).map((c) => {
          const agent = c.authorAgentId ? data.agentById.get(c.authorAgentId) : undefined;
          const name = agent?.name ?? (c.authorType === 'agent' ? t('family.otherAgent') : c.authorType === 'system' ? t('chat.system') : t('chat.board'));
          const color = agent ? roleLook(`${agent.role} ${agent.name}`).vest : c.authorType === 'user' ? '#3b82f6' : '#9aa3ad';
          return (
            <li key={c.id} className={`msg ${c.authorType}`}>
              <div className="m-head">
                <i style={{ background: color }} />
                {agent ? (
                  <button type="button" className="who" onClick={() => useStore.getState().selectAgent(agent.id)}>
                    {name}
                  </button>
                ) : (
                  <b>{name}</b>
                )}
                <time title={c.createdAt}>{timeAgo(c.createdAt)}</time>
              </div>
              <CommentBody body={c.body} />
            </li>
          );
        })}
      </ul>
      <div ref={end} />
      {error && (
        <div className="err" role="alert">
          {error}
        </div>
      )}
      {host.canWrite && (
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t('chat.placeholder')}
            aria-label={t('chat.placeholder')}
            rows={3}
            maxLength={20000}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="c-row">
            <span className="muted small">{t('chat.hint')}</span>
            <button type="submit" className="btn-primary" disabled={!draft.trim() || sending}>
              {sending ? t('chat.sending') : t('chat.send')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function TicketPanel({ data }: { data: CompanyData }) {
  const ticketKey = useStore((s) => s.ticketKey)!;
  const journey = useStore((s) => s.journey);
  const journeyState = useStore((s) => s.journeyState);
  const [tab, setTab] = useState<'journey' | 'chat'>('journey');
  const st = useStore.getState();
  const tk: Ticket | undefined = data.ticketByKey.get(ticketKey) ?? (journey?.ticket.key === ticketKey ? journey.ticket : undefined);
  const project = tk ? data.projects.find((p) => p.id === tk.projectId) : undefined;
  const assignee = tk?.assigneeAgentId ? data.agentById.get(tk.assigneeAgentId) : undefined;
  const family = journey?.ticket.key === ticketKey ? (journey.family ?? []) : [];
  const inScene = !!tk && data.ticketById.has(tk.id);
  return (
    <>
      <div className="t-top">
        <div className="p-title">
          <span className="key">{ticketKey}</span>
          {tk && <StageChip stage={tk.stage} />}
          <button type="button" className="x" onClick={() => st.clearSelection()} aria-label={t('common.close')}>
            ×
          </button>
        </div>
        {tk ? <h3>{tk.title}</h3> : journeyState === 'error' ? <h3 className="muted">{t('ticket.notFound')}</h3> : <h3 className="muted">{t('common.loading')}</h3>}
        <HostLink path={`/issues/${ticketKey}`}>{t('common.openInPaperclip')} ↗</HostLink>
        <Family data={data} ticketKey={ticketKey} />
        <div className="tabs" role="tablist">
          {(['journey', 'chat'] as const).map((id) => (
            <button type="button" key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'cur' : ''} onClick={() => setTab(id)}>
              {t(`ticket.tab.${id}`)}
            </button>
          ))}
        </div>
      </div>
      <div className={`t-body tb-${tab}`}>
        {tab === 'chat' ? (
          <Conversation data={data} ticketKey={ticketKey} key={ticketKey} />
        ) : (
          <>
            {tk && (
              <dl className="meta">
                <dt>{t('ticket.where')}</dt>
                <dd>
                  {project ? project.name : t('zone.general')} · {stageLabel(tk.stage)}
                  {!inScene && <span className="muted"> {t('ticket.outOfScene')}</span>}
                </dd>
                <dt>{t('ticket.assignee')}</dt>
                <dd>{assignee ? <AgentChip agent={assignee} onClick={() => st.selectAgent(assignee.id)} /> : <span className="muted">{t('ticket.nobody')}</span>}</dd>
                {tk.activeAgentIds.length > 0 && (
                  <>
                    <dt>{t('ticket.workingNow')}</dt>
                    <dd>
                      {tk.activeAgentIds.map((id) => (
                        <AgentChip key={id} agent={data.agentById.get(id)} name={t('family.otherAgent')} onClick={() => st.selectAgent(id)} />
                      ))}
                    </dd>
                  </>
                )}
                <dt>{t('ticket.updated')}</dt>
                <dd>{timeAgo(tk.updatedAt)}</dd>
              </dl>
            )}
            {family.length > 1 && (
              <>
                <h4>{t('ticket.familyTitle')}</h4>
                <FamilyTree key={ticketKey} family={family} current={ticketKey} agents={data.agentById} />
              </>
            )}
            <h4>{t('ticket.journeyTitle')}</h4>
            {journeyState === 'loading' && <div className="muted">{t('common.loading')}</div>}
            {journeyState === 'error' && <div className="muted">{t('ticket.journeyError')}</div>}
            {journey && journey.ticket.key === ticketKey && (journey.hops.length ? <Timeline key={ticketKey} hops={journey.hops} agents={data.agentById} /> : <div className="muted">{t('ticket.noSteps')}</div>)}
          </>
        )}
      </div>
    </>
  );
}

/* ───────────────────────────── Agent panel ───────────────────────────── */

function TicketRow({ k, title, stage }: { k: string; title: string; stage: Stage }) {
  return (
    <button type="button" className="trow" onClick={() => useStore.getState().selectTicket(k)}>
      <i style={{ background: STAGE_COLOR[stage] }} />
      <b>{k}</b>
      <span>{title}</span>
    </button>
  );
}

function AgentPanel({ data }: { data: CompanyData }) {
  const agentId = useStore((s) => s.agentId)!;
  const st = useStore.getState();
  const a = data.agentById.get(agentId);
  const [work, setWork] = useState<OpsWorkItem[] | null>(null);
  const [runs, setRuns] = useState<OpsRun[] | null>(null);
  useEffect(() => {
    const ops = host.ops;
    if (!ops) return;
    let alive = true;
    setWork(null);
    setRuns(null);
    ops.agentWork(data.company.id, agentId).then((w) => alive && setWork(w)).catch(() => alive && setWork([]));
    ops.agentRuns(data.company.id, agentId).then((r) => alive && setRuns(r)).catch(() => alive && setRuns([]));
    return () => {
      alive = false;
    };
  }, [agentId, data.company.id]);
  if (!a) return <h3 className="muted">{t('agent.notFound')}</h3>;
  const look = roleLook(`${a.role} ${a.name}`);
  const current = a.currentTicketId ? data.ticketById.get(a.currentTicketId) : undefined;
  const fallback = data.tickets
    .filter((tk) => tk.assigneeAgentId === a.id || tk.activeAgentIds.includes(a.id))
    .sort((x, y) => (x.updatedAt < y.updatedAt ? 1 : -1))
    .slice(0, 12)
    .map((tk) => ({ id: tk.id, key: tk.key, title: tk.title, stage: tk.stage, updatedAt: tk.updatedAt }));
  const recent = work ?? fallback;
  const boss = a.reportsToId ? data.agentById.get(a.reportsToId) : undefined;
  const reports = data.agents.filter((x) => x.reportsToId === a.id);
  return (
    <>
      <div className="t-top">
        <div className="p-title">
          <span className="key">
            <i className="role" style={{ background: look.vest }} />
            {a.name}
          </span>
          <span className={`chip st-${a.state}`}>
            <i />
            {t(`agentState.${a.state}`)}
          </span>
          <button type="button" className="x" onClick={() => st.clearSelection()} aria-label={t('common.close')}>
            ×
          </button>
        </div>
        <h3>{a.role}</h3>
        <HostLink path={`/agents/${a.id}`}>{t('common.openInPaperclip')} ↗</HostLink>
      </div>
      <div className="t-body tb-agent">
        <dl className="meta">
          <dt>{t('agent.uniform')}</dt>
          <dd>{t(`role.${look.id}`)}</dd>
          {boss && (
            <>
              <dt>{t('agent.reportsTo')}</dt>
              <dd>
                <AgentChip agent={boss} onClick={() => st.selectAgent(boss.id)} />
              </dd>
            </>
          )}
          {reports.length > 0 && (
            <>
              <dt>{t('agent.team')}</dt>
              <dd>
                {reports.slice(0, 8).map((r) => (
                  <AgentChip key={r.id} agent={r} onClick={() => st.selectAgent(r.id)} />
                ))}
                {reports.length > 8 && <span className="muted"> +{reports.length - 8}</span>}
              </dd>
            </>
          )}
        </dl>
        <h4>{t('agent.workingOn')}</h4>
        {current ? (
          <TicketRow k={current.key} title={current.title} stage={current.stage} />
        ) : (
          <div className="muted">{a.state === 'working' ? t('agent.workingElsewhere') : t('agent.resting')}</div>
        )}
        <h4>{t('agent.recentWork')}</h4>
        {recent.length === 0 && <div className="muted">{work === null && host.ops ? t('common.loading') : t('agent.noWork')}</div>}
        <div className="rows">
          {recent.map((w) => (
            <TicketRow key={w.id} k={w.key} title={w.title} stage={w.stage} />
          ))}
        </div>
        {runs && runs.length > 0 && (
          <>
            <h4>{t('agent.recentRuns')}</h4>
            <ul className="runs">
              {runs.map((r) => {
                const tk = r.issueId ? data.ticketById.get(r.issueId) : undefined;
                return (
                  <li key={r.id}>
                    <span className={`run-st ${r.status}`}>{t(`run.${r.status}`, undefined, r.status)}</span>
                    {tk ? (
                      <button type="button" className="link" onClick={() => st.selectTicket(tk.key)}>
                        {tk.key}
                      </button>
                    ) : null}
                    <time>{r.startedAt ? timeAgo(r.startedAt) : ''}</time>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </>
  );
}

/* ───────────────────────────── Project panel ───────────────────────────── */

function ProjectPanel({ data }: { data: CompanyData }) {
  const projectId = useStore((s) => s.projectId)!;
  const st = useStore.getState();
  const p = data.projects.find((x) => x.id === projectId);
  const tickets = useMemo(() => data.tickets.filter((tk) => tk.projectId === projectId), [data, projectId]);
  if (!p) return <h3 className="muted">{t('project.notFound')}</h3>;
  const ids = new Set(tickets.map((tk) => tk.id));
  const crew = data.agents.filter((a) => a.state === 'working' && a.currentTicketId && ids.has(a.currentTicketId));
  const counts = STAGES.map((s) => ({ s, n: tickets.filter((tk) => tk.stage === s).length })).filter((c) => c.n);
  const total = Math.max(1, tickets.length);
  const order: Stage[] = ['in_progress', 'in_review', 'blocked', 'todo', 'backlog', 'done'];
  const sorted = [...tickets].filter((tk) => tk.stage !== 'cancelled').sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage) || (a.updatedAt < b.updatedAt ? 1 : -1));
  return (
    <>
      <div className="t-top">
        <div className="p-title">
          <span className="key">{p.name}</span>
          <button type="button" className="x" onClick={() => st.selectProject(null)} aria-label={t('common.close')}>
            ×
          </button>
        </div>
        <h3 className="muted">{t(`theme.${p.theme}`)}</h3>
        <HostLink path={`/projects/${p.id}`}>{t('common.openInPaperclip')} ↗</HostLink>
      </div>
      <div className="t-body">
        <div className="bar" aria-label={t('project.byStage')}>
          {counts.map((c) => (
            <span key={c.s} style={{ width: `${(c.n / total) * 100}%`, background: STAGE_COLOR[c.s] }} title={`${stageLabel(c.s)}: ${c.n}`} />
          ))}
        </div>
        <div className="bar-legend">
          {counts.map((c) => (
            <span key={c.s}>
              <i style={{ background: STAGE_COLOR[c.s] }} />
              {stageLabel(c.s)} <b>{c.n}</b>
            </span>
          ))}
        </div>
        <h4>{t('project.workingNow', { n: crew.length })}</h4>
        {crew.length === 0 && <div className="muted">{t('project.nobody')}</div>}
        <div className="rows">
          {crew.map((a) => {
            const tk = data.ticketById.get(a.currentTicketId!);
            return (
              <div className="crewrow" key={a.id}>
                <AgentChip agent={a} onClick={() => st.selectAgent(a.id)} />
                {tk && (
                  <button type="button" className="link" onClick={() => st.selectTicket(tk.key)} title={tk.title}>
                    {tk.key} · {stageLabel(tk.stage)}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <h4>{t('project.tickets', { n: sorted.length })}</h4>
        <TicketTree data={data} items={sorted.map(flatOf)} viewId="project" filters defaultMode="main" empty={t('project.noTickets')} />
      </div>
    </>
  );
}

function Panel() {
  const data = useStore((s) => s.data);
  const kind = useStore((s) => (s.ticketKey ? 'ticket' : s.agentId ? 'agent' : s.projectId ? 'project' : null));
  const sel = useStore((s) => s.ticketKey ?? s.agentId ?? s.projectId);
  const ref = useRef<HTMLElement>(null);
  const [tall, setTall] = useState(false);
  useEffect(() => {
    ref.current?.scrollTo?.(0, 0);
  }, [sel]);
  if (!data || !kind) return null;
  return (
    <aside className={`card panel k-${kind}${tall ? ' tall' : ''}`} ref={ref} aria-live="polite">
      <button type="button" className="grip" onClick={() => setTall(!tall)} aria-label={tall ? t('panel.shrink') : t('panel.grow')} />
      {kind === 'ticket' ? <TicketPanel data={data} /> : kind === 'agent' ? <AgentPanel data={data} /> : <ProjectPanel data={data} />}
    </aside>
  );
}

function PerfBadge() {
  const [, force] = useState(0);
  useEffect(() => {
    const id = setInterval(() => force((n) => n + 1), 500);
    return () => clearInterval(id);
  }, []);
  const s = rt.stats;
  return (
    <div className="perf">
      {s.fps.toFixed(0)} fps · {s.frameMs.toFixed(1)} ms/frame · {s.calls} draw calls · {(s.triangles / 1000).toFixed(0)}k tris
    </div>
  );
}

export default function Hud() {
  const error = useStore((s) => s.error);
  const hasCompanies = useStore((s) => s.companies.length > 0);
  const inCompany = useStore((s) => !!s.companyId);
  return (
    <div className={`hud${inCompany ? ' in' : ''}`}>
      <TopBar />
      {!inCompany && hasCompanies && <div className="hint">{t('valley.hint')}</div>}
      <ProjectList />
      <Ticker />
      <Panel />
      {error && (
        <div className="card error" role="alert">
          {t(error)}
          <button type="button" className="link" onClick={() => void useStore.getState().refresh()}>
            {t('common.retry')}
          </button>
        </div>
      )}
      {flags.perf && <PerfBadge />}
    </div>
  );
}
