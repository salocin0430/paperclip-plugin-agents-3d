// Mock deliverables for the 3D/CAD viewers (?mock=1): an OBJ house with its material and texture (and one
// hostile "../" texture reference), a generated GLB, an STL part, DXF plans with layers, a block, dimensions and
// two versions (borrador-1 / borrador-2), a DWG with its DXF twin, a DWG with a PNG preview, a DWG alone, and
// malformed files that must fail cleanly.

type Data = string | Uint8Array;

function stlBox(w: number, d: number, h: number): string {
  const v = (x: number, y: number, z: number) => `      vertex ${x} ${y} ${z}`;
  const quads: Array<[number[], number[][]]> = [
    [[0, 0, -1], [[0, 0, 0], [w, d, 0], [w, 0, 0], [0, d, 0]]],
    [[0, 0, 1], [[0, 0, h], [w, 0, h], [w, d, h], [0, d, h]]],
    [[0, -1, 0], [[0, 0, 0], [w, 0, 0], [w, 0, h], [0, 0, h]]],
    [[0, 1, 0], [[0, d, 0], [0, d, h], [w, d, h], [w, d, 0]]],
    [[-1, 0, 0], [[0, 0, 0], [0, 0, h], [0, d, h], [0, d, 0]]],
    [[1, 0, 0], [[w, 0, 0], [w, d, 0], [w, d, h], [w, 0, h]]],
  ];
  const out = ['solid soporte'];
  for (const [n, q] of quads) {
    const [a, b, c, e] = q as [number[], number[], number[], number[]];
    const tri = (p: number[], r: number[], s: number[]) => out.push(`  facet normal ${n.join(' ')}`, '    outer loop', v(p[0]!, p[1]!, p[2]!), v(r[0]!, r[1]!, r[2]!), v(s[0]!, s[1]!, s[2]!), '    endloop', '  endfacet');
    if (n[2] === -1) { tri(a, b, c); tri(a, e, b); } else { tri(a, b, c); tri(a, c, e); }
  }
  out.push('endsolid soporte');
  return out.join('\n');
}

const OBJ_HOUSE = `# Casa de ejemplo (unidades: metros)
mtllib casa.mtl
v 0 0 0
v 4 0 0
v 4 0 3
v 0 0 3
v 0 2.5 0
v 4 2.5 0
v 4 2.5 3
v 0 2.5 3
v 2 3.6 0
v 2 3.6 3
vt 0 0
vt 1 0
vt 1 1
vt 0 1
usemtl pared
f 1/1 2/2 6/3 5/4
f 2/1 3/2 7/3 6/4
f 3/1 4/2 8/3 7/4
f 4/1 1/2 5/3 8/4
f 1/1 4/2 3/3 2/4
usemtl techo
f 5/1 6/2 9/3
f 7/1 8/2 10/3
f 6/1 7/2 10/3 9/4
f 8/1 5/2 9/3 10/4
`;
const MTL_HOUSE = `newmtl pared
Kd 0.86 0.80 0.70
map_Kd texturas/madera.png
newmtl techo
Kd 0.62 0.22 0.16
map_Kd ../../../../.env
`;

/** Minimal binary glTF: a four-sided pyramid with one material. */
function pyramidGlb(): Uint8Array {
  const pos = new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1, 0, 1.6, 0]);
  const idx = new Uint16Array([0, 1, 2, 0, 2, 3, 0, 4, 1, 1, 4, 2, 2, 4, 3, 3, 4, 0]);
  const bin = new Uint8Array(pos.byteLength + idx.byteLength + 4 - ((pos.byteLength + idx.byteLength) % 4 || 4));
  bin.set(new Uint8Array(pos.buffer), 0);
  bin.set(new Uint8Array(idx.buffer), pos.byteLength);
  const json = {
    asset: { version: '2.0', generator: 'agents3d mock' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'piramide' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.93, 0.55, 0.2, 1], metallicFactor: 0.1, roughnessFactor: 0.6 } }],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength, target: 34962 }, { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength, target: 34963 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 5, type: 'VEC3', min: [-1, 0, -1], max: [1, 1.6, 1] }, { bufferView: 1, componentType: 5123, count: idx.length, type: 'SCALAR' }],
  };
  let js = new TextEncoder().encode(JSON.stringify(json));
  if (js.length % 4) { const p = new Uint8Array(js.length + 4 - (js.length % 4)).fill(0x20); p.set(js); js = p; }
  const total = 12 + 8 + js.length + 8 + bin.byteLength;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, js.length, true); dv.setUint32(16, 0x4e4f534a, true); out.set(js, 20);
  const o = 20 + js.length;
  dv.setUint32(o, bin.byteLength, true); dv.setUint32(o + 4, 0x004e4942, true); out.set(bin, o + 8);
  return out;
}

/* ── DXF ── */
type G = Array<[number, string | number]>;
const dxfText = (g: G) => g.map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';
const layer = (name: string, color: number): G => [[0, 'LAYER'], [2, name], [70, 0], [62, color], [6, 'CONTINUOUS']];
const line = (l: string, x1: number, y1: number, x2: number, y2: number): G => [[0, 'LINE'], [8, l], [10, x1], [20, y1], [30, 0], [11, x2], [21, y2], [31, 0]];
const poly = (l: string, pts: Array<[number, number, number?]>, closed = true): G => [[0, 'LWPOLYLINE'], [8, l], [90, pts.length], [70, closed ? 1 : 0], ...pts.flatMap(([x, y, b]): G => (b ? [[10, x], [20, y], [42, b]] : [[10, x], [20, y]]))];
const circle = (l: string, x: number, y: number, r: number): G => [[0, 'CIRCLE'], [8, l], [10, x], [20, y], [30, 0], [40, r]];
const arc = (l: string, x: number, y: number, r: number, a0: number, a1: number): G => [[0, 'ARC'], [8, l], [10, x], [20, y], [30, 0], [40, r], [50, a0], [51, a1]];
const text = (l: string, x: number, y: number, h: number, s: string, rot = 0): G => [[0, 'TEXT'], [8, l], [10, x], [20, y], [30, 0], [40, h], [1, s], [50, rot]];
const insert = (l: string, name: string, x: number, y: number, rot = 0): G => [[0, 'INSERT'], [8, l], [2, name], [10, x], [20, y], [30, 0], [50, rot]];
const dim = (l: string, x1: number, y1: number, x2: number, y2: number, tx: number, ty: number): G => [[0, 'DIMENSION'], [8, l], [10, tx], [20, ty], [30, 0], [11, tx], [21, ty], [31, 0], [70, 0], [13, x1], [23, y1], [33, 0], [14, x2], [24, y2], [34, 0], [42, Math.hypot(x2 - x1, y2 - y1)]];

function plan(version: 1 | 2): string {
  const W = version === 1 ? 8000 : 11000, H = 6000;
  const ents: G = [
    ...poly('MUROS', [[0, 0], [W, 0], [W, H], [0, H]]),
    ...poly('MUROS', [[200, 200], [W - 200, 200], [W - 200, H - 200], [200, H - 200]]),
    ...line('MUROS', 5000, 200, 5000, H - 200),
    ...insert('PUERTAS', 'PUERTA', 5000, 2000, 90),
    ...insert('PUERTAS', 'PUERTA', 2000, 200, 0),
    ...circle('MOBILIARIO', 2500, 3500, 600),
    ...arc('MOBILIARIO', 6500, 4200, 700, 0, 180),
    ...poly('MOBILIARIO', [[6000, 1000], [7400, 1000, 0.4], [7400, 1800], [6000, 1800]]),
    ...dim('COTAS', 0, -600, W, -600, W / 2, -800),
    ...dim('COTAS', -600, 0, -600, H, -1100, H / 2),
    ...text('TEXTOS', 1200, 4800, 250, 'SALA'),
    ...text('TEXTOS', 5600, 4800, 250, 'COCINA'),
    ...text('TEXTOS', 0, H + 500, 300, `PLANTA — BORRADOR ${version}`),
    ...line('OCULTA', 0, 0, W, H),
  ];
  if (version === 2) ents.push(...line('MUROS', 8000, 200, 8000, H - 200), ...text('TEXTOS', 8800, 4800, 250, 'ESTUDIO'), ...insert('PUERTAS', 'PUERTA', 8000, 3000, 90));
  const g: G = [
    [0, 'SECTION'], [2, 'HEADER'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'TABLES'], [0, 'TABLE'], [2, 'LAYER'], [70, 6],
    ...layer('MUROS', 7), ...layer('PUERTAS', 3), ...layer('MOBILIARIO', 4), ...layer('COTAS', 1), ...layer('TEXTOS', 2), ...layer('OCULTA', -8),
    [0, 'ENDTAB'], [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'BLOCKS'], [0, 'BLOCK'], [8, '0'], [2, 'PUERTA'], [70, 0], [10, 0], [20, 0], [30, 0],
    ...line('0', 0, 0, 900, 0), ...arc('0', 0, 0, 900, 0, 90), ...line('0', 0, 0, 0, 900),
    [0, 'ENDBLK'], [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'ENTITIES'], ...ents, [0, 'ENDSEC'], [0, 'EOF'],
  ];
  return dxfText(g);
}

export function cadSamples(png: Uint8Array): Array<[string, Data, number]> {
  const dwg = new Uint8Array([0x41, 0x43, 0x31, 0x30, 0x33, 0x32, 0, 0, 0, 0, 0, 0x01, 0x03, ...Array.from({ length: 200 }, (_, i) => (i * 37) & 255)]);
  return [
    ['modelos/casa.obj', OBJ_HOUSE, 50],
    ['modelos/casa.mtl', MTL_HOUSE, 50],
    ['modelos/texturas/madera.png', png, 50],
    ['modelos/piramide.glb', pyramidGlb(), 48],
    ['modelos/soporte.stl', stlBox(40, 20, 10), 47],
    ['borrador-1/plano.dxf', plan(1), 300],
    ['borrador-2/plano.dxf', plan(2), 45],
    ['borrador-2/plano.dwg', dwg, 45],
    ['final/fachada.dwg', dwg, 44],
    ['final/fachada.png', png, 44],
    ['final/detalle.dwg', dwg, 43],
    ['pruebas/roto.obj', 'esto no es un obj\n\u0000\u0001 f 9 9 9\n', 42],
    ['pruebas/roto.glb', new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 255, 255, 0, 0, 1, 2, 3]), 42],
    ['pruebas/roto.dxf', '0\nSECTION\n2\nENTITIES\n0\nLINE\n10\nnope\n', 42],
  ];
}

/** The mock ticket that owns the CAD samples: the first main ticket from number 110 on (never ACME-103's family). */
export function cadTicketKey(tickets: ReadonlyArray<{ key: string; parentKey?: string | null }>, companyKey: string): string {
  const t = tickets.find((x) => !x.parentKey && x.key.startsWith(`${companyKey}-`) && Number(x.key.split('-')[1]) >= 110);
  return t?.key ?? `${companyKey}-110`;
}
