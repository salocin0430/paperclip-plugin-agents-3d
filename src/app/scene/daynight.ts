// Day / night cycle. One number (the hour of a fast day) drives sky, fog, the single shadow light (sun by
// day, moon by night), ambient light and how brightly every "glow" surface shines. Everything else in the
// scene just reads `sky` — a plain object updated once per rendered frame.
import * as THREE from 'three';
import { create } from 'zustand';
import { params, safeStorage } from '../util/env';

export type TimeMode = 'auto' | 'day' | 'dusk' | 'night';
export type TimeSpeed = 'slow' | 'normal' | 'fast' | 'paused';

interface TimeState {
  mode: TimeMode;
  speed: TimeSpeed;
  /** Seconds for a full day at normal speed. */
  cycle: number;
  /** Fewer particles, no drifting time: for people (and devices) that prefer calm. */
  reduced: boolean;
  setMode(m: TimeMode): void;
  setSpeed(s: TimeSpeed): void;
  setReduced(r: boolean): void;
}

const prefersReduced = (() => {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
})();
const urlMode = params.get('a3d-time');
const urlCycle = Number(params.get('a3d-cycle'));

export const useTime = create<TimeState>((set) => ({
  mode: urlMode === 'auto' || urlMode === 'day' || urlMode === 'dusk' || urlMode === 'night' ? urlMode : ((safeStorage.get('agents3d.time') as TimeMode | null) ?? 'auto'),
  speed: 'normal',
  cycle: Number.isFinite(urlCycle) && urlCycle >= 10 ? urlCycle : 180,
  reduced: (safeStorage.get('agents3d.reduced') ?? (prefersReduced ? '1' : '0')) === '1',
  setMode(mode) {
    safeStorage.set('agents3d.time', mode);
    set({ mode });
  },
  setSpeed: (speed) => set({ speed }),
  setReduced(reduced) {
    safeStorage.set('agents3d.reduced', reduced ? '1' : '0');
    set({ reduced });
  },
}));

/** Keyframes over the day (t: 0 dawn → 0.25 noon → 0.5 dusk → 0.75 midnight → 1 dawn). */
interface Key {
  t: number;
  top: string; horizon: string; fog: string;
  light: string; lightI: number;
  hemiSky: string; hemiGround: string; hemiI: number;
  night: number; // 0 day … 1 full night: drives glow, stars, aurora, fireflies
}
const KEYS: Key[] = [
  { t: 0.0, top: '#6f8fd0', horizon: '#ffc9a8', fog: '#f0d2c4', light: '#ffc79a', lightI: 1.2, hemiSky: '#cfd9f2', hemiGround: '#e9d8d0', hemiI: 0.95, night: 0.35 },
  { t: 0.08, top: '#6fb2ea', horizon: '#e9f4fb', fog: '#dcebf6', light: '#fff1d6', lightI: 2.0, hemiSky: '#eaf4ff', hemiGround: '#cfdcea', hemiI: 1.2, night: 0 },
  { t: 0.25, top: '#5aa6e8', horizon: '#e6f3fb', fog: '#dcebf6', light: '#fff6e6', lightI: 2.25, hemiSky: '#eef7ff', hemiGround: '#d3e0ee', hemiI: 1.25, night: 0 },
  { t: 0.42, top: '#5f9be0', horizon: '#f7e2c4', fog: '#ead9cb', light: '#ffe0b0', lightI: 2.0, hemiSky: '#e9eefb', hemiGround: '#e2d6cc', hemiI: 1.15, night: 0.05 },
  { t: 0.5, top: '#4b5fae', horizon: '#ff9f6b', fog: '#d99a86', light: '#ff9a5c', lightI: 1.45, hemiSky: '#b9a7d6', hemiGround: '#c98f86', hemiI: 0.85, night: 0.55 },
  { t: 0.57, top: '#1f2a66', horizon: '#6a4c8c', fog: '#3a3564', light: '#8aa6ff', lightI: 0.55, hemiSky: '#55629e', hemiGround: '#3c3a66', hemiI: 0.62, night: 0.92 },
  { t: 0.66, top: '#0d1640', horizon: '#243a74', fog: '#182452', light: '#a9c0ff', lightI: 0.8, hemiSky: '#6f86cc', hemiGround: '#3a4680', hemiI: 0.92, night: 1 },
  { t: 0.88, top: '#0d1640', horizon: '#243a74', fog: '#182452', light: '#a9c0ff', lightI: 0.8, hemiSky: '#6f86cc', hemiGround: '#3a4680', hemiI: 0.92, night: 1 },
  { t: 0.95, top: '#2a3a80', horizon: '#8a6a9c', fog: '#5a5282', light: '#b9b6ff', lightI: 0.7, hemiSky: '#7f88c2', hemiGround: '#5a5484', hemiI: 0.75, night: 0.8 },
  { t: 1.0, top: '#6f8fd0', horizon: '#ffc9a8', fog: '#f0d2c4', light: '#ffc79a', lightI: 1.2, hemiSky: '#cfd9f2', hemiGround: '#e9d8d0', hemiI: 0.95, night: 0.35 },
];
const FIXED: Record<Exclude<TimeMode, 'auto'>, number> = { day: 0.25, dusk: 0.5, night: 0.75 };
const SPEED: Record<TimeSpeed, number> = { slow: 0.4, normal: 1, fast: 3, paused: 0 };

/** Live values, read by sky, lights, particles and glow materials. */
export const sky = {
  t: 0.2,
  night: 0,
  top: new THREE.Color(),
  horizon: new THREE.Color(),
  fog: new THREE.Color(),
  light: new THREE.Color(),
  lightI: 2,
  hemiSky: new THREE.Color(),
  hemiGround: new THREE.Color(),
  hemiI: 1,
  /** Unit vector towards the shadow-casting light (sun by day, moon by night). */
  lightDir: new THREE.Vector3(-0.5, 0.8, 0.4),
  /** Direction of the sun and moon discs in the sky. */
  sunDir: new THREE.Vector3(),
  moonDir: new THREE.Vector3(),
  /** Multiplier of the shared glow material (windows, lanterns, lights). */
  glow: 1,
};

const _a = new THREE.Color();
const _b = new THREE.Color();
const mix = (out: THREE.Color, a: string, b: string, k: number) => out.copy(_a.set(a)).lerp(_b.set(b), k);

function sample(t: number): void {
  let i = 0;
  while (i < KEYS.length - 2 && KEYS[i + 1]!.t <= t) i++;
  const a = KEYS[i]!, b = KEYS[i + 1]!;
  const k = Math.min(1, Math.max(0, (t - a.t) / Math.max(1e-6, b.t - a.t)));
  const e = k * k * (3 - 2 * k);
  mix(sky.top, a.top, b.top, e);
  mix(sky.horizon, a.horizon, b.horizon, e);
  mix(sky.fog, a.fog, b.fog, e);
  mix(sky.light, a.light, b.light, e);
  mix(sky.hemiSky, a.hemiSky, b.hemiSky, e);
  mix(sky.hemiGround, a.hemiGround, b.hemiGround, e);
  sky.lightI = a.lightI + (b.lightI - a.lightI) * e;
  sky.hemiI = a.hemiI + (b.hemiI - a.hemiI) * e;
  sky.night = a.night + (b.night - a.night) * e;
  // Sun: rises in the east at t=0, overhead-ish at 0.25, sets at 0.5. Moon is opposite.
  const ang = t * Math.PI * 2;
  sky.sunDir.set(-Math.cos(ang) * 0.85, Math.sin(ang), 0.42).normalize();
  sky.moonDir.set(Math.cos(ang) * 0.7, -Math.sin(ang), 0.5).normalize();
  // The single shadow light follows whichever is up, never grazing the horizon (long shadows flicker).
  const src = sky.sunDir.y > -0.05 && t < 0.56 || t > 0.97 ? sky.sunDir : sky.moonDir;
  sky.lightDir.set(src.x, Math.max(0.32, src.y), src.z).normalize();
  sky.glow = 0.95 + sky.night * 1.55;
}

let initialised = false;

/** Advance the clock. Returns true while the sky is still changing (so the caller keeps rendering). */
export function tickTime(dt: number): boolean {
  const st = useTime.getState();
  const before = sky.t;
  if (!initialised) {
    initialised = true;
    sky.t = st.mode === 'auto' ? 0.2 : FIXED[st.mode];
  } else if (st.mode === 'auto') {
    const speed = st.reduced ? 0 : SPEED[st.speed];
    sky.t = (sky.t + (dt / st.cycle) * speed) % 1;
  } else {
    // Glide to the chosen moment along the shorter way round the clock.
    let d = FIXED[st.mode] - sky.t;
    if (d > 0.5) d -= 1;
    if (d < -0.5) d += 1;
    sky.t = (sky.t + d * Math.min(1, dt * 1.6) + 1) % 1;
    if (Math.abs(d) < 0.0005) sky.t = FIXED[st.mode];
  }
  sample(sky.t);
  return Math.abs(sky.t - before) > 1e-6;
}

