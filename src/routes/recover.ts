import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { RelayError } from "../errors.js";
import { errorPage, notFoundPage, rateLimitedPage, recoverConfirmPage, recoverExpiredPage, recoverKeyPage, recoverPage, recoverSentPage } from "../views/pages.js";
import { clientIp, RateLimiter, type Deps } from "./deps.js";

/* Lost account key (hosted Relay): ask for a link by email, open it, get a new key.
   - The answer to "send me a link" is the same whether or not an account uses the address.
   - Opening the link only shows a button; the key changes on POST, so mail scanners that
     follow links can't use it up.
   - The new key replaces the old one, which disconnects every assistant signed in with it. */
export function recoverRoutes({ relay, config }: Deps) {
  const r = new Hono();
  const host = relay.host;
  const limiter = new RateLimiter(5, 15 * 60_000);
  const small = bodyLimit({ maxSize: 4 * 1024, onError: (c) => c.html(errorPage(host, "Request too large.", "Try again."), 413) });
  const noStore = (c: Context) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
  };

  r.use("/recover", async (c, next) => (relay.hosted ? next() : c.html(notFoundPage(host), 404)));
  r.use("/recover/*", async (c, next) => (relay.hosted ? next() : c.html(notFoundPage(host), 404)));

  r.get("/recover", (c) => {
    noStore(c);
    return c.html(recoverPage({ host, contactEmail: relay.contactEmail }));
  });

  r.post("/recover", small, async (c) => {
    noStore(c);
    if (!limiter.take(clientIp(c, config.trustProxy))) return c.html(rateLimitedPage(host), 429);
    const body = await c.req.parseBody();
    if (typeof body._hp === "string" && body._hp.trim() !== "") return c.html(recoverSentPage(host));
    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) {
      return c.html(recoverPage({ host, contactEmail: relay.contactEmail, email, error: "Enter the email address you signed up with." }), 422);
    }
    try {
      await relay.startRecovery(email);
    } catch (err) {
      if (err instanceof RelayError && err.status === 503) {
        return c.html(recoverPage({ host, contactEmail: relay.contactEmail, email, error: err.message }), 503);
      }
      throw err;
    }
    return c.html(recoverSentPage(host));
  });

  r.get("/recover/:token", async (c) => {
    noStore(c);
    const token = c.req.param("token");
    if (!(await relay.recoveryValid(token))) return c.html(recoverExpiredPage(host), 410);
    return c.html(recoverConfirmPage(host, token));
  });

  r.post("/recover/:token", small, async (c) => {
    noStore(c);
    if (!limiter.take(clientIp(c, config.trustProxy))) return c.html(rateLimitedPage(host), 429);
    const result = await relay.finishRecovery(c.req.param("token"));
    if (!result) return c.html(recoverExpiredPage(host), 410);
    return c.html(recoverKeyPage({ host, baseUrl: relay.baseUrl, key: result.key }));
  });

  return r;
}
