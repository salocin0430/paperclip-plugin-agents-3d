// Minimal CSS scoper: prefixes every selector with a root class so the plugin's styles never leak into
// Paperclip's UI. Handles nested @media/@supports; leaves @keyframes and @font-face alone.
// `:root`, `html` and `body` map to the root itself.

function scopeSelector(sel, scope) {
  return sel
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      if (s === ":root" || s === "html" || s === "body") return scope;
      if (/^(:root|html|body)\b/.test(s)) return `${scope}${s.replace(/^(:root|html|body)/, "")}`;
      if (s.startsWith(scope)) return s;
      return `${scope} ${s}`;
    })
    .join(", ");
}

export function prefixCss(css, scope) {
  let out = "";
  let i = 0;
  const n = css.length;
  const readBlock = (start) => {
    // returns index after the matching closing brace of the block opened at `start` ('{').
    let depth = 0;
    for (let k = start; k < n; k++) {
      const c = css[k];
      if (c === "/" && css[k + 1] === "*") {
        k = css.indexOf("*/", k + 2) + 1;
        if (k === 0) return n;
        continue;
      }
      if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) return k + 1;
      }
    }
    return n;
  };
  while (i < n) {
    if (css.startsWith("/*", i)) {
      const end = css.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      out += css.slice(i, stop);
      i = stop;
      continue;
    }
    const brace = css.indexOf("{", i);
    if (brace < 0) {
      out += css.slice(i);
      break;
    }
    const head = css.slice(i, brace);
    const end = readBlock(brace);
    const body = css.slice(brace + 1, end - 1);
    const trimmed = head.trim();
    const lead = head.slice(0, head.length - head.trimStart().length);
    if (/^@(media|supports|container|layer)\b/.test(trimmed)) out += `${lead}${trimmed} {${prefixCss(body, scope)}}`;
    else if (trimmed.startsWith("@")) out += `${lead}${trimmed} {${body}}`;
    else out += `${lead}${scopeSelector(trimmed, scope)} {${body}}`;
    i = end;
  }
  return out;
}
