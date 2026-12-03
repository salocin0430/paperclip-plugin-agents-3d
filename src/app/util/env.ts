// URL parameters, device detection and storage that never throws (iframes / WebViews may block localStorage).
import { getLocale } from '../i18n';

export type Quality = 'low' | 'high';

function readParams(): URLSearchParams {
  try {
    return new URLSearchParams(window.location.search);
  } catch {
    return new URLSearchParams();
  }
}

export const params = readParams();

export const isTouch =
  typeof window !== 'undefined' && (('ontouchstart' in window) || (navigator.maxTouchPoints ?? 0) > 0);

export const isMobile =
  typeof window !== 'undefined' &&
  (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (isTouch && Math.min(window.innerWidth, window.innerHeight) < 600));

export const isEmbedded = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();

export const safeStorage = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* storage unavailable: ignore */
    }
  },
};

export const flags = {
  /** `?a3d-demo=1`: invented demo data instead of the real API (screenshots, trying the plugin out). */
  demo: params.get('a3d-demo') === '1',
  perf: params.get('a3d-perf') === '1',
  /** Demo only: freezes the simulator so screenshots are reproducible. */
  freeze: params.get('a3d-freeze') === '1',
  seed: Number(params.get('a3d-seed') ?? '7') || 7,
  /** Alias used by the operations, documents and voice layers: demo data and in-memory operations. */
  get mock(): boolean {
    return this.demo || demoForced;
  },
  embed: false,
  get mockSeed(): number {
    return this.seed;
  },
  /** `?a3d-readonly=1`: hides every action; the panels stay readable. */
  readonly: params.get('a3d-readonly') === '1',
  readonlyForcedLoggedOut: false,
};

let demoForced = false;
/** The embedding page asked for demo data (standalone demo build). */
export function forceDemo(on: boolean): void {
  demoForced = on;
}

let servicesBase: string | null = null;
/** Base URL of the optional companion services (documents + voice). null = those features are hidden. */
export function setServicesBase(url: string | null | undefined): void {
  const v = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
  servicesBase = /^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(v) ? v : null;
}
export function getServicesBase(): string | null {
  return servicesBase;
}
/** Documents, uploads, workspace, deliverables, CAD and voice need the companion services (or the demo). */
export function servicesEnabled(): boolean {
  return !!servicesBase || flags.mock;
}

export function initialQuality(): Quality {
  const q = params.get('a3d-quality');
  if (q === 'low' || q === 'high') return q;
  const stored = safeStorage.get('agents3d.quality');
  if (stored === 'low' || stored === 'high') return stored;
  return isMobile ? 'low' : 'high';
}

let assetBase = './';

/** Where the plugin's static files (models, chunks) are served from; set once at mount. */
export function setAssetBase(base: string): void {
  assetBase = base.replace(/\/?$/, '/');
}

/** Resolves a path inside the plugin's UI folder. */
export function assetUrl(path: string): string {
  return assetBase + path.replace(/^\/+/, '');
}

export function hash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Small deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function timeAgo(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  const rtf = relativeFormat();
  if (s < 60) return rtf.format(-s, 'second');
  const m = Math.round(s / 60);
  if (m < 60) return rtf.format(-m, 'minute');
  const h = Math.round(m / 60);
  if (h < 48) return rtf.format(-h, 'hour');
  return rtf.format(-Math.round(h / 24), 'day');
}

let rtfCache: { locale: string; f: Intl.RelativeTimeFormat } | null = null;
function relativeFormat(): Intl.RelativeTimeFormat {
  const locale = getLocale();
  if (!rtfCache || rtfCache.locale !== locale) rtfCache = { locale, f: new Intl.RelativeTimeFormat(locale, { numeric: 'always', style: 'short' }) };
  return rtfCache.f;
}

export function clockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(getLocale(), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}
