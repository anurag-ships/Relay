import { loadConfig, loadDotEnv } from "../config.js";
import { openDb } from "../db.js";
import { RelayError } from "../errors.js";
import { createRelay } from "../service.js";

/* Operator tool for hosted accounts. Uses the database in .env (or the environment), so point it
   at production (RELAY_DB_URL / TURSO_*) to act on the live site.
     npm run accounts -- plan <email-or-account-id> pro|free   move an account to a plan
   Until payments set plans automatically, run this after someone pays (and "free" if they cancel). */

loadDotEnv();
const [command, who, plan] = process.argv.slice(2);
const usage = "Usage: npm run accounts -- plan <email-or-account-id> pro|free";

const config = loadConfig();
const relay = createRelay(openDb(config.dbUrl, config.dbAuthToken), config.baseUrl, { hosted: true });

try {
  if (command === "plan" && who && (plan === "pro" || plan === "free")) {
    const r = await relay.setPlan(who, plan);
    console.log(`${r.account_id} is now on ${r.plan === "pro" ? "Pro" : "Free"}.`);
  } else {
    console.error(usage);
    process.exit(1);
  }
} catch (err) {
  console.error(err instanceof RelayError ? err.message : err);
  process.exit(1);
}
