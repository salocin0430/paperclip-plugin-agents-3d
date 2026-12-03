// Standalone demo: renders the plugin's 3D app outside Paperclip with invented demo data.
// It provides the same React bridge Paperclip gives plugins, then loads the built app module.
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as ReactJsxRuntime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";

(globalThis as unknown as Record<string, unknown>).__paperclipPluginBridge__ = { react: React, reactDom: ReactDOM, reactJsxRuntime: ReactJsxRuntime };

type AppProps = { companyId: string | null; assetBase: string; demo: boolean; host?: { canWrite?: boolean } };

async function main() {
  const url = new URL("./ui/app/app.js", window.location.href).href;
  const mod = (await import(/* @vite-ignore */ url)) as { Agents3DApp: React.ComponentType<AppProps> };
  const params = new URLSearchParams(window.location.search);
  const company = params.get("company");
  const el = document.getElementById("root")!;
  createRoot(el).render(
    <div className="a3d-root" style={{ position: "fixed", inset: 0 }}>
      <mod.Agents3DApp companyId={company === "valley" ? null : company ?? "c-acme"} assetBase={new URL("./ui/", window.location.href).href} demo host={{ canWrite: true }} />
    </div>,
  );
}

void main();
