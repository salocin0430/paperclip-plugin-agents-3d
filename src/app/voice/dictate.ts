// Dictation into the ticket composer: speech → text in the textbox, reviewed and sent by the owner as usual.
// Nothing is posted and nothing reaches Luna's brain. Its own recogniser (es-CO, continuous, interim) with the
// same endpointing as Luna (the pause setting, text merging, "…y" = one more beat). A Luna conversation that
// is listening is held while dictating and resumes after (unless her microphone is muted).
import { useStore } from '../state/store';
import { safeStorage } from '../util/env';
import { looksUnfinished, mergeText } from './stt';
import { normaliseKeys, plain } from './resolve';

type SRResult = ArrayLike<{ transcript: string }> & { isFinal: boolean };
type SR = {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<SRResult> }) => void) | null;
  onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null;
};
const ctor = (): (new () => SR) | null => {
  const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};
export const dictationSupported = (): boolean => !!ctor();

const PAUSE = { fast: 1200, normal: 1800, slow: 3000 } as Record<string, number>;
const pauseMs = () => PAUSE[safeStorage.get('agents3d.voice.pause') ?? 'normal'] ?? 1800;

function keys(): string[] {
  const st = useStore.getState();
  return st.data ? [st.data.company.key, ...st.companies.map((c) => c.key).filter((k) => k !== st.data!.company.key)] : st.companies.map((c) => c.key);
}
/** Ticket keys ("acme ochocientos…" → ACME-874) and agent names written the way they are spelled. */
export function normaliseDictation(text: string): string {
  let out = normaliseKeys(text, keys());
  for (const a of useStore.getState().data?.agents ?? []) {
    const p = plain(a.name);
    if (p.length < 3) continue;
    out = out.replace(new RegExp(`(^|[\\s¿¡(«"'])(${p.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')})(?=$|[\\s.,;:!?)»"'])`, 'giu'), (m, pre: string, said: string) => (plain(said) === p ? `${pre}${a.name}` : m));
  }
  return out;
}

export interface DictationHooks {
  interim(text: string): void;
  /** A finished piece: goes into the textbox. */
  final(text: string): void;
  end(error?: string): void;
}

export interface Session { stop(): void; release(): void; toTap(): void }
let current: Session | null = null;
export const dictating = (): boolean => !!current;

async function holdLuna(on: boolean): Promise<void> {
  // Only if Luna's engine is already loaded (if not, no conversation can be listening).
  if (!(window as unknown as Record<string, unknown>).__agents3dVoice) return;
  try { (await import('./engine')).holdForDictation(on); } catch { /* ignore */ }
}

/** Starts dictating. `hold` = until release; `tap` = until a pause (or a second tap). */
export function startDictation(h: DictationHooks, startMode: 'tap' | 'hold'): Session | null {
  let mode = startMode;
  const C = ctor();
  if (!C) return null;
  current?.stop();
  let rec: SR | null = null;
  let live = true;
  let committed = '', fin = '', inter = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let extended = false;
  let releasing = false;
  let fails = 0;
  let startedAt = 0;
  const idle = setTimeout(() => { if (!text()) done(); }, 20_000);
  const text = () => mergeText(mergeText(committed, fin), inter).trim();
  const flush = () => {
    const t = text();
    committed = fin = inter = '';
    h.interim('');
    if (t) h.final(normaliseDictation(t));
  };
  const done = (err?: string) => {
    if (!live) return;
    live = false;
    clearTimeout(timer);
    clearTimeout(idle);
    const r = rec;
    rec = null;
    try { r?.abort(); } catch { /* ignore */ }
    flush();
    if (current === s) current = null;
    void holdLuna(false);
    h.end(err);
  };
  const arm = () => {
    clearTimeout(timer);
    if (mode === 'hold' || releasing || !text()) return;
    timer = setTimeout(function fire() {
      if (!extended && looksUnfinished(text())) { extended = true; timer = setTimeout(fire, 1500); return; }
      done();
    }, pauseMs());
  };
  const begin = () => {
    if (!live || rec) return;
    const r = new C();
    r.lang = 'es-CO';
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 3;
    r.onresult = (e) => {
      if (rec !== r) return;
      let f = '', i = '';
      for (let k = 0; k < e.results.length; k++) {
        const res = e.results[k]!;
        const alts: string[] = [];
        for (let a = 0; a < res.length; a++) if (res[a]?.transcript) alts.push(res[a]!.transcript);
        if (!alts.length) continue;
        // Prefer the alternative in which a real ticket key was heard.
        const ks = keys();
        const t = alts.find((x) => normaliseKeys(x, ks) !== x) ?? alts[0]!;
        if (res.isFinal) f = mergeText(f, t); else i = mergeText(i, t);
      }
      fin = f; inter = i;
      extended = false;
      h.interim(normaliseDictation(text()));
      arm();
    };
    r.onerror = (ev) => {
      if (rec !== r) return;
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') done('El navegador no dio permiso para usar el micrófono.');
    };
    r.onend = () => {
      if (rec !== r) return;
      rec = null;
      committed = mergeText(mergeText(committed, fin), inter);
      fin = inter = '';
      if (!live) return;
      if (releasing) return done();
      fails = Date.now() - startedAt < 600 ? fails + 1 : 0;
      if (fails >= 4) return done('El dictado se detuvo varias veces seguidas.');
      setTimeout(begin, fails ? 250 * fails : 60);
    };
    rec = r;
    startedAt = Date.now();
    try { r.start(); } catch { rec = null; done('No se pudo iniciar el dictado.'); }
  };
  const s: Session = {
    stop: () => done(),
    toTap: () => { if (live && !releasing) { mode = 'tap'; arm(); } },
    release: () => {
      if (!live || releasing) return;
      releasing = true;
      clearTimeout(timer);
      if (!rec) return done();
      try { rec.stop(); } catch { /* ignore */ }
      setTimeout(() => done(), 1200);
    },
  };
  current = s;
  // Luna must not hear (or answer) the dictation: hold her listening first, then start ours.
  void holdLuna(true).then(begin);
  return s;
}
