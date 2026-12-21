import crypto from "node:crypto";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { RelayError } from "../errors.js";
import { accountForKey, currentFingerprint } from "../oauth.js";
import { appErrorPage, dashboardPage, formLeadsPage, loginPage, settingsPage, signupKeyPage, signupPage } from "../views/app.js";
import { errorPage, notFoundPage, rateLimitedPage } from "../views/pages.js";
import { clientIp, keyMatches, RateLimiter, type Deps } from "./deps.js";
import { csvResponse } from "./export.js";

/* The signed-in website: /signup, /login, /logout and everything under /app.

   - A session is a random token in an HttpOnly, SameSite=Lax cookie; only its hash is stored.
   - It carries the fingerprint of the key used to sign in, so replacing the key (key recovery,
     or a new RELAY_OWNER_KEY) signs every browser out, like it does for assistants.
   - Every POST must come from this site: the Origin header, when sent, must be ours, and signed-in
     forms carry the session's _csrf token.
   - Pages are plain HTML forms with no scripts. */

const SESSION_TTL = 30 * 86400;
const now = () => Math.floor(Date.now() / 1000);
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

type WebEnv = { Variables: { account: string; csrf: string } };

/** A ready-made lead form for people who start on the website instead of in an assistant. */
export const STARTER_FORM = {
  title: "Project enquiries",
  description: "Tell me a little about your project and I'll get back to you.",
  lead_form: true,
  fields: [
    { id: "name", type: "short_text", label: "Your name", required: true },
    { id: "email", type: "email", label: "Email", required: true },
    { id: "project", type: "long_text", label: "What do you need help with?", required: true },
    { id: "budget", type: "short_text", label: "Rough budget" },
    { id: "timeline", type: "single_choice", label: "When would you like to start?", options: ["As soon as possible", "Within a month", "In 1–3 months", "Just exploring"] },
  ],
  thank_you: { message: "Thanks! I'll get back to you within one working day." },
};

/** Messages shown after a redirect, chosen by a short code so the URL never carries free text. */
const FLASH: Record<string, string> = {
  saved: "Saved.",
  created: "Your lead form is ready. Share its link below.",
  alerts: "Check your email: we sent a link to confirm the address.",
  alerts_off: "Email alerts are off.",
};

export function webRoutes({ relay, config }: Deps) {
  const r = new Hono<WebEnv>();
  // With Relay's usual "no-referrer", browsers send "Origin: null" on form posts. "same-origin" lets
  // these pages' own posts say where they come from, so a missing or foreign Origin can be refused.
  for (const path of ["/login", "/signup", "/logout", "/app", "/app/*"]) {
    r.use(path, async (c, next) => {
      await next();
      c.header("Referrer-Policy", "same-origin");
    });
  }
  const host = relay.host;
  const secure = relay.baseUrl.startsWith("https://");
  const cookieName = secure ? "__Host-relay_session" : "relay_session";
  const origin = new URL(relay.baseUrl).origin;
  const keyAttempts = new RateLimiter(10, 10 * 60_000);
  const signups = new RateLimiter(5, 60 * 60_000);
  const small = bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.html(errorPage(host, "Request too large.", "Try again."), 413) });

  const noStore = (c: Context) => c.header("Cache-Control", "no-store");
  /** Browsers send Origin on POSTs; one from another site, or "null" (a sandboxed frame, a page that hides
      its origin), is refused. No header at all means a non-browser client, which has no cookie to abuse. */
  const sameOrigin = (c: Context) => {
    const o = c.req.header("origin");
    return o === undefined || o === origin;
  };
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  /** Where to go after saving a lead: only paths inside /app. */
  const safeBack = (v: unknown, fallback: string) => {
    const s = str(v);
    return /^\/app(\/[\w-]*)*(\?[\w=&-]*)?$/.test(s) ? s : fallback;
  };
  const withFlash = (path: string, code: string) => `${path}${path.includes("?") ? "&" : "?"}done=${code}`;

  async function startSession(c: Context, account: string) {
    const kf = await currentFingerprint(relay, config.ownerKey, account);
    if (!kf) throw new RelayError(400, "This account no longer exists.");
    const token = crypto.randomBytes(32).toString("base64url");
    await relay.sessionStore.insert({ hash: sha256(token), accountId: account, kf, csrf: crypto.randomBytes(24).toString("base64url"), expiresAt: now() + SESSION_TTL, at: now() });
    setCookie(c, cookieName, token, { path: "/", httpOnly: true, secure, sameSite: "Lax", maxAge: SESSION_TTL });
  }

  /** The signed-in account, or null (an expired session, or one whose key has since changed). */
  async function currentSession(c: Context): Promise<{ account: string; csrf: string; hash: string } | null> {
    const token = getCookie(c, cookieName);
    if (!token || token.length > 100 || !config.ownerKey) return null;
    const hash = sha256(token);
    const s = await relay.sessionStore.get(hash);
    if (!s || Number(s.expires_at) <= now()) return null;
    if (s.kf !== (await currentFingerprint(relay, config.ownerKey, s.account_id))) {
      await relay.sessionStore.delete(hash);
      return null;
    }
    return { account: s.account_id, csrf: s.csrf, hash };
  }

  const requireSession: MiddlewareHandler<WebEnv> = async (c, next) => {
    noStore(c);
    const s = await currentSession(c);
    if (!s) {
      deleteCookie(c, cookieName, { path: "/", secure });
      return c.req.method === "GET" ? c.redirect("/login", 302) : c.html(errorPage(host, "You've been signed out.", "Sign in again and retry."), 401);
    }
    if (c.req.method === "POST") {
      if (!sameOrigin(c)) return c.html(errorPage(host, "Refused.", "That request came from another site."), 403);
      const body = await c.req.parseBody();
      if (!keyMatches(str(body._csrf), s.csrf)) return c.html(errorPage(host, "This page expired.", "Go back, reload the page and try again."), 403);
    }
    c.set("account", s.account);
    c.set("csrf", s.csrf);
    await next();
  };

  /** Run a page action; a RelayError (a plan limit, a bad value) is shown on a page instead of a generic error. */
  async function attempt(c: Context<WebEnv>, fn: () => Promise<Response>): Promise<Response> {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof RelayError) || err.status >= 500 && err.status !== 503) throw err;
      if (err.status === 404) return c.html(notFoundPage(host), 404);
      const detail = err.details?.length ? ` ${err.details.join(" ")}` : "";
      return c.html(appErrorPage({ host, csrf: c.get("csrf"), message: `${err.message}${detail}` }), err.status as 400);
    }
  }

  /* ---------- signing in ---------- */

  r.get("/login", async (c) => {
    noStore(c);
    if (await currentSession(c)) return c.redirect("/app", 302);
    return c.html(loginPage({ host, hosted: relay.hosted, disabled: !config.ownerKey }), config.ownerKey ? 200 : 503);
  });

  r.post("/login", small, async (c) => {
    noStore(c);
    if (!config.ownerKey) return c.html(loginPage({ host, hosted: relay.hosted, disabled: true }), 503);
    if (!sameOrigin(c)) return c.html(errorPage(host, "Refused.", "That request came from another site."), 403);
    if (!keyAttempts.take(clientIp(c, config.trustProxy))) return c.html(rateLimitedPage(host), 429);
    const key = str((await c.req.parseBody()).key).trim();
    const account = key ? await accountForKey(relay, config.ownerKey, key) : null;
    if (!account) {
      console.warn("web: key did not match on the sign-in page");
      const error = relay.hosted ? "That key doesn't match an account. Use the account key you saved when you signed up." : "That key doesn't match this Relay's owner key.";
      return c.html(loginPage({ host, hosted: relay.hosted, error }), 401);
    }
    await startSession(c, account);
    return c.redirect("/app", 303);
  });

  r.get("/signup", async (c) => {
    noStore(c);
    if (!relay.hosted || !config.ownerKey) return c.html(notFoundPage(host), 404);
    if (await currentSession(c)) return c.redirect("/app", 302);
    return c.html(signupPage({ host, monthlyResponses: config.monthlyResponses }));
  });

  r.post("/signup", small, async (c) => {
    noStore(c);
    if (!relay.hosted || !config.ownerKey) return c.html(notFoundPage(host), 404);
    if (!sameOrigin(c)) return c.html(errorPage(host, "Refused.", "That request came from another site."), 403);
    const body = await c.req.parseBody();
    const name = str(body.name).trim();
    const email = str(body.email).trim();
    const again = (error: string, status: 401 | 422 | 429) => c.html(signupPage({ host, monthlyResponses: config.monthlyResponses, name, email, error }), status);
    if (str(body._hp).trim()) return again("Something went wrong. Try again.", 422);
    if (!signups.take(clientIp(c, config.trustProxy))) return again("Too many new accounts from your network. Try again in an hour.", 429);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) return again("Enter a valid email address.", 422);
    if (await relay.emailTaken(email)) return again("An account already uses that email. Sign in with its key, or get a new key by email if you've lost it.", 422);
    const account = await relay.createAccount({ name: name || undefined, email });
    await startSession(c, account.id);
    return c.html(signupKeyPage({ host, baseUrl: relay.baseUrl, key: account.key }));
  });

  r.post("/logout", small, async (c) => {
    noStore(c);
    const s = await currentSession(c);
    if (s) {
      if (!sameOrigin(c) || !keyMatches(str((await c.req.parseBody())._csrf), s.csrf)) return c.html(errorPage(host, "This page expired.", "Reload the page and try again."), 403);
      await relay.sessionStore.delete(s.hash);
    }
    deleteCookie(c, cookieName, { path: "/", secure });
    return c.redirect("/", 303);
  });

  /* ---------- signed in ---------- */

  r.use("/app", small, requireSession);
  r.use("/app/*", small, requireSession);
  const flash = (c: Context) => FLASH[c.req.query("done") ?? ""];

  r.get("/app", async (c) => {
    const account = c.get("account");
    const [info, list, followUps] = await Promise.all([relay.accountInfo(account), relay.listForms(account), relay.followUps({}, account)]);
    return c.html(dashboardPage({ host, csrf: c.get("csrf"), name: info.name, usage: list.usage, followUps, forms: list.forms, flash: flash(c) }));
  });

  r.post("/app/forms/starter", (c) =>
    attempt(c, async () => {
      const made = await relay.createForm(STARTER_FORM, {}, c.get("account"));
      return c.redirect(withFlash(`/app/forms/${made.id}`, "created"), 303);
    }),
  );

  r.get("/app/forms/:id", (c) =>
    attempt(c, async () => {
      const account = c.get("account");
      const form = await relay.getForm(c.req.param("id"), {}, account);
      const raw = c.req.query("status");
      const status = form.settings.lead_form && raw && ["new", "replied", "won", "lost"].includes(raw) ? raw : null;
      const page = await relay.getResponses(form.id, { limit: 25, cursor: c.req.query("cursor") ?? null, status }, account);
      return c.html(formLeadsPage({ host, csrf: c.get("csrf"), form, page, status, flash: flash(c) }));
    }),
  );

  r.post("/app/forms/:id/leads/:responseId", (c) =>
    attempt(c, async () => {
      const body = await c.req.parseBody();
      const id = c.req.param("id");
      await relay.updateLead(
        id,
        c.req.param("responseId"),
        { status: str(body.status) || undefined, note: typeof body.note === "string" ? body.note : undefined },
        c.get("account"),
      );
      const back = safeBack(body.back, `/app/forms/${id}`);
      return c.redirect(`${withFlash(back, "saved")}#lead-${c.req.param("responseId")}`, 303);
    }),
  );

  r.get("/app/forms/:id/export.csv", (c) =>
    attempt(c, async () => {
      const out = await relay.exportResponses(c.req.param("id"), c.get("account"));
      return csvResponse(out.csv, out.filename);
    }),
  );

  r.get("/app/settings", async (c) => {
    const account = c.get("account");
    const [info, usage, alerts] = await Promise.all([relay.accountInfo(account), relay.usage(account), relay.emailAlerts({}, account)]);
    return c.html(settingsPage({ host, baseUrl: relay.baseUrl, csrf: c.get("csrf"), hosted: relay.hosted, account: info, usage, alerts, flash: flash(c) }));
  });

  r.post("/app/settings/alerts", (c) =>
    attempt(c, async () => {
      const body = await c.req.parseBody();
      if (body.off === "1") {
        await relay.emailAlerts({ off: true }, c.get("account"));
        return c.redirect(withFlash("/app/settings", "alerts_off"), 303);
      }
      const res = await relay.emailAlerts({ email: str(body.email) }, c.get("account"));
      return c.redirect(withFlash("/app/settings", res.on && !res.waiting_for_confirmation ? "saved" : "alerts"), 303);
    }),
  );

  return r;
}
