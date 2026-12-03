// Pure mapping helpers from Paperclip API values to the scene contract (unit-tested).
import type { AgentState, Project, Stage } from '../types';

const STAGE_MAP: Record<string, Stage> = {
  backlog: 'backlog',
  triage: 'backlog',
  todo: 'todo',
  open: 'todo',
  ready: 'todo',
  in_progress: 'in_progress',
  started: 'in_progress',
  in_review: 'in_review',
  review: 'in_review',
  blocked: 'blocked',
  done: 'done',
  completed: 'done',
  closed: 'done',
  cancelled: 'cancelled',
  canceled: 'cancelled',
};

export function mapStage(status: string | null | undefined): Stage {
  return STAGE_MAP[(status ?? '').toLowerCase()] ?? 'backlog';
}

export function isClosed(stage: Stage): boolean {
  return stage === 'done' || stage === 'cancelled';
}

const THEMES: Project['theme'][] = ['workshop', 'treehouse', 'cottage'];

/** Office style for a project: cycles by position so neighbouring offices differ; stable per project order. */
export function themeFor(_projectId: string, index: number): Project['theme'] {
  return THEMES[index % THEMES.length]!;
}

export function mapAgentState(status: string | null, hasRunInProgress: boolean): AgentState {
  if (hasRunInProgress) return 'working';
  switch ((status ?? '').toLowerCase()) {
    case 'error':
      return 'error';
    case 'paused':
    case 'pending_approval':
    case 'terminated':
      return 'paused';
    default:
      return 'idle';
  }
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [redacted]'],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abprs]|pcp|glpat)[-_][A-Za-z0-9_.-]{16,}/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?/g, '[redacted]'],
  [/\b[A-Fa-f0-9]{40,}\b/g, '[redacted]'],
  [/\b(pass(?:word|wd)?|secret|token|api[_-]?key)\b(\s*[:=]\s*)\S+/gi, '$1$2[redacted]'],
];

export function redact(s: string): string {
  let out = s;
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function codePoint(n: number): string {
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
}

// Markdown/HTML -> one line of plain text.
export function plainText(s: string): string {
  return s
    .replace(/```[A-Za-z0-9_-]*/g, ' ')
    .replace(/<\/?[A-Za-z][^>]{0,200}>/g, ' ')
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, h: string) => codePoint(parseInt(h, 16)))
    .replace(/&#(\d{1,7});/g, (_m, d: string) => codePoint(parseInt(d, 10)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_m, e: string) => ENTITIES[e] ?? ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|>+|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, '$1')
    .replace(/[*`~]+/g, '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ');
}

export function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  let cut = t.slice(0, max - 1);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1); // do not split a surrogate pair
  return cut.trimEnd() + '…';
}

export function cleanTitle(s: string | null): string {
  return clip(redact(plainText(s ?? '')), 140) || '(untitled)';
}

export function cleanNote(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = clip(redact(plainText(s)), 200);
  return t || null;
}
