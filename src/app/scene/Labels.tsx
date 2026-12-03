// DOM labels over the canvas. A small pool of elements is positioned every rendered frame; which
// entities get a label is decided by distance (LOD): far = nothing, near = name/key, selection = always.
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { useStore } from '../state/store';
import { isMobile } from '../util/env';
import { AGENT_HEIGHT } from './figures';
import { STAGE_COLOR } from './palette';
import { t as tr } from '../i18n';
import { rt, type LabelDef } from './runtime';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const _v = new THREE.Vector3();

interface Live {
  el: HTMLDivElement;
  html: string;
  def: LabelDef;
  used: number;
  shown: boolean;
}

const MAX_AGENTS = isMobile ? 10 : 22;
const MAX_TICKETS = isMobile ? 10 : 26;

export function Labels() {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const pool = useRef(new Map<string, Live>());
  const frame = useRef(0);
  const dynamic = useRef<LabelDef[]>([]);

  useEffect(() => {
    const map = pool.current;
    return () => {
      for (const l of map.values()) l.el.remove();
      map.clear();
    };
  }, []);

  useFrame(() => {
    const host = rt.labelHost;
    if (!host) return;
    const st = useStore.getState();
    const f = ++frame.current;
    const cam = camera.position;

    // Re-pick which moving entities deserve a label a few times per second, not every frame.
    if (f % 8 === 1) {
      const list: LabelDef[] = [];
      const sim = rt.sim;
      if (sim && !st.embed) {
        const agents: Array<{ d: number; def: LabelDef }> = [];
        for (const a of sim.agentList) {
          const d = Math.hypot(a.x - cam.x, a.z - cam.z, cam.y);
          const focus = rt.focusAgents.has(a.id) || st.agentId === a.id;
          if (!focus && d > 135) continue;
          agents.push({
            d: focus ? 0 : a.mode === 'work' ? d * 0.6 : d,
            def: {
              id: `a:${a.id}`, kind: 'agent', x: a.x, y: a.y + AGENT_HEIGHT + 0.9, z: a.z, maxDist: 0,
              cls: `${a.state}${focus ? ' focus' : ''}`,
              html: `<u style="background:${a.look.vest}"></u>${esc(a.name)}`,
              onClick: () => useStore.getState().selectAgent(a.id),
            },
          });
        }
        agents.sort((x, y) => x.d - y.d);
        for (const a of agents.slice(0, MAX_AGENTS + rt.focusAgents.size)) list.push(a.def);

        const tickets: Array<{ d: number; def: LabelDef }> = [];
        for (const e of sim.tickets.values()) {
          if (e.mode === 'leave') continue;
          const d = Math.hypot(e.x - cam.x, e.z - cam.z, cam.y);
          const focus = rt.focusTickets.has(e.id);
          const active = e.stage === 'in_progress' || e.stage === 'in_review' || e.stage === 'blocked';
          // Active work is labelled from farther away than the queues.
          if (!focus && d > (active ? 100 : 52)) continue;
          const h = 1.6;
          tickets.push({
            // Main tickets get their label before their subtasks do.
            d: focus ? 0 : (active ? d * 0.5 : d) * (e.main ? 0.55 : 1),
            def: {
              id: `t:${e.id}`, kind: 'ticket', x: e.x, y: e.y + h * e.scale + 0.5, z: e.z, maxDist: 0,
              cls: `${e.key === st.ticketKey ? 'sel' : focus ? 'focus' : ''}`,
              html: `<u style="background:${STAGE_COLOR[e.stage]}"></u>${e.main ? '<i class="lb-star">★</i>' : ''}${esc(e.key)}`,
              onClick: () => useStore.getState().selectTicket(e.key),
            },
          });
        }
        tickets.sort((x, y) => x.d - y.d);
        for (const t of tickets.slice(0, MAX_TICKETS + Math.min(24, rt.focusTickets.size))) list.push(t.def);
      } else if (sim && st.embed) {
        // Embed mode: minimal labels — only the selection.
        for (const id of rt.focusTickets) {
          const e = sim.tickets.get(id);
          if (e && e.key === st.ticketKey) list.push({ id: `t:${e.id}`, kind: 'ticket', x: e.x, y: e.y + 2.4, z: e.z, maxDist: 0, cls: 'sel', html: esc(e.key) });
        }
      }
      // "?" bubbles: a ticket or agent waiting on a viewer's answer is flagged at any zoom level.
      if (sim && (rt.waitingTickets.size || rt.waitingAgents.size)) {
        for (const [id] of rt.waitingTickets) {
          const e = sim.tickets.get(id);
          if (!e || e.mode === 'leave') continue;
          const h = 1.6;
          list.push({ id: `q:${e.id}`, kind: 'ask', x: e.x, y: e.y + h * e.scale + 2.6, z: e.z, maxDist: 0, html: `?<span>${esc(e.key)}</span>`, onClick: () => useStore.getState().selectTicket(e.key) });
        }
        for (const id of rt.waitingAgents) {
          const a = sim.agents.get(id);
          if (a) list.push({ id: `q:${a.id}`, kind: 'ask', x: a.x, y: AGENT_HEIGHT + 2.6, z: a.z, maxDist: 0, html: `?<span>${esc(a.name)}</span>`, onClick: () => useStore.getState().selectAgent(a.id) });
        }
      }
      dynamic.current = list;
    } else {
      // Follow moving entities between re-picks.
      const sim = rt.sim;
      if (sim) {
        for (const d of dynamic.current) {
          const id = d.id.slice(2);
          if (d.kind === 'ask') {
            const e = sim.tickets.get(id) ?? sim.agents.get(id);
            if (e) { d.x = e.x; d.z = e.z; }
          } else if (d.kind === 'agent') {
            const a = sim.agents.get(id);
            if (a) { d.x = a.x; d.z = a.z; }
          } else if (d.kind === 'ticket') {
            const e = sim.tickets.get(id);
            if (e) { d.x = e.x; d.z = e.z; }
          }
        }
      }
    }

    const map = pool.current;
    const w = size.width, h = size.height;
    const place = (def: LabelDef) => {
      if (st.embed && def.kind === 'station') return;
      _v.set(def.x, def.y, def.z);
      if (def.maxDist && _v.distanceTo(cam) > def.maxDist) return;
      _v.project(camera);
      if (_v.z > 1 || _v.z < -1 || _v.x < -1.15 || _v.x > 1.15 || _v.y < -1.2 || _v.y > 1.2) return;
      let live = map.get(def.id);
      if (!live) {
        const el = document.createElement('div');
        host.appendChild(el);
        live = { el, html: '', def, used: 0, shown: false };
        el.addEventListener('click', (ev) => {
          const l = map.get(def.id);
          if (l?.def.onClick) {
            ev.stopPropagation();
            l.def.onClick();
          }
        });
        map.set(def.id, live);
      }
      live.def = def;
      const cls = `lb lb-${def.kind}${def.cls ? ` ${def.cls}` : ''}${def.onClick ? ' click' : ''}`;
      if (live.el.className !== cls) live.el.className = cls;
      if (live.html !== def.html) {
        live.html = def.html;
        live.el.innerHTML = def.html;
      }
      const x = Math.round((_v.x * 0.5 + 0.5) * w);
      const y = Math.round((-_v.y * 0.5 + 0.5) * h);
      live.el.style.transform = `translate3d(${x}px,${y}px,0)`;
      if (!live.shown) {
        live.el.style.display = '';
        live.shown = true;
      }
      live.used = f;
    };
    for (const d of rt.staticLabels) place(d);
    for (const d of dynamic.current) place(d);
    // Route stops last: a stop on a ticket replaces that ticket's plain key label (same id).
    for (const d of rt.routeLabels) place(d);
    for (const [id, live] of map) {
      if (live.used === f) continue;
      if (live.shown) {
        live.el.style.display = 'none';
        live.shown = false;
      }
      // Recycle elements that have been off-screen for a while.
      if (f - live.used > 600) {
        live.el.remove();
        map.delete(id);
      }
    }
  });
  return null;
}

/** Localised agent state word for labels and panels. */
export const stateLabel = (s: string): string => tr(`agentState.${s}`);
