import { describe, expect, it } from "vitest";
import { cleanNote, cleanTitle, isClosed, mapAgentState, mapStage, redact, themeFor } from "../src/app/data/mapping";

describe("mapping", () => {
  it("maps Paperclip statuses to scene stages", () => {
    expect(mapStage("in_progress")).toBe("in_progress");
    expect(mapStage("canceled")).toBe("cancelled");
    expect(mapStage("whatever")).toBe("backlog");
    expect(mapStage(null)).toBe("backlog");
    expect(isClosed("done")).toBe(true);
    expect(isClosed("blocked")).toBe(false);
  });

  it("derives agent state from status and live runs", () => {
    expect(mapAgentState("idle", true)).toBe("working");
    expect(mapAgentState("paused", false)).toBe("paused");
    expect(mapAgentState("error", false)).toBe("error");
    expect(mapAgentState("active", false)).toBe("idle");
  });

  it("cycles office styles by project position", () => {
    expect([0, 1, 2, 3].map((i) => themeFor("p", i))).toEqual(["workshop", "treehouse", "cottage", "workshop"]);
  });

  it("turns markdown into one short plain line and redacts secrets", () => {
    expect(cleanTitle("**Fix** the [login](http://x) `flow`")).toBe("Fix the login flow");
    expect(cleanTitle("")).toBe("(untitled)");
    expect(cleanTitle("x".repeat(300)).length).toBeLessThanOrEqual(140);
    expect(redact("token: abc123")).toBe("token: [redacted]");
    expect(cleanNote("Bearer abcdefghijklmnopqrstuvwxyz")).toBe("Bearer [redacted]");
  });
});
