// Atmosphere of the enchanted forest: snowy ground, the sky (gradient, stars, aurora, sun and moon in one
// shader), falling snow, fireflies, chimney smoke, pools of light on the snow, the day/night driver and
// the sleigh that flies by when work is delivered. Every particle system is a single draw call animated
// in its vertex shader — no per-particle work on the CPU.
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { glowShared } from './geo';
import { sky, tickTime, useTime } from './daynight';
import type { LightPool } from './layout';
import { P } from './palette';
import { PropBatch, noRaycast } from './parts';
import { rt } from './runtime';
import { groundMaterial } from './textures';

/* ───────────────────────────── ground ───────────────────────────── */

export function SnowGround({ radius }: { radius: number }) {
  const geometry = useMemo(() => {
    const g = new THREE.CircleGeometry(Math.max(520, radius * 4.2), 40).rotateX(-Math.PI / 2);
    const uv = g.getAttribute('uv') as THREE.BufferAttribute;
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / 42, pos.getZ(i) / 42);
    return g;
  }, [radius]);
  useLayoutEffect(() => () => geometry.dispose(), [geometry]);
  return <mesh geometry={geometry} material={groundMaterial('snow')} receiveShadow raycast={noRaycast} />;
}

/* ───────────────────────────── sky ───────────────────────────── */

const skyMaterial = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  depthWrite: false,
  fog: false,
  uniforms: {
    top: { value: new THREE.Color() },
    horizon: { value: new THREE.Color() },
    night: { value: 0 },
    time: { value: 0 },
    sunDir: { value: new THREE.Vector3(0, 1, 0) },
    moonDir: { value: new THREE.Vector3(0, -1, 0) },
  },
  vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `
    uniform vec3 top; uniform vec3 horizon; uniform float night; uniform float time; uniform vec3 sunDir; uniform vec3 moonDir;
    varying vec3 vDir;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    void main(){
      vec3 d = normalize(vDir);
      float h = clamp(d.y * 1.9 + 0.06, 0.0, 1.0);
      vec3 col = mix(horizon, top, pow(h, 0.65));
      // stars: a jittered grid on the dome, twinkling
      vec2 uv = vec2(atan(d.z, d.x) * 44.0, d.y * 70.0);
      vec2 cell = floor(uv); vec2 f = fract(uv) - 0.5;
      float rnd = hash(cell);
      vec2 off = vec2(hash(cell + 3.1), hash(cell + 7.7)) - 0.5;
      float star = step(0.9, rnd) * smoothstep(0.11, 0.0, length(f - off * 0.6));
      star *= 0.55 + 0.45 * sin(time * (1.5 + rnd * 3.0) + rnd * 40.0);
      col += vec3(1.0, 0.96, 0.88) * star * night * smoothstep(0.02, 0.25, d.y) * 1.5;
      // aurora: slow curtains high in the north
      float band = sin(d.x * 5.0 + time * 0.12 + sin(d.z * 3.0 + time * 0.07) * 1.6);
      float curtain = smoothstep(0.25, 1.0, band) * smoothstep(0.1, 0.34, d.y) * smoothstep(0.85, 0.42, d.y) * smoothstep(0.2, -0.5, d.z);
      float rays = 0.6 + 0.4 * sin(atan(d.z, d.x) * 90.0 + time * 0.5);
      col += mix(vec3(0.15, 0.95, 0.6), vec3(0.55, 0.4, 1.0), smoothstep(0.2, 0.7, d.y)) * curtain * rays * night * 0.7;
      // sun and moon
      float sd = dot(d, normalize(sunDir));
      col += vec3(1.0, 0.86, 0.6) * (smoothstep(0.9985, 0.9993, sd) * 2.2 + pow(max(sd, 0.0), 60.0) * 0.5) * (1.0 - night * 0.9);
      float md = dot(d, normalize(moonDir));
      col += vec3(0.86, 0.92, 1.0) * (smoothstep(0.9987, 0.9992, md) * 2.6 + pow(max(md, 0.0), 220.0) * 0.6) * night;
      gl_FragColor = vec4(col, 1.0);
      #include <colorspace_fragment>
    }`,
});

export function Sky() {
  return (
    <mesh material={skyMaterial} raycast={noRaycast} frustumCulled={false} renderOrder={-10}>
      <sphereGeometry args={[2600, 24, 14]} />
    </mesh>
  );
}

/* ───────────────────────────── particles ───────────────────────────── */

const SOFT_POINT = 'float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.08, d);';

const snowMaterial = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  fog: false,
  uniforms: { time: { value: 0 }, center: { value: new THREE.Vector3() }, box: { value: new THREE.Vector3(80, 50, 80) }, size: { value: 1 }, color: { value: new THREE.Color('#ffffff') } },
  vertexShader: `
    uniform float time; uniform vec3 center; uniform vec3 box; uniform float size;
    attribute float seed; varying float vA;
    void main(){
      vec3 p = position * box;
      p.y = mod(p.y - time * (3.0 + seed * 3.5) + box.y, box.y * 2.0);
      p.x += sin(time * 0.5 + seed * 30.0) * 1.6;
      p.z += cos(time * 0.4 + seed * 17.0) * 1.6;
      p.xz = mod(p.xz - center.xz + box.xz, box.xz * 2.0) - box.xz + center.xz;
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = size * (0.6 + seed * 0.9) * 150.0 / max(1.0, -mv.z);
      vA = smoothstep(0.0, 3.0, p.y) * (0.55 + seed * 0.45);
    }`,
  fragmentShader: `uniform vec3 color; varying float vA; void main(){ ${SOFT_POINT} gl_FragColor = vec4(color, a * vA); }`,
});

function seeded(count: number, fill: (i: number, r: () => number) => [number, number, number]): THREE.BufferGeometry {
  let s = 1234567;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pos.set(fill(i, r), i * 3);
    seed[i] = r();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  return g;
}

/** Falling snow, wrapped around wherever the camera is looking. One draw call, animated on the GPU. */
export function Snowfall({ count }: { count: number }) {
  const geometry = useMemo(() => seeded(count, (_i, r) => [r() * 2 - 1, r(), r() * 2 - 1]), [count]);
  useLayoutEffect(() => () => geometry.dispose(), [geometry]);
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3 } | null;
  const camera = useThree((s) => s.camera);
  useFrame((state) => {
    const u = snowMaterial.uniforms;
    u.time!.value = state.clock.elapsedTime;
    const target = controls?.target ?? camera.position;
    (u.center!.value as THREE.Vector3).copy(target);
    const dist = camera.position.distanceTo(target);
    const r = Math.min(170, Math.max(45, dist * 0.75));
    (u.box!.value as THREE.Vector3).set(r, Math.min(70, 26 + dist * 0.22), r);
    u.size!.value = 0.7 + Math.min(2.2, dist / 110);
    (u.color!.value as THREE.Color).set('#ffffff').lerp(sky.hemiSky, sky.night * 0.45);
  });
  if (!count) return null;
  return <points geometry={geometry} material={snowMaterial} frustumCulled={false} raycast={noRaycast} renderOrder={8} />;
}

const fireflyMaterial = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  fog: false,
  uniforms: { time: { value: 0 }, night: { value: 0 }, span: { value: new THREE.Vector2(100, 100) } },
  vertexShader: `
    uniform float time; uniform vec2 span; attribute float seed; varying float vA; varying float vS;
    void main(){
      vec3 p = vec3(position.x * span.x, 0.6 + position.y * 4.5, position.z * span.y);
      p.x += sin(time * (0.2 + seed * 0.3) + seed * 50.0) * 4.0;
      p.z += cos(time * (0.17 + seed * 0.25) + seed * 31.0) * 4.0;
      p.y += sin(time * (0.5 + seed) + seed * 12.0) * 0.8;
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = (1.3 + seed) * 260.0 / max(1.0, -mv.z);
      vA = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(time * (0.8 + seed * 1.7) + seed * 80.0), 2.0);
      vS = seed;
    }`,
  fragmentShader: `uniform float night; varying float vA; varying float vS; void main(){ ${SOFT_POINT} vec3 c = mix(vec3(1.0, 0.86, 0.45), vec3(0.6, 1.0, 0.75), step(0.6, vS)); gl_FragColor = vec4(c * 1.6, a * a * vA * night); }`,
});

/** Fireflies / fairy lights drifting low over the snow; they only show at night. */
export function Fireflies({ count, half }: { count: number; half: { x: number; z: number } }) {
  const geometry = useMemo(() => seeded(count, (_i, r) => [r() * 2 - 1, r(), r() * 2 - 1]), [count]);
  useLayoutEffect(() => () => geometry.dispose(), [geometry]);
  useFrame((state) => {
    fireflyMaterial.uniforms.time!.value = state.clock.elapsedTime;
    fireflyMaterial.uniforms.night!.value = sky.night;
    (fireflyMaterial.uniforms.span!.value as THREE.Vector2).set(half.x + 20, half.z + 20);
  });
  if (!count) return null;
  return <points geometry={geometry} material={fireflyMaterial} frustumCulled={false} raycast={noRaycast} renderOrder={9} />;
}

const smokeMaterial = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  fog: false,
  uniforms: { time: { value: 0 }, color: { value: new THREE.Color('#e8eef5') } },
  vertexShader: `
    uniform float time; attribute float seed; varying float vA;
    void main(){
      float k = fract(time * 0.16 + seed);
      vec3 p = position + vec3(sin(seed * 40.0 + k * 3.0) * k * 1.8 + k * 2.2, k * 8.0, cos(seed * 23.0) * k * 1.2);
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = (1.2 + k * 3.4) * 300.0 / max(1.0, -mv.z);
      vA = smoothstep(0.0, 0.12, k) * (1.0 - k) * 0.42;
    }`,
  fragmentShader: `uniform vec3 color; varying float vA; void main(){ ${SOFT_POINT} gl_FragColor = vec4(color, a * vA); }`,
});

/** Smoke curling out of every chimney. */
export function ChimneySmoke({ chimneys }: { chimneys: Array<[number, number, number]> }) {
  const geometry = useMemo(() => {
    const per = 5;
    const pos = new Float32Array(chimneys.length * per * 3);
    const seed = new Float32Array(chimneys.length * per);
    chimneys.forEach((c, i) => {
      for (let k = 0; k < per; k++) {
        pos.set(c, (i * per + k) * 3);
        seed[i * per + k] = (k + ((i * 0.37) % 1)) / per;
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    return g;
  }, [chimneys]);
  useLayoutEffect(() => () => geometry.dispose(), [geometry]);
  useFrame((state) => {
    smokeMaterial.uniforms.time!.value = state.clock.elapsedTime;
    (smokeMaterial.uniforms.color!.value as THREE.Color).set('#eef2f7').lerp(sky.fog, 0.45);
  });
  if (!chimneys.length) return null;
  return <points geometry={geometry} material={smokeMaterial} frustumCulled={false} raycast={noRaycast} renderOrder={7} />;
}

/* ───────────────────────────── light on the snow ───────────────────────────── */

const poolTexture = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.5)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
const poolMaterial = new THREE.MeshBasicMaterial({ map: poolTexture, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, opacity: 0, polygonOffset: true, polygonOffsetFactor: -4 });
const poolGeometry = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);

/**
 * Warm light spilling from windows, lanterns and the campfire onto the snow. These are painted glows
 * (additive discs, one draw call), not lights: hundreds of them cost nothing.
 */
export function LightPools({ pools }: { pools: LightPool[] }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    pools.forEach((p, i) => {
      m.makeScale(p.r, 1, p.r).setPosition(p.x, 0.1 + (i % 7) * 0.004, p.z);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, c.set(p.color));
    });
    mesh.count = pools.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [pools]);
  if (!pools.length) return null;
  return <instancedMesh key={pools.length} ref={ref} args={[poolGeometry, poolMaterial, pools.length]} frustumCulled={false} raycast={noRaycast} renderOrder={3} />;
}

/**
 * The only real lights besides sun/moon: a small pool of point lights (no shadows) that hop to the warm
 * spots nearest to where the camera is looking, so objects there are actually lit at night.
 */
export function NearLights({ pools, count }: { pools: LightPool[]; count: number }) {
  const refs = useRef<Array<THREE.PointLight | null>>([]);
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3 } | null;
  const tick = useRef(0);
  const warm = useMemo(() => pools.filter((p) => p.r >= 5.5 && (p.color === P.warm || p.color === P.warmDeep || p.color === P.fire || p.color === P.gold)), [pools]);
  useFrame((state) => {
    const on = sky.night > 0.15;
    if (++tick.current % 20 === 1 && controls) {
      const t = controls.target;
      const near = [...warm].sort((a, b) => Math.hypot(a.x - t.x, a.z - t.z) - Math.hypot(b.x - t.x, b.z - t.z)).slice(0, count);
      refs.current.forEach((l, i) => {
        const p = near[i];
        if (!l) return;
        l.visible = on && !!p;
        if (p) {
          l.position.set(p.x, 6.5, p.z);
          l.color.set(p.color);
          l.userData.base = Math.min(2.2, p.r / 7);
        }
      });
    }
    const flicker = 1 + Math.sin(state.clock.elapsedTime * 9) * 0.04;
    for (const l of refs.current) if (l) l.intensity = Math.min(1.6, l.userData.base ?? 1) * sky.night * 34 * flicker;
  });
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <pointLight key={i} ref={(l) => { refs.current[i] = l; }} distance={52} decay={1.45} visible={false} />
      ))}
    </>
  );
}

/* ───────────────────────────── day / night driver ───────────────────────────── */

/** Advances the clock and pushes its values into lights, fog, sky and every glowing surface. */
export function DayNight({ radius, shadowSize }: { radius: number; shadowSize: number }) {
  const light = useRef<THREE.DirectionalLight>(null);
  const hemi = useRef<THREE.HemisphereLight>(null);
  const scene = useThree((s) => s.scene);
  const gl = useThree((s) => s.gl);
  const mode = useTime((s) => s.mode);

  useLayoutEffect(() => {
    const l = light.current;
    if (!l) return;
    const r = radius * 0.9;
    const cam = l.shadow.camera;
    cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r;
    cam.near = 1; cam.far = radius * 5;
    cam.updateProjectionMatrix();
    l.shadow.mapSize.set(shadowSize, shadowSize);
    l.shadow.map?.dispose();
    l.shadow.map = null;
    l.shadow.bias = -0.0005;
    l.shadow.normalBias = 0.3;
    l.shadow.radius = 3;
  }, [radius, shadowSize]);

  useEffect(() => {
    rt.invalidate();
  }, [mode]);

  useFrame((state, delta) => {
    tickTime(Math.min(delta, 0.1));
    const l = light.current;
    if (l) {
      l.color.copy(sky.light);
      l.intensity = sky.lightI;
      l.position.copy(sky.lightDir).multiplyScalar(radius * 1.9);
    }
    const h = hemi.current;
    if (h) {
      h.color.copy(sky.hemiSky);
      h.groundColor.copy(sky.hemiGround);
      h.intensity = sky.hemiI;
    }
    if (scene.fog) (scene.fog as THREE.Fog).color.copy(sky.fog);
    gl.setClearColor(sky.fog);
    const u = skyMaterial.uniforms;
    (u.top!.value as THREE.Color).copy(sky.top);
    (u.horizon!.value as THREE.Color).copy(sky.horizon);
    u.night!.value = sky.night;
    u.time!.value = state.clock.elapsedTime;
    (u.sunDir!.value as THREE.Vector3).copy(sky.sunDir);
    (u.moonDir!.value as THREE.Vector3).copy(sky.moonDir);
    // Windows, lanterns and fairy lights: modest by day, over-bright (bloom) at night, with a soft twinkle.
    glowShared.color.setScalar(sky.glow * (1 + Math.sin(state.clock.elapsedTime * 2.3) * 0.03 * sky.night));
    poolMaterial.opacity = Math.max(0, sky.night - 0.08) * 0.62;
  }, -4);

  return (
    <>
      <hemisphereLight ref={hemi} args={['#eaf4ff', '#cfdcea', 1.2]} />
      {/* The only shadow caster: the sun by day, the moon by night. */}
      <directionalLight ref={light} castShadow intensity={2} />
    </>
  );
}

/* ───────────────────────────── the sleigh ───────────────────────────── */

const trailMaterial = new THREE.PointsMaterial({ color: new THREE.Color('#ffd98a').multiplyScalar(2), size: 1.6, sizeAttenuation: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, map: poolTexture, toneMapped: false, fog: false });

/**
 * A sleigh pulled by two reindeer crosses the sky leaving a trail of sparkles. It flies whenever a gift
 * is delivered (`deliveries` grows), and once in a while on its own.
 */
export function SleighFlyby({ radius, color, deliveries }: { radius: number; color: string; deliveries?: () => number }) {
  const group = useRef<THREE.Group>(null);
  const st = useRef({ flying: false, t: 0, wait: 14, seen: 0, dir: 1 });
  const placements = useMemo(
    () => [
      { key: 'sleigh', x: 0, z: 0, s: 1.5, color },
      { key: 'reindeer', x: -0.9, z: 6.2, s: 1.5 },
      { key: 'reindeer', x: 0.9, z: 6.2, s: 1.5 },
      { key: 'reindeer', x: 0, z: 9.6, s: 1.5 },
    ],
    [color],
  );
  const N = 46;
  const trail = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    return g;
  }, []);
  useLayoutEffect(() => () => trail.dispose(), [trail]);
  const pointAt = (k: number, out: THREE.Vector3) => {
    const s = st.current;
    const x = (k * 2 - 1) * radius * 1.25 * s.dir;
    return out.set(x, 26 + Math.sin(k * Math.PI) * 22 + Math.sin(k * 9) * 1.2, -radius * 0.25 + Math.sin(k * Math.PI) * radius * 0.3);
  };
  const a = useMemo(() => new THREE.Vector3(), []);
  const b = useMemo(() => new THREE.Vector3(), []);

  useFrame((state, delta) => {
    const g = group.current;
    if (!g) return;
    const s = st.current;
    const dt = Math.min(delta, 0.1);
    s.t += dt;
    if (!s.flying) {
      g.visible = false;
      const due = deliveries ? deliveries() > s.seen : false;
      if ((due && s.t > 1) || s.t > s.wait) {
        if (deliveries) s.seen = deliveries();
        s.flying = true;
        s.t = 0;
        s.dir = Math.random() < 0.5 ? 1 : -1;
      }
      return;
    }
    const T = 10;
    const k = s.t / T;
    if (k >= 1) {
      s.flying = false;
      s.t = 0;
      s.wait = 45 + Math.random() * 60;
      trail.setDrawRange(0, 0);
      return;
    }
    g.visible = true;
    pointAt(k, a);
    pointAt(Math.min(1, k + 0.01), b);
    g.position.copy(a);
    g.lookAt(b);
    g.position.y += Math.sin(state.clock.elapsedTime * 6) * 0.25;
    const pos = trail.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < N; i++) {
      pointAt(Math.max(0, k - 0.004 - i * 0.0045), b);
      pos.setXYZ(i, b.x + Math.sin(i * 12.9 + s.t * 3) * 0.6, b.y - 0.6 - i * 0.05 + Math.cos(i * 7.3) * 0.5, b.z + Math.cos(i * 5.1 + s.t * 2) * 0.6);
    }
    pos.needsUpdate = true;
    trail.setDrawRange(0, N);
    rt.activeUntil = Math.max(rt.activeUntil, performance.now() + 200);
  });

  return (
    <>
      <group ref={group} visible={false}>
        <PropBatch placements={placements} />
      </group>
      <points geometry={trail} material={trailMaterial} frustumCulled={false} raycast={noRaycast} renderOrder={9} />
    </>
  );
}

export { poolTexture };
