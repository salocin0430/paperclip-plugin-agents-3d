// Reusable scene pieces: instanced prop batches and textured ground rectangles.
import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { getTemplate, useAssets, type TemplatePart } from './assets';
import type { Placement } from './layout';
import { TILE, groundMaterial, type GroundKind } from './textures';

const noRaycast = () => null;
const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);
const FLAT = new Set(['block', 'ring', 'disc', 'bulb']);

function InstancedPart({ part, items, shadow }: { part: TemplatePart; items: Placement[]; shadow: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    items.forEach((it, i) => {
      const s = it.s ?? 1;
      _p.set(it.x, it.y ?? 0, it.z);
      _q.setFromAxisAngle(UP, it.ry ?? 0);
      _s.set(it.sx ?? s, it.sy ?? s, it.sz ?? s);
      _m.compose(_p, _q, _s);
      mesh.setMatrixAt(i, _m2.multiplyMatrices(_m, part.matrix));
      if (part.tint) mesh.setColorAt(i, _c.set(it.color ?? '#ffffff'));
    });
    mesh.count = items.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.computeBoundingBox();
  }, [part, items]);
  return (
    <instancedMesh
      ref={ref}
      args={[part.geometry, part.material, items.length]}
      castShadow={shadow && !part.glow}
      receiveShadow={!part.glow}
      raycast={noRaycast}
      matrixAutoUpdate={false}
    />
  );
}

/** Draws any number of static props with one InstancedMesh per (asset key × material part). */
export function PropBatch({ placements }: { placements: Placement[] }) {
  const version = useAssets((s) => s.version);
  const groups = useMemo(() => {
    const by = new Map<string, Placement[]>();
    for (const p of placements) {
      let g = by.get(p.key);
      if (!g) by.set(p.key, (g = []));
      g.push(p);
    }
    return [...by.entries()].map(([key, items]) => ({ key, items, template: getTemplate(key) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placements, version]);
  return (
    <>
      {groups.map((g) =>
        g.template.parts.map((part, i) => (
          <InstancedPart key={`${g.key}:${g.template.source}:${i}:${g.items.length}`} part={part} items={g.items} shadow={!FLAT.has(g.key)} />
        )),
      )}
    </>
  );
}

export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** Textured rectangles (paths) merged into a single mesh per ground kind. */
export function GroundRects({ rects, kind, y = 0.03 }: { rects: Rect[]; kind: GroundKind; y?: number }) {
  const geometry = useMemo(() => {
    const n = rects.length;
    const pos = new Float32Array(n * 18);
    const uv = new Float32Array(n * 12);
    const nor = new Float32Array(n * 18);
    const tile = TILE[kind];
    rects.forEach((r, i) => {
      const v = [r.x0, r.z0, r.x0, r.z1, r.x1, r.z1, r.x0, r.z0, r.x1, r.z1, r.x1, r.z0];
      for (let k = 0; k < 6; k++) {
        const x = v[k * 2]!, z = v[k * 2 + 1]!;
        pos.set([x, y, z], i * 18 + k * 3);
        nor.set([0, 1, 0], i * 18 + k * 3);
        uv.set([x / tile, z / tile], i * 12 + k * 2);
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    return g;
  }, [rects, kind, y]);
  useLayoutEffect(() => () => geometry.dispose(), [geometry]);
  if (!rects.length) return null;
  return <mesh geometry={geometry} material={groundMaterial(kind)} receiveShadow raycast={noRaycast} />;
}

export { noRaycast };
