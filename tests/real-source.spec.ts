import { describe, expect, it } from "vitest";
import { createRealSource, diffSnapshots } from "../src/app/data/real";
import { createRealOps } from "../src/app/ops/api";
import type { CompanySnapshot } from "../src/app/types";

type Call = { url: string; init?: RequestInit };

/** A fake Paperclip API: only the routes the plugin is documented to use. */
function fakeApi(routes: Record<string, unknown>, status: Record<string, number> = {}) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const path = url.replace(/^\/api/, "").split("?")[0]!;
    const code = status[path] ?? (path in routes ? 200 : 404);
    const body = code === 200 ? routes[path] : { error: "nope" };
    return new Response(JSON.stringify(body), { status: code, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const C = "11111111-1111-1111-1111-111111111111";
const routes = {
  [`/companies/${C}`]: { id: C, name: "Example Co", issuePrefix: "EX" },
  [`/companies/${C}/agents`]: [
    { id: "a1", name: "Builder", role: "engineer", title: "Backend Dev", status: "idle", reportsTo: null, adapterConfig: { env: { SECRET: "x" } } },
    { id: "a2", name: "Gone", role: "qa", status: "terminated" },
  ],
  [`/companies/${C}/projects`]: [{ id: "p1", name: "Web", createdAt: "2026-01-01" }, { id: "p2", name: "Old", archivedAt: "2026-02-01" }],
  [`/companies/${C}/issues`]: [
    { id: "i1", identifier: "EX-1", title: "**Ship** it", status: "in_progress", projectId: "p1", assigneeAgentId: "a1", parentId: null, createdAt: "2026-01-02", updatedAt: "2026-01-03" },
    { id: "i2", identifier: "EX-2", title: "Child", status: "todo", projectId: "p1", parentId: "i1", createdAt: "2026-01-02", updatedAt: "2026-01-03" },
  ],
  [`/companies/${C}/live-runs`]: [{ id: "r1", status: "running", agentId: "a1", issueId: "i1" }],
  [`/companies`]: [{ id: C, name: "Example Co", issuePrefix: "EX", status: "active" }, { id: "zz", name: "Archived", issuePrefix: "AR", status: "archived" }],
  [`/companies/${C}/dashboard`]: { agents: { active: 1, running: 1, paused: 0, error: 0 }, tasks: { open: 2 } },
};

describe("real source (Paperclip REST API as the viewer)", () => {
  it("builds a snapshot from the documented company endpoints only", async () => {
    const { fetchImpl, calls } = fakeApi(routes);
    const src = createRealSource({ fetchImpl, websocket: false });
    const snap = await src.getSnapshot(C);
    expect(snap.company).toMatchObject({ id: C, key: "EX", name: "Example Co" });
    expect(snap.agents.map((a) => a.id)).toEqual(["a1"]);
    expect(snap.agents[0]).toMatchObject({ state: "working", currentTicketId: "i1", role: "Backend Dev · engineer", model: null });
    expect(JSON.stringify(snap)).not.toContain("SECRET");
    expect(snap.projects.map((p) => p.name)).toEqual(["Web"]);
    expect(snap.tickets.find((t) => t.key === "EX-1")).toMatchObject({ title: "Ship it", stage: "in_progress", activeAgentIds: ["a1"] });
    expect(snap.tickets.find((t) => t.key === "EX-2")?.parentKey).toBe("EX-1");

    for (const c of calls) {
      expect(c.url.startsWith(`/api/companies/${C}`)).toBe(true);
      expect(c.init?.credentials).toBe("same-origin");
      expect(c.init?.method ?? "GET").toBe("GET");
    }
  });

  it("lists only the companies Paperclip returns for this viewer (archived hidden)", async () => {
    const { fetchImpl } = fakeApi(routes);
    const list = await createRealSource({ fetchImpl, websocket: false }).listCompanies();
    expect(list).toEqual([{ id: C, key: "EX", name: "Example Co", agentCount: 2, workingCount: 1, openTicketCount: 2 }]);
  });

  it("surfaces 401/403 so the UI can ask the viewer to sign in", async () => {
    const { fetchImpl } = fakeApi(routes, { "/companies": 401 });
    await expect(createRealSource({ fetchImpl, websocket: false }).listCompanies()).rejects.toThrow("HTTP 401");
  });
});

describe("diffSnapshots", () => {
  const base: CompanySnapshot = {
    company: { id: "c", key: "EX", name: "Co", agentCount: 1, workingCount: 0, openTicketCount: 1 },
    agents: [{ id: "a", name: "A", role: "dev", model: null, state: "idle", currentTicketId: null, reportsToId: null }],
    projects: [{ id: "p", name: "P", theme: "workshop", openTicketCount: 1 }],
    tickets: [{ id: "t", key: "EX-1", title: "T", stage: "todo", projectId: "p", parentKey: null, assigneeAgentId: null, activeAgentIds: [], createdAt: "x", updatedAt: "1" }],
    generatedAt: "now",
  };

  it("emits nothing when nothing changed", () => {
    expect(diffSnapshots(base, structuredClone(base))).toEqual([]);
  });

  it("emits agent/ticket events and a ticker hop for a stage change", () => {
    const next = structuredClone(base);
    next.agents[0]!.state = "working";
    next.tickets[0]!.stage = "in_progress";
    next.tickets[0]!.updatedAt = "2";
    const ev = diffSnapshots(base, next);
    expect(ev.map((e) => e.type)).toEqual(["agent", "ticket", "hop"]);
  });

  it("falls back to a full snapshot when projects change", () => {
    const next = structuredClone(base);
    next.projects.push({ id: "q", name: "Q", theme: "cottage", openTicketCount: 0 });
    expect(diffSnapshots(base, next)).toEqual([{ type: "snapshot", snapshot: next }]);
  });
});

describe("ops (Paperclip API as the viewer)", () => {
  function stub(handler: (url: string, init?: RequestInit) => Response) {
    const calls: Call[] = [];
    const prev = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return handler(String(input), init);
    }) as typeof fetch;
    return { calls, restore: () => (globalThis.fetch = prev) };
  }

  it("posts a comment to the issue as the viewer, with JSON and the client request id", async () => {
    const f = stub(() => new Response(JSON.stringify({ id: "c1", body: "hi", authorType: "user", createdAt: "now" }), { status: 201 }));
    try {
      const c = await createRealOps().addComment("i1", "hi", "a3d-x1");
      expect(c).toMatchObject({ id: "c1", body: "hi", authorType: "user" });
      const post = f.calls.find((x) => x.init?.method === "POST")!;
      expect(post.url).toBe("/api/issues/i1/comments");
      expect(post.init?.credentials).toBe("same-origin");
      expect(JSON.parse(String(post.init?.body))).toEqual({ body: "hi", clientRequestId: "a3d-x1" });
    } finally {
      f.restore();
    }
  });

  it("answers a pending question through the interactions endpoint", async () => {
    const f = stub(() => new Response(JSON.stringify({ id: "q1", issueId: "i1", kind: "ask_user_questions", status: "answered" })));
    try {
      const r = await createRealOps().respondInteraction("i1", "q1", [{ questionId: "a", optionIds: ["o2"] }]);
      expect(r.status).toBe("answered");
      expect(f.calls[0]!.url).toBe("/api/issues/i1/interactions/q1/respond");
      expect(JSON.parse(String(f.calls[0]!.init?.body))).toEqual({ answers: [{ questionId: "a", optionIds: ["o2"] }] });
    } finally {
      f.restore();
    }
  });

  it("changes a model with a merge patch, never a full adapter config", async () => {
    const f = stub(() => new Response(JSON.stringify({ id: "a1", adapterConfig: { model: "m-2" } })));
    try {
      await createRealOps().setAgentModel("a1", "m-2");
      expect(f.calls[0]!.init?.method).toBe("PATCH");
      expect(JSON.parse(String(f.calls[0]!.init?.body))).toEqual({ adapterConfig: { model: "m-2" } });
      await expect(createRealOps().setAgentModel("a1", "bad id; rm")).rejects.toBeTruthy();
    } finally {
      f.restore();
    }
  });

  it("reports the server's refusal instead of pretending it worked", async () => {
    const f = stub(() => new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }));
    try {
      await expect(createRealOps().addComment("i1", "hi", "x")).rejects.toMatchObject({ status: 403, message: "Forbidden" });
    } finally {
      f.restore();
    }
  });
});
