import { describe, expect, it } from "vitest";
import { createMockSource } from "../src/app/data/mock";
import { companyLayout, valleyLayout } from "../src/app/scene/layout";
import { prefixCss } from "../scripts/css-scope.mjs";

describe("demo data", () => {
  it("serves companies, snapshots and journeys with invented content", async () => {
    const src = createMockSource(7, true);
    const companies = await src.listCompanies();
    expect(companies.map((c) => c.key)).toEqual(["NPL", "ACME", "GLD"]);
    const snap = await src.getSnapshot("c-acme");
    expect(snap.agents.length).toBe(40);
    expect(snap.tickets.length).toBeGreaterThan(100);
    const j = await src.getJourney(snap.tickets[0]!.key);
    expect(j.hops.length).toBeGreaterThan(0);
  });
});

describe("layout", () => {
  it("places any number of projects without overlap", async () => {
    const snap = await createMockSource(7, true).getSnapshot("c-acme");
    const layout = companyLayout(snap.company, snap.projects, snap.agents.length, true);
    expect(layout.zones.length).toBe(snap.projects.length + 1);
    const ids = new Set(layout.zones.map((z) => `${Math.round(z.cx)}:${Math.round(z.cz)}`));
    expect(ids.size).toBe(layout.zones.length);
  });

  it("lays out the valley for one or many companies", () => {
    const mk = (i: number) => ({ id: `c${i}`, key: `K${i}`, name: `Company ${i}`, agentCount: 5 + i, workingCount: 1, openTicketCount: 3 });
    expect(valleyLayout([mk(1)], false).villages.length).toBe(1);
    expect(valleyLayout(Array.from({ length: 12 }, (_, i) => mk(i)), false).villages.length).toBe(12);
  });
});

describe("css scoping", () => {
  it("prefixes selectors, maps :root to the scope and recurses into container queries", () => {
    const out = prefixCss(":root { --a: 1; }\n.x, .y > b { color: red; }\n@container a3d (max-width: 10px) { .z { top: 0; } }\n@keyframes k { from { opacity: 0; } }", ".s");
    expect(out).toContain(".s {");
    expect(out).toContain(".s .x, .s .y > b {");
    expect(out).toContain("@container a3d (max-width: 10px) { .s .z {");
    expect(out).toContain("@keyframes k { from { opacity: 0; } }");
  });
});
