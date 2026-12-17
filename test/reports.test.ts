import { describe, expect, it, vi } from "vitest";
import { openDb } from "../src/db.js";
import type { Mailer, OutgoingEmail } from "../src/email.js";
import { createRelay, REPORT_REASON_LABELS } from "../src/service.js";
import { auth, form, setup } from "./helpers.js";

const branded = {
  title: "Bank account check",
  fields: [{ id: "name", type: "short_text", label: "Name" }],
  brand: { accent: "#0F766E", logo_url: "https://bank.example/logo.png" },
  thank_you: { message: "Thanks from the bank" },
};

async function withForm(opts: { contactEmail?: string; mailer?: Mailer } = {}) {
  const ctx = setup({ contactEmail: opts.contactEmail }, { mailer: opts.mailer });
  const res = await ctx.app.request("/api/forms", { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(branded) });
  const { id } = (await res.json()) as { id: string };
  return { ...ctx, id };
}

const report = (body: Record<string, string>) => form(body);

describe("reporting a form", () => {
  it("links every form to its report page, which never shows the form's branding", async () => {
    const { app, id } = await withForm();
    expect(await (await app.request(`/f/${id}`)).text()).toContain(`<a href="/report/${id}" rel="nofollow">Report this form</a>`);
    expect(await (await app.request(`/f/${id}?embed=1`)).text()).toMatch(new RegExp(`<a href="/report/${id}" rel="nofollow" target="_blank">`));
    const page = await (await app.request(`/report/${id}`)).text();
    expect(page).toContain("Report “Bank account check”");
    expect(page).toContain(REPORT_REASON_LABELS.phishing);
    expect(page).not.toContain("bank.example/logo.png");
    expect(page).not.toContain("#0F766E");
    expect((await app.request("/report/nosuchform0000")).status).toBe(404);
  });

  it("saves a report and emails it to the operator, replying to the reporter", async () => {
    const sent: OutgoingEmail[] = [];
    const { app, id, relay } = await withForm({ contactEmail: "ops@relay.test", mailer: { send: async (e) => (sent.push(e), true) } });
    const res = await app.request(
      `/report/${id}`,
      report({ reason: REPORT_REASON_LABELS.phishing, details: "Asks for my net banking password", email: "Victim@Example.com" }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Thanks for telling us.");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "ops@relay.test", subject: "Form reported: Bank account check (phishing)", replyTo: "victim@example.com" });
    expect(sent[0]!.text).toContain(`Link: https://relay.test/f/${id}`);
    expect(sent[0]!.text).toContain("Details: Asks for my net banking password");
    expect(sent[0]!.text).toContain(`npm run moderate -- block ${id} "phishing"`);

    const [saved] = await relay.listReports();
    expect(saved).toMatchObject({ form_id: id, form_title: "Bank account check", taken_down: false, reason: "phishing", reporter_email: "victim@example.com" });
  });

  it("asks again for a missing reason or a bad email, and ignores bots", async () => {
    const { app, id, relay } = await withForm();
    const noReason = await app.request(`/report/${id}`, report({ details: "bad" }));
    expect(noReason.status).toBe(422);
    expect(await noReason.text()).toContain("Choose what&#39;s wrong with this form.");
    const badEmail = await app.request(`/report/${id}`, report({ reason: REPORT_REASON_LABELS.spam, email: "nope", details: "kept" }));
    expect(badEmail.status).toBe(422);
    const html = await badEmail.text();
    expect(html).toContain("doesn&#39;t look right");
    expect(html).toContain(">kept</textarea>");
    await app.request(`/report/${id}`, report({ reason: REPORT_REASON_LABELS.spam, _hp: "bot" }));
    expect(await relay.listReports()).toHaveLength(0);
  });

  it("limits how many reports one connection can send", async () => {
    const { app, id } = await withForm();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await app.request(`/report/${id}`, report({ reason: REPORT_REASON_LABELS.other }))).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
});

describe("taking a form down", () => {
  it("removes it everywhere, without its branding, until the operator puts it back", async () => {
    const { app, id, relay } = await withForm();
    await app.request(`/f/${id}/submit`, form({ name: "Before" }));
    await relay.blockForm(id, "phishing");

    const page = await app.request(`/f/${id}`);
    expect(page.status).toBe(410);
    const html = await page.text();
    expect(html).toContain("This form was removed.");
    expect(html).not.toContain("Bank account check");
    expect(html).not.toContain("bank.example/logo.png");
    for (const path of [`/f/${id}/review?name=x`, `/c/${id}/claude`, `/f/${id}/thanks`]) {
      const r = await app.request(path);
      expect(r.status, path).toBe(410);
      expect(await r.text(), path).toContain("This form was removed.");
    }
    expect((await app.request(`/a/${id}`)).status).toBe(410);
    expect((await app.request(`/f/${id}/submit`, form({ name: "After" }))).status).toBe(410);

    // The creator sees it as removed; their data stays.
    const list = (await (await app.request("/api/forms", { headers: auth })).json()) as { forms: { status: string; closed_reason?: string; response_count: number }[] };
    expect(list.forms[0]).toMatchObject({ status: "closed", closed_reason: "removed", response_count: 1 });
    expect((await relay.listReports()).length).toBe(0);

    await relay.unblockForm(id);
    expect((await app.request(`/f/${id}`)).status).toBe(200);
  });

  it("refuses unknown forms, and adds the columns to an older database", async () => {
    const { relay } = setup();
    await expect(relay.blockForm("nosuchform0000", "x")).rejects.toMatchObject({ status: 404 });

    const db = openDb(":memory:");
    await db.execute(`CREATE TABLE forms (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, fields TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL)`);
    const old = createRelay(db, "https://relay.test");
    const { id } = await old.createForm({ title: "T", fields: [{ id: "a", type: "short_text", label: "A" }] });
    await old.blockForm(id, "spam");
    expect((await old.findForm(id))?.closed_reason).toBe("removed");
  });

  it("shows taken-down reports in the report list", async () => {
    const { app, id, relay } = await withForm();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await app.request(`/report/${id}`, report({ reason: REPORT_REASON_LABELS.impersonation }));
    await relay.blockForm(id, "impersonation");
    expect((await relay.listReports())[0]).toMatchObject({ taken_down: true, reason: "impersonation" });
    vi.restoreAllMocks();
  });
});

describe("made with Relay", () => {
  it("shows a quiet badge on free forms and a link on the thank-you page, both counted by analytics", async () => {
    const ctx = setup({ hosted: true });
    const account = await ctx.relay.createAccount({});
    const res = await ctx.app.request("/api/forms", { method: "POST", headers: { Authorization: `Bearer ${account.key}`, "Content-Type": "application/json" }, body: JSON.stringify(branded) });
    const { id } = (await res.json()) as { id: string };
    const app = ctx.app;
    const page = await (await app.request(`/f/${id}`)).text();
    expect(page).toContain('<a class="made-with" href="/?utm_source=relay-badge&amp;utm_medium=form" target="_blank" rel="noopener">');
    expect(page).toContain("Made with <b>Relay</b>");
    expect(await (await app.request(`/f/${id}?embed=1`)).text()).toContain('class="made-with"');

    const thanks = await (await app.request(`/f/${id}/thanks`)).text();
    expect(thanks).toContain('href="/?utm_source=relay-badge&amp;utm_medium=thanks"');
    expect(thanks).toContain("Make your own with Relay");
    expect(thanks).toContain("Thanks from the bank");
  });

  it("is hidden for Pro accounts, the operator and self-hosted Relays", async () => {
    const ctx = setup({ hosted: true });
    const account = await ctx.relay.createAccount({ email: "pro@example.com" });
    await ctx.relay.setPlan("pro@example.com", "pro");
    const res = await ctx.app.request("/api/forms", { method: "POST", headers: { Authorization: `Bearer ${account.key}`, "Content-Type": "application/json" }, body: JSON.stringify(branded) });
    const { id: proId } = (await res.json()) as { id: string };
    expect(await (await ctx.app.request(`/f/${proId}`)).text()).not.toContain('class="made-with"');
    expect(await (await ctx.app.request(`/f/${proId}/thanks`)).text()).not.toContain("made-with-cta");
    // Self-hosted: the owner's own forms never carry it.
    const own = await withForm();
    expect(await (await own.app.request(`/f/${own.id}`)).text()).not.toContain('class="made-with"');
  });

  it("can be turned off in the page templates", async () => {
    const { formPage, thanksPage } = await import("../src/views/pages.js");
    const { relay, id } = await withForm();
    const f = (await relay.findForm(id))!;
    const html = formPage({ form: f, links: relay.links(id), host: "relay.test", values: {}, errors: {}, spotsLeft: null, badge: false });
    expect(html).not.toContain('class="made-with"');
    expect(thanksPage("relay.test", f, false, false)).not.toContain("made-with-cta");
  });
});

