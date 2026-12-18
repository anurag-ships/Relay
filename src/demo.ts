import type { openDb } from "./db.js";
import { RelayError } from "./errors.js";
import type { LeadStatus } from "./schema.js";
import type { Relay } from "./service.js";

/* A Pro account filled with made-up leads, for directory reviewers and walkthrough videos.
   Created by `npm run accounts -- demo <email>`. Names are invented and addresses use example.com. */

const DAY = 86_400;

interface DemoLead {
  name: string;
  email: string;
  need: string;
  budget: string;
  source: string;
  /** Days ago they got in touch, and (if replied, won or lost) days ago that was recorded. */
  age: number;
  status?: LeadStatus;
  statusAge?: number;
  note?: string;
}

const LEADS: DemoLead[] = [
  { name: "Meera Shah", email: "meera@example.com", need: "New website for a pottery studio", budget: "$2,000–5,000", source: "referral", age: 24, status: "won", statusAge: 18, note: "Signed. Starts next month." },
  { name: "Tom Becker", email: "tom@example.com", need: "Logo refresh", budget: "Under $2,000", source: "instagram", age: 20, status: "lost", statusAge: 15, note: "Went with someone cheaper." },
  { name: "Lina Ortiz", email: "lina@example.com", need: "Brand identity for a café", budget: "$2,000–5,000", source: "linkedin", age: 16, status: "won", statusAge: 9, note: "Deposit paid." },
  { name: "Sam Doyle", email: "sam@example.com", need: "Landing page for a course", budget: "$2,000–5,000", source: "linkedin", age: 11, status: "replied", statusAge: 8, note: "Sent a quote for $2,400." },
  { name: "Asha Rao", email: "asha@example.com", need: "Online shop redesign", budget: "Over $5,000", source: "website", age: 9, status: "replied", statusAge: 5, note: "Asked for two references." },
  { name: "Priya Nair", email: "priya@example.com", need: "Website and booking page for a yoga studio", budget: "$2,000–5,000", source: "linkedin", age: 4 },
  { name: "Daniel Kim", email: "daniel@example.com", need: "Pitch deck design", budget: "Under $2,000", source: "website", age: 2 },
  { name: "Ines Costa", email: "ines@example.com", need: "Packaging for a tea brand", budget: "Over $5,000", source: "instagram", age: 1 },
];

const FEEDBACK = [
  { rating: "5", best: "The live critique", more: "Yes" },
  { rating: "4", best: "The pricing exercise", more: "Yes" },
  { rating: "3", best: "Meeting other freelancers", more: "Maybe" },
];

export async function createDemoAccount(relay: Relay, db: ReturnType<typeof openDb>, email: string) {
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new RelayError(400, "Give the demo account an email address.");
  const lower = email.trim().toLowerCase();
  // Reading any account first also creates the tables on a new database.
  let exists = true;
  try {
    await relay.setPlan(lower, "pro");
  } catch (err) {
    if (!(err instanceof RelayError) || err.status !== 404) throw err;
    exists = false;
  }
  if (exists) throw new RelayError(409, "An account with that email already exists. Use a separate address for the demo, such as you+demo@yourdomain.com.");

  const account = await relay.createAccount({ name: "Demo studio", email: lower });
  await relay.setPlan(account.id, "pro");

  const enquiries = await relay.createForm(
    {
      title: "Project enquiries",
      description: "Tell us about your project. We usually reply within a day.",
      lead_form: true,
      fields: [
        { id: "name", type: "short_text", label: "Your name", required: true },
        { id: "email", type: "email", label: "Email", required: true },
        { id: "need", type: "long_text", label: "What do you need?", required: true },
        { id: "budget", type: "single_choice", label: "Rough budget", options: ["Under $2,000", "$2,000–5,000", "Over $5,000"] },
      ],
    },
    {},
    account.id,
  );
  const at = Math.floor(Date.now() / 1000);
  for (const l of LEADS) {
    const { response } = await relay.addLead(
      enquiries.id,
      {
        answers: { name: l.name, email: l.email, need: l.need, budget: l.budget },
        source: l.source,
        status: l.status,
        note: l.note,
        received_at: new Date((at - l.age * DAY) * 1000).toISOString(),
      },
      account.id,
    );
    if (l.statusAge !== undefined) {
      await db.execute({ sql: "UPDATE responses SET status_at = ? WHERE id = ?", args: [at - l.statusAge * DAY, response.id] });
    }
  }
  // The last two leads are the ones the creator hasn't seen yet.
  await db.execute({
    sql: `UPDATE form_reads SET last_seq = (SELECT rowid FROM responses WHERE form_id = ? ORDER BY rowid DESC LIMIT 1 OFFSET 2) WHERE form_id = ?`,
    args: [enquiries.id, enquiries.id],
  });

  const feedback = await relay.createForm(
    {
      title: "Workshop feedback",
      description: "Three quick questions about Saturday's workshop.",
      fields: [
        { id: "rating", type: "rating", label: "How was the workshop?", required: true },
        { id: "best", type: "short_text", label: "What was most useful?" },
        { id: "more", type: "single_choice", label: "Would you come again?", options: ["Yes", "Maybe", "No"] },
      ],
    },
    {},
    account.id,
  );
  for (const f of FEEDBACK) await relay.submit(feedback.id, f, "newsletter");

  return { account_id: account.id, key: account.key, forms: [enquiries.id, feedback.id], leads: LEADS.length };
}
