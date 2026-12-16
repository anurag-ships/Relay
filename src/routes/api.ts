import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { RelayError } from "../errors.js";
import { OPERATOR, type ShareOptions } from "../service.js";
import { keyMatches, type Deps } from "./deps.js";
import { csvResponse, makeExportLink } from "./export.js";

/** Request variables set by the auth guards: the account a request acts for. */
export type AuthEnv = { Variables: { account: string } };

/**
 * Key guard shared by /api and /mcp. Resolves the account a key belongs to:
 * the operator's RELAY_OWNER_KEY, or (in hosted mode) an account key.
 * Accepts `Authorization: Bearer <key>`, a bare `Authorization: <key>` (connector screens send
 * header values exactly as typed), and — when `allowQueryKey` is set — `?key=<key>` for
 * connectors that can only take a URL. Rejections are logged with a reason, never the value.
 */
export function requireAccount(
  { relay, config }: Deps,
  allowQueryKey = false,
  challenge = 'Bearer realm="relay"',
): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    if (!config.ownerKey) return c.json({ error: "The creator API is disabled. Set RELAY_OWNER_KEY to enable it." }, 503);

    const header = (c.req.header("authorization") ?? "").trim();
    const bearer = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
    const query = allowQueryKey ? c.req.query("key")?.trim() : undefined;
    const candidates = [bearer ?? header, query].filter((v): v is string => Boolean(v));

    if (candidates.some((v) => keyMatches(v, config.ownerKey!))) {
      c.set("account", OPERATOR);
      return next();
    }
    if (relay.hosted) {
      for (const v of candidates) {
        const account = await relay.accountForKey(v);
        if (account) {
          c.set("account", account.id);
          return next();
        }
      }
    }
    const reason = !candidates.length
      ? "no key sent"
      : header && !bearer && !query
        ? "Authorization header without 'Bearer ' did not match"
        : "key did not match";
    console.warn(`auth rejected: ${c.req.method} ${c.req.path} — ${reason}`);
    c.header("WWW-Authenticate", challenge);
    return c.json({ error: "Unauthorized. Send your key as 'Authorization: Bearer <key>'." }, 401);
  };
}

function shareOptions(q: (k: string) => string | undefined): ShareOptions {
  const channel = q("channel");
  return { channel: channel === "email" ? "email" : "whatsapp", intro: q("intro") || undefined, source: q("source") || undefined };
}

/** The creator API. Every route needs the owner key. */
export function apiRoutes({ relay, config }: Deps) {
  const r = new Hono<AuthEnv>();
  r.use("/api/*", requireAccount({ relay, config }));
  r.use("/api/*", bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: "Request body too large." }, 413) }));

  r.post("/api/forms", async (c) => {
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      throw new RelayError(400, "Send the form as a JSON body.");
    }
    const { channel, intro, source, ...definition } = body;
    const given: Record<string, unknown> = { channel, intro, source };
    const share = shareOptions((k) => (typeof given[k] === "string" ? (given[k] as string) : undefined));
    return c.json(await relay.createForm(definition, share, c.get("account")), 201);
  });

  r.get("/api/forms", async (c) => c.json(await relay.listForms(c.get("account"))));

  // Lead alerts by email: GET where they stand; POST { email } to confirm an address, { off: true } to stop.
  r.get("/api/email-alerts", async (c) => c.json(await relay.emailAlerts({}, c.get("account"))));
  r.post("/api/email-alerts", async (c) => {
    let body: { email?: unknown; off?: unknown };
    try {
      body = await c.req.json();
    } catch {
      throw new RelayError(400, "Send { email } or { off: true } as a JSON body.");
    }
    return c.json(await relay.emailAlerts({ email: typeof body.email === "string" ? body.email : undefined, off: body.off === true }, c.get("account")));
  });

  // Who to reply to today, across lead forms (or ?form_id= one of them).
  r.get("/api/follow-ups", async (c) => {
    const num = (k: string) => (c.req.query(k) ? Number(c.req.query(k)) : undefined);
    return c.json(
      await relay.followUps(
        { formId: c.req.query("form_id") || null, followUpAfterDays: num("after_days"), days: num("days"), limit: num("limit") },
        c.get("account"),
      ),
    );
  });

  r.get("/api/forms/:id", async (c) => c.json(await relay.getForm(c.req.param("id"), shareOptions((k) => c.req.query(k)), c.get("account"))));

  // Replace the title, description and questions. Same body as POST /api/forms.
  r.put("/api/forms/:id", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new RelayError(400, "Send the form as a JSON body.");
    }
    return c.json(await relay.updateForm(c.req.param("id"), body, c.get("account")));
  });

  r.get("/api/forms/:id/responses", async (c) => {
    const limit = c.req.query("limit");
    const onlyNew = c.req.query("only_new");
    return c.json(
      await relay.getResponses(c.req.param("id"), {
        limit: limit ? Number(limit) : undefined,
        cursor: c.req.query("cursor") ?? null,
        onlyNew: onlyNew === "1" || onlyNew === "true",
        since: c.req.query("since") || null,
        status: c.req.query("status") || null,
      }, c.get("account")),
    );
  });

  // Lead forms: add a lead the creator heard about elsewhere (a DM, a call). Required questions may be missing.
  r.post("/api/forms/:id/leads", async (c) => {
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      throw new RelayError(400, "Send { answers, source, status, note, received_at } as a JSON body.");
    }
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    const answers = body.answers && typeof body.answers === "object" && !Array.isArray(body.answers) ? (body.answers as Record<string, unknown>) : {};
    const raw = Object.fromEntries(
      Object.entries(answers).map(([k, v]) => [k, (Array.isArray(v) ? v : [v]).filter((x) => typeof x === "string" || typeof x === "number").map(String)]),
    );
    const res = await relay.addLead(
      c.req.param("id"),
      { answers: raw, source: str(body.source), status: str(body.status), note: str(body.note), received_at: str(body.received_at) },
      c.get("account"),
    );
    return c.json(res, 201);
  });

  // Lead forms: set a response's status (new, replied, won, lost) and/or note.
  r.patch("/api/forms/:id/responses/:responseId", async (c) => {
    let body: { status?: unknown; note?: unknown };
    try {
      body = await c.req.json();
    } catch {
      throw new RelayError(400, "Send { status, note } as a JSON body.");
    }
    const text = (v: unknown) => (typeof v === "string" ? v : v === null ? "" : undefined);
    return c.json(await relay.updateLead(c.req.param("id"), c.req.param("responseId"), { status: text(body.status), note: text(body.note) }, c.get("account")));
  });

  r.get("/api/forms/:id/responses.csv", async (c) => {
    const out = await relay.exportResponses(c.req.param("id"), c.get("account"));
    return csvResponse(out.csv, out.filename);
  });

  // A download link that works without the key for 15 minutes — for agents that hand the creator a link.
  r.post("/api/forms/:id/export-link", async (c) => {
    const out = await relay.exportResponses(c.req.param("id"), c.get("account"));
    return c.json({ ...makeExportLink(relay.baseUrl, config.ownerKey, c.req.param("id")), filename: out.filename, response_count: out.count });
  });

  r.get("/api/forms/:id/summary", async (c) => c.json(await relay.summarize(c.req.param("id"), c.get("account"))));

  r.post("/api/forms/:id/close", async (c) => c.json(await relay.closeForm(c.req.param("id"), c.get("account"))));

  // Permanent deletion of a form and its responses — for the host's data duties.
  // Deliberately not exposed as an MCP tool.
  r.delete("/api/forms/:id", async (c) => c.json(await relay.deleteForm(c.req.param("id"), c.get("account"))));

  return r;
}
