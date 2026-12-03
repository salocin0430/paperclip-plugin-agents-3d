// Turning what was *said* into real things: ticket keys from speech ("acme ochocientos setenta y cuatro",
// "tar 578") and fuzzy matching of agent / project names. Ambiguity is reported, never guessed.
const UNITS: Record<string, number> = {
  cero: 0, un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
  once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19,
  veinte: 20, veintiun: 21, veintiuno: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29,
  treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
  cien: 100, ciento: 100, doscientos: 200, trescientos: 300, cuatrocientos: 400, quinientos: 500, seiscientos: 600, setecientos: 700, ochocientos: 800, novecientos: 900,
};

export const plain = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ\s-]/g, ' ').replace(/\s+/g, ' ').trim();

/** Reads a number from the start of `words` (digits, Spanish number words, or digits spoken one by one). */
function readNumber(words: string[]): { value: number; used: number } | null {
  let i = 0;
  // "8 7 4" or "874"
  let digits = '';
  while (i < words.length && /^\d+$/.test(words[i]!)) digits += words[i++];
  if (digits) return { value: Number(digits), used: i };
  let total = 0, current = 0, used = 0, singles: number[] = [], allSingles = true;
  for (; i < words.length; i++) {
    const w = words[i]!;
    if (w === 'y' && used > 0 && i + 1 < words.length && words[i + 1]! in UNITS) continue;
    if (w === 'mil') { total += (current || 1) * 1000; current = 0; used = i + 1; allSingles = false; continue; }
    if (!(w in UNITS)) break;
    const v = UNITS[w]!;
    if (v < 10) singles.push(v); else allSingles = false;
    current += v;
    used = i + 1;
  }
  if (!used) return null;
  // "ocho siete cuatro" means 874, not 19.
  if (allSingles && singles.length > 1) return { value: Number(singles.join('')), used };
  return { value: total + current, used };
}

/** Rewrites spoken ticket references into real keys: "la acme ochocientos setenta y cuatro" → "la ACME-874". */
export function normaliseKeys(text: string, companyKeys: string[]): string {
  if (!companyKeys.length) return text;
  const tokens = text.split(/(\s+)/);
  const words = tokens.filter((t) => !/^\s+$/.test(t));
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const raw = words[i]!;
    const m = /^([A-Za-zÁÉÍÓÚáéíóúñÑ]{2,6})-?(\d+)?([.,;:!?]*)$/.exec(raw);
    const key = m ? companyKeys.find((k) => k.toLowerCase() === plain(m[1]!)) : undefined;
    if (!key || !m) { out.push(raw); continue; }
    if (m[2]) { out.push(`${key}-${Number(m[2])}${m[3] ?? ''}`); continue; }
    const rest = words.slice(i + 1, i + 9).map((w) => plain(w));
    const n = readNumber(rest.map((w) => w.replace(/[.,;:!?]+$/, '')));
    if (!n || n.value <= 0) { out.push(raw); continue; }
    const tail = /[.,;:!?]+$/.exec(words[i + n.used]!)?.[0] ?? '';
    out.push(`${key}-${n.value}${tail}`);
    i += n.used;
  }
  return out.join(' ');
}

export type Match<T> = { ok: true; item: T } | { ok: false; reason: 'none' | 'ambiguous'; options: string[] };

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

/** Exact → prefix → contains → small typo distance. More than one candidate at the best level is ambiguous. */
export function fuzzy<T>(query: string, items: T[], nameOf: (t: T) => string): Match<T> {
  const q = plain(query);
  if (!q) return { ok: false, reason: 'none', options: items.slice(0, 6).map(nameOf) };
  const named = items.map((item) => ({ item, name: plain(nameOf(item)) }));
  const levels: Array<(n: string) => boolean> = [
    (n) => n === q,
    (n) => n.startsWith(q) || q.startsWith(n),
    (n) => n.includes(q) || q.includes(n),
    (n) => n.split(' ').some((w) => distance(w, q) <= (q.length > 5 ? 2 : 1)) || distance(n, q) <= 2,
  ];
  for (const test of levels) {
    const hits = named.filter((x) => test(x.name));
    if (hits.length === 1) return { ok: true, item: hits[0]!.item };
    if (hits.length > 1) return { ok: false, reason: 'ambiguous', options: hits.slice(0, 6).map((h) => nameOf(h.item)) };
  }
  return { ok: false, reason: 'none', options: items.slice(0, 8).map(nameOf) };
}

/** A clear spoken yes for the confirmation card. Anything hedged ("sí, pero…") is not a yes. */
export function isClearYes(text: string): boolean {
  const t = plain(text);
  if (!t || t.split(' ').length > 5) return false;
  if (/\b(no|pero|espera|espere|mejor|cancel\w*|todavia|aun)\b/.test(t)) return false;
  return /^(si|claro|confirmo|confirmado|confirmar|confirma|dale|hagale|hagalo|hazlo|de una|listo|correcto|adelante|afirmativo|ok|okay|vale)\b/.test(t);
}

/** A short, unmistakable no. */
export function isClearNo(text: string): boolean {
  const t = plain(text);
  return !!t && t.split(' ').length <= 3 && /^(no|nop|negativo|cancela|cancelar|cancelalo|mejor no|para|espera)\b/.test(t);
}

export const ASSISTANT_NAME = 'Luna';
const FILLERS = /\b(luna|bueno|listo|ya|pues|ok|okay|gracias|muchas gracias|por favor|por ahora|por hoy|entonces|eso|si)\b/g;
const CLOSING = /^(terminemos|terminamos|terminar|termina|terminar la conversacion|termina la conversacion|es todo|seria todo|eso es todo|eso seria todo|nada mas|no mas|hasta luego|hasta pronto|hasta manana|chao|chau|adios|nos vemos|cierra el chat|cerrar el chat|cierra la conversacion|fin de la conversacion|fin|hablamos luego|hablamos despues|dejemos asi|dejemoslo asi)$/;

/** True only when the whole utterance is essentially a goodbye ("listo Luna, eso es todo, gracias"). */
export function isClosing(text: string): boolean {
  const t = plain(text);
  if (!t || t.split(' ').length > 8) return false;
  if (CLOSING.test(t)) return true;
  const core = t.replace(FILLERS, ' ').replace(/\s+/g, ' ').trim();
  // "eso es todo" loses its "eso" to the filler list: accept the remainder too.
  return CLOSING.test(core) || /^(es todo|seria todo|todo)$/.test(core) && /\b(eso es todo|eso seria todo|es todo|seria todo)\b/.test(t);
}

/** "Luna, ¿qué está bloqueado?" → { called: true, rest: "¿qué está bloqueado?" }. */
export function addressed(text: string): { called: boolean; rest: string } {
  const m = /^\s*(?:oye|hola|hey|ey)?[\s,]*luna\b[\s,.:;!¡¿?]*/i.exec(text);
  return m ? { called: true, rest: text.slice(m[0].length).trim() } : { called: false, rest: text.trim() };
}
