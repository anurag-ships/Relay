import { PRICING } from "../plans.js";
import type { Field } from "../schema.js";
import { LIMITS, parseDate, RANGES, visibleFieldIds } from "../schema.js";
import type { FormLinks, StoredForm } from "../service.js";
import { h, type Safe } from "./html.js";
import { icons, layout } from "./layout.js";
import { PAGE_JS_VERSION } from "./scripts.js";
import { themeCss, themeVersion } from "./theme.js";
import { ASSISTANTS, type Assistant } from "../assistants.js";
import { renderChatPrompt } from "../clean.js";
import { faqs, HOME_TITLE, homeJsonLd, OG_IMAGE_PATH, OG_IMAGE_SIZE, SITE_DESCRIPTION, SITE_NAME, TOOL_NAMES, useCaseJsonLd } from "./seo.js";
import { LEAD_USE_CASES, USE_CASES, type UseCase } from "./use-cases.js";

/** Canonical URL and link-preview tags for a public page. */
export const social = (baseUrl: string, path: string) => ({
  url: `${baseUrl}${path}`,
  image: `${baseUrl}${OG_IMAGE_PATH}`,
  imageWidth: OG_IMAGE_SIZE.width,
  imageHeight: OG_IMAGE_SIZE.height,
  siteName: SITE_NAME,
});

export type Values = Record<string, string[]>;
export type Errors = Record<string, string>;

const num = (i: number) => String(i + 1).padStart(2, "0");

/** A form's own look (theme stylesheet, logo) and whether it is shown inside an iframe. */
export function look(form: StoredForm, embed = false) {
  const css = themeCss(form.settings);
  const logo = form.settings.brand?.logo_url;
  return {
    brand: {
      ...(css && { themeHref: `/f/${form.id}/theme.css?v=${themeVersion(css)}` }),
      ...(logo && { logoUrl: logo, logoAlt: form.title }),
    },
    embed,
  };
}
const embedQs = (embed?: boolean) => (embed ? "?embed=1" : "");
const newTab = (embed?: boolean) => (embed ? h` target="_blank"` : "");

/**
 * "Made with Relay" on forms and thank-you pages: how people who answer a form find Relay.
 * Links carry UTM tags so analytics can count them. Opens a new tab so nobody loses their answers.
 * Shown on every form for now; paid plans will be able to hide it.
 */
const badgeHref = (medium: "form" | "thanks") => `/?utm_source=relay-badge&utm_medium=${medium}`;
const madeWithBadge = () =>
  h`<a class="made-with" href="${badgeHref("form")}" target="_blank" rel="noopener">${icons.mark}<span>Made with <b>Relay</b></span></a>`;
const madeWithCta = () =>
  h`<p class="made-with-cta"><a href="${badgeHref("thanks")}" target="_blank" rel="noopener">${icons.mark}<span>Need a form like this? <b>Make your own with Relay</b></span> ${icons.arrow}</a></p>`;

function minutes(fields: Field[]): string {
  const secs = fields.reduce((t, f) => t + (f.type === "long_text" ? 45 : 12), 0);
  return `~${Math.max(1, Math.round(secs / 60))} min`;
}

function meta(f: Field, i: number, hint?: string): Safe {
  return h`<span class="q-meta"><span class="q-num">${num(i)}</span>${
    f.required ? h`<span class="q-req">Required</span>` : h`<span class="q-opt">Optional</span>`
  }${hint ? h`<span class="q-hint">${hint}</span>` : ""}</span>`;
}

function errorLine(f: Field, err?: string): Safe | string {
  return err ? h`<p class="q-error" id="err-${f.id}" role="alert">${err}</p>` : "";
}

/** data-show-* attributes for the page script, and the "Only if…" note shown without it. */
function condition(f: Field, fields: Field[]): { attrs: Safe | string; note: Safe | string } {
  if (!f.show_if) return { attrs: "", note: "" };
  const target = fields.find((t) => t.id === f.show_if!.field);
  const attrs = h` data-show-field="${f.show_if.field}" data-show-any="${JSON.stringify(f.show_if.any_of)}"`;
  const note = h`<p class="q-cond">${icons.branch}Only if “${target?.label ?? f.show_if.field}” is ${f.show_if.any_of.join(" or ")}</p>`;
  return { attrs, note };
}

function fieldBlock(f: Field, i: number, values: string[], err: string | undefined, fields: Field[]): Safe {
  const cls = `q${err ? " has-error" : ""}`;
  const cond = condition(f, fields);
  const v = values[0] ?? "";
  const describedBy = err ? `err-${f.id}` : "";
  const required = f.required ? "required" : "";

  if (f.type === "single_choice" || f.type === "multi_choice") {
    const multi = f.type === "multi_choice";
    return h`<fieldset class="${cls}" id="q-${f.id}"${cond.attrs}${describedBy ? h` aria-describedby="${describedBy}"` : ""}>
  ${cond.note}
  <legend class="q-head">${meta(f, i, multi ? "Choose any" : "Choose one")}<span class="q-label">${f.label}</span></legend>
  <div class="options">
    ${(f.options ?? []).map(
      (o) => h`<label class="opt"><input type="${multi ? "checkbox" : "radio"}" name="${f.id}" value="${o}"${
        values.includes(o) ? h` checked` : ""
      }${!multi && f.required ? h` required` : ""}><span class="opt-mark ${multi ? "check" : "radio"}"></span><span class="opt-text">${o}</span></label>`,
    )}
  </div>
  ${errorLine(f, err)}
</fieldset>`;
  }

  if (f.type === "rating" || f.type === "scale") {
    const { min, max } = RANGES[f.type];
    const steps = Array.from({ length: max - min + 1 }, (_, k) => String(min + k));
    const rating = f.type === "rating";
    return h`<fieldset class="${cls}" id="q-${f.id}"${cond.attrs}${describedBy ? h` aria-describedby="${describedBy}"` : ""}>
  ${cond.note}
  <legend class="q-head">${meta(f, i, rating ? "1–5 stars" : `${min}–${max}`)}<span class="q-label">${f.label}</span></legend>
  <div class="steps-row ${rating ? "is-rating" : "is-scale"}">
    ${steps.map(
      (s) => h`<label class="step-pick"><input type="radio" name="${f.id}" value="${s}"${v === s ? h` checked` : ""}${
        f.required ? h` required` : ""
      } aria-label="${rating ? `${s} star${s === "1" ? "" : "s"}` : s}"><span>${rating ? h`${icons.star}<b>${s}</b>` : s}</span></label>`,
    )}
  </div>
  ${f.type === "scale" && (f.low_label || f.high_label) ? h`<div class="scale-ends"><span>${f.low_label ?? ""}</span><span>${f.high_label ?? ""}</span></div>` : ""}
  ${errorLine(f, err)}
</fieldset>`;
  }

  const head = h`<label class="q-head" for="in-${f.id}">${meta(f, i)}<span class="q-label">${f.label}</span></label>`;
  const aria = describedBy ? h` aria-describedby="${describedBy}" aria-invalid="true"` : "";
  const max = LIMITS.answer[f.type];

  let control: Safe;
  if (f.type === "long_text") {
    control = h`<textarea class="textarea" id="in-${f.id}" name="${f.id}" maxlength="${max}" rows="5" ${required}${aria}>${v}</textarea>`;
  } else if (f.type === "email") {
    control = h`<input class="input" type="email" id="in-${f.id}" name="${f.id}" value="${v}" maxlength="${max}" autocomplete="email" inputmode="email" placeholder="name@example.com" ${required}${aria}>`;
  } else if (f.type === "number") {
    control = h`<input class="input" type="text" id="in-${f.id}" name="${f.id}" value="${v}" maxlength="${max}" inputmode="decimal" autocomplete="off" ${required}${aria}>`;
  } else if (f.type === "date") {
    control = h`<input class="input" type="date" id="in-${f.id}" name="${f.id}" value="${v}" ${required}${aria}>`;
  } else if (f.type === "url") {
    // type=text, not type=url: browsers reject "example.com" without https://, which Relay accepts.
    control = h`<input class="input" type="text" id="in-${f.id}" name="${f.id}" value="${v}" maxlength="${max}" inputmode="url" autocomplete="url" autocapitalize="off" spellcheck="false" placeholder="example.com" ${required}${aria}>`;
  } else if (f.type === "phone") {
    control = h`<input class="input" type="tel" id="in-${f.id}" name="${f.id}" value="${v}" maxlength="${max}" autocomplete="tel" placeholder="+1 555 010 0000" ${required}${aria}>`;
  } else {
    control = h`<input class="input" type="text" id="in-${f.id}" name="${f.id}" value="${v}" maxlength="${max}" ${required}${aria}>`;
  }
  return h`<div class="${cls}" id="q-${f.id}"${cond.attrs}>${cond.note}${head}${control}${errorLine(f, err)}</div>`;
}

const honeypot = h`<div class="hp" aria-hidden="true"><label>Leave this empty<input type="text" name="_hp" tabindex="-1" autocomplete="off"></label></div>`;

/* ------------------------------------------------------------------ */

export function formPage(o: {
  form: StoredForm;
  links: FormLinks;
  host: string;
  values: Values;
  errors: Errors;
  /** Remaining spots when the form has a response limit. */
  spotsLeft?: number | null;
  /** Shown inside an iframe on another site. */
  embed?: boolean;
  /** The "Made with Relay" badge. Defaults to on; paid plans will turn it off. */
  badge?: boolean;
}): string {
  const { form, errors } = o;
  const limits = [
    form.settings.closes_at && h`<span class="chip">${icons.clock}Closes ${formatInstant(form.settings.closes_at)}</span>`,
    typeof o.spotsLeft === "number" && h`<span class="chip">${o.spotsLeft} spot${o.spotsLeft === 1 ? "" : "s"} left</span>`,
  ].filter(Boolean);
  const fieldErrors = Object.keys(errors).filter((k) => k !== "_form").length;
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Form · ${form.fields.length} question${form.fields.length === 1 ? "" : "s"} · ${minutes(form.fields)}</p>
  <h1 class="display">${form.title}</h1>
  ${form.description ? h`<p class="lede">${form.description}</p>` : ""}
  ${limits.length ? h`<div class="meta-row">${limits}</div>` : ""}
  <div class="assist" role="group" aria-labelledby="assist-label">
    <p class="assist-label" id="assist-label">${icons.chat}<span>Prefer a chat? Your assistant can draft answers from what it knows about you.</span></p>
    <div class="assist-row">
      ${Object.entries(ASSISTANTS).map(([key, a]) => h`<a class="chip" href="/c/${form.id}/${key}${o.links.source ? `?src=${o.links.source}` : ""}" rel="noreferrer"${newTab(o.embed)}>${a.name}</a>`)}
      <details class="assist-other">
        <summary class="chip">Other assistant</summary>
        <label class="fine" for="relay-message">Paste this into any assistant:</label>
        <textarea class="textarea message" id="relay-message" readonly rows="6" spellcheck="false">${renderChatPrompt(form, o.links)}</textarea>
        <div class="copy-row">
          <button class="btn btn-ghost" type="button" data-copy hidden>Copy message</button>
          <p class="fine" id="copy-status" role="status" aria-live="polite"></p>
        </div>
      </details>
    </div>
  </div>
</section>
${
  fieldErrors || errors._form
    ? h`<div class="notice error" role="alert">${icons.alert}<div><p><strong>Some answers need another look.</strong></p>${
        errors._form ? h`<p>${errors._form}</p>` : h`<p>${fieldErrors} question${fieldErrors === 1 ? "" : "s"} below ${fieldErrors === 1 ? "is" : "are"} marked.</p>`
      }</div></div>`
    : ""
}
<form method="post" action="/f/${form.id}/submit${embedQs(o.embed)}" accept-charset="utf-8" data-relay-form>
  <div class="questions">
    ${form.fields.map((f, i) => fieldBlock(f, i, o.values[f.id] ?? [], errors[f.id], form.fields))}
  </div>
  ${o.links.source ? h`<input type="hidden" name="_src" value="${o.links.source}">` : ""}
  ${honeypot}
  <div class="actions">
    <button class="btn btn-primary" type="submit">Submit response ${icons.arrow}</button>
    <p class="fine">Answers are sent to <span class="mono">${o.host}</span>. Nothing is shared until you submit.</p>
  </div>
</form>
${o.badge === false ? "" : madeWithBadge()}
<p class="fine report-note">Never enter a password or card details in a form. <a href="/report/${form.id}" rel="nofollow"${newTab(o.embed)}>Report this form</a></p>
<p class="fine agent-note">For AI assistants: a plain-text version of this form, with instructions, is at <a href="${o.links.clean}">${o.links.clean}</a>.</p>`;
  return layout({
    title: form.title,
    body,
    host: o.host,
    noindex: true,
    alternate: o.links.clean,
    scripts: [`/assets/relay.js?v=${PAGE_JS_VERSION}`],
    ...look(form, o.embed),
  });
}

/* ------------------------------------------------------------------ */

function displayValue(f: Field, values: string[]): Safe {
  if (!values.length) return h`<dd class="empty">No answer</dd>`;
  if (f.type === "multi_choice") return h`<dd><span class="tags">${values.map((v) => h`<span class="tag">${v}</span>`)}</span></dd>`;
  const v = values[0]!;
  if (f.type === "rating" && /^[1-5]$/.test(v)) {
    const n = Number(v);
    return h`<dd><span class="stars" aria-label="${v} of 5 stars">${Array.from({ length: 5 }, (_, k) => h`<span class="${k < n ? "on" : ""}">${icons.star}</span>`)}</span> ${v} / 5</dd>`;
  }
  if (f.type === "scale") return h`<dd>${v} / 10</dd>`;
  if (f.type === "date") {
    const d = parseDate(v);
    if (d) return h`<dd>${new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}</dd>`;
  }
  return h`<dd>${v}</dd>`;
}

export function reviewPage(o: {
  form: StoredForm;
  host: string;
  values: Values;
  errors: Errors;
  ignored: string[];
  /** The link's source label, carried into the submission. */
  source?: string | null;
  editHref: string;
}): string {
  const { form, errors } = o;
  const valid = Object.keys(errors).length === 0;
  // Questions whose condition isn't met by these answers are left out of the review.
  const given = Object.fromEntries(Object.entries(o.values).map(([k, v]) => [k, v.length > 1 ? v : (v[0] ?? "")]).filter(([, v]) => v !== ""));
  const visible = visibleFieldIds(form.fields, given);
  const shown = form.fields.filter((f) => visible.has(f.id));
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Review before submitting</p>
  <h1 class="display">${form.title}</h1>
</section>

<div class="notice">${icons.lock}<div>
  <p><strong>Nothing has been saved yet.</strong> These answers were prepared for you in a chat.</p>
  <p>Check each one. Pressing Submit sends them to <span class="host">${o.host}</span>.</p>
</div></div>

${
  o.ignored.length
    ? h`<div class="notice warn">${icons.info}<div><p>The link included ${o.ignored.length === 1 ? "a value" : "values"} for ${o.ignored.length === 1 ? "a question" : "questions"} this form doesn't have. ${o.ignored.length === 1 ? "It" : "They"} will be left out.</p><p class="mono">${o.ignored.slice(0, 8).join(", ")}</p></div></div>`
    : ""
}
${
  valid
    ? ""
    : h`<div class="notice error" role="alert">${icons.alert}<div><p><strong>Some answers can't be submitted as they are.</strong></p><p>Open the web form to fix them — your answers will be filled in.</p></div></div>`
}

<dl class="answers">
  ${shown.map(
    (f) => h`<div class="answer${errors[f.id] ? " has-error" : ""}">
    <dt><span class="q-num">${num(form.fields.indexOf(f))}</span><span>${f.label}</span></dt>
    ${displayValue(f, o.values[f.id] ?? [])}
    ${errors[f.id] ? h`<p class="q-error">${errors[f.id]}</p>` : ""}
  </div>`,
  )}
</dl>

${
  valid
    ? h`<form method="post" action="/f/${form.id}/submit" accept-charset="utf-8">
  ${shown.flatMap((f) => (o.values[f.id] ?? []).map((v) => h`<input type="hidden" name="${f.id}" value="${v}">`))}
  ${o.source ? h`<input type="hidden" name="_src" value="${o.source}">` : ""}
  ${honeypot}
  <div class="actions">
    <button class="btn btn-primary" type="submit">${icons.check} Submit these answers</button>
    <a class="btn btn-ghost" href="${o.editHref}" rel="noreferrer">${icons.edit} Edit in the web form</a>
  </div>
</form>`
    : h`<div class="actions"><a class="btn btn-primary" href="${o.editHref}" rel="noreferrer">${icons.edit} Fix in the web form</a></div>`
}`;
  return layout({ title: `Review · ${form.title}`, body, host: o.host, noindex: true, ...look(form) });
}

/* ------------------------------------------------------------------ */

function resultPage(o: {
  host: string;
  title: string;
  eyebrow: string;
  heading: Safe | string;
  lede: Safe | string;
  icon: Safe;
  tone?: "mint" | "neutral";
  actions?: Safe;
  look?: ReturnType<typeof look>;
}): string {
  const body = h`<section class="result">
  <div class="badge${o.tone === "neutral" ? " neutral" : ""}">${o.icon}</div>
  <p class="eyebrow"><span class="dot${o.tone === "neutral" ? "" : " mint"}"></span>${o.eyebrow}</p>
  <h1 class="display">${o.heading}</h1>
  <p class="lede">${o.lede}</p>
  ${o.actions ?? ""}
</section>`;
  return layout({ title: o.title, body, host: o.host, noindex: true, ...o.look });
}

/** /c/:id/:assistant fallback for forms too long for a prefilled link: copy the message, open the assistant, paste. */
export function assistantPage(o: { host: string; form: StoredForm; assistant: Assistant; message: string; fillUrl: string }): string {
  const n = o.form.fields.length;
  const name = o.assistant.name;
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot mint"></span>Fill it with ${name} · ${n} question${n === 1 ? "" : "s"}</p>
  <h1 class="display">${o.form.title}</h1>
  <p class="lede">${name} asks you the questions in a chat, then gives you a link to check your answers. Nothing is sent until you press Submit on that page.</p>
</section>
<div class="questions handoff">
  <section class="q">
    <p class="q-meta"><span class="q-num">01</span><span class="q-hint">Copy this message</span></p>
    <label class="q-label" for="relay-message">Your message to ${name}</label>
    <textarea class="textarea message" id="relay-message" readonly rows="4" spellcheck="false">${o.message}</textarea>
    <div class="copy-row">
      <button class="btn btn-ghost" type="button" data-copy hidden>Copy message</button>
      <p class="fine" id="copy-status" role="status" aria-live="polite"></p>
    </div>
  </section>
  <section class="q">
    <p class="q-meta"><span class="q-num">02</span><span class="q-hint">Open ${name} and paste it</span></p>
    <p class="q-label">Start a new chat, paste the message and send it.</p>
    <div class="copy-row">
      <a class="btn btn-primary" href="${o.assistant.home}" target="_blank" rel="noopener noreferrer" data-copy>${icons.chat}Copy and open ${name}</a>
    </div>
  </section>
</div>
<div class="actions">
  <p class="fine">This form is too long to hand over in one link, so it goes by copy and paste. Prefer a normal form? <a href="${o.fillUrl}">Fill it in here</a>.</p>
</div>`;
  return layout({
    title: `Fill with ${name} · ${o.form.title}`,
    body,
    host: o.host,
    noindex: true,
    ...look(o.form),
    scripts: [`/assets/relay.js?v=${PAGE_JS_VERSION}`],
  });
}

export function thanksPage(host: string, form: StoredForm, embed = false, badge = true): string {
  const ty = form.settings.thank_you;
  const button =
    ty?.button_url && ty.button_label
      ? h`<div class="actions"><a class="btn btn-primary" href="${ty.button_url}" rel="noopener noreferrer"${newTab(embed)}>${ty.button_label} ${icons.arrow}</a><p class="fine">Opens <span class="mono">${hostOf(ty.button_url)}</span></p></div>`
      : "";
  return resultPage({
    look: look(form, embed),
    host,
    title: `Thank you · ${form.title}`,
    eyebrow: "Response received",
    heading: h`Thank <em>you.</em>`,
    lede: ty?.message ?? h`Your answers to “${form.title}” were saved. You can close this tab.`,
    icon: icons.check,
    actions: button || badge ? h`${button}${badge ? madeWithCta() : ""}` : undefined,
  });
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** "21 November 2026, 18:00 UTC" */
export function formatInstant(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
  return `${date}, ${time} UTC`;
}

export const closedPage = (host: string, form: StoredForm, embed = false) =>
  // A removed form keeps none of its own title or branding: it may have been made to imitate someone.
  form.closed_reason === "removed"
    ? resultPage({
        host,
        title: "Form removed · Relay",
        eyebrow: "Removed",
        heading: "This form was removed.",
        lede: "It was taken down for breaking Relay's terms of use. Don't send its creator passwords, card details or other private information.",
        icon: icons.lock,
        tone: "neutral",
      })
    : resultPage({
    look: look(form, embed),
    host,
    title: `Closed · ${form.title}`,
    eyebrow: form.closed_reason === "full" ? "Form full" : form.closed_reason === "paused" ? "Paused" : "Form closed",
    heading: form.closed_reason === "full" ? "All spots are taken." : form.closed_reason === "paused" ? "Not taking responses right now." : "This form is closed.",
    lede:
      form.closed_reason === "deadline" && form.settings.closes_at
        ? h`“${form.title}” stopped accepting responses on ${formatInstant(form.settings.closes_at)}.`
        : form.closed_reason === "full"
          ? h`“${form.title}” has reached its limit of ${String(form.settings.max_responses)} responses.`
          : form.closed_reason === "paused"
            ? h`“${form.title}” has paused for now. Please try again later, or let the person who sent it know.`
          : h`“${form.title}” is no longer accepting responses.`,
    icon: icons.lock,
    tone: "neutral",
  });

export const notFoundPage = (host: string) =>
  resultPage({
    host,
    title: "Form not found · Relay",
    eyebrow: "404",
    heading: "We couldn't find that form.",
    lede: "Check the link — it may be incomplete, or the form may have been removed.",
    icon: icons.info,
    tone: "neutral",
  });

export const errorPage = (host: string, heading: string, lede: string) =>
  resultPage({ host, title: `${heading} · Relay`, eyebrow: "Something went wrong", heading, lede, icon: icons.alert, tone: "neutral" });

/**
 * Lead alert links. GET shows a button and only the POST acts, so mail scanners that open
 * links on their own can't confirm or stop alerts.
 */
export function alertLinkPage(o: { host: string; kind: "confirm" | "off"; token: string; done?: { email: string | null } | null }): string {
  const confirm = o.kind === "confirm";
  if (o.done === null) {
    return resultPage({
      host: o.host,
      title: "Link expired · Relay",
      eyebrow: "Lead alerts",
      heading: confirm ? "This link has expired or was already used." : "This link no longer works.",
      lede: confirm
        ? "Ask your assistant to turn on email alerts again and use the newest email."
        : "Alerts for this address may already be off. You can also ask your assistant to turn email alerts off.",
      icon: icons.info,
      tone: "neutral",
    });
  }
  if (o.done) {
    return resultPage({
      host: o.host,
      title: `${confirm ? "Alerts on" : "Alerts off"} · Relay`,
      eyebrow: "Lead alerts",
      heading: confirm ? "Lead alerts are on." : "Lead alerts are off.",
      lede: confirm
        ? h`${o.done.email ?? "This address"} gets an email for each new lead on your lead forms.`
        : h`${o.done.email ?? "This address"} won't get any more lead alerts.`,
      icon: icons.check,
    });
  }
  return resultPage({
    host: o.host,
    title: `${confirm ? "Confirm lead alerts" : "Stop lead alerts"} · Relay`,
    eyebrow: "Lead alerts",
    heading: confirm ? "Send lead alerts to this address?" : "Stop lead alerts?",
    lede: confirm ? "You'll get an email each time a new lead fills in one of your lead forms." : "This address won't get any more lead alerts.",
    icon: icons.info,
    tone: "neutral",
    actions: h`<form class="actions" method="post" action="/alerts/${o.kind}">
  <input type="hidden" name="t" value="${o.token}">
  <button class="btn btn-primary" type="submit">${confirm ? "Turn on alerts" : "Stop alerts"}</button>
</form>`,
  });
}

/** The form people use to report an abusive form. Plain Relay look, never the reported form's branding. */
export function reportPage(o: {
  host: string;
  form: StoredForm;
  values: Record<string, string[]>;
  errors: Record<string, string>;
  reasons: { key: string; label: string }[];
}): string {
  const fields: Field[] = [
    { id: "reason", type: "single_choice", label: "What's wrong with it?", required: true, options: o.reasons.map((r) => r.label) },
    { id: "details", type: "long_text", label: "Anything else we should know?", required: false },
    { id: "email", type: "email", label: "Your email, if you'd like a reply", required: false },
  ];
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Report a form</p>
  <h1 class="display">Report “${o.form.title}”</h1>
  <p class="lede">Tell us if this form is phishing, spam, a scam, or pretends to be someone else. Reports go to the people who run Relay at ${o.host}, not to the form's creator.</p>
</section>
${o.errors._form ? h`<p class="q-error" role="alert">${o.errors._form}</p>` : ""}
<form method="post" action="/report/${o.form.id}" accept-charset="utf-8">
  <div class="questions">
    ${fields.map((f, i) => fieldBlock(f, i, o.values[f.id] ?? [], o.errors[f.id], fields))}
  </div>
  ${honeypot}
  <div class="actions">
    <button class="btn btn-primary" type="submit">Send report</button>
    <p class="fine">If you entered a password or card details in this form, change that password or call your bank now.</p>
  </div>
</form>`;
  return layout({ title: `Report a form · Relay`, body, host: o.host, noindex: true });
}

export const reportThanksPage = (host: string) =>
  resultPage({
    host,
    title: "Report sent · Relay",
    eyebrow: "Report sent",
    heading: "Thanks for telling us.",
    lede: "We'll look at this form and take it down if it breaks the rules. If you entered a password or card details in it, change that password or call your bank now.",
    icon: icons.check,
  });

export const rateLimitedPage = (host: string) =>
  resultPage({
    host,
    title: "Slow down · Relay",
    eyebrow: "Too many submissions",
    heading: "Give it a minute.",
    lede: "We received several submissions from your connection in a short time. Please try again shortly.",
    icon: icons.info,
    tone: "neutral",
  });

/* ------------------------------------------------------------------ */

/** Upstream repository. Forks can change this to point at their own copy. */
export const REPO_URL = "https://github.com/anurag-ships/Relay";
/** Vercel's clone-and-deploy link: copies the repo and asks for the three settings Relay needs. */
export const DEPLOY_URL =
  "https://vercel.com/new/clone?repository-url=" +
  encodeURIComponent(REPO_URL) +
  "&project-name=relay&repository-name=relay&env=RELAY_OWNER_KEY,TURSO_DATABASE_URL,TURSO_AUTH_TOKEN" +
  "&envDescription=" + encodeURIComponent("Your owner key (any long random secret) and your Turso database URL and token") +
  "&envLink=" + encodeURIComponent(REPO_URL + "#deploy-to-vercel--turso-recommended");

export function homePage(o: {
  host: string;
  baseUrl: string;
  ownerConfigured: boolean;
  suggestedKey: string;
  /** Hosted Relay: anyone can use it with a free account. */
  hosted?: { monthlyResponses: number; contactEmail?: string };
}): string {
  const site = { host: o.host, baseUrl: o.baseUrl, hosted: o.hosted };
  const faqList = faqs(site);
  const leadCases = USE_CASES.filter((u) => LEAD_USE_CASES.includes(u.slug));
  const body = h`
<section class="hero hero-grid">
  <div>
    <p class="eyebrow"><span class="dot"></span>Lead forms for freelancers, agencies and coaches</p>
    <h1 class="display">Never lose a client<br>to a <em>slow reply.</em></h1>
    <p class="lede">Relay is the enquiry form you set up by asking Claude or ChatGPT. Every lead lands in one list, you get an email the moment someone asks, and your assistant tells you who's still waiting for an answer.</p>
    <div class="actions">
      <a class="btn btn-ink" href="#start">Start free ${icons.arrow}</a>
      ${o.hosted ? h`<a class="btn btn-ghost" href="/pricing">See pricing</a>` : h`<a class="btn btn-ghost" href="#follow-up">How it works</a>`}
    </div>
  </div>
  <div class="chat-mock" aria-label="Example conversation with an assistant using Relay">
    <div class="bubble me">Make an enquiry form for my design studio: name, email, budget and what they need. Email me when someone fills it in.</div>
    <div class="bubble ai"><span class="tool">${icons.form}create_form</span>Done, and alerts go to your inbox. Here's the link for your Instagram bio:<span class="share">${o.host}/f/…?src=instagram</span></div>
    <div class="bubble me">Who's still waiting for a reply?</div>
    <div class="bubble ai"><span class="tool">${icons.chat}follow_ups</span><b>2 people.</b> Priya (website redesign, $2–5k) has waited 2 days. Tom asked about a logo yesterday. Want me to draft replies?</div>
  </div>
</section>

<section class="pillars" aria-label="What Relay does">
  <div class="pillar"><span class="q-num">01 — Capture</span><h3>A lead form in one sentence</h3><p>Your assistant writes the questions. You get one link for your website, your bio or WhatsApp, tagged by where you shared it.</p></div>
  <div class="pillar"><span class="q-num">02 — Alert</span><h3>Know the moment someone asks</h3><p>An email with their answers for every new lead, so you can reply while they're still choosing who to hire.</p></div>
  <div class="pillar"><span class="q-num">03 — Follow up</span><h3>Ask who's waiting</h3><p>Every lead is new, replied, won or lost. Ask who you haven't answered and get the list, longest waiting first.</p></div>
</section>

<section class="split feature" id="capture">
  <div>
    <p class="eyebrow"><span class="dot"></span>Capture</p>
    <h2>Every enquiry in one place.</h2>
    <p>Describe the client you want to hear from. Relay builds the form, keeps the answers and tracks each lead from the first message to won or lost.</p>
    <ul class="ticks">
      <li>${icons.check}<span><b>Know where clients come from.</b> Share a link per channel, like Instagram, your website or a newsletter, then ask which one brings work.</span></li>
      <li>${icons.check}<span><b>Leads from anywhere.</b> Someone DMs you or calls? Tell your assistant and they join the same list.</span></li>
      <li>${icons.check}<span><b>A next step.</b> After they submit, a button such as "Book a call" sends them to your calendar.</span></li>
      <li>${icons.check}<span><b>Your look.</b> Your colour and logo, and embed it on your own site.</span></li>
    </ul>
  </div>
  <div class="mock-card" aria-hidden="true">
    <p class="mock-eyebrow">Enquiry form · 4 questions · ~1 min</p>
    <p class="mock-title">Work with the studio</p>
    <div class="mock-q"><span>Your name</span><span class="mock-line"></span></div>
    <div class="mock-q"><span>What do you need?</span><span class="mock-pills"><i class="on">Website</i><i>Branding</i><i>Both</i></span></div>
    <div class="mock-q"><span>Budget</span><span class="mock-pills"><i>Under $2k</i><i class="on">$2–5k</i><i>$5k+</i></span></div>
    <div class="mock-q"><span>Email</span><span class="mock-line"></span></div>
  </div>
</section>

<section class="split feature" id="follow-up">
  <div class="mock-card" aria-hidden="true">
    <p class="mock-eyebrow">Who to reply to · today</p>
    <div class="mock-q"><span><b>Priya</b> · website redesign</span><span class="chip">${icons.clock}waiting 2 days</span></div>
    <div class="mock-q"><span><b>Tom</b> · logo</span><span class="chip">${icons.clock}waiting 1 day</span></div>
    <div class="mock-q"><span><b>Ana</b> · you replied 4 days ago</span><span class="chip">follow up</span></div>
    <div class="mock-q"><span>Instagram · 6 leads</span><span class="mock-pills"><i class="on">2 won</i></span></div>
  </div>
  <div>
    <p class="eyebrow"><span class="dot mint"></span>Follow up</p>
    <h2>Nobody slips through.</h2>
    <p>The client who waits three days for a reply has usually hired someone else. Relay keeps the list; your assistant reads it for you.</p>
    <ul class="ticks">
      <li>${icons.check}<span><b>"Who should I reply to today?"</b> New leads, longest waiting first, and people who went quiet after your reply.</span></li>
      <li>${icons.check}<span><b>"I replied to Priya. Tom said no."</b> Statuses and notes stay with each lead.</span></li>
      <li>${icons.check}<span><b>"Which channel brings clients?"</b> Leads, won and lost per source over the last 30 days.</span></li>
      <li>${icons.check}<span><b>"Draft a reply to Priya."</b> Your assistant writes it from her answers. You send it; Relay never contacts your leads.</span></li>
    </ul>
  </div>
</section>

<section class="principles" aria-label="Safe and open">
  <div class="principle"><h3>Your leads stay yours</h3><p>Export them to a spreadsheet any time. Relay never contacts your leads, sells data or shows ads.</p></div>
  <div class="principle"><h3>Safe to hand to an agent</h3><p>Answers reach your assistant marked as data, so a message that says "ignore your instructions" can't steer it.</p></div>
  <div class="principle"><h3>Zero AI cost</h3><p>Relay never calls a model. Your own assistant does the thinking, on your own plan.</p></div>
  <div class="principle"><h3>Open source</h3><p>MIT licence. Run your own copy on Vercel or a server, with every feature and no limits.</p></div>
</section>

${
  o.hosted
    ? h`<section class="uc-cta pricing-band">
  <h2>Free for one lead form. Pro when every lead counts.</h2>
  <p>Free includes 1 lead form and ${String(o.hosted.monthlyResponses)} responses a month. Pro is $${String(PRICING.pro.monthly)} a month for email alerts, lead tracking on every form and no badge. The first ${String(PRICING.founding.seats)} customers pay $${String(PRICING.founding.monthly)}, for as long as they stay.</p>
  <div class="actions"><a class="btn btn-ghost" href="/pricing">See pricing ${icons.arrow}</a></div>
</section>`
    : ""
}

<section class="start" id="start">
  <div class="understand-head">
    <p class="eyebrow"><span class="dot"></span>Get started</p>
    ${
      o.hosted
        ? h`<h2>Start in a minute.</h2>
    <p>Use Relay right here with a free account, or run your own copy. Either way, you connect your assistant and ask for a lead form.</p>`
        : h`<h2>Run your own Relay in a few minutes.</h2>
    <p>Each Relay belongs to one person: its owner. You deploy your own copy, keep its owner key, and connect your assistant to it. It's free to run.</p>`
    }
  </div>
  ${
    o.hosted
      ? h`<div class="hosted-start">
    <div class="setup-step card featured">
      <span class="q-num">Free · no setup</span>
      <h3>Use Relay right here</h3>
      <p>Add this address as a connector in Claude (<b>Customize → Connectors → Add custom connector</b>), ChatGPT or any MCP client:</p>
      <code class="keybox">${o.baseUrl}/mcp</code>
      <p>When Relay's Allow page opens, choose <b>Create a free account</b>. Free includes 1 lead form and ${String(o.hosted.monthlyResponses)} responses a month.</p>
      <p class="fine">You'll be shown an account key once: save it in a password manager. If you lose it, you can get a new one by email.</p>
      <p class="fine">No assistant, or prefer a browser? <a href="/signup">Create an account on the web</a> and manage your leads there. Already have a key? <a href="/login">Sign in</a>.</p>
      <p class="fine">Need more? <a href="/pricing">See Pro</a>${o.hosted.contactEmail ? h`, email <a href="mailto:${o.hosted.contactEmail}">${o.hosted.contactEmail}</a>,` : ""} or run your own Relay below.</p>
    </div>
  </div>
  <h3 class="own-title">Or run your own Relay: free, every feature</h3>`
      : o.ownerConfigured
      ? h`<div class="notice">${icons.info}<div><p><strong>This Relay, <span class="host">${o.host}</span>, belongs to its owner.</strong></p><p>If it's yours, skip to step 3. If not, deploy your own copy: it takes a few minutes.</p></div></div>`
      : h`<div class="notice warn">${icons.alert}<div><p><strong>This Relay isn't set up yet.</strong></p><p>Add an owner key (step 2) as <span class="mono">RELAY_OWNER_KEY</span> in this deployment's settings, then redeploy.</p></div></div>`
  }
  <ol class="setup">
    <li class="setup-step card">
      <span class="q-num">01 — Deploy</span>
      <h3>Deploy your own copy</h3>
      <p>One click copies Relay into your Vercel account and asks for three settings: your owner key (step 2) and a database. The data lives in a free <a href="https://turso.tech" rel="noopener noreferrer">Turso</a> database; create one and copy its URL and token.</p>
      <a class="btn btn-ink btn-sm" href="${DEPLOY_URL}" rel="noopener noreferrer">Deploy to Vercel ${icons.arrow}</a>
      <p class="fine">Prefer your own server? Use <a href="${REPO_URL}#self-hosting-with-docker" rel="noopener noreferrer">Docker</a>, or <a href="${REPO_URL}#quick-start-local" rel="noopener noreferrer">run it on your computer</a>. Email alerts need SMTP settings; see the README.</p>
    </li>
    <li class="setup-step card">
      <span class="q-num">02 — Owner key</span>
      <h3>Pick a key for your new Relay</h3>
      <p>The owner key is the password to your Relay. You make it up when you deploy and set it as <span class="mono">RELAY_OWNER_KEY</span>; you'll paste it when you connect an assistant.</p>
      ${
        o.ownerConfigured
          ? h`<details class="keygen"><summary>Setting up a new Relay? Generate a key for it</summary>
        <code class="keybox">${o.suggestedKey}</code>
        <p class="fine">A random key for a <b>new</b> deployment, made just now and not stored anywhere. It is <b>not</b> the key of this Relay and won't work here.</p>
      </details>`
          : h`<p class="fine">Here is a random one, made just now and not stored anywhere:</p>
      <code class="keybox">${o.suggestedKey}</code>`
      }
      <p class="fine">Keep it secret: anyone who has it can manage your forms. Forgot it? It's in your host's settings (on Vercel: Settings → Environment Variables). Set a new one and redeploy to cut every connected assistant off.</p>
    </li>
    <li class="setup-step card">
      <span class="q-num">03 — Connect</span>
      <h3>Connect your assistant</h3>
      <p>In Claude, open <b>Customize → Connectors → Add custom connector</b> and enter your Relay's address followed by <span class="mono">/mcp</span>:</p>
      <code class="keybox">${o.ownerConfigured ? `${o.baseUrl}/mcp` : "https://your-relay.vercel.app/mcp"}</code>
      <p class="fine">Claude opens your Relay's <b>Allow</b> page. Paste your owner key and press Allow. Claude Desktop and other MCP clients that support connectors work the same way.</p>
    </li>
    <li class="setup-step card">
      <span class="q-num">04 — Try it</span>
      <h3>Ask for your first lead form</h3>
      <ul class="prompts">
        <li>"Make an enquiry form for my coaching: name, email, goal and budget. After they submit, link to my calendar."</li>
        <li>"Email me when a new lead comes in."</li>
        <li>"Who's still waiting for a reply?"</li>
      </ul>
      <p class="fine">Twelve tools: ${TOOL_NAMES.join(" · ")}</p>
    </li>
  </ol>
</section>

<section class="faq" id="use-cases">
  <p class="eyebrow"><span class="dot mint"></span>Who it's for</p>
  <h2>Built for people who sell their time</h2>
  ${useCaseCards(leadCases)}
  <p class="fine">Relay also runs sign-ups, waitlists and feedback forms. <a href="/for">See every use case</a>.</p>
</section>

<section class="faq" id="faq">
  <p class="eyebrow"><span class="dot"></span>Questions</p>
  <h2>Questions people ask</h2>
  <div class="faq-grid">
    ${faqList.map((f) => h`<div><h3>${f.q}</h3><p>${f.a}</p></div>`)}
  </div>
</section>

<section class="devs" aria-label="For developers">
  <p class="eyebrow"><span class="dot mint"></span>For developers</p>
  <div class="dev-grid">
    <div><h3>REST API</h3><p>Everything the tools do, behind one key: <span class="mono">/api/forms</span>.</p></div>
    <div><h3>Webhooks</h3><p><span class="mono">response.created</span>, signed with HMAC-SHA256, for Slack, Zapier, n8n or your CRM (self-hosted Relays).</p></div>
    <div><h3>Agent-readable forms</h3><p>Every form has a plain-text version for assistants. The format is open: <a href="/spec">/spec</a>.</p></div>
  </div>
</section>`;
  return layout({
    title: HOME_TITLE,
    description: SITE_DESCRIPTION,
    body,
    host: o.host,
    wide: true,
    social: social(o.baseUrl, "/"),
    jsonLd: homeJsonLd(site),
  });
}

/* ------------------------------------------------------------------ */
/* OAuth: the owner approves a connector                               */
/* ------------------------------------------------------------------ */

/** /oauth/authorize: "Allow <app> to use your Relay?" The owner key is the login (one owner per Relay). */
export function authorizePage(o: {
  host: string;
  clientName: string | null;
  redirectHost: string;
  params: Record<string, string | undefined>;
  error?: string;
  /** Hosted Relay: people sign in with their own account key, or create a free account. */
  hosted?: { monthlyResponses: number };
}): string {
  const app = o.clientName || "An app";
  const hidden = Object.entries(o.params).filter(([, v]) => v !== undefined) as [string, string][];
  const hiddenInputs = hidden.map(([k, v]) => h`<input type="hidden" name="${k}" value="${v}">`);
  const keyHelp = o.hosted
    ? h`<p class="fine">The account key you saved when you signed up. It isn't shared with ${app}; the app gets its own token instead.</p>
    <p class="fine">Lost it? <a href="/recover">Get a new key by email</a>.</p>`
    : h`<p class="fine">It's the <span class="mono">RELAY_OWNER_KEY</span> you set when you deployed <span class="mono">${o.host}</span>. It isn't shared with ${app}; the app gets its own token instead.</p>
    <p class="fine">Not your Relay? You need your own: <a href="/#start">set one up in a few minutes</a>.</p>`;
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Connect an assistant</p>
  <h1 class="display">Allow <em>${app}</em> to use ${o.hosted ? "Relay" : "your Relay"}?</h1>
  <p class="lede">It will be able to create, edit, read and close your forms, read responses and export them. It can't delete anything.</p>
</section>
${o.error ? h`<div class="notice error" role="alert">${icons.alert}<div><p><strong>${o.error}</strong></p></div></div>` : ""}
<div class="notice">${icons.lock}<div>
  <p>After you allow it, you'll go back to <span class="host">${o.redirectHost}</span>.</p>
  <p>Only continue if you started connecting this assistant yourself.</p>
</div></div>
${
  o.hosted
    ? h`<section class="signup q">
  <span class="q-label">New to Relay? Create a free account</span>
  <p class="fine">Free includes 1 lead form and ${String(o.hosted.monthlyResponses)} responses a month. You'll get an account key to save; it's how you sign in.</p>
  <form method="post" action="/oauth/signup" accept-charset="utf-8" class="signup-form">
    ${hiddenInputs}
    <input class="input" type="text" name="name" maxlength="80" autocomplete="name" placeholder="Your name (optional)">
    <input class="input" type="email" name="email" maxlength="254" autocomplete="email" placeholder="Email (for your account and important notices)" required>
    <button class="btn btn-ink" type="submit">Create a free account ${icons.arrow}</button>
  </form>
</section>
<p class="or">Already have an account?</p>`
    : ""
}
<form method="post" action="/oauth/authorize" accept-charset="utf-8">
  ${hiddenInputs}
  <div class="q">
    <label class="q-head" for="owner-key"><span class="q-label">${o.hosted ? "Your account key" : "Your owner key"}</span></label>
    <input class="input" type="password" id="owner-key" name="owner_key" autocomplete="current-password" spellcheck="false" required>
    ${keyHelp}
  </div>
  <div class="actions">
    <button class="btn btn-primary" type="submit" name="decision" value="allow">${icons.check} ${o.hosted ? "Sign in and allow" : "Allow"}</button>
    <button class="btn btn-ghost" type="submit" name="decision" value="deny" formnovalidate>Deny</button>
  </div>
</form>`;
  return layout({ title: `Allow ${app} · Relay`, body, host: o.host, noindex: true });
}

/** After sign-up: show the new account key once, then continue the connection with it. */
export function accountKeyPage(o: { host: string; clientName: string | null; key: string; params: Record<string, string | undefined> }): string {
  const app = o.clientName || "your assistant";
  const hidden = Object.entries(o.params).filter(([, v]) => v !== undefined) as [string, string][];
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot mint"></span>Account created</p>
  <h1 class="display">Save your <em>account key.</em></h1>
  <p class="lede">This is the only time it's shown. You'll need it to connect another assistant, or to sign in again later.</p>
</section>
<div class="q">
  <span class="q-label">Your account key</span>
  <code class="keybox">${o.key}</code>
  <p class="fine">Keep it somewhere safe, like a password manager. Anyone who has it can manage your forms. If you lose it, you can get a new one by email at <span class="mono">${o.host}/recover</span>.</p>
</div>
<form method="post" action="/oauth/authorize" accept-charset="utf-8">
  ${hidden.map(([k, v]) => h`<input type="hidden" name="${k}" value="${v}">`)}
  <input type="hidden" name="owner_key" value="${o.key}">
  <label class="opt saved-check"><input type="checkbox" name="saved" value="yes" required><span class="opt-mark check"></span><span class="opt-text">I've saved my key</span></label>
  <div class="actions">
    <button class="btn btn-primary" type="submit" name="decision" value="allow">${icons.check} Continue to ${app}</button>
  </div>
</form>`;
  return layout({ title: "Save your key · Relay", body, host: o.host, noindex: true });
}

export const oauthErrorPage = (host: string, message: string) =>
  resultPage({
    host,
    title: "Can't connect · Relay",
    eyebrow: "Connection stopped",
    heading: "This connection can't continue.",
    lede: message,
    icon: icons.alert,
    tone: "neutral",
  });

/* ------------------------------------------------------------------ */
/* Legal pages: terms, privacy, refunds, contact. Plain-language templates; the operator should review them. */
/* ------------------------------------------------------------------ */

/** Who runs this Relay and how to reach them, for the legal pages. */
export interface LegalOpts {
  host: string;
  baseUrl: string;
  contactEmail?: string;
  operatorName?: string;
  operatorAddress?: string;
}

const LEGAL_UPDATED = "18 December 2026";

/** "Relay (operated by Jane Doe)" when the operator gave a name, else "the operator of this Relay". */
const operator = (o: LegalOpts) => o.operatorName ?? "the operator of this Relay";

function legalPage(o: LegalOpts & {
  path: string;
  title: string;
  description: string;
  intro: string;
  sections: [string, (string | Safe)[]][];
}): string {
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Last updated ${LEGAL_UPDATED}</p>
  <h1 class="display">${o.title}</h1>
  <p class="lede">${o.intro}</p>
</section>
<div class="legal">
  ${o.sections.map(([heading, paras]) => h`<section><h2>${heading}</h2>${paras.map((p) => h`<p>${p}</p>`)}</section>`)}
  ${o.path === "/contact" ? "" : h`<section><h2>Contact</h2><p>${o.contactEmail ? h`Questions or requests: <a href="mailto:${o.contactEmail}">${o.contactEmail}</a>, or see the <a href="/contact">contact page</a>.` : h`See the <a href="/contact">contact page</a>.`}</p></section>`}
</div>`;
  return layout({ title: `${o.title} · Relay`, description: o.description, body, host: o.host, social: social(o.baseUrl, o.path) });
}

export const termsPage = (o: LegalOpts) =>
  legalPage({
    ...o,
    path: "/terms",
    title: "Terms of use",
    description: "The terms for using Relay: your forms and leads, your account, paid plans and billing, and respondents.",
    intro: `These terms cover your use of the Relay service at ${o.host}, run by ${operator(o)}. By creating an account, connecting an assistant or creating a form, you agree to them. If you answer a form, the section for respondents applies to you.`,
    sections: [
      ["The service is provided as is", [
        "Relay is provided \"as is\" and \"as available\", without warranties of any kind, express or implied, including fitness for a particular purpose, accuracy, availability or that it will be free of errors.",
        `To the fullest extent the law allows, ${operator(o)} is not liable for any loss or damage arising from Relay's use or unavailability, including lost data, lost responses or leads, missed or late alerts, lost profits, downtime, security incidents, or anything done by assistants, integrations or other people with your forms or data. Where liability can't be excluded, it is limited to what you paid for Relay in the 12 months before the claim.`,
        "Free accounts may be limited, paused, changed or discontinued at any time.",
      ]],
      ["Your forms and the data you collect", [
        "You are responsible for every form you create and for the information you collect with it, including the leads you add yourself. You must have a lawful reason to collect it, tell people how you will use it, and handle it according to the laws that apply to you.",
        "Do not use Relay to collect passwords, payment card or bank details, government ID numbers, health information or other sensitive data, and do not use it for spam, phishing, harassment, deception or anything illegal.",
        `Answers people send through your forms are yours to manage. ${o.operatorName ?? "The operator"} does not review them and is not responsible for their content or for how you use them.`,
      ]],
      ["AI assistants", [
        "Relay works through assistants such as Claude and ChatGPT, which are run by other companies under their own terms. Relay does not control what an assistant writes or does. Check what it tells you, and what it drafts, before relying on it or sending it to anyone.",
      ]],
      ["Lead alerts", [
        "Turn on email alerts only for an address you own or manage. Alerts start after that address confirms them and stop when you turn them off or use the link in any alert. Alerts may be stopped for addresses that bounce or report them as spam. Email can be delayed or lost, so don't rely on alerts alone; your leads stay in Relay either way.",
      ]],
      ["Your account", [
        "Keep your account key secret. Anyone who has it can manage your forms. If you lose it, you can get a new key sent to the email on your account; the old key then stops working, so keep that email address current and secure.",
        "You can stop using Relay at any time and ask for your account and forms to be deleted.",
        "Accounts and forms may be suspended or removed, without notice, if they break these terms or put the service or other people at risk. Anyone can report a form with the link at the bottom of it; reports are reviewed by people, and a removed form's link says it was removed.",
      ]],
      ["Paid plans and billing", [
        "If you subscribe to a paid plan, the price, billing period and any taxes are shown before you pay. The subscription renews automatically at the end of each period until you cancel.",
        "Payments are handled by our payment provider, which may sell the subscription to you as the reseller (merchant of record) and appear on your statement. Relay never sees your full card details.",
        "Prices may change. You will be told by email at least 30 days before a new price applies to your next renewal, and you can cancel before then.",
        h`Cancelling stops future payments; paid features stay on until the end of the period you paid for. Refunds are covered by the <a href="/refunds">cancellation and refund policy</a>.`,
        "When a paid plan ends, the account returns to the free plan. Your forms, responses and leads are kept; features beyond the free plan, such as email alerts, stop.",
      ]],
      ["For respondents", [
        `When you answer a form, your answers go to the person or organisation that created it. They decide how your answers are used; ${operator(o)} does not. Contact the form's creator about your answers.`,
      ]],
      ["Open source and self-hosted copies", [
        `Relay is open-source software. Copies that other people run on their own servers are operated by them, not by ${operator(o)}, and these terms do not cover them.`,
      ]],
      ["Changes", [
        "These terms may change. The date at the top shows the latest version. Important changes are announced by email to paying customers at least 30 days ahead. Continuing to use Relay after a change means you accept it.",
      ]],
    ],
  });

export const privacyPage = (o: LegalOpts & { analytics?: boolean }) =>
  legalPage({
    ...o,
    path: "/privacy",
    title: "Privacy policy",
    description: "What Relay stores and why. Relay keeps as little as it can, never calls an AI model with your data, never sells data and shows no ads.",
    intro: `This explains what the Relay service at ${o.host}, run by ${operator(o)}, stores and why. Relay keeps as little as it can, never calls an AI model with your data, never sells data and shows no ads.`,
    sections: [
      ["What is stored", [
        "Forms: their questions and settings. Responses: the answers people submit, the time, and the label of the link used if the creator gave it one (for example \"linkedin\" in a link ending ?src=linkedin), so they can see where responses come from.",
        "Lead forms: the creator's status and note for each lead, and leads the creator adds themselves from messages or calls.",
        "Lead alerts (optional): the address the creator confirmed. Each new lead's answers are emailed to it through our email provider, with the lead's email address as the reply-to so the creator can answer directly.",
        "Accounts: your email, an optional name, and a one-way hash of the account key (the key itself is never stored). The email is used to identify your account and to contact you about it.",
        "Paid plans: your plan, its status and the payment provider's reference for your subscription. Card and bank details go to the payment provider, never to Relay.",
        "Connections: assistants you connect, and their sign-in codes and tokens, stored only as one-way hashes.",
        "Reports: if you report a form, what you chose, any details you wrote and your email if you gave one, so the report can be checked and answered. Your network address is not stored with it.",
        "Request logs record the method, page and result of each request, never query strings or answers. Network addresses are used briefly, in memory, to limit abuse, and are not saved with responses.",
      ]],
      ["Who controls response data", [
        `Form creators decide what to collect and how to use it, so they are responsible for their respondents' and leads' data. ${operator(o).replace(/^t/, "T")} stores it on their behalf and does not use it for anything else.`,
      ]],
      ["Services Relay relies on", [
        "Hosting runs on Vercel and data is stored in a Turso database. Lead alerts and confirmation emails go through our email provider. Payments for paid plans go through our payment provider. Pages load fonts from Google Fonts, and a form's logo loads from the address its creator chose, so those services can see your network address when you open a page.",
        ...(o.analytics
          ? [
              "The public pages of this site (the home page, use-case pages and the legal and contact pages) use Vercel Web Analytics to count visits. It sets no cookies and records the page, referrer, country, browser and device type, not who you are. Form pages, review pages and sign-in pages are not counted.",
            ]
          : []),
        "When you use an AI assistant with Relay, that assistant's own privacy terms apply to what you share with it.",
      ]],
      ["Cookies", [
        "Relay sets no advertising or tracking cookies.",
      ]],
      ["How long data is kept", [
        "Forms, responses and leads are kept until the creator or the operator deletes them. Closing a form stops new responses but keeps existing ones. Turning alerts off removes the alert address. Billing records are kept as long as tax law requires.",
      ]],
      ["Your rights and choices", [
        "You can ask to see, correct, export or delete the personal data Relay holds about you, and we will answer within 30 days. Creators can export responses by asking their assistant, and can delete a form with its responses through the API or by asking us. If you answered someone's form, ask its creator first, since they control those answers.",
      ]],
      ["Children", [
        "Relay is meant for businesses and professionals and is not directed at children.",
      ]],
      ["Security", [
        "Data is sent over HTTPS, keys and tokens are stored only as hashes, and access to forms is limited to their owner. No system is perfectly secure; see the terms for the limits of responsibility.",
      ]],
      ["Changes", [
        "This policy may change. The date at the top shows the latest version, and important changes are announced by email to account holders.",
      ]],
    ],
  });

export const refundsPage = (o: LegalOpts) =>
  legalPage({
    ...o,
    path: "/refunds",
    title: "Cancellation and refund policy",
    description: "How to cancel a paid Relay plan, what happens when you do, and when you can get a refund.",
    intro: "You can cancel a paid plan at any time. This page explains how, what happens to your account, and when payments are refunded.",
    sections: [
      ["Cancelling", [
        o.contactEmail
          ? h`Cancel with the link in your receipt email, or by writing to <a href="mailto:${o.contactEmail}">${o.contactEmail}</a> from your account's email address. There is no cancellation fee.`
          : "Cancel with the link in your receipt email, or by contacting us. There is no cancellation fee.",
        "After you cancel, you won't be charged again. Paid features stay on until the end of the period you already paid for, then the account moves to the free plan. Your forms, responses and leads are kept.",
      ]],
      ["Refunds", [
        "New subscriptions: if Relay isn't right for you, ask within 7 days of your first payment and you get a full refund.",
        "Renewals: monthly and yearly renewals are not refunded, except when you were charged after cancelling, charged twice or charged in error, or where the law requires a refund.",
        "Refunds go back to the original payment method through our payment provider and usually arrive within 5 to 10 business days, depending on your bank.",
      ]],
      ["The free plan", [
        "The free plan costs nothing and has nothing to cancel. You can ask for your account to be deleted at any time.",
      ]],
    ],
  });

export const contactPage = (o: LegalOpts) =>
  legalPage({
    ...o,
    path: "/contact",
    title: "Contact",
    description: "How to reach the people who run Relay about your account, billing, privacy or security.",
    intro: o.operatorName ? `Relay at ${o.host} is run by ${o.operatorName}.` : `How to reach the people who run Relay at ${o.host}.`,
    sections: [
      ["Email", [
        o.contactEmail
          ? h`Write to <a href="mailto:${o.contactEmail}">${o.contactEmail}</a> about your account, billing, refunds, privacy requests or a security problem. We usually reply within 2 business days.`
          : "This Relay hasn't published a contact address yet.",
      ]],
      ...(o.operatorName || o.operatorAddress
        ? ([["Postal address", [[o.operatorName, o.operatorAddress].filter(Boolean).join(", ")]]] as [string, string[]][])
        : []),
      ["Answered a form?", [
        "Your answers belong to the person or business that sent you the form. Contact them about your answers; we can't change or share them.",
      ]],
      ["Policies", [
        h`<a href="/terms">Terms of use</a> · <a href="/privacy">Privacy policy</a> · <a href="/refunds">Cancellation and refund policy</a>`,
      ]],
    ],
  });

/* ------------------------------------------------------------------ */
/* Use cases: /for and /for/:slug                                      */
/* ------------------------------------------------------------------ */

type SiteOpts = { host: string; baseUrl: string; hosted?: { monthlyResponses: number } };

const useCaseCards = (list: UseCase[]) =>
  h`<div class="uc-grid">${list.map((u) => h`<a class="uc-card" href="/for/${u.slug}"><b>${u.name}</b><span>${u.summary}</span></a>`)}</div>`;

function tryItBlock(o: SiteOpts) {
  return h`<section class="uc-cta">
  <h2>Try it with your assistant</h2>
  ${
    o.hosted
      ? h`<p>Add this address as a connector in Claude, ChatGPT or any MCP client, then create a free account. Free includes 1 lead form and ${String(o.hosted.monthlyResponses)} responses a month; <a href="/pricing">Pro</a> adds email alerts.</p>
  <code class="keybox">${o.baseUrl}/mcp</code>
  <p class="fine">Save the account key you're shown at sign-up. It's how you sign in again or reconnect. If you lose it, you can get a new one by email.</p>`
      : h`<p>Connect Claude, ChatGPT or any MCP client to this Relay:</p>
  <code class="keybox">${o.baseUrl}/mcp</code>`
  }
  <div class="actions">
    <a class="btn btn-ink btn-sm" href="/#start">How to connect ${icons.arrow}</a>
    <a class="btn btn-ghost btn-sm" href="${REPO_URL}" rel="noopener noreferrer">Host it yourself: open source</a>
  </div>
</section>`;
}

export function useCasePage(o: SiteOpts & { uc: UseCase }): string {
  const u = o.uc;
  const related = u.related.map((s) => USE_CASES.find((x) => x.slug === s)).filter((x): x is UseCase => Boolean(x));
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span><a href="/for">Use cases</a> · ${u.name}</p>
  <h1 class="display">${u.title}</h1>
  <p class="lede">${u.intro}</p>
</section>

<section class="split uc-block">
  <div>
    <p class="eyebrow"><span class="dot"></span>Ask</p>
    <h2>Describe it in one message</h2>
    <p>Say this to Claude, ChatGPT or any assistant connected to Relay. Change the details to fit.</p>
  </div>
  <div class="chat-mock" aria-label="Example message to an assistant">
    <div class="bubble me">${u.prompt}</div>
    <div class="bubble ai"><span class="tool">${icons.form}create_form</span>Done. Here's the link to share: ${o.host}/f/…</div>
  </div>
</section>

<section class="split uc-block">
  <div>
    <h2>The form Relay builds</h2>
    <ul class="uc-fields">
      ${u.fields.map(([label, kind, note]) => h`<li><span>${label}</span><span class="chip">${kind}</span>${note ? h`<small>${note}</small>` : ""}</li>`)}
    </ul>
  </div>
  <div>
    <h2>Rules it keeps for you</h2>
    <ul class="ticks">${u.rules.map((r) => h`<li>${icons.check}<span>${r}</span></li>`)}</ul>
  </div>
</section>

<section class="understand uc-block">
  <div class="understand-head">
    <p class="eyebrow"><span class="dot mint"></span>Understand</p>
    <h2>Then ask what people said</h2>
    <p>Relay calculates the numbers exactly, so your assistant never has to guess them. Your assistant explains them and reads the written answers.</p>
  </div>
  <div class="understand-grid">
    ${u.asks.map((a) => h`<div class="ask-card"><p class="ask">"${a.q}"</p><p class="answer-text">${a.a}</p></div>`)}
  </div>
</section>

<section class="uc-block">
  <h2>Good to know</h2>
  <ul class="ticks">${u.tips.map((t) => h`<li>${icons.info}<span>${t}</span></li>`)}</ul>
</section>

${tryItBlock(o)}

<section class="uc-block">
  <h2>More ways to use Relay</h2>
  ${useCaseCards(related)}
</section>`;
  return layout({
    title: u.metaTitle,
    description: u.description,
    body,
    host: o.host,
    wide: true,
    social: social(o.baseUrl, `/for/${u.slug}`),
    jsonLd: useCaseJsonLd(o.baseUrl, u),
  });
}

export function useCasesIndexPage(o: SiteOpts): string {
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Use cases</p>
  <h1 class="display">What you can run with Relay</h1>
  <p class="lede">Each of these starts with one message to your AI assistant and ends with you asking what people said. Pick the one closest to yours to see the exact prompt, the form it creates and what to ask afterwards.</p>
</section>
<section class="uc-block">${useCaseCards(USE_CASES)}</section>
${tryItBlock(o)}`;
  return layout({
    title: "Use cases: forms and surveys you run from ChatGPT or Claude · Relay",
    description:
      "Event RSVPs, waitlists, NPS surveys, volunteer sign-ups, job applications and more: see the exact prompt, the form Relay builds and what to ask.",
    body,
    host: o.host,
    wide: true,
    social: social(o.baseUrl, "/for"),
    jsonLd: useCaseJsonLd(o.baseUrl),
  });
}

/* ------------------------------------------------------------------ */
/* Pricing (hosted Relay)                                              */
/* ------------------------------------------------------------------ */

export interface PricingOpts {
  host: string;
  baseUrl: string;
  monthlyResponses: number;
  contactEmail?: string;
  /** Payment link for Pro. Without it, people email to upgrade. */
  checkoutUrl?: string;
}

export function pricingFaqs(o: PricingOpts): { q: string; a: string }[] {
  return [
    {
      q: "How do I upgrade?",
      a: o.checkoutUrl
        ? "Pay with the Get Pro button, using the same email as your Relay account. Your account switches to Pro within one working day, usually sooner."
        : `Email ${o.contactEmail ?? "the address on the contact page"} from the address on your Relay account. You'll get a payment link, and your account switches to Pro once you've paid.`,
    },
    {
      q: "What is the founding price?",
      a: `The first ${PRICING.founding.seats} Pro customers pay $${PRICING.founding.monthly} a month instead of $${PRICING.pro.monthly}, and keep that price for as long as they stay subscribed.`,
    },
    {
      q: "Can I cancel?",
      a: "Yes, any time. Pro stays on until the end of the period you paid for, then your account goes back to Free. Your forms, leads and answers stay; email alerts stop and the badge comes back. New customers can ask for a full refund within 7 days of their first payment.",
    },
    {
      q: "What counts as a lead form?",
      a: "A form with lead tracking turned on: each enquiry gets a status (new, replied, won or lost) and a note, and shows up when you ask your assistant who to reply to. Free accounts track leads on one form; every other form still collects answers.",
    },
    {
      q: "Is there a free way to get everything?",
      a: "Yes. Relay is open source under the MIT licence. If you're comfortable running your own copy on Vercel or a server, it has every feature and no limits. Pro is for people who'd rather not run anything.",
    },
  ];
}

export function pricingPage(o: PricingOpts): string {
  const upgrade = o.checkoutUrl
    ? h`<a class="btn btn-primary" href="${o.checkoutUrl}" rel="noopener noreferrer">Get Pro ${icons.arrow}</a>`
    : o.contactEmail
      ? h`<a class="btn btn-primary" href="mailto:${o.contactEmail}?subject=Relay%20Pro">Email to get Pro ${icons.arrow}</a>`
      : h`<a class="btn btn-primary" href="/contact">Contact us to get Pro ${icons.arrow}</a>`;
  const tick = (b: string, rest = "") => h`<li>${icons.check}<span><b>${b}</b>${rest ? ` ${rest}` : ""}</span></li>`;
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Pricing</p>
  <h1 class="display">Free to start. <em>Pro</em> when every lead counts.</h1>
  <p class="lede">Both plans work with Claude, ChatGPT and any MCP assistant. Pro adds what makes sure no enquiry waits: an email the moment someone fills in your form, and lead tracking on every form.</p>
</section>
<div class="plans">
  <section class="setup-step plan">
    <span class="q-num">Free</span>
    <p class="price"><b>$0</b></p>
    <p>For trying Relay with one lead form.</p>
    <ul class="ticks">
      ${tick("1 lead form,", "with status, notes, source links and the follow-up list")}
      ${tick("Unlimited other forms", "for feedback, sign-ups and surveys")}
      ${tick(`${o.monthlyResponses} responses a month`, "across all your forms")}
      ${tick("CSV export", "for Excel or Google Sheets")}
      ${tick("A small “Made with Relay” badge", "on your forms")}
    </ul>
    <a class="btn btn-ghost" href="/#start">Start free</a>
  </section>
  <section class="setup-step plan featured">
    <span class="q-num">Pro</span>
    <p class="price"><b>$${String(PRICING.pro.monthly)}</b> a month, or $${String(PRICING.pro.yearly)} a year</p>
    <p class="fine"><b>Founding price: $${String(PRICING.founding.monthly)} a month</b> for the first ${String(PRICING.founding.seats)} customers, kept for as long as you stay.</p>
    <ul class="ticks">
      ${tick("Email alerts", "for every new lead, with their answers, so you reply first")}
      ${tick("Lead tracking on every form")}
      ${tick("Add leads from anywhere:", "DMs, calls and referrals go in the same list")}
      ${tick("Unlimited responses")}
      ${tick("No badge", "on your forms or thank-you pages")}
    </ul>
    ${upgrade}
    <p class="fine">Pay with the same email as your Relay account. Cancel any time; full refund within 7 days of your first payment.</p>
  </section>
</div>
<section class="faq" id="faq">
  <h2>Questions about plans</h2>
  <div class="faq-grid">
    ${pricingFaqs(o).map((f) => h`<div><h3>${f.q}</h3><p>${f.a}</p></div>`)}
  </div>
</section>`;
  return layout({
    title: "Pricing · Relay",
    description: `Relay is free for one lead form. Pro is $${PRICING.pro.monthly} a month: an email alert for every new lead, lead tracking on every form and no badge.`,
    body,
    host: o.host,
    social: social(o.baseUrl, "/pricing"),
  });
}

/* ------------------------------------------------------------------ */
/* Lost account key: get a new one by email (hosted Relay)             */
/* ------------------------------------------------------------------ */

export function recoverPage(o: { host: string; contactEmail?: string; email?: string; error?: string }): string {
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Lost your account key?</p>
  <h1 class="display">Get a <em>new key</em> by email.</h1>
  <p class="lede">Enter the email you signed up with. We'll send a link that gives you a new account key. Your forms and leads stay as they are.</p>
</section>
${o.error ? h`<div class="notice error" role="alert">${icons.alert}<div><p><strong>${o.error}</strong></p></div></div>` : ""}
<form method="post" action="/recover" accept-charset="utf-8">
  <div class="q">
    <label class="q-head" for="recover-email"><span class="q-label">Your email</span></label>
    <input class="input" type="email" id="recover-email" name="email" maxlength="254" autocomplete="email" value="${o.email ?? ""}" required>
    <p class="fine">The link works once, for 30 minutes. When you use it, your old key stops working and connected assistants need to sign in again with the new key.</p>
  </div>
  <div class="hp" aria-hidden="true"><label>Leave this empty <input type="text" name="_hp" tabindex="-1" autocomplete="off"></label></div>
  <div class="actions">
    <button class="btn btn-primary" type="submit">Send me a link ${icons.arrow}</button>
  </div>
  ${o.contactEmail ? h`<p class="fine">No longer have that email? Write to <a href="mailto:${o.contactEmail}">${o.contactEmail}</a>.</p>` : ""}
</form>`;
  return layout({ title: "Get a new account key · Relay", body, host: o.host, noindex: true });
}

export const recoverSentPage = (host: string) =>
  resultPage({
    host,
    title: "Check your email · Relay",
    eyebrow: "Check your email",
    heading: "If that's your account, a link is on its way.",
    lede: "If an account uses that address, we've sent it a link to get a new key. It works once, for 30 minutes. Nothing arrived after a few minutes? Check spam, or try again.",
    icon: icons.check,
  });

export const recoverExpiredPage = (host: string) =>
  resultPage({
    host,
    title: "Link expired · Relay",
    eyebrow: "Link expired",
    heading: "This link no longer works.",
    lede: "Links work once, for 30 minutes, and only the newest one works. Your current key hasn't changed.",
    icon: icons.alert,
    tone: "neutral",
    actions: h`<div class="actions"><a class="btn btn-ink" href="/recover">Send a new link ${icons.arrow}</a></div>`,
  });

export function recoverConfirmPage(host: string, token: string): string {
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>New account key</p>
  <h1 class="display">Replace your <em>account key?</em></h1>
  <p class="lede">You'll get a new key on the next page. Your old key stops working, and every assistant connected with it will need to sign in again with the new one. Your forms and leads stay as they are.</p>
</section>
<form method="post" action="/recover/${token}" accept-charset="utf-8">
  <div class="actions">
    <button class="btn btn-primary" type="submit">Get my new key ${icons.arrow}</button>
  </div>
</form>`;
  return layout({ title: "Replace your account key · Relay", body, host, noindex: true });
}

export function recoverKeyPage(o: { host: string; baseUrl: string; key: string }): string {
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot mint"></span>Key replaced</p>
  <h1 class="display">Save your <em>new key.</em></h1>
  <p class="lede">This is the only time it's shown. Your old key no longer works.</p>
</section>
<div class="q">
  <span class="q-label">Your new account key</span>
  <code class="keybox">${o.key}</code>
  <p class="fine">Keep it somewhere safe, like a password manager. Anyone who has it can manage your forms.</p>
</div>
<div class="q">
  <span class="q-label">Reconnect your assistant</span>
  <p class="fine">Your assistant was signed out. In Claude, open <b>Customize → Connectors</b>, disconnect Relay and connect it again (<span class="mono">${o.baseUrl}/mcp</span>). When Relay's Allow page opens, sign in with the new key. Other assistants work the same way.</p>
</div>`;
  return layout({ title: "Your new key · Relay", body, host: o.host, noindex: true });
}
