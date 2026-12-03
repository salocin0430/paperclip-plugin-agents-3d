// Always-loaded slice for documents: which panel/reader is open and how many documents each project has
// (for the scene markers). The heavy parts (panel, reader, markdown pipeline) live in lazy chunks.
import { create } from 'zustand';
import { servicesEnabled } from '../util/env';

export type ViewerTarget =
  /** A file of the company workspace (uploaded documents live under <docsDir>/ inside it). */
  | { kind: 'ws'; companyId: string; path: string; anchor?: string }
  /** Markdown that already came from Paperclip (a ticket document). */
  | { kind: 'text'; companyId: string; title: string; body: string; origin: string }
  /** A same-origin URL (ticket attachment). */
  | { kind: 'url'; companyId: string; title: string; url: string; contentType: string };

export interface DocsPanelState {
  companyId: string;
  projectId?: string | null;
  ticketKey?: string | null;
  tab?: 'docs' | 'ws' | 'del';
  /** Open with the upload area in front. */
  upload?: boolean;
  query?: string;
}

interface DocsState {
  panel: DocsPanelState | null;
  viewer: ViewerTarget | null;
  /** Files dropped on the window, waiting for the panel to pick them up. */
  dropped: File[] | null;
  /** company id → project slug → number of live documents. */
  counts: Record<string, Record<string, number>>;
  /** company id → ticket key → number of deliverables an agent left for it. */
  delivered: Record<string, Record<string, number>>;
  /** Bumped after every change so open views reload. */
  version: number;
  /** Section the reader should scroll to (set by Luna). */
  scrollTo: string | null;
  /** Text of the document open in the reader (for Luna, on explicit request). */
  text: string | null;
}

export const useDocs = create<DocsState>(() => ({ panel: null, viewer: null, dropped: null, counts: {}, delivered: {}, version: 0, scrollTo: null, text: null }));

export const openDocs = (panel: DocsPanelState, dropped: File[] | null = null): void => useDocs.setState({ panel, dropped });
export const closeDocs = (): void => useDocs.setState({ panel: null, dropped: null });
export const openViewer = (viewer: ViewerTarget): void => useDocs.setState({ viewer, scrollTo: viewer.kind === 'ws' ? viewer.anchor ?? null : null });
export const closeViewer = (): void => useDocs.setState({ viewer: null, scrollTo: null });
export const docsChanged = (): void => useDocs.setState((s) => ({ version: s.version + 1 }));

/** Same folder slug as the service: ascii lowercase, digits and dashes. */
export function slug(raw: string, max = 48): string {
  return raw.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
}

export const VIEWABLE = /\.(md|markdown|txt|csv|json|ya?ml|log|pdf|png|jpe?g|gif|webp|svg|obj|glb|gltf|stl|dxf|dwg)$/i;
export const fmtSize = (n: number): string => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The documents panel is mounted (entry points elsewhere hide until it is). */
/** Documents, workspace and deliverables need the companion services (or the demo). */
export const docsEnabled = (): boolean => servicesEnabled();
