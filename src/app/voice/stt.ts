// Speech capture with our own endpointing. The browser's recogniser runs in continuous mode and is only a
// source of text: *we* decide when the owner has finished (a pause he can tune, or an explicit tap), so a
// breath in the middle of a phrase no longer sends half a sentence.
import { plain } from './resolve';

type SRResult = ArrayLike<{ transcript: string; confidence?: number }> & { isFinal: boolean };
type SR = {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<SRResult> }) => void) | null;
  onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null;
};
const ctor = (): (new () => SR) | null => {
  const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};
export const sttSupported = (): boolean => !!ctor();

export interface SttHooks {
  /** Live text (everything captured so far, including the current interim). */
  onText(text: string): void;
  onListening(on: boolean): void;
  /** A send is scheduled for `until` (ms epoch); null = nothing scheduled. */
  onCountdown(c: { until: number; total: number } | null): void;
  /** The complete utterance. Called exactly once per capture. */
  onSend(text: string, confidence: number | null): void;
  onError(message: string, fatal: boolean): void;
  /** Lets the caller shorten the wait (a short clear yes/no on a confirmation card). */
  quickPauseMs(text: string): number | null;
  /** Picks among recognition alternatives (e.g. the one that contains a real ticket key). */
  prefer(alternatives: string[]): string;
}

let hooks: SttHooks | null = null;
let pauseMs = 1800;
let rec: SR | null = null;
let active = false;
let mode: 'toggle' | 'hold' = 'toggle';
let committed = '';
let sessionFinal = '';
let interim = '';
let lastText = '';
let timer: ReturnType<typeof setTimeout> | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;
let restartTimer: ReturnType<typeof setTimeout> | undefined;
let extended = false;
let releasing = false;
let suspended = false;
let startedAt = 0;
let quickFails = 0;
let confidence: number | null = null;

export function configureStt(h: SttHooks): void {
  hooks = h;
}
export function setPauseMs(ms: number): void {
  pauseMs = ms;
}
export const sttListening = (): boolean => active;
/** Something has been heard in the current capture (not yet sent). */
export const sttHasSpeech = (): boolean => active && !!(committed || sessionFinal || interim).trim();

const words = (s: string) => plain(s).split(' ').filter(Boolean);

/**
 * Joins two pieces of recognised text without repeating words. Handles the three shapes browsers produce:
 * separate consecutive segments (desktop Chrome), one result that keeps growing (Safari), and "final"
 * results that re-emit everything said so far (Android Chrome in continuous mode).
 */
export function mergeText(acc: string, seg: string): string {
  const a = acc.trim(), s = seg.trim();
  if (!a) return s;
  if (!s) return a;
  const wa = words(a), ws = words(s);
  const na = wa.join(' '), ns = ws.join(' ');
  if (ns === na || na.endsWith(` ${ns}`) && ws.length > 1) return a;
  if (ns.startsWith(`${na} `)) return s; // the new piece re-emits everything so far, plus more
  // Overlap: the end of what we have equals the start of the new piece (at least two words).
  for (let k = Math.min(wa.length, ws.length); k >= 2; k--) {
    if (wa.slice(-k).join(' ') === ws.slice(0, k).join(' ')) {
      const rest = s.split(/\s+/).slice(k).join(' ');
      return rest ? `${a} ${rest}` : a;
    }
  }
  return `${a} ${s}`;
}

const UNFINISHED = /(?:^|\s)(y|e|o|u|que|de|del|para|por|en|el|la|los|las|un|una|con|a|al|pero|porque|como|si|ni|mi|su|lo|es|osea|o sea|eh|em|este|pues|entonces|ademas|tambien)$/;
/** Ends on a word that almost never ends a sentence: he is probably still talking. */
export const looksUnfinished = (text: string): boolean => UNFINISHED.test(plain(text));

const liveText = (): string => mergeText(mergeText(committed, sessionFinal), interim);

function clearTimers(): void {
  clearTimeout(timer);
  clearTimeout(idleTimer);
  clearTimeout(releaseTimer);
  clearTimeout(restartTimer);
  timer = idleTimer = releaseTimer = restartTimer = undefined;
}

function schedule(delay: number): void {
  clearTimeout(timer);
  hooks?.onCountdown({ until: Date.now() + delay, total: delay });
  timer = setTimeout(fire, delay);
}

function arm(): void {
  clearTimeout(timer);
  timer = undefined;
  const text = liveText();
  // Hold-to-talk never sends on a pause: only on release.
  if (!text || mode === 'hold' || releasing) {
    hooks?.onCountdown(null);
    return;
  }
  schedule(hooks?.quickPauseMs(text) ?? pauseMs);
}

function fire(): void {
  const text = liveText();
  if (!extended && looksUnfinished(text) && hooks?.quickPauseMs(text) == null) {
    // "…y", "…para", "…o sea": give him one more beat before sending.
    extended = true;
    schedule(1500);
    return;
  }
  finish(true);
}

function changed(): void {
  const text = liveText();
  if (text === lastText) return;
  lastText = text;
  extended = false;
  hooks?.onText(text);
  clearTimeout(idleTimer);
  arm();
}

function onResult(e: { results: ArrayLike<SRResult> }): void {
  if (!active || suspended) return;
  // Rebuild from the whole list every time (never append event text blindly): results are corrected,
  // re-emitted and finalised in place, differently per browser.
  let fin = '';
  let inter = '';
  let confSum = 0, confN = 0;
  for (let i = 0; i < e.results.length; i++) {
    const r = e.results[i]!;
    const alts: string[] = [];
    for (let k = 0; k < r.length; k++) if (r[k]?.transcript) alts.push(r[k]!.transcript);
    if (!alts.length) continue;
    const text = alts.length > 1 && hooks ? hooks.prefer(alts) : alts[0]!;
    // Some engines (Android) report 0 for "unknown": only real values count.
    if (r.isFinal && typeof r[0]?.confidence === 'number' && r[0].confidence > 0) { confSum += r[0].confidence; confN++; }
    if (r.isFinal) fin = mergeText(fin, text);
    else inter = mergeText(inter, text);
  }
  sessionFinal = fin;
  interim = inter;
  if (confN) confidence = confSum / confN;
  changed();
}

function startRec(): void {
  const C = ctor();
  if (!C || !active || suspended || rec) return;
  const r = new C();
  r.lang = 'es-CO';
  r.continuous = true;
  r.interimResults = true;
  r.maxAlternatives = 3;
  r.onresult = onResult;
  r.onerror = (ev) => {
    if (rec !== r) return;
    if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
      hooks?.onError('El navegador no dio permiso para usar el micrófono. Puedes escribir abajo.', true);
      finish(false);
    } else if (ev.error === 'audio-capture') quickFails += 2;
    // no-speech / aborted / network: the recogniser ends itself next; onend restarts it.
  };
  r.onend = () => {
    if (rec !== r) return;
    rec = null;
    if (!active) return;
    // Keep what this run captured, whatever made it stop.
    committed = mergeText(mergeText(committed, sessionFinal), interim);
    sessionFinal = '';
    interim = '';
    if (releasing) return finish(true);
    if (suspended) return;
    // The browser stopped on its own (its silence detection, a network blip, "no-speech"): carry on
    // transparently. Only repeated instant failures mean the recogniser really is unusable.
    quickFails = Date.now() - startedAt < 600 ? quickFails + 1 : 0;
    if (quickFails >= 4) {
      hooks?.onError('El dictado por voz se detuvo varias veces seguidas. Revisa el micrófono o escribe abajo.', false);
      return finish(!!liveText());
    }
    restartTimer = setTimeout(startRec, quickFails ? 250 * quickFails : 60);
  };
  rec = r;
  startedAt = Date.now();
  try {
    r.start();
  } catch {
    rec = null;
    quickFails++;
    if (quickFails >= 4) {
      hooks?.onError('No se pudo iniciar el dictado por voz. Puedes escribir abajo.', false);
      finish(false);
    } else restartTimer = setTimeout(startRec, 300);
  }
}

function finish(send: boolean): void {
  if (!active) return;
  const text = liveText();
  const conf = confidence;
  confidence = null;
  active = false;
  clearTimers();
  const r = rec;
  rec = null;
  try { r?.abort(); } catch { /* ignore */ }
  committed = sessionFinal = interim = lastText = '';
  releasing = suspended = extended = false;
  hooks?.onCountdown(null);
  hooks?.onListening(false);
  hooks?.onText('');
  if (send && text) hooks?.onSend(text, conf);
}

/** Start capturing. `hold` = push-to-talk (sends on release); `toggle` = sends after a pause or a tap. */
export function sttStart(m: 'toggle' | 'hold'): void {
  if (!ctor() || active) return;
  active = true;
  mode = m;
  committed = sessionFinal = interim = lastText = '';
  releasing = suspended = extended = false;
  quickFails = 0;
  confidence = null;
  hooks?.onListening(true);
  hooks?.onText('');
  startRec();
  // Nothing said at all for a long while: stop quietly instead of listening forever.
  idleTimer = setTimeout(() => {
    if (active && !liveText()) finish(false);
  }, 45_000);
}

/** A short tap turned out not to be a hold: from now on a pause sends. */
export function sttSetToggle(): void {
  if (!active || releasing) return;
  mode = 'toggle';
  arm();
}

/** Release of push-to-talk, or a second tap: send what there is, after the trailing final result lands. */
export function sttRelease(): void {
  if (!active || releasing) return;
  releasing = true;
  clearTimeout(timer);
  hooks?.onCountdown(null);
  if (!rec) return finish(true);
  try { rec.stop(); } catch { /* ignore */ }
  // stop() makes the recogniser deliver its last final result and then end; do not wait forever for it.
  releaseTimer = setTimeout(() => finish(true), 1200);
}

export function sttSendNow(): void {
  if (active) finish(true);
}

export function sttDiscard(): void {
  if (active) finish(false);
}

/** The assistant started speaking while we were listening: stop hearing (it would capture its own voice). */
export function sttSuspend(): void {
  if (!active || suspended) return;
  suspended = true;
  clearTimeout(timer);
  clearTimeout(restartTimer);
  hooks?.onCountdown(null);
  const r = rec;
  rec = null;
  try { r?.abort(); } catch { /* ignore */ }
  // Whatever arrived in this run may be the assistant's own audio: drop it.
  sessionFinal = interim = '';
}

export function sttResume(): void {
  if (!active || !suspended) return;
  suspended = false;
  startRec();
  arm();
}

/* ───────────── guard: hears only "Luna, cállate" while the assistant is speaking ───────────── */

let guard: SR | null = null;
let guardOn = false;
let guardHit: (() => void) | null = null;
let guardTimer: ReturnType<typeof setTimeout> | undefined;
const STOP_WORDS = /\b(callate|callese|calla ya)\b|\bluna\b(?: \w+){0,2}? (para|silencio|basta|detente|alto|espera|shh+)\b/;
export const isStopPhrase = (text: string): boolean => STOP_WORDS.test(plain(text));

function guardRun(): void {
  const C = ctor();
  if (!C || !guardOn || guard || rec) return;
  const g = new C();
  g.lang = 'es-CO';
  g.continuous = true;
  g.interimResults = true;
  g.maxAlternatives = 1;
  g.onresult = (e) => {
    if (guard !== g || !guardOn) return;
    let text = '';
    for (let i = 0; i < e.results.length; i++) text += ` ${e.results[i]?.[0]?.transcript ?? ''}`;
    // Nothing heard here is ever kept or sent anywhere: it is only matched against the stop phrases.
    if (isStopPhrase(text)) {
      const hit = guardHit;
      sttGuardStop();
      hit?.();
    }
  };
  g.onerror = () => {};
  g.onend = () => {
    if (guard !== g) return;
    guard = null;
    if (guardOn) guardTimer = setTimeout(guardRun, 400);
  };
  guard = g;
  try { g.start(); } catch { guard = null; }
}

/** While the assistant speaks the main capture is off; this keeps an ear out for the stop phrase only. */
export function sttGuardStart(onHit: () => void): void {
  if (guardOn) return;
  guardOn = true;
  guardHit = onHit;
  clearTimeout(guardTimer);
  guardTimer = setTimeout(guardRun, 150);
}
export function sttGuardStop(): void {
  guardOn = false;
  guardHit = null;
  clearTimeout(guardTimer);
  const g = guard;
  guard = null;
  try { g?.abort(); } catch { /* ignore */ }
}
/** True while any recogniser instance (capture or guard) is alive. */
export const sttAnyRunning = (): boolean => !!rec || !!guard || active || guardOn;
