import { Hono } from "hono";
import { alertLinkPage } from "../views/pages.js";
import type { Deps } from "./deps.js";

/* The two links in lead-alert emails: confirm the address, and stop the alerts. Tokens arrive in
   the query string (the request log records paths only) and are sent back in a POST body. */
export function alertRoutes({ relay }: Deps) {
  const r = new Hono();
  const host = relay.host;
  const token = (v: unknown) => (typeof v === "string" ? v.slice(0, 100) : "");

  r.get("/alerts/confirm", (c) => {
    c.header("Referrer-Policy", "no-referrer");
    return c.html(alertLinkPage({ host, kind: "confirm", token: token(c.req.query("t")) }));
  });
  r.post("/alerts/confirm", async (c) => {
    const body = await c.req.parseBody();
    const email = await relay.confirmAlerts(token(body.t));
    return c.html(alertLinkPage({ host, kind: "confirm", token: "", done: email ? { email } : null }), email ? 200 : 410);
  });

  r.get("/alerts/off", (c) => {
    c.header("Referrer-Policy", "no-referrer");
    return c.html(alertLinkPage({ host, kind: "off", token: token(c.req.query("t")) }));
  });
  // Also the one-click unsubscribe target (RFC 8058): mail apps POST here with the token in the URL.
  r.post("/alerts/off", async (c) => {
    const body = await c.req.parseBody();
    const t = token(body.t) || token(c.req.query("t"));
    const off = t ? await relay.alertsOffByLink(t) : null;
    return c.html(alertLinkPage({ host, kind: "off", token: "", done: off !== null ? { email: off } : null }), off !== null ? 200 : 410);
  });

  return r;
}
