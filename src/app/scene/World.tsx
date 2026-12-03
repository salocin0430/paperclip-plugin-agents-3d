import { Canvas, addAfterEffect, addEffect, useFrame, useThree } from '@react-three/fiber';
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls as OrbitControlsImpl } from 'three/examples/jsm/controls/OrbitControls.js';
import { t as tr } from '../i18n';
import { useStore } from '../state/store';
import { flags, isMobile } from '../util/env';
import { useTime } from './daynight';
import { DayNight, Sky, Snowfall } from './forest';
import { loadManifest } from './assets';
import { easeInOut } from './geo';
import { Labels } from './Labels';
import Valley, { valleyHalf } from './Valley';
import { flyTo, rt, wake } from './runtime';

const CompanyScene = lazy(() => import('./Company'));
const Effects = lazy(() => import('./Effects'));

const FOV = 34;
const TAN = Math.tan((FOV / 2) * (Math.PI / 180));
const HOME_POLAR = 0.92;
/** Size of the plugin's own frame (not the window): the page is embedded in Paperclip's layout. */
const frame = { w: 1280, h: 800 };
/** Tall frames look more head-on so a stacked layout stays inside the frame. */
const homeAzimuth = (): number => (frame.w < frame.h * 0.8 ? 0.28 : 0.5);

/** Distance from which a footprint of the given half extents fills the view at the home angles. */
function homeDistance(half: { x: number; z: number }, aspect: number, overview: boolean): number {
  const wide = half.x / (TAN * aspect);
  const deep = (half.z * 0.8) / TAN;
  // On portrait screens fitting the full width would shrink everything to dots: frame ~60 % and let the user pan.
  if (aspect < 1) return overview ? Math.max(deep * 1.0, wide * 0.72) : Math.max(deep * 0.85, wide * 0.4);
  return Math.max(wide, deep) * 0.9;
}

/** How much farther a "close-up" must be on narrow screens to keep the same horizontal coverage. */
function narrow(aspect: number): number {
  return aspect >= 1.3 ? 1 : Math.min(2.1, 1.3 / aspect) ** 0.8;
}

/** Drives rendering on demand: full rate while something moves, a slow ambient pulse otherwise, nothing when hidden. */
function Pulse() {
  const invalidate = useThree((s) => s.invalidate);
  const gl = useThree((s) => s.gl);
  const quality = useStore((s) => s.quality);
  const reduced = useTime((t) => t.reduced);
  useEffect(() => {
    rt.invalidate = () => invalidate();
    let raf = 0;
    let last = 0;
    let lastFrame = performance.now();
    let t0 = 0;
    // Snow and the passing day mean something always moves a little: cap that ambient motion
    // (30 fps high, 20 low, 8 with reduced animations) and render at full rate only on real activity.
    const ambientInterval = reduced ? 1000 / 8 : quality === 'high' ? 1000 / 30 : 1000 / 20;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      if (flags.perf || now < rt.activeUntil || now - last >= ambientInterval - 2) {
        last = now;
        invalidate();
      }
    };
    raf = requestAnimationFrame(loop);
    gl.info.autoReset = false;
    const before = addEffect(() => {
      t0 = performance.now();
      gl.info.reset();
    });
    const after = addAfterEffect(() => {
      const now = performance.now();
      const s = rt.stats;
      s.cpuMs += (now - t0 - s.cpuMs) * 0.1;
      s.frameMs += (now - lastFrame - s.frameMs) * 0.1;
      lastFrame = now;
      s.fps = 1000 / Math.max(1, s.frameMs);
      s.frames++;
      s.calls = gl.info.render.calls;
      s.triangles = gl.info.render.triangles;
      s.geometries = gl.info.memory.geometries;
      s.textures = gl.info.memory.textures;
    });
    const onVisible = () => {
      if (!document.hidden) wake(500);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelAnimationFrame(raf);
      before();
      after();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [invalidate, gl, quality, reduced]);
  return null;
}

interface Tween {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  t: number;
  dur: number;
}

interface ControlOpts {
  maxDistance: number;
  onStart: () => void;
  onChange: () => void;
}

/** three's OrbitControls wired into the render loop (replaces drei's wrapper: one less dependency). */
function useOrbitControls(opts: ControlOpts): React.RefObject<OrbitControlsImpl | null> {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const ref = useRef<OrbitControlsImpl | null>(null);
  const cb = useRef(opts);
  cb.current = opts;
  useEffect(() => {
    const c = new OrbitControlsImpl(camera, gl.domElement);
    c.enableDamping = true;
    c.dampingFactor = 0.09;
    c.minPolarAngle = 0.25;
    c.maxPolarAngle = 1.3;
    c.minDistance = 14;
    c.zoomToCursor = true;
    c.screenSpacePanning = false;
    c.rotateSpeed = 0.6;
    c.zoomSpeed = 0.9;
    c.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    const start = () => cb.current.onStart();
    const change = () => {
      cb.current.onChange();
      invalidate();
    };
    c.addEventListener('start', start);
    c.addEventListener('change', change);
    ref.current = c;
    return () => {
      c.removeEventListener('start', start);
      c.removeEventListener('change', change);
      c.dispose();
      ref.current = null;
    };
  }, [camera, gl, invalidate]);
  useEffect(() => {
    if (ref.current) ref.current.maxDistance = opts.maxDistance;
  }, [opts.maxDistance]);
  useFrame(() => {
    ref.current?.update();
  }, -2);
  return ref;
}

function CameraRig({ half, panel, tight, overview }: { half: { x: number; z: number }; panel: 'none' | 'side' | 'sheet'; tight: number; overview: boolean }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const scene = useThree((s) => s.scene);
  const tween = useRef<Tween | null>(null);
  const aspect = size.width / Math.max(1, size.height);
  const home = homeDistance(half, aspect, overview) * tight;
  const controls = useOrbitControls({
    maxDistance: home * 1.5,
    onStart: () => {
      tween.current = null;
      wake(2000);
    },
    onChange: () => {
      // Keep the pivot on the island.
      const c = controls.current;
      if (c) {
        c.target.x = Math.min(half.x, Math.max(-half.x, c.target.x));
        c.target.z = Math.min(half.z, Math.max(-half.z, c.target.z));
        c.target.y = 0;
      }
      wake(400);
    },
  });

  useLayoutEffect(() => {
    rt.camera = camera;
  }, [camera]);

  // Keep the subject clear of the side panel / bottom sheet by shifting the projection, not the scene.
  useLayoutEffect(() => {
    if (panel === 'side') camera.setViewOffset(size.width, size.height, Math.min(190, size.width * 0.16), 0, size.width, size.height);
    else if (panel === 'sheet') camera.setViewOffset(size.width, size.height, 0, size.height * 0.2, size.width, size.height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    wake(300);
  }, [camera, panel, size.width, size.height]);

  useLayoutEffect(() => {
    scene.fog = new THREE.Fog('#dcebf6', home * 1.35, home * 5.2);
    camera.far = Math.max(6000, home * 9);
    camera.near = Math.max(1.5, home / 300);
    camera.updateProjectionMatrix();
  }, [scene, camera, home]);

  useFrame((_, delta) => {
    const c = controls.current;
    if (!c) return;
    const req = rt.fly;
    if (req) {
      rt.fly = null;
      const offset = camera.position.clone().sub(c.target);
      const sph = new THREE.Spherical().setFromVector3(offset);
      sph.radius = req.distance < 0 ? home : req.distance * narrow(aspect);
      sph.radius = Math.min(sph.radius, home * 1.5);
      if (req.polar !== undefined) sph.phi = req.polar;
      if (req.azimuth !== undefined) sph.theta = req.azimuth;
      sph.phi = Math.min(1.3, Math.max(0.3, sph.phi));
      const toTarget = new THREE.Vector3(...req.target);
      const toPos = new THREE.Vector3().setFromSpherical(sph).add(toTarget);
      if (req.instant) {
        c.target.copy(toTarget);
        camera.position.copy(toPos);
        c.update();
        tween.current = null;
      } else {
        tween.current = { fromPos: camera.position.clone(), toPos, fromTarget: c.target.clone(), toTarget, t: 0, dur: req.duration ?? 1.15 };
      }
    }
    const tw = tween.current;
    if (tw) {
      tw.t = Math.min(1, tw.t + Math.min(delta, 0.3) / tw.dur);
      const k = easeInOut(tw.t);
      c.target.lerpVectors(tw.fromTarget, tw.toTarget, k);
      camera.position.lerpVectors(tw.fromPos, tw.toPos, k);
      c.update();
      rt.activeUntil = Math.max(rt.activeUntil, performance.now() + 300);
      if (tw.t >= 1) tween.current = null;
    }
  }, -3);

  return null;
}

/** Moves the camera when the selection changes. */
function Director({ ready }: { ready: number }) {
  const projectId = useStore((s) => s.projectId);
  const ticketKey = useStore((s) => s.ticketKey);
  const agentId = useStore((s) => s.agentId);
  const journeyKey = useStore((s) => s.journey?.ticket.key ?? null);
  useEffect(() => {
    const sim = rt.sim;
    const layout = rt.layout;
    if (!sim || !layout) return;
    if (ticketKey) {
      const e = sim.ticketByKey(ticketKey);
      const b = rt.routeBounds && rt.routeBounds.key === ticketKey ? rt.routeBounds : null;
      if (b && e) {
        // Frame the whole route (ticket, family stops, stations visited), not just the ticket.
        const x0 = Math.min(b.x0, e.tx), x1 = Math.max(b.x1, e.tx), z0 = Math.min(b.z0, e.tz), z1 = Math.max(b.z1, e.tz);
        const span = Math.max(x1 - x0, (z1 - z0) * 1.25);
        flyTo({ target: [(x0 + x1) / 2, 0, (z0 + z1) / 2], distance: Math.max(58, span * 1.55) });
      } else if (e) flyTo({ target: [e.tx, 0, e.tz], distance: 58 });
      else {
        // Closed long ago: not in the scene. Look at the station it ended in.
        const j = useStore.getState().journey;
        if (j && j.ticket.key === ticketKey) {
          const zone = layout.zoneById.get(j.ticket.projectId ?? '') ?? layout.zoneById.get('__general') ?? layout.zones[0]!;
          const a = zone.anchors[j.ticket.stage === 'cancelled' ? 'done' : j.ticket.stage];
          flyTo({ target: [a.x, 0, a.z], distance: 70 });
        }
      }
    } else if (agentId) {
      const a = sim.agents.get(agentId);
      if (a) flyTo({ target: [a.tx, 0, a.tz], distance: 44 });
    } else if (projectId) {
      const zone = layout.zoneById.get(projectId);
      if (zone) flyTo({ target: [zone.cx, 0, zone.cz + 2], distance: 94 });
    }
  }, [projectId, ticketKey, agentId, journeyKey, ready]);
  return null;
}

export default function World() {
  const companies = useStore((s) => s.companies);
  const companyId = useStore((s) => s.companyId);
  const data = useStore((s) => s.data);
  const quality = useStore((s) => s.quality);
  const reducedMotion = useTime((t) => t.reduced);
  const hasSelection = useStore((s) => !!(s.ticketKey || s.agentId || s.projectId));
  const hasPanel = hasSelection;
  const root = useRef<HTMLDivElement>(null);
  const labelLayer = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [veil, setVeil] = useState(false);
  const [half, setHalf] = useState<{ x: number; z: number } | null>(null);
  const [ready, setReady] = useState(0);
  const [portrait, setPortrait] = useState(false);

  useEffect(() => {
    void loadManifest();
    rt.labelHost = labelLayer.current;
    const el = root.current;
    const onResize = () => {
      if (!el) return;
      frame.w = el.clientWidth || frame.w;
      frame.h = el.clientHeight || frame.h;
      setPortrait(frame.w < 760);
      setTall(frame.w < frame.h * 0.8);
    };
    onResize();
    const ro = typeof ResizeObserver !== 'undefined' && el ? new ResizeObserver(onResize) : null;
    if (ro && el) ro.observe(el);
    return () => {
      ro?.disconnect();
      if (rt.labelHost === labelLayer.current) rt.labelHost = null;
    };
  }, []);

  const [tall, setTall] = useState(false);
  const fieldHalf = useMemo(() => valleyHalf(companies, tall), [companies.map((c) => c.id + Math.round(c.agentCount / 8)).join(), tall]);

  // The valley grows with the number of companies: re-frame it when that changes.
  useEffect(() => {
    if (shown === null) flyTo({ target: [0, 0, 12], distance: -1, polar: HOME_POLAR, azimuth: homeAzimuth(), instant: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldHalf.x, fieldHalf.z]);

  // Level change: short fly-in towards the complex, veil, swap scene, establish the new view.
  useEffect(() => {
    if (companyId === shown) return;
    setVeil(true);
    const t = setTimeout(() => {
      setShown(companyId);
      if (!companyId) {
        setHalf(null);
        flyTo({ target: [0, 0, 12], distance: -1, polar: HOME_POLAR, azimuth: homeAzimuth(), instant: true });
        setVeil(false);
      }
    }, shown === null && !companies.length ? 0 : 380);
    return () => clearTimeout(t);
  }, [companyId, shown, companies.length]);

  const onCompanyReady = useCallback((h: { x: number; z: number }) => {
    setHalf(h);
    setReady((r) => r + 1);
    // Establishing shot of the company, then the veil lifts.
    flyTo({ target: [0, 0, 8], distance: -1, polar: HOME_POLAR, azimuth: homeAzimuth(), instant: true });
    setTimeout(() => setVeil(false), 80);
  }, []);

  const inCompany = shown !== null;
  const curHalf = inCompany && half ? half : fieldHalf;
  const radius = Math.hypot(curHalf.x, curHalf.z);
  const dpr: [number, number] = [1, quality === 'low' ? (isMobile ? 1.25 : 1.5) : isMobile ? 1.5 : 2];
  const panel = !hasPanel || !inCompany ? 'none' : portrait ? 'sheet' : 'side';
  const fx = quality === 'high';

  return (
    <div className="world" ref={root}>
      <Canvas
        frameloop="demand"
        shadows="percentage"
        dpr={dpr}
        flat
        gl={{ antialias: !fx, powerPreference: 'high-performance', stencil: false, alpha: false }}
        camera={{ fov: FOV, near: 1, far: 4000, position: [120, 150, 190] }}
        onCreated={({ gl }) => {
          gl.setClearColor('#dcebf6');
          flyTo({ target: [0, 0, 12], distance: -1, polar: HOME_POLAR, azimuth: homeAzimuth(), instant: true });
        }}
        onPointerMissed={() => undefined}
      >
        <Pulse />
        <Sky />
        <DayNight radius={radius} shadowSize={quality === 'high' ? 2048 : 1024} />
        <Snowfall count={reducedMotion ? 220 : quality === 'high' ? (isMobile ? 1100 : 1800) : 600} />
        <CameraRig half={curHalf} panel={panel} tight={inCompany ? 0.98 : 0.92} overview={!inCompany} />
        {!inCompany && companies.length > 0 && <Valley companies={companies} portrait={tall} />}
        {inCompany && data && data.company.id === shown && (
          <Suspense fallback={null}>
            <CompanyScene data={data} onReady={onCompanyReady} />
          </Suspense>
        )}
        <Director ready={ready} />
        <Labels />
        {fx && (
          <Suspense fallback={null}>
            <Effects />
          </Suspense>
        )}
      </Canvas>
      <div className="labels" ref={labelLayer} />
      <div className={`veil${veil || (inCompany && !data) ? ' on' : ''}`}>{inCompany && !data ? <span>{tr('world.entering')}</span> : null}</div>
    </div>
  );
}
