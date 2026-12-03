// Production entry. The gate has no bypass: a connection may spend the owner's Claude quota only if
//  (a) its Origin is one of the app's own origins (same allow-list nginx uses), and
//  (b) the cookie it carries is a valid Paperclip board session, checked against Paperclip itself.
// The cookie is forwarded once for that check and is never stored or logged.
import { start } from './server.mjs';

const ORIGIN_RE = new RegExp(`^(?:${process.env.APP_ORIGIN_REGEX || 'https?://(localhost|127\\.0\\.0\\.1)(:[0-9]+)?'})$`);
const PAPERCLIP = (process.env.PAPERCLIP_UPSTREAM || 'http://127.0.0.1:3100').replace(/\/+$/, '');

async function authenticate(req) {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !ORIGIN_RE.test(origin)) return null;
  const cookie = req.headers.cookie;
  if (typeof cookie !== 'string' || !cookie) return null;
  try {
    const res = await fetch(`${PAPERCLIP}/api/auth/get-session`, {
      headers: { cookie, accept: 'application/json', host: new URL(PAPERCLIP).host },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const body = await res.json();
    const id = body?.user?.id ?? body?.session?.userId;
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}

// Model access: either a Claude login folder mounted at $HOME/.claude (CLAUDE_LOGIN_DIR in compose), or an
// ANTHROPIC_API_KEY in the environment. VOICE_AUTH=login refuses to start with an API key set, so a
// subscription-only deployment cannot silently bill an API key.
const auth = process.env.VOICE_AUTH || (process.env.ANTHROPIC_API_KEY ? 'api_key' : 'login');
if (auth === 'login' && process.env.ANTHROPIC_API_KEY) {
  console.error('VOICE_AUTH=login but ANTHROPIC_API_KEY is set: unset one of them.');
  process.exit(1);
}
if (auth === 'api_key' && !process.env.ANTHROPIC_API_KEY) {
  console.error('VOICE_AUTH=api_key needs ANTHROPIC_API_KEY.');
  process.exit(1);
}
console.log(JSON.stringify({ event: 'auth_mode', mode: auth }));
const [host, port] = (process.env.LISTEN || '127.0.0.1:5184').split(':');
start({ host, port: Number(port), authenticate });
