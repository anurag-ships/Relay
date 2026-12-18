import { loadConfig, loadDotEnv } from "../config.js";
import { openDb } from "../db.js";
import { createDemoAccount } from "../demo.js";
import { RelayError } from "../errors.js";
import { createRelay } from "../service.js";

/* Operator tool for hosted accounts. Uses the database in .env (or the environment), so point it
   at production (RELAY_DB_URL / TURSO_*) to act on the live site.
     npm run accounts -- plan <email-or-account-id> pro|free   move an account to a plan
     npm run accounts -- demo <email>                          create a Pro account with sample leads (for
                                                               directory reviewers) and print its key once
   Until payments set plans automatically, run this after someone pays (and "free" if they cancel). */

loadDotEnv();
const [command, who, plan] = process.argv.slice(2);
const usage = "Usage: npm run accounts -- plan <email-or-account-id> pro|free\n       npm run accounts -- demo <email>";

const config = loadConfig();
const db = openDb(config.dbUrl, config.dbAuthToken);
const relay = createRelay(db, config.baseUrl, { hosted: true });

try {
  if (command === "plan" && who && (plan === "pro" || plan === "free")) {
    const r = await relay.setPlan(who, plan);
    console.log(`${r.account_id} is now on ${r.plan === "pro" ? "Pro" : "Free"}.`);
  } else if (command === "demo" && who) {
    const r = await createDemoAccount(relay, db, who);
    console.log(`Demo account ${r.account_id} is ready on Pro with ${r.leads} sample leads.`);
    console.log(`Database: ${config.dbUrl.split("?")[0]}`);
    console.log(`Account key (shown once, save it now): ${r.key}`);
  } else {
    console.error(usage);
    process.exit(1);
  }
} catch (err) {
  console.error(err instanceof RelayError ? err.message : err);
  process.exit(1);
}
