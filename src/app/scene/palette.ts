import type { Stage } from '../types';
import { hash } from '../util/env';

/** One shared, limited palette for the whole diorama (scene and HUD). */
export const P = {
  snow: '#f1f6fb',
  snowShade: '#d9e6f2',
  snowBlue: '#c4d8ec',
  ice: '#a9dcf2',
  iceDeep: '#74bfe2',
  path: '#cdbfae',
  wood: '#a9744a',
  woodDark: '#7a4f33',
  woodLight: '#cfa172',
  log: '#8a5a3c',
  trunk: '#6b4630',
  pine: '#2f7d5b',
  pineDark: '#235f4a',
  pineLight: '#4a9a6c',
  stone: '#9aa3ad',
  stoneDark: '#6f7985',
  roofRed: '#c8414b',
  wall: '#f3e7d3',
  wallShade: '#e0cfb4',
  floor: '#d9b98c',
  metal: '#a7b3bf',
  metalDark: '#5d6875',
  dark: '#2d3442',
  white: '#fbfcfd',
  gold: '#f5c542',
  red: '#d9434e',
  green: '#3fae6b',
  amber: '#ffab1a',
  orange: '#f58a2a',
  yellow: '#f8cf2e',
  skin: '#f1c9a5',
  // Things that glow (drawn with the unlit "glow" material; they bloom at night).
  warm: '#ffd98a',
  warmDeep: '#ffb14d',
  fire: '#ff8a3c',
  cool: '#9fe6ff',
  magic: '#b9a2ff',
  mushroom: '#7df2c8',
  screen: '#bfe9ff',
} as const;

export const STAGE_COLOR: Record<Stage, string> = {
  backlog: '#94a3b8',
  todo: '#3ba7f5',
  in_progress: '#34c06a',
  in_review: '#9b7bf0',
  blocked: '#ffab1a',
  done: '#12a594',
  cancelled: '#e5687a',
};

const COMPANY_COLORS = ['#f2644b', '#2f6fed', '#17a398', '#a45ee5', '#f0a020', '#e2508f', '#3d9a4a', '#6470f0'];

export function companyColor(key: string, index = 0): string {
  return COMPANY_COLORS[(hash(key) + index) % COMPANY_COLORS.length]!;
}

/** Wrapping-paper colours. A project always wraps in the same colour, so a gift's colour says where it belongs. */
export const GIFT_PAPERS = ['#d9434e', '#2f7fe0', '#2fa36b', '#8b6fe8', '#f08a3c', '#e86fa8', '#17a398', '#c9a227'];
export const GIFT_GENERAL = '#8fa3b8';

export function giftPaper(projectIndex: number): string {
  return projectIndex < 0 ? GIFT_GENERAL : GIFT_PAPERS[projectIndex % GIFT_PAPERS.length]!;
}

export type HatKind = 'helmet' | 'cap' | 'none';

export interface RoleLook {
  /** i18n key suffix: `role.<id>`. */
  id: string;
  vest: string;
  sleeves: string;
  hat: HatKind;
  hatColor: string;
}

/** Uniforms by role family. Free-text roles (English or Spanish) are matched by substring. */
export const ROLE_LOOKS: Array<RoleLook & { match: RegExp }> = [
  { id: 'captain', match: /ceo|founder|chief exec|director|owner|president|jefe/i, vest: '#26324d', sleeves: '#26324d', hat: 'cap', hatColor: '#fbfcfd' },
  { id: 'supervisor', match: /cto|lead|l[ií]der|ar[qc]uite|architect|manager|\bpm\b|product|head|coordina/i, vest: '#f58a2a', sleeves: '#fbfcfd', hat: 'helmet', hatColor: '#fbfcfd' },
  { id: 'inspector', match: /\bqa\b|test|review|revis|audit|secur|segur|quality|calidad|cr[ií]tic|red team|bug|vigilan/i, vest: '#3b7fe6', sleeves: '#dbe7f7', hat: 'helmet', hatColor: '#3b7fe6' },
  { id: 'designer', match: /design|dise[ñn]|\bux\b|\bui\b|writer|content|market|research|investiga|analyst|analista/i, vest: '#c264d6', sleeves: '#f3e6f7', hat: 'none', hatColor: '#c264d6' },
  { id: 'mechanic', match: /devops|infra|sre|\bops\b|operac|platform|plataforma|data|release|integra|migra|deploy/i, vest: '#3d9a63', sleeves: '#3d9a63', hat: 'cap', hatColor: '#2c6f49' },
  { id: 'builder', match: /dev|engineer|ingenier|backend|frontend|program|coder|full/i, vest: '#f8cf2e', sleeves: '#3a4a63', hat: 'helmet', hatColor: '#f8cf2e' },
];

const DEFAULT_LOOK: RoleLook = { id: 'crew', vest: '#7fc8c0', sleeves: '#e8f3f2', hat: 'cap', hatColor: '#4f9f97' };

export function roleLook(role: string): RoleLook {
  for (const l of ROLE_LOOKS) if (l.match.test(role)) return l;
  return DEFAULT_LOOK;
}

export const ALL_ROLE_LOOKS: RoleLook[] = [...ROLE_LOOKS, DEFAULT_LOOK];
/** Spanish stage names used by the operations panels and the (Spanish) voice assistant. */
export const STAGE_LABEL: Record<Stage, string> = {
  backlog: 'Backlog',
  todo: 'Por hacer',
  in_progress: 'En curso',
  in_review: 'En revisión',
  blocked: 'Bloqueado',
  done: 'Hecho',
  cancelled: 'Cancelado',
};
