import { describe, expect, it } from "vitest";
import { KEY, form, setup } from "./helpers.js";

/** A tiny browser: keeps the session cookie and the page's _csrf token. */
function browser(app: ReturnType<typeof setup>["app"]) {
  let cookie = "";
  const keep = (res: Response) => {
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!.includes("=;") || /Max-Age=0/i.test(set) ? "" : set.split(";")[0]!;
    return res;
  };
  return {
    get cookie() {
      return cookie;
    },
    get: async (path: string) => keep(await app.request(path, { headers: cookie ? { Cookie: cookie } : {} })),
    post: async (path: string, body: Record<string, string>, headers: Record<string, string> = {}) => {
      const req = form(body);
      return keep(await app.request(path, { ...req, headers: { ...req.headers, ...(cookie ? { Cookie: cookie } : {}), ...headers } }));
    },
  };
}
const csrfIn = (html: string) => /name="_csrf" value="([\w-]+)"/.exec(html)![1]!;

function hosted() {
  return setup({ hosted: true, contactEmail: "hello@relay.test" });
}

describe("website sign-up and sign-in", () => {
  it("signs up on the web, shows the key once, and opens the leads page", async () => {
    const { app } = hosted();
    const b = browser(app);
    expect((await b.get("/signup")).status).toBe(200);
    const res = await b.post("/signup", { name: "Asha Studio", email: "asha@example.com" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const set = res.headers.get("set-cookie")!;
    expect(set).toMatch(/^__Host-relay_session=/);
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/Secure/);
    expect(set).toMatch(/SameSite=Lax/);
    const key = /<code class="keybox">(rly_key_[\w-]+)<\/code>/.exec(await res.text())![1]!;

    const app1 = await b.get("/app");
    expect(app1.status).toBe(200);
    const html = await app1.text();
    expect(html).toContain("Hi, Asha Studio");
    expect(html).toContain("Make your first lead form");
    expect(html).toContain('content="noindex, nofollow"');

    // The same key works for the API and assistants.
    expect((await app.request("/api/forms", { headers: { Authorization: `Bearer ${key}` } })).status).toBe(200);
    // An email can only be used once.
    const again = await browser(app).post("/signup", { email: "ASHA@example.com" });
    expect(again.status).toBe(422);
    expect(await again.text()).toContain("already uses that email");
  });

  it("signs in with an account key, refuses a wrong one, and signs out", async () => {
    const { app, relay } = hosted();
    const a = await relay.createAccount({ email: "dev@example.com" });
    const b = browser(app);
    expect((await b.get("/app")).headers.get("location")).toBe("/login");

    const wrong = await b.post("/login", { key: "rly_key_nope" });
    expect(wrong.status).toBe(401);
    expect(b.cookie).toBe("");

    const ok = await b.post("/login", { key: a.key });
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toBe("/app");
    const page = await b.get("/app");
    expect(page.status).toBe(200);
    const csrf = csrfIn(await page.text());

    expect((await b.post("/logout", { _csrf: csrf })).status).toBe(303);
    expect(b.cookie).toBe("");
    expect((await b.get("/app")).status).toBe(302);
  });

  it("lets the operator sign in with the owner key on a self-hosted Relay, which has no sign-up", async () => {
    const { app } = setup();
    expect((await app.request("/signup")).status).toBe(404);
    const b = browser(app);
    expect((await b.post("/login", { key: KEY })).status).toBe(303);
    const html = await (await b.get("/app/settings")).text();
    expect(html).toContain("Signed in as the owner of this Relay.");
  });

  it("signs every browser out when the account key is replaced", async () => {
    const { app, relay, db } = hosted();
    const a = await relay.createAccount({ email: "dev@example.com" });
    const b = browser(app);
    await b.post("/login", { key: a.key });
    expect((await b.get("/app")).status).toBe(200);
    await db.execute({ sql: "UPDATE accounts SET key_hash = 'something-else' WHERE id = ?", args: [a.id] });
    const res = await b.get("/app");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login");
  });

  it("refuses posts without the page's token or from another site", async () => {
    const { app, relay } = hosted();
    const a = await relay.createAccount({ email: "dev@example.com" });
    const b = browser(app);
    await b.post("/login", { key: a.key });
    const csrf = csrfIn(await (await b.get("/app")).text());
    expect((await b.post("/app/forms/starter", {})).status).toBe(403);
    expect((await b.post("/app/forms/starter", { _csrf: "wrong" })).status).toBe(403);
    expect((await b.post("/app/forms/starter", { _csrf: csrf }, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await b.post("/app/forms/starter", { _csrf: csrf }, { Origin: "null" })).status).toBe(403);
    expect((await b.post("/login", { key: a.key }, { Origin: "https://evil.example" })).status).toBe(403);
    // These pages let their own posts carry an Origin (Relay's usual no-referrer makes it "null").
    expect((await b.get("/app")).headers.get("Referrer-Policy")).toBe("same-origin");
    expect((await app.request("/help")).headers.get("Referrer-Policy")).toBe("no-referrer");
    expect((await relay.listForms(a.id)).forms).toHaveLength(0);
  });
});

describe("leads page", () => {
  async function signedIn() {
    const ctx = hosted();
    const a = await ctx.relay.createAccount({ name: "Asha", email: "asha@example.com" });
    const b = browser(ctx.app);
    await b.post("/login", { key: a.key });
    const csrf = csrfIn(await (await b.get("/app")).text());
    return { ...ctx, a, b, csrf };
  }

  it("creates the starter lead form, lists new leads, and updates their status and note", async () => {
    const { relay, a, b, csrf } = await signedIn();
    const made = await b.post("/app/forms/starter", { _csrf: csrf });
    expect(made.status).toBe(303);
    const path = made.headers.get("location")!.split("?")[0]!;
    const id = path.split("/").pop()!;
    const formPage = await (await b.get(made.headers.get("location")!)).text();
    expect(formPage).toContain("Your lead form is ready.");
    expect(formPage).toContain(`https://relay.test/f/${id}`);
    expect(formPage).toContain("No responses yet");

    const sent = await relay.submit(id, { name: "Priya Nair", email: "priya@example.com", project: "A new website" }, "instagram");
    if (!sent.ok) throw new Error("submit failed");

    // The dashboard shows who is waiting, with a one-click "Mark replied".
    let home = await (await b.get("/app")).text();
    expect(home).toContain("Waiting for a reply · 1");
    expect(home).toContain("Priya Nair");
    expect(home).toContain("via instagram");
    const replied = await b.post(`/app/forms/${id}/leads/${sent.response_id}`, { _csrf: csrf, status: "replied", back: "/app" });
    expect(replied.status).toBe(303);
    expect(replied.headers.get("location")).toBe(`/app?done=saved#lead-${sent.response_id}`);
    home = await (await b.get("/app")).text();
    expect(home).toContain("Nobody is waiting.");

    // On the form page: change status and note together; filters show the result.
    const saved = await b.post(`/app/forms/${id}/leads/${sent.response_id}`, { _csrf: csrf, status: "won", note: "Signed on Friday", back: `/app/forms/${id}?status=won` });
    expect(saved.headers.get("location")).toBe(`/app/forms/${id}?status=won&done=saved#lead-${sent.response_id}`);
    const won = await (await b.get(`/app/forms/${id}?status=won`)).text();
    expect(won).toContain("Signed on Friday");
    expect(won).toContain('<span class="pill won">Won</span>');
    expect(await (await b.get(`/app/forms/${id}?status=new`)).text()).toContain("No leads marked");

    // A back address outside /app is ignored.
    const odd = await b.post(`/app/forms/${id}/leads/${sent.response_id}`, { _csrf: csrf, status: "won", back: "https://evil.example/" });
    expect(odd.headers.get("location")).toBe(`/app/forms/${id}?done=saved#lead-${sent.response_id}`);

    const csv = await b.get(`/app/forms/${id}/export.csv`);
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(await csv.text()).toContain("Priya Nair");
    expect((await relay.listForms(a.id)).forms[0]!.lead_form).toBe(true);
  });

  it("escapes what respondents type", async () => {
    const { relay, b, csrf } = await signedIn();
    const id = (await b.post("/app/forms/starter", { _csrf: csrf })).headers.get("location")!.split("?")[0]!.split("/").pop()!;
    await relay.submit(id, { name: "<script>alert(1)</script>", email: "x@example.com", project: "<b>hi</b>" });
    const html = await (await b.get(`/app/forms/${id}`)).text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("keeps other accounts' forms out of reach, and explains plan limits", async () => {
    const { app, relay, b, csrf } = await signedIn();
    const other = await relay.createAccount({ email: "other@example.com" });
    const theirs = await relay.createForm({ title: "Theirs", fields: [{ type: "short_text", label: "Name" }] }, {}, other.id);
    expect((await b.get(`/app/forms/${theirs.id}`)).status).toBe(404);
    expect((await b.get(`/app/forms/${theirs.id}/export.csv`)).status).toBe(404);

    // Free plan: one lead form. A second starter form is refused with the reason.
    await b.post("/app/forms/starter", { _csrf: csrf });
    const second = await b.post("/app/forms/starter", { _csrf: csrf });
    expect(second.status).toBe(402);
    expect(await second.text()).toContain("isn&#39;t included in this account&#39;s plan (Free)");

    // Email alerts are Pro too.
    const alerts = await b.post("/app/settings/alerts", { _csrf: csrf, email: "asha@example.com" });
    expect(alerts.status).toBe(402);
    expect((await app.request("/app/settings")).status).toBe(302);
  });

  it("shows settings with the plan, alerts and the connector address", async () => {
    const { b } = await signedIn();
    const res = await b.get("/app/settings");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain("asha@example.com");
    expect(html).toContain("Plan: <b>Free</b>");
    expect(html).toContain("https://relay.test/mcp");
    expect(html).toContain("Email isn't set up on this Relay yet");
    expect(html).toContain('href="/recover"');
  });
});
