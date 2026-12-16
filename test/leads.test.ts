import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { localBackend } from "../src/mcp/backend.js";
import { createMcpServer } from "../src/mcp/tools.js";
import { openDb } from "../src/db.js";
import { createRelay } from "../src/service.js";
import { auth, form, KEY, setup } from "./helpers.js";

const enquiry = {
  title: "Project enquiry",
  lead_form: true,
  fields: [
    { id: "name", type: "short_text", label: "Your name", required: true },
    { id: "need", type: "long_text", label: "What do you need?", required: true },
  ],
};

async function withLeadForm(def: object = enquiry) {
  const ctx = setup();
  const res = await ctx.app.request("/api/forms", { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(def) });
  const { id } = (await res.json()) as { id: string };
  const submit = (name: string, src = "") => ctx.app.request(`/f/${id}/submit`, form({ name, need: "A website", _src: src }));
  const read = async (qs = "") =>
    (await (await ctx.app.request(`/api/forms/${id}/responses${qs}`, { headers: auth })).json()) as {
      responses: { id: string; status?: string; note?: string | null; status_changed_at?: string | null; answers: { name: string } }[];
    };
  const patch = (rid: string, body: unknown) =>
    ctx.app.request(`/api/forms/${id}/responses/${rid}`, { method: "PATCH", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { ...ctx, id, submit, read, patch };
}

const idOf = (r: { responses: { id: string; answers: { name: string } }[] }, name: string) => r.responses.find((x) => x.answers.name === name)!.id;

describe("lead forms", () => {
  it("gives each response a status, starting at new, and only on lead forms", async () => {
    const { submit, read } = await withLeadForm();
    await submit("Priya");
    const [r] = (await read()).responses;
    expect(r).toMatchObject({ status: "new", note: null, status_changed_at: null });

    const plain = await withLeadForm({ ...enquiry, lead_form: undefined });
    await plain.submit("Sam");
    expect((await plain.read()).responses[0]).not.toHaveProperty("status");
  });

  it("sets status and note, and reports the previous status and the counts", async () => {
    const { submit, read, patch } = await withLeadForm();
    await submit("Priya");
    await submit("Rahul");
    const rid = idOf(await read(), "Priya");

    const res = await patch(rid, { status: "replied", note: "  Sent a quote‮ for ₹40k " });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ previous_status: "new", status: "replied", note: "Sent a quote for ₹40k", by_status: { new: 1, replied: 1, won: 0, lost: 0 } });
    expect(typeof body.status_changed_at).toBe("string");

    // Note only: the status stays.
    expect(await (await patch(rid, { note: "Call on Friday" })).json()).toMatchObject({ status: "replied", note: "Call on Friday" });
    // Status only: the note stays. An empty note clears it.
    expect(await (await patch(rid, { status: "won" })).json()).toMatchObject({ previous_status: "replied", status: "won", note: "Call on Friday" });
    expect(await (await patch(rid, { note: "" })).json()).toMatchObject({ status: "won", note: null });
    // Back to new.
    expect(await (await patch(rid, { status: "NEW" })).json()).toMatchObject({ status: "new", by_status: { new: 2, won: 0 } });
  });

  it("lists leads by status without changing what counts as new", async () => {
    const { app, id, submit, read, patch } = await withLeadForm();
    for (const n of ["A", "B", "C"]) await submit(n);
    const all = await read("?only_new=1");
    await patch(idOf(all, "B"), { status: "replied" });
    await submit("D");

    expect((await read("?status=new")).responses.map((r) => r.answers.name)).toEqual(["D", "C", "A"]);
    expect((await read("?status=replied")).responses.map((r) => r.answers.name)).toEqual(["B"]);
    const list = (await (await app.request("/api/forms", { headers: auth })).json()) as { forms: { lead_form?: boolean; new_responses: number }[] };
    expect(list.forms[0]).toMatchObject({ lead_form: true, new_responses: 1 });
    expect((await app.request(`/api/forms/${id}/responses?status=maybe`, { headers: auth })).status).toBe(400);
    expect((await app.request(`/api/forms/${id}/responses?status=new&only_new=1`, { headers: auth })).status).toBe(400);
  });

  it("refuses bad updates with a plain reason", async () => {
    const { submit, read, patch } = await withLeadForm();
    await submit("Priya");
    const rid = idOf(await read(), "Priya");
    expect((await patch(rid, { status: "maybe" })).status).toBe(400);
    expect((await patch(rid, {})).status).toBe(400);
    expect((await patch("nosuchresponse00", { status: "won" })).status).toBe(404);

    const plain = await withLeadForm({ ...enquiry, lead_form: undefined });
    await plain.submit("Sam");
    const res = await plain.patch(idOf(await plain.read(), "Sam"), { status: "won" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("isn't a lead form");
    expect((await plain.app.request(`/api/forms/${plain.id}/responses?status=new`, { headers: auth })).status).toBe(400);
  });

  it("counts statuses and wins per source, and exports status and note", async () => {
    const { app, id, submit, read, patch } = await withLeadForm();
    await submit("A", "linkedin");
    await submit("B", "linkedin");
    await submit("C", "website");
    const r = await read();
    await patch(idOf(r, "A"), { status: "won", note: "Signed, 6 months" });
    await patch(idOf(r, "C"), { status: "lost" });

    const summary = (await (await app.request(`/api/forms/${id}/summary`, { headers: auth })).json()) as Record<string, unknown>;
    expect(summary.by_status).toEqual({ new: 1, replied: 0, won: 1, lost: 1 });
    expect(summary.by_source).toEqual([
      { source: "linkedin", responses: 2, won: 1 },
      { source: "website", responses: 1, won: 0 },
    ]);
    const csv = await (await app.request(`/api/forms/${id}/responses.csv`, { headers: auth })).text();
    expect(csv).toContain("Submitted at (UTC),Response ID,Source,Status,Note,Your name,What do you need?");
    expect(csv).toMatch(/,linkedin,won,"Signed, 6 months",A,/);
  });

  it("turning lead_form off and on keeps saved statuses", async () => {
    const { app, id, submit, read, patch } = await withLeadForm();
    await submit("Priya");
    await patch(idOf(await read(), "Priya"), { status: "won" });
    const put = async (def: object) =>
      (await (await app.request(`/api/forms/${id}`, { method: "PUT", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(def) })).json()) as { changes: string[] };
    expect((await put({ ...enquiry, lead_form: false })).changes).toContain("This is no longer a lead form. Saved statuses and notes are kept.");
    expect((await read()).responses[0]).not.toHaveProperty("status");
    expect((await put(enquiry)).changes).toContain("Made this a lead form: responses now have a status and a note.");
    expect((await read()).responses[0]!.status).toBe("won");
  });

  it("update_lead works from chat", async () => {
    const ctx = setup();
    const server = createMcpServer(localBackend(ctx.relay, KEY));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name, arguments: args });
      return { isError: Boolean(r.isError), text: (r.content as { text: string }[])[0]!.text };
    };
    const created = await call("create_form", enquiry);
    const id = /\/f\/([a-z0-9]{14})/.exec(created.text)![1]!;
    await ctx.app.request(`/f/${id}/submit`, form({ name: "Priya", need: "Logo" }));
    const waiting = await call("get_responses", { form_id: id, status: "new" });
    const rid = /"id": "([a-z0-9]{16})"/.exec(waiting.text)![1]!;
    expect(waiting.text).toContain('"status": "new"');

    const done = await call("update_lead", { form_id: id, response_id: rid, status: "replied", note: "Sent portfolio" });
    expect(done.isError).toBe(false);
    expect(done.text.startsWith("Status: new → replied. Note saved.")).toBe(true);
    expect((await call("get_responses", { form_id: id, status: "new" })).text).toBe("No leads with the status new.");
  });

  it("adds a lead from a DM with details missing, without marking it unseen or sending it on", async () => {
    const { app, id, submit, read } = await withLeadForm();
    const add = (body: unknown) =>
      app.request(`/api/forms/${id}/leads`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const newCount = async () =>
      ((await (await app.request("/api/forms", { headers: auth })).json()) as { forms: { new_responses: number }[] }).forms[0]!.new_responses;

    const res = await add({ answers: { name: "Priya" }, source: "Instagram DM", note: "Wants a logo", received_at: "2026-12-10" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { response: Record<string, unknown>; missing_required: string[] };
    expect(body.response).toMatchObject({ source: "instagram-dm", status: "new", note: "Wants a logo", submitted_at: "2026-12-10T00:00:00.000Z", answers: { name: "Priya" } });
    expect(body.missing_required).toEqual(["What do you need?"]);
    expect(await newCount()).toBe(0);

    // A form response still waiting to be read stays unseen; the lead added after it is unseen too, so nothing is hidden.
    await submit("Rahul");
    expect(((await (await add({ answers: { name: "Sam" }, status: "replied" })).json()) as { response: { source: string; status: string } }).response).toMatchObject({
      source: "added-in-chat",
      status: "replied",
    });
    expect(await newCount()).toBe(2);
    expect((await read("?status=new")).responses.map((r) => r.answers.name)).toEqual(["Rahul", "Priya"]);
  });

  it("refuses leads that don't fit", async () => {
    const { app, id } = await withLeadForm();
    const add = (body: unknown, formId = id) =>
      app.request(`/api/forms/${formId}/leads`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await add({ answers: {} })).status).toBe(400);
    expect((await add({ answers: { phone: "123" } })).status).toBe(422);
    expect((await add({ answers: { name: "A" }, received_at: "2099-01-01" })).status).toBe(400);
    expect((await add({ answers: { name: "A" }, received_at: "last week" })).status).toBe(400);
    expect((await add({ answers: { name: "A" }, status: "maybe" })).status).toBe(400);
    const plain = await withLeadForm({ ...enquiry, lead_form: undefined });
    expect((await plain.app.request(`/api/forms/${plain.id}/leads`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ answers: { name: "A" } }) })).status).toBe(409);
  });

  it("add_lead works from chat", async () => {
    const ctx = setup();
    const server = createMcpServer(localBackend(ctx.relay, KEY));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name, arguments: args });
      return { isError: Boolean(r.isError), text: (r.content as { text: string }[])[0]!.text };
    };
    const id = /\/f\/([a-z0-9]{14})/.exec((await call("create_form", enquiry)).text)![1]!;
    const added = await call("add_lead", { form_id: id, answers: { name: "Priya" }, source: "referral" });
    expect(added.isError).toBe(false);
    expect(added.text.startsWith("Lead added (new, source referral). Still unknown: What do you need?")).toBe(true);
  });

  it("adds the columns to a database made before lead forms existed", async () => {
    const db = openDb(":memory:");
    await db.execute(`CREATE TABLE responses (id TEXT PRIMARY KEY, form_id TEXT NOT NULL, answers TEXT NOT NULL, submitted_at INTEGER NOT NULL, source TEXT)`);
    const relay = createRelay(db, "https://relay.test");
    const { id } = await relay.createForm(enquiry);
    const saved = await relay.submit(id, { name: ["Priya"], need: ["Logo"] });
    if (!saved.ok) throw new Error("submit failed");
    expect((await relay.updateLead(id, saved.response_id, { status: "won" })).status).toBe("won");
  });
});

describe("follow-ups", () => {
  afterEach(() => vi.useRealTimers());
  const at = (iso: string) => vi.setSystemTime(new Date(iso));

  it("lists who is waiting longest, who needs a follow-up, and what each source brings", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at("2026-12-01T09:00:00Z");
    const { app, id, submit, read, patch } = await withLeadForm();
    const other = (await (
      await app.request("/api/forms", { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ ...enquiry, title: "Workshop enquiry" }) })
    ).json()) as { id: string };
    await app.request("/api/forms", { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ ...enquiry, title: "Not leads", lead_form: undefined }) });

    await submit("Asha", "linkedin"); // replied Dec 2, silent since: follow up
    at("2026-12-03T09:00:00Z");
    await submit("Ben", "linkedin"); // won
    await app.request(`/f/${other.id}/submit`, form({ name: "Cara", need: "Team workshop" })); // waiting since Dec 3
    at("2026-12-05T09:00:00Z");
    await submit("Dev", "website"); // replied Dec 5 (only 2 days ago at check time): not yet
    at("2026-12-06T09:00:00Z");
    await submit("Esha", "website"); // waiting since Dec 6
    await app.request(`/api/forms/${id}/leads`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ answers: { name: "Faiz" }, source: "instagram-dm", received_at: "2026-12-02" }),
    }); // added later, but got in touch on Dec 2: waiting longest

    const r = await read();
    at("2026-12-02T09:00:00Z");
    await patch(idOf(r, "Asha"), { status: "replied" });
    at("2026-12-04T09:00:00Z");
    await patch(idOf(r, "Ben"), { status: "won" });
    at("2026-12-05T09:00:00Z");
    await patch(idOf(r, "Dev"), { status: "replied" });

    at("2026-12-07T10:00:00Z");
    const res = await app.request("/api/follow-ups", { headers: auth });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      lead_forms: { title: string }[];
      needs_reply: { who: string; waiting_days: number; form_title?: string; source: string | null; answers: Record<string, string> }[];
      needs_reply_total: number;
      follow_up: { who: string; days_since_reply: number }[];
      by_source: unknown;
    };
    expect(body.lead_forms.map((f) => f.title).sort()).toEqual(["Project enquiry", "Workshop enquiry"]);
    expect(body.needs_reply.map((l) => [l.who, l.waiting_days])).toEqual([["Faiz", 5], ["Cara", 4], ["Esha", 1]]);
    expect(body.needs_reply[1]).toMatchObject({ form_title: "Workshop enquiry", source: null, answers: { "Your name": "Cara", "What do you need?": "Team workshop" } });
    expect(body.follow_up.map((l) => [l.who, l.days_since_reply])).toEqual([["Asha", 5]]);
    expect(body.by_source).toEqual([
      { source: "linkedin", leads: 2, won: 1, lost: 0 },
      { source: "website", leads: 2, won: 0, lost: 0 },
      { source: null, leads: 1, won: 0, lost: 0 },
      { source: "instagram-dm", leads: 1, won: 0, lost: 0 },
    ]);

    // One form, a shorter follow-up window, a smaller list.
    const one = (await (await app.request(`/api/follow-ups?form_id=${id}&after_days=1&limit=1`, { headers: auth })).json()) as typeof body;
    expect(one.needs_reply.map((l) => l.who)).toEqual(["Faiz"]);
    expect(one.needs_reply_total).toBe(2);
    expect(one.needs_reply[0]).not.toHaveProperty("form_title");
    expect(one.follow_up.map((l) => l.who)).toEqual(["Asha"]);

    // Reading follow-ups marks nothing as seen.
    const list = (await (await app.request("/api/forms", { headers: auth })).json()) as { forms: { title: string; new_responses: number }[] };
    expect(list.forms.find((f) => f.title === "Workshop enquiry")!.new_responses).toBe(1);
  });

  it("names a lead by email when there's no name, and explains when there are no lead forms", async () => {
    const ctx = setup();
    const server = createMcpServer(localBackend(ctx.relay, KEY));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown> = {}) =>
      ((await client.callTool({ name: "follow_ups", arguments: args })).content as { text: string }[])[0]!.text;
    expect(await call()).toContain("No lead forms yet.");

    const created = await client.callTool({
      name: "create_form",
      arguments: { title: "Contact", lead_form: true, fields: [{ id: "email", type: "email", label: "Email" }, { id: "msg", type: "long_text", label: "Message" }] },
    });
    const id = /\/f\/([a-z0-9]{14})/.exec((created.content as { text: string }[])[0]!.text)![1]!;
    expect(await call()).toContain("Nobody is waiting for a reply");
    await ctx.app.request(`/f/${id}/submit`, form({ email: "maya@example.com", msg: "Need a site" }));
    const text = await call();
    expect(text.startsWith("1 waiting for a reply, 0 to follow up.")).toBe(true);
    expect(text).toContain('"who": "maya@example.com"');
  });
});
