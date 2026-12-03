// Level 2/3: a company's village. An office per project, tickets as wrapped gifts, the crew, journey routes.
// This module is lazy-loaded the first time a company is entered.
import { FamilyFx, setHoveredTicket } from './family';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useStore, type CompanyData } from '../state/store';
import type { FamilyNode, Stage, Ticket, TicketJourney } from '../types';
import { isMobile } from '../util/env';
import { useTime } from './daynight';
import { getTemplate, useAssets } from './assets';
import { Figures } from './figures';
import { sky } from './daynight';
import { ChimneySmoke, Fireflies, LightPools, NearLights, SleighFlyby, SnowGround, poolTexture } from './forest';
import { glowMaterial } from './geo';
import { GENERAL_ZONE_ID, STATION_STAGES, TICKET_KINDS, ZONE_D, ZONE_W, companyLayout, zoneIdOf, type CompanyLayout, type StationStage, type TicketKind, type ZoneLayout } from './layout';
import { P, STAGE_COLOR, companyColor } from './palette';
import { t as tr } from '../i18n';
import { GroundRects, PropBatch, noRaycast } from './parts';
import { flyTo, rt, wake, type LabelDef } from './runtime';
import { CompanySim, type TicketEnt } from './sim';
import { routeTexture } from './textures';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _grey = new THREE.Color('#c3cad2');
const UP = new THREE.Vector3(0, 1, 0);

/* ───────────────────────────── Tickets ───────────────────────────── */

function TicketBatch({ sim, kind }: { sim: CompanySim; kind: TicketKind }) {
  const version = useAssets((s) => s.version);
  const template = useMemo(() => getTemplate(kind), [kind, version]);
  const refs = useRef<Array<THREE.InstancedMesh | null>>([]);
  const state = useRef({ epoch: -1, focus: '' });
  const count = sim.byKind[kind].length;
  // Gifts are drawn a little oversized so they stay readable from above.
  const boost = 1.25;
  // Capacity grows in steps so a new ticket rarely forces GPU buffers to be reallocated.
  const capacity = Math.max(8, Math.ceil((count + 4) / 32) * 32);

  useLayoutEffect(() => {
    state.current.epoch = -1;
  }, [template, capacity]);

  useFrame(() => {
    const list = sim.byKind[kind];
    const n = Math.min(list.length, capacity);
    const focusSig = rt.focusTickets.size ? [...rt.focusTickets].join() : '';
    const all = state.current.epoch !== sim.epoch || state.current.focus !== focusSig;
    state.current.epoch = sim.epoch;
    state.current.focus = focusSig;
    let touched = false;
    for (let i = 0; i < n; i++) {
      const e = list[i]!;
      if (!all && !e.dirty) continue;
      touched = true;
      _p.set(e.x, e.y, e.z);
      _q.setFromAxisAngle(UP, e.ry);
      // Main tickets are clearly bigger than their subtasks.
      _s.setScalar(e.scale * boost * (e.main ? 1.3 : 0.84));
      _m.compose(_p, _q, _s);
      for (let k = 0; k < template.parts.length; k++) {
        const mesh = refs.current[k];
        if (!mesh) continue;
        const part = template.parts[k]!;
        mesh.setMatrixAt(i, _m2.multiplyMatrices(_m, part.matrix));
        if (all) {
          // With a selection active everything outside the ticket's family is washed out.
          const dim = focusSig && !rt.focusTickets.has(e.id);
          if (part.tint) mesh.setColorAt(i, dim ? _c.copy(e.tint).lerp(_grey, 0.72) : e.tint);
          else mesh.setColorAt(i, dim ? _c.set('#9aa3ad') : _c.set('#ffffff'));
        }
      }
    }
    if (!touched && !all) return;
    for (let k = 0; k < template.parts.length; k++) {
      const mesh = refs.current[k];
      if (!mesh) continue;
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (all && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      if (all) mesh.computeBoundingSphere();
    }
  });

  const onClick = (ev: ThreeEvent<MouseEvent>) => {
    if (ev.delta > 6 || ev.instanceId === undefined) return;
    const e = sim.byKind[kind][ev.instanceId];
    if (!e) return;
    ev.stopPropagation();
    useStore.getState().selectTicket(e.key);
  };

  return (
    <>
      {template.parts.map((part, k) => (
        <instancedMesh
          key={`${template.source}:${k}:${capacity}`}
          ref={(m) => {
            refs.current[k] = m;
          }}
          args={[part.geometry, part.material, capacity]}
          castShadow
          receiveShadow
          frustumCulled={false}
          onClick={onClick}
          onPointerOver={(ev) => { const e = ev.instanceId === undefined ? null : sim.byKind[kind][ev.instanceId]; setHoveredTicket(e ? e.key : null); }}
          onPointerOut={() => setHoveredTicket(null)}
        />
      ))}
    </>
  );
}

/* ───────────────────── Warning lights, halos ───────────────────── */

const lampGeo = new THREE.IcosahedronGeometry(0.3, 0);
const lampMat = new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false });
const AMBER = new THREE.Color(P.amber).multiplyScalar(2.4);
const RED = new THREE.Color(P.red).multiplyScalar(2.4);

const iceGeo = new THREE.BoxGeometry(1.5, 1.7, 1.5).translate(0, 0.8, 0);
const iceMat = new THREE.MeshStandardMaterial({ color: '#bfeaff', transparent: true, opacity: 0.5, roughness: 0.15, metalness: 0.1, flatShading: true, emissive: new THREE.Color('#3aa7e0'), emissiveIntensity: 0.35, depthWrite: false });

/** Blocked gifts are encased in a block of ice with a cold glow: unmistakable from any distance. */
function IceBlocks({ sim }: { sim: CompanySim }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const CAP = 128;
  useFrame((state) => {
    const mesh = ref.current;
    if (!mesh) return;
    let n = 0;
    for (const e of sim.tickets.values()) {
      if (!e.blocked || e.mode === 'leave' || n >= CAP) continue;
      _p.set(e.x, e.y - 0.05, e.z);
      _q.setFromAxisAngle(UP, e.ry + 0.4);
      _s.setScalar(e.scale * 1.05);
      mesh.setMatrixAt(n++, _m.compose(_p, _q, _s));
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    iceMat.emissiveIntensity = 0.3 + sky.night * 0.9 + Math.sin(state.clock.elapsedTime * 2) * 0.08;
  });
  return <instancedMesh ref={ref} args={[iceGeo, iceMat, CAP]} frustumCulled={false} raycast={noRaycast} renderOrder={4} />;
}

const sparkMat = new THREE.PointsMaterial({ color: new THREE.Color('#ffe08a').multiplyScalar(2.2), size: 0.7, sizeAttenuation: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, map: poolTexture, toneMapped: false });

/** Sparkles circling the gifts that are being worked on right now. */
function Sparkles({ sim }: { sim: CompanySim }) {
  const CAP = 240;
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(CAP * 3), 3));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    return g;
  }, []);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useFrame((state) => {
    const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
    const t = state.clock.elapsedTime;
    let n = 0;
    for (const e of sim.tickets.values()) {
      if (!(e.active || e.mode === 'depart') || n > CAP - 4) continue;
      for (let k = 0; k < 4; k++) {
        const a = t * 2.4 + k * 1.57 + e.index;
        pos.setXYZ(n++, e.x + Math.cos(a) * 0.75 * e.scale, e.y + (0.9 + Math.sin(t * 3 + k * 2) * 0.5) * e.scale, e.z + Math.sin(a) * 0.75 * e.scale);
      }
    }
    pos.needsUpdate = true;
    geometry.setDrawRange(0, n);
  });
  return <points geometry={geometry} material={sparkMat} frustumCulled={false} raycast={noRaycast} renderOrder={7} />;
}

/** Amber beacons: one per zone with blocked work, one over each blocked ticket; red over agents in error. */
function WarningLights({ sim, layout }: { sim: CompanySim; layout: CompanyLayout }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const CAP = 160;
  useFrame((state) => {
    const mesh = ref.current;
    if (!mesh) return;
    const t = state.clock.elapsedTime;
    let n = 0;
    const blockedZones = new Set<string>();
    for (const e of sim.tickets.values()) {
      if (!e.blocked || e.mode === 'leave' || n >= CAP - 40) continue;
      blockedZones.add(e.zoneId);
      const k = 0.75 + 0.45 * Math.max(0, Math.sin(t * 5 + e.index));
      const h = 2.1;
      _m.makeScale(k * 0.8, k * 0.8, k * 0.8).setPosition(e.x, e.y + h * e.scale, e.z);
      mesh.setMatrixAt(n, _m);
      mesh.setColorAt(n++, AMBER);
    }
    for (const z of layout.zones) {
      const on = blockedZones.has(z.id);
      const k = on ? 0.9 + 0.7 * Math.max(0, Math.sin(t * 4)) : 0.55;
      _m.makeScale(k, k, k).setPosition(z.beacon.x, 2.42, z.beacon.z);
      mesh.setMatrixAt(n, _m);
      mesh.setColorAt(n++, on ? AMBER : _c.set('#8c6a2a'));
    }
    for (const a of sim.agentList) {
      if (a.state !== 'error' || n >= CAP) continue;
      const k = 0.7 + 0.5 * Math.max(0, Math.sin(t * 7));
      _m.makeScale(k, k, k).setPosition(a.x, 3.3, a.z);
      mesh.setMatrixAt(n, _m);
      mesh.setColorAt(n++, RED);
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });
  return <instancedMesh ref={ref} args={[lampGeo, lampMat, CAP]} frustumCulled={false} raycast={noRaycast} />;
}

const haloGeo = new THREE.RingGeometry(0.82, 1.0, 28).rotateX(-Math.PI / 2);
const haloMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, toneMapped: false });
const HALO_TICKET = new THREE.Color('#ffd34d').multiplyScalar(1.7);
const HALO_SELECTED = new THREE.Color('#ffffff').multiplyScalar(2.0);
const HALO_AGENT = new THREE.Color('#4fe3ff').multiplyScalar(1.7);

/** Pulsing ground rings under the selection, the ticket's family and every agent involved. */
function Halos({ sim }: { sim: CompanySim }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const CAP = 96;
  useFrame((state) => {
    const mesh = ref.current;
    if (!mesh) return;
    const st = useStore.getState();
    const t = state.clock.elapsedTime;
    let n = 0;
    const selected = st.ticketKey;
    for (const id of rt.focusTickets) {
      const e = sim.tickets.get(id);
      if (!e || n >= CAP) continue;
      const isSel = e.key === selected;
      const r = 1.25 * e.scale * (isSel ? 1.25 + Math.sin(t * 4) * 0.12 : 1);
      _m.makeScale(r, 1, r).setPosition(e.x, e.y + 0.16, e.z);
      mesh.setMatrixAt(n, _m);
      mesh.setColorAt(n++, isSel ? HALO_SELECTED : HALO_TICKET);
    }
    for (const id of rt.focusAgents) {
      const a = sim.agents.get(id);
      if (!a || n >= CAP) continue;
      const r = 1.35 + Math.sin(t * 4 + a.phase) * 0.1;
      _m.makeScale(r, 1, r).setPosition(a.x, a.y + 0.17, a.z);
      mesh.setMatrixAt(n, _m);
      mesh.setColorAt(n++, a.id === st.agentId ? HALO_SELECTED : HALO_AGENT);
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });
  return <instancedMesh ref={ref} args={[haloGeo, haloMat, CAP]} frustumCulled={false} raycast={noRaycast} renderOrder={5} />;
}

/* ───────────────────────────── Journey routes ───────────────────────────── */

class PolyCurve extends THREE.Curve<THREE.Vector3> {
  private lengths: number[] = [0];
  private total = 0;
  constructor(private pts: THREE.Vector3[]) {
    super();
    for (let i = 1; i < pts.length; i++) {
      this.total += pts[i]!.distanceTo(pts[i - 1]!);
      this.lengths.push(this.total);
    }
  }
  get length(): number {
    return this.total;
  }
  override getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const d = t * this.total;
    let i = 1;
    while (i < this.lengths.length - 1 && this.lengths[i]! < d) i++;
    const a = this.pts[i - 1]!, b = this.pts[i] ?? a;
    const seg = this.lengths[i]! - this.lengths[i - 1]! || 1;
    return target.lerpVectors(a, b, Math.min(1, Math.max(0, (d - this.lengths[i - 1]!) / seg)));
  }
}

interface Place {
  x: number;
  z: number;
  id: string;
}

interface RoutePlan {
  family: THREE.Vector3[];
  own: THREE.Vector3[];
  tethers: THREE.Vector3[][];
  labels: LabelDef[];
  focusTickets: Set<string>;
  focusAgents: Set<string>;
}

function arc(out: THREE.Vector3[], a: Place, b: Place, lift: number, base: number): void {
  const d = Math.hypot(b.x - a.x, b.z - a.z);
  const h = Math.min(11, Math.max(1.6, d * 0.2)) + lift;
  const n = d < 6 ? 8 : 14;
  for (let i = out.length ? 1 : 0; i <= n; i++) {
    const t = i / n;
    out.push(new THREE.Vector3(a.x + (b.x - a.x) * t, base + Math.sin(Math.PI * t) * h, a.z + (b.z - a.z) * t));
  }
}

function planRoutes(journey: TicketJourney | null, selectedKey: string | null, data: CompanyData, layout: CompanyLayout, sim: CompanySim): RoutePlan {
  const plan: RoutePlan = { family: [], own: [], tethers: [], labels: [], focusTickets: new Set(), focusAgents: new Set() };
  const selected = selectedKey ? data.ticketByKey.get(selectedKey) ?? (journey?.ticket.key === selectedKey ? journey.ticket : null) : null;
  if (!selected) return plan;
  if (data.ticketById.has(selected.id)) plan.focusTickets.add(selected.id);
  for (const id of selected.activeAgentIds) plan.focusAgents.add(id);
  if (selected.assigneeAgentId) plan.focusAgents.add(selected.assigneeAgentId);

  const placeOf = (t: Ticket): Place => {
    const e = sim.tickets.get(t.id);
    if (e && e.mode !== 'leave') return { x: e.tx, z: e.tz, id: `t:${t.id}` };
    const zone = layout.zoneById.get(zoneIdOf(t.projectId, layout)) ?? layout.zones[0]!;
    if (t.stage === 'cancelled') return { x: zone.cancel.x, z: zone.cancel.z, id: `${zone.id}|cancelled` };
    const a = zone.anchors[t.stage as StationStage];
    return { x: a.x, z: a.z, id: `${zone.id}|${t.stage}` };
  };

  if (!journey || journey.ticket.key !== selected.key) return plan;

  for (const h of journey.hops) if (h.agentId) plan.focusAgents.add(h.agentId);

  // 1 ── Family route: where the work fanned out to, in the order each member first ran.
  const fam: FamilyNode[] = (journey.family ?? []).filter((n) => n && n.ticket);
  for (const n of fam) {
    if (data.ticketById.has(n.ticket.id)) plan.focusTickets.add(n.ticket.id);
    for (const id of n.agentIds) plan.focusAgents.add(id);
  }
  const ran = fam.filter((n) => n.firstRunAt).sort((a, b) => (a.firstRunAt! < b.firstRunAt! ? -1 : 1));
  if (fam.length > 1 && ran.length > 1) {
    const places: Array<Place & { keys: string[] }> = [];
    for (const n of ran) {
      // Members still in the diorama are visited where they stand; the rest (closed long ago) are
      // represented by the agent that ran them, so the route still shows who the work passed through.
      const present = sim.tickets.get(n.ticket.id);
      const runner = n.agentIds.map((id) => sim.agents.get(id)).find(Boolean);
      const p: Place = present && present.mode !== 'leave' ? placeOf(n.ticket)
        : runner ? { x: runner.wantWork ? runner.tx : runner.homeX, z: runner.wantWork ? runner.tz : runner.homeZ, id: `a:${runner.id}` }
        : placeOf(n.ticket);
      const last = places[places.length - 1];
      if (last && last.id === p.id) last.keys.push(n.ticket.key);
      else places.push({ ...p, keys: [n.ticket.key] });
    }
    // Very long families: keep the most recent stretch so the scene stays readable.
    const shown = places.slice(-28);
    const visits = new Map<string, number>();
    for (let i = 1; i < shown.length; i++) {
      const k = [shown[i - 1]!.id, shown[i]!.id].sort().join('>');
      const v = visits.get(k) ?? 0;
      visits.set(k, v + 1);
      arc(plan.family, shown[i - 1]!, shown[i]!, Math.min(v, 3) * 1.3, 1.1);
    }
    const seenPlace = new Set<string>();
    shown.forEach((p, i) => {
      if (seenPlace.has(p.id)) return;
      seenPlace.add(p.id);
      const more = p.keys.length > 1 ? ` +${p.keys.length - 1}` : '';
      plan.labels.push({
        id: p.id.startsWith('t:') ? p.id : `route:${p.id}`, kind: 'node', x: p.x, y: p.id.startsWith('a:') ? 6.4 : 3.6, z: p.z, maxDist: 0,
        html: `<b>${places.length - shown.length + i + 1}</b>${esc(p.keys[0]!)}${more}`,
        onClick: () => useStore.getState().selectTicket(p.keys[0]!),
      });
    });
  }

  // 2 ── The ticket's own path through the stations of its zone.
  const zone = layout.zoneById.get(zoneIdOf(selected.projectId, layout)) ?? layout.zones[0]!;
  const stages: Stage[] = [];
  for (const h of journey.hops) if (h.stage && stages[stages.length - 1] !== h.stage) stages.push(h.stage);
  if (stages[stages.length - 1] !== selected.stage) stages.push(selected.stage);
  const pts: Place[] = stages.slice(-14).map((s) =>
    s === 'cancelled' ? { x: zone.cancel.x, z: zone.cancel.z, id: 'cancel' } : { x: zone.anchors[s].x, z: zone.anchors[s].z, id: s },
  );
  if (pts.length) pts[pts.length - 1] = placeOf(selected);
  const lift = new Map<string, number>();
  for (let i = 1; i < pts.length; i++) {
    const k = [pts[i - 1]!.id, pts[i]!.id].sort().join('>');
    const v = lift.get(k) ?? 0;
    lift.set(k, v + 1);
    // A ticket that bounces between two stages many times: two arcs say it, twenty are noise.
    arc(plan.own, pts[i - 1]!, pts[i]!, Math.min(v, 2) * 1.1, 0.7);
  }

  // 3 ── Tethers from the ticket to every agent that touched it (or its family).
  const here = placeOf(selected);
  let k = 0;
  for (const id of plan.focusAgents) {
    const a = sim.agents.get(id);
    if (!a || k++ >= 14) continue;
    if (Math.hypot(a.tx - here.x, a.tz - here.z) < 3) continue;
    const line: THREE.Vector3[] = [];
    arc(line, here, { x: a.tx, z: a.tz, id: '' }, 0, 0.9);
    plan.tethers.push(line);
  }
  return plan;
}

function RouteTube({ points, color, radius, speed, opacity = 1 }: { points: THREE.Vector3[]; color: string; radius: number; speed: number; opacity?: number }) {
  const { geometry, material } = useMemo(() => {
    const curve = new PolyCurve(points);
    const geometry = new THREE.TubeGeometry(curve, Math.min(600, Math.max(8, points.length * 2)), radius, 5, false);
    const map = routeTexture().clone();
    map.needsUpdate = true;
    map.repeat.set(Math.max(1, curve.length / 3.2), 1);
    const material = new THREE.MeshBasicMaterial({
      map, color: new THREE.Color(color).multiplyScalar(1.9), transparent: true, opacity, depthWrite: false, depthTest: false, toneMapped: false,
    });
    return { geometry, material };
  }, [points, color, radius, opacity]);
  useEffect(
    () => () => {
      geometry.dispose();
      material.map?.dispose();
      material.dispose();
    },
    [geometry, material],
  );
  useFrame((_, delta) => {
    if (material.map) material.map.offset.x -= Math.min(delta, 0.1) * speed;
    rt.activeUntil = Math.max(rt.activeUntil, performance.now() + 150);
  });
  return <mesh geometry={geometry} material={material} raycast={noRaycast} renderOrder={6} frustumCulled={false} />;
}

function Routes({ data, layout, sim }: { data: CompanyData; layout: CompanyLayout; sim: CompanySim }) {
  const journey = useStore((s) => s.journey);
  const ticketKey = useStore((s) => s.ticketKey);
  const agentId = useStore((s) => s.agentId);
  const plan = useMemo(() => planRoutes(journey, ticketKey, data, layout, sim), [journey, ticketKey, data, layout, sim]);

  useEffect(() => {
    rt.focusTickets = plan.focusTickets;
    rt.focusAgents = new Set(plan.focusAgents);
    if (agentId) {
      rt.focusAgents.add(agentId);
      const a = data.agentById.get(agentId);
      if (a?.currentTicketId) rt.focusTickets = new Set([a.currentTicketId]);
    }
    rt.routeLabels = plan.labels;
    const pts = [...plan.family, ...plan.own];
    rt.routeBounds = pts.length && ticketKey
      ? pts.reduce((b, p) => ({ key: b.key, x0: Math.min(b.x0, p.x), x1: Math.max(b.x1, p.x), z0: Math.min(b.z0, p.z), z1: Math.max(b.z1, p.z) }), { key: ticketKey, x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity })
      : null;
    wake(600);
    return () => {
      rt.focusTickets = new Set();
      rt.focusAgents = new Set();
      rt.routeLabels = [];
      rt.routeBounds = null;
    };
  }, [plan, agentId, data, ticketKey]);

  return (
    <>
      {plan.own.length > 1 && <RouteTube points={plan.own} color="#ffffff" radius={0.12} speed={0.9} opacity={0.9} />}
      {plan.family.length > 1 && <RouteTube points={plan.family} color="#ffc93a" radius={0.2} speed={1.4} />}
      {plan.tethers.map((t, i) => (
        <RouteTube key={i} points={t} color="#4fe3ff" radius={0.07} speed={0.7} opacity={0.8} />
      ))}
    </>
  );
}

/* ───────────────────────────── Scene ───────────────────────────── */

function zoneAt(layout: CompanyLayout, x: number, z: number): ZoneLayout | null {
  for (const zn of layout.zones) if (Math.abs(x - zn.cx) <= ZONE_W / 2 && Math.abs(z - zn.cz) <= ZONE_D / 2) return zn;
  return null;
}

const hitMaterial = new THREE.MeshBasicMaterial({ visible: false });

export default function CompanyScene({ data, onReady }: { data: CompanyData; onReady?: (half: { x: number; z: number }) => void }) {
  const hasGeneral = useMemo(() => {
    const ids = new Set(data.projects.map((p) => p.id));
    return data.tickets.some((t) => t.stage !== 'cancelled' && (!t.projectId || !ids.has(t.projectId)));
  }, [data.tickets, data.projects]);
  const signature = `${data.company.id}|${data.projects.map((p) => `${p.id}:${p.theme}:${p.name}`).join(',')}|${data.agents.length}|${hasGeneral}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo(() => companyLayout(data.company, data.projects, data.agents.length, hasGeneral), [signature]);
  const sim = useMemo(() => new CompanySim(layout), [layout]);
  const color = companyColor(data.company.key);

  // The sim is synced during render (idempotent for a given `data`) so children that plan from entity
  // positions in the same pass — journey routes — never see a stale or empty simulation.
  useMemo(() => sim.sync(data), [sim, data]);
  useLayoutEffect(() => {
    wake(1500);
  }, [sim, data]);

  useLayoutEffect(() => {
    rt.sim = sim;
    rt.layout = layout;
    onReady?.(layout.half);
    return () => {
      if (rt.sim === sim) {
        rt.sim = null;
        rt.layout = null;
        rt.staticLabels = [];
      }
    };
  }, [sim, layout]);

  // Zone signs (who is working where) and station captions, as DOM labels.
  useEffect(() => {
    const labels: LabelDef[] = [];
    const st = useStore.getState();
    for (const zone of layout.zones) {
      const tickets = data.tickets.filter((t) => zoneIdOf(t.projectId, layout) === zone.id);
      const open = tickets.filter((t) => t.stage !== 'done' && t.stage !== 'cancelled').length;
      const ids = new Set(tickets.map((t) => t.id));
      const crew = data.agents.filter((a) => a.state === 'working' && a.currentTicketId && ids.has(a.currentTicketId));
      const chips = isMobile ? '' : crew.slice(0, 4).map((a) => `<i>${esc(a.name)}</i>`).join('') + (crew.length > 4 ? `<i>+${crew.length - 4}</i>` : '');
      labels.push({
        id: `zone:${zone.id}`, kind: 'zone', x: zone.cx, y: 11, z: zone.cz - ZONE_D / 2 + 3, maxDist: 0,
        html: `<div class="z-name"><u style="background:${color}"></u>${esc(zone.name)}</div><div class="z-meta">${tr('zone.meta', { working: `<b class="${crew.length ? 'on' : ''}">${crew.length}</b>`, open: `<b>${open}</b>` })}</div>${chips ? `<div class="z-crew">${chips}</div>` : ''}`,
        onClick: () => {
          if (zone.projectId) st.selectProject(zone.projectId);
          else {
            st.selectProject(null);
            flyTo({ target: [zone.cx, 0, zone.cz], distance: 92 });
          }
        },
      });
      for (const s of STATION_STAGES) {
        const a = zone.anchors[s];
        const n = tickets.filter((t) => t.stage === s).length;
        labels.push({
          id: `st:${zone.id}:${s}`, kind: 'station', x: a.x, y: 0.3, z: a.z, maxDist: isMobile ? 105 : 125,
          html: `<u style="background:${STAGE_COLOR[s]}"></u>${esc(tr(`station.${s}`))} <b>${n}</b>`,
          cls: 'wood',
        });
      }
    }
    labels.push({ id: 'crew', kind: 'station', x: layout.crew.x, y: 6.5, z: layout.crew.z, maxDist: 190, cls: 'wood', html: `<u style="background:${color}"></u>${esc(tr('zone.campfire'))} <b>${data.agents.filter((a) => a.state !== 'working').length}</b>` });
    rt.staticLabels = labels;
    rt.invalidate();
  }, [data, layout, color]);

  const quality = useStore((st) => st.quality);
  const reduced = useTime((t) => t.reduced);

  const onGround = (ev: ThreeEvent<MouseEvent>) => {
    if (ev.delta > 6) return;
    const st = useStore.getState();
    // Forgiving picking: a tap that just misses a small object still selects the nearest ticket or agent
    // within a finger-sized radius on screen (converted to world units at the tapped distance).
    const px = (ev.nativeEvent as PointerEvent).pointerType === 'mouse' ? 9 : 24;
    const reach = Math.max(0.6, (ev.distance * px * 2 * Math.tan((17 * Math.PI) / 180)) / Math.max(1, window.innerHeight));
    let best: { d: number; go: () => void } | null = null;
    for (const a of sim.agentList) {
      const d = Math.hypot(a.x - ev.point.x, a.z - ev.point.z);
      if (d < reach && (!best || d < best.d)) best = { d, go: () => st.selectAgent(a.id) };
    }
    for (const e of sim.tickets.values()) {
      if (e.mode === 'leave') continue;
      const d = Math.hypot(e.x - ev.point.x, e.z - ev.point.z);
      if (d < reach && (!best || d < best.d)) best = { d, go: () => st.selectTicket(e.key) };
    }
    if (best) {
      ev.stopPropagation();
      best.go();
      return;
    }
    const zone = zoneAt(layout, ev.point.x, ev.point.z);
    if (!zone) {
      if (st.ticketKey || st.agentId) st.clearSelection();
      else if (st.projectId) st.selectProject(null);
      return;
    }
    if (st.ticketKey || st.agentId) st.clearSelection();
    if (zone.projectId) {
      if (st.projectId !== zone.projectId) st.selectProject(zone.projectId);
    } else if (zone.id === GENERAL_ZONE_ID) flyTo({ target: [zone.cx, 0, zone.cz], distance: 92 });
  };

  return (
    <group>
      <SnowGround radius={layout.radius} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]} material={hitMaterial} onClick={onGround}>
        <planeGeometry args={[layout.half.x * 2, layout.half.z * 2]} />
      </mesh>
      <GroundRects rects={layout.paths} kind="path" y={0.03} />
      <LightPools pools={layout.pools} />
      <NearLights pools={layout.pools} count={quality === 'high' ? 4 : 2} />
      <PropBatch placements={layout.props} />
      {TICKET_KINDS.map((k) => (
        <TicketBatch key={k} sim={sim} kind={k} />
      ))}
      <Figures sim={sim} />
      <IceBlocks sim={sim} />
      <FamilyFx sim={sim} data={data} />
      <Sparkles sim={sim} />
      <WarningLights sim={sim} layout={layout} />
      <Halos sim={sim} />
      <Routes data={data} layout={layout} sim={sim} />
      <ChimneySmoke chimneys={layout.chimneys} />
      <Fireflies count={reduced ? 0 : quality === 'high' ? 140 : 50} half={layout.half} />
      <SleighFlyby radius={layout.radius} color={color} deliveries={() => sim.departures} />
      <SimDriver sim={sim} />
    </group>
  );
}

/** Advances the simulation once per rendered frame and keeps the render loop awake while things move. */
function SimDriver({ sim }: { sim: CompanySim }) {
  useFrame((_, delta) => {
    if (sim.update(Math.min(delta, 0.1))) rt.activeUntil = Math.max(rt.activeUntil, performance.now() + 250);
  }, -2);
  return null;
}

export const glow = glowMaterial;
export type { TicketEnt };
