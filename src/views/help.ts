import { FREE_LIMITS } from "../plans.js";
import { h } from "./html.js";
import { layout } from "./layout.js";
import { REPO_URL, social } from "./pages.js";

/* /help: the documentation page that assistant directories link to (setup, examples, troubleshooting).
   /plans: what each plan includes, with no prices or buy button. Messages shown inside an assistant
   link here, because assistant directories don't allow links to a page that sells an upgrade. */

export const EXAMPLE_PROMPTS = [
  "Make an enquiry form for my design studio: name, email, what they need and their budget.",
  "Give me a link to that form for my LinkedIn profile.",
  "Who should I reply to today?",
  "I replied to Asha and sent a quote. Update the lead.",
  "Add a lead: Ravi messaged me on Instagram about a logo.",
  "Which channel brought me the most clients this month?",
  "Export my enquiries as a spreadsheet.",
];

const TOOL_HELP: [string, string][] = [
  ["create_form", "makes a form and gives you its link and a message to share"],
  ["update_form", "changes a form's title, questions or settings"],
  ["close_form", "stops a form taking answers; it can't be reopened"],
  ["list_forms", "lists your forms and how many answers are new"],
  ["get_form", "shows one form, and makes a link that records where people came from"],
  ["get_responses", "reads individual answers, and marks them as seen"],
  ["summarize_responses", "counts and averages for a form"],
  ["export_responses", "gives a CSV download link that works for 15 minutes"],
  ["follow_ups", "lists who is waiting for a reply and which channel brings clients"],
  ["update_lead", "records that a lead is new, replied, won or lost, with a note"],
  ["add_lead", "adds someone who reached you another way, such as a DM or a call"],
  ["email_alerts", "turns an email for each new lead on or off"],
];

export function helpPage(o: { host: string; baseUrl: string; hosted: boolean; contactEmail?: string }): string {
  const signIn = o.hosted
    ? h`<p>Relay's <b>Allow</b> page opens. Choose <b>Create a free account</b>, or sign in with your account key if you have one. A new account's key is shown once, so save it in a password manager.</p>`
    : h`<p>Relay's <b>Allow</b> page opens. Paste this Relay's owner key and press Allow.</p>`;
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Help</p>
  <h1 class="display">Set up Relay and get your first lead.</h1>
  <p class="lede">Relay makes lead forms you run by chatting with your assistant. You ask for a form and share its link; Relay keeps each enquiry and tells you who still needs a reply.</p>
</section>
<div class="legal">
  <section>
    <h2>Connect your assistant</h2>
    <p>You need this address:</p>
    <p><code class="keybox">${o.baseUrl}/mcp</code></p>
    <p><b>Claude:</b> open <b>Customize → Connectors → Add custom connector</b> and paste the address.</p>
    <p><b>ChatGPT:</b> open <b>Plugins</b>, press the plus button, choose <b>Add custom MCP server</b> and paste the address. Your plan or workspace may need to allow custom servers.</p>
    <p><b>Other assistants:</b> any MCP client that supports remote servers with OAuth sign-in works with the same address.</p>
    ${signIn}
  </section>
  <section>
    <h2>Things to ask</h2>
    ${EXAMPLE_PROMPTS.map((p) => h`<p>“${p}”</p>`)}
  </section>
  <section>
    <h2>What Relay can do</h2>
    ${TOOL_HELP.map(([name, text]) => h`<p><span class="mono">${name}</span>: ${text}.</p>`)}
    <p>Relay never messages your leads. Your assistant can help you write a reply, and you send it.</p>
  </section>
  <section>
    <h2>If something doesn't work</h2>
    <p><b>The assistant can't connect.</b> Check that the address starts with https and ends in <span class="mono">/mcp</span>, then remove the connector and add it again.</p>
    ${
      o.hosted
        ? h`<p><b>You lost your account key.</b> Get a new one at <a href="/recover">${o.host}/recover</a> with the email on your account. The old key stops working and connected assistants are signed out.</p>
    <p><b>A form says it isn't taking responses.</b> It was closed, it passed its closing date or limit, or a free account reached its monthly limit. Ask your assistant “list my forms” to see which.</p>
    <p><b>A feature isn't available.</b> It may not be in your account's plan. See <a href="/plans">what each plan includes</a>.</p>`
        : h`<p><b>You lost the owner key.</b> It's in this Relay's environment settings as <span class="mono">RELAY_OWNER_KEY</span>.</p>
    <p><b>A form says it isn't taking responses.</b> It was closed, or it passed its closing date or response limit. Ask your assistant “list my forms” to see which.</p>`
    }
    <p><b>Lead emails don't arrive.</b> Open the confirmation email and press its button first; the link works for 24 hours. Then check your spam folder. Alerts cover lead forms only.</p>
    <p><b>The assistant uses the wrong form.</b> Name the form in your request, or say “use Relay” if you have several form tools connected.</p>
  </section>
  <section>
    <h2>Your data</h2>
    <p>You can export your responses at any time by asking your assistant. The <a href="/privacy">privacy policy</a> says what is stored, for how long, and how to have it deleted.</p>
  </section>
  <section>
    <h2>Still stuck?</h2>
    <p>${
      o.contactEmail
        ? h`Email <a href="mailto:${o.contactEmail}">${o.contactEmail}</a> and say which assistant you use and what you asked it. Never send your account key.`
        : h`See the <a href="/contact">contact page</a>.`
    } Relay is open source: <a href="${REPO_URL}" rel="noopener noreferrer">read the code</a>.</p>
  </section>
</div>`;
  return layout({
    title: "Help and setup · Relay",
    description: "How to connect Relay to Claude, ChatGPT or any MCP client, what to ask it, and how to fix common problems.",
    body,
    host: o.host,
    social: social(o.baseUrl, "/help"),
  });
}

export function plansPage(o: { host: string; baseUrl: string; monthlyResponses: number }): string {
  const body = h`
<section class="form-head">
  <p class="eyebrow"><span class="dot"></span>Plans</p>
  <h1 class="display">What each plan includes.</h1>
  <p class="lede">Every account can make forms, share them and read the answers. This is where the plans differ.</p>
</section>
<div class="legal">
  <section>
    <h2>Free</h2>
    <p>Lead tracking (status, notes and follow-ups) on ${String(FREE_LIMITS.leadForms)} form, and any number of other forms.</p>
    <p>${String(o.monthlyResponses)} responses a month across all forms. At the limit, forms pause until the next month; nothing already collected is lost.</p>
    <p>A small “Made with Relay” badge on forms.</p>
  </section>
  <section>
    <h2>Pro</h2>
    <p>Lead tracking on every form, and no monthly response limit.</p>
    <p>An email for each new lead.</p>
    <p>Adding leads who got in touch another way, such as a DM, a call or a referral.</p>
    <p>No badge.</p>
  </section>
  <section>
    <h2>Both</h2>
    <p>CSV export, source links, summaries and the follow-up list are the same on both plans. Questions? See <a href="/help">help</a> or <a href="/contact">contact us</a>.</p>
  </section>
</div>`;
  return layout({
    title: "What each plan includes · Relay",
    description: "What Relay's Free and Pro plans include: lead forms, responses, email alerts and added leads.",
    body,
    host: o.host,
    social: social(o.baseUrl, "/plans"),
  });
}
