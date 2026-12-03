// Markdown → safe HTML. Ticket bodies and comments are written by agents (and may quote arbitrary web
// content) while this page holds a Paperclip session, so the pipeline is deliberately strict:
//   1. marked renders markdown; raw HTML in the source is escaped to text, images become plain links.
//   2. DOMPurify keeps a small allow-list of formatting tags, with only http(s)/mailto links.
//   3. Every link opens in a new tab with rel="noopener noreferrer nofollow".
import DOMPurify from 'dompurify';
import { Marked } from 'marked';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const marked = new Marked({
  gfm: true,
  breaks: true,
  async: false,
  renderer: {
    html: (token) => esc(token.text),
    image: (token) => `<a href="${esc(token.href)}">${esc(token.text || token.href)}</a>`,
  },
});

const purifier = DOMPurify(window);
purifier.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer nofollow');
  }
});

const CONFIG = {
  ALLOWED_TAGS: ['p', 'br', 'strong', 'b', 'em', 'i', 'del', 's', 'code', 'pre', 'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span'],
  ALLOWED_ATTR: ['href', 'title', 'align'],
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:)/i,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  RETURN_TRUSTED_TYPE: false,
};

const cache = new Map<string, string>();

export function renderMarkdown(source: string): string {
  const hit = cache.get(source);
  if (hit !== undefined) return hit;
  let html: string;
  try {
    html = purifier.sanitize(marked.parse(source) as string, CONFIG) as unknown as string;
  } catch {
    html = esc(source);
  }
  if (cache.size > 400) cache.clear();
  cache.set(source, html);
  return html;
}
