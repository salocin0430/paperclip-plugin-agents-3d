// Host simulator: loads dist/ui/index.js exactly the way Paperclip's plugin loader does (fetch the source,
// rewrite bare `react` / `@paperclipai/plugin-sdk/ui` imports to blob: shims that read
// globalThis.__paperclipPluginBridge__, import the rewritten module from a blob: URL) and mounts the
// three slot components with a fake host context. Served at /host-sim.html by scripts/serve-demo.mjs,
// with the plugin UI at /_plugins/agents-3d/ui/ like Paperclip. Uses `?a3d-demo=1` data.
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as ReactJsxRuntime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";

const nav = {
  resolveHref: (to: string) => (to.startsWith("/ACME/") ? to : `/ACME${to}`),
  navigate: (to: string) => console.log("[host] navigate", to),
  linkProps: (to: string) => ({ href: nav.resolveHref(to), onClick: (e: React.MouseEvent) => e.preventDefault() }),
};
const sdkUi = {
  useHostNavigation: () => nav,
  useHostContext: () => ({ companyId: "c-acme", companyPrefix: "ACME", projectId: null, entityId: null, entityType: null, userId: "u1" }),
  MarkdownBlock: ({ content }: { content: string }) => React.createElement("div", { className: "host-md" }, content),
};
(globalThis as unknown as Record<string, unknown>).__paperclipPluginBridge__ = { react: React, reactDom: ReactDOM, reactJsxRuntime: ReactJsxRuntime, sdkUi };

function blob(src: string): string {
  return URL.createObjectURL(new Blob([src], { type: "application/javascript" }));
}
function reactShim(): string {
  const names = Object.keys(React).filter((n) => n !== "default" && /^[A-Za-z_$][\w$]*$/.test(n));
  return blob(`const R = globalThis.__paperclipPluginBridge__.react; export default R;\n${names.map((n) => `export const ${n} = R.${n};`).join("\n")}`);
}
const shims: Record<string, string> = {
  react: reactShim(),
  "react/jsx-runtime": blob(`const RT = globalThis.__paperclipPluginBridge__.reactJsxRuntime; export const jsx = RT.jsx; export const jsxs = RT.jsxs; export const Fragment = RT.Fragment;`),
  "react-dom": blob(`const RD = globalThis.__paperclipPluginBridge__.reactDom; export default RD; export const createPortal = RD.createPortal; export const flushSync = RD.flushSync;`),
  "@paperclipai/plugin-sdk/ui": blob(`const S = globalThis.__paperclipPluginBridge__.sdkUi; export const useHostNavigation = S.useHostNavigation; export const useHostContext = S.useHostContext; export const MarkdownBlock = S.MarkdownBlock;`),
};

async function main() {
  const res = await fetch(`/_plugins/agents-3d/ui/index.js?v=sim`);
  let src = await res.text();
  for (const [spec, url] of Object.entries(shims)) {
    for (const q of ['"', "'"]) {
      src = src.replaceAll(` from ${q}${spec}${q}`, ` from "${url}"`).replaceAll(`import ${q}${spec}${q}`, `import "${url}"`);
    }
  }
  if (/from\s*["'](react|@paperclipai)/.test(src)) throw new Error("bare import left after rewrite");
  const mod = (await import(/* @vite-ignore */ blob(src))) as Record<string, React.ComponentType<{ context: unknown }>>;
  const context = { companyId: "c-acme", companyPrefix: "ACME", projectId: null, entityId: null, entityType: null, userId: "u1" };
  const Page = mod.Agents3DPage!, Side = mod.Agents3DSidebarLink!, Widget = mod.Agents3DDashboardWidget!;
  createRoot(document.getElementById("root")!).render(
    <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", height: "100vh", fontFamily: "system-ui" }}>
      <aside style={{ background: "#f4f5f7", padding: 12, display: "flex", flexDirection: "column", gap: 12 }}>
        <b>Host sidebar</b>
        <div id="slot-sidebar"><Side context={context} /></div>
        <div id="slot-widget" style={{ background: "#fff", padding: 12, borderRadius: 8 }}><Widget context={context} /></div>
      </aside>
      <main style={{ padding: 16 }}>
        <div style={{ height: 40, fontWeight: 700 }}>Host header</div>
        <div id="slot-page"><Page context={context} /></div>
      </main>
    </div>,
  );
}
main().catch((e) => {
  document.body.textContent = `host-sim failed: ${e}`;
  console.error(e);
});
