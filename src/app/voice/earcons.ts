// Short WebAudio cues (no files): listening, sent, error, still-working. Can be turned off in Luna's settings.
import { safeStorage } from '../util/env';

const KEY = 'agents3d.voice.earcons';
export const earconsEnabled = (): boolean => safeStorage.get(KEY) !== '0';
export const setEarconsEnabled = (on: boolean): void => safeStorage.set(KEY, on ? '1' : '0');

const TONES = { listen: [660, 880], sent: [880, 620], error: [320, 220], wait: [540], reply: [740, 990, 740] } as const;
let ctx: AudioContext | null = null;
export const earconLog: string[] = [];

export function earcon(kind: keyof typeof TONES): void {
  if (!earconsEnabled()) return;
  earconLog.push(kind);
  if (earconLog.length > 50) earconLog.shift();
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const t0 = ctx.currentTime + 0.01;
    TONES[kind].forEach((f, i) => {
      const o = ctx!.createOscillator();
      const g = ctx!.createGain();
      const t = t0 + i * 0.09;
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.07, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      o.connect(g).connect(ctx!.destination);
      o.start(t);
      o.stop(t + 0.1);
    });
  } catch {
    /* no audio: silent */
  }
}
