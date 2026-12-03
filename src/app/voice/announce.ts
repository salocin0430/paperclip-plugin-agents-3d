// Voice B: in conversation mode Luna announces agents' new questions and confirmations as they arrive (from
// the live attention feed, client-side), reads them with numbered options, takes the answer by voice
// ("la segunda", an option's words, several for multi-select, "otra respuesta: …"), reads back the exact
// answer and sends it ONLY after a clear yes. A set of several questions is gone through one question at a
// time; all answers are collected, read back together and sent once. Everything here runs in the browser
// with the owner's session; option ids are validated against the interaction before anything is sent.
// Nothing reaches the relay's model: question text is untrusted and only ever spoken back.
import { getOps } from '../ops/api';
import { useOps } from '../ops/state';
import type { OpsInteraction, OpsPending, QuestionAnswer } from '../ops/types';
import { useStore } from '../state/store';
import { flags, safeStorage } from '../util/env';
import { isClearNo, isClearYes, normaliseKeys, plain } from './resolve';
import { ackReply, bindAnnouncer, chunks, deferReply, firstSentences, lastWatchKey, markAnnounced, nextReply, openReply, speakable, unwatch, watchByKey, watchFromNow, type Watch } from './watch';

export interface AnnounceHooks {
  /** Speak (and show) a line as Luna. */
  say(text: string): void;
  /** Show a line without speaking it. */
  note(text: string): void;
  /** True when nothing is playing, no turn is open and the owner has been quiet for a moment. */
  idle(): boolean;
  /** In a hands-free conversation (and not in standby / mic muted). */
  live(): boolean;
  /** The owner has not said anything yet in this conversation. */
  fresh(): boolean;
  /** The phrase is something else the app handles (a screen command): let it through instead of "no te entendí". */
  other?(text: string): boolean;
  /** Hand a (rewritten) request to the brain, e.g. "respóndele que …" → a normal confirmed comment. */
  ask?(text: string): void;
}

interface Opt { id: string; label: string; freeText?: boolean }
interface Q { id: string; prompt: string; multi: boolean; allowOther: boolean; required: boolean; options: Opt[] }
interface QAns { optionIds: string[]; otherText?: string }
type Answer = { kind: 'answers'; list: QAns[] } | { kind: 'accept' } | { kind: 'reject'; reason: string };
interface Current {
  p: OpsPending;
  it: OpsInteraction;
  /** What "repite" says: the current question (or the read-back). */
  speech: string;
  qs: Q[];
  /** Question being asked. */
  qi: number;
  got: Array<QAns | null>;
  /** ask = waiting for an answer; confirm = read back, waiting for the yes; fix = which question to change. */
  stage: 'ask' | 'confirm' | 'fix';
  /** Re-answering one question after the read-back: go straight back to the read-back. */
  fixing: boolean;
  answer: Answer | null;
}

const ENABLED_KEY = 'agents3d.voice.announce';
export const announceEnabled = (): boolean => safeStorage.get(ENABLED_KEY) !== '0';
export const setAnnounceEnabled = (on: boolean): void => safeStorage.set(ENABLED_KEY, on ? '1' : '0');

let hooks: AnnounceHooks | null = null;
let unsub: (() => void) | null = null;
const seen = new Set<string>();
let queue: OpsPending[] = [];
const later = new Map<string, number>(); // "después": one reminder at this time
let cur: Current | null = null;
let dnd = false;
let headsUp = false;
let busy = false;
let tick: ReturnType<typeof setInterval> | undefined;
let intro: { n: number; at: number } | null = null;
/** An announced agent reply (walkie-talkie) waiting for «léemela», «ábrela», «después», «respóndele que …». */
let rcur: { w: Watch; key: string; speech: string; stage: 'ask' | 'read'; at: number } | null = null;
let replyHeadsUp = false;

/** Test/debug view. */
export const announceState = () => ({ reply: rcur ? { key: rcur.key, stage: rcur.stage } : null, active: !!cur, stage: cur?.stage ?? null, id: cur?.it.id ?? null, qi: cur?.qi ?? null, questions: cur?.qs.length ?? 0, queued: queue.map((q) => q.interactionId), dnd, later: [...later.keys()] });
/** An announced question is waiting for the owner's answer. */
export const announceActive = (): boolean => !!cur || !!rcur;

const md = (s: string | null | undefined) => (s ?? '').replace(/[*_`#>~]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 300);
const agentName = (id: string | null) => useStore.getState().data?.agents.find((a) => a.id === id)?.name ?? 'Un agente';
const ORD = ['primera', 'segunda', 'tercera', 'cuarta', 'quinta', 'sexta', 'septima', 'octava', 'novena', 'decima'];
const NUM = ['uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez'];
const ORDM = ['primero', 'segundo', 'tercero', 'cuarto', 'quinto', 'sexto', 'septimo', 'octavo', 'noveno', 'decimo'];
const ORD_ES = ['primera', 'segunda', 'tercera', 'cuarta', 'quinta', 'sexta', 'séptima', 'octava', 'novena', 'décima'];

function answerable(it: OpsInteraction): boolean {
  if (it.status !== 'pending' || flags.readonly) return false;
  if (it.kind === 'ask_user_questions') return questionsOf(it).length > 0;
  if (it.kind === 'request_confirmation') return !it.payload.toolAction && !it.payload.secretProposal && !it.payload.connectionAuthorization;
  return false;
}
function questionsOf(it: OpsInteraction): Q[] {
  const qs = (it.payload as { questions?: Array<Record<string, unknown>> }).questions;
  if (!Array.isArray(qs)) return [];
  const out: Q[] = [];
  for (const q of qs) {
    if (!q || typeof q.id !== 'string') return [];
    const options = (Array.isArray(q.options) ? q.options : []).filter((o): o is Opt => !!o && typeof (o as Opt).id === 'string' && typeof (o as Opt).label === 'string');
    out.push({ id: q.id, prompt: md(String(q.prompt ?? '')), multi: q.selectionMode === 'multi', required: !!q.required, allowOther: !!q.allowOther || options.some((o) => o.freeText), options: options.filter((o) => !o.freeText) });
  }
  return out;
}

/** One question, read aloud. In a set it says "Pregunta 2 de 3". */
function askLine(qs: Q[], i: number): string {
  const q = qs[i]!;
  const opts = q.options.slice(0, 8).map((o, n) => `${n + 1}, ${md(o.label)}`).join('; ');
  const head = qs.length > 1 ? `Pregunta ${i + 1} de ${qs.length}${q.required ? '' : ', opcional (puedes decir «paso»)'}: ` : '';
  return `${head}${q.prompt}${opts ? ` Opciones: ${opts}.` : ''}${q.multi ? ' Puedes elegir varias.' : ''}${q.allowOther ? ' También puedes decir «otra respuesta» y lo que quieras.' : ''}`;
}

function compose(p: OpsPending, it: OpsInteraction): { speech: string; qs: Q[]; answerable: boolean } {
  const who = agentName(it.createdByAgentId ?? p.createdByAgentId);
  const where = p.issueKey ? ` en ${p.issueKey}` : '';
  if (!answerable(it)) {
    return { speech: `${who} dejó una petición${where} (${md(it.title) || it.kind}). Esa se responde en pantalla o en Paperclip; di «ábrela» si quieres verla.`, qs: [], answerable: false };
  }
  if (it.kind === 'request_confirmation') {
    const pl = it.payload as { prompt?: string; acceptLabel?: string; rejectLabel?: string };
    return { speech: `${who} pide una confirmación${where}: ${md(pl.prompt)}. ¿Acepto («${md(pl.acceptLabel) || 'sí'}») o rechazo («${md(pl.rejectLabel) || 'no'}»)?`, qs: [], answerable: true };
  }
  const qs = questionsOf(it);
  if (qs.length > 1) {
    return { speech: `${who} te hizo ${qs.length} preguntas${where}. Te las leo una por una y al final te repito todo antes de enviar. ${askLine(qs, 0)}`, qs, answerable: true };
  }
  return { speech: `${who} te pregunta${where}: ${askLine(qs, 0)}`, qs, answerable: true };
}

/** Option indexes named in the phrase: ordinals, numbers, or the option's own words. */
function pickOptions(text: string, q: Q): number[] {
  const t = ` ${plain(text)} `;
  const hit = new Set<number>();
  q.options.forEach((_, i) => {
    if (t.includes(` ${ORD[i]} `) || t.includes(` ${ORDM[i]} `) || new RegExp(` (la |el |opcion |numero )?(${i + 1}|${NUM[i]}) `).test(t)) hit.add(i);
  });
  q.options.forEach((o, i) => {
    const words = plain(o.label).split(' ').filter((w) => w.length > 2);
    if (words.length && words.every((w) => t.includes(` ${w} `))) hit.add(i);
  });
  return [...hit].sort((a, b) => a - b);
}

/** "la segunda", "la pregunta 2", "cambia la tercera" → index of a question in the set, or -1. */
function questionIndex(text: string, n: number): number {
  const t = ` ${plain(text)} `;
  const hits: number[] = [];
  for (let i = 0; i < n; i++) if (t.includes(` ${ORD[i]} `) || t.includes(` ${ORDM[i]} `) || new RegExp(` (pregunta |numero |la |el )(${i + 1}|${NUM[i]}) `).test(t)) hits.push(i);
  if (/ (ultima|ultimo) /.test(t)) hits.push(n - 1);
  return new Set(hits).size === 1 ? hits[0]! : -1;
}

function speak(text: string): void { hooks?.say(text); }

function answerText(q: Q, a: QAns): string {
  const labels = a.optionIds.map((id) => md(q.options.find((o) => o.id === id)?.label));
  const parts = [...labels, ...(a.otherText ? [`otra respuesta: ${a.otherText}`] : [])];
  return parts.length ? `«${parts.join(' y ')}»` : 'sin respuesta';
}

function readBack(a: Answer): string {
  const c = cur!;
  const who = agentName(c.it.createdByAgentId);
  const where = c.p.issueKey ? ` en ${c.p.issueKey}` : '';
  if (a.kind === 'accept') return `Voy a aceptar la petición de ${who}${where}. ¿La envío?`;
  if (a.kind === 'reject') return `Voy a rechazar la petición de ${who}${where}${a.reason ? ` con el motivo: ${a.reason}` : ''}. ¿Lo envío?`;
  if (c.qs.length === 1) {
    const one = answerText(c.qs[0]!, a.list[0]!);
    return `Voy a responder ${one} a la pregunta de ${who}${where}. ¿Lo envío?`;
  }
  const each = c.qs.map((q, i) => `a la ${ORD_ES[i] ?? `número ${i + 1}`}, ${answerText(q, a.list[i]!)}`).join('; ');
  return `Voy a responder las ${c.qs.length} preguntas de ${who}${where}: ${each}. ¿Lo envío?`;
}

async function send(): Promise<void> {
  const c = cur;
  if (!c?.answer || busy) return;
  busy = true;
  try {
    const ops = await getOps();
    // Never send on stale data: the interaction must still be pending, with the same questions and options.
    const fresh = (await ops.interactions(c.p.issueId)).find((i) => i.id === c.it.id);
    if (!fresh || fresh.status !== 'pending') { speak('Esa pregunta ya no está pendiente; no envié nada.'); cur = null; return; }
    const a = c.answer;
    if (a.kind === 'answers') {
      const now = questionsOf(fresh);
      const valid = now.length === c.qs.length && c.qs.every((q, i) => {
        const f = now[i]!;
        const ids = new Set(f.options.map((o) => o.id));
        const ans = a.list[i]!;
        return f.id === q.id && ans.optionIds.every((id) => ids.has(id)) && (f.multi || ans.optionIds.length <= 1) && (!ans.otherText || f.allowOther) && (!f.required || ans.optionIds.length > 0 || !!ans.otherText);
      });
      if (!valid) { speak('Las preguntas o sus opciones cambiaron; no envié nada. Ábrela en pantalla.'); cur = null; return; }
      // Same payload as the panel's form: one entry per question, in order.
      const payload: QuestionAnswer[] = c.qs.map((q, i) => ({ questionId: q.id, optionIds: a.list[i]!.optionIds, ...(a.list[i]!.otherText ? { otherText: a.list[i]!.otherText } : {}) }));
      await ops.respondInteraction(c.p.issueId, fresh.id, payload);
    } else if (a.kind === 'accept') await ops.acceptInteraction(c.p.issueId, fresh.id);
    else await ops.rejectInteraction(c.p.issueId, fresh.id, a.reason || 'Rechazado por voz');
    useOps.setState((s) => ({ pending: s.pending.filter((x) => x.interactionId !== fresh.id) }));
    cur = null;
    speak(queue.length ? 'Listo, enviado. Hay otra pendiente; te la leo cuando quieras, o seguimos con lo que estábamos.' : 'Listo, enviado. Seguimos con lo que estábamos.');
  } catch (e) {
    speak(`No se pudo enviar: ${e instanceof Error ? e.message.slice(0, 120) : 'error'}. No se envió nada.`);
    if (cur) { cur.stage = cur.qs.length > 1 ? 'fix' : 'ask'; cur.answer = null; }
  } finally {
    busy = false;
  }
}

/** All questions answered (or one re-answered after the read-back): read everything back and wait for the yes. */
function toConfirm(c: Current): void {
  c.fixing = false;
  c.answer = { kind: 'answers', list: c.got.map((x) => x ?? { optionIds: [] }) };
  c.stage = 'confirm';
  c.speech = readBack(c.answer);
  speak(c.speech);
}

function askQuestion(c: Current, i: number, prefix = ''): void {
  c.qi = i;
  c.stage = 'ask';
  c.speech = askLine(c.qs, i);
  speak(`${prefix}${c.speech}`);
}

const FIX_HELP = 'Dime qué pregunta cambio («la primera», «la segunda»…), «empieza de nuevo», «después» o «sáltala».';

/**
 * The owner's words while an announcement is open (or DND commands at any time). Returns true when the
 * phrase was handled here and must not reach the brain.
 */
export function handleAnnounce(text: string): boolean {
  if (!hooks) return false;
  const t = plain(text);
  if (watchCommand(text, t)) return true;
  if (rcur && !cur) { const r = replyWords(text, t); if (r) return true; }
  if (/^(no me interrumpas|no me molestes|no me avises|no me avises mas|sin avisos)\b/.test(t)) {
    dnd = true; speak('Vale, no te interrumpo con preguntas nuevas. Di «ya puedes avisarme» cuando quieras.'); return true;
  }
  if (/^(ya puedes avisarme|avisame otra vez|ya me puedes avisar|vuelve a avisarme)\b/.test(t)) {
    dnd = false; speak(queue.length ? `Listo. Tienes ${queue.length} pendiente${queue.length > 1 ? 's' : ''}; te leo la primera.` : 'Listo, te aviso cuando llegue algo.'); setTimeout(tryAnnounce, 50); return true;
  }
  const c = cur;
  if (!c) return false;
  const multi = c.qs.length > 1;
  if (c.stage === 'confirm') {
    if (isClearYes(text)) { void send(); return true; }
    c.answer = null;
    if (!multi) {
      c.stage = 'ask';
      speak(isClearNo(text) ? 'No lo envío. ¿Qué respondo? También puedes decir «después» o «sáltala».' : 'No lo envié. Dime de nuevo la respuesta, o «después».');
      return true;
    }
    // "cambia la segunda" straight away, or a no → which one to change.
    const qi = /^(cambia|corrige|cambiame|no)\b/.test(t) ? questionIndex(text, c.qs.length) : -1;
    if (qi >= 0) { c.fixing = true; askQuestion(c, qi, 'Vale. '); return true; }
    c.stage = 'fix';
    speak(`No lo envío. ${FIX_HELP}`);
    return true;
  }
  if (/^(repite|repitela|repitemela|otra vez|como dijiste|que dijo)\b/.test(t)) { speak(c.speech); return true; }
  if (/^(despues|luego|mas tarde|ahorita no|ahora no|en un rato)\b/.test(t)) {
    if (!later.has(c.it.id)) later.set(c.it.id, Date.now() + LATER_MS());
    queue = queue.filter((q) => q.interactionId !== c.it.id);
    cur = null; speak('Vale, te la recuerdo en un rato.'); return true;
  }
  // In a set, "siguiente" means the next question, not "skip the whole thing".
  if (/^(saltala|salta|ignorala|dejala|dejala pendiente|no la respondas)\b/.test(t) || (!multi && /^siguiente\b/.test(t))) {
    queue = queue.filter((q) => q.interactionId !== c.it.id);
    later.delete(c.it.id);
    cur = null; speak('La dejo pendiente en tu bandeja.'); return true;
  }
  if (/^(abrela|abre la|muestramela|ensenamela|abrela en pantalla)\b/.test(t)) {
    if (c.p.issueKey) useStore.getState().selectTicket(c.p.issueKey);
    queue = queue.filter((q) => q.interactionId !== c.it.id);
    cur = null; speak('Te la abrí en pantalla.'); return true;
  }
  if (!answerable(c.it)) {
    if (hooks.other?.(text)) return false;
    speak('Esa no la puedo responder por voz. Di «ábrela», «después» o «sáltala».'); return true;
  }
  if (c.stage === 'fix') {
    if (/^(empieza de nuevo|empecemos de nuevo|desde el principio|otra vez todo|de nuevo|todas otra vez)\b/.test(t)) {
      c.got = c.qs.map(() => null); c.fixing = false; askQuestion(c, 0, 'Vale, desde el principio. '); return true;
    }
    const qi = questionIndex(text, c.qs.length);
    if (qi >= 0) { c.fixing = true; askQuestion(c, qi); return true; }
    if (hooks.other?.(text)) return false;
    speak(FIX_HELP);
    return true;
  }
  if (c.it.kind === 'request_confirmation') {
    let a: Answer | null = null;
    if (/^(acepta|aceptala|aceptalo|acepto|aprueba|apruebala|apruebalo|si|dale|de acuerdo|hazlo|confirmo)\b/.test(t)) a = { kind: 'accept' };
    else if (/^(rechaza|rechazala|rechazalo|no|niegala|no la aceptes)\b/.test(t)) a = { kind: 'reject', reason: text.replace(/^\s*\S+\s*(porque|por que|motivo:?)?\s*/i, '').trim().slice(0, 300) };
    if (!a) {
      if (hooks.other?.(text)) return false;
      speak('No te entendí. Di «acepta», «rechaza» y el motivo, «después» o «sáltala».');
      return true;
    }
    c.answer = a;
    c.stage = 'confirm';
    c.speech = readBack(a);
    speak(c.speech);
    return true;
  }
  const q = c.qs[c.qi]!;
  if (multi && c.qi > 0 && /^(la anterior|anterior|atras|vuelve a la anterior|regresa a la anterior|la pregunta anterior)$/.test(t)) { askQuestion(c, c.qi - 1); return true; }
  let ans: QAns | null = null;
  if (/^(paso|ninguna|ninguno|nada|sin respuesta|no aplica|en blanco|dejala en blanco|siguiente|siguiente pregunta|no se|ninguna de esas)$/.test(t)) {
    if (q.required) { speak('Esa es obligatoria; dime una opción por su número.'); return true; }
    ans = { optionIds: [] };
  } else {
    const other = /^(?:otra respuesta|otra|otro|respuesta libre)[:,]?\s+(.+)$/i.exec(text.trim().replace(/^luna[,\s]+/i, ''));
    if (other && q.allowOther) ans = { optionIds: [], otherText: other[1]!.trim().slice(0, 500) };
    else {
      const idx = pickOptions(text, q);
      if (idx.length === 1 || (idx.length > 1 && q.multi)) ans = { optionIds: idx.map((i) => q.options[i]!.id) };
      else if (idx.length > 1) { speak('Esa pregunta admite una sola opción y oí varias. ¿Cuál de ellas?'); return true; }
    }
  }
  if (!ans) {
    if (hooks.other?.(text)) return false;
    speak('No te entendí la respuesta. Dime el número de la opción, «repite», «después» o «sáltala».');
    return true;
  }
  c.got[c.qi] = ans;
  if (c.fixing || c.qi + 1 >= c.qs.length) toConfirm(c);
  else askQuestion(c, c.qi + 1, 'Anotado. ');
  return true;
}


let LATER = 4 * 60_000;
const LATER_MS = () => LATER;

/* ───────────── walkie-talkie: agent replies to the owner's comments ───────────── */

const ticketKeyIn = (text: string): string | null => {
  const st = useStore.getState();
  const keys = st.data ? [st.data.company.key] : st.companies.map((c) => c.key);
  const m = /\b([A-Z][A-Z0-9]*-\d+)\b/.exec(normaliseKeys(text, keys).toUpperCase());
  return m ? m[1]! : null;
};

/** "avísame cuando responda TechLead en la ACME-935" / "ya no me avises de esa". Handled here, no brain turn. */
function watchCommand(text: string, t: string): boolean {
  const stop = /\b(ya no me avises|no me avises|deja de avisarme|deja de vigilar|ya no vigiles|no vigiles)\b/.test(t) && (!!ticketKeyIn(text) || /\b(de esa|de ese|de eso|de esa respuesta|de la respuesta|cuando responda|del ticket|de ese ticket)\b/.test(t));
  const start = !stop && /\b(avisame|me avisas|me avisa|aviseme|dime|cuentame)\b.*\b(cuando|si|apenas|en cuanto)\b.*\b(responda|conteste|responden|contesten|escriba|comente|diga algo)\b/.test(t);
  if (!stop && !start) return false;
  const st = useStore.getState();
  const key = ticketKeyIn(text) ?? (/\b(esa|ese|eso|la misma|el mismo)\b/.test(t) || stop ? rcur?.key ?? lastWatchKey() : null) ?? st.ticketKey;
  if (stop) {
    const w = key ? watchByKey(key) : undefined;
    if (!w) return !!(key && (speak(`No estaba vigilando ${key}.`), true));
    unwatch(w.issueId);
    if (rcur?.w.issueId === w.issueId) rcur = null;
    speak(`Listo, ya no te aviso de ${w.key}.`);
    return true;
  }
  const tk = key ? st.data?.ticketByKey.get(key) : undefined;
  if (!tk) return false; // another company or no ticket: the brain asks (vigilar_respuesta)
  if (useOps.getState().auth !== 'in') { speak('Sin sesión de Paperclip no puedo vigilar respuestas.'); return true; }
  void watchFromNow(tk.id, tk.key, tk.assigneeAgentId).then((w) => speak(`Listo, vigilo ${w.key}: te aviso cuando ${w.who ?? 'el agente'} responda.`), () => speak('No pude dejarla vigilada; no te puedo avisar.'));
  return true;
}

function replyLine(w: Watch): string {
  const r = w.reply!;
  const full = speakable(r.body);
  const first = firstSentences(full) || 'dejó un comentario sin texto legible';
  const more = full.length > first.length + 15;
  return `${w.away ? 'Mientras no estabas, ' : ''}${r.who} respondió en la ${w.key}: ${first}${/[.!?…]$/.test(first) ? '' : '.'} ${more ? '¿Te la leo completa o la abro?' : '¿La abro, o le respondes algo?'}`;
}

/** The owner's words while an announced reply is open. Falls through (false) for anything else. */
function replyWords(text: string, t: string): boolean {
  const r = rcur!;
  const w = r.w;
  const reply = w.reply!;
  const done = () => { ackReply(w.issueId); };
  const answer = /^(respondele|contestale|dile|escribele|responde|contesta|comentale)\b/.test(t);
  if (answer) {
    const said = text.trim().replace(/^luna[,\s]+/i, '').replace(/^\S+\s*(a\s+\S+\s+)?[,:]?\s*(que\s+)?/i, '').trim();
    rcur = null;
    done();
    if (!said) { speak(`¿Qué le respondo a ${reply.who}?`); return true; }
    // The normal confirmed write: the brain proposes `comentar`, the card asks, the watch is re-armed on send.
    hooks?.ask?.(`Comenta en ${w.key}, respondiendo a ${reply.who}: ${said}`);
    return true;
  }
  if (/^(si |dale )?(resumela|resume|resumemela|hazme un resumen|un resumen)\b/.test(t)) {
    rcur = null;
    done();
    hooks?.ask?.(`Resúmeme la última respuesta de ${reply.who} en ${w.key} (usa ver_respuesta).`);
    return true;
  }
  if (/^(si |dale )?(leemela|leela|lee(la)? completa|leemela completa|completa|lee|leela toda|toda)\b/.test(t) || (r.stage === 'ask' && /^(si|dale|bueno)$/.test(t))) {
    const parts = chunks(speakable(reply.body));
    parts.slice(0, 2).forEach((p) => speak(p));
    if (parts.length > 2) speak('Es larga; ahí va lo principal. Si quieres te la resumo, o di «ábrela» para verla entera.');
    done();
    rcur = { ...r, stage: 'read', at: Date.now() };
    return true;
  }
  if (/^(abrela|abre la|abrelo|muestramela|ensenamela|abrela en pantalla|abre el ticket|abrir)\b/.test(t)) {
    openReply(w);
    rcur = null;
    done();
    speak('Te la abrí en pantalla.');
    return true;
  }
  if (r.stage === 'ask' && /^(despues|luego|mas tarde|ahorita no|ahora no|en un rato)\b/.test(t)) {
    deferReply(w.issueId, LATER_MS());
    rcur = null;
    speak('Vale, te la recuerdo en un rato.');
    return true;
  }
  if (r.stage === 'ask' && /^(repite|repitela|otra vez|como dijiste|que dijo)\b/.test(t)) { speak(r.speech); return true; }
  if (/^(vale|listo|ok|okay|gracias|bueno|perfecto|entendido|no|nada|no gracias|dejala|sigue|sigamos)$/.test(t)) {
    rcur = null;
    done();
    speak('Listo.');
    return true;
  }
  // Something else: she told him; he moved on. Done with it, and the phrase goes on as usual.
  rcur = null;
  done();
  return false;
}

function announceReply(): boolean {
  const w = nextReply();
  if (!w) return false;
  const speech = replyLine(w);
  markAnnounced(w.issueId);
  rcur = { w, key: w.key, speech, stage: 'ask', at: Date.now() };
  speak(speech);
  return true;
}

/** Announce the next queued question when the conversation is in a natural gap. */
export function tryAnnounce(): void {
  if (rcur?.stage === 'read' && Date.now() - rcur.at > 60_000) rcur = null;
  if (!hooks || cur || rcur || busy || !announceEnabled() || dnd || !hooks.live() || !hooks.idle()) return;
  // How many things are waiting: said once, only into the first quiet moment — never over him if he starts talking.
  if (intro) {
    if (!hooks.fresh()) intro = null;
    else if (Date.now() >= intro.at) { const n = intro.n; intro = null; speak(`Para empezar: tienes ${n} ${n === 1 ? 'cosa' : 'cosas'} esperando tu respuesta. Te aviso si llega algo nuevo.`); return; }
  }
  const now = Date.now();
  for (const [id, at] of later) {
    if (at > now) continue;
    later.delete(id);
    const p = useOps.getState().pending.find((x) => x.interactionId === id);
    if (p) queue.unshift(p);
  }
  const p = queue.shift();
  if (!p) { announceReply(); return; }
  busy = true;
  void getOps().then((o) => o.interactions(p.issueId)).then((list) => {
    busy = false;
    const it = list.find((i) => i.id === p.interactionId);
    if (!it || it.status !== 'pending') return tryAnnounce();
    if (!hooks?.live()) { queue.unshift(p); return; }
    const c = compose(p, it);
    cur = { p, it, speech: c.speech, qs: c.qs, qi: 0, got: c.qs.map(() => null), stage: 'ask', fixing: false, answer: null };
    speak(c.speech);
  }, () => { busy = false; });
}

/** Conversation started: remember what is already pending, say how many, then watch the live feed. */
export function startAnnounce(h: AnnounceHooks): void {
  stopAnnounce();
  hooks = h;
  const ms = Number(new URLSearchParams(location.search).get('laterMs'));
  if (ms > 0) LATER = ms;
  const pending = useOps.getState().pending;
  for (const p of pending) seen.add(p.interactionId);
  intro = announceEnabled() && pending.length && useOps.getState().auth === 'in' ? { n: pending.length, at: Date.now() + 5000 } : null;
  unsub = useOps.subscribe((s, prev) => {
    if (s.pending === prev.pending) return;
    const fresh = s.pending.filter((p) => !seen.has(p.interactionId));
    if (!fresh.length) return;
    for (const p of fresh) { seen.add(p.interactionId); queue.push(p); }
    if (!announceEnabled() || dnd) return;
    if (hooks?.idle() && !cur) tryAnnounce();
    else if (!headsUp && hooks?.live()) {
      // Busy (she is talking or a turn is running): a short heads-up now, the question at the next gap.
      headsUp = true;
      setTimeout(() => { headsUp = false; }, 30_000);
      hooks?.note(`Llegó una pregunta nueva de ${agentName(fresh[0]!.createdByAgentId)}${fresh[0]!.issueKey ? ` (${fresh[0]!.issueKey})` : ''}: te la leo en la próxima pausa.`);
    }
  });
  // Agent replies to watched tickets: same gap logic; a heads-up when she is busy.
  bindAnnouncer(() => !!hooks?.live(), (w) => {
    if (!announceEnabled() || dnd) return;
    if (hooks?.idle() && !cur && !rcur) tryAnnounce();
    else if (!replyHeadsUp && hooks?.live()) {
      replyHeadsUp = true;
      setTimeout(() => { replyHeadsUp = false; }, 30_000);
      hooks?.note(`${w.reply?.who ?? 'Un agente'} respondió en ${w.key}: te lo cuento en la próxima pausa.`);
    }
  });
  tick = setInterval(tryAnnounce, 1500);
}

export function stopAnnounce(): void {
  bindAnnouncer(() => false, null);
  // An announced reply he never answered: it was said, so it is done.
  if (rcur) ackReply(rcur.w.issueId);
  rcur = null;
  unsub?.();
  unsub = null;
  clearInterval(tick);
  hooks = null;
  cur = null;
  queue = [];
  later.clear();
  seen.clear();
  dnd = false;
  busy = false;
  intro = null;
}

// Debug / test hook (no secrets): state, and "forget" an id so a test can re-announce an existing request.
(window as unknown as Record<string, unknown>).__agents3dAnnounce = { state: announceState, forget: (id: string) => seen.delete(id) };
