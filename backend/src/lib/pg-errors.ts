/**
 * A UNIQUE VIOLATION ON ONE NAMED INDEX, from wherever it surfaces.
 *
 * THE CHAIN IS WALKED, not just the top error, because who wraps a driver
 * error is a fact about a dependency version rather than about the caller:
 * drizzle wraps the `postgres.js` error in a `DrizzleQueryError` whose own
 * `code` is undefined. A check that read only the outer object would go
 * quietly false — a 500 and a lost race instead of the caller's 409.
 *
 * The INDEX NAME is matched as well as the code, so an unrelated unique
 * violation on the same table is not reported as the one the caller handles.
 * (Moved here from `data/auth.ts` so a second repository can use it: an
 * exported function in `src/data/` must take a `DataContext` first.)
 */
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";

export function isUniqueViolation(error: unknown, index: string): boolean {
  return isNamedViolation(error, UNIQUE_VIOLATION, index);
}

/**
 * A FOREIGN KEY VIOLATION (23503) ON ONE NAMED CONSTRAINT, matched as
 * `isUniqueViolation` matches: a row that went away under a write which
 * names it, when the caller knows what that means.
 */
export function isForeignKeyViolation(error: unknown, constraint: string): boolean {
  return isNamedViolation(error, FOREIGN_KEY_VIOLATION, constraint);
}

function isNamedViolation(error: unknown, code: string, name: string): boolean {
  for (let cursor = error, depth = 0; cursor != null && depth < 5; depth += 1) {
    const pg = cursor as {
      code?: unknown;
      constraint_name?: unknown;
      constraint?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    const named =
      pg.constraint_name === name ||
      pg.constraint === name ||
      (typeof pg.message === "string" && pg.message.includes(name));
    if (pg.code === code && named) return true;
    cursor = pg.cause;
  }
  return false;
}

/**
 * A CHECK VIOLATION (SQLSTATE 23514), from wherever it surfaces, with the
 * constraint it NAMES — a CHECK constraint, or a trigger that raised with
 * `USING CONSTRAINT = '…'` (drizzle/0135's tree and members-only guards).
 * `undefined` when the error is not one; `null` when it is one without a name.
 * The cause chain is walked as `isUniqueViolation` walks it.
 */
export function checkViolationConstraint(error: unknown): string | null | undefined {
  for (let cursor = error, depth = 0; cursor != null && depth < 5; depth += 1) {
    if (typeof cursor !== "object") return undefined;
    const pg = cursor as { code?: unknown; constraint_name?: unknown; constraint?: unknown; cause?: unknown };
    if (pg.code === "23514") {
      const name = pg.constraint_name ?? pg.constraint;
      return typeof name === "string" && name !== "" ? name : null;
    }
    cursor = pg.cause;
  }
  return undefined;
}

/**
 * THE SQLSTATE of a Postgres error, from wherever it surfaces — the cause
 * chain walked as `isUniqueViolation` walks it. `undefined` for anything that
 * carries none. For a route that maps a function's own `RAISE ... USING
 * ERRCODE` to its answer (`app_join_group_chat`: 42501, P0002).
 */
export function sqlStateOf(error: unknown): string | undefined {
  for (let cursor = error, depth = 0; cursor != null && depth < 5; depth += 1) {
    if (typeof cursor !== "object") return undefined;
    const pg = cursor as { code?: unknown; cause?: unknown };
    if (typeof pg.code === "string" && /^[0-9A-Z]{5}$/.test(pg.code)) return pg.code;
    cursor = pg.cause;
  }
  return undefined;
}
