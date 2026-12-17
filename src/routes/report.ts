import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { RelayError } from "../errors.js";
import { REPORT_REASON_LABELS, REPORT_REASONS } from "../service.js";
import { errorPage, notFoundPage, rateLimitedPage, reportPage, reportThanksPage } from "../views/pages.js";
import { clientIp, RateLimiter, toRaw, type Deps } from "./deps.js";

/* "Report this form": anyone can flag a form as abusive. Reports are saved and emailed to the
   operator, who decides whether to take the form down (npm run moderate). */
export function reportRoutes({ relay, config }: Deps) {
  const r = new Hono();
  const host = relay.host;
  const limiter = new RateLimiter(5);
  const reasons = REPORT_REASONS.map((key) => ({ key, label: REPORT_REASON_LABELS[key] }));

  r.get("/report/:id", async (c) => {
    const form = await relay.findForm(c.req.param("id"));
    if (!form) return c.html(notFoundPage(host), 404);
    return c.html(reportPage({ host, form, values: {}, errors: {}, reasons }));
  });

  r.post(
    "/report/:id",
    bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.html(errorPage(host, "That's too much text.", "Shorten the details and try again."), 413) }),
    async (c) => {
      const form = await relay.findForm(c.req.param("id"));
      if (!form) return c.html(notFoundPage(host), 404);
      if (!limiter.take(clientIp(c, config.trustProxy))) return c.html(rateLimitedPage(host), 429);
      const body = await c.req.parseBody();
      if (typeof body._hp === "string" && body._hp.trim() !== "") return c.html(reportThanksPage(host));
      const values = toRaw(body);
      const reason = reasons.find((x) => x.label === values.reason?.[0])?.key;
      if (!reason) {
        return c.html(reportPage({ host, form, values, errors: { reason: "Choose what's wrong with this form." }, reasons }), 422);
      }
      try {
        await relay.reportForm(form.id, { reason, details: values.details?.[0], email: values.email?.[0] });
      } catch (err) {
        if (err instanceof RelayError && err.status === 400) {
          return c.html(reportPage({ host, form, values, errors: { email: err.message }, reasons }), 422);
        }
        throw err;
      }
      return c.html(reportThanksPage(host));
    },
  );

  return r;
}
