// Turns a Paperclip run log into chat-like entries. The log (GET /heartbeat-runs/:id/log) is NDJSON,
// one { ts, stream, chunk } per line; stdout chunks carry the adapter's stream-json lines (Claude Code,
// Cursor and friends share the same broad shapes: system/init, assistant, thinking, tool_call, user
// tool_result, result). Anything unrecognised is kept as plain text so nothing is silently dropped.
import type { TranscriptEntry } from './types';

type Json = Record<string, unknown>;
const rec = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const show = (v: unknown): string => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
};
const clip = (s: string, n = 6000) => (s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} caracteres más)` : s);

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : str(rec(c)?.text) || show(rec(c)?.content))).filter(Boolean).join('\n');
  return show(content);
}

export class TranscriptBuilder {
  entries: TranscriptEntry[] = [];
  private buffers: Record<string, string> = {};
  private tools = new Map<string, Extract<TranscriptEntry, { kind: 'tool' }>>();
  private carry = '';

  /** Feed raw NDJSON log text (possibly ending mid-line). */
  feed(text: string): void {
    const data = this.carry + text;
    const lines = data.split('\n');
    this.carry = lines.pop() ?? '';
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      try {
        const j = JSON.parse(t) as { ts?: string; stream?: string; chunk?: string };
        if (typeof j.chunk === 'string') this.chunk(j.ts ?? '', j.stream ?? 'stdout', j.chunk);
      } catch {
        this.push({ kind: 'system', ts: '', text: t });
      }
    }
  }

  /** Feed one already-decoded chunk (live channel). */
  chunk(ts: string, stream: string, chunk: string): void {
    if (stream !== 'stdout') {
      const text = chunk.trim();
      if (text) this.push(stream === 'stderr' ? { kind: 'stderr', ts, text: clip(text) } : { kind: 'system', ts, text: clip(text) });
      return;
    }
    const data = (this.buffers[stream] ?? '') + chunk;
    const lines = data.split('\n');
    this.buffers[stream] = lines.pop() ?? '';
    for (const l of lines) if (l.trim()) this.line(ts, l.trim());
  }

  private push(e: TranscriptEntry): void {
    const last = this.entries[this.entries.length - 1];
    // Merge consecutive fragments of the same kind (token deltas, stderr noise).
    if (last && last.kind === e.kind && (e.kind === 'stderr' || e.kind === 'system') && 'text' in last && 'text' in e && last.text.length < 4000) {
      last.text += `\n${e.text}`;
      return;
    }
    this.entries.push(e);
  }

  private tool(ts: string, id: string | null, name: string, input: unknown): void {
    const e: Extract<TranscriptEntry, { kind: 'tool' }> = { kind: 'tool', ts, name: name || 'herramienta', input: clip(show(input), 3000), output: null, isError: false, id };
    if (id) this.tools.set(id, e);
    this.entries.push(e);
  }

  private toolResult(ts: string, id: string | null, name: string, output: unknown, isError: boolean): void {
    const open = id ? this.tools.get(id) : undefined;
    if (open) {
      open.output = clip(show(output));
      open.isError = isError;
      return;
    }
    this.entries.push({ kind: 'tool', ts, name: name || 'herramienta', input: '', output: clip(show(output)), isError, id });
  }

  private line(ts: string, line: string): void {
    let j: Json | null = null;
    if (line.startsWith('{')) {
      try {
        j = rec(JSON.parse(line));
      } catch {
        j = null;
      }
    }
    if (!j) {
      this.push({ kind: 'system', ts, text: clip(line, 2000) });
      return;
    }
    const type = str(j.type);
    const subtype = str(j.subtype);
    const message = rec(j.message);
    if (type === 'system') {
      if (subtype === 'init') this.push({ kind: 'system', ts, text: `Sesión iniciada${str(j.model) ? ` · ${str(j.model)}` : ''}` });
      return;
    }
    if (type === 'assistant' || type === 'text') {
      const content = message?.content ?? j.content ?? j.text ?? j.result;
      if (Array.isArray(content)) {
        for (const c of content) {
          const part = rec(c);
          if (!part) continue;
          const pt = str(part.type);
          if (pt === 'text' || pt === 'output_text') {
            if (str(part.text).trim()) this.entries.push({ kind: 'assistant', ts, text: str(part.text) });
          } else if (pt === 'thinking') {
            if (str(part.thinking || part.text).trim()) this.entries.push({ kind: 'thinking', ts, text: str(part.thinking || part.text) });
          } else if (pt === 'tool_use' || pt === 'tool_call') this.tool(ts, str(part.id) || null, str(part.name), part.input ?? part.args);
          else if (pt === 'tool_result') this.toolResult(ts, str(part.tool_use_id) || null, '', part.content, part.is_error === true);
        }
      } else if (contentText(content).trim()) this.entries.push({ kind: 'assistant', ts, text: contentText(content) });
      return;
    }
    if (type === 'thinking') {
      const text = str(j.text) || str(rec(j.delta)?.text);
      const last = this.entries[this.entries.length - 1];
      if (text && last?.kind === 'thinking' && (subtype === 'delta' || rec(j.delta))) last.text += text;
      else if (text.trim()) this.entries.push({ kind: 'thinking', ts, text });
      return;
    }
    if (type === 'user') {
      const content = message?.content ?? j.content;
      if (Array.isArray(content)) {
        for (const c of content) {
          const part = rec(c);
          if (!part) continue;
          if (str(part.type) === 'tool_result') this.toolResult(ts, str(part.tool_use_id) || null, '', contentText(part.content), part.is_error === true);
          else if (str(part.text).trim()) this.entries.push({ kind: 'user', ts, text: str(part.text) });
        }
      } else if (contentText(content).trim()) this.entries.push({ kind: 'user', ts, text: contentText(content) });
      return;
    }
    if (type === 'tool_call') {
      const id = str(j.call_id) || str(j.id) || null;
      let call = rec(j.tool_call) ?? {};
      let name = str(call.name) || str(j.name);
      if (!name) {
        // Cursor nests the call under a key named after the tool: { readToolCall: { args, result } }.
        const key = Object.keys(call).find((k) => rec(call[k]));
        if (key) {
          name = key.replace(/ToolCall$/, '');
          call = rec(call[key]) ?? {};
        }
      }
      if (subtype === 'started' || subtype === 'start' || (!subtype && call.result === undefined)) this.tool(ts, id, name, call.args ?? call.input ?? j.args);
      else this.toolResult(ts, id, name, call.result ?? call.output ?? j.result, subtype === 'failed' || subtype === 'error');
      return;
    }
    if (type === 'tool_result') {
      this.toolResult(ts, str(j.tool_use_id) || str(j.call_id) || null, str(j.name), j.content ?? j.result ?? j.output, j.is_error === true);
      return;
    }
    if (type === 'result') {
      const isError = j.is_error === true || subtype === 'error' || subtype === 'failed';
      const text = contentText(j.result ?? j.text ?? j.error ?? '');
      this.entries.push({ kind: 'result', ts, text: text || (isError ? 'La ejecución terminó con error.' : 'Ejecución terminada.'), isError });
      return;
    }
    if (type === 'error') {
      this.push({ kind: 'stderr', ts, text: contentText(j.message ?? j.error ?? line) });
      return;
    }
    // Unknown event: keep a compact trace rather than dropping it.
    this.push({ kind: 'system', ts, text: type ? `${type}${subtype ? ` · ${subtype}` : ''}` : clip(line, 400) });
  }
}
