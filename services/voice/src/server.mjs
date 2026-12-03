// Agents 3D voice relay: WebSocket ⇄ one long-lived Claude Code session (subscription login) + TTS.
// The model has no built-in tools at all; its only tools are forwarded to the owner's browser.
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk';
import { systemPrompt } from './prompt.mjs';
import { READ_TOOLS, WRITE_NAMES, WRITE_TOOLS } from './tools.mjs';
import { VOICES, createTts as defaultTts, speakable } from './tts.mjs';

const MODEL = process.env.VOICE_MODEL || 'haiku';
const CLAUDE_BIN = process.env.CLAUDE_BIN || '/usr/local/bin/claude';
const DEFAULT_VOICE = process.env.VOICE_DEFAULT in VOICES ? process.env.VOICE_DEFAULT : Object.keys(VOICES)[0];
const IDLE_MS = Number(process.env.VOICE_IDLE_MS || 4 * 60_000);
const MAX_SESSIONS = Number(process.env.VOICE_MAX_SESSIONS || 3);
const TURNS_PER_MINUTE = Number(process.env.VOICE_TURNS_PER_MINUTE || 10);
const TURNS_PER_SESSION = Number(process.env.VOICE_TURNS_PER_SESSION || 400);
// A hands-free conversation sends heartbeats; they keep the session (its context) alive through silences
// up to this long. Without heartbeats the short idle timeout applies.
const CONVERSATION_SILENCE_MS = Number(process.env.VOICE_CONVERSATION_SILENCE_MS || 30 * 60_000);
const TOOLS_PER_TURN = 8;
const EMPTY_CWD = '/tmp/agents-3d-voice-empty';
// "Un momento…" lines the browser may ask for on a slow turn (same list as web/src/voice/engine.ts FILLERS).
// Synthesised once per session ahead of time so they play at once, outside the sentence queue.
const FILLERS = ['Un momento…', 'Déjeme ver…', 'Ya le reviso…', 'Dame un segundo…', 'Ya casi…', 'Estoy mirando…'];

const log = (event, data = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }));

let active = 0;

class Session {
  constructor(ws, { userId, ttsFactory }) {
    this.ws = ws;
    this.userId = userId;
    this.id = Math.random().toString(36).slice(2, 8);
    this.queue = [];
    this.wake = null;
    this.closed = false;
    this.pendingTools = new Map();
    this.toolSeq = 0;
    this.turnTimes = [];
    this.turns = 0;
    this.toolsThisTurn = 0;
    this.busy = false;
    this.mute = false;
    this.readonly = false;
    this.started = false;
    this.ttsFactory = ttsFactory;
    this.tts = ttsFactory(DEFAULT_VOICE);
    this.speech = Promise.resolve();
    this.speechGen = 0;
    this.audioSeq = 0;
    this.buffer = '';
    this.timing = null;
    // Deadlines of results still owed by interrupted turns (see cancel()).
    this.staleUntil = [];
    this.lastTurnAt = Date.now();
    this.fillers = new Map();
    this.touch();
  }

  send(msg) {
    if (!this.closed && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      this.send({ t: 'closed', reason: 'idle' });
      this.close('idle');
    }, IDLE_MS);
  }

  /** Called once, on the client's hello: starts the Claude process so the first turn is already warm. */
  start({ readonly, voice, mute, recap }) {
    if (this.started) return;
    this.started = true;
    this.readonly = !!readonly;
    this.mute = !!mute;
    log("session_start", { session: this.id, speakerMute: this.mute, voice });
    if (voice in VOICES) { this.tts.setVoice(voice); this.voiceKey = voice; }
    if (!this.mute) {
      this.tts.warm();
      this.warmFillers();
    }

    const defs = this.readonly ? READ_TOOLS : [...READ_TOOLS, ...WRITE_TOOLS];
    const tools = defs.map(([name, description, shape]) => tool(name, description, shape, (args) => this.callBrowser(name, args)));
    const server = createSdkMcpServer({ name: 'luna', version: '1.0.0', tools });
    const self = this;
    async function* input() {
      while (!self.closed) {
        if (!self.queue.length) await new Promise((r) => (self.wake = r));
        const text = self.queue.shift();
        if (text === undefined) continue;
        yield { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
      }
    }
    mkdirSync(EMPTY_CWD, { recursive: true });
    this.query = query({
      prompt: input(),
      options: {
        model: MODEL,
        pathToClaudeCodeExecutable: CLAUDE_BIN,
        cwd: EMPTY_CWD,
        // Isolation: no built-in tools, no settings/CLAUDE.md/hooks/plugins/skills/MCP from disk, nothing persisted.
        tools: [],
        settingSources: [],
        strictMcpConfig: true,
        persistSession: false,
        plugins: [],
        skills: [],
        thinking: { type: 'disabled' },
        maxTurns: TURNS_PER_SESSION * (TOOLS_PER_TURN + 1),
        includePartialMessages: true,
        systemPrompt: systemPrompt({ readonly: this.readonly, recap: typeof recap === 'string' ? recap.replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').slice(0, 1800) : '' }),
        mcpServers: { luna: server },
        allowedTools: defs.map(([name]) => `mcp__luna__${name}`),
        canUseTool: async () => ({ behavior: 'deny', message: 'Herramienta no disponible' }),
        // Diagnostics only when asked for; never the conversation itself.
        stderr: process.env.VOICE_DEBUG === '1' ? (d) => log('claude_stderr', { line: String(d).slice(0, 300) }) : () => {},
      },
    });
    this.consume().catch((err) => {
      log('session_error', { session: this.id, message: String(err?.message ?? err).slice(0, 200) });
      this.send({ t: 'error', message: 'Luna perdió la conexión con el modelo. Vuelve a intentarlo.' });
      this.close('model_error');
    });
    this.send({ t: 'ready', model: MODEL, voices: Object.keys(VOICES), voice: voice in VOICES ? voice : DEFAULT_VOICE, readonly: this.readonly });
  }

  onUser(text, context) {
    this.touch();
    const now = Date.now();
    this.turnTimes = this.turnTimes.filter((t) => now - t < 60_000);
    if (this.turnTimes.length >= TURNS_PER_MINUTE || this.turns >= TURNS_PER_SESSION) {
      this.send({ t: 'error', code: 'rate', message: 'Demasiadas consultas seguidas. Espera un momento antes de continuar.' });
      this.send({ t: 'turn_end' });
      return;
    }
    // Interrupt the running turn — unless the previous message has not even been fed yet (then it is simply replaced).
    if (this.busy && !this.releaseNext) this.cancel();
    this.lastTurnAt = now;
    this.turnTimes.push(now);
    this.turns++;
    this.toolsThisTurn = 0;
    this.busy = true;
    this.buffer = '';
    this.timing = { start: now, firstText: 0, firstSentence: 0, firstAudio: 0, tools: 0 };
    const ctx = String(context || '').replace(/[\[\]\n\r]/g, ' ').slice(0, 600);
    const message = `[contexto: ${ctx || 'sin datos'}]\n${String(text).slice(0, 800)}`;
    const feed = () => {
      clearTimeout(this.releaseTimer);
      this.releaseNext = null;
      this.queue.push(message);
      this.wake?.();
    };
    if (this.staleUntil.length || this.releaseNext) {
      // A turn was just interrupted: feed the new message only once that turn has closed (or after a
      // short grace, forgetting the expectation), so results can never be attributed to the wrong turn.
      clearTimeout(this.releaseTimer);
      this.releaseNext = feed;
      this.releaseTimer = setTimeout(() => {
        this.staleUntil = [];
        if (this.releaseNext === feed) feed();
      }, 1500);
    } else feed();
    this.send({ t: 'state', state: 'thinking' });
    // Watchdog: a stalled model turn is abandoned instead of leaving the owner waiting.
    clearTimeout(this.watchdog);
    const turnNo = this.turns;
    this.watchdog = setTimeout(() => {
      if (this.closed || !this.busy || this.turns !== turnNo || this.pendingTools.size) return;
      log('turn_timeout', { session: this.id });
      this.cancel();
      this.send({ t: 'error', message: 'Luna tardó demasiado en responder. Inténtalo de nuevo.' });
      this.send({ t: 'turn_end' });
    }, 45_000);
  }

  /** Forward a tool call to the browser and wait for its result (a write waits for the owner's confirmation). */
  callBrowser(name, args) {
    const write = WRITE_NAMES.has(name);
    if (this.readonly && write) return Promise.resolve({ content: [{ type: 'text', text: 'Modo de solo lectura: no se puede cambiar nada.' }], isError: true });
    if (++this.toolsThisTurn > TOOLS_PER_TURN) return Promise.resolve({ content: [{ type: 'text', text: 'Límite de consultas por turno alcanzado. Responde con lo que tienes.' }], isError: true });
    if (this.timing) this.timing.tools++;
    const id = `t${++this.toolSeq}`;
    this.send({ t: 'tool_call', id, name, args, write });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingTools.delete(id);
        resolve({ content: [{ type: 'text', text: write ? 'El dueño no confirmó a tiempo; la operación no se hizo.' : 'La aplicación no respondió a tiempo.' }], isError: true });
      }, write ? 120_000 : 25_000);
      this.pendingTools.set(id, (result) => {
        clearTimeout(timer);
        resolve({ content: [{ type: 'text', text: String(result?.text ?? '').slice(0, 6000) || 'sin datos' }], isError: result?.ok === false });
      });
    });
  }

  onToolResult(id, result) {
    this.touch();
    const done = this.pendingTools.get(id);
    if (done) {
      this.pendingTools.delete(id);
      done(result);
    }
  }

  /** Pre-synthesise the filler lines on their own TTS connection, so the answers' queue is never delayed. */
  warmFillers() {
    if (this.fillerWarm) return;
    this.fillerTts ??= this.ttsFactory(this.voiceKey ?? DEFAULT_VOICE);
    const tts = this.fillerTts;
    this.fillerWarm = (async () => {
      for (const text of FILLERS) {
        const clean = speakable(text);
        if (this.closed || tts !== this.fillerTts) return;
        if (this.fillers.has(clean)) continue;
        try { const audio = await tts.synth(clean); if (tts === this.fillerTts) this.fillers.set(clean, audio); } catch { return; }
      }
    })().finally(() => { this.fillerWarm = null; });
  }

  /** "Un momento…": from the cache at once; tagged so the browser can drop it if the answer got there first. */
  sayFiller(text) {
    const clean = speakable(text);
    if (!clean) return;
    const seq = ++this.audioSeq;
    if (this.mute) return this.send({ t: 'speech', seq, text: clean, mode: 'mute', tag: 'filler' });
    const cached = this.fillers.get(clean);
    if (cached) return this.send({ t: 'speech', seq, text: clean, mode: 'audio', mime: 'audio/mpeg', b64: cached.toString('base64'), tag: 'filler' });
    // Not cached (warming failed or not done): the browser says it with its own voice right away.
    this.send({ t: 'speech', seq, text: clean, mode: 'local', tag: 'filler' });
    this.warmFillers();
  }

  /** Sentence-by-sentence speech so audio starts while the model is still writing. */
  say(text, { fromModel = true } = {}) {
    const clean = speakable(text);
    if (!clean) return;
    const seq = ++this.audioSeq;
    const gen = this.speechGen;
    if (fromModel && this.timing && !this.timing.firstSentence) this.timing.firstSentence = Date.now();
    if (this.mute) {
      this.send({ t: 'speech', seq, text: clean, mode: 'mute' });
      return;
    }
    this.speech = this.speech.then(async () => {
      if (this.closed || gen !== this.speechGen) return;
      try {
        const audio = await this.tts.synth(clean);
        if (this.closed || gen !== this.speechGen) return;
        if (fromModel && this.timing && !this.timing.firstAudio) this.timing.firstAudio = Date.now();
        this.send({ t: 'speech', seq, text: clean, mode: 'audio', mime: 'audio/mpeg', b64: audio.toString('base64') });
      } catch {
        // Edge endpoint unavailable: the browser speaks this sentence itself.
        if (!this.closed && gen === this.speechGen) this.send({ t: 'speech', seq, text: clean, mode: 'local' });
      }
    });
  }

  flushSentences(final) {
    for (;;) {
      const m = /^([\s\S]{12,}?[.!?…:](?=\s)|[\s\S]{160,}?[,;](?=\s))/.exec(this.buffer);
      if (!m) break;
      this.say(m[1]);
      this.buffer = this.buffer.slice(m[1].length).trimStart();
    }
    if (final && this.buffer.trim()) {
      this.say(this.buffer);
      this.buffer = '';
    }
  }

  async consume() {
    for await (const m of this.query) {
      if (this.closed) break;
      if (process.env.VOICE_DEBUG === '1' && m.type !== 'stream_event') log('sdk', { session: this.id, type: m.type, subtype: m.subtype });
      if (m.type === 'stream_event') {
        const e = m.event;
        if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && this.busy) {
          if (this.timing && !this.timing.firstText) {
            this.timing.firstText = Date.now();
            this.send({ t: 'state', state: 'speaking' });
          }
          this.send({ t: 'delta', text: e.delta.text });
          this.buffer += e.delta.text;
          this.flushSentences(false);
        } else if (e.type === 'message_stop' && this.busy) this.flushSentences(true);
      } else if (m.type === 'result') {
        // An interrupted turn always closes with its own result (observed: error_during_execution, at
        // once). That one belongs to the superseded turn and is dropped. The expectation expires, so if
        // it somehow never arrives it can never swallow the result of the turn that follows.
        const now = Date.now();
        this.staleUntil = this.staleUntil.filter((t) => t > now);
        if (this.staleUntil.length) {
          this.staleUntil.shift();
          if (!this.staleUntil.length) this.releaseNext?.();
          continue;
        }
        this.flushSentences(true);
        clearTimeout(this.watchdog);
        const t = this.timing;
        this.busy = false;
        const timing = t ? { firstTextMs: t.firstText ? t.firstText - t.start : null, firstSentenceMs: t.firstSentence ? t.firstSentence - t.start : null, totalMs: Date.now() - t.start, tools: t.tools } : null;
        // First audio is known only once synthesis finishes; report it right after the queue drains.
        const gen = this.speechGen;
        this.speech = this.speech.then(() => {
          if (gen !== this.speechGen) return;
          const firstAudioMs = t?.firstAudio ? t.firstAudio - t.start : null;
          log('turn', { session: this.id, ...timing, firstAudioMs, ok: m.subtype === 'success' });
          this.send({ t: 'turn_end', timing: { ...timing, firstAudioMs } });
        });
        if (m.subtype !== 'success') this.send({ t: 'error', message: 'No pude completar esa consulta.' });
      }
    }
  }

  /** Barge-in: stop the model and drop queued speech. */
  cancel() {
    this.speechGen++;
    this.buffer = '';
    for (const [id, done] of this.pendingTools) {
      this.pendingTools.delete(id);
      done({ ok: false, text: 'El dueño interrumpió; la operación no se hizo.' });
    }
    if (this.busy) {
      this.busy = false;
      this.staleUntil.push(Date.now() + 4000);
      this.query?.interrupt?.().catch(() => {});
    }
    this.send({ t: 'state', state: 'idle' });
  }

  onMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.t) {
      case 'hello': return this.start(msg);
      case 'user': return this.started && typeof msg.text === 'string' && msg.text.trim() ? this.onUser(msg.text, msg.context) : undefined;
      case 'tool_result': return this.onToolResult(String(msg.id), { ok: msg.ok !== false, text: msg.text });
      case 'cancel': return this.cancel();
      case 'ping':
        // Heartbeat of an open conversation: holds the session, but not through endless silence.
        if (Date.now() - this.lastTurnAt < CONVERSATION_SILENCE_MS) this.touch();
        return undefined;
      case 'say':
        // The confirmation card is read aloud with the same voice. Short, client-composed text only.
        this.touch();
        if (msg.tag === 'filler') return typeof msg.text === 'string' ? this.sayFiller(msg.text.slice(0, 60)) : undefined;
        return typeof msg.text === 'string' ? this.say(msg.text.slice(0, 500), { fromModel: false }) : undefined;
      case 'config':
        if (typeof msg.mute === 'boolean') {
          const was = this.mute;
          this.mute = msg.mute;
          if (was && !this.mute) this.warmFillers();
        }
        if (msg.voice in VOICES && msg.voice !== this.voiceKey) {
          this.tts.setVoice(msg.voice);
          this.voiceKey = msg.voice;
          // Fillers must be in the same voice: drop them and synthesise again.
          try { this.fillerTts?.close(); } catch { /* ignore */ }
          this.fillerTts = null;
          this.fillers.clear();
          if (!this.mute) this.warmFillers();
        }
        return undefined;
      default: return undefined;
    }
  }

  close(reason) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idle);
    clearTimeout(this.watchdog);
    clearTimeout(this.releaseTimer);
    this.speechGen++;
    for (const done of this.pendingTools.values()) done({ ok: false, text: 'Sesión cerrada.' });
    this.pendingTools.clear();
    this.wake?.();
    try { this.query?.interrupt?.().catch(() => {}); } catch { /* ignore */ }
    try { this.query?.return?.(); } catch { /* ignore */ }
    this.tts.close();
    try { this.fillerTts?.close(); } catch { /* ignore */ }
    try { this.ws.close(); } catch { /* ignore */ }
    active = Math.max(0, active - 1);
    log('session_closed', { session: this.id, reason, turns: this.turns });
  }
}

/**
 * @param authenticate async (req) => userId | null — decides whether a WebSocket upgrade may spend quota.
 */
export function start({ host, port, authenticate, ttsFactory = defaultTts }) {
  const http = createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, sessions: active, model: MODEL }));
      return;
    }
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  http.on('upgrade', async (req, socket, head) => {
    const refuse = (code, text) => {
      socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    try {
      const path = (req.url || '').split('?')[0];
      if (path !== '/ws' && path !== '/voice/ws') return refuse(404, 'Not Found');
      const userId = await authenticate(req);
      if (!userId) {
        log('refused', { reason: 'auth' });
        return refuse(401, 'Unauthorized');
      }
      if (active >= MAX_SESSIONS) return refuse(503, 'Busy');
      active++;
      wss.handleUpgrade(req, socket, head, (ws) => {
        const session = new Session(ws, { userId, ttsFactory });
        log('session_open', { session: session.id });
        ws.on('message', (data) => session.onMessage(data));
        ws.on('close', () => session.close('client'));
        ws.on('error', () => session.close('socket_error'));
      });
    } catch {
      refuse(500, 'Error');
    }
  });
  http.listen(port, host, () => log('listening', { host, port, model: MODEL }));
  return http;
}
