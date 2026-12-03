// Procedural low-poly models for the enchanted winter forest. Every asset key used by the layouts has one,
// so the scene never depends on the model pack; a GLB listed in the manifest replaces the matching key and
// is normalised to the same footprint (see assets.ts).
// Convention: origin on the ground at the centre of the footprint, front towards +Z, 1 unit ≈ 1 m (toy scale).
// Each model is up to four merged geometries: base (fixed colours), tint (takes the instance colour),
// glow (emits light: windows, lanterns, screens) and glowTint (emits light in the instance colour).
import type * as THREE from 'three';
import { Builder } from './geo';
import { P } from './palette';

export interface FallbackGeometry {
  base: THREE.BufferGeometry | null;
  tint: THREE.BufferGeometry | null;
  glow: THREE.BufferGeometry | null;
  glowTint: THREE.BufferGeometry | null;
}

type Def = (b: Builder, t: Builder, g: Builder, gt: Builder) => void;
const H = Math.PI / 2;
const W = '#ffffff';

/** Snowy conifer: stacked cones, each with a cap of snow. */
function pine(b: Builder, tiers: number, r: number, h: number, y0 = 0.9): void {
  b.cyl(r * 0.13, r * 0.18, y0 + 0.2, 5, [0, (y0 + 0.2) / 2, 0], P.trunk);
  for (let i = 0; i < tiers; i++) {
    const k = 1 - i / (tiers + 0.6);
    const th = (h / tiers) * 1.45;
    const y = y0 + (i * h) / tiers + th / 2;
    b.cone(r * k, th, 7, [0, y, 0], i % 2 ? P.pine : P.pineDark, { ry: i * 0.5 });
    b.cone(r * k * 0.74, th * 0.5, 7, [0, y + th * 0.27, 0], P.snow, { ry: i * 0.5 + 0.2 });
  }
}

/** Open-fronted office: floor, back wall with lit windows, low side walls, a half roof over the back. */
function office(b: Builder, t: Builder, g: Builder, o: { wall: string; trim: string; w?: number; d?: number; stone?: boolean; round?: boolean }): void {
  const w = o.w ?? 26, d = o.d ?? 13, hw = w / 2, hd = d / 2;
  b.box(w + 1, 0.3, d + 1, [0, 0.15, 0], P.woodDark);
  b.box(w, 0.12, d, [0, 0.36, 0], P.floor);
  for (let i = -4; i <= 4; i++) b.box(0.08, 0.02, d, [(i * w) / 9.4, 0.43, 0], P.woodLight);
  // back wall
  b.box(w, 5.2, 0.6, [0, 3.0, -hd + 0.3], o.wall);
  if (o.stone) b.box(w + 0.1, 1.3, 0.7, [0, 1.05, -hd + 0.3], P.stone);
  for (let i = 0; i < 5; i++) {
    const x = -hw + 3 + (i * (w - 6)) / 4;
    if (o.round) g.cyl(0.85, 0.85, 0.12, 10, [x, 3.5, -hd + 0.66], P.warm, { rx: H });
    else g.box(1.7, 1.5, 0.1, [x, 3.5, -hd + 0.64], P.warm);
    b.box(o.round ? 0.12 : 1.9, 0.14, 0.16, [x, o.round ? 3.5 : 2.68, -hd + 0.68], P.woodDark);
    if (!o.round) b.box(0.12, 1.5, 0.14, [x, 3.5, -hd + 0.68], P.woodDark);
  }
  // side walls step down towards the open front
  for (const sx of [-1, 1]) {
    b.box(0.6, 5.2, 4.2, [sx * (hw - 0.3), 3.0, -hd + 2.1], o.wall);
    b.box(0.6, 2.4, d - 4.2, [sx * (hw - 0.3), 1.6, 2.1], o.wall);
    b.box(0.7, 0.26, d - 4.1, [sx * (hw - 0.3), 2.9, 2.1], P.snow);
    b.box(0.5, 5.6, 0.5, [sx * (hw - 0.3), 2.8, hd - 0.3], P.woodDark);
    g.box(0.12, 1.1, 1.3, [sx * (hw - 0.02), 3.6, -hd + 2.2], P.warm);
  }
  // beams and half roof
  b.box(w + 0.6, 0.4, 0.4, [0, 5.7, hd - 0.3], P.woodDark);
  b.box(w + 0.6, 0.4, 0.4, [0, 5.7, -hd + 4.3], P.woodDark);
  t.box(w + 1.6, 0.34, 5.6, [0, 6.35, -hd + 2.3], W, { rx: -0.22 });
  b.box(w + 1.8, 0.3, 5.0, [0, 6.72, -hd + 2.0], P.snow, { rx: -0.22 });
  t.box(w + 1.7, 0.5, 0.3, [0, 5.72, -hd + 4.95], '#d8d8d8');
  // chimney
  b.box(1.5, 3.0, 1.5, [hw - 4, 7.2, -hd + 1.6], P.stone);
  b.box(1.8, 0.3, 1.8, [hw - 4, 8.8, -hd + 1.6], P.snow);
  // icicles of light along the front beam
  for (let i = 0; i < 12; i++) g.box(0.12, 0.3 + (i % 3) * 0.14, 0.12, [-hw + 1.2 + (i * (w - 2.4)) / 11, 5.3 - (i % 3) * 0.07, hd - 0.3], i % 2 ? P.warm : P.cool);
}

const defs: Record<string, Def> = {
  /* ───────── forest ───────── */
  pine: (b) => pine(b, 3, 1.5, 3.4),
  pine_tall: (b) => pine(b, 4, 1.7, 5.6, 1.2),
  pine_small: (b) => pine(b, 2, 1.0, 1.8, 0.5),
  tree_bare(b) {
    b.cyl(0.14, 0.24, 2.6, 5, [0, 1.3, 0], P.trunk);
    b.cyl(0.07, 0.12, 1.5, 4, [0.45, 2.7, 0], P.trunk, { rz: -0.7 });
    b.cyl(0.06, 0.1, 1.3, 4, [-0.4, 2.9, 0.1], P.trunk, { rz: 0.8 });
    b.ico(0.5, 0, [0.95, 3.25, 0], P.snow, { s: [1.3, 0.5, 1] });
    b.ico(0.45, 0, [-0.85, 3.4, 0.1], P.snow, { s: [1.3, 0.5, 1] });
  },
  /** The big decorated tree of a clearing. */
  xmas_tree(b, _t, g, gt) {
    pine(b, 5, 4.2, 12, 1.6);
    const cols = [P.red, P.gold, P.cool, P.magic, P.warm];
    for (let i = 0; i < 46; i++) {
      const k = i / 46;
      const y = 2.6 + k * 11;
      const r = 3.9 * (1 - k * 0.86) + 0.15;
      const a = i * 2.39996;
      g.ico(0.22, 0, [Math.cos(a) * r, y, Math.sin(a) * r], cols[i % cols.length]!);
    }
    // garland of light spiralling up
    for (let i = 0; i < 70; i++) {
      const k = i / 70;
      const a = k * Math.PI * 9;
      const r = 4.1 * (1 - k * 0.88) + 0.1;
      gt.box(0.14, 0.14, 0.14, [Math.cos(a) * r, 2.2 + k * 11.6, Math.sin(a) * r], W);
    }
    g.cone(0.55, 1.1, 5, [0, 15.2, 0], P.gold);
    g.cone(0.55, 1.1, 5, [0, 14.6, 0], P.gold, { rx: Math.PI });
    g.box(1.7, 0.2, 0.2, [0, 14.9, 0], P.gold);
  },
  /** Smaller decorated tree: the "entregados" pile of each office sits under it. */
  deliver_tree(b, _t, g, gt) {
    pine(b, 4, 2.3, 6.2, 1.0);
    const cols = [P.red, P.gold, P.cool, P.magic];
    for (let i = 0; i < 22; i++) {
      const k = i / 22;
      const a = i * 2.39996;
      const r = 2.1 * (1 - k * 0.85) + 0.1;
      g.ico(0.15, 0, [Math.cos(a) * r, 1.7 + k * 5.6, Math.sin(a) * r], cols[i % cols.length]!);
    }
    for (let i = 0; i < 30; i++) {
      const k = i / 30;
      const a = k * Math.PI * 6;
      gt.box(0.1, 0.1, 0.1, [Math.cos(a) * (2.25 * (1 - k * 0.86)), 1.4 + k * 6, Math.sin(a) * (2.25 * (1 - k * 0.86))], W);
    }
    g.cone(0.3, 0.7, 5, [0, 8.0, 0], P.gold);
  },
  bush_snow(b) {
    b.ico(0.7, 0, [0, 0.4, 0], P.pineDark, { s: [1.2, 0.75, 1] });
    b.ico(0.55, 0, [0.1, 0.72, 0], P.snow, { s: [1.25, 0.5, 1.05] });
  },
  rock(b) {
    b.ico(1, 0, [0, 0.4, 0], P.stone, { s: [1.3, 0.7, 1], ry: 0.6 });
    b.ico(0.7, 0, [0.1, 0.78, 0], P.snow, { s: [1.3, 0.35, 1] });
  },
  stump(b) {
    b.cyl(0.45, 0.55, 0.6, 7, [0, 0.3, 0], P.log);
    b.cyl(0.42, 0.42, 0.08, 7, [0, 0.63, 0], P.snow);
  },
  log_pile(b) {
    for (const [x, y] of [[-0.45, 0.3], [0.45, 0.3], [0, 0.85]] as const) {
      b.cyl(0.3, 0.3, 1.8, 6, [x, y, 0], P.log, { rx: H });
      b.cyl(0.22, 0.22, 1.82, 6, [x, y, 0], P.woodLight, { rx: H });
    }
    b.box(1.2, 0.14, 1.7, [0, 1.2, 0], P.snow);
  },
  snow_pile(b) {
    b.ico(1, 0, [0, 0.1, 0], P.snow, { s: [1.5, 0.45, 1.2], ry: 0.4 });
    b.ico(0.7, 0, [0.8, 0.05, 0.3], P.snowShade, { s: [1.3, 0.4, 1] });
  },
  snowman(b, t) {
    b.ico(0.7, 1, [0, 0.6, 0], P.snow);
    b.ico(0.5, 1, [0, 1.5, 0], P.snow);
    b.ico(0.36, 1, [0, 2.2, 0], P.snow);
    b.cone(0.07, 0.4, 5, [0, 2.2, 0.45], P.orange, { rx: H });
    b.box(0.07, 0.07, 0.04, [-0.13, 2.32, 0.32], P.dark);
    b.box(0.07, 0.07, 0.04, [0.13, 2.32, 0.32], P.dark);
    t.cyl(0.4, 0.4, 0.16, 8, [0, 1.92, 0], W);
    t.box(0.16, 0.6, 0.1, [0.25, 1.62, 0.36], W);
    b.cyl(0.3, 0.3, 0.42, 8, [0, 2.7, 0], P.dark);
    b.cyl(0.44, 0.44, 0.06, 8, [0, 2.5, 0], P.dark);
    b.cyl(0.03, 0.03, 0.9, 4, [0.75, 1.6, 0], P.trunk, { rz: -1.0 });
    b.cyl(0.03, 0.03, 0.9, 4, [-0.75, 1.6, 0], P.trunk, { rz: 1.0 });
  },
  mushroom(b, _t, g) {
    b.cyl(0.1, 0.14, 0.45, 6, [0, 0.22, 0], '#eef3f0');
    g.cone(0.42, 0.34, 7, [0, 0.6, 0], P.mushroom);
    b.cyl(0.06, 0.09, 0.28, 5, [0.38, 0.14, 0.15], '#eef3f0');
    g.cone(0.24, 0.2, 6, [0.38, 0.37, 0.15], P.mushroom);
  },
  crystal(_b, _t, g) {
    g.cone(0.28, 1.3, 5, [0, 0.75, 0], P.magic);
    g.cone(0.28, 0.3, 5, [0, 0.12, 0], P.magic, { rx: Math.PI });
    g.cone(0.18, 0.8, 5, [0.36, 0.45, 0.1], P.cool, { rz: -0.35 });
    g.cone(0.15, 0.6, 5, [-0.3, 0.35, -0.1], P.cool, { rz: 0.4 });
  },
  mountain(b) {
    b.cone(1, 1, 6, [0, 0.5, 0], '#8fa0b8', { ry: 0.3 });
    b.cone(0.52, 0.52, 6, [0, 0.76, 0], P.snow, { ry: 0.3 });
    b.cone(0.7, 0.66, 5, [0.75, 0.33, 0.2], '#9fb0c6', { ry: 1 });
    b.cone(0.36, 0.34, 5, [0.75, 0.5, 0.2], P.snow, { ry: 1 });
  },

  /* ───────── buildings ───────── */
  /** A company's main office in the valley: big log cabin, roof in the company colour. */
  cabin_main(b, t, g) {
    b.box(15, 0.5, 10.6, [0, 0.25, 0], P.stone);
    b.box(14, 4.6, 9.6, [0, 2.8, 0], P.wood);
    for (let i = 0; i < 6; i++) b.box(14.2, 0.1, 9.8, [0, 1.0 + i * 0.72, 0], P.woodDark);
    // gabled roof (two tinted slabs) with snow
    for (const sz of [-1, 1]) {
      t.box(15.6, 0.45, 6.6, [0, 6.6, sz * 2.7], W, { rx: sz * 0.62 });
      b.box(15.8, 0.34, 5.4, [0, 7.05, sz * 2.45], P.snow, { rx: sz * 0.62 });
    }
    for (const sx of [-1, 1]) b.box(0.5, 3.0, 9.0, [sx * 6.75, 5.9, 0], P.wood, { s: [1, 1, 0.52] });
    b.box(1.6, 3.4, 1.6, [4.5, 8.2, -1.5], P.stone);
    b.box(1.9, 0.3, 1.9, [4.5, 10.0, -1.5], P.snow);
    // door, lit windows, porch
    b.box(2.0, 3.2, 0.3, [0, 2.1, 4.86], P.woodDark);
    g.box(0.5, 0.5, 0.1, [0, 3.1, 5.03], P.warm);
    for (const x of [-4.6, 4.6]) {
      g.box(2.2, 1.9, 0.12, [x, 3.0, 4.86], P.warm);
      b.box(2.5, 0.16, 0.2, [x, 2.0, 4.92], P.woodDark);
      b.box(0.14, 1.9, 0.16, [x, 3.0, 4.94], P.woodDark);
      b.box(2.2, 0.14, 0.16, [x, 3.0, 4.94], P.woodDark);
    }
    for (const sx of [-1, 1]) g.box(0.12, 1.6, 2.0, [sx * 7.02, 3.0, 0], P.warm);
    t.box(4.2, 0.3, 2.4, [0, 4.4, 6.0], W, { rx: 0.2 });
    b.box(4.4, 0.22, 2.2, [0, 4.66, 5.9], P.snow, { rx: 0.2 });
    b.box(0.3, 3.9, 0.3, [-1.8, 1.95, 6.9], P.woodDark);
    b.box(0.3, 3.9, 0.3, [1.8, 1.95, 6.9], P.woodDark);
    g.ico(0.26, 0, [0, 3.7, 6.6], P.warmDeep);
    for (let i = 0; i < 14; i++) g.box(0.14, 0.3 + (i % 3) * 0.12, 0.14, [-6.8 + i * 1.05, 4.75 - (i % 3) * 0.06, 5.2], i % 2 ? P.warm : P.cool);
  },
  cabin_small(b, t, g) {
    b.box(6.4, 0.3, 5.4, [0, 0.15, 0], P.stone);
    b.box(6, 3.0, 5, [0, 1.8, 0], P.wood);
    for (const sz of [-1, 1]) {
      t.box(7, 0.34, 3.6, [0, 4.3, sz * 1.45], W, { rx: sz * 0.66 });
      b.box(7.1, 0.26, 2.9, [0, 4.62, sz * 1.3], P.snow, { rx: sz * 0.66 });
    }
    for (const sx of [-1, 1]) b.box(0.4, 1.9, 4.6, [sx * 2.8, 3.9, 0], P.wood, { s: [1, 1, 0.5] });
    b.box(1.2, 2.2, 0.2, [-1.2, 1.4, 2.52], P.woodDark);
    g.box(1.5, 1.2, 0.1, [1.3, 2.0, 2.52], P.warm);
    b.box(0.1, 1.2, 0.14, [1.3, 2.0, 2.56], P.woodDark);
    b.box(0.9, 1.8, 0.9, [1.6, 5.2, -0.8], P.stone);
    b.box(1.1, 0.2, 1.1, [1.6, 6.2, -0.8], P.snow);
  },
  // Project offices (contract themes → three styles) and the shared workshop for work without a project.
  office_workshop: (b, t, g) => office(b, t, g, { wall: P.wood, trim: P.roofRed }),
  office_cottage: (b, t, g) => office(b, t, g, { wall: P.wall, trim: P.roofRed, stone: true }),
  office_treehouse(b, t, g) {
    office(b, t, g, { wall: P.woodLight, trim: P.pine, round: true });
    // the great tree the office is built around
    b.cyl(1.6, 2.3, 9, 8, [-9.5, 4.5, -8.6], P.trunk);
    b.cyl(0.5, 0.8, 4, 5, [-7.4, 8.4, -8.2], P.trunk, { rz: -0.9 });
    b.ico(4.6, 0, [-9.5, 11.2, -8.6], P.pineDark, { s: [1.15, 0.8, 1.1] });
    b.ico(3.6, 0, [-6.2, 12.4, -7.6], P.pine, { s: [1.1, 0.75, 1] });
    b.ico(3.6, 0, [-9.6, 13.4, -8.6], P.snow, { s: [1.2, 0.42, 1.1] });
    b.ico(2.8, 0, [-6.2, 14.0, -7.6], P.snow, { s: [1.1, 0.4, 1] });
    g.cyl(0.5, 0.5, 0.12, 8, [-9.5, 4.6, -6.35], P.warm, { rx: H });
    g.ico(0.3, 0, [-8.3, 7.2, -7.2], P.mushroom);
    g.ico(0.3, 0, [-10.9, 6.2, -7.2], P.magic);
  },
  office_shed(b, t, g) {
    office(b, t, g, { wall: P.woodDark, trim: P.stone, w: 22, d: 11 });
  },

  /* ───────── furniture ───────── */
  desk_laptop(b, _t, g) {
    b.box(2.0, 0.12, 1.0, [0, 0.95, 0], P.woodLight);
    for (const [x, z] of [[-0.9, -0.4], [0.9, -0.4], [-0.9, 0.4], [0.9, 0.4]] as const) b.box(0.12, 0.9, 0.12, [x, 0.45, z], P.woodDark);
    b.box(0.6, 0.04, 0.42, [-0.35, 1.03, -0.05], P.metalDark);
    g.box(0.58, 0.4, 0.04, [-0.35, 1.25, -0.27], P.screen, { rx: -0.2 });
    b.cyl(0.09, 0.07, 0.16, 6, [0.6, 1.09, 0.2], P.red);
    b.box(0.36, 0.05, 0.28, [0.55, 1.03, -0.22], P.white);
    // stool behind the desk
    b.cyl(0.3, 0.3, 0.1, 7, [0, 0.55, -1.0], P.wood);
    b.cyl(0.07, 0.07, 0.5, 5, [0, 0.27, -1.0], P.woodDark);
  },
  workbench(b, _t, g) {
    b.box(2.6, 0.16, 1.3, [0, 1.0, 0], P.wood);
    for (const [x, z] of [[-1.15, -0.5], [1.15, -0.5], [-1.15, 0.5], [1.15, 0.5]] as const) b.box(0.16, 0.95, 0.16, [x, 0.47, z], P.woodDark);
    b.box(2.4, 0.08, 1.1, [0, 0.35, 0], P.woodDark);
    b.box(0.5, 0.2, 0.2, [-0.9, 1.18, -0.4], P.red);
    b.cyl(0.06, 0.06, 0.6, 5, [0.9, 1.14, -0.4], P.metal, { rz: H });
    g.ico(0.14, 0, [1.1, 1.75, -0.5], P.warm);
    b.cyl(0.03, 0.03, 0.7, 4, [1.1, 1.4, -0.5], P.metalDark);
  },
  shelf(b, t) {
    b.box(2.2, 3.0, 0.5, [0, 1.5, 0], P.woodDark);
    for (let r = 0; r < 3; r++) {
      b.box(2.0, 0.08, 0.5, [0, 0.55 + r * 0.9, 0.02], P.wood);
      for (let i = 0; i < 6; i++) t.box(0.22, 0.5 + ((i + r) % 3) * 0.1, 0.36, [-0.8 + i * 0.32, 0.86 + r * 0.9 + ((i + r) % 3) * 0.05, 0.06], ['#ffffff', '#cfcfcf', '#9a9a9a'][(i + r) % 3]!);
    }
    b.box(2.3, 0.14, 0.6, [0, 3.07, 0], P.snow);
  },
  gift_shelf(b) {
    for (const x of [-2.4, 2.4]) b.box(0.2, 2.2, 1.2, [x, 1.1, 0], P.woodDark);
    b.box(5, 0.14, 1.3, [0, 0.9, 0], P.wood);
    b.box(5, 0.14, 1.3, [0, 2.0, 0], P.wood);
    b.box(5.2, 0.12, 1.4, [0, 2.26, 0], P.snow);
  },
  notice_board(b, t, g) {
    b.box(0.18, 2.6, 0.18, [-1.2, 1.3, 0], P.woodDark);
    b.box(0.18, 2.6, 0.18, [1.2, 1.3, 0], P.woodDark);
    b.box(2.8, 1.7, 0.14, [0, 1.9, 0], P.wood);
    b.box(2.5, 1.4, 0.06, [0, 1.9, 0.1], '#e9dcc0');
    t.box(0.55, 0.6, 0.04, [-0.75, 2.1, 0.15], W);
    b.box(0.55, 0.6, 0.04, [0, 1.75, 0.15], P.white);
    b.box(0.5, 0.5, 0.04, [0.75, 2.1, 0.15], '#ffe9a8');
    b.box(3.0, 0.14, 0.4, [0, 2.86, 0], P.snow);
    g.ico(0.12, 0, [0, 3.05, 0.1], P.warm);
  },
  mailbox(b, t) {
    b.cyl(0.1, 0.14, 1.5, 5, [0, 0.75, 0], P.woodDark);
    t.box(0.7, 0.55, 1.0, [0, 1.75, 0], W);
    t.cyl(0.35, 0.35, 1.0, 8, [0, 2.02, 0], W, { rx: H });
    b.box(0.5, 0.06, 0.08, [0, 1.85, 0.52], P.dark);
    b.box(0.06, 0.5, 0.3, [0.38, 2.15, 0.2], P.gold);
    b.box(0.8, 0.1, 1.1, [0, 2.4, 0], P.snow);
  },
  mail_sack(b) {
    b.ico(0.6, 0, [0, 0.5, 0], '#c9b28a', { s: [1, 1.1, 1] });
    b.cyl(0.2, 0.32, 0.3, 6, [0, 1.15, 0], '#c9b28a');
    b.box(0.5, 0.06, 0.5, [0, 1.06, 0], P.red);
    b.box(0.5, 0.36, 0.04, [0.1, 1.4, 0.05], P.white, { rz: 0.3 });
    b.box(0.46, 0.32, 0.04, [-0.12, 1.36, -0.05], '#ffe9a8', { rz: -0.25 });
  },
  inspect_table(b, _t, g) {
    b.cyl(1.3, 1.3, 0.14, 10, [0, 1.0, 0], P.wood);
    b.cyl(0.2, 0.34, 0.95, 6, [0, 0.47, 0], P.woodDark);
    // the magnifying lantern on its arm
    b.cyl(0.07, 0.07, 2.4, 5, [-1.1, 2.1, -0.4], P.metalDark);
    b.cyl(0.06, 0.06, 1.3, 5, [-0.55, 3.2, -0.25], P.metalDark, { rz: H - 0.25 });
    b.cyl(0.5, 0.5, 0.1, 10, [0, 3.0, -0.1], P.gold, { rx: 0.25 });
    g.cyl(0.42, 0.42, 0.12, 10, [0, 3.0, -0.1], P.cool, { rx: 0.25 });
  },
  owl_perch(b, _t, g) {
    b.cyl(0.08, 0.12, 2.6, 5, [0, 1.3, 0], P.trunk);
    b.cyl(0.06, 0.06, 1.2, 5, [0, 2.5, 0], P.trunk, { rz: H });
    b.ico(0.34, 0, [0, 2.95, 0], '#8a6f52', { s: [0.9, 1.15, 0.85] });
    b.ico(0.26, 0, [0, 3.38, 0.02], '#9a7d5e');
    b.cone(0.08, 0.2, 4, [-0.15, 3.62, 0], '#8a6f52');
    b.cone(0.08, 0.2, 4, [0.15, 3.62, 0], '#8a6f52');
    g.ico(0.07, 0, [-0.1, 3.42, 0.22], P.gold);
    g.ico(0.07, 0, [0.1, 3.42, 0.22], P.gold);
    b.cone(0.05, 0.12, 4, [0, 3.33, 0.26], P.orange, { rx: H });
    b.ico(0.2, 0, [0, 2.75, 0.14], '#e9dcc0', { s: [0.8, 1, 0.5] });
  },
  sleigh(b, t, g) {
    t.box(1.9, 0.9, 3.4, [0, 1.05, 0], W);
    t.box(1.9, 1.3, 0.3, [0, 1.6, -1.6], W);
    t.box(1.9, 0.5, 0.3, [0, 1.45, 1.7], W, { rx: -0.5 });
    b.box(1.7, 0.2, 1.0, [0, 1.3, -0.7], P.woodDark);
    for (const sx of [-1, 1]) {
      b.box(0.1, 0.1, 4.4, [sx * 0.85, 0.12, 0.1], P.gold);
      b.box(0.1, 0.6, 0.1, [sx * 0.85, 0.4, 1.0], P.gold);
      b.box(0.1, 0.6, 0.1, [sx * 0.85, 0.4, -1.0], P.gold);
      b.box(0.1, 0.5, 0.1, [sx * 0.85, 0.3, 2.3], P.gold, { rx: 0.9 });
    }
    b.ico(0.7, 0, [0, 1.75, 0.5], '#c9b28a', { s: [1, 0.9, 1] });
    b.box(0.5, 0.5, 0.5, [-0.4, 1.75, -0.25], P.red);
    b.box(0.44, 0.44, 0.44, [0.45, 1.72, -0.2], P.green);
    g.ico(0.14, 0, [0.85, 1.7, 1.75], P.warm);
    g.ico(0.14, 0, [-0.85, 1.7, 1.75], P.warm);
  },
  reindeer(b, _t, g) {
    b.box(0.55, 0.6, 1.3, [0, 1.15, 0], '#9a6b44');
    b.box(0.4, 0.5, 0.5, [0, 1.75, 0.75], '#9a6b44', { rx: -0.4 });
    b.box(0.3, 0.3, 0.45, [0, 1.95, 1.05], '#a87a52');
    g.ico(0.09, 0, [0, 1.95, 1.3], P.red);
    for (const [x, z] of [[-0.2, 0.5], [0.2, 0.5], [-0.2, -0.5], [0.2, -0.5]] as const) b.box(0.12, 0.9, 0.12, [x, 0.45, z], '#7a5234');
    for (const sx of [-1, 1]) {
      b.box(0.05, 0.5, 0.05, [sx * 0.16, 2.35, 0.9], '#e9dcc0', { rz: -sx * 0.4 });
      b.box(0.05, 0.3, 0.05, [sx * 0.32, 2.5, 0.9], '#e9dcc0', { rz: -sx * 1.1 });
    }
    b.box(0.14, 0.14, 0.2, [0, 1.3, -0.72], P.white);
  },
  /** Where finished work leaves: an arch of living wood with a ring of light. */
  portal(b, _t, g) {
    for (const sx of [-1, 1]) b.cyl(0.3, 0.42, 4.2, 6, [sx * 1.9, 2.1, 0], P.trunk, { rz: sx * 0.12 });
    b.cyl(0.26, 0.26, 3.6, 6, [0, 4.4, 0], P.trunk, { rz: H });
    b.box(4.2, 0.3, 0.9, [0, 4.75, 0], P.snow);
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      g.box(0.26, 0.26, 0.12, [Math.cos(a) * 1.35, 2.3 + Math.sin(a) * 1.6, 0], i % 2 ? P.magic : P.cool, { rz: a });
    }
    g.cyl(1.1, 1.1, 0.04, 14, [0, 2.3, 0], '#4b3f8a', { rx: H, s: [1, 1, 1.25] });
    g.ico(0.2, 0, [-1.9, 4.5, 0.3], P.mushroom);
    g.ico(0.2, 0, [1.9, 4.5, 0.3], P.mushroom);
  },
  campfire(b, _t, g) {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      b.ico(0.32, 0, [Math.cos(a) * 1.25, 0.18, Math.sin(a) * 1.25], P.stone, { ry: a });
    }
    for (let i = 0; i < 4; i++) b.cyl(0.14, 0.16, 1.6, 5, [0, 0.45, 0], P.log, { rz: 0.95, ry: (i * Math.PI) / 2 });
    g.cone(0.5, 1.5, 6, [0, 1.0, 0], P.fire);
    g.cone(0.34, 1.1, 5, [0.2, 0.95, 0.1], P.warm, { ry: 1 });
    g.cone(0.26, 0.8, 5, [-0.22, 0.8, -0.12], P.gold, { ry: 2 });
  },
  log_bench(b) {
    b.cyl(0.36, 0.36, 2.4, 7, [0, 0.42, 0], P.log, { rz: H });
    b.box(2.3, 0.1, 0.5, [0, 0.72, 0], P.woodLight);
    b.cyl(0.26, 0.26, 0.5, 6, [-0.8, 0.2, 0], P.woodDark, { rx: H });
    b.cyl(0.26, 0.26, 0.5, 6, [0.8, 0.2, 0], P.woodDark, { rx: H });
  },
  cocoa_stand(b, t, g) {
    b.box(3.2, 1.1, 1.3, [0, 0.55, 0], P.wood);
    b.box(3.4, 0.12, 1.5, [0, 1.16, 0], P.woodLight);
    for (const x of [-1.5, 1.5]) b.box(0.14, 2.2, 0.14, [x, 2.2, -0.5], P.woodDark);
    t.box(3.8, 0.2, 2.2, [0, 3.3, 0.1], W, { rx: 0.22 });
    b.box(3.9, 0.16, 1.9, [0, 3.5, 0], P.snow, { rx: 0.22 });
    b.cyl(0.32, 0.26, 0.5, 8, [-0.8, 1.47, 0], P.metalDark);
    for (const x of [0.2, 0.7, 1.2]) b.cyl(0.12, 0.1, 0.2, 6, [x, 1.32, 0.2], P.red);
    g.ico(0.2, 0, [0, 2.9, 0.4], P.warmDeep);
    g.ico(0.1, 0, [-0.8, 1.9, 0], '#fff3da');
  },
  lantern_post(b, _t, g) {
    b.cyl(0.08, 0.12, 2.6, 5, [0, 1.3, 0], P.woodDark);
    b.box(0.08, 0.08, 0.7, [0, 2.55, 0.3], P.woodDark);
    b.box(0.34, 0.08, 0.34, [0, 2.42, 0.6], P.dark);
    g.box(0.26, 0.4, 0.26, [0, 2.16, 0.6], P.warm);
    b.box(0.34, 0.06, 0.34, [0, 1.94, 0.6], P.dark);
    b.box(0.2, 0.1, 0.2, [0, 2.68, 0], P.snow);
  },
  light_pole(b) {
    b.cyl(0.07, 0.11, 3.6, 5, [0, 1.8, 0], P.woodDark);
    b.box(0.22, 0.1, 0.22, [0, 3.65, 0], P.snow);
  },
  sign_wood(b, t) {
    b.cyl(0.1, 0.14, 2.2, 5, [-1.3, 1.1, 0], P.woodDark);
    b.cyl(0.1, 0.14, 2.2, 5, [1.3, 1.1, 0], P.woodDark);
    b.box(3.4, 1.2, 0.18, [0, 1.9, 0], P.wood);
    t.box(3.1, 0.2, 0.22, [0, 1.48, 0], W);
    b.box(3.6, 0.14, 0.4, [0, 2.58, 0], P.snow);
  },
  fence_wood(b) {
    for (const x of [-1.1, 0, 1.1]) b.box(0.14, 0.9, 0.14, [x, 0.45, 0], P.woodDark);
    b.box(2.5, 0.12, 0.08, [0, 0.7, 0], P.wood);
    b.box(2.5, 0.12, 0.08, [0, 0.35, 0], P.wood);
    b.box(2.5, 0.07, 0.16, [0, 0.93, 0], P.snow);
  },
  candy_cane(b) {
    for (let i = 0; i < 6; i++) b.cyl(0.09, 0.09, 0.24, 6, [0, 0.12 + i * 0.24, 0], i % 2 ? P.white : P.red);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 0.9 + 0.2;
      b.cyl(0.09, 0.09, 0.2, 6, [0.22 - Math.cos(a) * 0.22, 1.45 + Math.sin(a) * 0.22, 0], i % 2 ? P.red : P.white, { rz: a });
    }
  },
  /** Post with the amber warning lantern of a "bloqueado" corner (the light itself is drawn separately). */
  warn_post(b) {
    b.cyl(0.08, 0.12, 2.1, 5, [0, 1.05, 0], P.woodDark);
    b.box(0.34, 0.1, 0.34, [0, 2.16, 0], P.dark);
    b.box(0.3, 0.08, 0.3, [0, 2.72, 0], P.snow);
  },

  /* ───────── tickets: wrapped gifts (paper = instance colour, ribbon gold, tag white) ───────── */
  gift_a(b, t) {
    t.box(0.9, 0.9, 0.9, [0, 0.45, 0], W);
    b.box(0.94, 0.92, 0.2, [0, 0.46, 0], P.gold);
    b.box(0.2, 0.92, 0.94, [0, 0.46, 0], P.gold);
    b.ico(0.17, 0, [-0.13, 1.0, 0], P.gold, { s: [1.3, 0.8, 0.8] });
    b.ico(0.17, 0, [0.13, 1.0, 0], P.gold, { s: [1.3, 0.8, 0.8] });
    b.box(0.3, 0.2, 0.03, [0.28, 0.72, 0.47], P.white, { rz: -0.2 });
  },
  gift_b(b, t) {
    t.box(1.2, 0.55, 0.85, [0, 0.275, 0], W);
    t.box(1.26, 0.14, 0.9, [0, 0.55, 0], '#dcdcdc');
    b.box(0.2, 0.64, 0.9, [0, 0.31, 0], P.white);
    b.box(1.27, 0.16, 0.2, [0, 0.56, 0], P.white);
    b.ico(0.16, 0, [0, 0.74, 0], P.white, { s: [1.5, 0.7, 1] });
    b.box(0.3, 0.2, 0.03, [0.4, 0.3, 0.44], '#ffe9a8', { rz: 0.15 });
  },
  gift_c(b, t) {
    t.box(0.66, 1.25, 0.66, [0, 0.625, 0], W);
    b.box(0.7, 0.18, 0.7, [0, 0.9, 0], '#ffe9a8');
    b.box(0.18, 1.27, 0.7, [0, 0.635, 0], '#ffe9a8');
    b.ico(0.15, 0, [-0.1, 1.34, 0], '#ffe9a8', { s: [1.3, 0.8, 0.8] });
    b.ico(0.15, 0, [0.1, 1.34, 0], '#ffe9a8', { s: [1.3, 0.8, 0.8] });
    b.box(0.26, 0.18, 0.03, [0.15, 0.45, 0.35], P.white, { rz: -0.15 });
  },

  /* ───────── utility ───────── */
  /** Unit box sitting on the ground: plots, kerbs, planks via instance scale + tint. */
  block(_b, t) {
    t.box(1, 1, 1, [0, 0.5, 0], W);
  },
  /** Flat disc: stepping stones of a path, ice patches. */
  disc(_b, t) {
    t.cyl(1, 1, 0.06, 9, [0, 0.03, 0], W);
  },
  ring(_b, t) {
    const seg = 20;
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      t.box(0.34, 0.05, 0.16, [Math.cos(a), 0.03, Math.sin(a)], W, { ry: -a + H });
    }
  },
  /** One bulb of a string of lights (colour per instance). */
  bulb(_b, _t, _g, gt) {
    gt.ico(0.16, 0, [0, 0, 0], W);
  },
};

const cache = new Map<string, FallbackGeometry>();

export const FALLBACK_KEYS = Object.keys(defs);

export function hasFallback(key: string): boolean {
  return key in defs;
}

export function buildFallback(key: string): FallbackGeometry {
  let geo = cache.get(key);
  if (!geo) {
    const def = defs[key] ?? defs.gift_a!;
    const b = new Builder(), t = new Builder(), g = new Builder(), gt = new Builder();
    def(b, t, g, gt);
    geo = { base: b.empty ? null : b.build(), tint: t.empty ? null : t.build(), glow: g.empty ? null : g.build(), glowTint: gt.empty ? null : gt.build() };
    cache.set(key, geo);
  }
  return geo;
}
