/* Search and AI-assistant discoverability: the public FAQ, structured data (JSON-LD), sitemap.xml and llms.txt.
   The FAQ shown on the home page and the FAQPage structured data come from the same list, so they never drift. */

import { PRICING } from "../plans.js";
import { REPO_URL } from "./pages.js";
import { USE_CASES, type UseCase } from "./use-cases.js";

export const SITE_NAME = "Relay";
/** "Relay" alone is ambiguous on the web; the MCP server and structured data also use this name. */
export const SITE_ALT_NAME = "Relay Forms";
export const SITE_DESCRIPTION =
  "Lead forms you set up by asking Claude or ChatGPT. Get an email for every new enquiry, track each lead, and ask your assistant who's still waiting for a reply.";
export const HOME_TITLE = "Relay · Lead forms that make sure every enquiry gets a reply";
/** The MCP tools, in the order people meet them. */
export const TOOL_NAMES = [
  "create_form",
  "update_form",
  "list_forms",
  "get_form",
  "get_responses",
  "summarize_responses",
  "export_responses",
  "close_form",
  "update_lead",
  "add_lead",
  "follow_ups",
  "email_alerts",
];
export const OG_IMAGE_PATH = "/assets/og.png";
export const OG_IMAGE_SIZE = { width: 1200, height: 630 };

export interface SiteInfo {
  host: string;
  baseUrl: string;
  /** Hosted Relay: free accounts with a monthly response limit. */
  hosted?: { monthlyResponses: number };
}

export interface Faq {
  q: string;
  a: string;
}

export function faqs(s: SiteInfo): Faq[] {
  const list: Faq[] = [
    {
      q: "What is Relay?",
      a: "Relay (also called Relay Forms) makes lead forms for freelancers, agencies and coaches. You set one up by asking your AI assistant, share one link, and every enquiry becomes a lead you can track: new, replied, won or lost. Relay emails you about each new lead, and your assistant can tell you who's still waiting for a reply. It connects to Claude, ChatGPT and other assistants through MCP, the Model Context Protocol.",
    },
    {
      q: "Can I create a form with ChatGPT or Claude?",
      a: `Yes. Add ${s.baseUrl}/mcp as a custom connector in Claude, ChatGPT or any MCP client and sign in. Then ask for a form, for example: "Make an enquiry form for my design studio: name, email, budget and what they need. Email me when someone fills it in." Your assistant creates it and gives you a link to share.`,
    },
    {
      q: "How do I hear about new leads?",
      a: "Ask your assistant to email you about new leads and confirm your address from the email Relay sends. After that, every new enquiry arrives in your inbox with the lead's answers. You can also ask your assistant \"who's waiting for a reply?\" at any time.",
    },
    {
      q: "Does Relay message my leads?",
      a: "No. Relay never contacts the people who fill in your forms. Your assistant can draft replies from their answers, but you send them yourself.",
    },
    {
      q: "Is Relay free?",
      a: s.hosted
        ? `Yes, for one lead form. The hosted version at ${s.host} is free for 1 lead form and up to ${s.hosted.monthlyResponses} responses a month. Pro is $${PRICING.pro.monthly} a month and adds email alerts, lead tracking on every form and unlimited responses. Relay is also open source under the MIT licence, so you can run your own copy with every feature.`
        : "Yes. Relay is open source under the MIT licence and free to run on your own server, or on Vercel with a free Turso database.",
    },
    {
      q: "Does Relay use AI on its servers?",
      a: "No. Relay never calls an AI model. Your own assistant does the thinking. Relay stores the answers, keeps each lead's status and calculates counts exactly, so the numbers your assistant reports come from the database, not a guess.",
    },
    {
      q: "Can I host Relay myself?",
      a: "Yes. Deploy it to Vercel with one click and a free Turso database, or run it with Docker on your own server. A self-hosted Relay has every feature and no limits, and your data stays in your own database.",
    },
    {
      q: "Who can see the answers?",
      a: "Only the form's creator, through their connected assistant, email alerts and CSV exports. Form pages are kept out of search engines, and Relay never sells data or shows ads.",
    },
  ];
  if (s.hosted) {
    list.push({
      q: "What if I lose my account key?",
      a: `Your account key is shown once when you sign up, so save it in a password manager. If you lose it, go to ${s.baseUrl}/recover and enter your email: you'll get a link that gives you a new key. Your forms and leads stay; the old key stops working.`,
    });
  }
  return list;
}

/** JSON-LD for the home page. Safe to place inside a <script> element: "<" is escaped. */
export function homeJsonLd(s: SiteInfo): string {
  const home = `${s.baseUrl}/`;
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${home}#website`,
        name: SITE_NAME,
        alternateName: SITE_ALT_NAME,
        url: home,
      },
      {
        "@type": "SoftwareApplication",
        "@id": `${home}#app`,
        name: SITE_NAME,
        alternateName: SITE_ALT_NAME,
        description: SITE_DESCRIPTION,
        url: home,
        image: `${s.baseUrl}${OG_IMAGE_PATH}`,
        applicationCategory: "BusinessApplication",
        applicationSubCategory: "Form builder",
        operatingSystem: "Web",
        isAccessibleForFree: true,
        license: "https://opensource.org/licenses/MIT",
        offers: s.hosted
          ? [
              { "@type": "Offer", name: "Free", price: "0", priceCurrency: "USD" },
              { "@type": "Offer", name: "Pro", price: String(PRICING.pro.monthly), priceCurrency: "USD", url: `${s.baseUrl}/pricing` },
            ]
          : { "@type": "Offer", price: "0", priceCurrency: "USD" },
        sameAs: [REPO_URL],
        featureList: [
          "Create lead and enquiry forms by talking to Claude, ChatGPT or any MCP client",
          "Email alert for every new lead",
          "Lead status (new, replied, won, lost) and notes",
          "Follow-up list: who is waiting for a reply, longest first",
          "Source links to see which channel brings clients",
          "Add leads from DMs, calls and referrals",
          "A next-step button such as Book a call after submitting",
          "CSV export",
          "Open source (MIT): host it yourself on Vercel or with Docker",
        ],
      },
      {
        "@type": "FAQPage",
        "@id": `${home}#faq`,
        mainEntity: faqs(s).map((f) => ({
          "@type": "Question",
          name: f.q,
          acceptedAnswer: { "@type": "Answer", text: f.a },
        })),
      },
    ],
  };
  return JSON.stringify(graph).replace(/</g, "\\u003c");
}

/** Breadcrumbs for the use-case index (no use case) or one use-case page. */
export function useCaseJsonLd(baseUrl: string, uc?: UseCase): string {
  const items = [
    { name: SITE_NAME, url: `${baseUrl}/` },
    { name: "Use cases", url: `${baseUrl}/for` },
    ...(uc ? [{ name: uc.name, url: `${baseUrl}/for/${uc.slug}` }] : []),
  ];
  const data = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: it.url })),
  };
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

/** Public, indexable pages. Forms, review pages and sign-in pages are private and stay out. */
export function sitemapXml(baseUrl: string, hosted = false): string {
  const paths = ["/", ...(hosted ? ["/pricing"] : []), "/for", ...USE_CASES.map((u) => `/for/${u.slug}`), "/terms", "/privacy", "/refunds", "/help", "/contact"];
  const urls = paths.map((p) => `  <url><loc>${baseUrl}${p}</loc></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** llms.txt (llmstxt.org): a plain summary of the site for AI assistants and crawlers. */
export function llmsTxt(s: SiteInfo): string {
  const tools = TOOL_NAMES;
  return [
    `# ${SITE_NAME} (${SITE_ALT_NAME})`,
    "",
    `> ${SITE_NAME} makes lead forms for freelancers, agencies and coaches, set up by asking an AI assistant (Claude, ChatGPT or any MCP client). Every enquiry becomes a lead with a status (new, replied, won, lost), the creator gets an email for each new lead, and the assistant can list who is still waiting for a reply and which channel brings clients. Relay is open source and never calls an AI model: the assistant does the thinking, and Relay stores the data and calculates the numbers.`,
    "",
    "## Connect",
    "",
    `- MCP connector URL: ${s.baseUrl}/mcp (OAuth sign-in${s.hosted ? "; free accounts available" : ""})`,
    `- Tools: ${tools.join(", ")}`,
    "",
    "## Questions",
    "",
    ...faqs(s).flatMap((f) => [`### ${f.q}`, "", f.a, ""]),
    "## Use cases",
    "",
    ...USE_CASES.map((u) => `- [${u.name}](${s.baseUrl}/for/${u.slug}): ${u.summary}`),
    "",
    "## Links",
    "",
    `- [Home](${s.baseUrl}/): what Relay does and how to start`,
    ...(s.hosted ? [`- [Pricing](${s.baseUrl}/pricing): Free and Pro plans`] : []),
    `- [Help](${s.baseUrl}/help): connecting an assistant, example requests and troubleshooting`,
    `- [Source code](${REPO_URL}): MIT licence, setup guide, Docker and Vercel deploy`,
    `- [Agent-forms spec](${s.baseUrl}/spec): how assistants read a Relay form`,
    `- [Terms](${s.baseUrl}/terms), [Privacy](${s.baseUrl}/privacy), [Cancellation and refunds](${s.baseUrl}/refunds) and [Contact](${s.baseUrl}/contact)`,
    "",
  ].join("\n");
}
