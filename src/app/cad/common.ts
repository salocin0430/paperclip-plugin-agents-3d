// Shared bits of the 3D and 2D CAD viewers. Everything they read is untrusted: files referenced by a model
// (materials, textures, buffers) are fetched only from the same folder tree of the same company workspace,
// through the authenticated documents endpoint; anything that tries to climb out ("../", absolute paths,
// URLs, data the browser would fetch on its own) is refused.

/** Loads a sibling file of the model by a path relative to the model's folder. */
export type FetchRel = (rel: string) => Promise<Blob>;

export class RefusedPath extends Error {}

/** Normalises a reference found inside a model file; null when it must not be followed. */
export function safeRel(raw: string): string | null {
  let p = raw.trim().replace(/\\/g, '/');
  try { p = decodeURIComponent(p); } catch { /* as is */ }
  if (!p || p.length > 300) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(p) || p.startsWith('/') || p.startsWith('//')) return null;
  p = p.replace(/^(\.\/)+/, '');
  const parts = p.split('/');
  if (parts.some((x) => x === '..' || x === '' || x === '.' || x.startsWith('.'))) return null;
  return parts.join('/');
}

export const MODEL_MAX = 60 * 1024 * 1024;
export const DXF_MAX = 40 * 1024 * 1024;

export const fmtNum = (n: number): string => {
  const s = Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
};
export const fmtInt = (n: number): string => n.toLocaleString('es-CO');

/** DXF $INSUNITS → name. */
export const DXF_UNITS: Record<number, string> = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm', 7: 'km', 8: 'µin', 9: 'mil', 10: 'yd', 14: 'dm' };

export function saveBlob(blob: Blob, name: string): void {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
