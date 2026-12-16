import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { localBackend } from "../src/mcp/backend.js";
import { createMcpServer } from "../src/mcp/tools.js";
import { openDb } from "../src/db.js";
import { createRelay, normalizeSource } from "../src/service.js";
import { auth, form, KEY, sampleForm, setup } from "./helpers.js";

async function withForm(overrides = {}, def: object = sampleForm) {
  const ctx = setup(overrides);
  const res = await ctx.app.request("/api/forms", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify(def),
  });
  const created = (await res.json()) as { id: string };
  return { ...ctx, id: created.id };
}

type Resp = { source: string | null; answers: Record<string, unknown> };
const responses = async (app: ReturnType<typeof setup>["app"], id: string) =>
  ((await (await app.request(`/api/forms/${id}/responses`, { headers: auth })).json()) as { responses: Resp[] }).responses;

afterEach(() => vi.unstubAllGlobals());

describe("source labels", () => {
  it("cleans labels down to lowercase letters, digits and hyphens", () => {
    expect(normalizeSource("LinkedIn Post #3")).toBe("linkedin-post-3");
    expect(normalizeSource("  newsletter_dec.2026 ")).toBe("newsletter-dec-2026");
    expect(normalizeSource("x".repeat(60))).toBe("x".repeat(40));
    expect(normalizeSource("<script>")).toBe("script");
    expect(normalizeSource("!!!")).toBeNull();
    expect(normalizeSource(["a"])).toBeNull();
  });

  it("a ?src= link saves its label with the response; the plain link saves none", async () => {
    const { app, id } = await withForm();
    const page = await (await app.request(`/f/${id}?src=LinkedIn%20Post`)).text();
    expect(page).toContain('<input type="hidden" name="_src" value="linkedin-post">');
    expect(page).toContain(`href="/c/${id}/claude?src=linkedin-post"`);
    expect(page).toContain(`/f/${id}/review?src=linkedin-post&amp;q1=`);
    expect(await (await app.request(`/f/${id}`)).text()).not.toContain('name="_src"');

    await app.request(`/f/${id}/submit`, form({ q1: "Great", q3: "8", _src: "linkedin-post" }));
    await app.request(`/f/${id}/submit`, form({ q1: "Okay", q3: "5" }));
    const saved = await responses(app, id);
    expect(saved.map((r) => [r.answers.q1, r.source])).toEqual([["Okay", null], ["Great", "linkedin-post"]]);
    expect(saved[1]!.answers).not.toHaveProperty("_src");
  });

  it("keeps the label when a submission needs fixing", async () => {
    const { app, id } = await withForm();
    const res = await app.request(`/f/${id}/submit`, form({ q1: "Great", _src: "website" }));
    expect(res.status).toBe(422);
    expect(await res.text()).toContain('<input type="hidden" name="_src" value="website">');
  });

  it("carries the label through the assistant routes and the review page", async () => {
    const { app, id } = await withForm();
    const redirect = await app.request(`/c/${id}/chatgpt?src=website`);
    expect(decodeURIComponent(redirect.headers.get("location")!)).toContain(`/f/${id}/review?src=website&q1=`);
    expect(await (await app.request(`/a/${id}?src=website`)).text()).toContain(`/f/${id}/review?src=website&q1=`);
    expect(await (await app.request(`/a/${id}`)).text()).toContain(`/f/${id}/review?q1=`);

    const review = await (await app.request(`/f/${id}/review?src=website&q1=Great&q3=9`)).text();
    expect(review).not.toContain("this form doesn't have");
    expect(review).toContain('<input type="hidden" name="_src" value="website">');
    expect(review).toContain(`href="/f/${id}?src=website&amp;q1=Great&amp;q3=9"`);
  });

  it("a form with its own question called src keeps it as an answer", async () => {
    const { app, id } = await withForm({}, { title: "T", fields: [{ id: "src", type: "short_text", label: "How did you hear about us?" }] });
    const page = await (await app.request(`/f/${id}?src=friend`)).text();
    expect(page).not.toContain('name="_src"');
    await app.request(`/f/${id}/submit`, form({ src: "A friend", _src: "linkedin" }));
    const [r] = await responses(app, id);
    expect(r).toMatchObject({ source: null, answers: { src: "A friend" } });
  });

  it("counts responses per source, and adds a Source column to the CSV", async () => {
    const { app, id } = await withForm();
    for (const s of ["linkedin", "linkedin", "website", ""]) await app.request(`/f/${id}/submit`, form({ q1: "Great", q3: "7", _src: s }));
    const summary = (await (await app.request(`/api/forms/${id}/summary`, { headers: auth })).json()) as { by_source: unknown };
    expect(summary.by_source).toEqual([
      { source: "linkedin", responses: 2 },
      { source: null, responses: 1 },
      { source: "website", responses: 1 },
    ]);
    const csv = await (await app.request(`/api/forms/${id}/responses.csv`, { headers: auth })).text();
    expect(csv).toContain("Submitted at (UTC),Response ID,Source,");
    expect(csv).toMatch(/,website,Great,/);
  });

  it("sends the label to the webhook", async () => {
    const bodies: { response: { source: string | null } }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    });
    const { app, id } = await withForm({ webhookUrl: "https://hooks.example/relay" });
    await app.request(`/f/${id}/submit`, form({ q1: "Great", q3: "7", _src: "newsletter" }));
    expect(bodies[0]!.response.source).toBe("newsletter");
  });

  it("gives the creator a link per source from the API and the chat tools", async () => {
    const { app, id } = await withForm();
    const got = (await (await app.request(`/api/forms/${id}?source=LinkedIn%20post`, { headers: auth })).json()) as {
      links: { source: string; fill: string; assistants: Record<string, string> };
      share_message: string;
    };
    expect(got.links.source).toBe("linkedin-post");
    expect(got.links.fill).toBe(`https://relay.test/f/${id}?src=linkedin-post`);
    expect(got.links.assistants.claude).toBe(`https://relay.test/c/${id}/claude?src=linkedin-post`);
    expect(got.share_message).toContain(`https://relay.test/f/${id}?src=linkedin-post`);

    const ctx = setup();
    const server = createMcpServer(localBackend(ctx.relay, KEY));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = await client.callTool({
      name: "create_form",
      arguments: { title: "Project enquiry", fields: [{ type: "short_text", label: "What do you need?" }], source: "website" },
    });
    const text = (r.content as { text: string }[])[0]!.text;
    expect(text).toMatch(/\/f\/[a-z0-9]{14}\?src=website/);
  });

  it("adds the column to a database made before sources existed", async () => {
    const db = openDb(":memory:");
    await db.execute(`CREATE TABLE responses (id TEXT PRIMARY KEY, form_id TEXT NOT NULL, answers TEXT NOT NULL, submitted_at INTEGER NOT NULL)`);
    const relay = createRelay(db, "https://relay.test");
    const { id } = await relay.createForm({ title: "T", fields: [{ id: "a", type: "short_text", label: "A" }] });
    await relay.submit(id, { a: ["hi"] }, "old-db");
    const r = await relay.getResponses(id);
    expect(r.responses[0]!.source).toBe("old-db");
  });
});
