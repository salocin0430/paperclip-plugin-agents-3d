// Asset registry. Every key resolves synchronously to a procedural low-poly template; when
// /models/manifest.json lists a GLB for the key it is loaded in the background and replaces the fallback.
import * as THREE from 'three';
import { create } from 'zustand';
import { assetUrl, params } from '../util/env';
import { buildFallback, hasFallback } from './fallbacks';
import { glowShared, sharedMaterial } from './geo';

export interface ManifestEntry {
  file: string;
  bbox?: [number, number, number];
  originAtGround?: boolean;
  animations?: string[];
  tintable?: boolean;
  notes?: string;
  /** Optional integration knobs (not required by the pack): extra yaw in degrees and a scale multiplier. */
  rotateY?: number;
  scale?: number;
}

export interface Manifest {
  compression?: 'meshopt' | 'draco' | 'none';
  assets: Record<string, ManifestEntry>;
}

export interface TemplatePart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  /** Local transform of the part inside the prop (identity for procedural props). */
  matrix: THREE.Matrix4;
  tint: boolean;
  /** Emits light (unlit, brightness follows the time of day). */
  glow?: boolean;
}

export interface Template {
  key: string;
  source: 'fallback' | 'glb';
  parts: TemplatePart[];
  size: THREE.Vector3;
  /** Rigged GLB only: normalised scene to clone per character, plus its clips. */
  rig?: { scene: THREE.Object3D; clips: THREE.AnimationClip[] };
}

interface AssetState {
  /** Bumped whenever a GLB finishes loading so instanced batches rebuild. */
  version: number;
  manifestLoaded: boolean;
  staffKeys: string[];
}

export const useAssets = create<AssetState>(() => ({ version: 0, manifestLoaded: false, staffKeys: [] }));

const IDENTITY = new THREE.Matrix4();
const templates = new Map<string, Template>();
const requested = new Set<string>();
let manifest: Manifest | null = null;
let manifestPromise: Promise<void> | null = null;

/**
 * Names a model pack may use for a key we ask for (first match in the manifest wins). The forest pack is
 * produced separately; these cover the obvious spellings so a delivered GLB is picked up without code changes.
 */
const ALIASES: Record<string, string[]> = {
  // Swapped in from the forest pack (Kenney Holiday / Nature / Survival kits): props where the model adds
  // charm and needs neither tint nor light. Trees stay procedural: hundreds are instanced and ours are lighter.
  snowman: ['snowman_hat', 'snowman'],
  reindeer: ['reindeer'],
  rock: ['rock_snow_medium', 'rock_snow_small'],
  log_pile: ['log_stack'],
  stump: ['stump_old', 'stump_round'],
  workbench: ['workbench'],
  candy_cane: ['candy_cane_red'],
  snow_pile: ['snow_pile'],
  fence_wood: ['fence_wood'],
};

/**
 * Keys that stay procedural even if the pack has something by that name: they carry instance tint
 * (company / project colour) or light-emitting parts that drive the night look.
 */
const PREFER_PROCEDURAL = new Set(['pine', 'pine_tall', 'pine_small', 'sleigh', 'mailbox', 'sign_wood', 'gift_a', 'gift_b', 'gift_c', 'cabin_main', 'cabin_small', 'office_workshop', 'office_cottage', 'office_treehouse', 'office_shed', 'xmas_tree', 'deliver_tree', 'lantern_post', 'campfire', 'mushroom', 'crystal', 'desk_laptop', 'portal', 'bulb', 'block', 'disc', 'ring']);

/** How a GLB is scaled into the scene: the named dimension of the model is made this many units. */
const FIT: Record<string, { h?: number; w?: number; len?: number }> = {
  snowman: { h: 3.1 },
  reindeer: { h: 2.6 },
  rock: { w: 2.6 },
  log_pile: { len: 2.0 },
  stump: { h: 0.75 },
  workbench: { w: 2.6 },
  candy_cane: { h: 1.7 },
  snow_pile: { w: 3.2 },
  fence_wood: { w: 2.5 },
};

const modelsEnabled = params.get('a3d-models') !== '0';

function manifestKey(key: string): string | null {
  if (!manifest || !modelsEnabled || PREFER_PROCEDURAL.has(key)) return null;
  for (const alt of ALIASES[key] ?? []) if (manifest.assets[alt]) return alt;
  if (manifest.assets[key]) return key;
  return null;
}

function fallbackTemplate(key: string): Template {
  const g = buildFallback(key);
  const parts: TemplatePart[] = [];
  if (g.base) parts.push({ geometry: g.base, material: sharedMaterial, matrix: IDENTITY, tint: false });
  if (g.tint) parts.push({ geometry: g.tint, material: sharedMaterial, matrix: IDENTITY, tint: true });
  if (g.glow) parts.push({ geometry: g.glow, material: glowShared, matrix: IDENTITY, tint: false, glow: true });
  if (g.glowTint) parts.push({ geometry: g.glowTint, material: glowShared, matrix: IDENTITY, tint: true, glow: true });
  const box = new THREE.Box3();
  for (const p of parts) {
    p.geometry.computeBoundingBox();
    box.union(p.geometry.boundingBox!);
  }
  return { key, source: 'fallback', parts, size: box.getSize(new THREE.Vector3()) };
}

/** Synchronous: returns the best template available right now and kicks off the GLB load if there is one. */
export function getTemplate(key: string): Template {
  let t = templates.get(key);
  if (!t) {
    t = fallbackTemplate(key);
    templates.set(key, t);
  }
  if (t.source === 'fallback' && manifest && !requested.has(key)) {
    const mk = manifestKey(key);
    if (mk) {
      requested.add(key);
      void loadGlb(key, manifest.assets[mk]!, t.size);
    }
  }
  return t;
}

export function loadManifest(): Promise<void> {
  manifestPromise ??= (async () => {
    try {
      const res = await fetch(assetUrl('models/manifest.json'), { cache: 'no-cache' });
      if (!res.ok) throw new Error(String(res.status));
      const json = (await res.json()) as Manifest;
      if (json && typeof json === 'object' && json.assets && typeof json.assets === 'object') {
        manifest = json;
        const staffKeys = Object.keys(json.assets).filter((k) => /^staff/i.test(k)).sort();
        // Re-request everything already on screen now that we know which GLBs exist.
        for (const key of templates.keys()) getTemplate(key);
        useAssets.setState((s) => ({ manifestLoaded: true, staffKeys, version: s.version + 1 }));
        return;
      }
    } catch {
      /* no manifest: procedural diorama only */
    }
    useAssets.setState({ manifestLoaded: true });
  })();
  return manifestPromise;
}

/** Staff packs differ: the character template for a role is chosen from whatever staff_* keys exist. */
export function getStaffTemplate(index: number): Template | null {
  const keys = useAssets.getState().staffKeys;
  if (!keys.length || !manifest || !modelsEnabled) return null;
  const key = keys[index % keys.length]!;
  let t = templates.get(key);
  if (!t) {
    t = { key, source: 'fallback', parts: [], size: new THREE.Vector3(1, 2.5, 0.8) };
    templates.set(key, t);
  }
  if (t.source === 'fallback' && !requested.has(key)) {
    requested.add(key);
    void loadGlb(key, manifest.assets[key]!, t.size);
  }
  return t.source === 'glb' && t.rig ? t : null;
}

let loaderPromise: Promise<{ load: (url: string) => Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }> }> | null = null;

/** GLTFLoader + the meshopt decoder are only fetched when the first model is requested. */
function getLoader() {
  loaderPromise ??= (async () => {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('three/examples/jsm/libs/meshopt_decoder.module.js'),
    ]);
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    return { load: (url: string) => loader.loadAsync(url) };
  })();
  return loaderPromise;
}

async function loadGlb(key: string, entry: ManifestEntry, targetSize: THREE.Vector3): Promise<void> {
  try {
    const loader = await getLoader();
    const gltf = await loader.load(assetUrl(`models/${entry.file.replace(/^\/+/, '')}`));
    const scene = gltf.scene;
    scene.updateMatrixWorld(true);

    let skinned = false;
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned = true;
      if (m.isMesh) {
        m.castShadow = true;
        m.receiveShadow = true;
      }
    });

    // Normalise to the footprint of the procedural fallback so layouts hold whatever the pack's units are.
    const box = new THREE.Box3().setFromObject(scene);
    const size = box.getSize(new THREE.Vector3());
    const isCharacter = /^staff/i.test(key);
    const f = FIT[key];
    let yaw = ((entry.rotateY ?? 0) * Math.PI) / 180;
    if (!isCharacter && !f && entry.rotateY === undefined) {
      // Long axis of the model should match the long axis of the fallback (ours run along Z).
      const modelLongX = size.x > size.z * 1.6;
      const oursLongX = targetSize.x > targetSize.z * 1.6;
      const modelLongZ = size.z > size.x * 1.6;
      const oursLongZ = targetSize.z > targetSize.x * 1.6;
      if ((modelLongX && oursLongZ) || (modelLongZ && oursLongX)) yaw = Math.PI / 2;
    }
    const fit = isCharacter
      ? targetSize.y / Math.max(size.y, 1e-6)
      : f?.h ? f.h / Math.max(size.y, 1e-6)
      : f?.w ? f.w / Math.max(size.x, 1e-6)
      : f?.len ? f.len / Math.max(size.z, 1e-6)
      : Math.max(targetSize.x, targetSize.y, targetSize.z) / Math.max(size.x, size.y, size.z, 1e-6);
    const scale = fit * (entry.scale ?? 1);
    const center = box.getCenter(new THREE.Vector3());
    const norm = new THREE.Matrix4()
      .makeRotationY(yaw)
      .multiply(new THREE.Matrix4().makeScale(scale, scale, scale))
      .multiply(new THREE.Matrix4().makeTranslation(-center.x, -box.min.y, -center.z));

    const tpl: Template = { key, source: 'glb', parts: [], size: size.clone().multiplyScalar(scale) };
    if (skinned || (isCharacter && gltf.animations.length)) {
      const wrapper = new THREE.Group();
      scene.applyMatrix4(norm);
      wrapper.add(scene);
      tpl.rig = { scene: wrapper, clips: gltf.animations };
    } else {
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        // Multi-material meshes: one part per group would need split geometry; the first material is used.
        tpl.parts.push({
          geometry: m.geometry,
          material: mats[0]!,
          matrix: new THREE.Matrix4().multiplyMatrices(norm, m.matrixWorld),
          tint: !!entry.tintable,
        });
      });
      if (!tpl.parts.length) return;
    }
    templates.set(key, tpl);
    useAssets.setState((s) => ({ version: s.version + 1 }));
  } catch (err) {
    console.warn(`[agents-3d] ${key}: could not load ${entry.file}; keeping the procedural model.`, err);
  }
}

export function assetReport(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, t] of templates) out[k] = t.source;
  return out;
}

export { hasFallback };

/** Clip lookup by case-insensitive substring: packs name their animations differently. */
export function findClip(clips: THREE.AnimationClip[], kind: 'idle' | 'walk' | 'work'): THREE.AnimationClip | null {
  const words: Record<typeof kind, string[]> = {
    idle: ['idle', 'stand', 'breath', 'rest', 'wait'],
    walk: ['walk', 'run', 'jog', 'move', 'locomotion'],
    work: ['work', 'interact', 'typing', 'type', 'use', 'operate', 'lift', 'carry', 'pick', 'wave', 'talk', 'action'],
  };
  for (const w of words[kind]) {
    const c = clips.find((x) => x.name.toLowerCase().includes(w));
    if (c) return c;
  }
  if (kind === 'work') return findClip(clips, 'idle');
  if (kind === 'idle') return clips.find((c) => !/walk|run|jog/i.test(c.name)) ?? clips[0] ?? null;
  return null;
}
