import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The repository chokepoint, enforced.
 *
 * Nothing outside `src/db` and `src/data` may reach the database directly.
 * A route that imports a table can write a query with no viewer, and that
 * query will silently succeed — it just returns whatever RLS allows, which for
 * an unset `app.user_id` is "public groups only". Fails closed, but silently,
 * and the next person "fixes" it with the admin connection.
 *
 * This test is the convention's teeth. It is deliberately a test rather than
 * an eslint rule: the project has no eslint config, and a rule nobody runs in
 * CI enforces nothing. `pnpm test` is already the gate.
 *
 * TO ADD A REPOSITORY: put it in `src/data/`, export it from
 * `src/data/index.ts`, and this passes. There is no other correct move — if
 * you are about to add a path to the exemption list, you are about to
 * reintroduce PR #107.
 */

/** Import specifiers no file outside the data layer may name. */
const FORBIDDEN = [
  /^drizzle-orm/,
  /^postgres$/,
  /db\/schema/,
  /db\/client/,
  /db\/rls/,
];

/**
 * `src/db/visibility.ts` is exempt from the "forbidden" list as a TARGET —
 * anything may read the predicate's documentation — but importing it outside
 * the data layer means somebody is building a query out there, so it is
 * checked too.
 */
const VISIBILITY = /db\/visibility/;

const ALLOWED_PREFIXES = ["src/db/", "src/data/"];

/**
 * There are no exemptions.
 *
 * There used to be exactly one. `src/etl/target.ts` — the Discourse→Theta
 * migration's connection file — opened its own `postgres` client on
 * `DATABASE_ADMIN_URL`, because the migration wrote posts into secret groups
 * and messages into conversations with no viewer, which every RLS read policy
 * rejects. It was safe only because the ETL was an offline CLI the serving
 * process could not reach, and a second test in this file existed to keep that
 * true: nothing on the request path could import `src/etl/`, and no other file
 * under it could open a connection.
 *
 * The cutover has run and the ETL is deleted (CONVENTIONS.md says how to recover it
 * from git history), so the carve-out and its guard test went with it. The rule
 * is now absolute: `src/db` and `src/data` are the only directories that may
 * name a table, a client, or `postgres`. Do not write the next exemption — put
 * the repository in `src/data/` instead.
 */

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.name.endsWith(".ts")) yield full;
  }
}

const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*["']([^"']+)["']/g;
const DYNAMIC_RE = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

function importsOf(source: string): string[] {
  const found: string[] = [];
  for (const re of [IMPORT_RE, DYNAMIC_RE]) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(source)) !== null) {
      if (match[1]) found.push(match[1]);
    }
  }
  return found;
}

describe("repository chokepoint", () => {
  it("keeps raw table access inside src/db and src/data", async () => {
    const violations: string[] = [];

    for await (const file of walk("src")) {
      const rel = relative(".", file).replaceAll("\\", "/");
      if (ALLOWED_PREFIXES.some((p) => rel.startsWith(p))) continue;

      const source = await readFile(file, "utf8");
      for (const specifier of importsOf(source)) {
        const bad =
          FORBIDDEN.some((re) => re.test(specifier)) || VISIBILITY.test(specifier);
        if (bad) violations.push(`${rel} imports ${specifier}`);
      }
    }

    expect(
      violations,
      "Everything outside src/data must get its rows from a repository " +
        "function that takes the viewer as its first argument. See src/data/README.md.",
    ).toEqual([]);
  });

  /**
   * THE BYPASSRLS ESCAPE HATCH, FENCED OFF (S3-sec)
   *
   * `withSystemData` in src/data/notifications.ts opens a transaction on the
   * OWNER connection — table owner, BYPASSRLS, no `app.user_id`. Everything it
   * hands out is unfiltered, and it is re-exported through the barrel as
   * `notificationsRepo.withSystemData`, so any module that already imports the
   * barrel is one identifier away from an unfiltered read.
   *
   * That is CORRECT for a background job: a digest that ran with a null viewer
   * would silently stop mentioning the private group somebody actually reads
   * (see the note on the function itself). It is never correct in a request
   * handler, where there IS a viewer and `request.data()` pins it.
   *
   * No route uses it today. This test is what keeps that true, and it names
   * the whole request path rather than just `src/routes` — a handler that
   * reached it through a helper in `src/http` or `src/auth` would be the same
   * hole with an extra hop.
   *
   * TO RUN SOMETHING UNFILTERED: put it in a job under
   * `src/modules/notifications/`, suffix the repository function `ForJob`, and
   * call it from the queue. If you are about to add a path to the list below,
   * you are about to serve a request from the connection RLS cannot see.
   */
  it("keeps the BYPASSRLS system context out of the request path", async () => {
    const REQUEST_PATH = ["src/routes/", "src/http/", "src/auth/"];
    /**
     * The jobs are the reason it exists, `src/data` is where it is declared,
     * and `src/db` owns the owner connection it is built on — that directory
     * is already fenced by the first test in this file, which stops anything
     * outside `src/db` and `src/data` importing `db/client` at all.
     */
    const ALLOWED = [
      "src/db/",
      "src/data/",
      "src/modules/notifications/",
      "src/index.ts",
    ];
    const SYSTEM_CONTEXT = /\bwith(?:System|Admin)Data\b|\badminClient\b/;

    const violations: string[] = [];
    for await (const file of walk("src")) {
      const rel = relative(".", file).replaceAll("\\", "/");
      const inRequestPath = REQUEST_PATH.some((p) => rel.startsWith(p));
      const allowed = ALLOWED.some((p) => rel === p || rel.startsWith(p));
      if (!inRequestPath && allowed) continue;

      const source = await readFile(file, "utf8");
      for (const [i, line] of source.split("\n").entries()) {
        // A comment explaining the rule is not a use of it.
        const code = line.replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, "");
        if (SYSTEM_CONTEXT.test(code)) violations.push(`${rel}:${i + 1} ${line.trim()}`);
      }
    }

    expect(
      violations,
      "withSystemData() runs on the OWNER connection: BYPASSRLS, no viewer, " +
        "no backstop. A request handler must use request.data(), which pins " +
        "the viewer to the transaction.",
    ).toEqual([]);
  });

  it("exports every repository module from the barrel", async () => {
    const barrel = await readFile("src/data/index.ts", "utf8");
    const modules = (await readdir("src/data"))
      .filter((f) => f.endsWith(".ts") && f !== "index.ts");

    const missing = modules.filter((m) => !barrel.includes(`./${m}`));
    expect(
      missing,
      "A repository nobody can import from src/data/index.ts invites a " +
        "deep import that bypasses the barrel.",
    ).toEqual([]);
  });

  it("makes every repository take a context as its first parameter", async () => {
    const offenders: string[] = [];
    for (const file of await readdir("src/data")) {
      if (!file.endsWith(".ts") || file === "index.ts" || file === "context.ts") continue;
      const source = await readFile(join("src/data", file), "utf8");
      const re = /export\s+(?:async\s+)?function\s+(\w+)\s*\(\s*([^),]*)/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(source)) !== null) {
        const [, name, firstParam = ""] = match;
        if (!/^ctx\b/.test(firstParam.trim())) {
          offenders.push(`src/data/${file}: ${name}(${firstParam.trim()}…)`);
        }
      }
    }
    expect(
      offenders,
      "Every exported repository function takes `ctx: DataContext` first. " +
        "That is what makes 'forgetting the viewer' unrepresentable.",
    ).toEqual([]);
  });

  /**
   * ONE BLOCK, HOWEVER IT IS ASKED FOR (OSO-2339, D7). `putBlock` ends the
   * contact and the requests, but their bell rows are the notifications
   * module's, so a caller of `putBlock` alone would leave the blocked person
   * a row for a request that is gone. `blockUser` does both.
   */
  it("reaches usersRepo.putBlock only through blockUser", async () => {
    const ALLOWED = ["src/data/", "src/modules/users/block.ts"];
    const callers: string[] = [];
    for await (const file of walk("src")) {
      const rel = relative(".", file).replaceAll("\\", "/");
      if (ALLOWED.some((p) => rel.startsWith(p))) continue;
      const source = await readFile(file, "utf8");
      for (const [i, line] of source.split("\n").entries()) {
        if (/\bputBlock\s*\(/.test(line)) callers.push(`${rel}:${i + 1} ${line.trim()}`);
      }
    }
    expect(callers, "Block through blockUser (src/modules/users/block.ts), not usersRepo.putBlock.").toEqual([]);
  });
});
