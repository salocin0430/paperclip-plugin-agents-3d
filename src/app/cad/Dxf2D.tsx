// 2D CAD viewer: DXF parsed in the browser (dxf-parser, MIT) and drawn with our own canvas renderer.
// Lines, polylines (with bulges), circles, arcs, ellipses, splines, texts, solids, points, block inserts and
// dimensions (their block, or a simple fallback). Pan/zoom (mouse, touch, pinch), layer toggles, model/paper
// space, fit and a two-point measure with vertex snapping. Anything it cannot draw is listed, never fatal.
import { useEffect, useMemo, useRef, useState } from 'react';
import { DXF_MAX, DXF_UNITS, fmtInt, fmtNum } from './common';

type Pt = { x: number; y: number };
type M = [number, number, number, number, number, number]; // x' = a x + c y + e ; y' = b x + d y + f
interface Prim { layer: string; color: string; pts: number[]; closed: boolean; paper: boolean }
interface Txt { layer: string; color: string; x: number; y: number; h: number; rot: number; s: string; paper: boolean }
/** A hatch: boundary loops (world coords) and either a solid fill or families of parallel lines. */
interface Fill { layer: string; color: string; loops: number[][]; solid: boolean; lines: Array<{ a: number; bx: number; by: number; d: number }>; paper: boolean; pattern: string }
export interface Drawing { fills: Fill[]; prims: Prim[]; texts: Txt[]; layers: Array<{ name: string; color: string; off: boolean }>; units: string; skipped: Record<string, number>; hasPaper: boolean; segs: number }

const ID: M = [1, 0, 0, 1, 0, 0];
const mul = (m: M, n: M): M => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const ap = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const hex = (n: number | undefined) => (typeof n === 'number' && n >= 0 ? `#${n.toString(16).padStart(6, '0')}` : '');
const MAX_SEGS = 600_000;

function arcPts(cx: number, cy: number, r: number, a0: number, a1: number): number[] {
  let sweep = a1 - a0;
  while (sweep <= 0) sweep += Math.PI * 2;
  const n = Math.max(8, Math.min(180, Math.ceil((sweep / (Math.PI * 2)) * 96)));
  const out: number[] = [];
  for (let i = 0; i <= n; i++) { const a = a0 + (sweep * i) / n; out.push(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
  return out;
}
/** Polyline vertices with bulges → points (a bulge is tan(θ/4) of the arc to the next vertex). */
function bulgePts(vs: Array<Pt & { bulge?: number }>, closed: boolean): number[] {
  const out: number[] = [];
  const n = vs.length;
  for (let i = 0; i < n; i++) {
    const p = vs[i]!, q = vs[(i + 1) % n]!;
    out.push(p.x, p.y);
    if ((i === n - 1 && !closed) || !p.bulge) continue;
    const th = 4 * Math.atan(p.bulge);
    const dx = q.x - p.x, dy = q.y - p.y, chord = Math.hypot(dx, dy);
    if (!chord) continue;
    const r = chord / (2 * Math.sin(th / 2));
    const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
    const h = r * Math.cos(th / 2);
    const cx = mx - (h * dy) / chord, cy = my + (h * dx) / chord;
    const a0 = Math.atan2(p.y - cy, p.x - cx);
    const steps = Math.max(4, Math.ceil(Math.abs(th) * 12));
    for (let k = 1; k < steps; k++) { const a = a0 + (th * k) / steps; out.push(cx + Math.abs(r) * Math.cos(a), cy + Math.abs(r) * Math.sin(a)); }
  }
  return out;
}
function deBoor(ctrl: Pt[], knots: number[], deg: number): number[] {
  const n = ctrl.length;
  if (n < 2 || knots.length !== n + deg + 1) return ctrl.flatMap((p) => [p.x, p.y]);
  const lo = knots[deg]!, hi = knots[n]!;
  const out: number[] = [];
  const steps = Math.min(400, n * 12);
  for (let s = 0; s <= steps; s++) {
    const t = s === steps ? hi - 1e-9 : lo + ((hi - lo) * s) / steps;
    let k = deg;
    while (k < n - 1 && t >= knots[k + 1]!) k++;
    const d = Array.from({ length: deg + 1 }, (_, j) => ({ ...ctrl[k - deg + j]! }));
    for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
      const i = k - deg + j;
      const den = knots[i + deg + 1 - r]! - knots[i]!;
      const a = den ? (t - knots[i]!) / den : 0;
      d[j] = { x: (1 - a) * d[j - 1]!.x + a * d[j]!.x, y: (1 - a) * d[j - 1]!.y + a * d[j]!.y };
    }
    out.push(d[deg]!.x, d[deg]!.y);
  }
  return out;
}
const cleanMtext = (s: string) => s.replace(/\\P/g, '\n').replace(/\\[A-Za-z][^;\\{}]*;/g, '').replace(/\\[~]/g, ' ').replace(/[{}]/g, '').replace(/\\\\/g, '\\').slice(0, 500);

/* eslint-disable @typescript-eslint/no-explicit-any */
export function buildDrawing(dxf: any): Drawing {
  const prims: Prim[] = [];
  const texts: Txt[] = [];
  const fills: Fill[] = [];
  const skipped: Record<string, number> = {};
  const layerTable: Record<string, any> = dxf?.tables?.layer?.layers ?? {};
  const seen = new Map<string, string>();
  let segs = 0;
  let hasPaper = false;
  const layerColor = (l: string) => hex(layerTable[l]?.color) || '#d0d6de';
  const colorOf = (e: any, inherited: string | null) => {
    if (e.colorIndex === 0 && inherited) return inherited; // BYBLOCK
    if (typeof e.color === 'number' && e.colorIndex !== 256) return hex(e.color);
    return layerColor(e.layer ?? '0');
  };
  const push = (e: any, m: M, pts: number[], closed: boolean, color: string, layer: string, paper: boolean) => {
    if (pts.length < 4 || segs > MAX_SEGS) return;
    const t: number[] = new Array(pts.length);
    for (let i = 0; i < pts.length; i += 2) { const [x, y] = ap(m, pts[i]!, pts[i + 1]!); t[i] = x; t[i + 1] = y; }
    if (t.some((v) => !Number.isFinite(v))) return;
    segs += pts.length / 2;
    prims.push({ layer, color, pts: t, closed, paper });
  };
  const walk = (ents: any[], m: M, depth: number, parentLayer: string | null, inherited: string | null, paperOverride: boolean | null) => {
    if (!Array.isArray(ents) || depth > 8) return;
    for (const e of ents) {
      if (!e || typeof e !== 'object' || e.visible === false) continue;
      const layer = e.layer === '0' && parentLayer ? parentLayer : (e.layer ?? '0');
      const color = colorOf(e, inherited);
      const paper = paperOverride ?? !!e.inPaperSpace;
      if (paper) hasPaper = true;
      if (!seen.has(layer)) seen.set(layer, layerColor(layer));
      try {
        switch (e.type) {
          case 'LINE':
            if (e.vertices?.length >= 2) push(e, m, [e.vertices[0].x, e.vertices[0].y, e.vertices[1].x, e.vertices[1].y], false, color, layer, paper);
            break;
          case 'LWPOLYLINE':
          case 'POLYLINE': {
            const vs = (e.vertices ?? []).filter((v: any) => Number.isFinite(v?.x) && Number.isFinite(v?.y));
            if (vs.length >= 2) push(e, m, bulgePts(vs, !!e.shape), !!e.shape, color, layer, paper);
            break;
          }
          case 'CIRCLE':
            if (e.center && e.radius > 0) push(e, m, arcPts(e.center.x, e.center.y, e.radius, 0, Math.PI * 2), true, color, layer, paper);
            break;
          case 'ARC':
            if (e.center && e.radius > 0) push(e, m, arcPts(e.center.x, e.center.y, e.radius, e.startAngle ?? 0, e.endAngle ?? Math.PI * 2), false, color, layer, paper);
            break;
          case 'ELLIPSE': {
            const c = e.center, a = e.majorAxisEndPoint;
            if (!c || !a) break;
            const rot = Math.atan2(a.y, a.x), R = Math.hypot(a.x, a.y), r = R * (e.axisRatio ?? 1);
            let t0 = e.startAngle ?? 0, t1 = e.endAngle ?? Math.PI * 2;
            if (t1 <= t0) t1 += Math.PI * 2;
            const pts: number[] = [];
            const n = 96;
            for (let i = 0; i <= n; i++) { const t = t0 + ((t1 - t0) * i) / n; const x = R * Math.cos(t), y = r * Math.sin(t); pts.push(c.x + x * Math.cos(rot) - y * Math.sin(rot), c.y + x * Math.sin(rot) + y * Math.cos(rot)); }
            push(e, m, pts, false, color, layer, paper);
            break;
          }
          case 'SPLINE': {
            const pts = e.controlPoints?.length >= 2 ? deBoor(e.controlPoints, e.knotValues ?? [], e.degreeOfSplineCurve ?? 3) : (e.fitPoints ?? []).flatMap((p: Pt) => [p.x, p.y]);
            push(e, m, pts, !!e.closed, color, layer, paper);
            break;
          }
          case 'SOLID':
          case '3DFACE': {
            const ps = (e.points ?? e.vertices ?? []).filter(Boolean);
            const order = e.type === 'SOLID' && ps.length === 4 ? [ps[0], ps[1], ps[3], ps[2]] : ps;
            push(e, m, order.flatMap((p: Pt) => [p.x, p.y]), true, color, layer, paper);
            break;
          }
          case 'POINT': {
            const p = e.position;
            if (p) { const s = 0.5; push(e, m, [p.x - s, p.y, p.x + s, p.y], false, color, layer, paper); push(e, m, [p.x, p.y - s, p.x, p.y + s], false, color, layer, paper); }
            break;
          }
          case 'TEXT':
          case 'MTEXT':
          case 'ATTDEF': {
            const p = e.type === 'MTEXT' ? e.position : e.halign || e.valign ? e.endPoint ?? e.startPoint : e.startPoint;
            const s = e.type === 'MTEXT' ? cleanMtext(String(e.text ?? '')) : String(e.text ?? '').slice(0, 300);
            if (!p || !s.trim()) break;
            const [x, y] = ap(m, p.x, p.y);
            const scale = Math.hypot(m[0], m[1]);
            const rot = ((e.rotation ?? 0) * Math.PI) / 180 + Math.atan2(m[1], m[0]);
            texts.push({ layer, color, x, y, h: (e.textHeight ?? e.height ?? 2.5) * scale, rot, s, paper });
            break;
          }
          case 'INSERT': {
            const b = dxf.blocks?.[e.name];
            if (!b) { skipped['INSERT sin bloque'] = (skipped['INSERT sin bloque'] ?? 0) + 1; break; }
            const rows = Math.min(e.rowCount ?? 1, 50), cols = Math.min(e.columnCount ?? 1, 50);
            for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
              const rot = ((e.rotation ?? 0) * Math.PI) / 180;
              const sx = e.xScale ?? 1, sy = e.yScale ?? 1;
              const ox = (e.position?.x ?? 0) + c * (e.columnSpacing ?? 0), oy = (e.position?.y ?? 0) + r * (e.rowSpacing ?? 0);
              const base = b.position ?? { x: 0, y: 0 };
              const local: M = mul([Math.cos(rot) * sx, Math.sin(rot) * sx, -Math.sin(rot) * sy, Math.cos(rot) * sy, ox, oy], [1, 0, 0, 1, -base.x, -base.y]);
              walk(b.entities ?? [], mul(m, local), depth + 1, layer, color, paper);
            }
            break;
          }
          case 'HATCH': {
            const loops = (e.loops ?? []).map((l: { pts: number[] }) => { const t: number[] = []; for (let i = 0; i < l.pts.length; i += 2) { const [x, y] = ap(m, l.pts[i]!, l.pts[i + 1]!); t.push(x, y); } return t; }).filter((t: number[]) => t.length >= 6 && t.every(Number.isFinite));
            if (!loops.length) break;
            const rot = Math.atan2(m[1], m[0]), sc = Math.hypot(m[0], m[1]);
            const lines = (e.lines ?? []).map((l: { angle: number; bx: number; by: number; ox: number; oy: number }) => {
              const a = (l.angle * Math.PI) / 180;
              // Spacing between parallel lines = the offset vector projected on the line's normal.
              const d = Math.abs(-Math.sin(a) * l.ox + Math.cos(a) * l.oy) * sc;
              const [bx, by] = ap(m, l.bx, l.by);
              return { a: a + rot, bx, by, d };
            }).filter((l: { d: number }) => l.d > 0 && Number.isFinite(l.d));
            fills.push({ layer, color, loops, solid: !!e.solid || !lines.length, lines, paper, pattern: String(e.pattern ?? '') });
            for (const t of loops) segs += t.length / 2;
            break;
          }
          case 'MLEADER': {
            for (const l of e.leaders ?? []) push(e, m, l, false, color, layer, paper);
            if (e.text && e.tx !== null) { const [x, y] = ap(m, e.tx, e.ty ?? 0); texts.push({ layer, color, x, y, h: (e.th ?? 2.5) * Math.hypot(m[0], m[1]), rot: Math.atan2(m[1], m[0]), s: cleanMtext(String(e.text)), paper }); }
            break;
          }
          case 'DIMENSION': {
            const b = e.block && dxf.blocks?.[e.block];
            if (b?.entities?.length) { walk(b.entities, m, depth + 1, layer, color, paper); break; }
            const p1 = e.linearOrAngularPoint1, p2 = e.linearOrAngularPoint2;
            if (p1 && p2) push(e, m, [p1.x, p1.y, p2.x, p2.y], false, color, layer, paper);
            const at = e.middleOfText ?? e.anchorPoint;
            if (at) { const [x, y] = ap(m, at.x, at.y); texts.push({ layer, color, x, y, h: 2.5 * Math.hypot(m[0], m[1]), rot: 0, s: e.text && e.text !== '<>' ? String(e.text) : fmtNum(e.actualMeasurement ?? (p1 && p2 ? Math.hypot(p2.x - p1.x, p2.y - p1.y) : 0)), paper }); }
            break;
          }
          default:
            skipped[e.type ?? '?'] = (skipped[e.type ?? '?'] ?? 0) + 1;
        }
      } catch {
        skipped[`${e.type} dañado`] = (skipped[`${e.type} dañado`] ?? 0) + 1;
      }
    }
  };
  walk(dxf?.entities ?? [], ID, 0, null, null, null);
  for (const name of Object.keys(layerTable)) if (!seen.has(name)) seen.set(name, layerColor(name));
  const layers = [...seen.entries()].map(([name, color]) => ({ name, color, off: layerTable[name]?.visible === false || !!layerTable[name]?.frozen })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  const u = dxf?.header?.$INSUNITS;
  return { fills, prims, texts, layers, units: typeof u === 'number' ? DXF_UNITS[u] ?? 'unidades' : 'unidades', skipped, hasPaper, segs };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export async function parseDxf(blob: Blob): Promise<Drawing> {
  if (blob.size > DXF_MAX) throw new Error(`El plano pesa ${Math.round(blob.size / 1048576)} MB; aquí se ven hasta ${DXF_MAX / 1048576} MB. Descárgalo para abrirlo.`);
  // AutoCAD files before 2007 are in the drawing's code page (often ANSI_1252), not UTF-8.
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
  if (/^AC10\d\d/.test(text.slice(0, 6))) throw new Error('Esto es un DWG binario, no un DXF.');
  const { default: DxfParser } = await import('dxf-parser');
  let dxf: unknown;
  const { HatchHandler, MLeaderHandler } = await import('./dxfExtra');
  try { const p = new DxfParser(); p.registerEntityHandler(HatchHandler as never); p.registerEntityHandler(MLeaderHandler as never); dxf = p.parseSync(text); } catch (e) { throw new Error(`El DXF no se pudo leer (${e instanceof Error ? e.message.slice(0, 120) : 'formato no válido'}).`); }
  if (!dxf) throw new Error('El DXF está vacío o no es válido.');
  const d = buildDrawing(dxf);
  if (!d.prims.length && !d.texts.length && !d.fills.length) throw new Error('El DXF no contiene nada que se pueda dibujar.');
  return d;
}

export default function Dxf2D({ blob, name, note, compact = false }: { blob: Blob; name: string; note?: string; compact?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [space, setSpace] = useState<'modelo' | 'papel'>('modelo');
  const [dark, setDark] = useState(true);
  const [measuring, setMeasuring] = useState(false);
  const [measure, setMeasure] = useState<string | null>(null);
  const [layersOpen, setLayersOpen] = useState(!compact && window.innerWidth > 800);
  const view = useRef({ s: 1, tx: 0, ty: 0 });
  const picks = useRef<Pt[]>([]);
  const redraw = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    setDrawing(null); setError(null);
    parseDxf(blob).then((d) => { if (!alive) return; setDrawing(d); setOff(new Set(d.layers.filter((l) => l.off).map((l) => l.name))); setSpace(d.prims.some((p) => !p.paper) || d.texts.some((t) => !t.paper) ? 'modelo' : 'papel'); }, (e) => alive && setError(e instanceof Error ? e.message : 'No se pudo leer el plano.'));
    return () => { alive = false; };
  }, [blob]);

  // Path2D per colour, built once per (drawing, layers, space): the frame then only strokes a handful of paths.
  const batches = useMemo(() => {
    if (!drawing) return null;
    const by = new Map<string, Path2D>();
    const verts: number[] = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of drawing.prims) {
      if (off.has(p.layer) || p.paper !== (space === 'papel')) continue;
      let path = by.get(p.color);
      if (!path) by.set(p.color, (path = new Path2D()));
      path.moveTo(p.pts[0]!, p.pts[1]!);
      for (let i = 2; i < p.pts.length; i += 2) path.lineTo(p.pts[i]!, p.pts[i + 1]!);
      if (p.closed) path.closePath();
      for (let i = 0; i < p.pts.length; i += 2) {
        const x = p.pts[i]!, y = p.pts[i + 1]!;
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
      if (verts.length < 400_000) { verts.push(p.pts[0]!, p.pts[1]!, p.pts[p.pts.length - 2]!, p.pts[p.pts.length - 1]!); }
    }
    const fills = drawing.fills.filter((f) => !off.has(f.layer) && f.paper === (space === 'papel')).map((f) => {
      const path = new Path2D();
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const l of f.loops) {
        path.moveTo(l[0]!, l[1]!);
        for (let i = 2; i < l.length; i += 2) path.lineTo(l[i]!, l[i + 1]!);
        path.closePath();
        for (let i = 0; i < l.length; i += 2) { const x = l[i]!, y = l[i + 1]!; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      if (x0 < minX) minX = x0; if (x1 > maxX) maxX = x1; if (y0 < minY) minY = y0; if (y1 > maxY) maxY = y1;
      return { f, path, box: [x0, y0, x1, y1] as const };
    });
    const texts = drawing.texts.filter((t) => !off.has(t.layer) && t.paper === (space === 'papel'));
    for (const t of texts) { if (t.x < minX) minX = t.x; if (t.x > maxX) maxX = t.x; if (t.y < minY) minY = t.y; if (t.y > maxY) maxY = t.y; }
    return { by, fills, texts, verts, ext: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null };
  }, [drawing, off, space]);

  const fit = () => {
    const c = canvas.current;
    if (!c || !batches?.ext) return;
    const { minX, minY, maxX, maxY } = batches.ext;
    const w = c.clientWidth, h = c.clientHeight;
    const s = Math.min(w / Math.max(maxX - minX, 1e-9), h / Math.max(maxY - minY, 1e-9)) * 0.9;
    view.current = { s, tx: w / 2 - ((minX + maxX) / 2) * s, ty: h / 2 + ((minY + maxY) / 2) * s };
    redraw.current();
  };

  useEffect(() => {
    const c = canvas.current;
    if (!c || !batches) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const light = !dark;
    const ink = (col: string) => (light && /^#(f[0-9a-f]){3}$|^#ffffff$/i.test(col) ? '#1d2430' : !light && col === '#000000' ? '#e6e9ee' : col);
    const draw = () => {
      const w = c.clientWidth, h = c.clientHeight;
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
      const { s, tx, ty } = view.current;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = dark ? '#141a22' : '#f7f8fa';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.setTransform(dpr * s, 0, 0, -dpr * s, dpr * tx, dpr * ty);
      ctx.lineWidth = 1 / s;
      // Hatches first (under the lines): solid fills, or their pattern lines clipped to the boundary.
      for (const { f, path, box } of batches.fills) {
        const col = ink(f.color);
        if (f.solid) { ctx.globalAlpha = 0.85; ctx.fillStyle = col; ctx.fill(path, 'evenodd'); ctx.globalAlpha = 1; continue; }
        ctx.save();
        ctx.clip(path, 'evenodd');
        ctx.strokeStyle = col;
        ctx.beginPath();
        let drawn = 0;
        const corners = [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]] as const;
        for (const l of f.lines) {
          const ux = Math.cos(l.a), uy = Math.sin(l.a), nx = -uy, ny = ux;
          // Lines thinner than a pixel apart would just paint the area: shade it instead.
          if (l.d * s < 1.5) { drawn = -1; break; }
          const pn = corners.map(([x, y]) => x * nx + y * ny), pu = corners.map(([x, y]) => x * ux + y * uy);
          const b = l.bx * nx + l.by * ny;
          const k0 = Math.ceil((Math.min(...pn) - b) / l.d), k1 = Math.floor((Math.max(...pn) - b) / l.d);
          if (k1 - k0 > 4000) { drawn = -1; break; }
          const u0 = Math.min(...pu), u1 = Math.max(...pu);
          for (let k = k0; k <= k1; k++) {
            const t = b + k * l.d;
            ctx.moveTo(nx * t + ux * u0, ny * t + uy * u0);
            ctx.lineTo(nx * t + ux * u1, ny * t + uy * u1);
            drawn++;
          }
        }
        if (drawn < 0) { ctx.globalAlpha = 0.35; ctx.fillStyle = col; ctx.fill(path, 'evenodd'); ctx.globalAlpha = 1; }
        else ctx.stroke();
        ctx.restore();
      }
      for (const [col, path] of batches.by) { ctx.strokeStyle = ink(col); ctx.stroke(path); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.textBaseline = 'alphabetic';
      for (const t of batches.texts) {
        const px = t.h * s;
        if (px < 3) continue;
        const x = t.x * s + tx, y = -t.y * s + ty;
        if (x < -2000 || y < -200 || x > w + 2000 || y > h + 200) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(-t.rot);
        ctx.fillStyle = ink(t.color);
        ctx.font = `${Math.min(px, 400)}px system-ui, sans-serif`;
        t.s.split('\n').slice(0, 20).forEach((line, i) => ctx.fillText(line, 0, i * px * 1.25));
        ctx.restore();
      }
      // measure marks
      ctx.strokeStyle = '#ffb020'; ctx.fillStyle = '#ffb020'; ctx.lineWidth = 2;
      const sp = picks.current.map((p) => ({ x: p.x * s + tx, y: -p.y * s + ty }));
      for (const p of sp) { ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); ctx.fill(); }
      if (sp.length === 2) { ctx.beginPath(); ctx.moveTo(sp[0]!.x, sp[0]!.y); ctx.lineTo(sp[1]!.x, sp[1]!.y); ctx.stroke(); }
    };
    redraw.current = draw;
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, [batches, dark]);

  // First layout of a new drawing: fit it.
  const fitted = useRef<unknown>(null);
  useEffect(() => { if (batches && fitted.current !== drawing) { fitted.current = drawing; fit(); } });
  useEffect(() => { fit(); }, [space]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pan / zoom / pinch / measure with pointer events.
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const pts = new Map<number, Pt>();
    let moved = 0;
    let pinch: { d: number; s: number; cx: number; cy: number; tx: number; ty: number } | null = null;
    const local = (e: { clientX: number; clientY: number }) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const zoomAt = (x: number, y: number, k: number) => {
      const v = view.current;
      const s = Math.min(Math.max(v.s * k, 1e-9), 1e9);
      view.current = { s, tx: x - ((x - v.tx) * s) / v.s, ty: y - ((y - v.ty) * s) / v.s };
      redraw.current();
    };
    const onWheel = (e: WheelEvent) => { e.preventDefault(); const p = local(e); zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015)); };
    const onDown = (e: PointerEvent) => {
      c.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, local(e));
      moved = 0;
      if (pts.size === 2) {
        const [a, b] = [...pts.values()] as [Pt, Pt];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: view.current.s, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, tx: view.current.tx, ty: view.current.ty };
      }
    };
    const onMove = (e: PointerEvent) => {
      const prev = pts.get(e.pointerId);
      if (!prev) return;
      const p = local(e);
      pts.set(e.pointerId, p);
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()] as [Pt, Pt];
        const k = Math.hypot(a.x - b.x, a.y - b.y) / pinch.d;
        const s = pinch.s * k;
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        view.current = { s, tx: cx - ((pinch.cx - pinch.tx) * s) / pinch.s, ty: cy - ((pinch.cy - pinch.ty) * s) / pinch.s };
        moved += 10;
        redraw.current();
        return;
      }
      moved += Math.abs(p.x - prev.x) + Math.abs(p.y - prev.y);
      view.current = { ...view.current, tx: view.current.tx + p.x - prev.x, ty: view.current.ty + p.y - prev.y };
      redraw.current();
    };
    const onUp = (e: PointerEvent) => {
      const p = pts.get(e.pointerId);
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      if (!p || moved > 5 || !measuringRef.current) return;
      const v = view.current;
      let wx = (p.x - v.tx) / v.s, wy = -(p.y - v.ty) / v.s;
      // Snap to the nearest end point within 10 px.
      const vs = batchesRef.current?.verts ?? [];
      let best = (10 / v.s) ** 2;
      for (let i = 0; i < vs.length; i += 2) { const d = (vs[i]! - wx) ** 2 + (vs[i + 1]! - wy) ** 2; if (d < best) { best = d; wx = vs[i]!; wy = vs[i + 1]!; } }
      if (picks.current.length >= 2) picks.current = [];
      picks.current.push({ x: wx, y: wy });
      if (picks.current.length === 2) {
        const [a, b] = picks.current as [Pt, Pt];
        setMeasure(`Distancia: ${fmtNum(Math.hypot(b.x - a.x, b.y - a.y))} ${unitsRef.current} (Δx ${fmtNum(Math.abs(b.x - a.x))} · Δy ${fmtNum(Math.abs(b.y - a.y))})`);
      } else setMeasure('Elige el segundo punto…');
      redraw.current();
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    c.addEventListener('pointerdown', onDown);
    c.addEventListener('pointermove', onMove);
    c.addEventListener('pointerup', onUp);
    c.addEventListener('pointercancel', onUp);
    return () => {
      c.removeEventListener('wheel', onWheel);
      c.removeEventListener('pointerdown', onDown);
      c.removeEventListener('pointermove', onMove);
      c.removeEventListener('pointerup', onUp);
      c.removeEventListener('pointercancel', onUp);
    };
  }, []);
  const measuringRef = useRef(false);
  measuringRef.current = measuring;
  const batchesRef = useRef(batches);
  batchesRef.current = batches;
  const unitsRef = useRef('unidades');
  unitsRef.current = drawing?.units ?? 'unidades';

  const toggle = (l: string) => setOff((s) => { const n = new Set(s); if (n.has(l)) n.delete(l); else n.add(l); return n; });
  const skipped = drawing ? Object.entries(drawing.skipped) : [];
  return (
    <div className={`cad cad-2d${compact ? ' compact' : ''}`} data-state={error ? 'error' : drawing ? 'ready' : 'loading'} data-prims={drawing?.prims.length ?? ''} data-fills={drawing?.fills.length ?? ''} data-layers={drawing?.layers.length ?? ''}>
      {note && <div className="cad-note small">{note}</div>}
      <div className="cad-tools" role="toolbar" aria-label="Herramientas del plano">
        <button className="btn-soft" onClick={fit}>Encuadrar</button>
        <button className="btn-soft" onClick={() => { const c = canvas.current; if (c) { const v = view.current; const k = 1.4; view.current = { s: v.s * k, tx: c.clientWidth / 2 - ((c.clientWidth / 2 - v.tx) * k), ty: c.clientHeight / 2 - ((c.clientHeight / 2 - v.ty) * k) }; redraw.current(); } }} aria-label="Acercar">＋</button>
        <button className="btn-soft" onClick={() => { const c = canvas.current; if (c) { const v = view.current; const k = 1 / 1.4; view.current = { s: v.s * k, tx: c.clientWidth / 2 - ((c.clientWidth / 2 - v.tx) * k), ty: c.clientHeight / 2 - ((c.clientHeight / 2 - v.ty) * k) }; redraw.current(); } }} aria-label="Alejar">－</button>
        <button className={`btn-soft${measuring ? ' on' : ''}`} aria-pressed={measuring} onClick={() => { setMeasuring(!measuring); picks.current = []; setMeasure(!measuring ? 'Toca dos puntos (se ajusta a los extremos cercanos)' : null); redraw.current(); }}>Medir</button>
        {drawing?.hasPaper && (
          <div className="seg" role="group" aria-label="Espacio">
            <button className={space === 'modelo' ? 'on' : ''} aria-pressed={space === 'modelo'} onClick={() => setSpace('modelo')}>Modelo</button>
            <button className={space === 'papel' ? 'on' : ''} aria-pressed={space === 'papel'} onClick={() => setSpace('papel')}>Papel</button>
          </div>
        )}
        <button className={`btn-soft${layersOpen ? ' on' : ''}`} aria-pressed={layersOpen} onClick={() => setLayersOpen(!layersOpen)}>Capas{drawing ? ` (${drawing.layers.length})` : ''}</button>
        <button className="btn-soft" onClick={() => setDark(!dark)}>{dark ? 'Fondo claro' : 'Fondo oscuro'}</button>
      </div>
      <div className="cad-body">
        <div className="cad-stage">
          <canvas ref={canvas} className="cad-canvas" aria-label={`Plano ${name}`} />
          {!drawing && !error && <div className="cad-msg muted">Leyendo el plano…</div>}
          {error && <div className="cad-msg ops-err" role="alert">{error}</div>}
          {measure && <div className="cad-measure" aria-live="polite">{measure}</div>}
        </div>
        {layersOpen && drawing && (
          <ul className="cad-layers" aria-label="Capas">
            {drawing.layers.map((l) => (
              <li key={l.name}><label className="chk"><input type="checkbox" checked={!off.has(l.name)} onChange={() => toggle(l.name)} /> <i style={{ background: l.color }} /> {l.name}</label></li>
            ))}
          </ul>
        )}
      </div>
      {drawing && (
        <div className="cad-info small">
          <span>Unidades: <b>{drawing.units}</b></span>
          {batches?.ext && <span>Extensión: {fmtNum(batches.ext.maxX - batches.ext.minX)} × {fmtNum(batches.ext.maxY - batches.ext.minY)} {drawing.units}</span>}
          <span>{fmtInt(drawing.prims.length)} trazos · {fmtInt(drawing.fills.length)} sombreados · {fmtInt(drawing.texts.length)} textos</span>
          {skipped.length > 0 && <span className="muted">Sin dibujar: {skipped.map(([k, n]) => `${k} (${n})`).join(', ')}</span>}
        </div>
      )}
    </div>
  );
}
