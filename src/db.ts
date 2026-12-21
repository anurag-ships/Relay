import fs from "node:fs";
import path from "node:path";
import { createClient, type Client, type InArgs } from "@libsql/client";

/* SQLite via libSQL. The same code talks to:
   - Turso in production (libsql://… with an auth token) — works on Vercel, which has no lasting disk
   - a local file in development (file:./data/relay.db)
   - memory in tests (:memory:)                                               */

export type DB = Client;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS forms (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    description TEXT,
    fields      TEXT NOT NULL,              -- JSON array of field objects
    settings    TEXT,                       -- JSON object: thank_you, closes_at, max_responses
    owner_id    TEXT,                       -- account that owns the form; null means the operator ("owner")
    status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    created_at  INTEGER NOT NULL,           -- unix seconds
    blocked_at  INTEGER,                    -- set by the operator to take a form down for abuse; only they can undo it
    blocked_reason TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS responses (
    id           TEXT PRIMARY KEY,
    form_id      TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    answers      TEXT NOT NULL,             -- JSON object keyed by field id
    submitted_at INTEGER NOT NULL,          -- unix seconds
    source       TEXT,                      -- label of the link it came through (?src=), or null
    status       TEXT,                      -- lead forms: replied, won or lost; null means new
    status_at    INTEGER,                   -- unix seconds of the last status change
    note         TEXT                       -- lead forms: the creator's short note
  )`,
  `CREATE INDEX IF NOT EXISTS responses_by_form ON responses (form_id)`,
  // The newest response (by rowid) the creator has been shown, per form. Powers "new since last check".
  // Accounts on a hosted Relay. The operator (RELAY_OWNER_KEY) is the implicit account "owner".
  `CREATE TABLE IF NOT EXISTS accounts (
    id         TEXT PRIMARY KEY,
    name       TEXT,
    email      TEXT,
    key_hash   TEXT NOT NULL UNIQUE,        -- sha256 of the account key; the key itself is shown once
    plan       TEXT NOT NULL DEFAULT 'free',
    created_at INTEGER NOT NULL
  )`,
  // OAuth for MCP connectors: registered apps, and their codes and tokens (stored as SHA-256 hashes only).
  `CREATE TABLE IF NOT EXISTS oauth_clients (
    id            TEXT PRIMARY KEY,
    name          TEXT,
    redirect_uris TEXT NOT NULL,            -- JSON array
    secret_hash   TEXT,                     -- null for public clients (PKCE only)
    created_at    INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS oauth_grants (
    hash       TEXT PRIMARY KEY,           -- sha256 of the code or token
    kind       TEXT NOT NULL CHECK (kind IN ('code', 'access', 'refresh')),
    client_id  TEXT NOT NULL,
    data       TEXT NOT NULL,              -- JSON: redirect_uri + PKCE challenge for codes; owner-key fingerprint for tokens
    expires_at INTEGER NOT NULL            -- unix seconds
  )`,
  `CREATE TABLE IF NOT EXISTS form_reads (
    form_id  TEXT PRIMARY KEY REFERENCES forms(id) ON DELETE CASCADE,
    last_seq INTEGER NOT NULL
  )`,
  // Reports from people who think a form is abusive (phishing, spam, scams). Kept after a form is
  // deleted, as a record. No network address is stored.
  `CREATE TABLE IF NOT EXISTS form_reports (
    id             TEXT PRIMARY KEY,
    form_id        TEXT NOT NULL,
    reason         TEXT NOT NULL,
    details        TEXT,
    reporter_email TEXT,
    created_at     INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS form_reports_by_form ON form_reports (form_id, created_at)`,
  // "Lost your key?" links (hosted Relay). Only a hash of the link's token is stored; one live
  // link per account, used once.
  `CREATE TABLE IF NOT EXISTS account_recovery (
    token_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  // Lead alerts: one confirmed address per account. A new address waits in pending_email until
  // its owner clicks the confirmation link, so alerts never go to an address nobody confirmed.
  `CREATE TABLE IF NOT EXISTS alert_emails (
    owner_id        TEXT PRIMARY KEY,           -- account id, or 'owner' for the operator
    email           TEXT,                       -- confirmed address alerts go to; null until confirmed
    pending_email   TEXT,                       -- address waiting for confirmation
    confirm_hash    TEXT UNIQUE,                -- sha256 of the confirmation token
    confirm_expires INTEGER,
    off_token       TEXT UNIQUE,                -- in every alert's turn-off link; only turns alerts off
    sends_day       INTEGER NOT NULL DEFAULT 0, -- UTC day number of the confirmation emails counted below
    sends_count     INTEGER NOT NULL DEFAULT 0,
    updated_at      INTEGER NOT NULL
  )`,
  // Signed-in browsers on the website (/app). Only a hash of the cookie is stored. `kf` is the
  // fingerprint of the account key at sign-in, so a replaced key signs every browser out.
  `CREATE TABLE IF NOT EXISTS web_sessions (
    hash       TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    kf         TEXT NOT NULL,
    csrf       TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS web_sessions_by_account ON web_sessions (account_id)`,
];

export interface AlertRow {
  owner_id: string;
  email: string | null;
  pending_email: string | null;
  confirm_hash: string | null;
  confirm_expires: number | null;
  off_token: string | null;
  sends_day: number;
  sends_count: number;
}

export function openDb(url: string, authToken?: string): DB {
  if (url.startsWith("file:")) {
    const file = url.slice("file:".length);
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  }
  return createClient({ url, authToken: authToken || undefined });
}

export interface FormRow {
  id: string;
  title: string;
  description: string | null;
  fields: string;
  settings: string | null;
  owner_id: string | null;
  status: "open" | "closed";
  created_at: number;
  blocked_at: number | null;
  blocked_reason: string | null;
}

export interface ReportRow {
  id: string;
  form_id: string;
  reason: string;
  details: string | null;
  reporter_email: string | null;
  created_at: number;
  form_title: string | null;
  blocked_at: number | null;
}

export interface FormListRow {
  id: string;
  title: string;
  status: "open" | "closed";
  settings: string | null;
  created_at: number;
  blocked_at: number | null;
  response_count: number;
  new_count: number;
}

export interface ResponseRow {
  seq: number;
  id: string;
  answers: string;
  submitted_at: number;
  source: string | null;
  status: string | null;
  status_at: number | null;
  note: string | null;
}

export function makeQueries(db: DB) {
  // Create the tables once, lazily, before the first query on this client.
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= (async () => {
      await db.batch(SCHEMA, "write");
      // Columns added after the first release. CREATE TABLE IF NOT EXISTS leaves old tables as they
      // were, so add what is missing. Two cold starts may race; "duplicate column" means it is done.
      const cols = (await db.execute("PRAGMA table_info(forms)")).rows.map((r) => String(r.name));
      if (!cols.includes("owner_id")) {
        await db.execute("ALTER TABLE forms ADD COLUMN owner_id TEXT").catch((e: Error) => {
          if (!/duplicate column/i.test(e.message)) throw e;
        });
      }
      for (const [col, type] of [["blocked_at", "INTEGER"], ["blocked_reason", "TEXT"]] as const) {
        if (cols.includes(col)) continue;
        await db.execute(`ALTER TABLE forms ADD COLUMN ${col} ${type}`).catch((e: Error) => {
          if (!/duplicate column/i.test(e.message)) throw e;
        });
      }
      if (!cols.includes("settings")) {
        await db.execute("ALTER TABLE forms ADD COLUMN settings TEXT").catch((e: Error) => {
          if (!/duplicate column/i.test(e.message)) throw e;
        });
      }
      const responseCols = (await db.execute("PRAGMA table_info(responses)")).rows.map((r) => String(r.name));
      for (const [col, type] of [["source", "TEXT"], ["status", "TEXT"], ["status_at", "INTEGER"], ["note", "TEXT"]] as const) {
        if (responseCols.includes(col)) continue;
        await db.execute(`ALTER TABLE responses ADD COLUMN ${col} ${type}`).catch((e: Error) => {
          if (!/duplicate column/i.test(e.message)) throw e;
        });
      }
    })());

  async function all<T>(sql: string, args: InArgs = []): Promise<T[]> {
    await init();
    return (await db.execute({ sql, args })).rows as unknown as T[];
  }
  async function one<T>(sql: string, args: InArgs = []): Promise<T | undefined> {
    return (await all<T>(sql, args))[0];
  }
  async function run(sql: string, args: InArgs = []): Promise<number> {
    await init();
    return (await db.execute({ sql, args })).rowsAffected;
  }

  return {
    init,

    insertForm: (row: Omit<FormRow, "status" | "blocked_at" | "blocked_reason">) =>
      run(`INSERT INTO forms (id, title, description, fields, settings, owner_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`, [
        row.id,
        row.title,
        row.description,
        row.fields,
        row.settings,
        row.owner_id,
        row.created_at,
      ]),

    getForm: (id: string) =>
      one<FormRow>(`SELECT id, title, description, fields, settings, owner_id, status, created_at, blocked_at, blocked_reason FROM forms WHERE id = ?`, [id]),

    insertReport: (r: { id: string; formId: string; reason: string; details: string | null; email: string | null; at: number }) =>
      run(`INSERT INTO form_reports (id, form_id, reason, details, reporter_email, created_at) VALUES (?, ?, ?, ?, ?, ?)`, [
        r.id,
        r.formId,
        r.reason,
        r.details,
        r.email,
        r.at,
      ]),

    /** Newest reports first, with the form's title and whether it is already taken down. */
    listReports: (limit: number) =>
      all<ReportRow>(
        `SELECT r.id, r.form_id, r.reason, r.details, r.reporter_email, r.created_at, f.title AS form_title, f.blocked_at
           FROM form_reports r LEFT JOIN forms f ON f.id = r.form_id
          ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`,
        [limit],
      ),

    /** Take a form down (reason set) or put it back (null). Returns rows changed. */
    setBlocked: (id: string, reason: string | null, at: number) =>
      run(`UPDATE forms SET blocked_at = ?, blocked_reason = ? WHERE id = ?`, [reason === null ? null : at, reason, id]),

    listForms: (owner: string) =>
      all<FormListRow>(
        `SELECT f.id, f.title, f.status, f.settings, f.created_at, f.blocked_at,
                (SELECT COUNT(*) FROM responses r WHERE r.form_id = f.id) AS response_count,
                (SELECT COUNT(*) FROM responses r WHERE r.form_id = f.id
                    AND r.rowid > COALESCE((SELECT last_seq FROM form_reads WHERE form_id = f.id), 0)) AS new_count
           FROM forms f
          WHERE COALESCE(f.owner_id, 'owner') = ?
          ORDER BY f.created_at DESC, f.rowid DESC`,
        [owner],
      ),

    /** Responses an account's forms received since a moment (unix seconds), for the monthly limit. */
    responsesSince: async (owner: string, since: number) =>
      Number(
        (
          await one<{ n: number }>(
            `SELECT COUNT(*) AS n FROM responses r JOIN forms f ON f.id = r.form_id
              WHERE COALESCE(f.owner_id, 'owner') = ? AND r.submitted_at >= ?`,
            [owner, since],
          )
        )?.n ?? 0,
      ),

    insertAccount: (row: { id: string; name: string | null; email: string | null; key_hash: string; created_at: number }) =>
      run(`INSERT INTO accounts (id, name, email, key_hash, plan, created_at) VALUES (?, ?, ?, ?, 'free', ?)`, [
        row.id,
        row.name,
        row.email,
        row.key_hash,
        row.created_at,
      ]),

    accountByKeyHash: (hash: string) =>
      one<{ id: string; name: string | null; email: string | null; plan: string }>(`SELECT id, name, email, plan FROM accounts WHERE key_hash = ?`, [hash]),

    setAccountPlan: (id: string, plan: string) => run(`UPDATE accounts SET plan = ? WHERE id = ?`, [plan, id]),

    accountByEmail: (email: string) =>
      one<{ id: string; email: string }>(`SELECT id, email FROM accounts WHERE lower(email) = lower(?)`, [email]),

    setAccountKey: (id: string, keyHash: string) => run(`UPDATE accounts SET key_hash = ? WHERE id = ?`, [keyHash, id]),

    /** A new recovery link for an account. Older links for it stop working. */
    insertRecovery: async (tokenHash: string, accountId: string, expiresAt: number, at: number) => {
      await run(`DELETE FROM account_recovery WHERE account_id = ? OR expires_at < ?`, [accountId, at]);
      await run(`INSERT INTO account_recovery (token_hash, account_id, expires_at, created_at) VALUES (?, ?, ?, ?)`, [tokenHash, accountId, expiresAt, at]);
    },
    recoveryByHash: (tokenHash: string) =>
      one<{ account_id: string; expires_at: number; created_at: number }>(`SELECT account_id, expires_at, created_at FROM account_recovery WHERE token_hash = ?`, [tokenHash]),
    latestRecovery: (accountId: string) =>
      one<{ created_at: number }>(`SELECT created_at FROM account_recovery WHERE account_id = ? ORDER BY created_at DESC LIMIT 1`, [accountId]),
    /** Use a recovery link up: deletes it and returns what it was for, or nothing if it was already used. */
    takeRecovery: (tokenHash: string) =>
      one<{ account_id: string; expires_at: number }>(`DELETE FROM account_recovery WHERE token_hash = ? RETURNING account_id, expires_at`, [tokenHash]),

    /** A new website session. Expired sessions are cleared out at the same time. */
    insertSession: async (s: { hash: string; accountId: string; kf: string; csrf: string; expiresAt: number; at: number }) => {
      await run(`DELETE FROM web_sessions WHERE expires_at < ?`, [s.at]);
      await run(`INSERT INTO web_sessions (hash, account_id, kf, csrf, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)`, [
        s.hash,
        s.accountId,
        s.kf,
        s.csrf,
        s.expiresAt,
        s.at,
      ]);
    },
    getSession: (hash: string) =>
      one<{ account_id: string; kf: string; csrf: string; expires_at: number }>(`SELECT account_id, kf, csrf, expires_at FROM web_sessions WHERE hash = ?`, [hash]),
    deleteSession: (hash: string) => run(`DELETE FROM web_sessions WHERE hash = ?`, [hash]),

    accountById: (id: string) =>
      one<{ id: string; name: string | null; email: string | null; plan: string; key_hash: string }>(`SELECT id, name, email, plan, key_hash FROM accounts WHERE id = ?`, [id]),

    stats: async (formId: string) =>
      (await one<{ n: number; first: number | null; last: number | null }>(
        `SELECT COUNT(*) AS n, MIN(submitted_at) AS first, MAX(submitted_at) AS last FROM responses WHERE form_id = ?`,
        [formId],
      ))!,

    /**
     * Save a response. With `maxResponses`, the count check and the insert are one statement, so two
     * people pressing Submit at the same moment can't both take the last spot. Returns rows saved (0 = full).
     */
    insertResponse: (id: string, formId: string, answers: string, at: number, source: string | null = null, maxResponses: number | null = null) =>
      maxResponses
        ? run(
            `INSERT INTO responses (id, form_id, answers, submitted_at, source)
             SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM responses WHERE form_id = ?) < ?`,
            [id, formId, answers, at, source, formId, maxResponses],
          )
        : run(`INSERT INTO responses (id, form_id, answers, submitted_at, source) VALUES (?, ?, ?, ?, ?)`, [id, formId, answers, at, source]),

    /** Responses (and won leads) per source label, most first. A null source means the plain link. */
    sourceCounts: (formId: string) =>
      all<{ source: string | null; n: number; won: number }>(
        `SELECT source, COUNT(*) AS n, SUM(CASE WHEN status = 'won' THEN 1 ELSE 0 END) AS won
           FROM responses WHERE form_id = ? GROUP BY source ORDER BY n DESC, source`,
        [formId],
      ),

    /** Lead forms only (step 5): leads nobody has replied to yet, longest waiting first. */
    needsReply: async (formIds: string[], limit: number) => {
      const ids = formIds.map(() => "?").join(", ");
      const rows = await all<ResponseRow & { form_id: string }>(
        `SELECT rowid AS seq, id, form_id, answers, submitted_at, source, status, status_at, note FROM responses
          WHERE form_id IN (${ids}) AND status IS NULL ORDER BY submitted_at ASC, rowid ASC LIMIT ?`,
        [...formIds, limit],
      );
      const total = await one<{ n: number }>(`SELECT COUNT(*) AS n FROM responses WHERE form_id IN (${ids}) AND status IS NULL`, formIds);
      return { rows, total: Number(total?.n ?? 0) };
    },

    /** Leads marked replied at or before a moment (unix seconds) and still open, longest silent first. */
    awaitingFollowUp: async (formIds: string[], repliedBefore: number, limit: number) => {
      const ids = formIds.map(() => "?").join(", ");
      const where = `form_id IN (${ids}) AND status = 'replied' AND status_at <= ?`;
      const rows = await all<ResponseRow & { form_id: string }>(
        `SELECT rowid AS seq, id, form_id, answers, submitted_at, source, status, status_at, note FROM responses
          WHERE ${where} ORDER BY status_at ASC, rowid ASC LIMIT ?`,
        [...formIds, repliedBefore, limit],
      );
      const total = await one<{ n: number }>(`SELECT COUNT(*) AS n FROM responses WHERE ${where}`, [...formIds, repliedBefore]);
      return { rows, total: Number(total?.n ?? 0) };
    },

    /** Leads, wins and losses per source across forms, for leads that got in touch since a moment. */
    sourceOutcomes: (formIds: string[], since: number) =>
      all<{ source: string | null; n: number; won: number; lost: number }>(
        `SELECT source, COUNT(*) AS n,
                SUM(CASE WHEN status = 'won' THEN 1 ELSE 0 END) AS won,
                SUM(CASE WHEN status = 'lost' THEN 1 ELSE 0 END) AS lost
           FROM responses WHERE form_id IN (${formIds.map(() => "?").join(", ")}) AND submitted_at >= ?
          GROUP BY source ORDER BY won DESC, n DESC, source`,
        [...formIds, since],
      ),

    alertGet: (owner: string) => one<AlertRow>(`SELECT * FROM alert_emails WHERE owner_id = ?`, [owner]),

    /** Start confirming a new address; the confirmed one (if any) keeps getting alerts meanwhile. */
    alertPending: (owner: string, email: string, confirmHash: string, expires: number, day: number, at: number) =>
      run(
        `INSERT INTO alert_emails (owner_id, pending_email, confirm_hash, confirm_expires, sends_day, sends_count, updated_at)
              VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(owner_id) DO UPDATE SET pending_email = excluded.pending_email, confirm_hash = excluded.confirm_hash,
              confirm_expires = excluded.confirm_expires,
              sends_count = CASE WHEN sends_day = excluded.sends_day THEN sends_count + 1 ELSE 1 END,
              sends_day = excluded.sends_day, updated_at = excluded.updated_at`,
        [owner, email, confirmHash, expires, day, at],
      ),

    alertByConfirmHash: (hash: string) => one<AlertRow>(`SELECT * FROM alert_emails WHERE confirm_hash = ?`, [hash]),

    alertConfirm: (owner: string, offToken: string, at: number) =>
      run(
        `UPDATE alert_emails SET email = pending_email, pending_email = NULL, confirm_hash = NULL, confirm_expires = NULL,
                off_token = ?, updated_at = ? WHERE owner_id = ? AND pending_email IS NOT NULL`,
        [offToken, at, owner],
      ),

    alertByOffToken: (token: string) => one<AlertRow>(`SELECT * FROM alert_emails WHERE off_token = ?`, [token]),

    /** Turn alerts off and forget the addresses; the daily confirmation count stays. */
    alertOff: (owner: string, at: number) =>
      run(
        `UPDATE alert_emails SET email = NULL, pending_email = NULL, confirm_hash = NULL, confirm_expires = NULL, off_token = NULL,
                updated_at = ? WHERE owner_id = ?`,
        [at, owner],
      ),

    /** Leads per status; a null status counts as new. */
    statusCounts: (formId: string) =>
      all<{ status: string; n: number }>(
        `SELECT COALESCE(status, 'new') AS status, COUNT(*) AS n FROM responses WHERE form_id = ? GROUP BY COALESCE(status, 'new')`,
        [formId],
      ),

    /** Set a lead's status (null = new) and, when given, its note (null clears it). Returns rows changed. */
    setLead: (formId: string, responseId: string, change: { status?: string | null; note?: string | null }, at: number) => {
      const sets: string[] = [];
      const args: (string | number | null)[] = [];
      if (change.status !== undefined) sets.push("status = ?", "status_at = ?"), args.push(change.status, at);
      if (change.note !== undefined) sets.push("note = ?"), args.push(change.note);
      return run(`UPDATE responses SET ${sets.join(", ")} WHERE id = ? AND form_id = ?`, [...args, responseId, formId]);
    },

    getResponse: (formId: string, responseId: string) =>
      one<ResponseRow>(`SELECT rowid AS seq, id, answers, submitted_at, source, status, status_at, note FROM responses WHERE id = ? AND form_id = ?`, [responseId, formId]),

    // Newest first. The cursor is the rowid of the last item on the previous page.
    // `since` (unix seconds) keeps only responses submitted at or after that moment.
    // `status` keeps only leads with that status ("new" includes those never set).
    pageResponses: (formId: string, before: number, limit: number, since = 0, status: string | null = null) =>
      all<ResponseRow>(
        `SELECT rowid AS seq, id, answers, submitted_at, source, status, status_at, note FROM responses
          WHERE form_id = ? AND rowid < ? AND submitted_at >= ? AND (? IS NULL OR COALESCE(status, 'new') = ?)
          ORDER BY rowid DESC LIMIT ?`,
        [formId, before, since, status, status, limit],
      ),

    countSince: async (formId: string, since: number) =>
      Number((await one<{ n: number }>(`SELECT COUNT(*) AS n FROM responses WHERE form_id = ? AND submitted_at >= ?`, [formId, since]))?.n ?? 0),

    // Oldest first, for exports.
    allResponses: (formId: string) =>
      all<ResponseRow>(`SELECT rowid AS seq, id, answers, submitted_at, source, status, status_at, note FROM responses WHERE form_id = ? ORDER BY rowid ASC`, [formId]),

    allAnswers: async (formId: string) =>
      (await all<{ answers: string }>(`SELECT answers FROM responses WHERE form_id = ? ORDER BY rowid DESC`, [formId])).map(
        (r) => r.answers,
      ),

    updateForm: (row: Pick<FormRow, "id" | "title" | "description" | "fields" | "settings">) =>
      run(`UPDATE forms SET title = ?, description = ?, fields = ?, settings = ? WHERE id = ?`, [
        row.title,
        row.description,
        row.fields,
        row.settings,
        row.id,
      ]),

    lastSeen: async (formId: string) =>
      Number((await one<{ last_seq: number }>(`SELECT last_seq FROM form_reads WHERE form_id = ?`, [formId]))?.last_seq ?? 0),

    /** Record that the creator has seen responses up to `seq`. Never moves backwards. */
    markSeen: (formId: string, seq: number) =>
      run(
        `INSERT INTO form_reads (form_id, last_seq) VALUES (?, ?)
           ON CONFLICT(form_id) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)`,
        [formId, seq],
      ),

    // Oldest first, so a page of new responses can be marked seen without skipping any.
    responsesAfter: (formId: string, after: number, limit: number) =>
      all<ResponseRow>(
        `SELECT rowid AS seq, id, answers, submitted_at, source, status, status_at, note FROM responses
          WHERE form_id = ? AND rowid > ? ORDER BY rowid ASC LIMIT ?`,
        [formId, after, limit],
      ),

    countAfter: async (formId: string, after: number) =>
      Number((await one<{ n: number }>(`SELECT COUNT(*) AS n FROM responses WHERE form_id = ? AND rowid > ?`, [formId, after]))?.n ?? 0),

    insertOAuthClient: (row: { id: string; name: string | null; redirect_uris: string; secret_hash: string | null; created_at: number }) =>
      run(`INSERT INTO oauth_clients (id, name, redirect_uris, secret_hash, created_at) VALUES (?, ?, ?, ?, ?)`, [
        row.id,
        row.name,
        row.redirect_uris,
        row.secret_hash,
        row.created_at,
      ]),

    getOAuthClient: (id: string) =>
      one<{ id: string; name: string | null; redirect_uris: string; secret_hash: string | null }>(
        `SELECT id, name, redirect_uris, secret_hash FROM oauth_clients WHERE id = ?`,
        [id],
      ),

    /** Store a code or token by hash, clearing out expired ones while we're here. */
    insertGrant: async (hash: string, kind: "code" | "access" | "refresh", clientId: string, data: string, expiresAt: number, now: number) => {
      await run(`DELETE FROM oauth_grants WHERE expires_at < ?`, [now]);
      return run(`INSERT INTO oauth_grants (hash, kind, client_id, data, expires_at) VALUES (?, ?, ?, ?, ?)`, [hash, kind, clientId, data, expiresAt]);
    },

    /** Remove and return a grant in one statement, so a code or refresh token can be used only once. */
    takeGrant: (hash: string, kind: "code" | "refresh") =>
      one<{ client_id: string; data: string; expires_at: number }>(
        `DELETE FROM oauth_grants WHERE hash = ? AND kind = ? RETURNING client_id, data, expires_at`,
        [hash, kind],
      ),

    getGrant: (hash: string, kind: "access") =>
      one<{ client_id: string; data: string; expires_at: number }>(`SELECT client_id, data, expires_at FROM oauth_grants WHERE hash = ? AND kind = ?`, [hash, kind]),

    revokeGrant: (hash: string) => run(`DELETE FROM oauth_grants WHERE hash = ?`, [hash]),

    closeForm: (id: string) => run(`UPDATE forms SET status = 'closed' WHERE id = ?`, [id]),

    deleteForm: async (id: string) => {
      await init();
      const [, responses, forms] = await db.batch(
        [
          { sql: `DELETE FROM form_reads WHERE form_id = ?`, args: [id] },
          { sql: `DELETE FROM responses WHERE form_id = ?`, args: [id] },
          { sql: `DELETE FROM forms WHERE id = ?`, args: [id] },
        ],
        "write",
      );
      return { responses: responses!.rowsAffected, forms: forms!.rowsAffected };
    },
  };
}
