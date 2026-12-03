// Everything drawn over the canvas: top bar, project list, activity ticker and the side panel
// (ticket journey + conversation, agent and recent work, project). All strings go through i18n.
import { Suspense, lazy, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { closeDocs, docsEnabled, openDocs, slug as docSlug, useDocs } from '../docs/state';
import ModelChip, { currentModel } from '../ops/ModelChip';
import { modelLabel } from '../ops/models';
import { canWrite, setOpsCompany, useOps } from '../ops/state';
import { host } from '../host';
import { LOCALES, setLocale, stageLabel, t, useLocale, type Locale } from '../i18n';
import { useTime, type TimeMode, type TimeSpeed } from '../scene/daynight';
import { toggleFamilyGroup, useFamilyUi } from '../scene/family';
import { ALL_ROLE_LOOKS, STAGE_COLOR, companyColor, roleLook } from '../scene/palette';
import { rt } from '../scene/runtime';
import { useStore, type CompanyData } from '../state/store';
import TicketTree, { useLookup } from '../tree/Tree';
import { buildForest, completeFamily, flatOf, rootKeyOf, summaryText, useTreeExtra } from '../tree/model';
import type { Agent, FamilyNode, Hop, Stage, Ticket } from '../types';
import { clockTime, flags, params, servicesEnabled, timeAgo } from '../util/env';

// Chat, runs, actions, inbox and every write live in their own chunk: the 3D view never waits for them.
const OpsView = lazy(() => import('../ops/Panels'));
const LoginHintLazy = lazy(() => import('../ops/Panels').then((m) => ({ default: m.LoginHint })));
const opsFallback = <div className="muted">{'…'}</div>;
// Optional companion services (documents, workspace, deliverables, CAD viewers, voice): lazy chunks.
const voiceModule = () => import('../voice/Voice');
const VoicePanel = lazy(voiceModule);
const DocsPanel = lazy(() => import('../docs/Panel'));
const DocViewer = lazy(() => import('../docs/Viewer'));
const TicketDocs = lazy(() => import('../docs/TicketDocs'));

function LoginHint({ what }: { what: string }) {
  return (
    <Suspense fallback={opsFallback}>
      <LoginHintLazy what={what} />
    </Suspense>
  );
}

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
  const docsOpen = useDocs((s) => !!s.panel);
  const badges = useOps((s) => s.badges);
  const write = useOps(canWrite);
  const overlay = useOps((s) => s.overlay);
  // The badge counts exactly what the inbox lists: questions, approvals, tickets assigned to you.
  const waiting = useOps((s) => s.pending.length + s.mine) + (badges?.approvals ?? 0);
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
        {companyId && (
          <button type="button" className={`btn inbox-btn${overlay?.kind === 'inbox' ? ' on' : ''}`} onClick={() => useOps.getState().open(overlay?.kind === 'inbox' ? null : { kind: 'inbox' })} aria-label={`${t('ops.waiting')}: ${waiting}`} title={t('ops.waiting')}>
            <span className="ico">✉</span>
            <span className="t">{t('ops.waiting')}</span>
            {waiting > 0 && <b className="badge">{waiting}</b>}
          </button>
        )}
        {companyId && docsEnabled() && (
          <button type="button" className={`btn docs-btn${docsOpen ? ' on' : ''}`} onClick={() => (docsOpen ? closeDocs() : openDocs({ companyId, projectId: useStore.getState().projectId }))} title={t('ops.companyDocs')} aria-label={t('ops.docs')}>
            <span className="ico">🗂</span>
            <span className="t">{t('ops.docs')}</span>
          </button>
        )}
        {companyId && write && (
          <button type="button" className="btn new-btn" onClick={() => useOps.getState().open({ kind: 'new' })} title={t('ops.newTask')} aria-label={t('ops.newTask')}>
            <span className="ico">＋</span>
            <span className="t">{t('ops.newTask')}</span>
          </button>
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
function Family({ data, ticketKey, canCreate }: { data: CompanyData; ticketKey: string; canCreate: boolean }) {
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
  const write = useOps(canWrite) && canCreate;
  if (!chain.length && !kids.length && !write) return null;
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
      {(kids.length > 0 || write) && (
        <div className="fam-kids">
          <div className="fam-bar">
            {kids.length > 0 ? (
              <button type="button" className="fam-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? '▾' : '▸'} {t('family.subtasks', { n: kids.length })}
                {own ? <em> · {summaryText(own)}</em> : null}
              </button>
            ) : <span className="muted">★</span>}
            {write && (
              <button type="button" className="link" onClick={() => useOps.getState().open({ kind: 'new', parentKey: ticketKey, projectId: data.ticketByKey.get(ticketKey)?.projectId, agentId: data.ticketByKey.get(ticketKey)?.assigneeAgentId })}>
                + {t('ops.newTask')}
              </button>
            )}
          </div>
          {open && kids.length > 0 && (
            <div className="fam-tree">
              <TicketTree data={data} items={kids} viewId="subtasks" under={ticketKey} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type TabId = 'chat' | 'journey' | 'runs' | 'actions' | 'docs';

function TicketPanel({ data }: { data: CompanyData }) {
  const ticketKey = useStore((s) => s.ticketKey)!;
  const journey = useStore((s) => s.journey);
  const journeyState = useStore((s) => s.journeyState);
  const auth = useOps((s) => s.auth);
  const [tabChoice, setTab] = useState<TabId | null>(null);
  const st = useStore.getState();
  const tk: Ticket | undefined = data.ticketByKey.get(ticketKey) ?? (journey?.ticket.key === ticketKey ? journey.ticket : undefined);
  const project = tk ? data.projects.find((p) => p.id === tk.projectId) : undefined;
  const assignee = tk?.assigneeAgentId ? data.agentById.get(tk.assigneeAgentId) : undefined;
  const family = journey?.ticket.key === ticketKey ? (journey.family ?? []) : [];
  const inScene = !!tk && data.ticketById.has(tk.id);
  // Signed in: open on the conversation, like a chat. Otherwise the read-only journey.
  const tab: TabId = tabChoice ?? (auth === 'in' ? 'chat' : 'journey');
  const signedIn = auth === 'in' && !!tk;
  const tabs: TabId[] = ['chat', 'journey', 'runs', 'actions', 'docs'];
  return (
    <>
      {/* Header and tabs never scroll away; only the body below them does. */}
      <div className="t-top">
        {signedIn ? (
          <Suspense fallback={<div className="p-title"><span className="key">{ticketKey}</span></div>}>
            <OpsView view="head" data={data} issueId={tk.id} ticketKey={ticketKey} onTab={(x) => setTab(x as TabId)} onClose={() => st.clearSelection()} key={tk.id} />
          </Suspense>
        ) : (
          <>
            <div className="p-title">
              <span className="key">{ticketKey}</span>
              {tk && <StageChip stage={tk.stage} />}
              <button type="button" className="x" onClick={() => st.clearSelection()} aria-label={t('common.close')}>
                ×
              </button>
            </div>
            {tk ? <h3>{tk.title}</h3> : journeyState === 'error' ? <h3 className="muted">{t('ticket.notFound')}</h3> : <h3 className="muted">{t('common.loading')}</h3>}
          </>
        )}
        <HostLink path={`/issues/${ticketKey}`}>{t('common.openInPaperclip')} ↗</HostLink>
        <Family data={data} ticketKey={ticketKey} canCreate={signedIn} />
        <div className="tabs" role="tablist">
          {tabs.map((id) => (
            <button type="button" key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'cur' : ''} onClick={() => setTab(id)}>
              {t(`ticket.tab.${id}`)}
            </button>
          ))}
        </div>
      </div>
      <div className={`t-body tb-${tab}${signedIn && tab === 'chat' ? ' is-chat' : ''}`}>
        {tab !== 'journey' &&
          (!tk ? (
            <div className="muted">{t('common.loading')}</div>
          ) : auth !== 'in' ? (
            <LoginHint what={tab === 'chat' ? 'leer y escribir en la conversación' : tab === 'runs' ? 'ver las ejecuciones y sus resultados' : tab === 'docs' ? 'ver los documentos' : 'cambiar el ticket'} />
          ) : (
            <Suspense fallback={opsFallback}>
              {tab === 'chat' ? (
                <OpsView view="chat" data={data} issueId={tk.id} key={tk.id} />
              ) : tab === 'runs' ? (
                <OpsView view="runs" data={data} issueId={tk.id} ticketKey={ticketKey} />
              ) : tab === 'docs' ? (
                <TicketDocs data={data} issueId={tk.id} ticketKey={ticketKey} key={tk.id} />
              ) : (
                <OpsView view="actions" data={data} issueId={tk.id} ticketKey={ticketKey} />
              )}
            </Suspense>
          ))}
        {tab === 'journey' && (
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
  const auth = useOps((s) => s.auth);
  const a = data.agentById.get(agentId);
  if (!a) return <h3 className="muted">{t('agent.notFound')}</h3>;
  const look = roleLook(`${a.role} ${a.name}`);
  const current = a.currentTicketId ? data.ticketById.get(a.currentTicketId) : undefined;
  const recent = data.tickets
    .filter((tk) => tk.assigneeAgentId === a.id || tk.activeAgentIds.includes(a.id))
    .sort((x, y) => (x.updatedAt < y.updatedAt ? 1 : -1))
    .slice(0, 12);
  const boss = a.reportsToId ? data.agentById.get(a.reportsToId) : undefined;
  const reports = data.agents.filter((x) => x.reportsToId === a.id);
  const model = currentModel(a.id, a.model);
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
          <ModelChip agentId={a.id} agentName={a.name} snapshotModel={a.model} />
          <button type="button" className="x" onClick={() => st.clearSelection()} aria-label={t('common.close')}>
            ×
          </button>
        </div>
        <h3>{a.role}</h3>
        <HostLink path={`/agents/${a.id}`}>{t('common.openInPaperclip')} ↗</HostLink>
        {docsEnabled() && (
          <button type="button" className="link" onClick={() => openDocs({ companyId: data.company.id })}>
            🗂 {t('ops.companyDocs')}
          </button>
        )}
      </div>
      <div className="t-body tb-agent">
        <dl className="meta">
          <dt>{t('agent.uniform')}</dt>
          <dd>{t(`role.${look.id}`)}</dd>
          {model && (
            <>
              <dt>{t('ops.model')}</dt>
              <dd>
                {modelLabel(model)} <code className="mp-raw">{model}</code>
              </dd>
            </>
          )}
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
        {auth === 'in' ? (
          <Suspense fallback={opsFallback}>
            <OpsView view="agent" data={data} agentId={a.id} key={a.id} />
          </Suspense>
        ) : (
          <>
            {auth === 'out' && <LoginHint what="ver sus tareas completas, hablarle y darle trabajo" />}
            <h4>{t('agent.workingOn')}</h4>
            {current ? (
              <TicketRow k={current.key} title={current.title} stage={current.stage} />
            ) : (
              <div className="muted">{a.state === 'working' ? t('agent.workingElsewhere') : t('agent.resting')}</div>
            )}
            <h4>{t('agent.recentWork')}</h4>
            {recent.length === 0 && <div className="muted">{t('agent.noWork')}</div>}
            <div className="rows">
              {recent.map((w) => (
                <TicketRow key={w.id} k={w.key} title={w.title} stage={w.stage} />
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

/* ───────────────────────────── Project panel ───────────────────────────── */

function ProjectDocsButton({ data, projectId, name }: { data: CompanyData; projectId: string; name: string }) {
  const n = useDocs((s) => s.counts[data.company.id]?.[docSlug(name)] ?? 0);
  return (
    <button type="button" className="btn-soft wide" onClick={() => openDocs({ companyId: data.company.id, projectId })}>
      🗂 {t('ops.projectDocs')}
      {n ? ` (${n})` : ''}
    </button>
  );
}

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
        {docsEnabled() && <ProjectDocsButton data={data} projectId={projectId} name={p.name} />}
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
  const overlay = useOps((s) => s.overlay);
  const ref = useRef<HTMLElement>(null);
  const [tall, setTall] = useState(false);
  useEffect(() => {
    ref.current?.scrollTo?.(0, 0);
  }, [sel, overlay?.kind]);
  // Keyboard-safe bottom sheet: when the on-screen keyboard shrinks the visual viewport, lift the sheet above it.
  useEffect(() => {
    const vv = window.visualViewport;
    // Scoped to the plugin root (the stylesheet maps `html.kb-open` to `.a3d-root.kb-open`).
    const rootEl = document.querySelector<HTMLElement>('.a3d-root');
    if (!vv || !rootEl) return;
    const apply = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      rootEl.style.setProperty('--kb', `${Math.round(kb)}px`);
      rootEl.classList.toggle('kb-open', kb > 80);
    };
    apply();
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
    return () => {
      vv.removeEventListener('resize', apply);
      vv.removeEventListener('scroll', apply);
      rootEl.classList.remove('kb-open');
    };
  }, []);
  if (!data || (!kind && !overlay)) return null;
  return (
    <aside className={`card panel k-${overlay ? `ov-${overlay.kind}` : kind}${tall ? ' tall' : ''}`} ref={ref} aria-live="polite">
      <button type="button" className="grip" onClick={() => setTall(!tall)} aria-label={tall ? t('panel.shrink') : t('panel.grow')} />
      {overlay ? (
        <Suspense fallback={opsFallback}>
          <OpsView view="overlay" data={data} overlay={overlay} key={overlay.kind === 'run' ? overlay.runId : overlay.kind} />
        </Suspense>
      ) : kind === 'ticket' ? (
        <TicketPanel data={data} />
      ) : kind === 'agent' ? (
        <AgentPanel data={data} />
      ) : (
        <ProjectPanel data={data} />
      )}
    </aside>
  );
}

function Toast() {
  const toast = useOps((s) => s.toast);
  if (!toast) return null;
  return (
    <div className={`card toast${toast.error ? ' bad' : ''}`} role={toast.error ? 'alert' : 'status'}>
      <span>{toast.text}</span>
      {toast.action && (
        <button
          type="button"
          className="link"
          onClick={() => {
            toast.action!.run();
            useOps.setState({ toast: null });
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button type="button" className="x" onClick={() => useOps.setState({ toast: null })} aria-label={t('ops.closeToast')}>
        ×
      </button>
    </div>
  );
}

/** The voice assistant (optional service). Nothing of it loads until the mic is first used. */
function VoiceDock() {
  const [open, setOpen] = useState(false);
  const mod = useRef<Awaited<ReturnType<typeof voiceModule>> | null>(null);
  const [phase, setPhase] = useState('idle');
  useEffect(() => {
    if (!open) return;
    let off: (() => void) | undefined;
    void import('../voice/engine').then((e) => {
      setPhase(e.useVoice.getState().phase);
      off = e.useVoice.subscribe((s) => setPhase(s.phase));
    });
    return () => off?.();
  }, [open]);
  const down = () => {
    if (!open) {
      setOpen(true);
      void voiceModule().then((m) => {
        mod.current = m;
        m.micDown();
        m.micUp();
      });
      return;
    }
    mod.current?.micDown();
  };
  const [big, setBig] = useState(() => params.get('a3d-voice') === '1' && !flags.readonly);
  return (
    <div className={`voice-dock${open ? ' open' : ''}`}>
      {big && !open && (
        <button
          type="button"
          className="voice-start"
          onClick={() => {
            setBig(false);
            down();
          }}
        >
          <b>🎙 Tocar para empezar</b>
          <span>Luna te escucha en modo conversación. Di «Luna, silencio» para pausar o «terminar» para acabar.</span>
        </button>
      )}
      {open && (
        <Suspense fallback={null}>
          <VoicePanel
            onClose={() => {
              setOpen(false);
              setPhase('idle');
            }}
          />
        </Suspense>
      )}
      <button
        type="button"
        className={`mic ph-${open ? phase : 'idle'}`}
        aria-label={t('ops.talk')}
        title={t('ops.talk')}
        onPointerDown={(e) => {
          e.preventDefault();
          down();
        }}
        onPointerUp={() => open && mod.current?.micUp()}
        onPointerLeave={() => open && phase === 'listening' && mod.current?.micUp()}
        onKeyDown={(e) => {
          if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
            e.preventDefault();
            down();
          }
        }}
        onKeyUp={(e) => {
          if (e.key === ' ' || e.key === 'Enter') mod.current?.micUp();
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
          <path fill="currentColor" d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 0 0-7 0v6A3.5 3.5 0 0 0 12 15Zm6-3.5a1 1 0 1 0-2 0 4 4 0 0 1-8 0 1 1 0 1 0-2 0 6 6 0 0 0 5 5.91V20H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-2.59a6 6 0 0 0 5-5.91Z" />
        </svg>
      </button>
    </div>
  );
}

/** Documents panel and reader (lazy), plus drag-and-drop of files anywhere on the scene. */
function DocsLayer() {
  const panel = useDocs((s) => !!s.panel);
  const viewer = useDocs((s) => !!s.viewer);
  const [drag, setDrag] = useState(false);
  const companyId = useStore((s) => s.companyId);
  const auth = useOps((s) => s.auth);
  const version = useDocs((s) => s.version);
  const loaded = useStore((s) => s.data?.company.id === s.companyId);
  const on = docsEnabled();
  // How many documents each project has (project panel), refreshed after every change.
  useEffect(() => {
    if (!on || !companyId || auth !== 'in' || !loaded) return;
    let alive = true;
    void import('../docs/api')
      .then(({ getDocs }) => getDocs().tree(companyId))
      .then((tree) => {
        if (!alive) return;
        const counts: Record<string, number> = {};
        const delivered: Record<string, number> = {};
        for (const i of tree.items) {
          if (i.archived) continue;
          if (i.deliverable && i.ticket) delivered[i.ticket] = (delivered[i.ticket] ?? 0) + 1;
          else counts[i.project] = (counts[i.project] ?? 0) + 1;
        }
        useDocs.setState((s) => ({ counts: { ...s.counts, [companyId]: counts }, delivered: { ...s.delivered, [companyId]: delivered } }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [on, companyId, auth, version, loaded]);
  useEffect(() => {
    if (!on || !companyId || auth !== 'in') return;
    const id = setInterval(() => {
      if (!document.hidden && (useDocs.getState().panel || useStore.getState().ticketKey)) useDocs.setState((s) => ({ version: s.version + 1 }));
    }, 20_000);
    return () => clearInterval(id);
  }, [on, companyId, auth]);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!on) return;
    // Listen on the plugin root only: Paperclip's own drag-and-drop elsewhere on the page is left alone.
    const el = (root.current?.closest('.a3d-root') as HTMLElement | null) ?? null;
    if (!el) return;
    let depth = 0;
    const has = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const can = () => !!useStore.getState().companyId && canWrite(useOps.getState());
    const enter = (e: DragEvent) => {
      if (has(e) && can()) {
        depth++;
        setDrag(true);
      }
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setDrag(false);
    };
    const over = (e: DragEvent) => {
      if (has(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      depth = 0;
      setDrag(false);
      if (!has(e)) return;
      e.preventDefault();
      const st = useStore.getState();
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!st.companyId || !files.length || !can()) return;
      const cur = useDocs.getState().panel;
      openDocs({ companyId: st.companyId, projectId: cur?.projectId ?? st.projectId ?? (st.ticketKey ? st.data?.ticketByKey.get(st.ticketKey)?.projectId : null), ticketKey: cur?.ticketKey ?? st.ticketKey, tab: 'docs' }, files);
    };
    el.addEventListener('dragenter', enter);
    el.addEventListener('dragleave', leave);
    el.addEventListener('dragover', over);
    el.addEventListener('drop', drop);
    return () => {
      el.removeEventListener('dragenter', enter);
      el.removeEventListener('dragleave', leave);
      el.removeEventListener('dragover', over);
      el.removeEventListener('drop', drop);
    };
  }, [on]);
  return (
    <div ref={root} style={{ display: 'contents' }}>
      {drag && (
        <div className="drop-veil" aria-hidden="true">
          <span>{t('ops.dropHere')}</span>
        </div>
      )}
      <Suspense fallback={null}>
        {panel && on && <DocsPanel />}
        {viewer && <DocViewer />}
      </Suspense>
    </div>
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
  const companyId = useStore((s) => s.companyId);
  useEffect(() => setOpsCompany(companyId), [companyId]);
  return (
    <div className={`hud${inCompany ? ' in' : ''}`}>
      <TopBar />
      {!inCompany && hasCompanies && <div className="hint">{t('valley.hint')}</div>}
      <ProjectList />
      <Ticker />
      <Panel />
      <DocsLayer />
      <Toast />
      {servicesEnabled() && <VoiceDock />}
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
