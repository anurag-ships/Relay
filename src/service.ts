import crypto from "node:crypto";
import { ASSISTANTS } from "./assistants.js";
import { reviewLinkTemplate } from "./clean.js";
import { exportFilename, responsesCsv } from "./export.js";
import type { Mailer } from "./email.js";
import { FREE_LIMITS, PRO_FEATURES, type Plan } from "./plans.js";
import { makeQueries, type DB, type ResponseRow } from "./db.js";
import { notFound, RelayError } from "./errors.js";
import {
  cleanText,
  isChoice,
  EMAIL_RE,
  isNumeric,
  LEAD_STATUSES,
  LIMITS,
  normalizeForm,
  RANGES,
  validateAnswers,
  type Answers,
  type Field,
  type FormSettings,
  type LeadStatus,
  type RawAnswers,
} from "./schema.js";

/* The service layer. The HTTP API, the web pages and the MCP tools all call
   these functions; none of them talks to the database directly. */

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** Lowercase alphanumeric id with no modulo bias (14 chars ≈ 72 bits). */
export function randomId(length: number): string {
  let out = "";
  while (out.length < length) {
    for (const b of crypto.randomBytes(length * 2)) {
      if (b < 252) out += ALPHABET[b % 36];
      if (out.length === length) break;
    }
  }
  return out;
}

export const FORM_ID_RE = /^[a-z0-9]{14}$/;

export type Channel = "whatsapp" | "email";
export interface ShareOptions {
  channel?: Channel;
  /** Opening line written by the creator, e.g. "Hi! Please share your feedback on the workshop." */
  intro?: string;
  /** Where the link will be shared, e.g. "linkedin-pricing-post". Saved with each response that comes through it. */
  source?: string;
}

/**
 * A source label as stored: lowercase letters, digits and hyphens, at most 40 characters.
 * "LinkedIn Post #3" becomes "linkedin-post-3". Anything that cleans down to nothing is null.
 */
export function normalizeSource(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const s = value
    .trim()
    .toLowerCase()
    .replace(/[\s_.\/]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  return s || null;
}

/** The ?src= value from a link, unless the form has its own question with the id "src". */
export function sourceParam(form: { fields: { id: string }[] }, value: unknown): string | null {
  return form.fields.some((f) => f.id === "src") ? null : normalizeSource(value);
}

export interface StoredForm {
  id: string;
  title: string;
  description: string | null;
  fields: Field[];
  settings: FormSettings;
  /** Effective status: a form past its deadline or at its response limit counts as closed. */
  status: "open" | "closed";
  /** "paused": a free hosted account reached its monthly response limit. */
  /** removed: the operator took the form down for breaking the terms. */
  closed_reason?: "closed" | "deadline" | "full" | "paused" | "removed";
  created_at: number;
  /** The account that owns the form; "owner" is the operator (RELAY_OWNER_KEY). */
  owner: string;
}

/** The operator's account id. Single-owner Relays have only this account. */
export const OPERATOR = "owner";

const hashKey = (key: string) => crypto.createHash("sha256").update(key).digest("hex");
const newAccountKey = () => `rly_key_${crypto.randomBytes(32).toString("base64url")}`;
/** Recovery links work for 30 minutes; a new one can be sent once a minute. */
const RECOVERY_TTL = 30 * 60;
const RECOVERY_RESEND_GAP = 60;

/** Hosted mode: open sign-ups and a monthly response limit for free accounts. Off for self-hosted Relays. */
export interface HostingOptions {
  hosted?: boolean;
  monthlyResponses?: number;
  contactEmail?: string;
  /** Sends lead alerts and address confirmations. Without it, alerts can't be turned on. */
  mailer?: Mailer;
  /** Where people pay for Pro (a payment link). Without it, the pricing page asks them to email. */
  checkoutUrl?: string;
}

/** Start of the current calendar month (UTC) and of the next, in unix seconds. */
export function monthWindow(at = new Date()): { start: number; next: number } {
  const start = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1) / 1000;
  const next = Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1) / 1000;
  return { start, next };
}

export interface FormLinks {
  fill: string;
  claude: string;
  clean: string;
  /** Without a query string; the source, if any, goes in first (see clean.ts reviewStart). */
  review: string;
  /** The source label these links carry, if any. */
  source?: string;
}

const iso = (unix: number | null) => (unix == null ? null : new Date(unix * 1000).toISOString());

/** "2026-12-14" (midnight UTC) or a full ISO time such as "2026-12-14T09:30:00+05:30", as unix seconds. */
export function parseSince(value: string): number {
  const v = value.trim();
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(v) || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v);
  const ms = ok ? Date.parse(/T/.test(v) ? v : `${v}T00:00:00Z`) : NaN;
  if (!Number.isFinite(ms)) {
    throw new RelayError(400, "since must be a date like 2026-12-14 or a time with a timezone like 2026-12-14T09:30:00Z.");
  }
  return Math.floor(ms / 1000);
}
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const now = () => Math.floor(Date.now() / 1000);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A valid lead status, or a 400 naming the choices. */
function leadStatus(value: string): LeadStatus {
  const v = value.trim().toLowerCase();
  if ((LEAD_STATUSES as readonly string[]).includes(v)) return v as LeadStatus;
  throw new RelayError(400, `status must be one of: ${LEAD_STATUSES.join(", ")}.`);
}

/** The lead part of a response: status ("new" until set), when it last changed, and the creator's note. */
const leadFields = (r: { status: string | null; status_at: number | null; note: string | null }) => ({
  status: (r.status ?? "new") as LeadStatus,
  status_changed_at: r.status_at == null ? null : iso(Number(r.status_at)),
  note: r.note ?? null,
});

/**
 * A short way to name a lead: the answer to a name question if there is one, else the email
 * or phone, else the first short answer. Null when nothing fits.
 */
export function whoIs(fields: { id: string; type: string; label: string }[], answers: Answers): string | null {
  const text = (f: { id: string }) => (typeof answers[f.id] === "string" ? (answers[f.id] as string) : null);
  const named = fields.find((f) => f.type === "short_text" && /\bname\b/i.test(`${f.id} ${f.label}`) && text(f));
  const contact = fields.find((f) => (f.type === "email" || f.type === "phone") && text(f));
  const first = fields.find((f) => f.type === "short_text" && text(f));
  const pick = named ?? contact ?? first;
  return pick ? clip(text(pick)!, 80) : null;
}

/** What someone can report a form for. */
export const REPORT_REASONS = ["phishing", "spam", "impersonation", "illegal", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  phishing: "It asks for passwords, card or bank details (phishing)",
  spam: "Spam or a scam",
  impersonation: "It pretends to be someone else",
  illegal: "Illegal, hateful or harmful content",
  other: "Something else",
};

export function createRelay(db: DB, baseUrl: string, hosting: HostingOptions = {}) {
  const q = makeQueries(db);

  /** Leads per status, every status listed (0 when none). */
  async function statusCounts(formId: string): Promise<Record<LeadStatus, number>> {
    const out = Object.fromEntries(LEAD_STATUSES.map((st) => [st, 0])) as Record<LeadStatus, number>;
    for (const r of await q.statusCounts(formId)) if (r.status in out) out[r.status as LeadStatus] = Number(r.n);
    return out;
  }
  /** Where lead alerts stand for an account, with an optional sentence about what just changed. */
  async function alertStatus(owner: string, message?: string) {
    const row = await q.alertGet(owner);
    const pending = row?.pending_email && Number(row.confirm_expires) >= now() ? row.pending_email : null;
    return {
      available: Boolean(hosting.mailer),
      on: Boolean(row?.email),
      email: row?.email ?? null,
      waiting_for_confirmation: pending,
      sends_for: "new responses on lead forms (not leads added with add_lead)",
      ...(message && { message }),
    };
  }
  const host = new URL(baseUrl).host;
  const monthlyLimit = hosting.monthlyResponses ?? 250;

  /** An account's plan. The operator and every account on a self-hosted Relay count as Pro. */
  async function planOf(owner: string): Promise<Plan> {
    if (!hosting.hosted || owner === OPERATOR) return "pro";
    const account = await q.accountById(owner);
    return account && account.plan !== "free" ? "pro" : "free";
  }

  /** The refusal for a Pro feature on a free account. Assistants show this, and their directories don't
      allow prices, upgrade prompts or links to a page that sells, so it only explains and links to /plans. */
  function needsPro(feature: keyof typeof PRO_FEATURES, extra = ""): RelayError {
    const what = PRO_FEATURES[feature];
    return new RelayError(
      402,
      `${what[0]!.toUpperCase()}${what.slice(1)} isn't included in this account's plan (Free).${extra} What each plan includes: ${baseUrl}/plans`,
    );
  }

  /** Free accounts can track leads on one form. Throws when `formId` would be a second one. */
  async function checkLeadFormAllowed(owner: string, formId: string | null) {
    if ((await planOf(owner)) === "pro") return;
    const others = (await q.listForms(owner)).filter((f) => f.id !== formId && f.settings && JSON.parse(f.settings).lead_form);
    if (others.length >= FREE_LIMITS.leadForms) {
      throw needsPro(
        "leadForms",
        ` Free accounts track leads on ${FREE_LIMITS.leadForms} form (now "${others[0]!.title}"); to use it on another form, turn lead_form off there first.`,
      );
    }
  }

  /** Usage against the free monthly limit. Unlimited for the operator, paid plans and self-hosted Relays. */
  async function usage(owner: string) {
    const { start, next } = monthWindow();
    const used = await q.responsesSince(owner, start);
    let limited = false;
    if (hosting.hosted && owner !== OPERATOR) {
      const account = await q.accountById(owner);
      limited = !account || account.plan === "free";
    }
    const limit = limited ? monthlyLimit : null;
    const paused = limit !== null && used >= limit;
    const contact = hosting.contactEmail ? `. Questions: ${hosting.contactEmail}` : "";
    const notice = paused
      ? `This account reached its free limit of ${limit} responses this month, so its forms are paused until ${iso(next)!.slice(0, 10)}. Nothing already collected is lost. What each plan includes: ${baseUrl}/plans${contact}`
      : limit !== null && used >= Math.floor(limit * 0.8)
        ? `This account has used ${used} of its ${limit} free responses this month. At ${limit}, forms pause until ${iso(next)!.slice(0, 10)}.`
        : undefined;
    return { plan: await planOf(owner), responses_this_month: used, limit, resets_at: iso(next), paused, ...(notice && { notice }) };
  }

  const links = (id: string, source?: string | null): FormLinks => {
    const qs = source ? `?src=${source}` : "";
    return {
      fill: `${baseUrl}/f/${id}${qs}`,
      claude: `${baseUrl}/c/${id}${qs}`,
      clean: `${baseUrl}/a/${id}${qs}`,
      review: `${baseUrl}/f/${id}/review`,
      ...(source && { source }),
    };
  };

  async function findForm(id: string): Promise<StoredForm | null> {
    if (!FORM_ID_RE.test(id)) return null;
    const row = await q.getForm(id);
    if (!row) return null;
    const settings = (row.settings ? JSON.parse(row.settings) : {}) as FormSettings;
    let closed_reason: StoredForm["closed_reason"];
    if (row.blocked_at != null) closed_reason = "removed";
    else if (row.status === "closed") closed_reason = "closed";
    else if (settings.closes_at && Date.parse(settings.closes_at) <= Date.now()) closed_reason = "deadline";
    else if (settings.max_responses && Number((await q.stats(row.id)).n) >= settings.max_responses) closed_reason = "full";
    const owner = row.owner_id ?? OPERATOR;
    if (!closed_reason && hosting.hosted && owner !== OPERATOR && (await usage(owner)).paused) closed_reason = "paused";
    return {
      owner,
      id: row.id,
      title: row.title,
      description: row.description,
      status: closed_reason ? "closed" : "open",
      ...(closed_reason && { closed_reason }),
      created_at: Number(row.created_at),
      fields: JSON.parse(row.fields) as Field[],
      settings,
    };
  }

  /** "open" or "closed", counting a passed deadline or a reached limit as closed. */
  function effectiveStatus(status: "open" | "closed", settingsJson: string | null, responses: number): "open" | "closed" {
    if (status === "closed") return "closed";
    const s = (settingsJson ? JSON.parse(settingsJson) : {}) as FormSettings;
    if (s.closes_at && Date.parse(s.closes_at) <= Date.now()) return "closed";
    if (s.max_responses && responses >= s.max_responses) return "closed";
    return "open";
  }

  /** How many more responses a form with a limit can take, or null without one. */
  async function spotsLeft(form: StoredForm): Promise<number | null> {
    if (!form.settings.max_responses) return null;
    return Math.max(0, form.settings.max_responses - Number((await q.stats(form.id)).n));
  }

  /** Plain-language summary of a form's settings changes, for update_form. */
  function settingsChanges(before: FormSettings, after: FormSettings): string[] {
    const out: string[] = [];
    if (JSON.stringify(before.thank_you ?? {}) !== JSON.stringify(after.thank_you ?? {})) {
      out.push(after.thank_you ? "Changed the thank-you page." : "Removed the custom thank-you page.");
    }
    if (before.closes_at !== after.closes_at) {
      out.push(after.closes_at ? `Set the form to close at ${after.closes_at}.` : "Removed the deadline.");
    }
    if (before.max_responses !== after.max_responses) {
      out.push(after.max_responses ? `Limited the form to ${after.max_responses} responses.` : "Removed the response limit.");
    }
    if (Boolean(before.lead_form) !== Boolean(after.lead_form)) {
      out.push(after.lead_form ? "Made this a lead form: responses now have a status and a note." : "This is no longer a lead form. Saved statuses and notes are kept.");
    }
    return out;
  }

  /** A form the given account may manage. Other accounts' forms look exactly like missing ones. */
  async function requireForm(id: string, owner?: string): Promise<StoredForm> {
    const form = await findForm(id);
    if (!form || (owner !== undefined && form.owner !== owner)) throw notFound();
    return form;
  }

  function shareMessage(form: StoredForm, opts: ShareOptions = {}): string {
    const l = links(form.id, normalizeSource(opts.source));
    const intro = opts.intro ? clip(cleanText(opts.intro), LIMITS.maxIntro) : "";
    if (opts.channel === "email") {
      return [
        `Subject: ${form.title}`,
        "",
        "Hi,",
        "",
        intro || `Could you take a couple of minutes to fill in “${form.title}”?`,
        "",
        `Fill it in here: ${l.fill}`,
        "You can also answer in Claude, ChatGPT or another assistant from that page.",
        "",
        "Thank you!",
      ].join("\n");
    }
    return [
      intro || `Hi! Could you fill in “${form.title}”? It only takes a minute.`,
      `Form: ${l.fill}`,
      "(You can also answer it in Claude or ChatGPT from that page.)",
    ].join("\n");
  }

  /** Links returned to the creator's agent. The share message carries only `fill`. */
  const creatorLinks = (form: StoredForm, rawSource?: string) => {
    const source = sourceParam(form, rawSource);
    const l = links(form.id, source);
    const qs = source ? `?src=${source}` : "";
    return {
    ...(source && { source }),
    fill: l.fill,
    assistants: Object.fromEntries(Object.keys(ASSISTANTS).map((k) => [k, `${baseUrl}/c/${form.id}/${k}${qs}`])),
    review_template: reviewLinkTemplate(form, l),
    // Ready-to-paste HTML for the sites the form allows; the iframe works only on those sites.
    ...(form.settings.embed_origins?.length && {
      embed_code: `<iframe src="${baseUrl}/f/${form.id}?embed=1${source ? `&src=${source}` : ""}" title="${form.title.replace(/["<>&]/g, "")}" style="width:100%;min-height:900px;border:0" loading="lazy"></iframe>`,
    }),
    };
  };

  return {
    baseUrl,
    host,
    links,
    findForm,
    spotsLeft,
    requireForm,
    shareMessage,
    usage,
    planOf,
    checkoutUrl: hosting.checkoutUrl,

    /** Whether a form shows "Made with Relay": only free accounts on a hosted Relay. */
    showBadge: async (form: StoredForm) => (await planOf(form.owner)) === "free",

    /** Move an account to a plan (operator only, from the command line, until payments set it). */
    async setPlan(emailOrId: string, plan: Plan) {
      const account = emailOrId.startsWith("acct_") ? await q.accountById(emailOrId) : await q.accountByEmail(emailOrId.trim());
      if (!account) throw new RelayError(404, "No account with that email or id.");
      await q.setAccountPlan(account.id, plan);
      return { account_id: account.id, plan };
    },
    hosted: Boolean(hosting.hosted),
    contactEmail: hosting.contactEmail,

    /** Create a free account. Returns its key once; only a hash is stored. */
    async createAccount(input: { name?: string; email?: string }) {
      const id = `acct_${randomId(16)}`;
      const key = newAccountKey();
      const name = input.name ? cleanText(input.name).slice(0, 80) || null : null;
      const email = input.email ? cleanText(input.email).slice(0, 254) || null : null;
      await q.insertAccount({ id, name, email, key_hash: hashKey(key), created_at: now() });
      return { id, key, name };
    },

    /** "Lost your key?": email the account a one-time link to get a new key. Says nothing about
        whether the address has an account; callers show the same page either way. */
    async startRecovery(email: string): Promise<void> {
      if (!hosting.mailer) {
        const contact = hosting.contactEmail ? ` Email ${hosting.contactEmail} for help.` : "";
        throw new RelayError(503, `Email isn't set up on this Relay, so it can't send a link.${contact}`);
      }
      const account = await q.accountByEmail(email.trim());
      if (!account) return;
      const at = now();
      const last = await q.latestRecovery(account.id);
      if (last && at - last.created_at < RECOVERY_RESEND_GAP) return; // one email a minute, at most
      const token = crypto.randomBytes(32).toString("base64url");
      await q.insertRecovery(hashKey(token), account.id, at + RECOVERY_TTL, at);
      const link = `${baseUrl}/recover/${token}`;
      await hosting.mailer.send({
        to: account.email,
        subject: "Your link to get a new Relay account key",
        text: [
          `Someone, hopefully you, asked for a new account key for Relay at ${host}.`,
          "",
          "Open this link within 30 minutes to get a new key:",
          link,
          "",
          "When you use it, your old key stops working and connected assistants need to sign in again with the new key. Your forms and leads stay as they are.",
          "",
          "Didn't ask for this? Ignore this email. Your current key keeps working.",
        ].join("\n"),
        ...(hosting.contactEmail && { replyTo: hosting.contactEmail }),
      });
    },

    /** Whether a recovery link still works (for showing the confirm button). */
    async recoveryValid(token: string): Promise<boolean> {
      const row = await q.recoveryByHash(hashKey(token));
      return Boolean(row && row.expires_at > now());
    },

    /** Use a recovery link: give the account a new key, which signs out every assistant that used the old one. */
    async finishRecovery(token: string): Promise<{ account_id: string; key: string } | null> {
      const row = await q.takeRecovery(hashKey(token));
      if (!row || row.expires_at <= now()) return null;
      const key = newAccountKey();
      await q.setAccountKey(row.account_id, hashKey(key));
      return { account_id: row.account_id, key };
    },

    /** True when an account already uses this email (case-insensitive). */
    emailTaken: async (email: string) => Boolean(await q.accountByEmail(email.trim())),

    /** The account an account key belongs to, or null. */
    async accountForKey(key: string) {
      if (!key.startsWith("rly_key_")) return null;
      return (await q.accountByKeyHash(hashKey(key))) ?? null;
    },

    /** Current key hash of an account, so OAuth tokens die when an account's key changes. */
    accountKeyHash: async (id: string) => (await q.accountById(id))?.key_hash ?? null,

    /** Name and email of an account, for the website. The operator has neither. */
    async accountInfo(owner: string): Promise<{ id: string; name: string | null; email: string | null }> {
      if (owner === OPERATOR) return { id: OPERATOR, name: null, email: null };
      const a = await q.accountById(owner);
      return { id: owner, name: a?.name ?? null, email: a?.email ?? null };
    },

    /** Website sign-ins (src/routes/web.ts). */
    sessionStore: { insert: q.insertSession, get: q.getSession, delete: q.deleteSession },

    /** Create the tables if needed. Queries do this lazily; call it to fail fast at startup. */
    ready: () => q.init(),
    /** OAuth storage for the MCP connector sign-in (src/oauth.ts). */
    oauthStore: {
      insertClient: q.insertOAuthClient,
      getClient: q.getOAuthClient,
      insertGrant: q.insertGrant,
      takeGrant: q.takeGrant,
      getGrant: q.getGrant,
      revokeGrant: q.revokeGrant,
    },

    async createForm(input: unknown, share: ShareOptions = {}, owner: string = OPERATOR) {
      const def = normalizeForm(input);
      if (def.settings.lead_form) await checkLeadFormAllowed(owner, null);
      const form: StoredForm = { id: randomId(14), ...def, status: "open", created_at: now(), owner };
      await q.insertForm({
        id: form.id,
        title: form.title,
        description: form.description,
        fields: JSON.stringify(form.fields),
        settings: Object.keys(form.settings).length ? JSON.stringify(form.settings) : null,
        owner_id: owner,
        created_at: form.created_at,
      });
      return {
        id: form.id,
        title: form.title,
        status: form.status,
        question_count: form.fields.length,
        links: creatorLinks(form, share.source),
        share_message: shareMessage(form, { ...share, source: sourceParam(form, share.source) ?? undefined }),
        usage: await usage(owner),
      };
    },

    async listForms(owner: string = OPERATOR) {
      return {
        usage: await usage(owner),
        forms: (await q.listForms(owner)).map((f) => ({
          id: f.id,
          title: f.title,
          status: f.blocked_at != null ? ("closed" as const) : effectiveStatus(f.status, f.settings, Number(f.response_count)),
          ...(f.blocked_at != null && { closed_reason: "removed" as const }),
          ...(f.settings && JSON.parse(f.settings).lead_form && { lead_form: true }),
          response_count: Number(f.response_count),
          new_responses: Number(f.new_count),
          created_at: iso(Number(f.created_at)),
        })),
      };
    },

    async getForm(id: string, share: ShareOptions = {}, owner: string = OPERATOR) {
      const form = await requireForm(id, owner);
      const s = await q.stats(id);
      return {
        id: form.id,
        title: form.title,
        description: form.description,
        status: form.status,
        ...(form.closed_reason && { closed_reason: form.closed_reason }),
        created_at: iso(form.created_at),
        response_count: Number(s.n),
        ...(form.settings.max_responses && { spots_left: Math.max(0, form.settings.max_responses - Number(s.n)) }),
        new_responses: await q.countAfter(id, await q.lastSeen(id)),
        fields: form.fields,
        settings: form.settings,
        links: creatorLinks(form, share.source),
        share_message: shareMessage(form, { ...share, source: sourceParam(form, share.source) ?? undefined }),
        usage: await usage(owner),
      };
    },

    /**
     * Read responses. By default newest first, a page at a time. With `onlyNew`, only responses
     * the creator has not been shown yet, oldest first. With `since` (a date or time), only responses
     * submitted from then on, newest first.
     *
     * The "seen" marker is shared by every assistant the creator uses, so it only moves when no
     * unseen response is skipped: `onlyNew` reads in order, and a newest-first page counts only when
     * it reaches back to what was already seen. `since` never moves it, so asking "what came in since
     * Monday?" in one assistant does not hide anything from another.
     */
    async getResponses(
      id: string,
      opts: { limit?: number; cursor?: string | null; onlyNew?: boolean; since?: string | null; status?: string | null } = {},
      owner: string = OPERATOR,
    ) {
      const form = await requireForm(id, owner);
      const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 20) || 20, 1), 50);
      if (opts.onlyNew && opts.since) throw new RelayError(400, "Use only_new or since, not both.");
      const since = opts.since ? parseSince(opts.since) : null;
      const lead = Boolean(form.settings.lead_form);
      const status = opts.status ? leadStatus(opts.status) : null;
      if (status && !lead) throw new RelayError(400, "Only lead forms have a status. Turn on lead_form with update_form first.");
      if (status && opts.onlyNew) throw new RelayError(400, "Use only_new or status, not both.");
      const shape = (r: ResponseRow) => ({
        id: r.id,
        submitted_at: iso(Number(r.submitted_at)),
        source: r.source ?? null,
        ...(lead && leadFields(r)),
        answers: JSON.parse(r.answers) as Answers,
      });

      if (opts.onlyNew) {
        const rows = await q.responsesAfter(id, await q.lastSeen(id), limit);
        if (rows.length) await q.markSeen(id, Number(rows[rows.length - 1]!.seq));
        const remaining = rows.length ? await q.countAfter(id, Number(rows[rows.length - 1]!.seq)) : 0;
        return {
          form_id: form.id,
          title: form.title,
          total: Number((await q.stats(id)).n),
          order: "oldest first (new responses only)",
          responses: rows.map(shape),
          remaining_new: remaining,
          next_cursor: null,
        };
      }

      let before = Number.MAX_SAFE_INTEGER;
      if (opts.cursor) {
        if (!/^\d{1,15}$/.test(opts.cursor)) throw new RelayError(400, "The cursor is not valid.");
        before = Number(opts.cursor);
      }
      const rows = await q.pageResponses(id, before, limit + 1, since ?? 0, status);
      const page = rows.slice(0, limit);
      const more = rows.length > limit;
      if (page.length && since === null && status === null) {
        // Count the page as seen only if it covers every unseen response below its newest one.
        const lastSeen = await q.lastSeen(id);
        if (!more || Number(page[page.length - 1]!.seq) <= lastSeen) await q.markSeen(id, Number(page[0]!.seq));
      }
      return {
        form_id: form.id,
        title: form.title,
        total: Number((await q.stats(id)).n),
        ...(since !== null && { since: iso(since), total_since: await q.countSince(id, since) }),
        ...(status && { status }),
        order: "newest first",
        responses: page.map(shape),
        next_cursor: more ? String(page[page.length - 1]!.seq) : null,
      };
    },

    async summarize(id: string, owner: string = OPERATOR) {
      const form = await requireForm(id, owner);
      const s = await q.stats(id);
      const all = (await q.allAnswers(id)).map((a) => JSON.parse(a) as Answers);

      const questions = form.fields.map((f) => {
        const values = all.map((a) => a[f.id]).filter((v) => v !== undefined);
        const base = { id: f.id, label: f.label, type: f.type, answered: values.length };

        if (isChoice(f.type)) {
          const counts: Record<string, number> = Object.fromEntries((f.options ?? []).map((o) => [o, 0]));
          for (const v of values) for (const o of Array.isArray(v) ? v : [String(v)]) if (o in counts) counts[o]!++;
          return { ...base, counts };
        }
        if (isNumeric(f.type)) {
          const nums = values.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
          const round = (n: number) => Math.round(n * 100) / 100;
          const stats = nums.length
            ? (() => {
                const mid = Math.floor(nums.length / 2);
                const median = nums.length % 2 ? nums[mid]! : (nums[mid - 1]! + nums[mid]!) / 2;
                return { min: nums[0]!, max: nums[nums.length - 1]!, mean: round(nums.reduce((a, b) => a + b, 0) / nums.length), median: round(median) };
              })()
            : { min: null, max: null, mean: null, median: null };
          if (f.type === "number") return { ...base, ...stats };
          // rating and scale: also how many picked each value.
          const { min, max } = RANGES[f.type];
          const counts: Record<string, number> = {};
          for (let k = min; k <= max; k++) counts[k] = nums.filter((n) => n === k).length;
          if (f.type === "rating" || !nums.length) return { ...base, ...stats, counts };
          // Net Promoter Score: % scoring 9–10 minus % scoring 0–6.
          const nps = Math.round(((nums.filter((n) => n >= 9).length - nums.filter((n) => n <= 6).length) / nums.length) * 100);
          return { ...base, ...stats, counts, nps };
        }
        if (f.type === "date") {
          const dates = values.map(String).sort();
          return { ...base, earliest: dates[0] ?? null, latest: dates[dates.length - 1] ?? null, samples: values.slice(0, 10).map(String) };
        }
        // Text and email: a handful of the most recent answers, trimmed.
        return { ...base, samples: values.slice(0, 10).map((v) => clip(String(v), 280)) };
      });

      return {
        form_id: form.id,
        title: form.title,
        status: form.status,
        total_responses: Number(s.n),
        first_response_at: iso(s.first == null ? null : Number(s.first)),
        last_response_at: iso(s.last == null ? null : Number(s.last)),
        // Which link each response came through. source null = the plain link, without ?src=.
        by_source: (await q.sourceCounts(id)).map((r) => ({
          source: r.source ?? null,
          responses: Number(r.n),
          ...(form.settings.lead_form && { won: Number(r.won ?? 0) }),
        })),
        ...(form.settings.lead_form && { by_status: await statusCounts(id) }),
        questions,
      };
    },

    /**
     * Replace a form's title, description and questions. Existing questions keep their ids, so their
     * answers stay attached. Once a form has answers, changes that would make them misleading are
     * refused: changing a question's type, or removing an option someone chose.
     */
    async updateForm(id: string, input: unknown, owner: string = OPERATOR) {
      const form = await requireForm(id, owner);
      const def = normalizeForm(input, { reservedIds: form.fields.map((f) => f.id) });
      if (def.settings.lead_form && !form.settings.lead_form) await checkLeadFormAllowed(owner, id);
      const answers = (await q.allAnswers(id)).map((a) => JSON.parse(a) as Answers);
      const before = new Map(form.fields.map((f) => [f.id, f]));
      const after = new Map(def.fields.map((f) => [f.id, f]));
      const answeredWith = (fieldId: string) => answers.filter((a) => a[fieldId] !== undefined);

      const problems: string[] = [];
      const changes: string[] = [];
      for (const f of def.fields) {
        const old = before.get(f.id);
        if (!old) {
          changes.push(`Added "${f.label}" (${f.id}).`);
          continue;
        }
        const answered = answeredWith(f.id);
        if (old.type !== f.type) {
          if (answered.length) {
            problems.push(`${f.id} ("${old.label}"): can't change the type from ${old.type} to ${f.type}, because ${answered.length} response${answered.length === 1 ? "" : "s"} answered it as ${old.type}. Add a new question instead.`);
          } else changes.push(`Changed the type of "${f.label}" (${f.id}) from ${old.type} to ${f.type}.`);
          continue;
        }
        if (isChoice(old.type)) {
          const kept = new Set((f.options ?? []).map((o) => o.toLowerCase()));
          for (const o of old.options ?? []) {
            if (kept.has(o.toLowerCase())) continue;
            const chose = answered.filter((a) => [a[f.id]].flat().map(String).some((v) => v.toLowerCase() === o.toLowerCase())).length;
            if (chose) problems.push(`${f.id} ("${old.label}"): can't remove the option "${o}", because ${chose} response${chose === 1 ? "" : "s"} chose it.`);
          }
        }
        const edits = [
          old.label !== f.label && "wording",
          old.required !== f.required && (f.required ? "now required" : "now optional"),
          isChoice(f.type) && (old.options ?? []).join(";") !== (f.options ?? []).join(";") && "options",
          (old.low_label !== f.low_label || old.high_label !== f.high_label) && "scale labels",
          JSON.stringify(old.show_if ?? null) !== JSON.stringify(f.show_if ?? null) && "condition",
        ].filter(Boolean);
        if (edits.length) changes.push(`Edited "${f.label}" (${f.id}): ${edits.join(", ")}.`);
      }
      for (const old of form.fields) {
        if (after.has(old.id)) continue;
        const n = answeredWith(old.id).length;
        changes.push(`Removed "${old.label}" (${old.id})${n ? `. Its ${n} past answer${n === 1 ? " is" : "s are"} kept in get_responses` : ""}.`);
      }
      if (def.title !== form.title) changes.push(`Renamed the form to "${def.title}".`);
      if ((def.description ?? "") !== (form.description ?? "")) changes.push("Changed the description.");
      changes.push(...settingsChanges(form.settings, def.settings));

      if (problems.length) throw new RelayError(409, "This change would make existing answers misleading, so nothing was saved.", problems);
      if (changes.length) {
        await q.updateForm({
          id,
          title: def.title,
          description: def.description,
          fields: JSON.stringify(def.fields),
          settings: Object.keys(def.settings).length ? JSON.stringify(def.settings) : null,
        });
      }
      const updated = (await findForm(id))!;
      return {
        id,
        title: updated.title,
        status: updated.status,
        question_count: updated.fields.length,
        changes: changes.length ? changes : ["Nothing changed."],
        fields: updated.fields,
        settings: updated.settings,
        links: creatorLinks(updated),
      };
    },

    /** Every response as CSV, oldest first. Without an owner (a signed download link), the signature is the permission. */
    async exportResponses(id: string, owner?: string) {
      const form = await requireForm(id, owner);
      const lead = Boolean(form.settings.lead_form);
      const rows = (await q.allResponses(id)).map((r) => ({
        id: r.id,
        submitted_at: iso(Number(r.submitted_at)),
        source: r.source ?? null,
        ...(lead && { status: r.status ?? "new", note: r.note }),
        answers: JSON.parse(r.answers) as Answers,
      }));
      return { filename: exportFilename(form.title), count: rows.length, csv: responsesCsv(form.fields, rows, { lead }) };
    },

    /**
     * Someone reports a form as abusive. Saved, then emailed to the operator (RELAY_CONTACT_EMAIL)
     * when email is set up. Reports never take a form down by themselves: the operator decides.
     */
    async reportForm(id: string, input: { reason?: unknown; details?: unknown; email?: unknown }) {
      const form = await findForm(id);
      if (!form) throw new RelayError(404, "Form not found.");
      const reason = typeof input.reason === "string" ? input.reason : "";
      if (!(REPORT_REASONS as readonly string[]).includes(reason)) throw new RelayError(400, "Choose what's wrong with this form.");
      const details = typeof input.details === "string" ? clip(cleanText(input.details, { multiline: true }), 1000) || null : null;
      const rawEmail = typeof input.email === "string" ? cleanText(input.email).toLowerCase() : "";
      if (rawEmail && (!EMAIL_RE.test(rawEmail) || rawEmail.length > 254)) throw new RelayError(400, "That email address doesn't look right. Leave it empty if you'd rather not give one.");
      const email = rawEmail || null;
      const reportId = randomId(16);
      await q.insertReport({ id: reportId, formId: id, reason, details, email, at: now() });
      if (hosting.mailer && hosting.contactEmail) {
        await hosting.mailer.send({
          to: hosting.contactEmail,
          subject: `Form reported: ${clip(form.title, 60)} (${reason})`,
          ...(email && { replyTo: email }),
          text: [
            `A form on ${host} was reported.`,
            "",
            `Form: ${form.title}`,
            `Link: ${baseUrl}/f/${form.id}`,
            `Reason: ${REPORT_REASON_LABELS[reason as ReportReason]}`,
            `Details: ${details ?? "(none)"}`,
            `Reporter: ${email ?? "(no email given)"}`,
            `Already taken down: ${form.closed_reason === "removed" ? "yes" : "no"}`,
            "",
            "Take it down:",
            `npm run moderate -- block ${form.id} "${reason}"`,
          ].join("\n"),
        });
      }
      return { ok: true as const, report_id: reportId };
    },

    /** Recent reports, newest first (operator only, from the command line). */
    async listReports(limit = 20) {
      return (await q.listReports(Math.min(Math.max(limit, 1), 200))).map((r) => ({
        id: r.id,
        form_id: r.form_id,
        form_title: r.form_title,
        form_exists: r.form_title !== null,
        taken_down: r.blocked_at != null,
        reason: r.reason,
        details: r.details,
        reporter_email: r.reporter_email,
        reported_at: iso(Number(r.created_at)),
      }));
    },

    /** Take a form down (operator only). Its pages say it was removed and it takes no responses. */
    async blockForm(id: string, reason: string) {
      const clean = clip(cleanText(reason || "Breaks the terms of use"), 200);
      if (!(await q.setBlocked(id, clean, now()))) throw new RelayError(404, "Form not found.");
      return { form_id: id, taken_down: true, reason: clean };
    },

    /** Put a form back after a takedown (operator only). */
    async unblockForm(id: string) {
      if (!(await q.setBlocked(id, null, now()))) throw new RelayError(404, "Form not found.");
      return { form_id: id, taken_down: false };
    },

    /**
     * Lead alerts by email. No arguments: where they stand. { email }: send a confirmation link to
     * that address (at most 3 a day); alerts start once it is clicked. { off: true }: stop them.
     */
    async emailAlerts(change: { email?: string | null; off?: boolean } = {}, owner: string = OPERATOR) {
      if (change.off) {
        await q.alertOff(owner, now());
        return alertStatus(owner, "Email alerts are off.");
      }
      if (change.email == null || change.email === "") return alertStatus(owner);
      if ((await planOf(owner)) === "free") throw needsPro("alerts");
      const mailer = hosting.mailer;
      if (!mailer) {
        throw new RelayError(
          503,
          "Email isn't set up on this Relay. Its operator needs to set RELAY_SMTP_URL and RELAY_EMAIL_FROM.",
        );
      }
      const email = cleanText(change.email).toLowerCase();
      if (!EMAIL_RE.test(email) || email.length > 254) throw new RelayError(400, "That doesn't look like an email address. Use one like name@example.com.");
      const current = await q.alertGet(owner);
      if (current?.email === email) return alertStatus(owner, `Alerts already go to ${email}.`);
      const day = Math.floor(now() / 86400);
      if (current && current.sends_day === day && current.sends_count >= 3) {
        throw new RelayError(429, "Three confirmation emails have been sent today. Try again tomorrow.");
      }
      const token = crypto.randomBytes(24).toString("base64url");
      await q.alertPending(owner, email, sha256(token), now() + 86400, day, now());
      const sent = await mailer.send({
        to: email,
        subject: "Confirm lead alerts from Relay",
        text: [
          "Someone asked Relay to email this address each time a new lead fills in one of their lead forms.",
          "",
          "To start the alerts, open this link and press the button:",
          `${baseUrl}/alerts/confirm?t=${token}`,
          "",
          "The link works for 24 hours. If you didn't ask for this, ignore this email and nothing will be sent.",
        ].join("\n"),
      });
      if (!sent) throw new RelayError(503, "The confirmation email couldn't be sent. Try again in a few minutes.");
      return alertStatus(owner, `Sent a confirmation link to ${email}. Alerts start once it's opened (within 24 hours).`);
    },

    /** The confirmation link was opened and its button pressed. Returns the address, or null if the link is no good. */
    async confirmAlerts(token: string): Promise<string | null> {
      const row = token ? await q.alertByConfirmHash(sha256(token)) : undefined;
      if (!row || !row.pending_email || Number(row.confirm_expires) < now()) return null;
      await q.alertConfirm(row.owner_id, crypto.randomBytes(24).toString("base64url"), now());
      return row.pending_email;
    },

    /** The turn-off link in an alert. Returns the address that stops getting alerts, or null. */
    async alertsOffByLink(token: string): Promise<string | null> {
      const row = token ? await q.alertByOffToken(token) : undefined;
      if (!row) return null;
      await q.alertOff(row.owner_id, now());
      return row.email;
    },

    /** Email the creator about a new lead on a lead form, if they turned alerts on. Never throws. */
    async sendLeadAlert(form: StoredForm, lead: { source: string | null; answers: Answers }): Promise<void> {
      if (!form.settings.lead_form || !hosting.mailer) return;
      try {
        // Alerts are a Pro feature; an account that moved back to free stops getting them.
        if ((await planOf(form.owner)) === "free") return;
        const row = await q.alertGet(form.owner);
        if (!row?.email || !row.off_token) return;
        const who = whoIs(form.fields, lead.answers);
        const emailField = form.fields.find((f) => f.type === "email" && typeof lead.answers[f.id] === "string");
        const replyTo = emailField ? (lead.answers[emailField.id] as string) : undefined;
        const lines = form.fields
          .filter((f) => lead.answers[f.id] !== undefined)
          .map((f) => {
            const v = lead.answers[f.id]!;
            return `${f.label}\n${Array.isArray(v) ? v.join(", ") : String(v)}\n`;
          });
        await hosting.mailer.send({
          to: row.email,
          subject: `New lead${who ? `: ${clip(who, 60)}` : ""} (${clip(form.title, 60)})`,
          replyTo,
          unsubscribeUrl: `${baseUrl}/alerts/off?t=${row.off_token}`,
          text: [
            `New lead on "${form.title}"${lead.source ? ` via ${lead.source}` : ""}.`,
            "",
            ...lines,
            replyTo ? "Reply to this email to answer them directly." : "They didn't leave an email address.",
            'When you have, tell your assistant "mark them as replied". Ask "who should I reply to today?" to see everyone waiting.',
            "",
            `Stop these alerts: ${baseUrl}/alerts/off?t=${row.off_token}`,
          ].join("\n"),
        });
      } catch (err) {
        console.warn(`lead alert: skipped (${(err as Error).message})`);
      }
    },

    /**
     * "Who should I reply to today?" across the creator's lead forms (or one of them):
     * leads nobody has replied to, longest waiting first; leads replied to `followUpAfterDays`
     * or more days ago that are still open; and leads and wins per source over the last `days`.
     * Read-only: nothing is marked seen.
     */
    async followUps(opts: { formId?: string | null; followUpAfterDays?: number; days?: number; limit?: number } = {}, owner: string = OPERATOR) {
      const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 10) || 10, 1), 50);
      const after = Math.min(Math.max(Math.trunc(opts.followUpAfterDays ?? 3), 1), 60);
      const days = Math.min(Math.max(Math.trunc(opts.days ?? 30) || 30, 1), 365);
      let forms: StoredForm[];
      if (opts.formId) {
        const form = await requireForm(opts.formId, owner);
        if (!form.settings.lead_form) throw new RelayError(409, "This form isn't a lead form. Turn on lead_form with update_form first.");
        forms = [form];
      } else {
        forms = [];
        for (const f of await q.listForms(owner)) {
          if (f.settings && JSON.parse(f.settings).lead_form) forms.push(await requireForm(f.id, owner));
        }
      }
      const t = now();
      if (!forms.length) {
        return { lead_forms: [], needs_reply: [], needs_reply_total: 0, follow_up: [], follow_up_total: 0, by_source: [], period_days: days, follow_up_after_days: after };
      }
      const byId = new Map(forms.map((f) => [f.id, f]));
      const ids = forms.map((f) => f.id);
      const daysAgo = (at: number) => Math.max(0, Math.floor((t - at) / 86400));
      const lead = (r: ResponseRow & { form_id: string }) => {
        const form = byId.get(r.form_id)!;
        const answers = JSON.parse(r.answers) as Answers;
        return {
          form_id: form.id,
          ...(forms.length > 1 && { form_title: form.title }),
          response_id: r.id,
          who: whoIs(form.fields, answers),
          got_in_touch_at: iso(Number(r.submitted_at)),
          waiting_days: daysAgo(Number(r.submitted_at)),
          source: r.source ?? null,
          ...(r.status === "replied" && { replied_at: iso(Number(r.status_at)), days_since_reply: daysAgo(Number(r.status_at)) }),
          note: r.note ?? null,
          answers: Object.fromEntries(
            form.fields.filter((f) => answers[f.id] !== undefined).map((f) => {
              const v = answers[f.id]!;
              return [f.label, Array.isArray(v) ? v.join(", ") : typeof v === "string" ? clip(v, 300) : v];
            }),
          ),
        };
      };
      const fresh = await q.needsReply(ids, limit);
      const stale = await q.awaitingFollowUp(ids, t - after * 86400, limit);
      return {
        lead_forms: forms.map((f) => ({ id: f.id, title: f.title })),
        needs_reply: fresh.rows.map(lead),
        needs_reply_total: fresh.total,
        follow_up: stale.rows.map(lead),
        follow_up_total: stale.total,
        follow_up_after_days: after,
        period_days: days,
        by_source: (await q.sourceOutcomes(ids, t - days * 86400)).map((r) => ({
          source: r.source ?? null,
          leads: Number(r.n),
          won: Number(r.won ?? 0),
          lost: Number(r.lost ?? 0),
        })),
      };
    },

    /**
     * Add a lead the creator heard about elsewhere (a DM, a call, a referral) to a lead form.
     * Required questions may be left out; whatever is given is checked like a normal answer.
     * It is saved with a source (default "added-in-chat"), never sent to the webhook, and
     * doesn't show up as an unseen response, since the creator already knows about it.
     */
    async addLead(
      id: string,
      input: { answers: RawAnswers; source?: string | null; status?: string | null; note?: string | null; received_at?: string | null },
      owner: string = OPERATOR,
    ) {
      const form = await requireForm(id, owner);
      if (!form.settings.lead_form) {
        throw new RelayError(409, "This form isn't a lead form. Turn on lead_form with update_form first, or add the lead to a lead form.");
      }
      if ((await planOf(owner)) === "free") throw needsPro("addLead");
      const result = validateAnswers(form.fields.map((f) => ({ ...f, required: false })), input.answers);
      if (!result.ok) throw new RelayError(422, "Some details don't fit the form's questions.", Object.entries(result.errors).map(([k, v]) => `${k}: ${v}`));
      if (!Object.keys(result.answers).length) throw new RelayError(400, "Give at least one detail about the lead, such as their name.");
      const status = input.status ? leadStatus(input.status) : "new";
      const note = input.note ? clip(cleanText(input.note, { multiline: true }), LIMITS.maxNote) || null : null;
      let at = now();
      if (input.received_at) {
        try {
          at = parseSince(input.received_at);
        } catch {
          throw new RelayError(400, "received_at must be a date like 2026-12-14 or a time with a timezone like 2026-12-14T09:30:00Z.");
        }
        if (at > now() + 60) throw new RelayError(400, "received_at can't be in the future.");
      }
      const source = (input.source === undefined || input.source === null ? "added-in-chat" : normalizeSource(input.source)) ?? "added-in-chat";

      // If everything so far has been seen, this lead is seen too (the creator is the one adding it).
      const newestBefore = Number((await q.pageResponses(id, Number.MAX_SAFE_INTEGER, 1))[0]?.seq ?? 0);
      const allSeen = (await q.lastSeen(id)) >= newestBefore;

      const responseId = randomId(16);
      await q.insertResponse(responseId, id, JSON.stringify(result.answers), at, source);
      if (status !== "new" || note) await q.setLead(id, responseId, { ...(status !== "new" && { status }), ...(note && { note }) }, now());
      const row = (await q.getResponse(id, responseId))!;
      if (allSeen) await q.markSeen(id, Number(row.seq));
      const missing = form.fields.filter((f) => f.required && !(f.id in result.answers)).map((f) => f.label);
      return {
        form_id: form.id,
        response: { id: responseId, submitted_at: iso(at), source, ...leadFields(row), answers: result.answers },
        missing_required: missing,
        by_status: await statusCounts(id),
      };
    },

    /**
     * Set where a lead stands (new, replied, won or lost) and/or its note, on a lead form.
     * An empty note clears it. Leaving status out keeps it, and so does leaving the note out.
     */
    async updateLead(id: string, responseId: string, change: { status?: string | null; note?: string | null }, owner: string = OPERATOR) {
      const form = await requireForm(id, owner);
      if (!form.settings.lead_form) {
        throw new RelayError(409, "This form isn't a lead form, so its responses have no status. Turn on lead_form with update_form first.");
      }
      const status = change.status != null && change.status !== "" ? leadStatus(change.status) : undefined;
      const note = change.note == null ? undefined : clip(cleanText(change.note, { multiline: true }), LIMITS.maxNote) || null;
      if (status === undefined && note === undefined) throw new RelayError(400, "Send a status (new, replied, won or lost), a note, or both.");
      const before = await q.getResponse(id, responseId);
      if (!before) throw new RelayError(404, "No response with that id on this form. Use the id from get_responses.");
      await q.setLead(id, responseId, { ...(status !== undefined && { status: status === "new" ? null : status }), ...(note !== undefined && { note }) }, now());
      const after = (await q.getResponse(id, responseId))!;
      return {
        form_id: form.id,
        response_id: responseId,
        previous_status: (before.status ?? "new") as LeadStatus,
        ...leadFields(after),
        by_status: await statusCounts(id),
      };
    },

    async closeForm(id: string, owner: string = OPERATOR) {
      const form = await requireForm(id, owner);
      await q.closeForm(id);
      return {
        id,
        title: form.title,
        status: "closed" as const,
        was_already_closed: form.status === "closed",
        final_response_count: Number((await q.stats(id)).n),
      };
    },

    /** Permanently removes a form and its responses. Not exposed as an MCP tool. */
    async deleteForm(id: string, owner?: string) {
      await requireForm(id, owner);
      const r = await q.deleteForm(id);
      return { id, deleted: true, responses_deleted: r.responses };
    },

    validate(form: StoredForm, raw: RawAnswers) {
      return validateAnswers(form.fields, raw);
    },

    /** Save a response. `source` is the ?src= label of the link it came through, if any. */
    async submit(id: string, raw: RawAnswers, rawSource?: unknown) {
      const form = await requireForm(id);
      if (form.status === "closed") throw new RelayError(410, "This form is closed.");
      const result = validateAnswers(form.fields, raw);
      if (!result.ok) return result;
      const responseId = randomId(16);
      const submittedAt = now();
      const source = sourceParam(form, rawSource);
      const saved = await q.insertResponse(responseId, id, JSON.stringify(result.answers), submittedAt, source, form.settings.max_responses ?? null);
      if (!saved) throw new RelayError(410, "All spots are taken.");
      return { ok: true as const, response_id: responseId, form, answers: result.answers, submitted_at: iso(submittedAt)!, source };
    },
  };
}

export type Relay = ReturnType<typeof createRelay>;
