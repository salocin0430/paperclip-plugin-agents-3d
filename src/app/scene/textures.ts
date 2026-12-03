// Small procedural canvas textures: enough surface detail for the diorama without shipping image files.
import * as THREE from 'three';
import { rng } from '../util/env';
import { P } from './palette';

const cache = new Map<string, THREE.Texture>();

function make(name: string, size: number, draw: (g: CanvasRenderingContext2D, s: number, r: () => number) => void): THREE.Texture {
  let t = cache.get(name);
  if (t) return t;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  draw(g, size, rng(name.length * 977 + 13));
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  cache.set(name, tex);
  return tex;
}

function shade(hex: string, k: number): string {
  const c = new THREE.Color(hex);
  c.offsetHSL(0, 0, k);
  return `#${c.getHexString()}`;
}

/** Faceted fill: random triangles a touch lighter/darker than the base colour (low-poly feel, tiles seamlessly enough). */
function facets(g: CanvasRenderingContext2D, s: number, r: () => number, base: string, n: number, amp: number, cell = 32): void {
  g.fillStyle = base;
  g.fillRect(0, 0, s, s);
  for (let i = 0; i < n; i++) {
    const x = r() * s, y = r() * s, a = r() * 6.28, d = cell * (0.5 + r());
    g.fillStyle = shade(base, (r() - 0.5) * amp);
    for (const [ox, oy] of [[0, 0], [s, 0], [-s, 0], [0, s], [0, -s]] as const) {
      g.beginPath();
      g.moveTo(x + ox + Math.cos(a) * d, y + oy + Math.sin(a) * d);
      g.lineTo(x + ox + Math.cos(a + 2.1) * d, y + oy + Math.sin(a + 2.1) * d);
      g.lineTo(x + ox + Math.cos(a + 4.2) * d, y + oy + Math.sin(a + 4.2) * d);
      g.fill();
    }
  }
}

function speckle(g: CanvasRenderingContext2D, s: number, r: () => number, color: string, n: number, alpha: number): void {
  g.fillStyle = color;
  g.globalAlpha = alpha;
  for (let i = 0; i < n; i++) g.fillRect(r() * s, r() * s, 1 + r() * 2, 1 + r() * 2);
  g.globalAlpha = 1;
}

export type GroundKind = 'snow' | 'path';

/** World units covered by one repeat of each texture. */
export const TILE: Record<GroundKind, number> = { snow: 42, path: 14 };

export function groundTexture(kind: GroundKind): THREE.Texture {
  return make(kind, 256, (g, s, r) => {
    if (kind === 'snow') {
      // Faceted drifts in cool whites, with a few sparkles.
      facets(g, s, r, P.snow, 80, 0.05, 34);
      speckle(g, s, r, P.snowBlue, 160, 0.35);
      speckle(g, s, r, '#ffffff', 220, 0.9);
    } else {
      // Trodden path: packed snow with earth showing through.
      facets(g, s, r, '#dccfbf', 46, 0.05, 30);
      speckle(g, s, r, P.woodDark, 260, 0.22);
      speckle(g, s, r, '#ffffff', 300, 0.5);
    }
  });
}

/** Scrolling dash used by journey routes. */
export function routeTexture(): THREE.Texture {
  return make('route', 64, (g, s) => {
    g.clearRect(0, 0, s, s);
    const grad = g.createLinearGradient(0, 0, s, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0.15)');
    grad.addColorStop(0.55, 'rgba(255,255,255,1)');
    grad.addColorStop(0.75, 'rgba(255,255,255,1)');
    grad.addColorStop(0.76, 'rgba(255,255,255,0.15)');
    grad.addColorStop(1, 'rgba(255,255,255,0.15)');
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
  });
}

const matCache = new Map<string, THREE.MeshStandardMaterial>();

export function groundMaterial(kind: GroundKind): THREE.MeshStandardMaterial {
  let m = matCache.get(kind);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ map: groundTexture(kind), roughness: 0.92, metalness: 0, flatShading: true });
    matCache.set(kind, m);
  }
  return m;
}
