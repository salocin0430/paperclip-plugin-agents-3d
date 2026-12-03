// Full Markdown reader pipeline. Documents are untrusted (agents write most of them, and this page holds a
// Paperclip session), so the model is the same as in ops/md.ts, with more formatting allowed:
//   1. marked renders GFM; raw HTML in the source is escaped to text.
//   2. DOMPurify keeps an allow-list of tags; no script/style/iframe/svg/object, no event handlers, and only
//      http(s)/mailto/relative/anchor URLs. Images never get a src here.
//   3. A detached-DOM pass adds heading ids + table of contents, table wrappers, copy buttons, callouts.
//      Images are resolved by the viewer: relative ones are fetched from the authenticated file endpoint and
//      shown from blob: URLs; remote ones become a placeholder that only opens on request.
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import { Marked, type Tokens } from 'marked';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface TocEntry { id: string; text: string; level: number }
export interface Rendered { node: HTMLElement; toc: TocEntry[]; meta: Array<[string, string]>; hasMermaid: boolean; title: string | null }

function makeMarked(highlight: boolean): Marked {
  return new Marked({
    gfm: true,
    breaks: false,
    async: false,
    renderer: {
      html: (token) => esc(token.text),
      image: (token: Tokens.Image) => `<img data-src="${esc(token.href)}" alt="${esc(token.text || '')}"${token.title ? ` title="${esc(token.title)}"` : ''}>`,
      checkbox: (token: Tokens.Checkbox) => `<span class="md-check${token.checked ? ' on' : ''}">${token.checked ? '☑' : '☐'}</span> `,
      code: (token: Tokens.Code) => {
        const lang = (token.lang ?? '').trim().split(/\s+/)[0]!.toLowerCase().replace(/[^a-z0-9+#-]/g, '');
        if (lang === 'mermaid') return `<pre class="md-mermaid"><code>${esc(token.text)}</code></pre>`;
        let body = esc(token.text);
        if (highlight && lang && hljs.getLanguage(lang) && token.text.length < 60_000) {
          try { body = hljs.highlight(token.text, { language: lang, ignoreIllegals: true }).value; } catch { /* plain */ }
        }
        return `<pre class="md-code" data-lang="${esc(lang)}"><code class="hljs">${body}</code></pre>`;
      },
    },
  });
}

const purifier = DOMPurify(window);
purifier.addHook('afterSanitizeAttributes', (node) => {
  const cls = node.getAttribute?.('class');
  if (cls) {
    const kept = cls.split(/\s+/).filter((c) => /^(hljs[\w-]*|md-[\w-]+|on|language-[\w-]+)$/.test(c));
    if (kept.length) node.setAttribute('class', kept.join(' '));
    else node.removeAttribute('class');
  }
  if (node.tagName === 'IMG') node.removeAttribute('src');
});
const CONFIG = {
  ALLOWED_TAGS: ['p', 'br', 'strong', 'b', 'em', 'i', 'del', 's', 'code', 'pre', 'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span', 'sup', 'sub', 'img', 'kbd', 'mark', 'dl', 'dt', 'dd', 'section'],
  ALLOWED_ATTR: ['href', 'title', 'align', 'class', 'alt', 'data-src', 'data-lang', 'start', 'colspan', 'rowspan'],
  // Relative paths and #anchors are allowed (the viewer resolves them); javascript:, data:, vbscript:, file: are not.
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#|\.{0,2}\/|[^:/?#]+(?:[/?#]|$)|[^:]*$)/i,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  RETURN_TRUSTED_TYPE: false,
};

/** Leading YAML-ish front matter → key/value rows (shown as a small table; never interpreted). */
function frontMatter(src: string): { body: string; meta: Array<[string, string]> } {
  const m = /^﻿?---\r?\n([\s\S]{0,4000}?)\r?\n---\r?\n?/.exec(src);
  if (!m) return { body: src, meta: [] };
  const meta: Array<[string, string]> = [];
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([\w .-]{1,40}):\s*(.*)$/.exec(line);
    if (kv) meta.push([kv[1]!.trim(), kv[2]!.trim().replace(/^["']|["']$/g, '').slice(0, 300)]);
    else if (meta.length && /^\s+-?\s*\S/.test(line)) meta[meta.length - 1]![1] += ` ${line.trim()}`;
  }
  return { body: src.slice(m[0].length), meta: meta.slice(0, 30) };
}

/** Footnotes ([^id] and "[^id]: text"), handled outside fenced code. */
function footnotes(src: string): string {
  const defs = new Map<string, string>();
  const parts = src.split(/(^```[\s\S]*?^```[^\n]*$|^~~~[\s\S]*?^~~~[^\n]*$)/m);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i]!.replace(/^\[\^([\w-]{1,40})\]:[ \t]*(.+(?:\n(?: {2,}|\t).+)*)$/gm, (_m, id: string, text: string) => {
      defs.set(id, text.replace(/\n\s+/g, ' '));
      return '';
    });
  }
  if (!defs.size) return src;
  const order: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i]!.replace(/\[\^([\w-]{1,40})\]/g, (m, id: string) => {
      if (!defs.has(id)) return m;
      if (!order.includes(id)) order.push(id);
      return `<sup>[${order.indexOf(id) + 1}](#nota-${id})</sup>`;
    });
  }
  // The <sup> above is escaped by the html renderer; mark it so the DOM pass can restore it safely.
  const out = parts.join('').replace(/<sup>(\[\d+\]\(#nota-[\w-]+\))<\/sup>/g, '⟦sup⟧$1⟦/sup⟧');
  if (!order.length) return out;
  return `${out}\n\n---\n\n${order.map((id, n) => `${n + 1}. ⟦nota:${id}⟧ ${defs.get(id)}`).join('\n')}\n`;
}

const idOf = (text: string, used: Set<string>): string => {
  const b = text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'seccion';
  let id = b;
  for (let n = 2; used.has(id); n++) id = `${b}-${n}`;
  used.add(id);
  return id;
};
/** Anchor ids live in their own namespace so a document can never shadow an element of the app. */
export const ANCHOR = 'doc-';

export function renderDocument(source: string): Rendered {
  const big = source.length > 400_000;
  const { body, meta } = frontMatter(source);
  let html: string;
  try {
    html = purifier.sanitize(makeMarked(!big).parse(footnotes(body)) as string, CONFIG) as unknown as string;
  } catch {
    html = `<pre>${esc(source)}</pre>`;
  }
  const node = document.createElement('div');
  node.className = 'md-body';
  node.innerHTML = html; // sanitised above
  // Restore footnote markers (text only → elements built here, never parsed from the document).
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const t of texts) {
    if (t.data.includes('⟦nota:')) {
      const m = /⟦nota:([\w-]+)⟧\s?/.exec(t.data);
      if (m) {
        t.data = t.data.replace(m[0], '');
        const li = t.parentElement?.closest('li');
        if (li) li.id = `${ANCHOR}nota-${m[1]}`;
      }
    }
    if (t.data.includes('⟦sup⟧') || t.data.includes('⟦/sup⟧')) t.data = t.data.replace(/⟦\/?sup⟧/g, '');
  }
  node.querySelectorAll('a[href^="#nota-"]').forEach((a) => {
    const sup = document.createElement('sup');
    sup.className = 'md-fn';
    a.replaceWith(sup);
    sup.append(a);
  });
  const used = new Set<string>();
  const toc: TocEntry[] = [];
  let title: string | null = null;
  node.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((h) => {
    const text = (h.textContent ?? '').trim();
    const id = idOf(text, used);
    h.id = ANCHOR + id;
    const level = Number(h.tagName[1]);
    if (level === 1 && !title) title = text;
    if (level <= 4 && text) toc.push({ id, text, level });
  });
  node.querySelectorAll('table').forEach((t) => {
    const wrap = document.createElement('div');
    wrap.className = 'md-table';
    t.replaceWith(wrap);
    wrap.append(t);
  });
  node.querySelectorAll('pre.md-code').forEach((pre) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'md-copy';
    b.textContent = 'Copiar';
    const lang = pre.getAttribute('data-lang');
    if (lang) {
      const tag = document.createElement('span');
      tag.className = 'md-lang';
      tag.textContent = lang;
      pre.prepend(tag);
    }
    pre.prepend(b);
  });
  node.querySelectorAll('blockquote').forEach((q) => {
    const p = q.querySelector('p');
    const m = p && /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|NOTA|AVISO|IMPORTANTE)\]\s*/i.exec(p.textContent ?? '');
    if (!m || !p) return;
    const kind = m[1]!.toUpperCase();
    q.className = `md-callout md-${/WARN|CAUT|AVISO/.test(kind) ? 'warn' : /IMPORT/.test(kind) ? 'important' : /TIP/.test(kind) ? 'tip' : 'note'}`;
    const first = p.firstChild;
    if (first?.nodeType === 3) (first as Text).data = (first as Text).data.replace(/^\s*\[![A-Z]+\]\s*/i, '');
    const label = document.createElement('b');
    label.className = 'md-callout-t';
    label.textContent = { NOTE: 'Nota', NOTA: 'Nota', TIP: 'Consejo', IMPORTANT: 'Importante', IMPORTANTE: 'Importante', WARNING: 'Aviso', AVISO: 'Aviso', CAUTION: 'Cuidado' }[kind] ?? 'Nota';
    q.prepend(label);
  });
  return { node, toc, meta, hasMermaid: !!node.querySelector('pre.md-mermaid'), title };
}

/** "a/b/doc.md" + "../img/x.png" → "a/img/x.png"; null when it would leave the workspace root or is not relative. */
export function resolveRel(docPath: string, href: string): { path: string; anchor: string | null } | null {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return null;
  let anchor: string | null = null;
  let h = href;
  const hash = h.indexOf('#');
  if (hash >= 0) {
    anchor = h.slice(hash + 1);
    h = h.slice(0, hash);
  }
  h = h.split('?')[0]!;
  try { h = decodeURIComponent(h); } catch { /* keep as is */ }
  const stack = h.startsWith('/') ? [] : docPath.split('/').slice(0, -1);
  for (const part of h.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!stack.length) return null;
      stack.pop();
    } else stack.push(part);
  }
  if (h.startsWith('/')) return null;
  return { path: stack.join('/'), anchor };
}
