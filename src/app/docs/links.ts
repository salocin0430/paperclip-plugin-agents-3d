// Workspace paths mentioned in comments and transcripts become links that open the reader — but only when
// the documents service resolves them to exactly one viewable file of this company. Anything else stays text.
import { getDocs } from './api';
import { openViewer } from './state';

const EXT = '(?:md|markdown|txt|pdf|png|jpe?g|gif|webp|svg|csv|json|ya?ml|log|obj|glb|gltf|stl|dxf)';
// Container paths may go several folders deep; folder names never contain spaces (only the file name may),
// so a match can never run across the words that follow it.
const PATH = new RegExp(`(?:/paperclip/workspaces/[\\w.@-]+/(?:[\\w.@()-]+/)*|(?:[\\w.@-]+/)+)[\\w.@ ()-]*[\\w)]\\.${EXT}\\b`, 'gi');
const cache = new Map<string, string | null>();

export function linkifyPaths(root: HTMLElement, companyId: string): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found: Array<{ node: Text; hits: string[] }> = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest('a, .ws-link, textarea')) continue;
    const hits = node.data.match(PATH)?.filter((h) => !/^https?:/i.test(h) && !h.includes('//'));
    if (hits?.length) found.push({ node, hits: hits.slice(0, 6) });
  }
  if (!found.length) return;
  const ask = [...new Set(found.flatMap((f) => f.hits))].filter((p) => !cache.has(`${companyId}|${p}`)).slice(0, 30);
  const apply = () => {
    for (const { node, hits } of found) {
      if (!node.isConnected) continue;
      let rest: Text = node;
      for (const h of hits) {
        const target = cache.get(`${companyId}|${h}`);
        const at = rest.data.indexOf(h);
        if (!target || at < 0) continue;
        const mid = rest.splitText(at);
        const after = mid.splitText(h.length);
        const a = document.createElement('a');
        a.className = 'ws-link';
        a.href = '#';
        a.title = 'Abrir en el lector';
        a.textContent = h;
        a.addEventListener('click', (ev) => {
          ev.preventDefault();
          openViewer({ kind: 'ws', companyId, path: target });
        });
        mid.replaceWith(a);
        rest = after;
      }
    }
  };
  if (!ask.length) return apply();
  void getDocs().wsResolve(companyId, ask).then((res) => {
    for (const p of ask) cache.set(`${companyId}|${p}`, res[p] ?? null);
    apply();
  }, () => {});
}
