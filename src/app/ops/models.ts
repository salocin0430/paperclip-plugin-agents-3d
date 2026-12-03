// Claude models an agent can run on (adapter claude_local). The id goes verbatim into the agent's
// adapterConfig.model; Paperclip does not validate it against a list for claude_local (only opencode_local
// models are checked, server/src/routes/agents.ts assertAdapterConfigConstraints), so ids newer than
// Paperclip's own list (claude-fable-5-2) are accepted as-is.

export interface ModelOption {
  id: string;
  label: string;
}

/** The short list shown first in the picker. */
export const MAIN_MODELS: ModelOption[] = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5' },
];

/** "Más": the rest of Paperclip's list (packages/adapters/claude-local/src/index.ts `models`). */
export const MORE_MODELS: ModelOption[] = [
  { id: 'claude-fable-5-1', label: 'Fable 5.1' },
  { id: 'claude-mythos-5', label: 'Mythos 5' },
  { id: 'claude-fable-5', label: 'Fable 5' },
  { id: 'claude-opus-5', label: 'Opus 5' },
  { id: 'claude-opus-4-8', label: 'Opus 4.8' },
  { id: 'claude-opus-4-7', label: 'Opus 4.7' },
  { id: 'claude-opus-4-6', label: 'Opus 4.6' },
  { id: 'claude-sonnet-5', label: 'Sonnet 5' },
  { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
  { id: 'claude-sonnet-4-5', label: 'Sonnet 4.5' },
  { id: 'sonnet', label: 'Sonnet (alias)' },
  { id: 'haiku', label: 'Haiku (alias)' },
];

export const ALL_MODELS = [...MAIN_MODELS, ...MORE_MODELS];
const FAMILY: Record<string, string> = { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', mythos: 'Mythos' };

/** Friendly name of any model id: "claude-opus-5-5" → "Opus 5.5", "sonnet" → "Sonnet", null → "Predeterminado". */
export function modelLabel(id: string | null | undefined): string {
  if (!id) return 'Predeterminado';
  const raw = id.trim();
  const known = ALL_MODELS.find((m) => m.id === raw);
  if (known) return known.id === 'sonnet' || known.id === 'haiku' ? FAMILY[known.id]! : known.label;
  const core = raw.replace(/\[1m\]$/, '').replace(/^(?:(?:us|eu|apac|global)\.)?anthropic\./, '').replace(/^claude-/, '');
  const m = /^([a-z]+)-(\d+)(?:-(\d+))?/.exec(core);
  if (m && FAMILY[m[1]!]) return `${FAMILY[m[1]!]} ${m[2]}${m[3] && m[3].length <= 2 ? `.${m[3]}` : ''}`;
  if (FAMILY[core]) return FAMILY[core]!;
  return raw;
}

/** Whether two ids name the same choice in the picker ("haiku" alias vs claude-haiku-4-5 are distinct ids). */
export const sameModel = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim() === (b ?? '').trim();

/** Spoken/typed name → model id: "opus" → claude-opus-5-5, "fable" → claude-fable-5-2, "sonnet 4.6" → claude-sonnet-4-6. */
export function resolveModel(said: string): ModelOption | null {
  const s = said.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/claude/g, '').replace(/\bpunto\b/g, '.').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const exact = ALL_MODELS.find((m) => m.id === s || m.id === `claude-${s}`);
  if (exact) return exact;
  const fam = Object.keys(FAMILY).find((f) => s.includes(f));
  if (!fam) return null;
  const ver = /(\d+)(?:\s*[.,-]\s*|\s+)?(\d)?/.exec(s.replace(fam, ''));
  if (ver) {
    const id = `claude-${fam}-${ver[1]}${ver[2] ? `-${ver[2]}` : ''}`;
    const hit = ALL_MODELS.find((m) => m.id === id);
    if (hit) return hit;
    return { id, label: modelLabel(id) };
  }
  // A bare family: the newest of it in the main list (Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 4.5).
  return MAIN_MODELS.find((m) => m.id.startsWith(`claude-${fam}-`)) ?? ALL_MODELS.find((m) => m.id.includes(fam)) ?? null;
}
