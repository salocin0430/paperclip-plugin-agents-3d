// Level 1: the forest valley. One village per company around the great tree of the central clearing.
import type { ThreeEvent } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useStore } from '../state/store';
import type { CompanySummary } from '../types';
import { useTime } from './daynight';
import { ChimneySmoke, Fireflies, LightPools, NearLights, SleighFlyby, SnowGround } from './forest';
import { valleyLayout } from './layout';
import { PropBatch } from './parts';
import { rt, type LabelDef } from './runtime';
import { t as tr } from '../i18n';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const hitMaterial = new THREE.MeshBasicMaterial({ visible: false });

export default function Valley({ companies, portrait }: { companies: CompanySummary[]; portrait: boolean }) {
  const signature = companies.map((c) => `${c.id}:${c.key}:${Math.round(c.agentCount / 8)}`).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo(() => valleyLayout(companies, portrait), [signature, portrait]);
  const quality = useStore((s) => s.quality);
  const reduced = useTime((t) => t.reduced);

  useEffect(() => {
    // Each village's wooden sign: who it is and how busy it is right now.
    const labels: LabelDef[] = layout.villages.map((v) => {
      const c = companies.find((x) => x.id === v.company.id) ?? v.company;
      return {
        id: `company:${c.id}`, kind: 'company', x: v.x, y: 13.5, z: v.z, maxDist: 0,
        html:
          `<div class="c-name"><u style="background:${v.color}"></u>${esc(c.name)}</div>` +
          `<div class="c-stats"><span>${tr('valley.working', { n: `<b class="${c.workingCount ? 'on' : ''}">${c.workingCount}</b>`, total: c.agentCount })}</span><span>${tr('valley.open', { n: `<b>${c.openTicketCount}</b>` })}</span></div>` +
          `<div class="c-enter">${esc(tr('valley.enter'))} →</div>`,
        onClick: () => useStore.getState().enterCompany(c.id),
      };
    });
    rt.staticLabels = labels;
    rt.invalidate();
    return () => {
      rt.staticLabels = [];
    };
  }, [layout, companies]);

  const onGround = (ev: ThreeEvent<MouseEvent>) => {
    if (ev.delta > 6) return;
    for (const v of layout.villages) {
      if (Math.hypot(ev.point.x - v.x, ev.point.z - v.z) < 19) {
        ev.stopPropagation();
        useStore.getState().enterCompany(v.company.id);
        return;
      }
    }
  };

  return (
    <group>
      <SnowGround radius={layout.radius} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]} material={hitMaterial} onClick={onGround}>
        <planeGeometry args={[layout.half.x * 2.4, layout.half.z * 2.4]} />
      </mesh>
      <LightPools pools={layout.pools} />
      <NearLights pools={layout.pools} count={quality === 'high' ? 4 : 2} />
      <PropBatch placements={layout.props} />
      <ChimneySmoke chimneys={layout.chimneys} />
      <Fireflies count={reduced ? 0 : quality === 'high' ? 160 : 60} half={layout.half} />
      <SleighFlyby radius={layout.radius} color="#d9434e" />
    </group>
  );
}

export function valleyHalf(companies: CompanySummary[], portrait: boolean): { x: number; z: number } {
  return valleyLayout(companies, portrait).half;
}
