// Main vs child tickets in the scene: a gold star over every main gift, light threads between a selected
// (or hovered) ticket and its family, and optional rings that tint each family with a shared accent.
// Everything is instanced or a single line batch: three draw calls at most.
import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { create } from 'zustand';
import { useStore, type CompanyData } from '../state/store';
import { hash, safeStorage } from '../util/env';
import type { CompanyLayout } from './layout';
import type { CompanySim } from './sim';

export const useFamilyUi = create<{ group: boolean }>(() => ({ group: safeStorage.get('agents3d.tree.group') === '1' }));
export const toggleFamilyGroup = (): void => {
  const group = !useFamilyUi.getState().group;
  safeStorage.set('agents3d.tree.group', group ? '1' : '0');
  useFamilyUi.setState({ group });
};
let hovered: string | null = null;
export const setHoveredTicket = (key: string | null): void => { hovered = key; };

const noRaycast = () => {};
// Test hook: how much is being drawn.
const dbg = { edges: 0, stars: 0, rings: 0 };
const starGeo = new THREE.OctahedronGeometry(0.26, 0).scale(1, 1.5, 1);
const starMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffc93c').multiplyScalar(1.7), toneMapped: false });
const ringGeo = new THREE.RingGeometry(0.72, 0.95, 20).rotateX(-Math.PI / 2);
const ringMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
const lineMat = new THREE.LineBasicMaterial({ color: new THREE.Color('#ffd76a').multiplyScalar(1.6), transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);
const STARS = 320;
const RINGS = 480;
const EDGES = 320;

export function FamilyFx({ sim, data }: { sim: CompanySim; data: CompanyData }) {
  const stars = useRef<THREE.InstancedMesh>(null);
  const rings = useRef<THREE.InstancedMesh>(null);
  const group = useFamilyUi((s) => s.group);
  const lines = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(EDGES * 6), 3));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    g.setDrawRange(0, 0);
    return g;
  }, []);
  useEffect(() => () => lines.dispose(), [lines]);
  // Root of every ticket in the snapshot (a missing parent still names the family).
  const roots = useMemo(() => {
    const out = new Map<string, string>();
    for (const t of data.tickets) {
      let cur = t;
      let root = t.parentKey ?? t.key;
      for (let guard = 0; guard < 12 && cur.parentKey; guard++) {
        root = cur.parentKey;
        const p = data.ticketByKey.get(cur.parentKey);
        if (!p) break;
        cur = p;
      }
      out.set(t.key, root);
    }
    return out;
  }, [data]);
  const sizes = useMemo(() => {
    const n = new Map<string, number>();
    for (const r of roots.values()) n.set(r, (n.get(r) ?? 0) + 1);
    return n;
  }, [roots]);

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    const mesh = stars.current;
    if (mesh) {
      let n = 0;
      for (const e of sim.tickets.values()) {
        if (!e.main || e.mode === 'leave' || n >= STARS) continue;
        _p.set(e.x, e.y + 2.05 * e.scale * 1.6 + Math.sin(t * 2 + e.index) * 0.06, e.z);
        _q.setFromAxisAngle(UP, t * 1.2 + e.index);
        _s.setScalar(Math.max(0.01, e.scale));
        mesh.setMatrixAt(n++, _m.compose(_p, _q, _s));
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
    }
    const ring = rings.current;
    if (ring) {
      let n = 0;
      if (group) {
        for (const e of sim.tickets.values()) {
          const root = roots.get(e.key);
          if (!root || (sizes.get(root) ?? 0) < 2 || e.mode === 'leave' || n >= RINGS) continue;
          _p.set(e.x, e.y + 0.06, e.z);
          _q.identity();
          _s.setScalar(e.scale * (e.main ? 1.5 : 1));
          ring.setMatrixAt(n, _m.compose(_p, _q, _s));
          ring.setColorAt(n++, _c.setHSL((hash(root) % 360) / 360, 0.85, 0.56));
        }
      }
      ring.count = n;
      ring.instanceMatrix.needsUpdate = true;
      if (ring.instanceColor) ring.instanceColor.needsUpdate = true;
    }
    // Threads: from the selected or hovered ticket's family, parent → child, wherever they are.
    const key = hovered ?? useStore.getState().ticketKey;
    const pos = lines.getAttribute('position') as THREE.BufferAttribute;
    let v = 0;
    const root = key ? roots.get(key) : undefined;
    if (root && (sizes.get(root) ?? 0) > 1) {
      const byKey = new Map<string, { x: number; y: number; z: number; scale: number }>();
      for (const e of sim.tickets.values()) if (roots.get(e.key) === root && e.mode !== 'leave') byKey.set(e.key, e);
      for (const [k, e] of byKey) {
        const pk = data.ticketByKey.get(k)?.parentKey;
        const p = pk ? byKey.get(pk) : undefined;
        if (!p || v >= EDGES * 2) continue;
        pos.setXYZ(v++, p.x, p.y + 1.2 * p.scale, p.z);
        pos.setXYZ(v++, e.x, e.y + 1.0 * e.scale, e.z);
      }
      pos.needsUpdate = true;
    }
    lines.setDrawRange(0, v);
    dbg.edges = v / 2;
    dbg.stars = mesh?.count ?? 0;
    dbg.rings = ring?.count ?? 0;
    lineMat.opacity = 0.6 + Math.sin(t * 3) * 0.25;
  });
  return (
    <>
      <instancedMesh ref={stars} args={[starGeo, starMat, STARS]} frustumCulled={false} raycast={noRaycast} renderOrder={6} />
      <instancedMesh ref={rings} args={[ringGeo, ringMat, RINGS]} frustumCulled={false} raycast={noRaycast} renderOrder={3} />
      <lineSegments geometry={lines} material={lineMat} frustumCulled={false} raycast={noRaycast} renderOrder={8} />
    </>
  );
}

