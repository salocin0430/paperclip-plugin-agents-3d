// Luna, the voice assistant: panel (lazy chunk: loaded the first time the microphone button is used).
import { useEffect, useRef, useState } from 'react';
import { paperclipLoginUrl } from '../ops/api';
import { recheckSession, useOps } from '../ops/state';
import { flags } from '../util/env';
import { announceEnabled, setAnnounceEnabled } from './announce';
import { earconsEnabled, setEarconsEnabled } from './earcons';
import { acceptConfirm, cancelConfirm, connect, disconnect, discardCapture, endConversation, interrupt, isListening, listenToggleMode, sendCaptureNow, setMicMuted, setVoiceSetting, startConversation, startListening, stopListening, typed, unlockAudio, useVoice, wake } from './engine';

const PHASE_ES = { idle: 'Lista', listening: 'Escuchando…', thinking: 'Pensando…', speaking: 'Hablando…' } as const;

export function micDown(): void {
  unlockAudio();
  pressAt = Date.now();
  wasListening = isListening();
  // Without a Paperclip session the relay would refuse anyway: do not even try.
  if (useOps.getState().auth !== 'in') return;
  const v = useVoice.getState();
  consumed = false;
  if (v.micMuted) {
    // A deliberate tap on the microphone turns it back on.
    setMicMuted(false);
    consumed = true;
    return;
  }
  wake();
  if (v.mode === 'conversation' && !v.talking) {
    // First tap opens a hands-free conversation: from here on Luna listens again after every reply.
    startConversation();
    consumed = true;
    return;
  }
  // Not connected yet: connect, and capture meanwhile — the phrase is sent as soon as the relay is ready.
  if (v.conn !== 'ready') connect();
  // Starts as push-to-talk; a quick tap is turned into tap-to-talk on release.
  if (!wasListening && useVoice.getState().sttAvailable) startListening('hold');
}
export function micUp(): void {
  if (consumed) return;
  const held = Date.now() - pressAt;
  if (!isListening()) return;
  // Hold = push-to-talk: release sends. Tap = keep listening until he pauses (his setting) or taps again.
  if (wasListening || held > 450) stopListening();
  else listenToggleMode();
}
let pressAt = 0;
let consumed = false;
let wasListening = false;

export default function VoicePanel({ onClose }: { onClose: () => void }) {
  const v = useVoice();
  const auth = useOps((s) => s.auth);
  const [text, setText] = useState('');
  const [settings, setSettings] = useState(false);
  const log = useRef<HTMLDivElement>(null);

  // Pre-open the session as soon as the panel opens, so the first phrase does not wait for the handshake.
  useEffect(() => {
    if (auth === 'in' && useVoice.getState().conn === 'off') connect();
  }, [auth]);
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [v.turns, v.interim, v.confirm]);

  const send = () => {
    if (!text.trim()) return;
    typed(text);
    setText('');
  };

  return (
    <section className={`card voice ph-${v.phase}`} aria-label="Luna, asistente de voz">
      <header>
        <span className={`v-dot ph-${v.phase}`} />
        <b>Luna</b>
        <span className="v-state" aria-live="polite">{auth !== 'in' ? 'Sin sesión' : v.micMuted ? 'Micrófono silenciado' : v.standby ? 'En espera — toca o di «Luna»' : v.conn === 'connecting' ? 'Conectando…' : v.conn === 'ready' ? (v.talking && v.phase === 'idle' ? 'En conversación' : v.slow ? 'Un momento…' : PHASE_ES[v.phase]) : v.conn === 'error' ? 'Sin conexión' : v.talking ? 'Reconectando…' : 'Desconectada'}</span>
        {(v.phase === 'speaking' || v.phase === 'thinking') && <button className="link" onClick={interrupt}>Parar</button>}
        {v.talking && v.sttAvailable && (
          <button className={`btn-soft v-mic${v.micMuted ? ' off' : ''}`} aria-pressed={v.micMuted} onClick={() => setMicMuted(!v.micMuted)} title={v.micMuted ? 'Volver a escuchar' : 'Apagar el micrófono por completo (la conversación sigue abierta)'}>
            {v.micMuted ? 'Activar micrófono' : 'Silenciar micrófono'}
          </button>
        )}
        {v.talking && <button className="btn-soft v-end" onClick={() => endConversation(true)}>Terminar</button>}
        <button className="x" onClick={() => setSettings(!settings)} aria-label="Ajustes de voz" aria-expanded={settings}>⚙</button>
        <button className="x" onClick={() => { disconnect(); onClose(); }} aria-label="Cerrar a Luna">×</button>
      </header>

      {settings && (
        <div className="v-settings">
          <label>Voz
            <select value={v.voice} onChange={(e) => setVoiceSetting({ voice: e.target.value })}>
              <option value="salome">Salomé (Colombia)</option>
              <option value="gonzalo">Gonzalo (Colombia)</option>
            </select>
          </label>
          <label>Pausa para enviar
            <select value={v.pause} onChange={(e) => setVoiceSetting({ pause: e.target.value as 'fast' | 'normal' | 'slow' })} aria-label="Pausa antes de enviar">
              <option value="fast">Rápida · 1,2 s</option>
              <option value="normal">Normal · 1,8 s</option>
              <option value="slow">Pausada · 3 s</option>
            </select>
          </label>
          <label>Modo
            <select value={v.mode} onChange={(e) => setVoiceSetting({ mode: e.target.value as 'conversation' | 'manual' })} aria-label="Modo de conversación">
              <option value="conversation">Conversación continua</option>
              <option value="manual">Un toque por pregunta</option>
            </select>
          </label>
          {v.mode === 'manual' && <label className="chk"><input type="checkbox" checked={v.autoListen} onChange={(e) => setVoiceSetting({ autoListen: e.target.checked })} /> Volver a escuchar cuando termine de hablar</label>}
          <label className="chk"><input type="checkbox" checked={v.mute} onChange={(e) => setVoiceSetting({ mute: e.target.checked })} /> Silenciar a Luna (no habla, solo texto)</label>
          <AnnounceToggle />
          <EarconToggle />
          <div className="muted small">«Silenciar micrófono» (botón) apaga el micrófono por completo. Si lo pides por voz («Luna, silencio», «pausa», «no escuches»), Luna queda en espera: nada llega a su cerebro, pero sigue oyendo su nombre para volver. «Luna, cállate» o «para» solo corta lo que está diciendo.</div>
          {v.timing && <div className="muted small">Última respuesta: primer texto {v.timing.firstTextMs ?? '–'} ms · primer audio {v.timing.firstAudioMs ?? '–'} ms</div>}
        </div>
      )}

      {auth !== 'in' ? (
        <div className="login-hint">
          <b>Inicia sesión en Paperclip</b>
          <span>Luna usa tu sesión de Paperclip para consultar y actuar, y solo responde con una sesión activa.</span>
          <div>
            <a className="btn-primary" href={paperclipLoginUrl()} target="_blank" rel="noopener noreferrer">Abrir Paperclip</a>
            <button className="link" onClick={recheckSession}>Ya he iniciado sesión</button>
          </div>
        </div>
      ) : (
        <>
          <div className="v-log" ref={log}>
            {v.turns.length === 0 && (
              <div className="muted v-empty">
                {!v.sttAvailable ? 'Este navegador no tiene dictado por voz: escribe abajo.' : v.mode === 'conversation' ? 'Toca el micrófono y habla con naturalidad: Luna te responde y vuelve a escuchar, hasta que digas «eso es todo» o toques Terminar.' : 'Mantén pulsado el micrófono para hablar, o tócalo una vez.'} Prueba: «¿qué está bloqueado?», «¿qué me espera?», «¿cómo va el portal?».
                {flags.readonly && ' Modo de solo lectura: solo consultas.'}
              </div>
            )}
            {v.turns.slice(-8).map((t) => (
              <div key={t.id} className={`v-turn ${t.role}`}>{t.text}</div>
            ))}
            {(v.phase === 'listening' || v.interim) && (
              <div className="v-capture" aria-live="off">
                <div className="v-turn user interim">{v.interim || 'Te escucho…'}</div>
                {/* The bar empties while the pause runs: when it is gone, the phrase is sent. Speaking again refills it. */}
                {v.countdown && <span className="v-count" key={v.countdown.until} style={{ animationDuration: `${v.countdown.total}ms` }} aria-label="Enviando al terminar la pausa" />}
                {v.interim && (
                  <div className="v-capture-actions">
                    <button className="link" onClick={sendCaptureNow}>Enviar ya</button>
                    <button className="link danger" onClick={discardCapture}>Borrar</button>
                  </div>
                )}
              </div>
            )}
            {v.micMuted && (
              <div className="v-muted" role="status">
                <b>Micrófono silenciado</b>
                <span>No se captura audio ni se envía nada. La conversación sigue abierta y Luna puede hablar. Por voz («Luna, silencio») solo queda en espera y sigue oyendo su nombre.</span>
                <button className="btn-primary" onClick={() => setMicMuted(false)}>Activar micrófono</button>
              </div>
            )}
            {v.confirm && (
              <div className={`v-confirm${v.confirm.op.danger ? ' danger' : ''}`} role="alertdialog" aria-label="Confirmar operación">
                <b>{v.confirm.op.title}</b>
                <dl>
                  {v.confirm.op.lines.map((l, i) => (
                    <div key={i}><dt>{l.label}</dt><dd>{l.value}</dd></div>
                  ))}
                </dl>
                <div className="v-actions">
                  <button className={v.confirm.op.danger ? 'btn-danger' : 'btn-primary'} disabled={v.confirm.busy} onClick={() => void acceptConfirm()}>{v.confirm.busy ? 'Haciendo…' : 'Confirmar'}</button>
                  <button className="btn-soft" disabled={v.confirm.busy} onClick={() => cancelConfirm()}>Cancelar</button>
                </div>
                <span className="muted small">También puedes decir «sí» o «dale». Cualquier otra cosa cancela.</span>
              </div>
            )}
            {v.error && <div className="ops-err" role="alert">{v.error}</div>}
          </div>
          <div className="v-input">
            <input
              value={text}
              placeholder={v.confirm ? 'Di o escribe «sí» para confirmar' : 'Escribe a Luna…'}
              aria-label="Escribir a Luna"
              enterKeyHint="send"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button className="send" onClick={send} disabled={!text.trim()} aria-label="Enviar">➤</button>
          </div>
        </>
      )}
    </section>
  );
}

/** "Avisarme de preguntas nuevas": Luna announces agents' new questions during a conversation. */
function AnnounceToggle() {
  const [on, setOn] = useState(announceEnabled);
  return (
    <label className="chk" title="En una conversación, Luna te lee las preguntas nuevas de los agentes y puedes responderlas por voz. «No me interrumpas» las pausa.">
      <input type="checkbox" checked={on} onChange={(e) => { setAnnounceEnabled(e.target.checked); setOn(e.target.checked); }} /> Avisarme de preguntas nuevas
    </label>
  );
}

function EarconToggle() {
  const [on, setOn] = useState(earconsEnabled);
  return (
    <label className="chk"><input type="checkbox" checked={on} onChange={(e) => { setEarconsEnabled(e.target.checked); setOn(e.target.checked); }} /> Sonidos de aviso (escuchando, enviado, error)</label>
  );
}
