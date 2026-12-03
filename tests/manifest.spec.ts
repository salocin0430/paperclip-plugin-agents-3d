import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pluginManifestV1Schema } from "@paperclipai/shared";
import { createTestHarness } from "@paperclipai/plugin-sdk/testing";
import manifest from "../src/manifest.js";
import plugin from "../src/worker.js";
import { PAGE_ROUTE, PLUGIN_VERSION } from "../src/constants.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
  paperclipPlugin: Record<string, string>;
  keywords: string[];
};

describe("manifest", () => {
  it("passes Paperclip's own manifest validator", () => {
    const res = pluginManifestV1Schema.safeParse(manifest);
    if (!res.success) throw new Error(JSON.stringify(res.error.issues, null, 2));
    expect(res.success).toBe(true);
  });

  it("requests only UI capabilities (no data access, no outbound HTTP, no secrets)", () => {
    expect([...manifest.capabilities].sort()).toEqual(["ui.dashboardWidget.register", "ui.page.register", "ui.sidebar.register"]);
  });

  it("owns a company route that is not reserved by the host", () => {
    const page = manifest.ui?.slots?.find((s) => s.type === "page");
    expect(page?.routePath).toBe(PAGE_ROUTE);
    // The same validator rejects a reserved segment, so passing above proves ours is free.
    const clash = { ...manifest, ui: { slots: manifest.ui!.slots!.map((s) => (s.type === "page" ? { ...s, routePath: "issues" } : s)) } };
    expect(pluginManifestV1Schema.safeParse(clash).success).toBe(false);
  });

  it("keeps versions and entrypoints in sync with package.json", () => {
    expect(PLUGIN_VERSION).toBe(pkg.version);
    expect(manifest.version).toBe(pkg.version);
    expect(pkg.name).toBe("paperclip-plugin-agents-3d");
    expect(pkg.paperclipPlugin).toEqual({ manifest: "./dist/manifest.js", worker: "./dist/worker.js", ui: "./dist/ui/" });
    expect(pkg.keywords).toContain("paperclip-plugin");
  });
});

describe("worker", () => {
  it("sets up and reports healthy with no capabilities beyond the manifest", async () => {
    const harness = createTestHarness({ manifest });
    await plugin.definition.setup(harness.ctx);
    const health = await plugin.definition.onHealth?.();
    expect(health?.status).toBe("ok");
  });
});
