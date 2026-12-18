import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createDemoAccount } from "../src/demo.js";
import { localBackend } from "../src/mcp/backend.js";
import { createMcpServer } from "../src/mcp/tools.js";
import { buildPlugin } from "../scripts/build-plugin.mjs";
import { KEY, setup } from "./helpers.js";

/* What the Claude and ChatGPT directories check before listing Relay. */

async function listTools() {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(localBackend(setup().relay, KEY)).connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  return (await client.listTools()).tools;
}

describe("tool labels", () => {
  it("gives every tool a title, a description and all four hints", async () => {
    const tools = await listTools();
    expect(tools).toHaveLength(12);
    for (const t of tools) {
      expect(t.title, t.name).toBeTruthy();
      expect(t.description, t.name).toBeTruthy();
      expect(t.name.length).toBeLessThanOrEqual(64);
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) {
        expect(typeof t.annotations?.[hint], `${t.name}.${hint}`).toBe("boolean");
      }
      if (t.annotations!.readOnlyHint) expect(t.annotations!.destructiveHint, t.name).toBe(false);
    }
  });

  it("marks what changes or ends something", async () => {
    const tools = await listTools();
    const named = (hint: "readOnlyHint" | "destructiveHint") => tools.filter((t) => t.annotations?.[hint]).map((t) => t.name).sort();
    expect(named("destructiveHint")).toEqual(["close_form", "email_alerts", "update_form", "update_lead"]);
    expect(named("readOnlyHint")).toEqual(["export_responses", "follow_ups", "get_form", "list_forms", "summarize_responses"]);
  });
});

describe("pages the directories link to", () => {
  it("serves help on every Relay, listing every tool", async () => {
    const tools = await listTools();
    for (const ctx of [setup(), setup({ hosted: true })]) {
      const res = await ctx.app.request("/help");
      expect(res.status).toBe(200);
      const html = await res.text();
      for (const t of tools) expect(html).toContain(t.name);
      expect(html).toContain("https://relay.test/mcp");
    }
    expect(await (await setup().app.request("/sitemap.xml")).text()).toContain("https://relay.test/help");
  });

  it("explains plans without prices or a way to buy", async () => {
    const html = await (await setup({ hosted: true, checkoutUrl: "https://checkout.example/pro" }).app.request("/plans")).text();
    expect(html).toContain("What each plan includes.");
    expect(html).not.toMatch(/\$\d|checkout|\/pricing|upgrade/i);
    expect((await setup().app.request("/plans")).status).toBe(404);
  });

  it("serves exactly the OpenAI domain token, once set", async () => {
    const path = "/.well-known/openai-apps-challenge";
    expect((await setup().app.request(path)).status).toBe(404);
    const res = await setup({ openaiChallenge: "tok_123" }).app.request(path);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(await res.text()).toBe("tok_123");
  });
});

describe("demo account", () => {
  it("is on Pro, with leads waiting, due a follow-up, won and unseen", async () => {
    const { relay, db } = setup({ hosted: true });
    const demo = await createDemoAccount(relay, db, "demo@example.com");
    expect((await relay.usage(demo.account_id)).plan).toBe("pro");
    const f = await relay.followUps({}, demo.account_id);
    expect(f.needs_reply.map((l) => l.who)).toEqual(["Priya Nair", "Daniel Kim", "Ines Costa"]);
    expect(f.follow_up.map((l) => l.who)).toEqual(["Sam Doyle", "Asha Rao"]);
    expect(f.by_source.find((s) => s.source === "linkedin")).toMatchObject({ leads: 3, won: 1 });
    const forms = (await relay.listForms(demo.account_id)).forms;
    expect(forms.find((x) => x.title === "Project enquiries")).toMatchObject({ response_count: 8, new_responses: 2 });

    await expect(createDemoAccount(relay, db, "Demo@example.com")).rejects.toThrow("already exists");
  });
});

describe("ChatGPT plugin package", () => {
  it("has what OpenAI needs: listing limits, OAuth addresses, 5 positive and 3 negative cases", async () => {
    const { manifest, mcp, zip } = buildPlugin({ publisher: "Test Publisher" });
    const ext = manifest.extensions["com.openai"];
    expect(ext.interface.displayName.length).toBeLessThanOrEqual(30);
    expect(ext.interface.shortDescription.length).toBeLessThanOrEqual(30);
    for (const p of ext.interface.defaultPrompt) expect(p.length).toBeLessThanOrEqual(128);
    expect(ext.interface.developerName).toBe("Test Publisher");

    const { positive, negative } = ext.review.test_cases;
    expect(positive).toHaveLength(5);
    expect(negative).toHaveLength(3);
    const names = new Set((await listTools()).map((t) => t.name));
    for (const c of positive) for (const t of c.tools_triggered.split(", ")) expect(names.has(t), t).toBe(true);

    // The sign-in addresses must be the ones the server publishes.
    const meta = (await (await setup().app.request("/.well-known/oauth-authorization-server")).json()) as Record<string, string>;
    const auth = mcp.mcpServers.relay.extensions["com.openai"].auth;
    const path = (u: string) => new URL(u).pathname;
    expect(path(auth.authorizationUrl)).toBe(path(meta.authorization_endpoint!));
    expect(path(auth.tokenUrl)).toBe(path(meta.token_endpoint!));
    expect(path(auth.registrationUrl)).toBe(path(meta.registration_endpoint!));
    expect(zip.subarray(0, 4).toString("latin1")).toBe("PK\x03\x04");
  });
});
