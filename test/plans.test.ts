import { describe, expect, it } from "vitest";
import type { OutgoingEmail } from "../src/email.js";
import { RelayError } from "../src/errors.js";
import { setup } from "./helpers.js";

const lead = (title: string) => ({ title, lead_form: true, fields: [{ id: "name", type: "short_text", label: "Name" }] });
const plain = (title: string) => ({ title, fields: [{ id: "name", type: "short_text", label: "Name" }] });

async function rejects(p: Promise<unknown>): Promise<RelayError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof RelayError) return err;
    throw err;
  }
  throw new Error("expected a RelayError");
}

function hosted(opts: { checkoutUrl?: string } = {}) {
  const sent: OutgoingEmail[] = [];
  const ctx = setup({ hosted: true, contactEmail: "hello@relay.test", checkoutUrl: opts.checkoutUrl }, { mailer: { send: async (e) => (sent.push(e), true) } });
  return { ...ctx, sent };
}

describe("free and Pro plans", () => {
  it("lets a free account track leads on one form, and says how to get more", async () => {
    const { relay } = hosted();
    const a = await relay.createAccount({ email: "asha@example.com" });
    await relay.createForm(lead("Enquiries"), {}, a.id);
    await relay.createForm(plain("Feedback"), {}, a.id); // ordinary forms are unlimited

    const err = await rejects(relay.createForm(lead("Second enquiry form"), {}, a.id));
    expect(err.status).toBe(402);
    expect(err.message).toContain("Lead tracking on more than one form isn't included in this account's plan (Free).");
    expect(err.message).toContain('now "Enquiries"');
    expect(err.message).toContain("https://relay.test/plans");
    // Assistant directories don't allow prices, upgrade prompts or links to the page that sells.
    expect(err.message).not.toMatch(/\$|upgrade|\/pricing/i);

    // Turning lead tracking on for a second form is refused the same way.
    const feedback = (await relay.listForms(a.id)).forms.find((f) => f.title === "Feedback")!;
    expect((await rejects(relay.updateForm(feedback.id, lead("Feedback"), a.id))).status).toBe(402);
  });

  it("keeps email alerts and add_lead for Pro", async () => {
    const { relay } = hosted();
    const a = await relay.createAccount({ email: "asha@example.com" });
    const form = await relay.createForm(lead("Enquiries"), {}, a.id);
    expect((await rejects(relay.emailAlerts({ email: "asha@example.com" }, a.id))).message).toContain("Email alerts for new leads isn't included");
    expect((await rejects(relay.addLead(form.id, { answers: { name: "Ravi" } }, a.id))).status).toBe(402);
    // Reading alert status is fine on Free.
    expect(await relay.emailAlerts({}, a.id)).toBeTruthy();
  });

  it("unlocks everything on Pro, and the operator and self-hosted Relays have no limits", async () => {
    const { relay } = hosted();
    const a = await relay.createAccount({ email: "Pro@Example.com" });
    expect(await relay.setPlan("pro@example.com", "pro")).toEqual({ account_id: a.id, plan: "pro" });
    await relay.createForm(lead("One"), {}, a.id);
    const two = await relay.createForm(lead("Two"), {}, a.id);
    await relay.addLead(two.id, { answers: { name: "Ravi" } }, a.id);
    expect((await relay.usage(a.id)).plan).toBe("pro");
    expect((await relay.usage(a.id)).limit).toBeNull();

    await relay.createForm(lead("Operator one"));
    await relay.createForm(lead("Operator two"));

    const own = setup();
    await own.relay.createForm(lead("A"));
    await own.relay.createForm(lead("B"));
    expect((await own.relay.usage("owner")).plan).toBe("pro");
  });

  it("can move an account back to Free; its forms and leads stay", async () => {
    const { relay } = hosted();
    const a = await relay.createAccount({ email: "asha@example.com" });
    await relay.setPlan(a.id, "pro");
    await relay.createForm(lead("One"), {}, a.id);
    await relay.createForm(lead("Two"), {}, a.id);
    await relay.setPlan(a.id, "free");
    expect((await relay.listForms(a.id)).forms).toHaveLength(2);
    expect((await rejects(relay.createForm(lead("Three"), {}, a.id))).status).toBe(402);
    expect((await rejects(relay.setPlan("nobody@example.com", "pro"))).status).toBe(404);
  });
});

describe("pricing page", () => {
  it("shows both plans, the founding price and the 7-day refund on a hosted Relay", async () => {
    const { app } = hosted({ checkoutUrl: "https://checkout.example/relay-pro" });
    const res = await app.request("/pricing");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<b>$29</b> a month, or $290 a year");
    expect(html).toContain("Founding price: $19 a month</b> for the first 20 customers");
    expect(html).toContain('href="https://checkout.example/relay-pro"');
    expect(html).toContain("full refund within 7 days");
    expect(await (await app.request("/sitemap.xml")).text()).toContain("https://relay.test/pricing");
  });

  it("asks people to email when there's no payment link yet", async () => {
    const html = await (await hosted().app.request("/pricing")).text();
    expect(html).toContain('href="mailto:hello@relay.test?subject=Relay%20Pro"');
  });

  it("doesn't exist on a self-hosted Relay", async () => {
    const { app } = setup();
    expect((await app.request("/pricing")).status).toBe(404);
    expect(await (await app.request("/sitemap.xml")).text()).not.toContain("/pricing");
  });
});
