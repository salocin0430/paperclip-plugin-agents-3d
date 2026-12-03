// Mutable, non-React state shared by scene components. Anything that changes every frame lives here
// (entity positions, label candidates, camera requests) so React never re-renders at frame rate.
import type * as THREE from 'three';
import type { CompanySim } from './sim';
import type { CompanyLayout } from './layout';

export interface LabelDef {
  id: string;
  kind: 'company' | 'zone' | 'station' | 'agent' | 'ticket' | 'node' | 'ask';
  x: number;
  y: number;
  z: number;
  html: string;
  /** Labels farther than this from the camera are dropped (LOD). 0 = always shown. */
  maxDist: number;
  onClick?: () => void;
  cls?: string;
}

export interface FlyRequest {
  target: [number, number, number];
  /** Camera distance from the target. */
  distance: number;
  /** Optional explicit viewing angles; otherwise the current ones are kept. */
  polar?: number;
  azimuth?: number;
  duration?: number;
  /** Jump instantly (used behind the level-change fade). */
  instant?: boolean;
}

export const rt = {
  sim: null as CompanySim | null,
  layout: null as CompanyLayout | null,
  staticLabels: [] as LabelDef[],
  routeLabels: [] as LabelDef[],
  /** Ground extent of the routes drawn for the selected ticket (camera framing). */
  routeBounds: null as { key: string; x0: number; x1: number; z0: number; z1: number } | null,
  fly: null as FlyRequest | null,
  /** performance.now() until which the scene renders at full rate. */
  activeUntil: 0,
  /** Entities that must always be labelled / haloed (selection, journey, family). */
  focusAgents: new Set<string>(),
  focusTickets: new Set<string>(),
  /** Ticket id → key, and agent ids, waiting on an answer from the owner (set by the operations layer when signed in). */
  waitingTickets: new Map<string, string | null>(),
  waitingAgents: new Set<string>(),
  invalidate: (() => {}) as () => void,
  camera: null as THREE.Camera | null,
  /** DOM layer the label pool writes into (one per mounted world). */
  labelHost: null as HTMLElement | null,
  stats: { frameMs: 0, cpuMs: 0, calls: 0, triangles: 0, fps: 0, geometries: 0, textures: 0, frames: 0 },
};

/** Ask for full-rate rendering for a little while (something is moving). */
export function wake(ms = 1200): void {
  const until = performance.now() + ms;
  if (until > rt.activeUntil) rt.activeUntil = until;
  rt.invalidate();
}

export function flyTo(req: FlyRequest): void {
  rt.fly = req;
  wake(2500);
}
