// Hands-free shortcuts that need no thinking: closing panels, going back to the forest or into a company,
// a project or a ticket, the inbox, documents and deliverables, day/night and the speed of the day, and
// "el segundo" right after Luna offered several matches. Recognised in the browser only when the phrase is
// unambiguous, and run through the same screen tools Luna uses, so they answer at once and cost no model
// turn. Anything else — or a shortcut whose tool could not do it — goes to the brain as usual.
import { useStore } from '../state/store';
import { normaliseKeys, plain } from './resolve';
import { companyKeys, pendingChoices, runChoice, runRead } from './tools';

export interface Quick { name: string; args: Record<string, unknown> }

const CLOSE: Record<string, string> = {
  eso: '', esto: '', 'el panel': '', panel: '', todo: 'todo', 'el documento': 'documento', 'el visor': 'documento', 'la vista previa': 'documento', 'el lector': 'documento',
  'los documentos': 'documentos', 'los entregables': 'documentos', 'la bandeja': 'bandeja', 'el ticket': 'ticket', 'la tarea': 'ticket', 'el agente': 'agente',
};
const CHOICE = ['primer|primero|primera', 'segundo|segunda', 'tercer|tercero|tercera', 'cuarto|cuarta'];
const CHOICE_NUM = ['1|uno|una', '2|dos', '3|tres', '4|cuatro'];
const GO = '(?:llevame|ve|vamos|entra|entremos|abre|abreme|muestrame|ensename|ver|pon|ponme)';

function choiceIndex(t: string): number {
  const s = t.replace(/^(?:quiero |dame |abre |muestrame |ese |esa |pues )+/, '').replace(/ (?:de ellos|de ellas|de la lista|opcion|por favor)$/, '');
  for (let i = 0; i < CHOICE.length; i++) {
    if (new RegExp(`^(?:el |la )?(?:${CHOICE[i]})(?: uno| una| opcion)?$`).test(s)) return i;
    if (new RegExp(`^(?:el |la )?(?:numero|opcion) (?:${CHOICE_NUM[i]})$`).test(s)) return i;
  }
  if (/^(?:el |la )?ultim[oa]$/.test(s)) return 99;
  return -1;
}

/** The tool call for a quick command, or null. */
export function quickCommand(text: string): Quick | null {
  const t = plain(normaliseKeys(text, companyKeys())).replace(/^(luna |oye |por favor |porfa )+/, '').replace(/ (por favor|porfa|ya)$/, '');
  if (!t) return null;
  let m = /^(?:cierra|cierralo|cierrala|cerrar|cierralos|cierralas|quita|quitalo)(?: (eso|esto|el panel|panel|todo|el documento|el visor|la vista previa|el lector|los documentos|los entregables|la bandeja|el ticket|la tarea|el agente))?$/.exec(t);
  if (m) return { name: 'cerrar_panel', args: CLOSE[m[1] ?? 'eso'] ? { que: CLOSE[m[1] ?? 'eso'] } : {} };
  if (/^(?:vuelve|volver|vuelvo|regresa|regresemos|regresa|llevame|ve|vamos|sal|salir|volvamos) (?:al|a el) (?:bosque|valle)$/.test(t) || /^(?:sal|salir|salgamos) de (?:la compania|la empresa|aqui)$/.test(t) || /^(?:el|al) bosque$/.test(t)) return { name: 'mostrar', args: { tipo: 'bosque' } };
  if (new RegExp(`^${GO} (?:a |en )?(?:la |mi )?bandeja(?: de entrada)?$`).test(t)) return { name: 'mostrar', args: { tipo: 'bandeja' } };
  m = new RegExp(`^${GO} (?:los |mis )?(documentos|entregables)(?: de(?:l proyecto| la| el)? (.+))?$`).exec(t);
  if (m) return { name: 'mostrar', args: { tipo: m[1], ...(m[2] ? { nombre: m[2] } : {}) } };
  m = new RegExp(`^${GO} (?:el )?ultimo entregable(?: de(?: la| el)? (.+))?$`).exec(t);
  if (m) return { name: 'abrir_documento', args: { nombre: 'último entregable', ...(m[1] ? { ticket: m[1] } : {}) } };
  // Day / night.
  m = /^(?:ponlo|ponla|pon|hazlo|hazla|que sea|cambia a|modo|ponme) (?:de |el |la )?(noche|dia|atardecer|automatico)$/.exec(t);
  if (m) return { name: 'ambiente', args: { momento: m[1] === 'automatico' ? 'auto' : m[1] } };
  m = /^(?:que|haz que) (amanezca|anochezca|atardezca)$/.exec(t);
  if (m) return { name: 'ambiente', args: { momento: { amanezca: 'dia', anochezca: 'noche', atardezca: 'atardecer' }[m[1]!] } };
  // Speed of the day (always with "tiempo"/"día": a bare "más rápido" could be about her voice).
  m = /^(?:que )?(?:el )?(?:tiempo|dia) (?:pase |vaya |corra )?mas (rapido|lento|despacio)$/.exec(t) ?? /^(?:que )?(?:pase|corra|vaya) el (?:tiempo|dia) mas (rapido|lento|despacio)$/.exec(t);
  if (m) return { name: 'ritmo_del_tiempo', args: { ritmo: m[1] === 'rapido' ? 'rapido' : 'lento' } };
  if (/^(?:acelera|apura) el (?:tiempo|dia)$/.test(t)) return { name: 'ritmo_del_tiempo', args: { ritmo: 'rapido' } };
  if (/^(?:deten|para|pausa|congela|detener|parar) el tiempo$/.test(t)) return { name: 'ritmo_del_tiempo', args: { ritmo: 'pausa' } };
  if (/^(?:tiempo normal|el tiempo normal|reanuda el tiempo|que el tiempo pase normal|ritmo normal)$/.test(t)) return { name: 'ritmo_del_tiempo', args: { ritmo: 'normal' } };
  // "El segundo", right after several matches were offered.
  const ci = choiceIndex(t);
  if (ci >= 0) {
    const list = pendingChoices();
    if (list && (ci === 99 || ci < list.length)) return { name: '__choice', args: { n: ci === 99 ? list.length - 1 : ci } };
    return null;
  }
  // A project ("muéstrame el proyecto Portal"), wherever it is.
  m = new RegExp(`^(?:${GO}|ve al|llevame al|vamos al) (?:a |al )?(?:el )?proyecto (.+)$`).exec(t);
  if (m) return { name: 'mostrar', args: { tipo: 'proyecto', nombre: m[1] } };
  // A ticket by its key ("abre ACME-110", "muéstrame la npl 578").
  m = new RegExp(`^${GO} (?:a |el |la )?(?:ticket |tarea )?([a-z][a-z0-9]{1,5}-\\d+)$`).exec(t);
  if (m && companyKeys().some((k) => m![1]!.toUpperCase().startsWith(`${k}-`))) return { name: 'mostrar', args: { tipo: 'ticket', nombre: m[1]!.toUpperCase() } };
  // "Llévame a Ink" (a company), or an exact project / agent name of the company on screen.
  m = new RegExp(`^${GO} (?:a |al |en |con )?(?:la compania |la empresa |el agente |a )?(.+)$`).exec(t);
  if (m) {
    const name = m[1]!;
    const st = useStore.getState();
    const c = st.companies.find((x) => plain(x.key) === name || plain(x.name) === name || plain(x.name).split(' ')[0] === name);
    if (c) return { name: 'mostrar', args: { tipo: 'compania', nombre: c.key } };
    const d = st.data;
    const p = d?.projects.filter((x) => plain(x.name) === name);
    if (p?.length === 1) return { name: 'mostrar', args: { tipo: 'proyecto', nombre: p[0]!.name } };
    const a = d?.agents.filter((x) => plain(x.name) === name);
    if (a?.length === 1) return { name: 'mostrar', args: { tipo: 'agente', nombre: a[0]!.name } };
  }
  return null;
}

/** Runs it; `ok: false` means it could not be done here and the phrase should go to the brain. */
export async function runQuick(q: Quick): Promise<{ ok: boolean; line: string }> {
  if (q.name === '__choice') {
    const r = await runChoice(Number(q.args.n));
    if (!r) return { ok: false, line: '' };
    return { ok: r.res.ok, line: firstSentence(r.res.text) };
  }
  const r = await runRead(q.name, q.args);
  return { ok: r.ok, line: firstSentence(r.text) };
}

const firstSentence = (s: string) => s.split(/(?<=\.)\s/)[0]!.slice(0, 160);
