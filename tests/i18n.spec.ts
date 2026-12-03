import { describe, expect, it } from "vitest";
import { DICTS, setLocale, t } from "../src/app/i18n";

describe("i18n", () => {
  it("has a Spanish string for every English key (and no extra ones)", () => {
    const en = Object.keys(DICTS.en).filter((k) => !k.startsWith("lang."));
    const es = Object.keys(DICTS.es);
    expect(en.filter((k) => !es.includes(k))).toEqual([]);
    expect(es.filter((k) => !en.includes(k))).toEqual([]);
  });

  it("keeps the same placeholders in both languages", () => {
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    for (const [k, v] of Object.entries(DICTS.es)) expect(vars(v), k).toBe(vars(DICTS.en[k]!));
  });

  it("interpolates and falls back", () => {
    setLocale("en");
    expect(t("projects.working", { n: 3, total: 9 })).toBe("3/9 agents working");
    setLocale("es");
    expect(t("projects.working", { n: 3, total: 9 })).toBe("3/9 agentes trabajando");
    expect(t("lang.en")).toBe("English");
    expect(t("no.such.key", undefined, "fallback")).toBe("fallback");
    setLocale("en");
  });
});
