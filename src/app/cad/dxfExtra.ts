// Entity handlers dxf-parser lacks: HATCH (boundary loops + solid/pattern definition) and MLEADER (leader
// lines + its MText). Both read their own groups up to the next entity and never throw on odd input.
import ACI from 'dxf-parser/dist/AutoCadColorIndex.js';

interface Group { code: number; value: unknown }
interface Scanner { next(): Group; isEOF(): boolean }

export interface HatchLoop { pts: number[] }
export interface HatchLine { angle: number; bx: number; by: number; ox: number; oy: number }
export interface HatchEntity { type: 'HATCH'; layer?: string; color?: number; colorIndex?: number; inPaperSpace?: boolean; visible?: boolean; pattern: string; solid: boolean; loops: HatchLoop[]; lines: HatchLine[] }
export interface MLeaderEntity { type: 'MLEADER'; layer?: string; color?: number; colorIndex?: number; inPaperSpace?: boolean; visible?: boolean; text: string; tx: number | null; ty: number | null; th: number; leaders: number[][] }

function collect(scanner: Scanner): Group[] {
  const out: Group[] = [];
  let g = scanner.next();
  while (!scanner.isEOF() && g.code !== 0) {
    out.push(g);
    if (out.length > 400_000) break;
    g = scanner.next();
  }
  return out;
}
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v));
/** Common entity properties: layer, colour, paper space, visibility. */
function common(e: { layer?: string; color?: number; colorIndex?: number; inPaperSpace?: boolean; visible?: boolean }, g: Group): boolean {
  switch (g.code) {
    case 8: e.layer = String(g.value); return true;
    case 62: e.colorIndex = num(g.value); if (e.colorIndex > 0 && e.colorIndex < 256) e.color = ACI[e.colorIndex]; return true;
    case 420: e.color = num(g.value); return true;
    case 67: e.inPaperSpace = num(g.value) !== 0; return true;
    case 60: e.visible = num(g.value) === 0; return true;
    default: return false;
  }
}

function arcTo(out: number[], cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): void {
  let s = (a0 * Math.PI) / 180, e = (a1 * Math.PI) / 180;
  if (!ccw) { s = -s; e = -e; }
  let sweep = ccw ? e - s : s - e;
  while (sweep <= 0) sweep += Math.PI * 2;
  const n = Math.max(6, Math.ceil(sweep * 10));
  for (let i = 0; i <= n; i++) { const a = ccw ? s + (sweep * i) / n : s - (sweep * i) / n; out.push(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
}

export class HatchHandler {
  ForEntityName = 'HATCH';
  parseEntity(scanner: Scanner, curr: Group): HatchEntity {
    const e: HatchEntity = { type: 'HATCH', pattern: '', solid: false, loops: [], lines: [] };
    void curr;
    const g = collect(scanner);
    let i = 0;
    const at = (k: number) => g[k];
    // Header until the loop count (91); common properties anywhere before it.
    for (; i < g.length && g[i]!.code !== 91; i++) {
      const x = g[i]!;
      if (common(e, x)) continue;
      if (x.code === 2) e.pattern = String(x.value);
      else if (x.code === 70) e.solid = num(x.value) === 1;
    }
    try {
      const loops = num(at(i)?.value) || 0;
      i++;
      for (let L = 0; L < loops && i < g.length; L++) {
        while (i < g.length && g[i]!.code !== 92) i++;
        const flags = num(g[i]!.value); i++;
        const pts: number[] = [];
        if (flags & 2) {
          // Polyline loop: 72 has-bulge, 73 closed, 93 count, then 10/20 (+42).
          let hasBulge = false, n = 0;
          for (; i < g.length && g[i]!.code !== 10; i++) { if (g[i]!.code === 72) hasBulge = num(g[i]!.value) !== 0; if (g[i]!.code === 93) n = num(g[i]!.value); }
          const vs: Array<{ x: number; y: number; b: number }> = [];
          for (let k = 0; k < n && i < g.length && g[i]!.code === 10; k++) {
            const v = { x: num(g[i]!.value), y: num(g[i + 1]?.value), b: 0 };
            i += 2;
            if (hasBulge && g[i]?.code === 42) { v.b = num(g[i]!.value); i++; }
            vs.push(v);
          }
          for (let k = 0; k < vs.length; k++) {
            const p = vs[k]!, q = vs[(k + 1) % vs.length]!;
            pts.push(p.x, p.y);
            if (!p.b) continue;
            const th = 4 * Math.atan(p.b), dx = q.x - p.x, dy = q.y - p.y, c = Math.hypot(dx, dy);
            if (!c) continue;
            const r = c / (2 * Math.sin(th / 2)), h = r * Math.cos(th / 2);
            const cx = (p.x + q.x) / 2 - (h * dy) / c, cy = (p.y + q.y) / 2 + (h * dx) / c;
            const a0 = Math.atan2(p.y - cy, p.x - cx), steps = Math.max(4, Math.ceil(Math.abs(th) * 10));
            for (let s = 1; s < steps; s++) { const a = a0 + (th * s) / steps; pts.push(cx + Math.abs(r) * Math.cos(a), cy + Math.abs(r) * Math.sin(a)); }
          }
        } else {
          // Edge loop: 93 edge count, each edge 72 type: 1 line, 2 arc, 3 ellipse, 4 spline.
          while (i < g.length && g[i]!.code !== 93) i++;
          const n = num(g[i]!.value); i++;
          for (let k = 0; k < n && i < g.length; k++) {
            while (i < g.length && g[i]!.code !== 72) i++;
            const t = num(g[i]!.value); i++;
            const vals: Record<number, number[]> = {};
            // This edge's groups run until the next edge type (72), or the end of the loop (97 / 92).
            for (; i < g.length && g[i]!.code !== 72 && g[i]!.code !== 97 && g[i]!.code !== 92; i++) (vals[g[i]!.code] ??= []).push(num(g[i]!.value));
            if (t === 1) pts.push(vals[10]?.[0] ?? 0, vals[20]?.[0] ?? 0, vals[11]?.[0] ?? 0, vals[21]?.[0] ?? 0);
            else if (t === 2) arcTo(pts, vals[10]?.[0] ?? 0, vals[20]?.[0] ?? 0, vals[40]?.[0] ?? 0, vals[50]?.[0] ?? 0, vals[51]?.[0] ?? 360, (vals[73]?.[0] ?? 1) !== 0);
            else if (t === 3) {
              const cx = vals[10]?.[0] ?? 0, cy = vals[20]?.[0] ?? 0, mx = vals[11]?.[0] ?? 1, my = vals[21]?.[0] ?? 0, ratio = vals[40]?.[0] ?? 1;
              const R = Math.hypot(mx, my), rot = Math.atan2(my, mx), r = R * ratio;
              let s = ((vals[50]?.[0] ?? 0) * Math.PI) / 180, en = ((vals[51]?.[0] ?? 360) * Math.PI) / 180;
              if (en <= s) en += Math.PI * 2;
              for (let q = 0; q <= 48; q++) { const a = s + ((en - s) * q) / 48; const x = R * Math.cos(a), y = r * Math.sin(a); pts.push(cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot)); }
            } else if (t === 4) {
              const xs = vals[10] ?? [], ys = vals[20] ?? [];
              for (let q = 0; q < Math.min(xs.length, ys.length); q++) pts.push(xs[q]!, ys[q]!);
            }
          }
        }
        if (pts.length >= 6 && pts.every(Number.isFinite)) e.loops.push({ pts });
        // Skip the source-boundary references of this loop (97 + 330s).
        while (i < g.length && g[i]!.code !== 92 && g[i]!.code !== 75) i++;
      }
      // Pattern definition: 78 line count, each 53 angle, 43/44 base, 45/46 offset, 79 dashes (+49 each).
      for (; i < g.length; i++) {
        if (g[i]!.code !== 53) continue;
        const ln: HatchLine = { angle: num(g[i]!.value), bx: 0, by: 0, ox: 0, oy: 0 };
        for (i++; i < g.length && g[i]!.code !== 53 && g[i]!.code !== 98; i++) {
          const c = g[i]!.code, v = num(g[i]!.value);
          if (c === 43) ln.bx = v; else if (c === 44) ln.by = v; else if (c === 45) ln.ox = v; else if (c === 46) ln.oy = v;
        }
        i--;
        if (e.lines.length < 16) e.lines.push(ln);
      }
    } catch {
      /* a damaged hatch keeps whatever loops were read */
    }
    if (e.pattern.toUpperCase() === 'SOLID') e.solid = true;
    return e;
  }
}

export class MLeaderHandler {
  ForEntityName = 'MULTILEADER';
  parseEntity(scanner: Scanner, curr: Group): MLeaderEntity {
    const e: MLeaderEntity = { type: 'MLEADER', text: '', tx: null, ty: null, th: 2.5, leaders: [] };
    void curr;
    const g = collect(scanner);
    let line: number[] | null = null;
    for (let i = 0; i < g.length; i++) {
      const x = g[i]!;
      if (common(e, x)) continue;
      const s = String(x.value);
      if (x.code === 304 && !e.text) e.text = s;
      else if (x.code === 12 && e.tx === null) { e.tx = num(x.value); e.ty = num(g[i + 1]?.value); }
      else if (x.code === 41 && e.th === 2.5 && num(x.value) > 0) e.th = num(x.value);
      else if (x.code === 302 && s.startsWith('LEADER_LINE')) line = [];
      else if (x.code === 305 && line) { if (line.length >= 4) e.leaders.push(line); line = null; }
      else if (line && x.code === 10) line.push(num(x.value), num(g[i + 1]?.value));
      else if (x.code === 110 && line === null && e.leaders.length === 0) { /* landing point: used below */ }
    }
    return e;
  }
}
