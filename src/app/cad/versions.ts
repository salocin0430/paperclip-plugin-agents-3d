// Deliverable paths and their versions (borrador-1, borrador-2, final…): small, always-loaded helpers.
import { getDocs } from '../docs/api';

/** docs/entregables/<KEY>/<…> → KEY and the path after it. */
export function deliverableOf(path: string): { key: string; root: string; rest: string[] } | null {
  const m = /^(.*?(?:^|\/)entregables)\/([A-Z][A-Z0-9]{0,9}-\d{1,7})\/(.+)$/.exec(path);
  return m ? { key: m[2]!, root: `${m[1]}/${m[2]}`, rest: m[3]!.split('/') } : null;
}

const VERSION = /^(borrador|version|versión|v|rev|revision|revisión|r|draft)[-_ ]?\d+$|^(final|definitivo|aprobado)$/i;

/** Other versions of the same file: sibling version folders holding the same relative path. */
export async function versionsOf(companyId: string, path: string): Promise<Array<{ label: string; path: string }>> {
  const d = deliverableOf(path);
  if (!d || d.rest.length < 2 || !VERSION.test(d.rest[0]!)) return [];
  const tail = d.rest.slice(1);
  const dirs = (await getDocs().wsList(companyId, d.root)).filter((e) => e.kind === 'dir' && e.name !== d.rest[0] && VERSION.test(e.name)).slice(0, 12);
  const out: Array<{ label: string; path: string }> = [];
  for (const dir of dirs) {
    const folder = [d.root, dir.name, ...tail.slice(0, -1)].join('/');
    try {
      if ((await getDocs().wsList(companyId, folder)).some((e) => e.kind === 'file' && e.name === tail[tail.length - 1])) out.push({ label: dir.name, path: `${folder}/${tail[tail.length - 1]}` });
    } catch { /* not there */ }
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, 'es', { numeric: true }));
}
