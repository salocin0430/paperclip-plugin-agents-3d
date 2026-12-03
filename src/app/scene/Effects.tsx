// Post-processing, only mounted on quality=high (code-split: low-quality and mobile viewers never download it).
// Uses `postprocessing` directly instead of the React wrapper: one dependency fewer in the bundle.
import { useFrame, useThree } from '@react-three/fiber';
import { BloomEffect, EffectComposer, EffectPass, RenderPass, VignetteEffect } from 'postprocessing';
import { useEffect, useMemo } from 'react';
import { HalfFloatType } from 'three';

export default function Effects() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const composer = useMemo(() => {
    const c = new EffectComposer(gl, { multisampling: 4, frameBufferType: HalfFloatType });
    c.addPass(new RenderPass(scene, camera));
    // Only over-bright (>1) unlit surfaces bloom. By day nothing is that bright; at night every window,
    // lantern and fairy light is — the same scene, lit up.
    c.addPass(
      new EffectPass(
        camera,
        new BloomEffect({ mipmapBlur: true, intensity: 0.75, luminanceThreshold: 1.02, luminanceSmoothing: 0.25, radius: 0.72 }),
        new VignetteEffect({ offset: 0.26, darkness: 0.5 }),
      ),
    );
    return c;
  }, [gl, scene, camera]);
  useEffect(() => {
    composer.setSize(size.width, size.height);
  }, [composer, size.width, size.height]);
  useEffect(() => () => composer.dispose(), [composer]);
  // A positive priority takes over rendering from react-three-fiber while this component is mounted.
  useFrame((_, delta) => composer.render(delta), 1);
  return null;
}
