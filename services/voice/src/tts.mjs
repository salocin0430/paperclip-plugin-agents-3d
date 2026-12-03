// Neural voices through the Edge read-aloud endpoint (unofficial, free). VOICE_TTS_VOICES picks them:
// JSON { "key": "<Edge voice name>" }; the keys are what the browser offers in its voice menu.
// The default keys match the plugin's menu (two Spanish, Colombia voices). One connection per
// session, sentences synthesised in order. Any failure is reported so the browser can fall back to its
// own speechSynthesis for that sentence.
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

const DEFAULT_VOICES = { salome: 'es-CO-SalomeNeural', gonzalo: 'es-CO-GonzaloNeural' };
function readVoices() {
  try {
    const v = process.env.VOICE_TTS_VOICES ? JSON.parse(process.env.VOICE_TTS_VOICES) : null;
    if (v && typeof v === 'object' && Object.keys(v).length && Object.values(v).every((x) => typeof x === 'string' && /^[A-Za-z]{2,3}-[A-Za-z0-9]{2,4}-[A-Za-z]+Neural$/.test(x))) return v;
  } catch { /* fall back */ }
  return DEFAULT_VOICES;
}
export const VOICES = readVoices();

/** Text made for the ear: no markdown leftovers, ticket keys read as "ACME 874". */
export function speakable(text) {
  return text
    .replace(/[*_`#>|~]+/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' un enlace ')
    .replace(/\b([A-Za-z]{2,6})-(\d{1,6})\b/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

export function createTts(voiceKey) {
  let tts = null;
  let voice = VOICES[voiceKey] ?? Object.values(VOICES)[0];
  const connect = async () => {
    const t = new MsEdgeTTS();
    await t.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
    tts = t;
  };
  return {
    setVoice(key) {
      const next = VOICES[key];
      if (next && next !== voice) {
        voice = next;
        try { tts?.close(); } catch { /* ignore */ }
        tts = null;
      }
    },
    /** Opens the connection ahead of the first sentence. */
    warm() {
      if (!tts) connect().catch(() => {});
    },
    async synth(text) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (!tts) await connect();
          const { audioStream } = tts.toStream(text);
          const chunks = [];
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('tts timeout')), 8000);
            audioStream.on('data', (c) => chunks.push(c));
            audioStream.on('end', () => { clearTimeout(timer); resolve(); });
            audioStream.on('close', () => { clearTimeout(timer); resolve(); });
            audioStream.on('error', (e) => { clearTimeout(timer); reject(e); });
          });
          const buf = Buffer.concat(chunks);
          if (buf.length < 200) throw new Error('empty audio');
          return buf;
        } catch (err) {
          try { tts?.close(); } catch { /* ignore */ }
          tts = null;
          if (attempt === 1) throw err;
        }
      }
      throw new Error('unreachable');
    },
    close() {
      try { tts?.close(); } catch { /* ignore */ }
      tts = null;
    },
  };
}
