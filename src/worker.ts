import { definePlugin, runWorker } from "@paperclipai/plugin-sdk";

/**
 * The worker is intentionally empty: every read and write happens in the browser through
 * Paperclip's REST API as the signed-in viewer, so the host enforces per-user company access.
 * A worker that fetched data with plugin capabilities would see every company on the instance
 * and would have to re-implement that access check itself.
 *
 * Extension point: features that need server-side work (e.g. file previews from a sidecar
 * service) can register data handlers here with `ctx.data.register(...)`. Always use the
 * host-authorized `companyId` the bridge injects, never a value taken from the UI params.
 */
/** Only an absolute http(s) origin (optionally with a path) is accepted; anything else disables the services. */
export function normalizeServicesUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/\/+$/, "");
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password || u.search || u.hash) return null;
    return s;
  } catch {
    return null;
  }
}

const plugin = definePlugin({
  async setup(ctx) {
    // The only data the UI asks the worker for: where the optional companion services live (operator
    // config, per company). No Paperclip data is read here; it is the host-authorized companyId.
    ctx.data.register("services", async (params) => {
      const companyId = typeof params.companyId === "string" ? params.companyId : undefined;
      let cfg: Record<string, unknown> = {};
      try {
        cfg = (await ctx.config.get(companyId)) ?? {};
      } catch {
        cfg = {};
      }
      return { servicesBaseUrl: normalizeServicesUrl(cfg.servicesBaseUrl) };
    });
    ctx.logger.info("agents-3d ready (UI-only plugin; no data capabilities requested)");
  },

  async onHealth() {
    return { status: "ok", message: "agents-3d ready" };
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
