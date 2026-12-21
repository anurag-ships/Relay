import type { Field } from "../schema.js";
import { whoIs, type Relay } from "../service.js";
import { h, type Safe } from "./html.js";
import { icons, layout } from "./layout.js";

/* The signed-in website: sign up, sign in, the leads page and settings. Plain HTML forms and no
   scripts, so the strict CSP stays as it is. Every POST carries the session's _csrf token. */

type FollowUps = Awaited<ReturnType<Relay["followUps"]>>;
type FormList = Awaited<ReturnType<Relay["listForms"]>>;
type FormInfo = Awaited<ReturnType<Relay["getForm"]>>;
type ResponsePage = Awaited<ReturnType<Relay["getResponses"]>>;
type Usage = Awaited<ReturnType<Relay["usage"]>>;
type Alerts = Awaited<ReturnType<Relay["emailAlerts"]>>;

const STATUSES = ["new", "replied", "won", "lost"] as const;
const STATUS_LABEL: Record<string, string> = { new: "Waiting for a reply", replied: "Replied", won: "Won", lost: "Lost" };

/** "14 Dec 2026", in UTC so every server shows the same thing. */
const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";
const ago = (days: number) => (days === 0 ? "today" : days === 1 ? "1 day" : `${days} days`);
const csrfField = (csrf: string) => h`<input type="hidden" name="_csrf" value="${csrf}">`;

function notices(o: { flash?: string; error?: string }): Safe {
  return h`${o.flash ? h`<div class="notice" role="status">${icons.check}<div><p><strong>${o.flash}</strong></p></div></div>` : ""}${
    o.error ? h`<div class="notice error" role="alert">${icons.alert}<div><p><strong>${o.error}</strong></p></div></div>` : ""
  }`;
}

function appLayout(o: { host: string; title: string; csrf: string; active: "leads" | "settings"; body: Safe }): string {
  const nav = h`<nav class="app-nav" aria-label="Your account">
    <a href="/app"${o.active === "leads" ? h` class="on" aria-current="page"` : ""}>Leads</a>
    <a href="/app/settings"${o.active === "settings" ? h` class="on" aria-current="page"` : ""}>Settings</a>
    <a href="/help">Help</a>
    <form method="post" action="/logout">${csrfField(o.csrf)}<button class="linkbtn" type="submit">Sign out</button></form>
  </nav>`;
  return layout({ title: `${o.title} · Relay`, body: o.body, host: o.host, wide: true, noindex: true, topbarMeta: nav });
}

/* ------------------------------------------------------------------ */
/* Signing in                                                          */
/* ------------------------------------------------------------------ */

export function loginPage(o: { host: string; hosted: boolean; error?: string; disabled?: boolean }): string {
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Sign in</p>
  <h1 class="display">See your <em>leads.</em></h1>
  <p class="lede">${
    o.hosted
      ? "Sign in with the account key you saved when you signed up. It's the same key you use to connect Claude or ChatGPT."
      : "Sign in with this Relay's owner key (RELAY_OWNER_KEY)."
  }</p>
</section>
${notices({ error: o.disabled ? "Sign-in is off: this Relay has no owner key yet. Set RELAY_OWNER_KEY and redeploy." : o.error })}
<form method="post" action="/login" accept-charset="utf-8">
  <div class="q">
    <label class="q-head" for="login-key"><span class="q-label">${o.hosted ? "Account key" : "Owner key"}</span></label>
    <input class="input mono" type="password" id="login-key" name="key" maxlength="200" autocomplete="current-password" ${o.hosted ? h`placeholder="rly_key_…"` : ""} required>
    <p class="fine">You stay signed in on this browser for 30 days, or until you sign out.</p>
  </div>
  <div class="actions">
    <button class="btn btn-primary" type="submit">Sign in ${icons.arrow}</button>
  </div>
  ${
    o.hosted
      ? h`<p class="fine">No account yet? <a href="/signup">Create a free one</a>. Lost your key? <a href="/recover">Get a new one by email</a>.</p>`
      : ""
  }
</form>`;
  return layout({ title: "Sign in · Relay", body, host: o.host, noindex: true });
}

export function signupPage(o: { host: string; name?: string; email?: string; error?: string; monthlyResponses: number }): string {
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Free account</p>
  <h1 class="display">Never lose a client to a <em>slow reply.</em></h1>
  <p class="lede">Create a free account to make a lead form and see every enquiry in one place. Free includes 1 lead form and ${String(o.monthlyResponses)} responses a month.</p>
</section>
${notices({ error: o.error })}
<form method="post" action="/signup" accept-charset="utf-8">
  <div class="q">
    <label class="q-head" for="signup-name"><span class="q-label">Your name or business</span></label>
    <input class="input" type="text" id="signup-name" name="name" maxlength="80" autocomplete="organization" value="${o.name ?? ""}">
  </div>
  <div class="q">
    <label class="q-head" for="signup-email"><span class="q-label">Email</span></label>
    <input class="input" type="email" id="signup-email" name="email" maxlength="254" autocomplete="email" value="${o.email ?? ""}" required>
    <p class="fine">Used to send you a new key if you lose yours, and for lead alerts if you turn them on. No newsletters.</p>
  </div>
  <div class="hp" aria-hidden="true"><label>Leave this empty <input type="text" name="_hp" tabindex="-1" autocomplete="off"></label></div>
  <div class="actions">
    <button class="btn btn-primary" type="submit">Create my account ${icons.arrow}</button>
  </div>
  <p class="fine">By creating an account you agree to the <a href="/terms">terms</a> and <a href="/privacy">privacy policy</a>. Already have a key? <a href="/login">Sign in</a>.</p>
</form>`;
  return layout({ title: "Create a free account · Relay", body, host: o.host, noindex: true });
}

export function signupKeyPage(o: { host: string; baseUrl: string; key: string }): string {
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot mint"></span>Account created</p>
  <h1 class="display">Save your <em>account key.</em></h1>
  <p class="lede">This is the only time it's shown. You need it to sign in on another browser and to connect Claude or ChatGPT.</p>
</section>
<div class="q">
  <span class="q-label">Your account key</span>
  <code class="keybox">${o.key}</code>
  <p class="fine">Keep it somewhere safe, like a password manager. Anyone who has it can see your leads. If you lose it, you can get a new one by email.</p>
</div>
<div class="actions">
  <a class="btn btn-primary" href="/app">I've saved it: go to my leads ${icons.arrow}</a>
</div>`;
  return layout({ title: "Save your key · Relay", body, host: o.host, noindex: true });
}

/* ------------------------------------------------------------------ */
/* Leads                                                               */
/* ------------------------------------------------------------------ */

function usageNotice(u: Usage): Safe {
  return u.notice ? h`<div class="notice${u.paused ? " error" : " warn"}" role="status">${icons.alert}<div><p><strong>${u.notice}</strong></p>${
    u.limit !== null ? h`<p><a href="/pricing">See what Pro includes</a></p>` : ""
  }</div></div>` : h``;
}

/** One quick-action button that sets a lead's status. */
function statusButton(o: { csrf: string; formId: string; responseId: string; status: string; label: string; back: string; primary?: boolean }): Safe {
  return h`<form method="post" action="/app/forms/${o.formId}/leads/${o.responseId}">${csrfField(o.csrf)}<input type="hidden" name="status" value="${o.status}"><input type="hidden" name="back" value="${o.back}"><button class="btn btn-sm ${o.primary ? "btn-primary" : "btn-ghost"}" type="submit">${o.label}</button></form>`;
}

export function dashboardPage(o: {
  host: string;
  csrf: string;
  name: string | null;
  usage: Usage;
  followUps: FollowUps;
  forms: FormList["forms"];
  flash?: string;
  error?: string;
}): string {
  const f = o.followUps;
  const hasLeadForm = o.forms.some((x) => x.lead_form);
  const waiting = f.needs_reply.map(
    (l) => h`<li>
      <div class="who"><b><a href="/app/forms/${l.form_id}#lead-${l.response_id}">${l.who ?? "Someone"}</a></b>
      <span>Waiting ${ago(l.waiting_days)}${"form_title" in l && l.form_title ? h` · ${l.form_title}` : ""}${l.source ? h` · via ${l.source}` : ""}</span></div>
      <div class="do">${statusButton({ csrf: o.csrf, formId: l.form_id, responseId: l.response_id, status: "replied", label: "Mark replied", back: "/app", primary: true })}
      <a class="btn btn-sm btn-ghost" href="/app/forms/${l.form_id}#lead-${l.response_id}">Open</a></div>
    </li>`,
  );
  const followUp = f.follow_up.map(
    (l) => h`<li>
      <div class="who"><b><a href="/app/forms/${l.form_id}#lead-${l.response_id}">${l.who ?? "Someone"}</a></b>
      <span>Replied ${"days_since_reply" in l ? ago(l.days_since_reply ?? 0) : ""} ago${"form_title" in l && l.form_title ? h` · ${l.form_title}` : ""}${l.note ? h` · ${l.note}` : ""}</span></div>
      <div class="do">${statusButton({ csrf: o.csrf, formId: l.form_id, responseId: l.response_id, status: "won", label: "Won", back: "/app" })}
      ${statusButton({ csrf: o.csrf, formId: l.form_id, responseId: l.response_id, status: "lost", label: "Lost", back: "/app" })}
      <a class="btn btn-sm btn-ghost" href="/app/forms/${l.form_id}#lead-${l.response_id}">Open</a></div>
    </li>`,
  );
  const forms = o.forms.map(
    (x) => h`<li>
      <div class="who"><b><a href="/app/forms/${x.id}">${x.title}</a></b>
      <span>${x.lead_form ? "Lead form" : "Form"} · ${x.status === "open" ? "open" : "closed"} · ${String(x.response_count)} ${x.response_count === 1 ? "response" : "responses"}${x.new_responses ? h` · <strong>${String(x.new_responses)} new</strong>` : ""}</span></div>
      <div class="do"><a class="btn btn-sm btn-ghost" href="/app/forms/${x.id}">Open</a></div>
    </li>`,
  );

  const body = h`
<div class="app-head">
  <div>
    <h1>${o.name ? `Hi, ${o.name}` : "Your leads"}</h1>
    <p class="lede">Who's waiting for a reply, and who to follow up with.</p>
  </div>
</div>
${notices(o)}
${usageNotice(o.usage)}
${
  !o.forms.length
    ? h`<section class="panel empty">
  <h2>Make your first lead form</h2>
  <p>Start with a ready-made enquiry form: name, email, what they need, budget and timeline. Share its link on your site, Instagram or WhatsApp, and every enquiry shows up here.</p>
  <form method="post" action="/app/forms/starter">${csrfField(o.csrf)}<button class="btn btn-primary" type="submit">Create my lead form ${icons.arrow}</button></form>
  <p class="fine">Want different questions? Connect Claude or ChatGPT (see <a href="/app/settings">Settings</a>) and describe the form you want.</p>
</section>`
    : h`${
        hasLeadForm
          ? h`<section class="panel">
  <h2>Waiting for a reply${f.needs_reply_total ? h` · ${String(f.needs_reply_total)}` : ""}</h2>
  <p class="fine">Longest waiting first. Mark them replied once you've got back to them.</p>
  ${waiting.length ? h`<ul class="rows">${waiting}</ul>` : h`<p>Nobody is waiting. Nice.</p>`}
  ${f.needs_reply_total > f.needs_reply.length ? h`<p class="fine">Showing the first ${String(f.needs_reply.length)}. Open a form to see everyone.</p>` : ""}
</section>
<section class="panel">
  <h2>Due a follow-up${f.follow_up_total ? h` · ${String(f.follow_up_total)}` : ""}</h2>
  <p class="fine">You replied ${String(f.follow_up_after_days)} or more days ago and haven't heard back. Nudge them, or mark how it ended.</p>
  ${followUp.length ? h`<ul class="rows">${followUp}</ul>` : h`<p>No follow-ups due.</p>`}
</section>`
          : ""
      }
<section class="panel">
  <h2>Your forms</h2>
  <p class="fine">Make new forms or change questions by asking your assistant.</p>
  <ul class="rows">${forms}</ul>
</section>`
}`;
  return appLayout({ host: o.host, title: "Leads", csrf: o.csrf, active: "leads", body });
}

function answerList(fields: Field[], answers: Record<string, unknown>): Safe {
  const shown = fields.filter((f) => answers[f.id] !== undefined);
  if (!shown.length) return h`<p class="fine">No answers.</p>`;
  return h`<dl>${shown.map((f) => {
    const v = answers[f.id];
    return h`<dt>${f.label}</dt><dd>${Array.isArray(v) ? v.join(", ") : String(v)}</dd>`;
  })}</dl>`;
}

export function formLeadsPage(o: {
  host: string;
  csrf: string;
  form: FormInfo;
  page: ResponsePage;
  status: string | null;
  flash?: string;
  error?: string;
}): string {
  const lead = Boolean(o.form.settings.lead_form);
  const base = `/app/forms/${o.form.id}`;
  const here = `${base}${o.status ? `?status=${o.status}` : ""}`;
  const filters = h`<nav class="filters" aria-label="Filter by status">
    <a href="${base}"${!o.status ? h` class="on" aria-current="page"` : ""}>All</a>
    ${STATUSES.map((s) => h`<a href="${base}?status=${s}"${o.status === s ? h` class="on" aria-current="page"` : ""}>${STATUS_LABEL[s]}</a>`)}
  </nav>`;
  const items = o.page.responses.map((r) => {
    const answers = r.answers as Record<string, unknown>;
    const who = whoIs(o.form.fields, r.answers) ?? "Someone";
    const st = "status" in r ? (r.status as string) : null;
    const note = "note" in r ? (r.note as string | null) : null;
    return h`<article class="lead" id="lead-${r.id}">
  <div class="lead-top">
    <h3>${who}</h3>
    <p class="fine">${day(r.submitted_at)}${r.source ? h` · via ${r.source}` : ""}${st ? h` · <span class="pill ${st}">${STATUS_LABEL[st] ?? st}</span>` : ""}</p>
  </div>
  ${answerList(o.form.fields, answers)}
  ${
    lead
      ? h`<form class="lead-edit" method="post" action="${base}/leads/${r.id}">${csrfField(o.csrf)}<input type="hidden" name="back" value="${here}">
    <select class="input" id="st-${r.id}" name="status" aria-label="Status">${STATUSES.map((s) => h`<option value="${s}"${st === s ? h` selected` : ""}>${STATUS_LABEL[s]}</option>`)}</select>
    <textarea class="textarea" name="note" maxlength="500" rows="1" aria-label="Note" placeholder="Note, e.g. sent a quote on Monday">${note ?? ""}</textarea>
    <button class="btn btn-sm btn-primary" type="submit">Save</button>
  </form>`
      : ""
  }
</article>`;
  });
  const older = o.page.next_cursor ? `${base}?${new URLSearchParams({ ...(o.status && { status: o.status }), cursor: o.page.next_cursor })}` : null;

  const body = h`
<div class="app-head">
  <div>
    <p class="fine"><a href="/app">← All leads</a></p>
    <h1>${o.form.title}</h1>
    <p class="stats"><span><b>${String(o.form.response_count)}</b> ${o.form.response_count === 1 ? "response" : "responses"}</span><span>${o.form.status === "open" ? "Open" : "Closed"}</span>${lead ? h`<span>Lead form</span>` : ""}</p>
  </div>
  <a class="btn btn-sm btn-ghost" href="${base}/export.csv">Download CSV</a>
</div>
${notices(o)}
<section class="panel">
  <h2>Share this form</h2>
  <p class="fine">Put this link on your website, Instagram bio or WhatsApp. Add <span class="mono">?src=instagram</span> to see where leads come from.</p>
  <div class="inline-form">
    <input class="input mono" type="text" value="${o.form.links.fill}" readonly aria-label="Form link">
    <a class="btn btn-sm btn-ghost" href="${o.form.links.fill}" target="_blank" rel="noopener">Open form</a>
  </div>
</section>
${lead ? filters : ""}
${
  items.length
    ? items
    : h`<section class="panel empty"><h2>${o.status ? `No leads marked “${STATUS_LABEL[o.status]}”` : "No responses yet"}</h2><p>${
        o.status ? "Try another filter." : "Share the link above. New enquiries show up here."
      }</p></section>`
}
${older ? h`<div class="pager"><a class="btn btn-sm btn-ghost" href="${older}">Older ${icons.arrow}</a></div>` : ""}`;
  return appLayout({ host: o.host, title: o.form.title, csrf: o.csrf, active: "leads", body });
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export function settingsPage(o: {
  host: string;
  baseUrl: string;
  csrf: string;
  hosted: boolean;
  account: { id: string; name: string | null; email: string | null };
  usage: Usage;
  alerts: Alerts;
  flash?: string;
  error?: string;
}): string {
  const u = o.usage;
  const a = o.alerts;
  const body = h`
<div class="app-head"><div><h1>Settings</h1></div></div>
${notices(o)}
<section class="panel">
  <h2>Account</h2>
  <p class="fine">${o.hosted ? (o.account.email ? h`Signed in as <b>${o.account.email}</b>.` : "Signed in.") : "Signed in as the owner of this Relay."}</p>
  ${
    o.hosted
      ? h`<p class="stats"><span>Plan: <b>${u.plan === "pro" ? "Pro" : "Free"}</b></span><span>Responses this month: <b>${String(u.responses_this_month)}${u.limit !== null ? ` of ${u.limit}` : ""}</b></span></p>
  ${u.plan === "free" ? h`<p class="fine mt"><a href="/pricing">See what Pro includes</a>: more lead forms, unlimited responses, email alerts and no badge.</p>` : ""}`
      : ""
  }
</section>
<section class="panel">
  <h2>Email alerts</h2>
  <p class="fine">An email each time someone fills in one of your lead forms, so you can reply fast.</p>
  ${
    !a.available
      ? h`<p>Email isn't set up on this Relay yet, so alerts can't be sent.</p>`
      : h`${a.on ? h`<p>Alerts go to <b>${a.email ?? ""}</b>.</p>` : a.waiting_for_confirmation ? h`<p>Waiting for you to confirm <b>${a.waiting_for_confirmation}</b>. Open the link we emailed.</p>` : h`<p>Alerts are off.</p>`}
  <form class="inline-form mt" method="post" action="/app/settings/alerts">${csrfField(o.csrf)}
    <input class="input" type="email" name="email" maxlength="254" autocomplete="email" placeholder="you@example.com" aria-label="Email for alerts" value="${a.email ?? o.account.email ?? ""}" required>
    <button class="btn btn-sm btn-primary" type="submit">${a.on ? "Change address" : "Turn on"}</button>
  </form>
  ${a.on ? h`<form class="mt" method="post" action="/app/settings/alerts">${csrfField(o.csrf)}<input type="hidden" name="off" value="1"><button class="linkbtn" type="submit">Turn alerts off</button></form>` : ""}`
  }
</section>
<section class="panel">
  <h2>Use Relay in Claude or ChatGPT</h2>
  <p class="fine">Make and change forms, and ask "who should I reply to today?", by chatting. Add this address as a connector:</p>
  <code class="keybox">${o.baseUrl}/mcp</code>
  <p class="fine mt">In Claude: <b>Customize → Connectors → Add custom connector</b>. When Relay's Allow page opens, sign in with your ${o.hosted ? "account" : "owner"} key. <a href="/help">Step-by-step help</a></p>
</section>
<section class="panel">
  <h2>Your key</h2>
  <p class="fine">Your ${o.hosted ? "account" : "owner"} key signs you in here and in your assistant. Relay only stores a fingerprint of it, so it can't show it again.</p>
  ${o.hosted ? h`<p>Lost it? <a href="/recover">Get a new key by email</a>. The old key stops working, and you'll need to sign in again everywhere.</p>` : ""}
</section>`;
  return appLayout({ host: o.host, title: "Settings", csrf: o.csrf, active: "settings", body });
}

export function appErrorPage(o: { host: string; csrf: string; message: string }): string {
  const body = h`
<div class="app-head"><div><p class="fine"><a href="/app">← All leads</a></p><h1>That didn't work</h1></div></div>
${notices({ error: o.message })}`;
  return appLayout({ host: o.host, title: "Something went wrong", csrf: o.csrf, active: "leads", body });
}
