// Ground staff. Procedural crew = six InstancedMeshes for the whole company (≈6 draw calls for any head-count).
// When the model pack provides rigged staff_* GLBs, those agents switch to skinned clones with idle/walk/work clips.
import { useFrame } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { useStore } from '../state/store';
import { hash } from '../util/env';
import { findClip, getStaffTemplate, useAssets, type Template } from './assets';
import { Builder, sharedMaterial } from './geo';
import { P } from './palette';
import { rt } from './runtime';
import type { AgentEnt, CompanySim } from './sim';

const SCALE = 1.45;
export const AGENT_HEIGHT = 2.05 * SCALE;
/** Top of the head of a rigged character (they are normalised to 2.5 units tall). */
const RIG_TOP = 2.34;

function figureGeometries() {
  const W = '#ffffff';
  const torso = new Builder()
    .box(0.74, 0.78, 0.44, [0, 1.14, 0], W)
    .box(0.76, 0.1, 0.46, [0, 1.0, 0], '#d9d9d9')
    .box(0.76, 0.1, 0.46, [0, 1.3, 0], '#d9d9d9')
    .build();
  const head = new Builder()
    .box(0.46, 0.44, 0.44, [0, 1.77, 0], P.skin)
    .box(0.5, 0.16, 0.48, [0, 1.99, -0.01], '#5a4334')
    .box(0.5, 0.3, 0.12, [0, 1.84, -0.2], '#5a4334')
    .box(0.07, 0.08, 0.03, [-0.11, 1.8, 0.225], P.dark)
    .box(0.07, 0.08, 0.03, [0.11, 1.8, 0.225], P.dark)
    .box(0.2, 0.1, 0.22, [0, 1.52, 0], P.skin)
    .build();
  const arm = new Builder().box(0.2, 0.56, 0.24, [0, -0.24, 0], W).box(0.17, 0.16, 0.2, [0, -0.6, 0], '#f0d6c0').build();
  const leg = new Builder().box(0.28, 0.6, 0.32, [0, -0.3, 0], '#3a4a63').box(0.3, 0.16, 0.42, [0, -0.67, 0.05], P.dark).build();
  // Winter hats in the role colour: a pointed hat with a pompom, or a woolly beanie. Origin at the top of the head.
  const helmet = new Builder()
    .cone(0.3, 0.62, 7, [0.04, 0.36, -0.05], W, { rz: -0.22 })
    .build();
  const cap = new Builder().cyl(0.27, 0.31, 0.3, 8, [0, 0.2, 0], W).build();
  // White trim and pompom (shared, not tinted).
  const trim = new Builder().cyl(0.33, 0.33, 0.13, 8, [0, 0.07, 0], '#ffffff').ico(0.11, 0, [0.16, 0.66, -0.05], '#ffffff').build();
  return { torso, head, arm, leg, helmet, cap, trim };
}

const _root = new THREE.Matrix4();
const _lean = new THREE.Matrix4();
const _l = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _rx = new THREE.Matrix4();
const _out = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _grey = new THREE.Color('#aab2bb');
const UP = new THREE.Vector3(0, 1, 0);
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

interface Pose {
  bob: number;
  lean: number;
  armL: number;
  armR: number;
  legL: number;
  legR: number;
  sit: number;
}
const pose: Pose = { bob: 0, lean: 0, armL: 0, armR: 0, legL: 0, legR: 0, sit: 0 };

function computePose(e: AgentEnt, time: number): Pose {
  const t = time + e.phase;
  pose.sit = 0;
  if (e.mode === 'walk') {
    const w = Math.sin(t * (4.5 + e.speed * 0.7));
    pose.legL = w * 0.75; pose.legR = -w * 0.75;
    pose.armL = -w * 0.6; pose.armR = w * 0.6;
    pose.bob = Math.abs(w) * 0.07; pose.lean = 0.08;
  } else if (e.mode === 'work') {
    // Busy hands: arms up in front, alternating, with a slight forward lean.
    pose.armL = -1.15 + Math.sin(t * 7) * 0.38;
    pose.armR = -1.15 + Math.sin(t * 7 + 2.4) * 0.38;
    pose.legL = pose.legR = 0;
    pose.bob = Math.sin(t * 3.5) * 0.02; pose.lean = 0.16 + Math.sin(t * 1.7) * 0.04;
  } else if (e.state === 'paused') {
    pose.sit = 1; pose.legL = pose.legR = -1.45; pose.armL = pose.armR = -0.5; pose.bob = 0; pose.lean = -0.08;
  } else {
    // Idle: breathing, weight shifting, the odd look around (heading sway is applied by the caller).
    pose.armL = Math.sin(t * 1.3) * 0.09; pose.armR = -Math.sin(t * 1.3 + 0.6) * 0.09;
    pose.legL = pose.legR = 0;
    pose.bob = Math.sin(t * 1.9) * 0.018; pose.lean = Math.sin(t * 0.7) * 0.03;
    if (e.state === 'error') { pose.armL = -2.6 + Math.sin(t * 6) * 0.3; pose.armR = -2.6 - Math.sin(t * 6) * 0.3; }
  }
  return pose;
}

/** Role family → character of the pack (staff_01 … staff_10, sorted). Roles without a fixed look rotate through the rest. */
const STAFF_BY_LOOK: Record<string, number> = { builder: 0, mechanic: 2, captain: 3, supervisor: 4, inspector: 5, designer: 6 };
const STAFF_OTHERS = [1, 7, 8, 9];

function staffTemplateFor(e: AgentEnt): Template | null {
  return getStaffTemplate(STAFF_BY_LOOK[e.look.id] ?? STAFF_OTHERS[hash(e.id) % STAFF_OTHERS.length]!);
}

const ringGeometry = new THREE.RingGeometry(0.72, 1.05, 20).rotateX(-Math.PI / 2);
const ringMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });

export function Figures({ sim }: { sim: CompanySim }) {
  const geo = useMemo(figureGeometries, []);
  const assetVersion = useAssets((s) => s.version);
  const torso = useRef<THREE.InstancedMesh>(null);
  const head = useRef<THREE.InstancedMesh>(null);
  const arms = useRef<THREE.InstancedMesh>(null);
  const legs = useRef<THREE.InstancedMesh>(null);
  const helmet = useRef<THREE.InstancedMesh>(null);
  const cap = useRef<THREE.InstancedMesh>(null);
  const trim = useRef<THREE.InstancedMesh>(null);
  const ring = useRef<THREE.InstancedMesh>(null);
  const epoch = useRef(-1);
  const rigged = useRef(new Set<string>());
  const cap0 = Math.max(16, sim.agentList.length + 8);
  const capacity = useMemo(() => Math.max(16, sim.agentList.length + 8), [sim, cap0]);

  useLayoutEffect(() => () => Object.values(geo).forEach((g) => g.dispose()), [geo]);

  // Which agents are drawn by the rigged path instead (re-evaluated whenever a GLB lands).
  useEffect(() => {
    const set = new Set<string>();
    for (const e of sim.agentList) if (staffTemplateFor(e)) set.add(e.id);
    rigged.current = set;
    epoch.current = -1;
    rt.invalidate();
  });

  useFrame(() => {
    const T = torso.current, H = head.current, A = arms.current, Lg = legs.current, He = helmet.current, Ca = cap.current, R = ring.current, Tr = trim.current;
    if (!T || !H || !A || !Lg || !He || !Ca || !R || !Tr) return;
    const list = sim.agentList;
    const n = Math.min(list.length, capacity);
    const recolor = epoch.current !== sim.epoch;
    for (let i = 0; i < n; i++) {
      const e = list[i]!;
      // Role ring on the ground: the uniform colour stays readable from far away and with any character model.
      const pulse = e.mode === 'work' ? 1.12 + Math.sin((sim.time + e.phase) * 5) * 0.12 : 1;
      const hop = e.cheer > 0 ? Math.abs(Math.sin(e.cheer * 8)) * 0.7 : 0;
      R.setMatrixAt(i, _out.makeScale(pulse, 1, pulse).setPosition(e.x, e.y + 0.09, e.z));
      // Winter hat in the role colour, for procedural and rigged characters alike.
      const isRigged = rigged.current.has(e.id);
      const sit = !isRigged && e.mode !== 'walk' && e.mode !== 'work' && e.state === 'paused' ? 0.42 : 0;
      _p.set(e.x, e.y + hop + (isRigged ? RIG_TOP : 2.16 * SCALE - sit), e.z);
      _q.setFromAxisAngle(UP, e.ry);
      _s.setScalar(isRigged ? 1.55 : SCALE);
      _out.compose(_p, _q, _s);
      const pointed = e.look.hat !== 'cap';
      He.setMatrixAt(i, pointed ? _out : ZERO);
      Ca.setMatrixAt(i, pointed ? ZERO : _out);
      Tr.setMatrixAt(i, _out);
      if (epoch.current !== sim.epoch) {
        R.setColorAt(i, _c.set(e.look.vest).lerp(_grey, e.state === 'paused' ? 0.6 : 0));
        He.setColorAt(i, _c);
        Ca.setColorAt(i, _c);
      }
      if (rigged.current.has(e.id)) {
        T.setMatrixAt(i, ZERO); H.setMatrixAt(i, ZERO);
        A.setMatrixAt(i * 2, ZERO); A.setMatrixAt(i * 2 + 1, ZERO); Lg.setMatrixAt(i * 2, ZERO); Lg.setMatrixAt(i * 2 + 1, ZERO);
        continue;
      }
      const ps = computePose(e, sim.time);
      const sway = e.mode === 'idle' ? Math.sin((sim.time + e.phase) * 0.45) * 0.35 : 0;
      _p.set(e.x, e.y + hop + ps.bob - ps.sit * 0.42, e.z);
      _q.setFromAxisAngle(UP, e.ry + sway);
      _s.setScalar(SCALE);
      _root.compose(_p, _q, _s);
      // Upper body leans around the hips.
      _lean.makeTranslation(0, 0.75, 0).multiply(_rx.makeRotationX(ps.lean)).multiply(_t.makeTranslation(0, -0.75, 0));
      _out.multiplyMatrices(_root, _lean);
      T.setMatrixAt(i, _out);
      H.setMatrixAt(i, _out);
      for (let side = 0; side < 2; side++) {
        const sx = side ? 0.48 : -0.48;
        _l.copy(_lean).multiply(_t.makeTranslation(sx, 1.5, 0)).multiply(_rx.makeRotationX(side ? ps.armR : ps.armL));
        A.setMatrixAt(i * 2 + side, _out.multiplyMatrices(_root, _l));
        _l.makeTranslation(side ? 0.18 : -0.18, 0.75, 0).multiply(_rx.makeRotationX(side ? ps.legR : ps.legL));
        Lg.setMatrixAt(i * 2 + side, _out.multiplyMatrices(_root, _l));
      }
      if (recolor) {
        const dim = e.state === 'paused' ? 0.55 : 0;
        T.setColorAt(i, _c.set(e.look.vest).lerp(_grey, dim));
        _c.set(e.look.sleeves).lerp(_grey, dim);
        A.setColorAt(i * 2, _c); A.setColorAt(i * 2 + 1, _c);

      }
    }
    epoch.current = sim.epoch;
    R.count = n;
    R.instanceMatrix.needsUpdate = true;
    if (recolor && R.instanceColor) R.instanceColor.needsUpdate = true;
    T.count = H.count = He.count = Ca.count = Tr.count = n;
    Tr.instanceMatrix.needsUpdate = true;
    A.count = Lg.count = n * 2;
    for (const m of [T, H, A, Lg, He, Ca]) {
      m.instanceMatrix.needsUpdate = true;
      if (recolor && m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    if (recolor) for (const m of [T, H, A, Lg, He, Ca]) { m.computeBoundingSphere(); }
  });

  const pick = (ev: { instanceId?: number; delta: number; stopPropagation: () => void }) => {
    if (ev.delta > 6 || ev.instanceId === undefined) return;
    const e = sim.agentList[ev.instanceId];
    if (!e) return;
    ev.stopPropagation();
    useStore.getState().selectAgent(e.id);
  };
  const pickLimb = (ev: { instanceId?: number; delta: number; stopPropagation: () => void }) =>
    pick({ ...ev, instanceId: ev.instanceId === undefined ? undefined : Math.floor(ev.instanceId / 2), stopPropagation: () => ev.stopPropagation() });

  return (
    <group key={capacity}>
      <instancedMesh ref={torso} args={[geo.torso, sharedMaterial, capacity]} castShadow frustumCulled={false} onClick={pick} />
      <instancedMesh ref={head} args={[geo.head, sharedMaterial, capacity]} castShadow frustumCulled={false} onClick={pick} />
      <instancedMesh ref={arms} args={[geo.arm, sharedMaterial, capacity * 2]} castShadow frustumCulled={false} />
      <instancedMesh ref={legs} args={[geo.leg, sharedMaterial, capacity * 2]} castShadow frustumCulled={false} onClick={pickLimb} />
      <instancedMesh ref={helmet} args={[geo.helmet, sharedMaterial, capacity]} castShadow frustumCulled={false} />
      <instancedMesh ref={cap} args={[geo.cap, sharedMaterial, capacity]} castShadow frustumCulled={false} />
      <instancedMesh ref={trim} args={[geo.trim, sharedMaterial, capacity]} castShadow frustumCulled={false} />
      <instancedMesh ref={ring} args={[ringGeometry, ringMaterial, capacity]} frustumCulled={false} onClick={pick} />
      <RiggedFigures sim={sim} version={assetVersion} />
    </group>
  );
}

interface Rig {
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<'idle' | 'walk' | 'work' | 'sit', THREE.AnimationAction>>;
  current: 'idle' | 'walk' | 'work' | 'sit' | null;
  templateKey: string;
}

/** Skinned characters from the model pack (only mounted work when staff_* GLBs exist). */
function RiggedFigures({ sim, version }: { sim: CompanySim; version: number }) {
  const group = useRef<THREE.Group>(null);
  const rigs = useRef(new Map<string, Rig>());

  useEffect(() => {
    const g = group.current;
    if (!g) return;
    const map = rigs.current;
    const alive = new Set<string>();
    for (const e of sim.agentList) {
      const tpl = staffTemplateFor(e);
      if (!tpl?.rig) continue;
      alive.add(e.id);
      const existing = map.get(e.id);
      if (existing && existing.templateKey === tpl.key) continue;
      if (existing) g.remove(existing.root);
      const root = cloneSkinned(tpl.rig.scene);
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.castShadow = true;
          m.frustumCulled = false;
        }
      });
      root.userData.agentId = e.id;
      const mixer = new THREE.AnimationMixer(root);
      const actions: Rig['actions'] = {};
      for (const kind of ['idle', 'walk', 'work'] as const) {
        const clip = findClip(tpl.rig.clips, kind);
        if (clip) actions[kind] = mixer.clipAction(clip);
      }
      const sit = tpl.rig.clips.find((c) => /^sit$/i.test(c.name)) ?? tpl.rig.clips.find((c) => /sit/i.test(c.name) && !/wheel/i.test(c.name));
      if (sit) actions.sit = mixer.clipAction(sit);
      g.add(root);
      map.set(e.id, { root, mixer, actions, current: null, templateKey: tpl.key });
    }
    for (const [id, rig] of map) {
      if (!alive.has(id)) {
        g.remove(rig.root);
        rig.mixer.stopAllAction();
        map.delete(id);
      }
    }
    rt.invalidate();
  }, [sim, sim.epoch, version]);

  useEffect(() => {
    const map = rigs.current;
    return () => {
      for (const rig of map.values()) rig.mixer.stopAllAction();
      map.clear();
    };
  }, []);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.25);
    for (const e of sim.agentList) {
      const rig = rigs.current.get(e.id);
      if (!rig) continue;
      rig.root.position.set(e.x, e.y + (e.cheer > 0 ? Math.abs(Math.sin(e.cheer * 8)) * 0.7 : 0), e.z);
      rig.root.rotation.y = e.ry;
      const want: NonNullable<Rig['current']> = e.mode === 'idle' && e.state === 'paused' && rig.actions.sit ? 'sit' : e.mode;
      if (rig.current !== want) {
        const next = rig.actions[want] ?? rig.actions.idle;
        const prev = rig.current ? rig.actions[rig.current] ?? rig.actions.idle : undefined;
        if (next && next !== prev) {
          next.reset().fadeIn(0.25).play();
          prev?.fadeOut(0.25);
        } else if (next && !next.isRunning()) next.play();
        rig.current = want;
      }
      rig.mixer.timeScale = e.mode === 'walk' ? Math.min(2.2, 0.6 + e.speed * 0.14) : 1;
      rig.mixer.update(dt);
    }
  });

  return (
    <group
      ref={group}
      onClick={(ev) => {
        if (ev.delta > 6) return;
        let o: THREE.Object3D | null = ev.object;
        while (o && !o.userData.agentId) o = o.parent;
        if (!o) return;
        ev.stopPropagation();
        useStore.getState().selectAgent(o.userData.agentId as string);
      }}
    />
  );
}
