import { describe, expect, it } from "vitest";
import type { OutgoingEmail } from "../src/email.js";
import { form, setup } from "./helpers.js";

function hosted(mail = true) {
  const sent: OutgoingEmail[] = [];
  const ctx = setup({ hosted: true, contactEmail: "hello@relay.test" }, mail ? { mailer: { send: async (e) => (sent.push(e), true) } } : {});
  return { ...ctx, sent };
}

const linkIn = (e: OutgoingEmail) => /https:\/\/relay\.test(\/recover\/[\w-]+)/.exec(e.text)![1]!;
const asKey = (key: string) => ({ headers: { Authorization: `Bearer ${key}` } });

describe("getting a new account key by email", () => {
  it("emails a one-time link that replaces the key; the old key stops working", async () => {
    const { app, relay, sent } = hosted();
    const a = await relay.createAccount({ email: "asha@example.com" });
    expect((await app.request("/api/forms", asKey(a.key))).status).toBe(200);

    const res = await app.request("/recover", form({ email: "ASHA@example.com" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("a link is on its way.");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "asha@example.com", subject: "Your link to get a new Relay account key", replyTo: "hello@relay.test" });
    const path = linkIn(sent[0]!);

    // Opening the link only asks; the key doesn't change until the button is pressed.
    const confirm = await app.request(path);
    expect(confirm.headers.get("Cache-Control")).toBe("no-store");
    expect(await confirm.text()).toContain(`action="${path}"`);
    expect((await app.request("/api/forms", asKey(a.key))).status).toBe(200);

    const done = await (await app.request(path, form({}))).text();
    const newKey = /<code class="keybox">(rly_key_[\w-]+)<\/code>/.exec(done)![1]!;
    expect(newKey).not.toBe(a.key);
    expect((await app.request("/api/forms", asKey(a.key))).status).toBe(401);
    expect((await app.request("/api/forms", asKey(newKey))).status).toBe(200);

    // Used up.
    expect((await app.request(path)).status).toBe(410);
    expect((await app.request(path, form({}))).status).toBe(410);
  });

  it("answers the same for unknown addresses, and sends nothing", async () => {
    const { app, sent } = hosted();
    const html = await (await app.request("/recover", form({ email: "nobody@example.com" }))).text();
    expect(html).toContain("a link is on its way.");
    expect(sent).toHaveLength(0);
  });

  it("only the newest link works, links expire, and one email a minute at most", async () => {
    const { app, relay, sent, db } = hosted();
    await relay.createAccount({ email: "asha@example.com" });
    await app.request("/recover", form({ email: "asha@example.com" }));
    await app.request("/recover", form({ email: "asha@example.com" }));
    expect(sent).toHaveLength(1);

    await db.execute("UPDATE account_recovery SET created_at = created_at - 120");
    await app.request("/recover", form({ email: "asha@example.com" }));
    expect(sent).toHaveLength(2);
    expect((await app.request(linkIn(sent[0]!))).status).toBe(410);
    expect((await app.request(linkIn(sent[1]!))).status).toBe(200);

    await db.execute("UPDATE account_recovery SET expires_at = 1");
    expect((await app.request(linkIn(sent[1]!), form({}))).status).toBe(410);
  });

  it("says so when email isn't set up, and doesn't exist on a self-hosted Relay", async () => {
    const { app, relay } = hosted(false);
    await relay.createAccount({ email: "asha@example.com" });
    const res = await app.request("/recover", form({ email: "asha@example.com" }));
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("Email hello@relay.test for help.");

    expect((await setup().app.request("/recover")).status).toBe(404);
  });

  it("is linked from the sign-in page and the key page", async () => {
    const { authorizePage, accountKeyPage } = await import("../src/views/pages.js");
    const signIn = authorizePage({ host: "relay.test", clientName: "Claude", redirectHost: "claude.ai", params: {}, hosted: { monthlyResponses: 250 } });
    expect(signIn).toContain('Lost it? <a href="/recover">Get a new key by email</a>.');
    expect(accountKeyPage({ host: "relay.test", clientName: "Claude", key: "rly_key_x", params: {} })).toContain("relay.test/recover");
  });
});
