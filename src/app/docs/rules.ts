// Where should an uploaded file go? Rules first: current selection, extension, words in the file name,
// folders that already exist. Only names and sizes are looked at — never the content.
import { slug } from './state';

export const CATEGORY_LABEL: Record<string, string> = {
  requisitos: 'Requisitos', diseno: 'Diseño', contratos: 'Contratos', datos: 'Datos', manuales: 'Manuales', evidencias: 'Evidencias', facturas: 'Facturas', otros: 'Otros',
};
export const categoryLabel = (c: string): string => CATEGORY_LABEL[c] ?? c.replace(/-/g, ' ').replace(/^./, (x) => x.toUpperCase());

const WORDS: Array<[string, RegExp]> = [
  ['facturas', /\b(factura|facturas|invoice|recibo|cuenta de cobro|cotizacion|presupuesto|pago)\b/],
  ['contratos', /\b(contrato|contratos|acuerdo|nda|convenio|sla|clausula|anexo|firmad[oa]|legal|poliza|licencia)\b/],
  ['requisitos', /\b(requisito|requisitos|requerimiento|requerimientos|requirements?|especificacion|spec|specs|alcance|historia|historias|backlog|brief|prd|rfc|rfp)\b/],
  ['diseno', /\b(diseno|design|mockup|mockups|wireframe|prototipo|figma|ui|ux|logo|marca|branding|maqueta|boceto)\b/],
  ['manuales', /\b(manual|manuales|guia|guias|instructivo|tutorial|procedimiento|readme|handbook|normativa|politica|documentacion)\b/],
  ['evidencias', /\b(evidencia|evidencias|captura|capturas|screenshot|pantallazo|prueba|pruebas|test|qa|reporte|informe|acta|log|logs|grabacion)\b/],
  ['datos', /\b(datos|data|dataset|export|exportacion|base|listado|inventario|reporte de datos|dump|backup)\b/],
];
const BY_EXT: Record<string, string> = {
  csv: 'datos', tsv: 'datos', xlsx: 'datos', xls: 'datos', ods: 'datos', json: 'datos', xml: 'datos', sql: 'datos', parquet: 'datos',
  fig: 'diseno', sketch: 'diseno', psd: 'diseno', ai: 'diseno', xd: 'diseno', svg: 'diseno',
  png: 'evidencias', jpg: 'evidencias', jpeg: 'evidencias', gif: 'evidencias', webp: 'evidencias', heic: 'evidencias', mp4: 'evidencias', mov: 'evidencias', webm: 'evidencias', log: 'evidencias',
  md: 'manuales', docx: 'otros', doc: 'otros', pdf: 'otros', pptx: 'otros', txt: 'otros',
};

const plain = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export interface ProjectRef { id: string; name: string }
export interface Proposal {
  projectId: string | null;
  category: string;
  name: string;
  /** Why, shown under the row. */
  why: string;
}
export interface ProposeContext {
  projects: ProjectRef[];
  selectedProjectId?: string | null;
  ticketProjectId?: string | null;
  note?: string;
}

/** Tidy file name: no camera/scan noise, no duplicated spaces, same extension. */
export function cleanFileName(raw: string): string {
  const dot = raw.lastIndexOf('.');
  const ext = dot > 0 ? raw.slice(dot).toLowerCase() : '';
  let base = (dot > 0 ? raw.slice(0, dot) : raw).normalize('NFC').replace(/[_]+/g, ' ').replace(/\s*\((\d+)\)$/, '').replace(/\s*-\s*copia$/i, '').replace(/\s+/g, ' ').trim();
  base = base.replace(/[\\/<>:"|?*]/g, ' ').replace(/^\.+/, '').trim();
  return `${base || 'documento'}${ext}`.slice(0, 120);
}

export function propose(fileName: string, ctx: ProposeContext): Proposal {
  const ext = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase() : '';
  const text = plain(`${fileName} ${ctx.note ?? ''}`);
  const why: string[] = [];
  let category = 'otros';
  const hit = WORDS.find(([, re]) => re.test(text));
  if (hit) {
    category = hit[0];
    why.push('por el nombre');
  } else if (BY_EXT[ext]) {
    category = BY_EXT[ext]!;
    if (category !== 'otros') why.push(`por el tipo .${ext}`);
  }
  let projectId: string | null = null;
  const named = ctx.projects.filter((p) => {
    const words = plain(p.name).split(' ').filter((w) => w.length >= 3 && !/^\d+$/.test(w));
    return words.length > 0 && (text.includes(plain(p.name)) || words.some((w) => new RegExp(`\\b${w}\\b`).test(text)));
  });
  if (named.length === 1) {
    projectId = named[0]!.id;
    why.push(`nombra «${named[0]!.name}»`);
  } else if (ctx.ticketProjectId) {
    projectId = ctx.ticketProjectId;
    why.push('proyecto del ticket');
  } else if (ctx.selectedProjectId) {
    projectId = ctx.selectedProjectId;
    why.push('proyecto seleccionado');
  }
  return { projectId, category, name: cleanFileName(fileName), why: why.join(' · ') || 'sin pistas: general' };
}

export const projectSlug = (p: ProjectRef | null | undefined): string => (p ? slug(p.name) || '_general' : '_general');
