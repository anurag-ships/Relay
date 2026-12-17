import type { Field } from "../schema.js";
import { LIMITS, parseDate, RANGES, visibleFieldIds } from "../schema.js";
import type { FormLinks, StoredForm } from "../service.js";
import { h, type Safe } from "./html.js";
import { icons, layout } from "./layout.js";
import { PAGE_JS_VERSION } from "./scripts.js";
import { themeCss, themeVersion } from "./theme.js";
import { ASSISTANTS, type Assistant } from "../assistants.js";
import { renderChatPrompt } from "../clean.js";
import { faqs, homeJsonLd, OG_IMAGE_PATH, OG_IMAGE_SIZE, SITE_DESCRIPTION, SITE_NAME, useCaseJsonLd } from "./seo.js";
import { USE_CASES, type UseCase } from "./use-cases.js";

/** Canonical URL and link-preview tags for a public page. */
const social = (baseUrl: string, path: string) => ({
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
  const body = h`
<section class="hero hero-grid">
  <div>
    <p class="eyebrow"><span class="dot"></span>Agent-first form builder · open source</p>
    <h1 class="display">Ask for a form.<br><em>Ask</em> what people said.</h1>
    <p class="lede">Relay is the form builder you run from your AI assistant. Describe what you need, share one link, then ask how it's going. Relay builds the form, runs it on its own, and turns the answers into answers.</p>
    <div class="actions">
      <a class="btn btn-ink" href="#start">Get started ${icons.arrow}</a>
      <a class="btn btn-ghost" href="#understand">See the analysis</a>
    </div>
  </div>
  <div class="chat-mock" aria-label="Example conversation with an assistant using Relay">
    <div class="bubble me">Make a sign-up for Saturday's workshop. 30 seats, close Friday 6pm, then send people to my booking link.</div>
    <div class="bubble ai"><span class="tool">${icons.form}create_form</span>Done. Here's the message to send:<span class="share">Hi! Grab a seat for Saturday's workshop.<br>Form: ${o.host}/f/…</span></div>
    <div class="bubble me">How's it going?</div>
    <div class="bubble ai"><span class="tool">${icons.chat}summarize_responses</span><b>23 signed up, 7 seats left.</b> 14 beginners, 9 experienced. 5 staying for lunch, 2 vegetarian.</div>
  </div>
</section>

<section class="pillars" aria-label="What Relay does">
  <div class="pillar"><span class="q-num">01 — Ask</span><h3>Build by describing it</h3><p>Your assistant drafts the questions, picks the types and adds conditions. You get a message ready for WhatsApp or email.</p></div>
  <div class="pillar"><span class="q-num">02 — Run</span><h3>It runs itself</h3><p>Seats, deadlines and next steps are set in one sentence. The form counts down, closes on time and says why.</p></div>
  <div class="pillar"><span class="q-num">03 — Understand</span><h3>Ask what people said</h3><p>Exact counts, averages and NPS, computed by Relay. Your assistant explains them, compares them and acts on them.</p></div>
</section>

<section class="split feature" id="ask">
  <div>
    <p class="eyebrow"><span class="dot"></span>Ask</p>
    <h2>A form from one sentence.</h2>
    <p>Say who you're asking and why. Relay turns it into a real form: choices, ratings, 0–10 scales, dates, links, phone numbers, and questions that appear only when they apply.</p>
    <ul class="ticks">
      <li>${icons.check}<span><b>Conditional questions.</b> "Ask about lunch only if they're staying."</span></li>
      <li>${icons.check}<span><b>Safe edits.</b> Reword or add questions any time. Relay refuses changes that would make existing answers misleading, and says why.</span></li>
      <li>${icons.check}<span><b>Your look.</b> Your colour, adjusted for readability, and your logo. Embed it only on the sites you choose.</span></li>
    </ul>
  </div>
  <div class="mock-card" aria-hidden="true">
    <p class="mock-eyebrow">Form · 5 questions · ~2 min</p>
    <p class="mock-title">Saturday workshop</p>
    <div class="mock-q"><span>Experience level</span><span class="mock-pills"><i>Beginner</i><i class="on">Experienced</i></span></div>
    <div class="mock-q"><span>Staying for lunch?</span><span class="mock-pills"><i class="on">Yes</i><i>No</i></span></div>
    <div class="mock-q cond"><span>${icons.branch}Dietary needs <em>only if staying for lunch</em></span><span class="mock-line"></span></div>
    <div class="mock-q"><span>How likely are you to recommend us?</span><span class="mock-scale">${Array.from({ length: 11 }, (_, i) => h`<i${i === 9 ? h` class="on"` : ""}>${String(i)}</i>`)}</span></div>
  </div>
</section>

<section class="split feature" id="run">
  <div class="mock-card run" aria-hidden="true">
    <div class="mock-chips"><span class="chip">${icons.clock}Closes Friday, 18:00</span><span class="chip">7 spots left</span></div>
    <div class="seat-bar"><span class="seat-fill"></span><b>23 / 30</b></div>
    <div class="mock-thanks">
      <p class="mock-title">Thank <em>you.</em></p>
      <p>You're in! Pick a slot for the prep call.</p>
      <span class="btn btn-primary btn-sm">Book your prep call ${icons.arrow}</span>
    </div>
  </div>
  <div>
    <p class="eyebrow"><span class="dot mint"></span>Run</p>
    <h2>Set it once. It runs itself.</h2>
    <p>Tell your assistant the rules in plain words. Relay keeps them for you.</p>
    <ul class="ticks">
      <li>${icons.check}<span><b>Seats, first come first served.</b> "100 seats." The form shows what's left, closes at 100, and the last person still gets their confirmation.</span></li>
      <li>${icons.check}<span><b>Deadlines.</b> "Close Friday 6pm." It closes on time and tells late visitors why.</span></li>
      <li>${icons.check}<span><b>A next step.</b> A custom thank-you message and button, such as "Book your call".</span></li>
      <li>${icons.check}<span><b>A webhook for every response.</b> Signed, for Slack, Zapier, n8n or your own code.</span></li>
    </ul>
  </div>
</section>

<section class="understand" id="understand">
  <div class="understand-head">
    <p class="eyebrow"><span class="dot"></span>Understand</p>
    <h2>The analysis lives in your chat.</h2>
    <p>Relay computes the numbers exactly, so your assistant never has to guess them. Then you ask questions the way you'd ask a colleague.</p>
  </div>
  <div class="understand-grid">
    <div class="ask-card">
      <p class="ask">"Anything new?"</p>
      <p class="answer-text"><b>3 new responses</b> since you last checked. Relay remembers what you've already seen, form by form.</p>
    </div>
    <div class="ask-card">
      <p class="ask">"How did people rate it?"</p>
      <div class="bars" aria-hidden="true">
        <div><span>Great</span><i class="w78"></i><b>18</b></div>
        <div><span>Okay</span><i class="w17"></i><b>4</b></div>
        <div><span>Poor</span><i class="w4"></i><b>1</b></div>
      </div>
      <p class="answer-text">Exact counts, averages and medians, and <b>NPS +42</b> for 0–10 scales.</p>
    </div>
    <div class="ask-card">
      <p class="ask">"Who's a strong lead? Draft them a reply."</p>
      <p class="answer-text">Your assistant reads the responses, ranks them and drafts the follow-ups. You send them.</p>
    </div>
    <div class="ask-card">
      <p class="ask">"Export it."</p>
      <p class="answer-text">A CSV link for Excel or Sheets that works for 15 minutes and carries no key.</p>
    </div>
  </div>
</section>

<section class="principles" aria-label="Safe and open">
  <div class="principle"><h3>Safe to hand to an agent</h3><p>Answers reach your assistant marked as data, so a response that says "ignore your instructions" can't steer it.</p></div>
  <div class="principle"><h3>A person always confirms</h3><p>Nothing is submitted for anyone. Opening a link never saves anything.</p></div>
  <div class="principle"><h3>Zero AI cost</h3><p>Relay never calls a model. Your own assistant does the thinking, on your own plan.</p></div>
  <div class="principle"><h3>Open source, yours to host</h3><p>Run it free on Vercel and Turso, keep your data, and export it whenever you like.</p></div>
</section>

<section class="start" id="start">
  <div class="understand-head">
    <p class="eyebrow"><span class="dot"></span>Get started</p>
    ${
      o.hosted
        ? h`<h2>Start in a minute.</h2>
    <p>Use Relay right here with a free account, or run your own copy with no limits. Either way, you connect your assistant and ask for a form.</p>`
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
      <p>When Relay's Allow page opens, choose <b>Create a free account</b>. Free includes ${String(o.hosted.monthlyResponses)} responses a month across all your forms.</p>
      <p class="fine">Need more? Run your own Relay below: it's free and has no limits${o.hosted.contactEmail ? h`, or email <a href="mailto:${o.hosted.contactEmail}">${o.hosted.contactEmail}</a>` : ""}.</p>
    </div>
  </div>
  <h3 class="own-title">Or run your own Relay: free, no limits</h3>`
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
      <p class="fine">Prefer your own server? Use <a href="${REPO_URL}#self-hosting-with-docker" rel="noopener noreferrer">Docker</a>, or <a href="${REPO_URL}#quick-start-local" rel="noopener noreferrer">run it on your computer</a>.</p>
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
      <h3>Ask for your first form</h3>
      <ul class="prompts">
        <li>"Make a sign-up for Saturday's workshop: 30 seats, close Friday 6pm."</li>
        <li>"Make a 3-question feedback form and give me the link."</li>
        <li>"Anything new on my forms?"</li>
      </ul>
      <p class="fine">Eight tools: create_form · update_form · list_forms · get_form · get_responses · summarize_responses · export_responses · close_form</p>
    </li>
  </ol>
</section>

<section class="faq" id="use-cases">
  <p class="eyebrow"><span class="dot mint"></span>Use cases</p>
  <h2>What people run with it</h2>
  ${useCaseCards(USE_CASES)}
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
    <div><h3>REST API</h3><p>Everything the tools do, behind one owner key: <span class="mono">/api/forms</span>.</p></div>
    <div><h3>Webhooks</h3><p><span class="mono">response.created</span>, signed with HMAC-SHA256.</p></div>
    <div><h3>Agent-readable forms</h3><p>Every form has a plain-text version for assistants. The format is open: <a href="/spec">/spec</a>.</p></div>
  </div>
</section>`;
  return layout({
    title: "Relay Forms — agent-first form builder for Claude and ChatGPT",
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
    ? h`<p class="fine">The account key you saved when you signed up. It isn't shared with ${app}; the app gets its own token instead.</p>`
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
  <p class="fine">Free includes ${String(o.hosted.monthlyResponses)} responses a month across all your forms. You'll get an account key to save; it's how you sign in.</p>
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
  <p class="fine">Keep it somewhere safe, like a password manager. Anyone who has it can manage your forms. If it's lost, it can't be recovered.</p>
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

const LEGAL_UPDATED = "16 December 2026";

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
        "Keep your account key secret. Anyone who has it can manage your forms. Lost keys cannot be recovered yet.",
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
        "You can ask to see, correct, export or delete the personal data Relay holds about you, and we will answer within 30 days. Creators can also export or delete forms and responses through their assistant or the API. If you answered someone's form, ask its creator first, since they control those answers.",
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
        "New subscriptions: if Relay isn't right for you, ask within 14 days of your first payment and you get a full refund.",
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
      ? h`<p>Add this address as a connector in Claude, ChatGPT or any MCP client, then create a free account. Free includes ${String(o.hosted.monthlyResponses)} responses a month.</p>
  <code class="keybox">${o.baseUrl}/mcp</code>
  <p class="fine">Save the account key you're shown at sign-up. It's how you sign in again or reconnect, and it can't be recovered yet.</p>`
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
