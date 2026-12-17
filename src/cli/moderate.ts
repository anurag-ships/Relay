import { loadConfig, loadDotEnv } from "../config.js";
import { openDb } from "../db.js";
import { RelayError } from "../errors.js";
import { createRelay } from "../service.js";

/* Operator tools for abuse reports. Uses the database in .env (or the environment), so point it at
   production (RELAY_DB_URL / TURSO_*) to act on the live site.
     npm run moderate -- reports [count]          newest reports first
     npm run moderate -- block <form-id> [reason]  take a form down (its pages say it was removed)
     npm run moderate -- unblock <form-id>         put it back                                    */

loadDotEnv();
const [command, arg, ...rest] = process.argv.slice(2);
const usage = "Usage: npm run moderate -- reports [count] | block <form-id> [reason] | unblock <form-id>";

const config = loadConfig();
const relay = createRelay(openDb(config.dbUrl, config.dbAuthToken), config.baseUrl);

try {
  if (command === "reports") {
    const reports = await relay.listReports(Number(arg) || 20);
    if (!reports.length) console.log("No reports.");
    for (const r of reports) {
      const state = !r.form_exists ? "deleted" : r.taken_down ? "taken down" : "LIVE";
      console.log(`${r.reported_at}  ${r.reason.padEnd(13)} ${state.padEnd(10)} ${r.form_id}  ${r.form_title ?? ""}`);
      if (r.details) console.log(`    ${r.details.replace(/\n/g, "\n    ")}`);
      if (r.reporter_email) console.log(`    from ${r.reporter_email}`);
    }
  } else if (command === "block" && arg) {
    const r = await relay.blockForm(arg, rest.join(" "));
    console.log(`Took down ${r.form_id}: ${r.reason}`);
    console.log(`Its link now shows "This form was removed": ${config.baseUrl}/f/${r.form_id}`);
  } else if (command === "unblock" && arg) {
    await relay.unblockForm(arg);
    console.log(`Put ${arg} back. Its own open or closed state applies again.`);
  } else {
    console.error(usage);
    process.exit(1);
  }
} catch (err) {
  console.error(err instanceof RelayError ? err.message : err);
  process.exit(1);
}
