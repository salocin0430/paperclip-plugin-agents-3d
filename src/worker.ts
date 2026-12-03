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
const plugin = definePlugin({
  async setup(ctx) {
    ctx.logger.info("agents-3d ready (UI-only plugin; no data capabilities requested)");
  },

  async onHealth() {
    return { status: "ok", message: "agents-3d ready" };
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
