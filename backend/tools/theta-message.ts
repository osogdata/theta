/**
 * A MESSAGE FROM THETA to a list of people: a bell row and a push, under
 * Theta's name and logo, that opens a path on Theta (`thetaMessage`). The work
 * is in src/modules/notifications/theta-message.ts; this file reads argv,
 * reads the list and prints.
 *
 *   pnpm theta:message --users <file> --text "<sentence>" --href /grupper/<id> [--yes]
 *
 * `<file>` holds user ids, one per line (blank lines and `#` comments are
 * skipped). Without `--yes` it is a dry run: it checks the input, prints what
 * it would send and to how many, and sends nothing.
 *
 * Runs on the OWNER connection (DATABASE_ADMIN_URL, `withSystemData`), in one
 * transaction. The pushes are queued through pg-boss after the commit, so the
 * job queue is started send-only (no workers, no schedules) and stopped again.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { closeSystemData, withSystemData } from "../src/data/notifications.ts";
import {
  sendThetaMessage,
  thetaMessageProblem,
  type ThetaMessageInput,
} from "../src/modules/notifications/theta-message.ts";
import { startNotificationJobs, stopNotificationJobs } from "../src/modules/notifications/worker.ts";

const USAGE =
  'usage: theta-message --users <file> --text "<sentence>" --href /path/on/theta [--yes]';

const { values } = parseArgs({
  options: {
    users: { type: "string" },
    text: { type: "string" },
    href: { type: "string" },
    yes: { type: "boolean", default: false },
  },
});
if (!values.users || values.text === undefined || !values.href) {
  console.error(USAGE);
  process.exit(1);
}

const userIds: number[] = [];
for (const [i, raw] of readFileSync(values.users, "utf8").split("\n").entries()) {
  const line = raw.trim();
  if (line === "" || line.startsWith("#")) continue;
  if (!/^[0-9]{1,19}$/.test(line)) {
    console.error(`theta-message: line ${i + 1} is not a user id: ${JSON.stringify(line)}`);
    process.exit(1);
  }
  userIds.push(Number(line));
}

const input: ThetaMessageInput = { userIds: [...new Set(userIds)], text: values.text, href: values.href };
const problem = thetaMessageProblem(input);
if (problem) {
  console.error(`theta-message: ${problem}`);
  process.exit(1);
}

console.log(`theta-message: "Theta: ${input.text.trim()}"`);
console.log(`  link        ${input.href}`);
console.log(`  recipients  ${input.userIds.length}`);
if (!values.yes) {
  console.log("  dry run: nothing sent (add --yes to send)");
  process.exit(0);
}

await startNotificationJobs({ work: false, schedule: false });
try {
  const written = await withSystemData((ctx) => sendThetaMessage(ctx, input));
  console.log(`  written     ${written} (fewer than the recipients: bots, or the switch is off)`);
} finally {
  await stopNotificationJobs();
  await closeSystemData();
}
// Something the imports open (a pool or a timer) keeps the event loop alive
// after the work is done; on prod the first send hung here until killed.
process.exit(0);
