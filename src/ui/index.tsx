// Plugin UI entry. Paperclip imports this module for every mounted slot, so it stays tiny: the 3D app
// (three.js, react-three-fiber, models) is a separate module fetched only when the page is opened.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import {
  MarkdownBlock,
  useHostNavigation,
  usePluginData,
  type PluginPageProps,
  type PluginSidebarProps,
  type PluginWidgetProps,
} from "@paperclipai/plugin-sdk/ui";
import { PAGE_ROUTE, PLUGIN_ID, PLUGIN_VERSION } from "../constants.js";
import { s } from "./strings.js";

/**
 * Paperclip serves the plugin's `dist/ui/` folder at `/_plugins/<install id>/ui/`. The install id is a
 * per-instance uuid (some host versions fail on the plugin key), so it is looked up once from the host's
 * own UI-contributions list. The entry is evaluated from a blob: URL, so URLs must be absolute.
 */
export const UI_BASE = `/_plugins/${PLUGIN_ID}/ui/`;

let resolvedBase: string | null = null;
let basePromise: Promise<string> | null = null;

/** Absolute URL: a root-relative specifier cannot be resolved from a blob: module. */
function uiBaseUrl(): string {
  return `${window.location.origin}${resolvedBase ?? UI_BASE}`;
}

/** The host fetched this entry from /_plugins/<install id>/ui/index.js before evaluating it as a blob. */
function baseFromLoadedEntry(): string | null {
  try {
    const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    for (let i = entries.length - 1; i >= 0; i--) {
      const m = /\/_plugins\/([0-9a-f-]{36})\/ui\/index\.js/i.exec(entries[i]!.name);
      if (m) return `/_plugins/${m[1]}/ui/`;
    }
  } catch {
    /* no resource timing */
  }
  return null;
}

async function lookupBase(): Promise<string> {
  try {
    const r = await fetch("/api/plugins/ui-contributions", { credentials: "same-origin", headers: { accept: "application/json" } });
    const list: unknown = r.ok ? await r.json() : null;
    const mine = Array.isArray(list)
      ? (list as { pluginId?: unknown; pluginKey?: unknown }[]).find((c) => c?.pluginKey === PLUGIN_ID)
      : undefined;
    if (typeof mine?.pluginId === "string") return `/_plugins/${encodeURIComponent(mine.pluginId)}/ui/`;
  } catch {
    /* fall through */
  }
  const fromEntry = baseFromLoadedEntry();
  if (fromEntry) return fromEntry;
  throw new Error("Could not find this plugin's install id");
}

function resolveBase(): Promise<string> {
  if (resolvedBase) return Promise.resolve(resolvedBase);
  basePromise ??= lookupBase().then(
    (base) => (resolvedBase = base),
    (err: unknown) => {
      basePromise = null;
      throw err;
    },
  );
  return basePromise;
}

interface AppModule {
  Agents3DApp: ComponentType<{
    companyId: string | null;
    assetBase: string;
    demo?: boolean;
    host?: {
      href?: (path: string) => string;
      navigate?: (path: string) => void;
      Markdown?: ComponentType<{ content: string; className?: string }>;
      canWrite?: boolean;
      servicesBase?: string | null;
    };
    onNavigateCompany?: (c: { id: string; key: string }) => boolean;
  }>;
}

let appPromise: Promise<AppModule> | null = null;

function loadApp(): Promise<AppModule> {
  appPromise ??= resolveBase().then(() => import(/* @vite-ignore */ `${uiBaseUrl()}app/app.js?v=${PLUGIN_VERSION}`) as Promise<AppModule>).catch((err: unknown) => {
    appPromise = null;
    throw err;
  });
  return appPromise;
}

/** Fills the space left under the host header, whatever the host layout is. */
function useFillHeight(ref: React.RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      if (document.fullscreenElement === el) {
        el.style.height = "";
        return;
      }
      const top = el.getBoundingClientRect().top + window.scrollY;
      el.style.height = `${Math.max(420, window.innerHeight - Math.max(0, top) - 16)}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    document.addEventListener("fullscreenchange", fit);
    return () => {
      window.removeEventListener("resize", fit);
      document.removeEventListener("fullscreenchange", fit);
    };
  }, [ref]);
}

export function Agents3DPage({ context }: PluginPageProps) {
  const nav = useHostNavigation();
  const root = useRef<HTMLDivElement>(null);
  // Operator config (instance config `servicesBaseUrl`): enables the optional companion services.
  const services = usePluginData<{ servicesBaseUrl?: string | null }>("services", {});
  const servicesBase = typeof services.data?.servicesBaseUrl === "string" ? services.data.servicesBaseUrl : null;
  const [mod, setMod] = useState<AppModule | null>(null);
  const [failed, setFailed] = useState(false);
  useFillHeight(root);

  const load = useCallback(() => {
    setFailed(false);
    loadApp().then(setMod, (err: unknown) => {
      console.error("[agents-3d] could not load the 3D app", err);
      setFailed(true);
    });
  }, []);
  useEffect(load, [load]);

  const App = mod?.Agents3DApp;
  return (
    <div ref={root} className="a3d-root" style={{ position: "relative", width: "100%", height: 600, overflow: "hidden", borderRadius: 12, background: "#dcebf6" }}>
      {App ? (
        <App
          companyId={context.companyId}
          assetBase={uiBaseUrl()}
          host={{
            href: (path) => nav.resolveHref(path),
            navigate: (path) => nav.navigate(path),
            Markdown: MarkdownBlock as ComponentType<{ content: string; className?: string }>,
            canWrite: true,
            servicesBase,
          }}
          onNavigateCompany={(c) => {
            if (c.id === context.companyId) return false;
            // The host prefixes the current company to every plugin path (/ACME/NPL/...), so switching
            // company is a full navigation: the host then selects the new company from the URL.
            window.location.assign(`${window.location.origin}/${encodeURIComponent(c.key)}/${PAGE_ROUTE}`);
            return true;
          }}
        />
      ) : (
        <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", color: "#24506a", fontWeight: 600 }}>
          {failed ? (
            <span>
              {s("loadError")}{" "}
              <button type="button" onClick={load} style={{ textDecoration: "underline" }}>
                {s("retry")}
              </button>
            </span>
          ) : (
            <span>{s("loading")}</span>
          )}
        </div>
      )}
    </div>
  );
}

function CubeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2.8 20 7.3v9.4L12 21.2 4 16.7V7.3z" />
      <path d="M4 7.3 12 12l8-4.7M12 12v9.2" />
    </svg>
  );
}

export function Agents3DSidebarLink(_props: PluginSidebarProps) {
  const nav = useHostNavigation();
  const href = nav.resolveHref(`/${PAGE_ROUTE}`);
  const active = typeof window !== "undefined" && window.location.pathname === href;
  return (
    <a
      {...nav.linkProps(`/${PAGE_ROUTE}`)}
      aria-current={active ? "page" : undefined}
      className={[
        "flex items-center gap-2.5 px-3 py-2 text-[13px] font-medium transition-colors",
        active ? "bg-accent text-foreground" : "text-foreground/80 hover:bg-accent/50 hover:text-foreground",
      ].join(" ")}
    >
      <span className="relative shrink-0">
        <CubeIcon />
      </span>
      <span className="flex-1 truncate">{s("title")}</span>
    </a>
  );
}

interface Summary {
  agents: number;
  working: number;
  open: number;
}

/** Dashboard card: live counts from Paperclip's own dashboard endpoint, and a link into the 3D view. */
export function Agents3DDashboardWidget({ context }: PluginWidgetProps) {
  const nav = useHostNavigation();
  const [sum, setSum] = useState<Summary | null>(null);
  const [error, setError] = useState(false);
  const companyId = context.companyId;
  useEffect(() => {
    if (!companyId) return;
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/companies/${encodeURIComponent(companyId)}/dashboard`, { credentials: "same-origin", headers: { Accept: "application/json" } });
        if (!res.ok) throw new Error(String(res.status));
        const d = (await res.json()) as { agents?: Record<string, unknown>; tasks?: Record<string, unknown> };
        const agents = d.agents ?? {};
        const total = Object.values(agents).reduce<number>((n, v) => n + (typeof v === "number" ? v : 0), 0);
        if (alive) {
          setSum({ agents: total, working: typeof agents.running === "number" ? agents.running : 0, open: typeof d.tasks?.open === "number" ? d.tasks.open : 0 });
          setError(false);
        }
      } catch {
        if (alive) setError(true);
      }
    };
    void load();
    const id = setInterval(() => {
      if (!document.hidden) void load();
    }, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [companyId]);

  const stat = (n: number | undefined, label: string) => (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <strong style={{ fontSize: 22, lineHeight: 1.1 }}>{n ?? "–"}</strong>
      <span style={{ fontSize: 12, opacity: 0.7 }}>{label}</span>
    </div>
  );

  return (
    <section aria-label={s("title")} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
        <CubeIcon /> {s("title")}
      </div>
      {error ? (
        <div style={{ fontSize: 13, opacity: 0.75 }}>{s("error")}</div>
      ) : (
        <div style={{ display: "flex", gap: 20 }}>
          {stat(sum?.agents, s("agents"))}
          {stat(sum?.working, s("working"))}
          {stat(sum?.open, s("open"))}
        </div>
      )}
      <a {...nav.linkProps(`/${PAGE_ROUTE}`)} style={{ fontSize: 13, fontWeight: 600, textDecoration: "underline" }}>
        {s("open3d")} →
      </a>
    </section>
  );
}
