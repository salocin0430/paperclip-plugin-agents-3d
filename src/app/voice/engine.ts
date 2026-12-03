// Voice engine: WebSocket to the relay, speech recognition, audio playback and — most importantly — the
// confirmation gate. A write requested by the model is never executed by this code path unless the owner
// taps "Confirmar" or says a clear yes while that exact card is on screen.
import { create } from 'zustand';
import { useOps } from '../ops/state';
import { flags, getServicesBase, params, safeStorage } from '../util/env';
import { addressed, isClearNo, isClearYes, isClosing, normaliseKeys, plain } from './resolve';
import { configureStt, setPauseMs, sttHasSpeech, sttDiscard, sttListening, sttRelease, sttResume, sttSendNow, sttSetToggle, sttGuardStart, sttGuardStop, sttStart, sttSupported, sttSuspend } from './stt';

/** No speech for this long during a conversation → standby (nothing reaches the brain until woken). */
const STANDBY_MS = Number(params.get('standbyMs')) || 180_000;
import { handleAnnounce, startAnnounce, stopAnnounce } from './announce';
import { earcon, earconLog } from './earcons';
import { quickCommand, runQuick } from './quick';
import { companyKeys, contextLine, isPrepared, prepareWrite, runRead, type PreparedWrite } from './tools';

export type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';
export interface Turn {
  id: number;
  role: 'user' | 'assistant' | 'note';
  text: string;
}
interface Confirm {
  id: string;
  op: PreparedWrite;
  busy: boolean;
}
interface VoiceState {
  conn: 'off' | 'connecting' | 'ready' | 'error';
  phase: Phase;
  interim: string;
  turns: Turn[];
  confirm: Confirm | null;
  error: string | null;
  sttAvailable: boolean;
  voice: string;
  autoListen: boolean;
  mute: boolean;
  /** conversation = hands-free back-and-forth until ended; manual = one tap (or hold) per question. */
  mode: 'conversation' | 'manual';
  /** A conversation is open: Luna listens again after every reply. */
  talking: boolean;
  /** Conversation open but quiet for a while: only a tap or "Luna…" wakes it. */
  standby: boolean;
  /** Microphone switched off by the owner: no recogniser runs at all until he turns it back on. */
  micMuted: boolean;
  /** The current turn is taking a while ("un momento…"). */
  slow: boolean;
  /** How long a silence must last before a tap-to-talk capture is sent. */
  pause: 'fast' | 'normal' | 'slow';
  /** A send is scheduled (the bar the owner sees running out). */
  countdown: { until: number; total: number } | null;
  /** Last turn's latency as measured by the relay (ms). */
  timing: Record<string, number | null> | null;
}

const stored = (k: string, d: string) => safeStorage.get(`agents3d.voice.${k}`) ?? d;

export const useVoice = create<VoiceState>(() => ({
  conn: 'off',
  phase: 'idle',
  interim: '',
  turns: [],
  confirm: null,
  error: null,
  sttAvailable: sttSupported(),
  voice: stored('voice', 'salome'),
  autoListen: stored('auto', '0') === '1',
  // Speaker mute is per page load: a remembered "Silenciar a Luna" left her silent with no obvious cause.
  mute: false,
  mode: stored('mode', 'conversation') === 'manual' ? 'manual' : 'conversation',
  talking: false,
  standby: false,
  micMuted: false,
  slow: false,
  pause: (['fast', 'normal', 'slow'].includes(stored('pause', 'normal')) ? stored('pause', 'normal') : 'normal') as VoiceState['pause'],
  countdown: null,
  timing: null,
}));

// Debug / test hook (no secrets): tool calls and speech modes seen in this tab.
const trace: Array<Record<string, unknown>> = [];
(window as unknown as Record<string, unknown>).__agents3dVoice = { store: useVoice, trace, discard: () => sttDiscard(), earcons: earconLog };

const set = useVoice.setState;
const get = useVoice.getState;
let turnSeq = 0;
let slowTimer: ReturnType<typeof setTimeout> | undefined;
/** A write card is up this turn: it speaks for itself, no "un momento". */
let toolsThisTurn = false;
/** Counts the owner's turns; a filler belongs to the turn it was asked for. */
let userTurn = 0;
let fillerTurn = -1;
let lastFiller = -1;
let turnSpoken = false;
/** Screen commands done in the browser since the last model turn: told to the model with the next message. */
let quickDone: string[] = [];
/** Short and varied; the relay pre-synthesises exactly these with the Edge voice. Keep in sync with voice/src/server.mjs. */
export const FILLERS = ['Un momento…', 'Déjeme ver…', 'Ya le reviso…', 'Dame un segundo…', 'Ya casi…', 'Estoy mirando…'];
let turnsAtStart = 0;
const addTurn = (role: Turn['role'], text: string) => set((s) => ({ turns: [...s.turns, { id: ++turnSeq, role, text }].slice(-30) }));

/* ───────────── audio ───────────── */

const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
let audio: HTMLAudioElement | null = null;
let unlocked = false;
interface Clip { seq: number; url?: string; text: string; local: boolean; filler?: boolean }
let playlist: Clip[] = [];
let playing = false;
let turnOpen = false;
let relisten: ReturnType<typeof setTimeout> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let reconnects = 0;
let pendingUtterance: string | null = null;
let pendingSpoken = false;
let closing = false;
let lastSpeechAt = 0;
let sentFlag = false;

/** Must run inside a user gesture (tap / key press): mobile browsers only allow audio after one. */
export function unlockAudio(): void {
  if (!audio) {
    audio = new Audio();
    audio.preload = 'auto';
  }
  if (unlocked) return;
  unlocked = true;
  try {
    audio.src = SILENCE;
    void audio.play().catch(() => {});
    // Same for the fallback voice.
    if ('speechSynthesis' in window) window.speechSynthesis.resume();
  } catch {
    /* ignore */
  }
}

function pickLocalVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis?.getVoices?.() ?? [];
  for (const lang of ['es-CO', 'es-US', 'es-MX', 'es-419', 'es']) {
    const v = voices.find((x) => x.lang.replace('_', '-').toLowerCase().startsWith(lang.toLowerCase()));
    if (v) return v;
  }
  return null;
}

function speakLocal(text: string, done: () => void): void {
  if (!('speechSynthesis' in window)) return done();
  try {
    const u = new SpeechSynthesisUtterance(text);
    const v = pickLocalVoice();
    if (v) u.voice = v;
    u.lang = v?.lang ?? 'es-CO';
    u.rate = 1.05;
    let finished = false;
    const end = () => {
      if (!finished) {
        finished = true;
        done();
      }
    };
    u.onend = end;
    u.onerror = end;
    // Some engines never fire onend: do not let the queue hang.
    setTimeout(end, 1500 + text.length * 90);
    window.speechSynthesis.speak(u);
  } catch {
    done();
  }
}

function settle(): void {
  if (playing || playlist.length) return;
  sttGuardStop();
  // A confirmation card keeps its turn open while it waits: listening for the yes/no still has to resume.
  if ((!turnOpen || get().confirm) && !get().confirm?.busy) {
    if (get().phase === 'speaking' || (get().phase === 'thinking' && !turnOpen)) set({ phase: 'idle' });
    if (closing) return finishClosing();
    // Hands-free: listen again once the assistant has finished speaking.
    // A capture that was paused while the assistant spoke resumes; hands-free mode starts a new one.
    // Either way only once playback has really ended, plus a beat, so it never hears itself.
    clearTimeout(relisten);
    relisten = setTimeout(() => {
      if (playing || playlist.length || (turnOpen && !get().confirm) || document.hidden || get().micMuted || dictatingNow) return;
      if (sttListening()) sttResume();
      else if ((get().autoListen || get().talking) && get().sttAvailable && get().conn === 'ready' && get().phase !== 'listening') startListening('toggle');
    }, 450);
  }
}

function playNext(): void {
  if (playing) return;
  const clip = playlist.shift();
  if (!clip) return settle();
  playing = true;
  clearTimeout(relisten);
  // Not a barge-in (that stops playback first): the assistant is talking over an open capture.
  if (sttListening()) sttSuspend();
  set({ phase: 'speaking' });
  // Hands-free "Luna, cállate": a stop-phrase guard listens while she talks (never when the mic is muted).
  // Off by default: opening the mic during playback switches phones to call-mode audio (muffled, "gangosa" voice).
  if (stored("guard", "0") === "1" && get().talking && !get().micMuted && !get().mute && !document.hidden) sttGuardStart(() => { addTurn('note', 'Luna se calló.'); interrupt(); if (get().talking) listenSoon(); });
  const done = () => {
    if (clip.url) URL.revokeObjectURL(clip.url);
    playing = false;
    playNext();
  };
  if (get().mute) return done();
  if (clip.local || !clip.url || !audio) return speakLocal(clip.text, done);
  audio.onended = done;
  audio.onerror = () => speakLocal(clip.text, done);
  audio.src = clip.url;
  audio.play().catch(() => speakLocal(clip.text, done));
}

/** Barge-in: silence everything that is playing or queued. */
function stopSpeaking(): void {
  sttGuardStop();
  for (const c of playlist) if (c.url) URL.revokeObjectURL(c.url);
  playlist = [];
  playing = false;
  if (audio) {
    audio.onended = null;
    audio.onerror = null;
    try { audio.pause(); } catch { /* ignore */ }
  }
  try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
}

function b64Url(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
}

/** The answer is here: a filler still waiting in the queue is not said. */
function dropFiller(): void {
  fillerTurn = -1;
  if (!playlist.some((c) => c.filler)) return;
  for (const c of playlist) if (c.filler && c.url) URL.revokeObjectURL(c.url);
  playlist = playlist.filter((c) => !c.filler);
}

/** A slow turn: a short spoken "un momento…" with the same voice (Edge, browser fallback), at most once. */
function sayFiller(): void {
  let i = Math.floor(Math.random() * FILLERS.length);
  if (i === lastFiller) i = (i + 1) % FILLERS.length;
  lastFiller = i;
  fillerTurn = userTurn;
  trace.push({ filler: FILLERS[i] });
  sendWs({ t: 'say', text: FILLERS[i], tag: 'filler' });
}

/* ───────────── connection ───────────── */

let ws: WebSocket | null = null;
let assistantBuf = '';
let assistantTurnId = 0;

function voiceUrl(): string {
  const u = new URL(`${getServicesBase() ?? window.location.origin}/voice/ws`);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

const sendWs = (msg: unknown) => {
  if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
};

export function connect(): void {
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  set({ conn: 'connecting', error: null });
  let sock: WebSocket;
  try {
    sock = new WebSocket(voiceUrl());
  } catch {
    set({ conn: 'error', error: 'No se pudo abrir la conexión con Luna.' });
    return;
  }
  ws = sock;
  // After a drop the new brain session is re-seeded with a compact recap, so the conversation carries on.
  sock.onopen = () => sendWs({ t: 'hello', readonly: flags.readonly, voice: get().voice, mute: get().mute, recap: buildRecap() });
  sock.onmessage = (ev) => {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(String(ev.data)) as Record<string, unknown>;
    } catch {
      return;
    }
    switch (m.t) {
      case 'ready': {
        set({ conn: 'ready', error: null });
        reconnects = 0;
        const queued = pendingUtterance;
        pendingUtterance = null;
        if (queued) submit(queued, pendingSpoken);
        else if (get().talking && !get().standby) listenSoon();
        break;
      }
      case 'state':
        if (m.state === 'thinking') set({ phase: 'thinking' });
        break;
      case 'delta': {
        if (get().slow) set({ slow: false });
        dropFiller();
        assistantBuf += String(m.text ?? '');
        const text = assistantBuf;
        if (!assistantTurnId) {
          assistantTurnId = ++turnSeq;
          set((s) => ({ turns: [...s.turns, { id: assistantTurnId, role: 'assistant' as const, text }].slice(-30) }));
        } else set((s) => ({ turns: s.turns.map((t) => (t.id === assistantTurnId ? { ...t, text } : t)) }));
        break;
      }
      case 'speech': {
        const text = String(m.text ?? '');
        if (m.tag === 'filler') {
          // "Un momento…" arrives late: drop it if the answer (or anything else) got there first, or he is talking.
          const stale = fillerTurn !== userTurn || !turnOpen || !!assistantBuf || playing || playlist.length > 0 || !!get().confirm || sttHasSpeech() || !!get().interim;
          trace.push({ speech: m.mode, text, filler: stale ? 'dropped' : 'played' });
          if (stale || m.mode === 'mute') break;
          if (m.mode === 'audio' && typeof m.b64 === 'string') playlist.push({ seq: Number(m.seq), url: b64Url(m.b64), text, local: false, filler: true });
          else if (m.mode === 'local') playlist.push({ seq: Number(m.seq), text, local: true, filler: true });
          playNext();
          break;
        }
        dropFiller();
        trace.push({ speech: m.mode, text });
        if (m.mode === 'audio' && typeof m.b64 === 'string') {
          playlist.push({ seq: Number(m.seq), url: b64Url(m.b64), text, local: false });
        } else if (m.mode === 'local') playlist.push({ seq: Number(m.seq), text, local: true });
        playNext();
        break;
      }
      case 'tool_call':
        // A write card speaks for itself: no "un momento". A lookup still gets one if it takes a while.
        if (m.write === true) toolsThisTurn = true;
        void onToolCall(String(m.id), String(m.name), (m.args ?? {}) as Record<string, unknown>, m.write === true);
        break;
      case 'turn_end':
        turnOpen = false;
        clearTimeout(slowTimer);
        if (get().slow) set({ slow: false });
        lastSpeechAt = Date.now();
        assistantBuf = '';
        assistantTurnId = 0;
        if (m.timing && typeof m.timing === 'object') set({ timing: m.timing as Record<string, number | null> });
        settle();
        break;
      case 'error':
        earcon('error');
        set({ error: String(m.message ?? 'Error') });
        break;
      case 'closed':
        if (!get().talking) addTurn('note', 'Luna se desconectó por inactividad. Toca el micrófono para volver.');
        break;
    }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    turnOpen = false;
    const was = get().conn;
    cancelConfirm('La conexión se cerró.');
    const refused = was === 'connecting' && reconnects === 0;
    set({ conn: refused ? 'error' : 'off', phase: get().phase === 'listening' ? 'listening' : 'idle', error: refused ? 'Luna no aceptó la conexión. Hace falta una sesión de Paperclip activa.' : get().error });
    if (refused) return endConversation(false);
    // Mid-conversation drop: come back on our own. In standby there is no hurry — reconnect when woken.
    if (get().talking && !get().standby) scheduleReconnect();
  };
  sock.onerror = () => {};
}

function scheduleReconnect(): void {
  clearTimeout(reconnectTimer);
  if (reconnects >= 5) {
    set({ error: 'Se perdió la conexión con Luna. Toca el micrófono para reintentar.' });
    endConversation(false);
    return;
  }
  reconnectTimer = setTimeout(connect, Math.min(8000, 500 * 2 ** reconnects));
  reconnects++;
}

/** What was said recently, short enough to seed a fresh brain session. */
function buildRecap(): string {
  const lines = get().turns.filter((t) => t.role !== 'note' && t.text.trim()).slice(-8).map((t) => `${t.role === 'user' ? 'Dueño' : 'Luna'}: ${t.text.replace(/\s+/g, ' ').slice(0, 220)}`);
  return lines.join('\n').slice(-1600);
}

export function disconnect(): void {
  clearTimeout(relisten);
  clearTimeout(reconnectTimer);
  if (get().talking) endConversation(false);
  sttDiscard();
  stopSpeaking();
  const s = ws;
  ws = null;
  try { s?.close(); } catch { /* ignore */ }
  set({ conn: 'off', phase: 'idle', confirm: null, interim: '' });
}

/* ───────────── tools and the confirmation gate ───────────── */

async function onToolCall(id: string, name: string, args: Record<string, unknown>, write: boolean): Promise<void> {
  trace.push({ tool: name, write, args });
  if (!write) {
    const res = await runRead(name, args);
    sendWs({ t: 'tool_result', id, ok: res.ok, text: res.text });
    return;
  }
  // Enforced here, not by the model: read-only mode and signed-out users can never write.
  if (flags.readonly || useOps.getState().auth !== 'in') {
    sendWs({ t: 'tool_result', id, ok: false, text: 'Modo de solo lectura: no se puede cambiar nada.' });
    return;
  }
  if (get().confirm) {
    // Never two writes behind one confirmation.
    sendWs({ t: 'tool_result', id, ok: false, text: 'Ya hay una operación esperando confirmación. Solo una a la vez.' });
    return;
  }
  let prepared: PreparedWrite | { ok: boolean; text: string };
  try {
    prepared = await prepareWrite(name, args);
  } catch (e) {
    prepared = { ok: false, text: `No se pudo preparar la operación: ${e instanceof Error ? e.message : 'error'}` };
  }
  if (!isPrepared(prepared)) {
    sendWs({ t: 'tool_result', id, ok: prepared.ok, text: prepared.text });
    return;
  }
  set({ confirm: { id, op: prepared, busy: false } });
  addTurn('note', `Pide confirmación: ${prepared.title}`);
  // The card is read aloud with the same voice.
  sendWs({ t: 'say', text: prepared.spoken });
}

/** The ONLY place a prepared write runs. Reached from the Confirmar button or a clear spoken yes. */
export async function acceptConfirm(): Promise<void> {
  const c = get().confirm;
  if (!c || c.busy) return;
  set({ confirm: { ...c, busy: true } });
  stopSpeaking();
  try {
    const text = await c.op.run();
    sendWs({ t: 'tool_result', id: c.id, ok: true, text });
    addTurn('note', `Confirmado: ${c.op.title}`);
  } catch (e) {
    const message = e instanceof Error ? e.message : 'error';
    sendWs({ t: 'tool_result', id: c.id, ok: false, text: `El servidor rechazó la operación: ${message}` });
    addTurn('note', `Falló: ${message}`);
  }
  set({ confirm: null });
}

export function cancelConfirm(said?: string): void {
  const c = get().confirm;
  if (!c || c.busy) return;
  stopSpeaking();
  sendWs({ t: 'tool_result', id: c.id, ok: false, text: `El dueño NO confirmó; la operación no se hizo y no debe repetirse.${said ? ` Lo que dijo: «${said.slice(0, 200)}»` : ''}` });
  addTurn('note', `Cancelado: ${c.op.title}`);
  set({ confirm: null });
}

/** "Cámbialo: …" on a confirmation card: nothing is done; the brain re-proposes the operation with the change (new card). */
function amendConfirm(said: string): void {
  const c = get().confirm;
  if (!c || c.busy) return;
  stopSpeaking();
  sendWs({ t: 'tool_result', id: c.id, ok: false, text: `El dueño NO confirmó todavía: pidió cambiar la operación así: «${said.slice(0, 300)}». No se hizo nada. Vuelve a llamar a la herramienta UNA vez con ese cambio aplicado (se le mostrará una tarjeta nueva para confirmar).` });
  addTurn('note', `Cambio pedido: ${c.op.title}`);
  set({ confirm: null });
  // The re-proposal arrives in the same turn: keep it open for the new card.
}

/* ───────────── input ───────────── */

/** Whatever the owner said or typed. */
export function submit(raw: string, spoken = false): void {
  const text = raw.trim();
  if (!text) return;
  unlockAudio();
  set({ interim: '', error: null });
  lastSpeechAt = Date.now();
  const c = get().confirm;
  if (c) {
    addTurn('user', text);
    if (c.busy) return;
    if (isClearYes(text)) void acceptConfirm();
    else if (/^(cambialo|cambiala|cambia|cambiale|corrige|corrigelo|corrigela|mejor|no mejor|no pero|en vez de|en lugar de|que diga|pon mejor|ponle|que sea|modificalo|modificala|ajustalo|edita)\b/.test(plain(text))) amendConfirm(text);
    else cancelConfirm(text);
    return;
  }
  lastSpeechAt = Date.now();
  if (get().standby) set({ standby: false });
  if (get().conn !== 'ready') {
    // Not connected (first use, or a drop): keep the phrase and send it as soon as the relay is ready.
    pendingUtterance = text;
    pendingSpoken = spoken;
    connect();
    return;
  }
  // Barge-in: a new utterance stops whatever was being said.
  stopSpeaking();
  if (turnOpen) sendWs({ t: 'cancel' });
  const normalised = normaliseKeys(text, companyKeys());
  addTurn('user', normalised);
  assistantBuf = '';
  assistantTurnId = 0;
  turnOpen = true;
  set({ phase: 'thinking', slow: false });
  toolsThisTurn = false;
  userTurn++;
  fillerTurn = -1;
  turnSpoken = spoken || get().talking;
  earcon('sent');
  // A slow turn (no text or voice after ~2.5 s): a soft cue and "un momento…" on screen, never more than once —
  // and, when the owner spoke (he may not be looking), said aloud with her voice unless he is talking.
  clearTimeout(slowTimer);
  const turnNo = userTurn;
  slowTimer = setTimeout(() => { if (turnNo === userTurn && turnOpen && !assistantBuf && !playing && !playlist.length && !get().confirm && !toolsThisTurn) {
    set({ slow: true });
    earcon('wait');
    if (turnSpoken && !get().mute && !sttHasSpeech() && !get().interim) sayFiller();
  } }, 2500);
  const done = quickDone.length ? `; hecho en pantalla sin pasar por ti: ${quickDone.join(' | ')}` : '';
  quickDone = [];
  sendWs({ t: 'user', text: normalised, context: `${contextLine()}${flags.readonly ? '; modo=solo lectura' : ''}${done}`.slice(0, 600) });
}

const PAUSE_MS = { fast: 1200, normal: 1800, slow: 3000 } as const;
setPauseMs(PAUSE_MS[get().pause]);

configureStt({
  onText: (text) => set({ interim: text }),
  onListening: (on) => {
    set({ phase: on ? 'listening' : get().phase === 'listening' ? 'idle' : get().phase, countdown: on ? get().countdown : null });
    if (on) {
      sentFlag = false;
      return;
    }
    // A capture that ended without sending anything (silence, discarded noise): in a conversation, keep listening.
    setTimeout(() => {
      if (!sentFlag && get().talking && !closing) listenSoon();
    }, 0);
  },
  onCountdown: (countdown) => set({ countdown }),
  // The one place a captured utterance leaves: complete, once.
  onSend: (text, confidence) => heard(text, confidence),
  onError: (message, fatal) => set(fatal ? { error: message, sttAvailable: false } : { error: message }),
  // A confirmation card resolves sooner on a short, unmistakable yes or no.
  quickPauseMs: (text) => (get().confirm && text.trim().split(/\s+/).length <= 3 && (isClearYes(text) || isClearNo(text)) ? 800 : null),
  // Among the recogniser's alternatives, prefer the one in which a real ticket key was heard.
  prefer: (alts) => {
    const keys = companyKeys();
    return alts.find((a) => normaliseKeys(a, keys) !== a) ?? alts[0]!;
  },
});

/* ───────────── conversation mode ───────────── */

const STANDBY_CMD = /^(silencia(r)?( el)? microfono|apaga(r)?( el)? microfono|silencio|pausa|pausate|pausa la conversacion|no escuches|no me escuches|deja de escuchar|no escuches mas|en espera|ponte en espera|espera|esperame)$/;
const STOP_CMD = /^(callate|calla|para|para ya|detente|basta|ya basta|alto|shh+)$/;

/**
 * Microphone mute (the button): the recogniser is really stopped — nothing is captured, nothing reaches the
 * browser's speech service or the brain. The conversation, the socket and her voice stay as they are.
 */
export function setMicMuted(on: boolean): void {
  if (get().micMuted === on) return;
  if (on) {
    clearTimeout(listenTimer);
    clearTimeout(relisten);
    set({ micMuted: true, standby: false, interim: '', countdown: null });
    sttGuardStop();
    sttDiscard();
    addTurn('note', 'Micrófono silenciado. Luna no te escucha; puedes escribirle.');
    return;
  }
  set({ micMuted: false });
  lastSpeechAt = Date.now();
  addTurn('note', 'Micrófono activado.');
  if (!get().talking) return;
  if (get().conn !== 'ready') connect();
  else if (playing || playlist.length) settle();
  else listenSoon();
}

/** The ticket composer is dictating: Luna does not listen meanwhile (her conversation stays open). */
let dictatingNow = false;
export function holdForDictation(on: boolean): void {
  if (dictatingNow === on) return;
  dictatingNow = on;
  if (on) {
    clearTimeout(listenTimer);
    clearTimeout(relisten);
    sttGuardStop();
    stopSpeaking();
    sttDiscard();
    return;
  }
  lastSpeechAt = Date.now();
  // Back to listening only if a conversation is open and her microphone is not muted.
  if (get().talking && !get().micMuted && !get().standby) listenSoon();
}

let wakeLock: { release(): Promise<void> } | null = null;
let heartbeat: ReturnType<typeof setInterval> | undefined;
let listenTimer: ReturnType<typeof setTimeout> | undefined;
let standbyTick: ReturnType<typeof setInterval> | undefined;

async function holdScreen(): Promise<void> {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } };
    if (!wakeLock && nav.wakeLock && !document.hidden) wakeLock = await nav.wakeLock.request('screen');
  } catch {
    /* not supported or denied: the conversation works anyway */
  }
}
function releaseScreen(): void {
  const l = wakeLock;
  wakeLock = null;
  void l?.release().catch(() => {});
}

/** Listen again shortly, unless something is playing, a turn is running, or the tab is hidden. */
function listenSoon(): void {
  clearTimeout(listenTimer);
  listenTimer = setTimeout(() => {
    if (!get().talking || get().micMuted || dictatingNow || closing || document.hidden || playing || playlist.length || (turnOpen && !get().confirm) || sttListening()) return;
    if (get().conn !== 'ready' && !get().standby) return;
    startListening('toggle');
  }, 350);
}

/** Everything the recogniser captured arrives here first: this is where noise is kept away from the brain. */
function heard(text: string, confidence: number | null): void {
  sentFlag = true;
  // Muted microphone (or dictating into a ticket): whatever a late recogniser event delivers is dropped here.
  if (get().micMuted || dictatingNow) return;
  const again = () => {
    sentFlag = false;
    if (get().talking) listenSoon();
  };
  if (get().confirm) return submit(text);
  const call = addressed(text);
  if (get().talking) {
    if (isClosing(call.rest || text)) {
      addTurn('user', text);
      return endConversation(true);
    }
    const cmd = plain(call.rest || text).replace(/^(por favor|ya|oye) /, '').replace(/ (por favor|ya|un momento|un rato)$/, '');
    if (!get().standby && STANDBY_CMD.test(cmd)) {
      // Spoken mute = standby: the recogniser stays on only to hear her name; nothing reaches the brain.
      addTurn('user', text);
      interrupt();
      set({ standby: true });
      addTurn('note', 'En espera: no escucho nada salvo mi nombre. Di «Luna» o toca el micrófono para seguir. (El botón «Silenciar micrófono» lo apaga del todo.)');
      return again();
    }
    if (!get().standby && STOP_CMD.test(cmd)) {
      interrupt();
      lastSpeechAt = Date.now();
      return again();
    }
    // An announced agent question waiting for its answer (or "no me interrumpas"): handled in the browser.
    if (!get().standby && handleAnnounce(call.rest || text)) {
      addTurn('user', text);
      lastSpeechAt = Date.now();
      return again();
    }
    // Quick screen commands ("cierra eso", "vuelve al bosque", "ponlo de noche"): done here, said back at once.
    const quick = !get().standby ? quickCommand(call.rest || text) : null;
    if (quick) {
      lastSpeechAt = Date.now();
      trace.push({ quick: quick.name, args: quick.args });
      void runQuick(quick).then((r) => {
        // Could not be done here (not found, ambiguous…): the brain takes it, with its tools and questions.
        if (!r.ok) { trace.push({ quickFallback: quick.name }); return submit(call.rest || text, true); }
        addTurn('user', text);
        addTurn('assistant', r.line);
        quickDone = [...quickDone, `«${(call.rest || text).slice(0, 60)}» → ${r.line.slice(0, 80)}`].slice(-3);
        sendWs({ t: 'say', text: r.line });
        again();
      }, () => submit(call.rest || text, true));
      sentFlag = true;
      return;
    }
    if (get().standby) {
      // Standby: only the assistant's name (or a tap) wakes the conversation; everything else is ignored.
      if (!call.called) return again();
      set({ standby: false });
      lastSpeechAt = Date.now();
      if (!call.rest) {
        addTurn('note', 'Te escucho.');
        return again();
      }
      return submit(call.rest, true);
    }
    // Stray sounds: one loose word, or a couple the recogniser itself doubts, are not worth a model turn.
    const n = plain(call.rest).split(' ').filter(Boolean).length;
    if (!call.called && (n <= 1 || (n <= 2 && confidence !== null && confidence < 0.45))) return again();
    if (call.called && !call.rest) {
      lastSpeechAt = Date.now();
      return again();
    }
  }
  submit(call.rest || text, true);
}

export function startConversation(): void {
  if (get().talking) return;
  closing = false;
  reconnects = 0;
  lastSpeechAt = Date.now();
  set({ talking: true, standby: false, error: null });
  void holdScreen();
  clearInterval(heartbeat);
  // Keeps the relay session (and so the context) alive between phrases.
  heartbeat = setInterval(() => sendWs({ t: 'ping' }), 25_000);
  clearInterval(standbyTick);
  standbyTick = setInterval(() => {
    // Quiet for a while: standby. The recogniser stays on only to hear the wake word; nothing reaches the brain.
    if (get().talking && !get().standby && !get().micMuted && !turnOpen && !playing && !get().confirm && Date.now() - lastSpeechAt > STANDBY_MS) {
      set({ standby: true });
      addTurn('note', 'En espera. Toca el micrófono o di «Luna» para seguir.');
    }
  }, 2000);
  if (get().conn === 'ready') listenSoon();
  else connect();
  turnsAtStart = turnSeq;
  startAnnounce({
    say: (text) => { addTurn('assistant', text); sendWs({ t: 'say', text: text.slice(0, 490) }); },
    note: (text) => addTurn('note', text),
    idle: () => !dictatingNow && !turnOpen && !playing && !playlist.length && !get().confirm && !closing && get().conn === 'ready' && Date.now() - lastSpeechAt > 1200 && !get().interim && !sttHasSpeech(),
    live: () => get().talking && !get().standby && !get().micMuted && !closing,
    fresh: () => !get().turns.some((t) => t.id > turnsAtStart && t.role === "user"),
    other: (t) => !!quickCommand(t),
    ask: (t) => { setTimeout(() => submit(t, true), 0); },
  });
}

/** Ends the hands-free conversation: the microphone really stops. `goodbye` = say a short farewell first. */
export function endConversation(goodbye: boolean): void {
  if (!get().talking) return;
  clearTimeout(listenTimer);
  clearTimeout(relisten);
  clearTimeout(reconnectTimer);
  clearInterval(heartbeat);
  clearInterval(standbyTick);
  sttDiscard();
  releaseScreen();
  pendingUtterance = null;
  sttGuardStop();
  stopAnnounce();
  set({ talking: false, standby: false, micMuted: false, interim: '', countdown: null });
  if (goodbye && ws?.readyState === 1) {
    stopSpeaking();
    if (turnOpen) {
      sendWs({ t: 'cancel' });
      turnOpen = false;
    }
    closing = true;
    addTurn('assistant', 'Listo, aquí termino. ¡Hasta luego!');
    sendWs({ t: 'say', text: 'Listo, aquí termino. ¡Hasta luego!' });
    // If no audio ever comes back, still close.
    setTimeout(() => closing && finishClosing(), 7000);
  } else addTurn('note', 'Conversación terminada.');
}

function finishClosing(): void {
  if (!closing) return;
  closing = false;
  set({ phase: 'idle' });
  addTurn('note', 'Conversación terminada. Toca el micrófono para empezar otra.');
  const s = ws;
  ws = null;
  try { s?.close(); } catch { /* ignore */ }
  set({ conn: 'off' });
}

/** Typed input goes through the same goodbye check as speech. */
export function typed(text: string): void {
  if (get().talking && !get().confirm && isClosing(addressed(text).rest || text)) {
    addTurn('user', text.trim());
    return endConversation(true);
  }
  submit(addressed(text).rest || text);
}

/** A tap while in standby (or any deliberate interaction) wakes the conversation. */
export function wake(): void {
  lastSpeechAt = Date.now();
  if (get().standby) set({ standby: false });
  if (get().talking && get().conn !== 'ready') connect();
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!get().talking) return;
    if (document.hidden) {
      // Tab in the background: stop hearing; the screen lock is released by the browser.
      clearTimeout(listenTimer);
      sttGuardStop();
      sttDiscard();
      releaseScreen();
    } else {
      void holdScreen();
      if (get().conn !== 'ready' && !get().standby) connect();
      else listenSoon();
    }
  });
}

/** Deliberate start (tap, hold, or hands-free after playback has ended). Interrupts the assistant. */
export function startListening(mode: 'toggle' | 'hold'): void {
  if (!get().sttAvailable || sttListening() || get().micMuted || dictatingNow) return;
  unlockAudio();
  clearTimeout(relisten);
  stopSpeaking();
  if (turnOpen && !get().confirm) {
    sendWs({ t: 'cancel' });
    turnOpen = false;
  }
  set({ error: null });
  earcon('listen');
  sttStart(mode);
}

/** Second tap, or release of push-to-talk: send what was captured. */
export function stopListening(): void {
  sttRelease();
}
export const listenToggleMode = (): void => sttSetToggle();
export const sendCaptureNow = (): void => sttSendNow();
export const discardCapture = (): void => sttDiscard();
export const isListening = (): boolean => sttListening();

export function setVoiceSetting(patch: Partial<Pick<VoiceState, 'voice' | 'autoListen' | 'mute' | 'pause' | 'mode'>>): void {
  set(patch);
  if (patch.mode !== undefined) {
    safeStorage.set('agents3d.voice.mode', patch.mode);
    if (patch.mode === 'manual') endConversation(false);
  }
  if (patch.pause !== undefined) {
    safeStorage.set('agents3d.voice.pause', patch.pause);
    setPauseMs(PAUSE_MS[patch.pause]);
  }
  if (patch.voice !== undefined) safeStorage.set('agents3d.voice.voice', patch.voice);
  if (patch.autoListen !== undefined) safeStorage.set('agents3d.voice.auto', patch.autoListen ? '1' : '0');
  if (patch.mute !== undefined) {
    safeStorage.set('agents3d.voice.mute', patch.mute ? '1' : '0');
    if (patch.mute) stopSpeaking();
  }
  sendWs({ t: 'config', voice: get().voice, mute: get().mute });
}

export function interrupt(): void {
  cancelConfirm();
  stopSpeaking();
  if (turnOpen) {
    sendWs({ t: 'cancel' });
    turnOpen = false;
  }
  if (!get().confirm) set({ phase: 'idle' });
}
