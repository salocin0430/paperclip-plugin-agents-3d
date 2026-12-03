// Client-side interpolation. The network only tells us *what* changed; this turns state changes into
// motion (tickets sliding between stations, agents walking to their work) with no per-frame network.
import * as THREE from 'three';
import type { Agent, AgentState, Stage, Ticket } from '../types';
import type { CompanyData } from '../state/store';
import { hash } from '../util/env';
import { clamp01, dampAngle, easeInOut } from './geo';
import { GENERAL_ZONE_ID, STATION_STAGES, stationSlots, ticketOrder, zoneIdOf, type CompanyLayout, type StationStage, type TicketKind, type ZoneLayout } from './layout';
import { roleLook, type RoleLook } from './palette';

export interface TicketEnt {
  id: string;
  key: string;
  /** Main ticket (no parent): drawn larger, with a gold star. */
  main: boolean;
  kind: TicketKind;
  zoneId: string;
  stage: Stage;
  x: number; y: number; z: number; ry: number; scale: number;
  fx: number; fy: number; fz: number; fry: number; fs: number;
  tx: number; ty: number; tz: number; try_: number; ts: number;
  t: number; dur: number; arc: number;
  /** rest: parked. move: travelling. depart: leaving through the zone exit. leave: being removed. */
  mode: 'rest' | 'move' | 'depart' | 'leave';
  /** After reaching the exit, where the ticket reappears (its "done" slot). */
  after: { x: number; y: number; z: number; ry: number; s: number } | null;
  standX: number; standZ: number; standRy: number;
  /** Being worked on right now (sparkles). */
  active: boolean;
  tint: THREE.Color;
  index: number;
  dirty: boolean;
  blocked: boolean;
}

export interface AgentEnt {
  id: string;
  name: string;
  role: string;
  look: RoleLook;
  state: AgentState;
  x: number; z: number; ry: number;
  /** Height of the floor it stands on (offices have a raised wooden floor). */
  y: number;
  /** Seconds left of the little jump it does when one of its gifts is delivered. */
  cheer: number;
  tx: number; tz: number; tRy: number;
  ty: number;
  homeX: number; homeZ: number; homeRy: number;
  mode: 'idle' | 'walk' | 'work';
  wantWork: boolean;
  speed: number;
  phase: number;
  /** Seconds until an idle agent takes a little stroll around the crew plaza. */
  stroll: number;
  index: number;
  ticketId: string | null;
}

const TAU = Math.PI * 2;
const _paper = new THREE.Color();
/** The project's paper colour, a touch lighter or darker per gift so a pile does not look like one block. */
function paperOf(zone: ZoneLayout, key: string): THREE.Color {
  const h = hash(key);
  return _paper.set(zone.paper).offsetHSL(((h >> 4) % 5 - 2) * 0.012, 0, ((h >> 8) % 7 - 3) * 0.04).clone();
}

const SHAPES: TicketKind[] = ['gift_a', 'gift_b', 'gift_c'];

/** Gifts come in three shapes; which one a ticket gets is stable per key. Paper colour comes from its project. */
function kindFor(_zone: ZoneLayout, key: string): TicketKind {
  return SHAPES[hash(key) % 3]!;
}

export class CompanySim {
  tickets = new Map<string, TicketEnt>();
  agents = new Map<string, AgentEnt>();
  /** Tickets grouped per kind in instance order; rebuilt on every sync. */
  byKind: Record<TicketKind, TicketEnt[]> = { gift_a: [], gift_b: [], gift_c: [] };
  agentList: AgentEnt[] = [];
  /** Incremented when instance order/count changes so batches re-upload everything. */
  epoch = 0;
  /** Number of "done" transitions seen live; ambient departures consume this. */
  departures = 0;
  moving = false;
  private first = true;
  time = 0;

  constructor(public layout: CompanyLayout) {}

  sync(data: CompanyData): void {
    const L = this.layout;
    const initial = this.first;
    this.first = false;

    // ── Tickets: group per zone/station, assign slots.
    const groups = new Map<string, Ticket[]>();
    const seen = new Set<string>();
    for (const t of data.tickets) {
      if (t.stage === 'cancelled') continue;
      const zid = zoneIdOf(t.projectId, L);
      const k = `${zid}|${t.stage}`;
      let g = groups.get(k);
      if (!g) groups.set(k, (g = []));
      g.push(t);
    }
    for (const zone of L.zones) {
      for (const stage of STATION_STAGES) {
        const g = groups.get(`${zone.id}|${stage}`);
        if (!g) continue;
        g.sort(ticketOrder);
        const slots = stationSlots(zone, stage, g.length);
        for (let i = 0; i < g.length; i++) this.placeTicket(g[i]!, zone, stage, slots[i]!, initial);
        for (const t of g) seen.add(t.id);
      }
    }
    // Cancelled or no longer in the snapshot: tow away to the zone edge and remove.
    for (const e of this.tickets.values()) {
      if (seen.has(e.id) || e.mode === 'leave') continue;
      const zone = L.zoneById.get(e.zoneId) ?? L.zones[0]!;
      this.startMove(e, zone.cancel.x, 0, zone.cancel.z, e.ry + 1.2, 0.001, 0);
      e.mode = 'leave';
      e.stage = 'cancelled';
    }

    for (const k of Object.keys(this.byKind) as TicketKind[]) this.byKind[k] = [];
    for (const e of this.tickets.values()) {
      const list = this.byKind[e.kind];
      e.index = list.length;
      e.dirty = true;
      list.push(e);
    }

    // ── Agents.
    const sorted = [...data.agents].sort((a, b) => (a.id < b.id ? -1 : 1));
    const live = new Set<string>();
    const perTicket = new Map<string, number>();
    sorted.forEach((a, i) => {
      live.add(a.id);
      const home = L.crew.slots[i % L.crew.slots.length]!;
      let e = this.agents.get(a.id);
      if (!e) {
        e = {
          id: a.id, name: a.name, role: a.role, look: roleLook(`${a.role} ${a.name}`), state: a.state,
          x: home.x, z: home.z, ry: home.ry, y: 0, cheer: 0, tx: home.x, tz: home.z, tRy: home.ry, ty: 0,
          homeX: home.x, homeZ: home.z, homeRy: home.ry,
          mode: 'idle', wantWork: false, speed: 6, phase: (hash(a.id) % 628) / 100, stroll: 4 + (hash(a.id) % 2000) / 100, index: i, ticketId: null,
        };
        this.agents.set(a.id, e);
      }
      e.name = a.name;
      e.role = a.role;
      e.state = a.state;
      e.homeX = home.x; e.homeZ = home.z; e.homeRy = home.ry;
      e.index = i;
      this.assignAgent(e, a, perTicket, initial);
    });
    for (const id of [...this.agents.keys()]) if (!live.has(id)) this.agents.delete(id);
    this.agentList = sorted.map((a) => this.agents.get(a.id)!);
    this.epoch++;
    this.moving = true;
  }

  private assignAgent(e: AgentEnt, a: Agent, perTicket: Map<string, number>, initial: boolean): void {
    const t = a.state === 'working' && a.currentTicketId ? this.tickets.get(a.currentTicketId) : undefined;
    let tx = e.homeX, tz = e.homeZ, tRy = e.homeRy;
    let targetY = 0;
    e.wantWork = false;
    e.ticketId = null;
    if (t && t.mode !== 'leave') {
      // Several agents on one ticket fan out around it.
      const k = perTicket.get(t.id) ?? 0;
      perTicket.set(t.id, k + 1);
      const ang = t.standRy + k * 1.25;
      const dx = t.standX - t.tx, dz = t.standZ - t.tz;
      const r = Math.hypot(dx, dz) || 1.5;
      if (k === 0) { tx = t.standX; tz = t.standZ; tRy = t.standRy; }
      else { tx = t.tx - Math.sin(ang) * r; tz = t.tz - Math.cos(ang) * r; tRy = ang; }
      e.wantWork = true;
      e.ticketId = t.id;
      targetY = t.ty > 1.2 && t.stage === 'in_progress' ? 0.42 : 0;
    }
    e.ty = targetY;
    if (initial) {
      e.y = targetY;
      e.x = tx; e.z = tz; e.ry = tRy;
      e.mode = e.wantWork ? 'work' : 'idle';
    }
    if (Math.abs(tx - e.tx) > 0.01 || Math.abs(tz - e.tz) > 0.01 || initial) {
      e.tx = tx; e.tz = tz; e.tRy = tRy;
      const d = Math.hypot(tx - e.x, tz - e.z);
      if (d > 0.25) {
        e.mode = 'walk';
        // Long hauls are hurried so nobody takes more than ~7 s to reach a station.
        e.speed = Math.max(5.5, d / 7);
      } else e.mode = e.wantWork ? 'work' : 'idle';
    } else if (e.mode !== 'walk') e.mode = e.wantWork ? 'work' : 'idle';
  }

  private placeTicket(t: Ticket, zone: ZoneLayout, stage: StationStage, slot: ReturnType<typeof stationSlots>[number], initial: boolean): void {
    let e = this.tickets.get(t.id);
    if (!e) {
      e = {
        id: t.id, key: t.key, main: !t.parentKey, kind: kindFor(zone, t.key), zoneId: zone.id, stage: t.stage,
        x: slot.x, y: slot.y, z: slot.z, ry: slot.ry, scale: slot.scale,
        fx: 0, fy: 0, fz: 0, fry: 0, fs: 1, tx: slot.x, ty: slot.y, tz: slot.z, try_: slot.ry, ts: slot.scale,
        t: 1, dur: 1, arc: 0, mode: 'rest', after: null,
        standX: slot.standX, standZ: slot.standZ, standRy: slot.standRy,
        active: t.activeAgentIds.length > 0, tint: paperOf(zone, t.key), index: 0, dirty: true, blocked: stage === 'blocked',
      };
      this.tickets.set(t.id, e);
      if (!initial) {
        // New ticket: rolls in from the zone's left edge.
        e.x = zone.cx - 31; e.z = slot.z; e.y = 0; e.scale = 0.01;
        this.startMove(e, slot.x, slot.y, slot.z, slot.ry, slot.scale, 0);
      }
      return;
    }
    const stageChanged = e.stage !== t.stage;
    const zoneChanged = e.zoneId !== zone.id;
    e.kind = kindFor(zone, t.key);
    e.zoneId = zone.id;
    e.standX = slot.standX; e.standZ = slot.standZ; e.standRy = slot.standRy;
    e.blocked = stage === 'blocked';
    e.active = t.activeAgentIds.length > 0 && stage !== 'done';
    e.tint.copy(paperOf(zone, t.key));
    if (stageChanged && stage === 'done' && !zoneChanged && e.mode !== 'leave') {
      // Done: carried to the sleigh at the portal, then rests with the delivered ones under the tree.
      e.stage = t.stage;
      e.after = { x: slot.x, y: slot.y, z: slot.z, ry: slot.ry, s: slot.scale };
      this.startMove(e, zone.exit.x, 1.9, zone.exit.z, Math.atan2(zone.exit.dx, zone.exit.dz), 0.8, 2.2);
      e.mode = 'depart';
      this.departures++;
      // Whoever had it celebrates.
      for (const a of this.agents.values()) if (a.ticketId === e.id || t.assigneeAgentId === a.id) a.cheer = 1.6;
      return;
    }
    e.stage = t.stage;
    if (e.mode === 'depart') {
      if (e.after) e.after = { x: slot.x, y: slot.y, z: slot.z, ry: slot.ry, s: slot.scale };
      return;
    }
    if (e.mode === 'leave') e.mode = 'rest';
    if (Math.abs(e.tx - slot.x) > 0.01 || Math.abs(e.tz - slot.z) > 0.01 || Math.abs(e.ts - slot.scale) > 0.01 || Math.abs(e.ty - slot.y) > 0.01) {
      const d = Math.hypot(slot.x - e.x, slot.z - e.z);
      this.startMove(e, slot.x, slot.y, slot.z, slot.ry, slot.scale, stageChanged || zoneChanged ? Math.min(3, 0.8 + d * 0.06) : 0);
    }
  }

  private startMove(e: TicketEnt, x: number, y: number, z: number, ry: number, s: number, arc: number): void {
    e.fx = e.x; e.fy = e.y; e.fz = e.z; e.fry = e.ry; e.fs = e.scale;
    e.tx = x; e.ty = y; e.tz = z; e.try_ = ry; e.ts = s;
    const d = Math.hypot(x - e.x, z - e.z);
    e.dur = Math.min(4, Math.max(0.6, d / 11));
    e.t = 0;
    e.arc = arc;
    if (e.mode === 'rest') e.mode = 'move';
    this.moving = true;
  }

  /** Advances all motion. Returns true while anything is still travelling. */
  update(dt: number): boolean {
    this.time += dt;
    let moving = false;

    for (const e of this.tickets.values()) {
      if (e.mode === 'rest') {
        // Batches have had a full frame to pick the last change up.
        e.dirty = false;
        continue;
      }
      moving = true;
      e.dirty = true;
      e.t = Math.min(1, e.t + dt / e.dur);
      const k = easeInOut(e.t);
      e.x = e.fx + (e.tx - e.fx) * k;
      e.z = e.fz + (e.tz - e.fz) * k;
      e.y = e.fy + (e.ty - e.fy) * k + Math.sin(Math.PI * k) * e.arc;
      e.ry = e.fry + (e.try_ - e.fry) * k;
      e.scale = e.fs + (e.ts - e.fs) * k;
      if (e.t < 1) continue;
      if (e.mode === 'move') e.mode = 'rest';
      else if (e.mode === 'leave') this.tickets.delete(e.id), this.reindex();
      else if (e.mode === 'depart') {
        if (e.after && e.scale > 0.02 && !(Math.abs(e.x - e.after.x) < 0.01 && Math.abs(e.z - e.after.z) < 0.01)) {
          // Phase 2: slips out through the exit and shrinks away…
          const zone = this.layout.zoneById.get(e.zoneId);
          const dx = zone ? zone.exit.dx : 0, dz = zone ? zone.exit.dz : -1;
          // …rides off on the sleigh through the portal, shrinking into a sparkle…
          e.fx = e.x; e.fy = e.y; e.fz = e.z; e.fry = e.ry; e.fs = e.scale;
          e.tx = e.x + dx * 4.5; e.tz = e.z + dz * 4.5; e.ty = e.y + 1.2; e.ts = 0.01;
          e.t = 0; e.dur = 1.1; e.arc = 0;
        } else if (e.after) {
          // Phase 3: …and pops back in at its "done" slot.
          const a = e.after;
          e.after = null;
          e.x = a.x; e.y = a.y; e.z = a.z; e.ry = a.ry; e.scale = 0.01;
          e.fx = a.x; e.fy = a.y; e.fz = a.z; e.fry = a.ry; e.fs = 0.01;
          e.tx = a.x; e.ty = a.y; e.tz = a.z; e.try_ = a.ry; e.ts = a.s;
          e.t = 0; e.dur = 0.5; e.arc = 0.6;
        } else e.mode = 'rest';
      }
    }

    for (const e of this.agentList) {
      if (e.cheer > 0) { e.cheer = Math.max(0, e.cheer - dt); moving = true; }
      // Step up onto the office floor only once it has (nearly) arrived.
      const wantY = e.mode === 'walk' && Math.hypot(e.tx - e.x, e.tz - e.z) > 2.2 ? 0 : e.ty;
      if (Math.abs(wantY - e.y) > 0.005) e.y += (wantY - e.y) * Math.min(1, dt * 8);
      if (e.mode === 'walk') {
        moving = true;
        const dx = e.tx - e.x, dz = e.tz - e.z;
        const d = Math.hypot(dx, dz);
        const step = e.speed * dt;
        if (d <= step) {
          e.x = e.tx; e.z = e.tz;
          e.mode = e.wantWork ? 'work' : 'idle';
        } else {
          e.x += (dx / d) * step; e.z += (dz / d) * step;
          e.ry = dampAngle(e.ry, Math.atan2(dx, dz), 10, dt);
        }
      } else {
        if (Math.abs(((e.tRy - e.ry + Math.PI) % TAU + TAU) % TAU - Math.PI) > 0.01) e.ry = dampAngle(e.ry, e.tRy, 6, dt);
        if (e.mode === 'idle' && e.state === 'idle') {
          // Idle crew is never frozen: every so often someone strolls a few steps and comes back.
          e.stroll -= dt;
          if (e.stroll <= 0) {
            const h = hash(e.id + Math.floor(this.time));
            e.stroll = 9 + (h % 1600) / 100;
            const away = Math.hypot(e.x - e.homeX, e.z - e.homeZ) > 0.5;
            e.tx = away ? e.homeX : e.homeX + ((h % 61) / 10 - 3);
            e.tz = away ? e.homeZ : e.homeZ + (((h >> 6) % 41) / 10 - 1.2);
            e.tRy = away ? e.homeRy : ((h >> 3) % 628) / 100;
            e.speed = 2.4;
            e.mode = 'walk';
          }
        }
      }
    }
    this.moving = moving;
    return moving;
  }

  private reindex(): void {
    for (const k of Object.keys(this.byKind) as TicketKind[]) this.byKind[k] = [];
    for (const e of this.tickets.values()) {
      const list = this.byKind[e.kind];
      e.index = list.length;
      e.dirty = true;
      list.push(e);
    }
    this.epoch++;
  }

  ticketByKey(key: string): TicketEnt | undefined {
    for (const e of this.tickets.values()) if (e.key === key) return e;
    return undefined;
  }
}

export { clamp01, GENERAL_ZONE_ID };
