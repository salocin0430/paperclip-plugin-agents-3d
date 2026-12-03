// 3D viewer for deliverables: OBJ (+MTL and textures from the same folder), GLB/GLTF and STL.
// Lazy chunk: three's loaders only arrive when a model is opened. Its own small renderer (not the scene's).
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { fmtInt, fmtNum, MODEL_MAX, safeRel, saveBlob, type FetchRel } from './common';

type Mode = 'suave' | 'plano' | 'alambre';
interface Stats { faces: number; verts: number; dims: [number, number, number]; cell: number; units: string; up: 'Y' | 'Z'; declared: boolean }
interface Frame { units: string | null; up: 'Y' | 'Z' | null }

/** What the file says about itself: OBJ header comments ("# units: mm", "# up_axis: Z"), else the sidecar .json the CAD toolchain writes. */
async function frameOf(blob: Blob, name: string, ext: string, fetchRel: FetchRel): Promise<Frame> {
  const f: Frame = { units: null, up: null };
  if (ext === 'obj') {
    const head = await blob.slice(0, 4096).text();
    const u = /^#\s*units?\s*[:=]\s*([a-zµ]+)/im.exec(head);
    const up = /^#\s*up(?:_axis)?\s*[:=]\s*([xyz])/im.exec(head);
    if (u) f.units = u[1]!.toLowerCase();
    if (up) f.up = up[1]!.toUpperCase() === 'Z' ? 'Z' : 'Y';
  }
  if (f.units && f.up) return f;
  try {
    const j = JSON.parse(await (await fetchRel(`${name.replace(/\.[^.]+$/, '')}.json`)).text()) as Record<string, { units?: string; up?: string } | undefined>;
    const sec = j[ext] ?? (ext === 'gltf' ? j.glb : undefined) ?? (ext === 'obj' || ext === 'stl' ? j.modelled_in : undefined);
    if (sec && typeof sec === 'object') {
      if (!f.units && typeof sec.units === 'string') f.units = sec.units.slice(0, 12);
      if (!f.up && typeof sec.up === 'string') f.up = sec.up.toUpperCase().startsWith('Z') ? 'Z' : 'Y';
    }
  } catch { /* no sidecar */ }
  return f;
}
const REFUSED_IMG = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const REFUSED_BIN = 'data:application/octet-stream;base64,';
const MAX_REFS = 40;

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');

/** Fetches what a model references (same folder tree only) and returns raw reference → blob: URL. */
async function prefetch(refs: string[], base: string, fetchRel: FetchRel, warn: (m: string) => void, urls: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const raw of [...new Set(refs)].slice(0, MAX_REFS)) {
    const rel = safeRel(raw);
    const joined = rel ? safeRel(base + rel) : null;
    if (!joined) { warn(`Referencia ignorada (fuera de la carpeta del modelo): ${raw.slice(0, 80)}`); continue; }
    try {
      const u = URL.createObjectURL(await fetchRel(joined));
      urls.push(u);
      map.set(raw, u);
    } catch {
      warn(`No se encontró ${raw.slice(0, 80)} junto al modelo`);
    }
  }
  return map;
}

function managerFor(map: Map<string, string>, fallback: string): THREE.LoadingManager {
  const m = new THREE.LoadingManager();
  // Every URL a loader asks for goes through here: only the prefetched blobs (and inline data: URIs) pass.
  m.setURLModifier((url) => map.get(url) ?? map.get(decodeURIComponent(url)) ?? (url.startsWith('data:') || url.startsWith('blob:') ? url : fallback));
  return m;
}

async function loadModel(blob: Blob, ext: string, fetchRel: FetchRel, warn: (m: string) => void, urls: string[]): Promise<{ object: THREE.Object3D; units: string }> {
  if (ext === 'stl') {
    const geo = new STLLoader().parse(await blob.arrayBuffer());
    if (!geo.attributes.position?.count) throw new Error('El STL no contiene triángulos');
    geo.computeVertexNormals();
    const hasColor = !!geo.attributes.color;
    return { object: new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: hasColor ? 0xffffff : 0xb8c4d6, vertexColors: hasColor, metalness: 0.1, roughness: 0.7 })), units: 'unidades del archivo' };
  }
  if (ext === 'obj') {
    const text = await blob.text();
    const loader = new OBJLoader();
    const libs = [...text.matchAll(/^\s*mtllib\s+(.+?)\s*$/gm)].map((m) => m[1]!).slice(0, 4);
    for (const lib of libs) {
      const rel = safeRel(lib);
      if (!rel) { warn(`Material ignorado (fuera de la carpeta del modelo): ${lib.slice(0, 80)}`); continue; }
      let mtl: string;
      try { mtl = await (await fetchRel(rel)).text(); } catch { warn(`No se encontró el material ${lib}`); continue; }
      const TEX = /^\s*(?:map_\w+|bump|disp|decal|refl|norm)\s+(.+?)\s*$/gim;
      const texRefs = [...mtl.matchAll(TEX)].map((m) => m[1]!.split(/\s+/).pop()!);
      const map = await prefetch(texRefs, dirOf(rel), fetchRel, warn, urls);
      // A refused or missing texture is dropped from the material (its plain colour stays).
      const kept = mtl.replace(TEX, (line, arg: string) => (map.has(arg.split(/\s+/).pop()!) ? line : ''));
      const creator = new MTLLoader(managerFor(map, REFUSED_IMG)).parse(kept, '');
      creator.preload();
      loader.setMaterials(creator);
    }
    const object = loader.parse(text);
    return { object, units: 'unidades del archivo' };
  }
  // GLB / GLTF
  const buf = await blob.arrayBuffer();
  let map = new Map<string, string>();
  if (ext === 'gltf') {
    let json: { buffers?: Array<{ uri?: string }>; images?: Array<{ uri?: string }> };
    try { json = JSON.parse(new TextDecoder().decode(buf)); } catch { throw new Error('El GLTF no es un JSON válido'); }
    const refs = [...(json.buffers ?? []), ...(json.images ?? [])].map((x) => x?.uri).filter((u): u is string => typeof u === 'string' && !u.startsWith('data:'));
    map = await prefetch(refs, '', fetchRel, warn, urls);
  }
  const loader = new GLTFLoader(managerFor(map, REFUSED_BIN));
  const draco = new DRACOLoader().setDecoderPath('draco/');
  loader.setDRACOLoader(draco);
  try {
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => loader.parse(buf, '', resolve as never, reject));
    return { object: gltf.scene, units: 'm' };
  } finally {
    draco.dispose();
  }
}

const nice = (x: number) => { const p = 10 ** Math.floor(Math.log10(x || 1)); const f = x / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };

export default function Model3D({ blob, name, fetchRel, compact = false }: { blob: Blob; name: string; fetchRel: FetchRel; compact?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<{ fit(): void; mode(m: Mode): void; bg(dark: boolean): void; shot(): void; measure(on: boolean): void } | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [mode, setMode] = useState<Mode>('suave');
  const [dark, setDark] = useState(true);
  const [measuring, setMeasuring] = useState(false);
  const [measure, setMeasure] = useState<string | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let alive = true;
    const urls: string[] = [];
    const warns: string[] = [];
    const warn = (m: string) => { warns.push(m); };
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch {
      setState('error'); setError('Este navegador no puede dibujar 3D (WebGL no disponible). Puedes descargar el archivo.');
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.append(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.001, 1e7);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.screenSpacePanning = true;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(0.6, 1, 0.8);
    camera.add(sun);
    scene.add(camera);
    const root = new THREE.Group();
    scene.add(root);
    let grid: THREE.GridHelper | null = null;
    const helpers = new THREE.Group();
    scene.add(helpers);
    const marks = new THREE.Group();
    scene.add(marks);
    const originals = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
    const created: THREE.Material[] = [];
    let box = new THREE.Box3();
    let size = 1;

    const resize = () => {
      const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight);
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    let raf = 0;
    const loop = () => { raf = requestAnimationFrame(loop); if (document.hidden) return; controls.update(); renderer.render(scene, camera); };
    loop();

    const fit = () => {
      const c = box.getCenter(new THREE.Vector3());
      const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-6);
      const d = r / Math.sin((camera.fov * Math.PI) / 360) * 1.15;
      camera.position.copy(c).add(new THREE.Vector3(0.9, 0.7, 1).normalize().multiplyScalar(d));
      camera.near = d / 1000; camera.far = d * 100; camera.updateProjectionMatrix();
      controls.target.copy(c);
      controls.update();
    };
    const setBg = (isDark: boolean) => {
      scene.background = new THREE.Color(isDark ? 0x1b222d : 0xf1f3f6);
      if (grid) { const m = grid.material as THREE.LineBasicMaterial; m.color.set(isDark ? 0x56657a : 0xb3bcc8); }
    };
    const applyMode = (m: Mode) => {
      for (const [mesh, orig] of originals) {
        if (m === 'suave') { mesh.material = orig; continue; }
        const first = (Array.isArray(orig) ? orig[0] : orig) as THREE.MeshStandardMaterial | undefined;
        const color = first?.color ? first.color.clone() : new THREE.Color(0xb8c4d6);
        const mat = m === 'plano' ? new THREE.MeshStandardMaterial({ color, map: first?.map ?? null, flatShading: true, roughness: 0.8, side: THREE.DoubleSide }) : new THREE.MeshBasicMaterial({ color: 0x3d8fe0, wireframe: true });
        created.push(mat);
        mesh.material = mat;
      }
    };
    // Two-point measure: clicks (not drags) pick points on the surface.
    const ray = new THREE.Raycaster();
    const picked: THREE.Vector3[] = [];
    let measureOn = false;
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (!measureOn || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      const r = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = ray.intersectObject(root, true)[0];
      if (!hit) return;
      if (picked.length >= 2) { picked.length = 0; marks.clear(); }
      picked.push(hit.point.clone());
      const dot = new THREE.Mesh(new THREE.SphereGeometry(size * 0.008, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffb020, depthTest: false }));
      dot.renderOrder = 10;
      dot.position.copy(hit.point);
      marks.add(dot);
      if (picked.length === 2) {
        marks.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(picked), new THREE.LineBasicMaterial({ color: 0xffb020, depthTest: false })));
        const d = picked[0]!.distanceTo(picked[1]!);
        setMeasure(`Distancia: ${fmtNum(d)} (${fmtNum(Math.abs(picked[1]!.x - picked[0]!.x))} × ${fmtNum(Math.abs(picked[1]!.y - picked[0]!.y))} × ${fmtNum(Math.abs(picked[1]!.z - picked[0]!.z))})`);
      } else setMeasure('Elige el segundo punto…');
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onUp);

    api.current = {
      fit,
      mode: applyMode,
      bg: setBg,
      shot: () => { renderer.render(scene, camera); renderer.domElement.toBlob((b) => b && saveBlob(b, `${name.replace(/\.\w+$/, '')}-captura.png`)); },
      measure: (on) => { measureOn = on; picked.length = 0; marks.clear(); setMeasure(on ? 'Toca dos puntos del modelo' : null); },
    };
    setBg(true);

    void (async () => {
      try {
        if (blob.size > MODEL_MAX) throw new Error(`El modelo pesa ${Math.round(blob.size / 1048576)} MB; aquí se ven hasta ${MODEL_MAX / 1048576} MB. Descárgalo para abrirlo.`);
        const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
        const loaded = await loadModel(blob, ext, fetchRel, warn, urls);
        const frame = await frameOf(blob, name.split('/').pop()!, ext, fetchRel);
        if (!alive) return;
        const units = frame.units ?? loaded.units;
        const up = frame.up ?? 'Y';
        // Z-up files (CAD) are turned so their Z points up on screen; sizes stay in the file's own X, Y, Z.
        const object = new THREE.Group();
        object.add(loaded.object);
        const fileBox = new THREE.Box3().setFromObject(loaded.object);
        if (up === 'Z') object.rotation.x = -Math.PI / 2;
        object.updateMatrixWorld(true);
        let faces = 0, verts = 0;
        object.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh || !mesh.geometry?.attributes.position) return;
          const pos = mesh.geometry.attributes.position;
          verts += pos.count;
          faces += mesh.geometry.index ? mesh.geometry.index.count / 3 : pos.count / 3;
          if (!mesh.geometry.attributes.normal) mesh.geometry.computeVertexNormals();
          // CAD exports often have inconsistent winding: show both sides rather than holes.
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (m) m.side = THREE.DoubleSide;
          originals.set(mesh, mesh.material);
        });
        if (!verts) throw new Error('No se encontró geometría en el archivo.');
        box = new THREE.Box3().setFromObject(object);
        if (box.isEmpty() || !Number.isFinite(box.min.x + box.max.x)) throw new Error('El modelo no tiene un tamaño válido.');
        // Rest it on the grid, centred.
        const c = box.getCenter(new THREE.Vector3());
        object.position.sub(new THREE.Vector3(c.x, box.min.y, c.z));
        root.add(object);
        box = new THREE.Box3().setFromObject(root);
        const dims = box.getSize(new THREE.Vector3());
        const fileDims = fileBox.getSize(new THREE.Vector3());
        size = Math.max(dims.x, dims.y, dims.z) || 1;
        const span = nice(Math.max(dims.x, dims.z) * 1.6 || 1);
        const cell = span / 10;
        grid = new THREE.GridHelper(span, 10);
        helpers.add(grid, new THREE.AxesHelper(span * 0.25));
        setBg(true);
        fit();
        setStats({ faces: Math.round(faces), verts, dims: [fileDims.x, fileDims.y, fileDims.z], cell, units, up, declared: !!(frame.units || frame.up) });
        setWarnings([...warns]);
        setState('ready');
      } catch (e) {
        if (!alive) return;
        setState('error');
        setError(e instanceof Error && e.message ? e.message : 'No se pudo leer el modelo. Puede estar dañado; descárgalo para revisarlo.');
        setWarnings([...warns]);
      }
    })();

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      controls.dispose();
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        mesh.geometry?.dispose?.();
        const mats = mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
        for (const m of mats) { for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose(); m.dispose(); }
      });
      for (const m of created) m.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      for (const u of urls) URL.revokeObjectURL(u);
      api.current = null;
    };
  }, [blob, name, fetchRel]);

  const pick = (m: Mode) => { setMode(m); api.current?.mode(m); };
  return (
    <div className={`cad cad-3d${compact ? ' compact' : ''}`} data-state={state} data-faces={stats?.faces ?? ''} data-verts={stats?.verts ?? ''}>
      <div className="cad-tools" role="toolbar" aria-label="Herramientas del visor 3D">
        <button className="btn-soft" onClick={() => api.current?.fit()} title="Encuadrar el modelo">Encuadrar</button>
        <div className="seg" role="group" aria-label="Sombreado">
          {(['suave', 'plano', 'alambre'] as Mode[]).map((m) => <button key={m} className={mode === m ? 'on' : ''} aria-pressed={mode === m} onClick={() => pick(m)}>{m === 'suave' ? 'Suave' : m === 'plano' ? 'Plano' : 'Alambre'}</button>)}
        </div>
        <button className={`btn-soft${measuring ? ' on' : ''}`} aria-pressed={measuring} onClick={() => { setMeasuring(!measuring); api.current?.measure(!measuring); }}>Medir</button>
        <button className="btn-soft" onClick={() => { setDark(!dark); api.current?.bg(!dark); }} title="Cambiar el fondo">{dark ? 'Fondo claro' : 'Fondo oscuro'}</button>
        <button className="btn-soft" onClick={() => api.current?.shot()} title="Guardar una imagen de la vista">Captura</button>
      </div>
      <div className="cad-stage" ref={host}>
        {state === 'loading' && <div className="cad-msg muted">Cargando modelo…</div>}
        {state === 'error' && <div className="cad-msg ops-err" role="alert">{error}</div>}
        {measure && <div className="cad-measure" aria-live="polite">{measure}</div>}
      </div>
      {stats && (
        <div className="cad-info small">
          <span>Tamaño (X × Y × Z): <b>{fmtNum(stats.dims[0])} × {fmtNum(stats.dims[1])} × {fmtNum(stats.dims[2])}</b> {stats.units}</span>
          <span className="cad-up">{stats.up === 'Z' ? 'Z arriba' : 'Y arriba'}{stats.declared ? ' (declarado en el archivo)' : ''}</span>
          <span>Cuadrícula: {fmtNum(stats.cell)} {stats.units} por celda</span>
          <span className="cad-counts">{fmtInt(stats.faces)} caras · {fmtInt(stats.verts)} vértices</span>
          <span className="muted">Arrastra para girar · dos dedos o clic derecho para mover · rueda o pellizco para acercar</span>
        </div>
      )}
      {warnings.length > 0 && <ul className="cad-warn small">{warnings.slice(0, 6).map((w, i) => <li key={i}>{w}</li>)}</ul>}
    </div>
  );
}
