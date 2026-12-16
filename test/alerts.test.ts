import { afterEach, describe, expect, it, vi } from "vitest";
import nodemailer from "nodemailer";
import { mailerFor, smtpMailer, smtpOptions, type Mailer, type OutgoingEmail } from "../src/email.js";
import { auth, form, setup } from "./helpers.js";

/** What a test sees of each email: the same shape the code used to post to an email API. */
type Sent = { body: { to: string[]; subject: string; text: string; reply_to?: string; headers?: Record<string, string> } };

const enquiry = {
  title: "Project enquiry",
  lead_form: true,
  fields: [
    { id: "name", type: "short_text", label: "Your name", required: true },
    { id: "email", type: "email", label: "Email" },
    { id: "need", type: "long_text", label: "What do you need?" },
  ],
};

/** An app with email set up, and every email it sends captured. `fail` makes sending fail. */
async function withEmail(opts: { emailOn?: boolean; fail?: boolean } = {}) {
  const sent: Sent[] = [];
  const state = { fail: opts.fail ?? false };
  const mailer: Mailer = {
    async send(e: OutgoingEmail) {
      if (state.fail) return false;
      sent.push({
        body: {
          to: [e.to],
          subject: e.subject,
          text: e.text,
          ...(e.replyTo && { reply_to: e.replyTo }),
          ...(e.unsubscribeUrl && { headers: { "List-Unsubscribe": `<${e.unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } }),
        },
      });
      return true;
    },
  };
  const ctx = setup({}, opts.emailOn === false ? {} : { mailer });
  const json = { ...auth, "Content-Type": "application/json" };
  const create = async (def: object) => ((await (await ctx.app.request("/api/forms", { method: "POST", headers: json, body: JSON.stringify(def) })).json()) as { id: string }).id;
  const alerts = (body?: object) =>
    body ? ctx.app.request("/api/email-alerts", { method: "POST", headers: json, body: JSON.stringify(body) }) : ctx.app.request("/api/email-alerts", { headers: auth });
  const linkToken = (text: string, path: string) => new RegExp(`https://relay\\.test${path}\\?t=([A-Za-z0-9_-]+)`).exec(text)![1]!;
  const post = (path: string, t: string) => ctx.app.request(path, form({ t }));
  return { ...ctx, sent, state, create, alerts, linkToken, post };
}

afterEach(() => vi.restoreAllMocks());

describe("lead alerts by email", () => {
  it("confirms the address before sending anything, then emails each new lead", async () => {
    const { app, sent, create, alerts, linkToken, post } = await withEmail();
    const id = await create(enquiry);
    const plainId = await create({ ...enquiry, title: "Feedback", lead_form: undefined });

    expect(await (await alerts()).json()).toMatchObject({ available: true, on: false, email: null });
    const res = await alerts({ email: " Maya@Example.com " });
    expect(await res.json()).toMatchObject({ on: false, waiting_for_confirmation: "maya@example.com" });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatchObject({ to: ["maya@example.com"], subject: "Confirm lead alerts from Relay" });

    // Nothing goes out before confirmation.
    await app.request(`/f/${id}/submit`, form({ name: "Early", need: "x" }));
    expect(sent).toHaveLength(1);

    // Opening the link only shows a button; pressing it confirms.
    const t = linkToken(sent[0]!.body.text, "/alerts/confirm");
    const page = await (await app.request(`/alerts/confirm?t=${t}`)).text();
    expect(page).toContain(`<input type="hidden" name="t" value="${t}">`);
    expect(await (await alerts()).json()).toMatchObject({ on: false });
    const confirmed = await post("/alerts/confirm", t);
    expect(confirmed.status).toBe(200);
    expect(await confirmed.text()).toContain("Lead alerts are on.");
    expect(await (await alerts()).json()).toMatchObject({ on: true, email: "maya@example.com", waiting_for_confirmation: null });
    expect((await post("/alerts/confirm", t)).status).toBe(410);

    await app.request(`/f/${id}/submit`, form({ name: "Priya", email: "priya@studio.in", need: "Logo and site\nby March", _src: "linkedin" }));
    await app.request(`/f/${plainId}/submit`, form({ name: "Not a lead" }));
    await app.request(`/api/forms/${id}/leads`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ answers: { name: "From a DM" } }),
    });
    expect(sent).toHaveLength(2);
    const alert = sent[1]!.body;
    expect(alert).toMatchObject({ to: ["maya@example.com"], subject: "New lead: Priya (Project enquiry)", reply_to: "priya@studio.in" });
    expect(alert.text).toContain('New lead on "Project enquiry" via linkedin.');
    expect(alert.text).toContain("What do you need?\nLogo and site\nby March");
    expect(alert.text).toContain("Reply to this email to answer them directly.");
    const off = linkToken(alert.text, "/alerts/off");
    expect(alert.headers!["List-Unsubscribe"]).toBe(`<https://relay.test/alerts/off?t=${off}>`);
    expect(alert.headers!["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");

    // One-click unsubscribe: a POST to the link itself.
    const stopped = await app.request(`/alerts/off?t=${off}`, { method: "POST" });
    expect(stopped.status).toBe(200);
    expect(await stopped.text()).toContain("Lead alerts are off.");
    await app.request(`/f/${id}/submit`, form({ name: "Later" }));
    expect(sent).toHaveLength(2);
    expect(await (await alerts()).json()).toMatchObject({ on: false, email: null });
  });

  it("keeps the old address until a new one is confirmed, and lets the creator turn alerts off", async () => {
    const { app, sent, create, alerts, linkToken, post } = await withEmail();
    const id = await create(enquiry);
    await alerts({ email: "one@example.com" });
    await post("/alerts/confirm", linkToken(sent[0]!.body.text, "/alerts/confirm"));
    expect(await (await alerts({ email: "one@example.com" })).json()).toMatchObject({ message: "Alerts already go to one@example.com." });

    await alerts({ email: "two@example.com" });
    await app.request(`/f/${id}/submit`, form({ name: "A" }));
    expect(sent.at(-1)!.body.to).toEqual(["one@example.com"]);
    expect(sent.at(-1)!.body.text).toContain("They didn't leave an email address.");
    expect(sent.at(-1)!.body).not.toHaveProperty("reply_to");

    await post("/alerts/confirm", linkToken(sent[1]!.body.text, "/alerts/confirm"));
    await app.request(`/f/${id}/submit`, form({ name: "B" }));
    expect(sent.at(-1)!.body.to).toEqual(["two@example.com"]);

    expect(await (await alerts({ off: true })).json()).toMatchObject({ on: false, message: "Email alerts are off." });
    const before = sent.length;
    await app.request(`/f/${id}/submit`, form({ name: "C" }));
    expect(sent).toHaveLength(before);
  });

  it("refuses bad addresses, too many confirmations and expired or unknown links", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-16T09:00:00Z"));
      const { app, sent, alerts, linkToken, post } = await withEmail();
      expect((await alerts({ email: "not an email" })).status).toBe(400);
      for (const n of [1, 2, 3]) expect((await alerts({ email: `a${n}@example.com` })).status).toBe(200);
      const limited = await alerts({ email: "a4@example.com" });
      expect(limited.status).toBe(429);
      expect(sent).toHaveLength(3);

      vi.setSystemTime(new Date("2026-12-17T10:00:00Z")); // a day later: the last link has expired
      expect((await post("/alerts/confirm", linkToken(sent[2]!.body.text, "/alerts/confirm"))).status).toBe(410);
      expect((await post("/alerts/confirm", "made-up")).status).toBe(410);
      expect((await app.request("/alerts/off", form({ t: "made-up" }))).status).toBe(410);
      expect((await alerts({ email: "a5@example.com" })).status).toBe(200); // a new day, a new allowance
    } finally {
      vi.useRealTimers();
    }
  });

  it("explains when email isn't set up, or the provider fails, and never breaks a submission", async () => {
    const off = await withEmail({ emailOn: false });
    expect(await (await off.alerts()).json()).toMatchObject({ available: false, on: false });
    const res = await off.alerts({ email: "maya@example.com" });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toContain("RELAY_SMTP_URL");

    const failing = await withEmail({ fail: true });
    expect((await failing.alerts({ email: "maya@example.com" })).status).toBe(503);

    // Confirmed, then the provider goes down: the lead is still saved and the person sees the thank-you page.
    const flaky = await withEmail();
    const id = await flaky.create(enquiry);
    await flaky.alerts({ email: "maya@example.com" });
    await flaky.post("/alerts/confirm", flaky.linkToken(flaky.sent[0]!.body.text, "/alerts/confirm"));
    flaky.state.fail = true;
    const submitted = await flaky.app.request(`/f/${id}/submit`, form({ name: "Priya" }));
    expect(submitted.status).toBe(303);
    const list = (await (await flaky.app.request(`/api/forms/${id}/responses`, { headers: auth })).json()) as { responses: unknown[] };
    expect(list.responses).toHaveLength(1);
  });

  it("sends over SMTP with a reply-to, unsubscribe headers and no line breaks in the subject", async () => {
    const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
    const raws: string[] = [];
    const sendMail = transport.sendMail.bind(transport);
    vi.spyOn(transport, "sendMail").mockImplementation((async (msg: Parameters<typeof sendMail>[0]) => {
      const info = await sendMail(msg);
      raws.push(String((info as { message: Buffer }).message));
      return info;
    }) as typeof transport.sendMail);
    const mailer = smtpMailer("smtp://unused", "Relay <alerts@relay.test>", transport);
    const ok = await mailer.send({
      to: "maya@example.com",
      subject: "New lead: Priya\r\nBcc: x@evil.test (Enquiry)",
      text: "Hello",
      replyTo: "priya@studio.in",
      unsubscribeUrl: "https://relay.test/alerts/off?t=abc",
    });
    expect(ok).toBe(true);
    const raw = raws[0]!;
    expect(raw).toMatch(/^From: Relay <alerts@relay\.test>$/m);
    expect(raw).toMatch(/^To: maya@example\.com$/m);
    expect(raw).toMatch(/^Reply-To: priya@studio\.in$/m);
    expect(raw).toMatch(/^Subject: New lead: Priya Bcc: x@evil\.test \(Enquiry\)$/m);
    expect(raw).not.toMatch(/^Bcc:/m);
    expect(raw).toMatch(/^List-Unsubscribe: <https:\/\/relay\.test\/alerts\/off\?t=abc>$/m);
    expect(raw).toMatch(/^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m);
  });

  it("reports failure instead of throwing when the SMTP server can't be reached", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mailer = smtpMailer("smtp://user:secret-password@127.0.0.1:1", "Relay <alerts@relay.test>");
    expect(await mailer.send({ to: "maya@example.com", subject: "Hi", text: "Hi" })).toBe(false);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("secret-password");
  });

  it("reads the SMTP URL, decoding the user and password", () => {
    expect(smtpOptions("smtps://alerts%40studio.in:p%40ss%3Aword@smtp.zoho.in")).toMatchObject({
      host: "smtp.zoho.in",
      port: 465,
      secure: true,
      auth: { user: "alerts@studio.in", pass: "p@ss:word" },
    });
    expect(smtpOptions("smtp://smtp.example.com")).toMatchObject({ port: 587, secure: false });
    expect(() => smtpOptions("https://smtp.example.com")).toThrow("smtp://");
  });

  it("leaves email off, without crashing, when the SMTP setting is wrong", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(mailerFor({ smtpUrl: "not a url", emailFrom: "Relay <a@b.co>" })).toBeUndefined();
    expect(mailerFor({ smtpUrl: "smtps://u:p@smtp.example.com", emailFrom: undefined })).toBeUndefined();
    expect(mailerFor({ smtpUrl: "smtps://u:p@smtp.example.com", emailFrom: "Relay <a@b.co>" })).toBeDefined();
    expect(warn).toHaveBeenCalledOnce();
  });
});
