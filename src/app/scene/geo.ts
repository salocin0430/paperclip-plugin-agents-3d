import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

type V3 = [number, number, number];
interface Rot {
  rx?: number;
  ry?: number;
  rz?: number;
  s?: V3;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

/**
 * Tiny low-poly modelling kit: every primitive is baked (transform + flat vertex colour) into one
 * BufferGeometry, so a whole prop renders with a single shared material and can be instanced.
 */
export class Builder {
  private parts: THREE.BufferGeometry[] = [];

  add(geometry: THREE.BufferGeometry, pos: V3, color: string, rot: Rot = {}): this {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    _e.set(rot.rx ?? 0, rot.ry ?? 0, rot.rz ?? 0, 'YXZ');
    _q.setFromEuler(_e);
    _p.set(pos[0], pos[1], pos[2]);
    _s.set(rot.s?.[0] ?? 1, rot.s?.[1] ?? 1, rot.s?.[2] ?? 1);
    g.applyMatrix4(_m.compose(_p, _q, _s));
    g.computeVertexNormals();
    const n = g.getAttribute('position').count;
    const colors = new Float32Array(n * 3);
    _c.set(color);
    for (let i = 0; i < n; i++) {
      colors[i * 3] = _c.r;
      colors[i * 3 + 1] = _c.g;
      colors[i * 3 + 2] = _c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.deleteAttribute('uv');
    if (geometry !== g) geometry.dispose();
    this.parts.push(g);
    return this;
  }

  /** Box centred at pos. */
  box(w: number, h: number, d: number, pos: V3, color: string, rot?: Rot): this {
    return this.add(new THREE.BoxGeometry(w, h, d), pos, color, rot);
  }

  /** Cylinder along Y, centred at pos. */
  cyl(rTop: number, rBottom: number, h: number, seg: number, pos: V3, color: string, rot?: Rot): this {
    return this.add(new THREE.CylinderGeometry(rTop, rBottom, h, seg), pos, color, rot);
  }

  cone(r: number, h: number, seg: number, pos: V3, color: string, rot?: Rot): this {
    return this.add(new THREE.ConeGeometry(r, h, seg), pos, color, rot);
  }

  ico(r: number, detail: number, pos: V3, color: string, rot?: Rot): this {
    return this.add(new THREE.IcosahedronGeometry(r, detail), pos, color, rot);
  }

  /** Half pipe (barrel roof) along Z, resting on y = pos.y. */
  barrel(r: number, len: number, seg: number, pos: V3, color: string, rot?: Rot): this {
    const g = new THREE.CylinderGeometry(r, r, len, seg, 1, false, -Math.PI / 2, Math.PI);
    g.rotateX(-Math.PI / 2);
    return this.add(g, pos, color, rot);
  }

  get empty(): boolean {
    return this.parts.length === 0;
  }

  build(): THREE.BufferGeometry {
    if (!this.parts.length) return new THREE.BufferGeometry();
    const merged = mergeGeometries(this.parts, false)!;
    this.parts.forEach((p) => p.dispose());
    this.parts = [];
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    return merged;
  }
}

/** The one material every procedural prop shares. */
export const sharedMaterial = new THREE.MeshStandardMaterial({
  vertexColors: true,
  flatShading: true,
  roughness: 0.82,
  metalness: 0.02,
});

/**
 * Everything that emits light — windows, lanterns, fairy lights, screens, mushrooms — shares this unlit
 * material. Its brightness follows the time of day (see daynight.ts): modest at noon, over-bright at
 * night so it blooms on high quality and still reads as "lit" on low. No real lights are involved.
 */
export const glowShared = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, fog: true });

export function glowMaterial(color: string, intensity = 2.2): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), toneMapped: false });
}

export const easeInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const clamp01 = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t);
export const damp = (cur: number, target: number, lambda: number, dt: number): number => cur + (target - cur) * (1 - Math.exp(-lambda * dt));

export function dampAngle(cur: number, target: number, lambda: number, dt: number): number {
  let d = (target - cur) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return cur + d * (1 - Math.exp(-lambda * dt));
}
