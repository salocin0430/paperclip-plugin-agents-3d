// Pure layout maths for the enchanted forest: everything is positioned from data here, so any number of
// companies, projects, agents or tickets fits without hand-placed coordinates.
import type { CompanySummary, Project, Stage, Ticket } from '../types';
import { hash, rng } from '../util/env';
import { P, STAGE_COLOR, companyColor, giftPaper } from './palette';
import { t as tr } from '../i18n';

export interface Placement {
  key: string;
  x: number;
  y?: number;
  z: number;
  ry?: number;
  s?: number;
  sx?: number;
  sy?: number;
  sz?: number;
  color?: string;
}

/** A soft pool of light on the snow (drawn additively, strength follows the night). */
export interface LightPool {
  x: number;
  z: number;
  r: number;
  color: string;
}

export interface Slot {
  x: number;
  y: number;
  z: number;
  ry: number;
  scale: number;
  /** Where an agent stands to work on the gift in this slot, and the heading it faces. */
  standX: number;
  standZ: number;
  standRy: number;
}

export type ZoneTheme = Project['theme'] | 'general';
/** Gift shapes; which one a ticket gets is stable per key. */
export type TicketKind = 'gift_a' | 'gift_b' | 'gift_c';
export const TICKET_KINDS: TicketKind[] = ['gift_a', 'gift_b', 'gift_c'];
/** Stations that hold gifts in the scene (cancelled ones puff into snow and are removed). */
export type StationStage = Exclude<Stage, 'cancelled'>;
export const STATION_STAGES: StationStage[] = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done'];

interface StationDef {
  /** x0, z0, x1, z1 in plot-local units. */
  rect: [number, number, number, number];
  cell: number;
  label: string;
  /** Preferred hand-placed positions (desks, inspection tables); the grid in `rect` takes the overflow. */
  fixed?: Array<{ x: number; z: number; y?: number; ry?: number; s?: number; stand?: [number, number] }>;
  stand?: [number, number];
  scale?: number;
  ry?: number;
}

export const ZONE_W = 58;
export const ZONE_D = 42;
const GAP = 12;
const LIGHTS = [P.warm, P.red, P.gold, P.cool, P.green, P.magic];

const block = (x0: number, z0: number, x1: number, z1: number, color: string, h = 0.06, y = 0): Placement => ({
  key: 'block', x: (x0 + x1) / 2, z: (z0 + z1) / 2, y, sx: Math.abs(x1 - x0), sy: h, sz: Math.abs(z1 - z0), color,
});

/** Thin outline of a station on the snow, in its stage colour: the legend of the scene is on the ground. */
function outline(r: [number, number, number, number], color: string, t = 0.2): Placement[] {
  const [x0, z0, x1, z1] = r;
  const m = 0.6;
  return [
    block(x0 - m, z0 - m, x1 + m, z0 - m + t, color, 0.07, 0.01),
    block(x0 - m, z1 + m - t, x1 + m, z1 + m, color, 0.07, 0.01),
    block(x0 - m, z0 - m, x0 - m + t, z1 + m, color, 0.07, 0.01),
    block(x1 + m - t, z0 - m, x1 + m, z1 + m, color, 0.07, 0.01),
  ];
}

/** A string of fairy lights sagging between two points. */
function lights(ax: number, ay: number, az: number, bx: number, by: number, bz: number, seed = 0): Placement[] {
  const len = Math.hypot(bx - ax, by - ay, bz - az);
  const n = Math.max(3, Math.round(len / 1.15));
  const out: Placement[] = [];
  for (let i = 0; i <= n; i++) {
    const k = i / n;
    out.push({ key: 'bulb', x: ax + (bx - ax) * k, y: ay + (by - ay) * k - Math.sin(Math.PI * k) * Math.min(1.4, len * 0.09), z: az + (bz - az) * k, color: LIGHTS[(i + seed) % LIGHTS.length] });
  }
  return out;
}

interface ThemeDef {
  shell: string;
  stations: Record<StationStage, StationDef>;
  props: Placement[];
  pools: LightPool[];
  chimney: [number, number, number];
}

const DESKS: Array<[number, number]> = [[-9, -14.4], [-3, -14.4], [3, -14.4], [9, -14.4], [-9, -9.6], [-3, -9.6], [3, -9.6], [9, -9.6]];
const TABLES: Array<[number, number]> = [[16.5, 2.5], [22.5, 2.5], [19.5, 8]];

function themeDef(theme: ZoneTheme): ThemeDef {
  const shell = theme === 'workshop' ? 'office_workshop' : theme === 'treehouse' ? 'office_treehouse' : theme === 'cottage' ? 'office_cottage' : 'office_shed';
  const narrow = theme === 'general';
  const desks = narrow ? DESKS.filter(([x]) => Math.abs(x) < 9.5).map(([x, z]) => [x * 0.9, z + 0.6] as [number, number]) : DESKS;
  const stations: ThemeDef['stations'] = {
    backlog: { rect: [-27, 3, -18.5, 17.5], cell: 1.5, label: 'backlog', ry: 0.3 },
    todo: { rect: [-15.5, 6, -6.5, 17.5], cell: 1.5, label: 'todo', ry: -0.15 },
    in_progress: {
      rect: [-8, -4.4, 8, -0.8], cell: 1.5, label: 'in_progress', stand: [0, -1.5],
      // On the desk, next to the laptop; whoever works it stands behind the desk.
      fixed: desks.map(([x, z]) => ({ x: x + 0.45, z: z + 0.05, y: 1.4, s: 0.62, stand: [-0.45, -1.15] as [number, number] })),
    },
    in_review: {
      rect: [14, 12, 26.5, 17.5], cell: 1.5, label: 'in_review', stand: [0, 1.5],
      fixed: TABLES.flatMap(([x, z]) => [
        { x: x - 0.5, z: z + 0.1, y: 1.09, s: 0.62, stand: [-1.0, 1.4] as [number, number] },
        { x: x + 0.5, z: z - 0.15, y: 1.09, s: 0.62, stand: [1.0, 1.4] as [number, number] },
      ]),
    },
    blocked: { rect: [-3, 10.5, 9, 17.5], cell: 1.8, label: 'blocked', stand: [0, -1.6] },
    done: { rect: [14.5, -13, 27, -7.2], cell: 1.3, label: 'done', scale: 0.82, ry: 0.4 },
  };
  const props: Placement[] = [
    { key: shell, x: 0, z: -12.5, color: '$company' },
    ...desks.map(([x, z]) => ({ key: 'desk_laptop', x, z, y: 0.42 })),
    { key: 'shelf', x: narrow ? -8.6 : -10.8, z: -18.0, y: 0.42, color: '$paper' },
    { key: 'shelf', x: narrow ? 8.6 : 10.8, z: -18.0, y: 0.42, color: '$paper' },
    { key: 'notice_board', x: 0, z: -17.6, y: 0.42, color: '$paper' },
    // mail corner
    { key: 'mailbox', x: -22.7, z: 1.2, color: P.red },
    { key: 'mail_sack', x: -25.3, z: 1.4, ry: 0.4 },
    { key: 'mail_sack', x: -20.4, z: 1.6, ry: -0.6, s: 0.85 },
    // gift shelf
    { key: 'gift_shelf', x: -11, z: 4.4 },
    // inspection
    ...TABLES.map(([x, z]) => ({ key: 'inspect_table', x, z })),
    { key: 'owl_perch', x: 26.4, z: 5.6, ry: -0.9 },
    // delivery
    { key: 'deliver_tree', x: 20.8, z: -16.6 },
    { key: 'portal', x: 27.4, z: -2.6, ry: -Math.PI / 2 },
    { key: 'sleigh', x: 23.2, z: -2.6, ry: Math.PI / 2, color: '$company' },
    // blocked corner
    { key: 'warn_post', x: -4.4, z: 9.6 },
    { key: 'disc', x: 3, z: 14, sx: 6.6, sy: 1, sz: 4.2, y: 0.02, color: P.ice },
    { key: 'disc', x: 6.2, z: 12.6, sx: 3.2, sy: 1, sz: 2.4, y: 0.03, color: P.iceDeep },
    { key: 'crystal', x: 9.6, z: 16.8, s: 1.2 },
    // lanterns and trees of the plot
    { key: 'lantern_post', x: -16.8, z: 3.2, ry: 0.6 },
    { key: 'lantern_post', x: 12.4, z: 0.6, ry: -0.6 },
    { key: 'lantern_post', x: -27.6, z: 19.6, ry: 0.8 },
    { key: 'lantern_post', x: 27.6, z: 19.6, ry: -0.8 },
    { key: 'pine', x: -26.5, z: -17.5, s: 1.3 },
    { key: 'pine_tall', x: -21.5, z: -15, s: 1.0 },
    { key: 'pine_small', x: -18.2, z: -18.2 },
    { key: 'pine', x: 27.2, z: 9.8, s: 0.9 },
    { key: 'snow_pile', x: -15.6, z: -7.4 },
    { key: 'snow_pile', x: 13.8, z: -17.4, ry: 2 },
    // candy canes flank the open front of the office
    { key: 'candy_cane', x: -13.9, z: -5.4, ry: 0.4, s: 1.3 },
    { key: 'candy_cane', x: 13.9, z: -5.4, ry: -0.4, s: 1.3 },
    // fairy lights: from the office front beam out to the lantern posts, and along the plot front
    ...lights(-13, 5.9, -6.3, -16.8, 2.9, 3.2, 1),
    ...lights(13, 5.9, -6.3, 12.4, 2.9, 0.6, 3),
    ...lights(-27.6, 2.9, 19.6, 27.6, 2.9, 19.6, 0).filter((_, i) => i % 2 === 0),
  ];
  if (theme === 'treehouse') props.push({ key: 'mushroom', x: -14.6, z: -5.2, s: 1.6 }, { key: 'mushroom', x: -17, z: -9.5, s: 1.2, ry: 1 }, { key: 'crystal', x: 14.6, z: -5.6 }, { key: 'mushroom', x: 11.6, z: 19.2, s: 1.3 });
  else if (theme === 'cottage') props.push({ key: 'snowman', x: -17.4, z: -3.2, ry: 0.5, color: '$company' }, { key: 'fence_wood', x: -20, z: 20.6 }, { key: 'fence_wood', x: 20, z: 20.6 }, { key: 'log_pile', x: 15.8, z: -4.6, ry: 0.3 });
  else if (theme === 'workshop') props.push({ key: 'log_pile', x: -16, z: -4.2, ry: 0.4 }, { key: 'workbench', x: 12.2, z: -3.4, ry: -0.4 }, { key: 'stump', x: -17.6, z: -1.2 }, { key: 'mushroom', x: 28, z: 14.4, s: 1.2 });
  else props.push({ key: 'log_pile', x: -15, z: -4.5, ry: 0.4 }, { key: 'stump', x: 13.6, z: -4.2 }, { key: 'snowman', x: 13.4, z: 19.4, ry: -0.6, color: '$company' });
  const pools: LightPool[] = [
    { x: 0, z: -4, r: 15, color: P.warm },
    { x: 0, z: -12.5, r: 13, color: P.warmDeep },
    { x: -16.8, z: 3.8, r: 6, color: P.warm },
    { x: 12.4, z: 1.2, r: 6, color: P.warm },
    { x: -27.6, z: 19, r: 5, color: P.warm },
    { x: 27.6, z: 19, r: 5, color: P.warm },
    { x: 19.5, z: 5, r: 8, color: P.cool },
    { x: 3, z: 14, r: 7.5, color: P.ice },
    { x: 20.8, z: -13, r: 8, color: P.gold },
    { x: 26.5, z: -2.6, r: 5, color: P.magic },
  ];
  return { shell, stations, props, pools, chimney: [(narrow ? 11 : 13) - 4, 9.2, -12.5 - (narrow ? 5.5 : 6.5) + 1.6] };
}

const themeCache = new Map<ZoneTheme, ThemeDef>();
const theme = (t: ZoneTheme): ThemeDef => {
  let d = themeCache.get(t);
  if (!d) themeCache.set(t, (d = themeDef(t)));
  return d;
};

export const GENERAL_ZONE_ID = '__general';

export interface ZoneLayout {
  id: string;
  projectId: string | null;
  name: string;
  theme: ZoneTheme;
  /** Wrapping-paper colour of this project's gifts. */
  paper: string;
  cx: number;
  cz: number;
  exit: { x: number; z: number; dx: number; dz: number };
  cancel: { x: number; z: number };
  beacon: { x: number; z: number };
  /** Centre of each station, used for captions and journey routes. */
  anchors: Record<StationStage, { x: number; z: number; label: string }>;
}

export interface CompanyLayout {
  zones: ZoneLayout[];
  zoneById: Map<string, ZoneLayout>;
  props: Placement[];
  pools: LightPool[];
  paths: Array<{ x0: number; z0: number; x1: number; z1: number }>;
  crew: { x: number; z: number; slots: Array<{ x: number; z: number; ry: number }> };
  /** Where smoke rises from. */
  chimneys: Array<[number, number, number]>;
  fire: { x: number; z: number };
  /** Half extents of the village, centred on the origin (camera framing and pan limits). */
  half: { x: number; z: number };
  radius: number;
}

export function zoneIdOf(projectId: string | null | undefined, layout: CompanyLayout): string {
  return projectId && layout.zoneById.has(projectId) ? projectId : GENERAL_ZONE_ID;
}

/** Positions for `n` gifts in a station; grid cells shrink (and gifts scale down) when it gets crowded. */
export function stationSlots(zone: ZoneLayout, stage: StationStage, n: number): Slot[] {
  const def = theme(zone.theme).stations[stage];
  const out: Slot[] = [];
  const baseScale = def.scale ?? 1;
  const ry = def.ry ?? 0;
  const stand = def.stand ?? [0, 1.5];
  const fixed = def.fixed ?? [];
  for (let i = 0; i < Math.min(n, fixed.length); i++) {
    const f = fixed[i]!;
    const st = f.stand ?? stand;
    const x = zone.cx + f.x;
    const z = zone.cz + f.z;
    out.push({ x, y: f.y ?? 0, z, ry: f.ry ?? ry + (i % 3) * 0.3, scale: f.s ?? baseScale, standX: x + st[0], standZ: z + st[1], standRy: Math.atan2(-st[0], -st[1]) });
  }
  const m = n - out.length;
  if (m <= 0) return out;
  const [x0, z0, x1, z1] = def.rect;
  const w = x1 - x0;
  const d = z1 - z0;
  let cell = def.cell;
  let cols = Math.max(1, Math.floor(w / cell + 0.05));
  let rows = Math.max(1, Math.floor(d / cell + 0.05));
  // Crowded: shrink the cell until everything fits (a 300-ticket backlog still lands inside its rectangle).
  for (let guard = 0; guard < 40 && m > cols * rows; guard++) {
    cell *= 0.93;
    cols = Math.max(1, Math.floor(w / cell + 0.05));
    rows = Math.max(1, Math.floor(d / cell + 0.05));
  }
  const scale = baseScale * Math.min(1, cell / def.cell);
  const usedRows = Math.min(rows, Math.ceil(m / cols));
  const usedCols = Math.min(cols, m);
  const ox = x0 + w / 2 - ((usedCols - 1) * cell) / 2;
  const oz = z0 + d / 2 - ((usedRows - 1) * cell) / 2;
  for (let i = 0; i < m; i++) {
    const c = i % cols;
    const r = Math.floor(i / cols);
    // Small deterministic jitter so piles do not look machine-stamped.
    const j = ((hash(`${zone.id}${stage}${i}`) % 100) / 100 - 0.5) * 0.5;
    const x = zone.cx + ox + c * cell;
    const z = zone.cz + oz + r * cell;
    out.push({ x, y: 0, z, ry: ry + j, scale, standX: x + stand[0] * Math.max(0.7, scale), standZ: z + stand[1] * Math.max(0.7, scale), standRy: Math.atan2(-stand[0], -stand[1]) });
  }
  return out;
}

const THEME_ORDER: Record<ZoneTheme, number> = { workshop: 0, treehouse: 1, cottage: 2, general: 3 };

/** Trees, rocks and glowing things scattered where `free` allows. */
function scatter(seed: number, half: { x: number; z: number }, reach: number, count: number, free: (x: number, z: number) => boolean, pools?: LightPool[]): Placement[] {
  const rand = rng(seed);
  const out: Placement[] = [];
  for (let i = 0, placed = 0; i < count * 8 && placed < count; i++) {
    const x = (rand() * 2 - 1) * (half.x + reach);
    const z = (rand() * 2 - 1) * (half.z + reach);
    if (!free(x, z)) continue;
    const k = rand();
    const s = 0.9 + rand() * 0.9;
    if (k < 0.5) out.push({ key: 'pine', x, z, ry: rand() * 6.28, s: s * 1.15 });
    else if (k < 0.78) out.push({ key: 'pine_tall', x, z, ry: rand() * 6.28, s });
    else if (k < 0.87) out.push({ key: 'pine_small', x, z, ry: rand() * 6.28, s: s * 1.2 });
    else if (k < 0.91) out.push({ key: 'rock', x, z, ry: rand() * 6.28, s });
    else if (k < 0.94) out.push({ key: 'tree_bare', x, z, ry: rand() * 6.28, s: s * 1.2 });
    else if (k < 0.975) {
      out.push({ key: 'mushroom', x, z, ry: rand() * 6.28, s: 1.2 + rand() });
      pools?.push({ x, z, r: 3.2, color: P.mushroom });
    } else {
      out.push({ key: 'crystal', x, z, ry: rand() * 6.28, s: 1 + rand() });
      pools?.push({ x, z, r: 3.6, color: P.magic });
    }
    placed++;
  }
  return out;
}

/** Distant mountains ringing the valley (pure backdrop). */
function mountains(seed: number, r: number): Placement[] {
  const rand = rng(seed);
  const out: Placement[] = [];
  const n = 15;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rand() * 0.2;
    const d = r * (1.0 + rand() * 0.18);
    const w = r * (0.3 + rand() * 0.2);
    out.push({ key: 'mountain', x: Math.cos(a) * d, z: Math.sin(a) * d, y: -4, ry: rand() * 6.28, sx: w, sy: r * (0.16 + rand() * 0.14), sz: w });
  }
  return out;
}

export function companyLayout(company: CompanySummary, projects: Project[], agentCount: number, hasGeneral: boolean): CompanyLayout {
  const color = companyColor(company.key);
  const sorted = [...projects].sort((a, b) => THEME_ORDER[a.theme] - THEME_ORDER[b.theme] || a.name.localeCompare(b.name));
  const defs: Array<{ id: string; projectId: string | null; name: string; theme: ZoneTheme; paper: string }> = sorted.map((p, i) => ({ id: p.id, projectId: p.id, name: p.name, theme: p.theme, paper: giftPaper(i) }));
  if (hasGeneral || !defs.length) defs.push({ id: GENERAL_ZONE_ID, projectId: null, name: tr('zone.general'), theme: 'general', paper: giftPaper(-1) });

  const n = defs.length;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const gridW = cols * ZONE_W + (cols - 1) * GAP;
  const gridD = rows * ZONE_D + (rows - 1) * GAP;
  const plazaD = 30;
  const totalD = gridD + plazaD;
  const gridTop = -totalD / 2;

  const props: Placement[] = [];
  const pools: LightPool[] = [];
  const zones: ZoneLayout[] = [];
  const paths: CompanyLayout['paths'] = [];
  const chimneys: CompanyLayout['chimneys'] = [];

  defs.forEach((d, i) => {
    const r = Math.floor(i / cols);
    const inRow = r === rows - 1 ? n - r * cols : cols;
    const c = i % cols;
    const rowW = inRow * ZONE_W + (inRow - 1) * GAP;
    const cx = -rowW / 2 + ZONE_W / 2 + c * (ZONE_W + GAP);
    const cz = gridTop + ZONE_D / 2 + r * (ZONE_D + GAP);
    const th = theme(d.theme);
    const anchors = {} as ZoneLayout['anchors'];
    for (const s of STATION_STAGES) {
      const st = th.stations[s];
      const f = st.fixed;
      const ax = f?.length ? f.reduce((a, b) => a + b.x, 0) / f.length : (st.rect[0] + st.rect[2]) / 2;
      const az = f?.length ? f.reduce((a, b) => a + b.z, 0) / f.length : (st.rect[1] + st.rect[3]) / 2;
      anchors[s] = { x: cx + ax, z: cz + az, label: st.label };
      if (s !== 'in_progress') for (const o of outline(st.rect, STAGE_COLOR[s])) props.push({ ...o, x: o.x + cx, z: o.z + cz });
    }
    for (const p of th.props) props.push({ ...p, x: p.x + cx, z: p.z + cz, color: p.color === '$company' ? color : p.color === '$paper' ? d.paper : p.color });
    for (const p of th.pools) pools.push({ ...p, x: p.x + cx, z: p.z + cz });
    chimneys.push([cx + th.chimney[0], th.chimney[1], cz + th.chimney[2]]);
    zones.push({
      id: d.id, projectId: d.projectId, name: d.name, theme: d.theme, paper: d.paper, cx, cz,
      exit: { x: cx + 25.2, z: cz - 2.6, dx: 1, dz: 0 },
      cancel: { x: cx + ZONE_W / 2 + 3, z: cz + ZONE_D / 2 + 2 },
      beacon: { x: cx - 4.4, z: cz + 9.6 },
      anchors,
    });
  });

  // Trodden paths between the plots and down to the plaza.
  const gx0 = -gridW / 2 - GAP / 2;
  const gx1 = gridW / 2 + GAP / 2;
  for (let r = 1; r <= rows; r++) {
    const z = gridTop - GAP / 2 + r * (ZONE_D + GAP);
    paths.push({ x0: gx0, z0: z - 2.2, x1: gx1, z1: z + 2.2 });
  }
  for (let c = 0; c <= cols; c++) {
    const x = -gridW / 2 - GAP / 2 + c * (ZONE_W + GAP);
    paths.push({ x0: x - 2.2, z0: gridTop + 4, x1: x + 2.2, z1: gridTop + gridD + GAP / 2 });
  }
  for (const pth of paths) {
    const horizontal = pth.x1 - pth.x0 > pth.z1 - pth.z0;
    const len = horizontal ? pth.x1 - pth.x0 : pth.z1 - pth.z0;
    for (let k = 9; k < len - 4; k += 19) {
      const x = horizontal ? pth.x0 + k : pth.x1 + 0.9;
      const z = horizontal ? pth.z0 - 0.9 : pth.z0 + k;
      props.push({ key: 'lantern_post', x, z, ry: horizontal ? 0 : -Math.PI / 2 });
      pools.push({ x: horizontal ? x : x - 0.6, z: horizontal ? z + 0.6 : z, r: 5.5, color: P.warm });
    }
  }

  // Campfire plaza in front: the crew warms up here between tasks.
  const plazaZ = gridTop + gridD + GAP / 2 + 13;
  const fire = { x: 0, z: plazaZ };
  const slots: CompanyLayout['crew']['slots'] = [];
  for (let i = 0, ring = 0, inRing = 0; i < Math.max(agentCount, 1); i++) {
    const cap = 7 + ring * 6;
    const rr = 4.3 + ring * 3.1;
    const j = rng(hash(`crew${i}`));
    const a = ((inRing + 0.5) / cap) * Math.PI * 2 + ring * 0.5 + (j() - 0.5) * 0.25;
    const x = Math.sin(a) * (rr + (j() - 0.5) * 0.7);
    const z = plazaZ + Math.cos(a) * (rr + (j() - 0.5) * 0.7) * 0.82;
    slots.push({ x, z, ry: Math.atan2(-x, plazaZ - z) + (j() - 0.5) * 0.5 });
    if (++inRing >= cap) { ring++; inRing = 0; }
  }
  const plazaR = Math.max(13, 6 + Math.ceil(Math.sqrt(agentCount / 2)) * 3.2);
  props.push({ key: 'disc', x: 0, z: plazaZ, sx: plazaR, sy: 1, sz: plazaR * 0.86, y: 0.015, color: '#e3d8ca' });
  props.push({ key: 'campfire', x: 0, z: plazaZ });
  pools.push({ x: 0, z: plazaZ, r: plazaR * 1.25, color: P.fire }, { x: 0, z: plazaZ, r: 6, color: P.warm });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.78;
    props.push({ key: 'log_bench', x: Math.sin(a) * 2.9, z: plazaZ + Math.cos(a) * 2.6, ry: a + Math.PI / 2 });
  }
  props.push({ key: 'cocoa_stand', x: -plazaR + 1.5, z: plazaZ - 3.5, ry: 0.9, color });
  pools.push({ x: -plazaR + 2.5, z: plazaZ - 2.8, r: 6, color: P.warmDeep });
  props.push({ key: 'xmas_tree', x: plazaR + 5, z: plazaZ - 2, s: 0.62, color: P.warm });
  pools.push({ x: plazaR + 5, z: plazaZ - 2, r: 9, color: P.gold });
  props.push({ key: 'snowman', x: plazaR - 1.5, z: plazaZ + 6.5, ry: -0.7, color });
  for (const sx of [-1, 1]) {
    props.push({ key: 'light_pole', x: sx * (plazaR - 0.5), z: plazaZ + 5.5 }, { key: 'light_pole', x: sx * (plazaR - 2.5), z: plazaZ - 7.5 });
    props.push(...lights(sx * (plazaR - 0.5), 3.5, plazaZ + 5.5, sx * (plazaR - 2.5), 3.5, plazaZ - 7.5, sx > 0 ? 2 : 0));
  }
  props.push(...lights(-(plazaR - 2.5), 3.5, plazaZ - 7.5, plazaR - 2.5, 3.5, plazaZ - 7.5, 4));
  paths.push({ x0: -2.2, z0: gridTop + gridD, x1: 2.2, z1: plazaZ - plazaR * 0.8 });

  // A frozen pond beside the plaza.
  const pond = { x: -plazaR - 16, z: plazaZ + 1 };
  props.push({ key: 'disc', x: pond.x, z: pond.z, sx: 9.5, sy: 1, sz: 6.5, y: 0.02, color: P.ice });
  props.push({ key: 'disc', x: pond.x + 2.5, z: pond.z - 1, sx: 5, sy: 1, sz: 3.2, y: 0.03, color: P.iceDeep });
  pools.push({ x: pond.x, z: pond.z, r: 10, color: P.cool });

  const half = { x: Math.max(gridW / 2 + 12, plazaR + 30), z: totalD / 2 + 8 };
  const inside = (x: number, z: number, m: number) =>
    (Math.abs(x) < gridW / 2 + GAP / 2 + m && z > gridTop - m && z < gridTop + gridD + GAP / 2 + m) ||
    (Math.hypot(x, (z - plazaZ) / 0.86) < plazaR + m + 6) ||
    Math.hypot((x - pond.x) / 1.4, z - pond.z) < 8 + m;
  // The forest closes in around the village: dense ring, thinning with distance.
  props.push(...scatter(hash(company.id) + 11, half, 34, 250, (x, z) => !inside(x, z, 3), pools));
  props.push(...scatter(hash(company.id) + 12, half, 150, 170, (x, z) => !inside(x, z, 30)));
  props.push(...mountains(hash(company.id) + 5, Math.hypot(half.x, half.z) * 5.2));

  return { zones, zoneById: new Map(zones.map((z) => [z.id, z])), props, pools, paths, crew: { x: 0, z: plazaZ, slots }, chimneys, fire, half, radius: Math.hypot(half.x, half.z) };
}

/* ───────────────────────────── Level 1: the forest valley ───────────────────────────── */

export interface VillageLayout {
  company: CompanySummary;
  color: string;
  x: number;
  z: number;
  /** Heading of the village (it faces the central clearing). */
  ry: number;
}

export interface ValleyLayout {
  villages: VillageLayout[];
  props: Placement[];
  pools: LightPool[];
  chimneys: Array<[number, number, number]>;
  half: { x: number; z: number };
  radius: number;
}

export function valleyLayout(companies: CompanySummary[], portrait = false): ValleyLayout {
  const n = Math.max(1, companies.length);
  const props: Placement[] = [];
  const pools: LightPool[] = [];
  const chimneys: ValleyLayout['chimneys'] = [];
  const villages: VillageLayout[] = [];
  // Villages sit on a ring around the great tree; tall screens squeeze the ring into an upright oval.
  const perRing = 9;
  const R0 = Math.max(44, Math.min(n, perRing) * 13.5);
  const kx = portrait ? 0.62 : 1.12;
  const kz = portrait ? 1.3 : 0.86;

  // Central clearing: the giant tree, a frozen pond, benches.
  props.push({ key: 'disc', x: 0, z: 0, sx: 15, sy: 1, sz: 13, y: 0.015, color: P.path });
  props.push({ key: 'xmas_tree', x: 0, z: -1, s: 1.25 });
  pools.push({ x: 0, z: -1, r: 22, color: P.gold }, { x: 0, z: -1, r: 10, color: P.warm });
  const pond = { x: 13, z: 14 };
  props.push({ key: 'disc', x: pond.x, z: pond.z, sx: 10.5, sy: 1, sz: 7, y: 0.02, color: P.ice }, { key: 'disc', x: pond.x - 2.5, z: pond.z + 1, sx: 5.5, sy: 1, sz: 3.4, y: 0.03, color: P.iceDeep });
  pools.push({ x: pond.x, z: pond.z, r: 11, color: P.cool });
  // The river: a chain of ice winding out of the pond towards the edge of the valley.
  for (let i = 1; i < 16; i++) {
    const x = pond.x + i * 6.2 + Math.sin(i * 0.9) * 5;
    const z = pond.z + i * 3.4 + Math.cos(i * 0.7) * 4;
    props.push({ key: 'disc', x, z, sx: 4.6 - (i % 3) * 0.5, sy: 1, sz: 3 + (i % 2) * 0.8, y: 0.02, ry: i * 0.6, color: i % 2 ? P.ice : P.iceDeep });
  }
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    props.push({ key: 'log_bench', x: Math.sin(a) * 9.5, z: -1 + Math.cos(a) * 8.5, ry: a + Math.PI / 2 });
  }

  companies.forEach((company, i) => {
    const ring = Math.floor(i / perRing);
    const inRing = Math.min(perRing, n - ring * perRing);
    const a = -Math.PI / 2 + ((i % perRing) / inRing) * Math.PI * 2 + ring * 0.35;
    const R = R0 + ring * 44;
    const x = Math.cos(a) * R * kx;
    const z = Math.sin(a) * R * kz;
    const ry = Math.atan2(-x, -z);
    const color = companyColor(company.key, i);
    villages.push({ company, color, x, z, ry });
    const cos = Math.cos(ry), sin = Math.sin(ry);
    const at = (lx: number, lz: number): [number, number] => [x + lx * cos + lz * sin, z - lx * sin + lz * cos];
    const put = (key: string, lx: number, lz: number, o: Partial<Placement> = {}) => {
      const [wx, wz] = at(lx, lz);
      props.push({ key, x: wx, z: wz, ...o, ry: (o.ry ?? 0) + ry });
    };
    const pool = (lx: number, lz: number, r: number, c: string) => {
      const [wx, wz] = at(lx, lz);
      pools.push({ x: wx, z: wz, r, color: c });
    };
    put('disc', 0, 6, { sx: 13, sy: 1, sz: 9, y: 0.015, color: P.path });
    put('cabin_main', 0, -3, { color });
    const [chx, chz] = at(4.5, -4.5);
    chimneys.push([chx, 10.2, chz]);
    pool(0, 5, 14, P.warm);
    pool(0, -3, 12, P.warmDeep);
    // More cabins the bigger the team.
    const extra = Math.min(3, Math.max(1, Math.round(company.agentCount / 8)));
    const spots: Array<[number, number, number]> = [[-13, 3, 0.5], [13, 3, -0.5], [-10, 13, 0.9]];
    for (let k = 0; k < extra; k++) {
      const [lx, lz, r] = spots[k]!;
      put('cabin_small', lx, lz, { ry: r, color });
      pool(lx, lz + 3, 6.5, P.warm);
      const [cx2, cz2] = at(lx + 1.6, lz - 0.8);
      chimneys.push([cx2, 6.4, cz2]);
    }
    put('snowman', 6.5, 10.5, { ry: -0.5, color });
    put('lantern_post', -4.2, 9.5, { ry: 0.4 });
    put('lantern_post', 4.2, 9.5, { ry: -0.4 });
    pool(-4.2, 10, 5, P.warm);
    pool(4.2, 10, 5, P.warm);
    put('light_pole', -9, 9.5);
    put('light_pole', 9, 9.5);
    for (const sgn of [-1, 1]) {
      const [ax, az] = at(sgn * 6.8, 2.2);
      const [bx, bz] = at(sgn * 9, 9.5);
      props.push(...lights(ax, 4.6, az, bx, 3.5, bz, i + (sgn > 0 ? 2 : 0)));
    }
    put('pine_tall', -9, -10, { s: 1.3 });
    put('pine', 9.5, -9, { s: 1.4 });
    put('pine', -15, -5, { s: 1.1 });
    put('pine_tall', 15, -6, { s: 1.1 });
    put('fence_wood', -7.5, 14.5);
    put('fence_wood', 7.5, 14.5);
    put('mushroom', -6.8, 11.5, { s: 1.3 });
    put('candy_cane', -2.6, 5.2, { s: 1.4, ry: 0.3 });
    put('candy_cane', 2.6, 5.2, { s: 1.4, ry: -0.3 });
    pool(-6.8, 11.5, 3, P.mushroom);

    // Lantern-lit path of stepping stones winding from the village to the central clearing.
    const [sx, sz] = at(0, 14);
    const dist = Math.hypot(sx, sz);
    const steps = Math.max(4, Math.floor((dist - 14) / 2.6));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const bend = Math.sin(t * Math.PI * 2) * 3.2;
      const px = sx * (1 - t) + (sx / dist) * 13 * t + (-sz / dist) * bend;
      const pz = sz * (1 - t) + (sz / dist) * 13 * t + (sx / dist) * bend;
      props.push({ key: 'disc', x: px, z: pz, sx: 1.25, sy: 1, sz: 1.0, y: 0.02, ry: k * 0.8, color: P.path });
      if (k % 4 === 2) {
        const lx = px + (-sz / dist) * 2.2, lz = pz + (sx / dist) * 2.2;
        props.push({ key: 'lantern_post', x: lx, z: lz, ry: Math.atan2(px - lx, pz - lz) });
        pools.push({ x: px, z: pz, r: 5, color: P.warm });
      }
    }
  });

  const rings = Math.ceil(n / perRing);
  const reach = R0 + (rings - 1) * 44;
  const half = { x: reach * kx + 24, z: reach * kz + 24 };
  const clear = (x: number, z: number) => {
    if (Math.hypot(x, z) < 19) return false;
    if (Math.hypot(x - pond.x, (z - pond.z) * 1.4) < 13) return false;
    for (const v of villages) {
      if (Math.hypot(x - v.x, z - v.z) < 21) return false;
      // keep the path corridor open
      const d = Math.hypot(v.x, v.z);
      const t = Math.max(0, Math.min(1, (x * v.x + z * v.z) / (d * d)));
      if (Math.hypot(x - v.x * t, z - v.z * t) < 6) return false;
    }
    for (let i = 1; i < 16; i++) if (Math.hypot(x - (pond.x + i * 6.2 + Math.sin(i * 0.9) * 5), z - (pond.z + i * 3.4 + Math.cos(i * 0.7) * 4)) < 6) return false;
    return true;
  };
  props.push(...scatter(4242 + n, half, 36, 300, clear, pools));
  props.push(...scatter(4243 + n, half, 160, 180, (x, z) => clear(x, z) && Math.hypot(x / half.x, z / half.z) > 1.1));
  props.push(...mountains(977 + n, Math.hypot(half.x, half.z) * 5.2));

  return { villages, props, pools, chimneys, half, radius: Math.hypot(half.x, half.z) };
}

/** Stable order of gifts inside a station: oldest first, so queues advance instead of reshuffling. */
export function ticketOrder(a: Ticket, b: Ticket): number {
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.key < b.key ? -1 : 1;
}
