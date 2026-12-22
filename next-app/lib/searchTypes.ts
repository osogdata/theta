/** One arm of `?types=` — the search's chips. Unset is the mixed ranking ("Alle"). */
export type SearchType = "posts" | "groups" | "events" | "users";

export function searchCursorMismatch(error: unknown): boolean {
  const e = error as { code?: string; body?: { error?: { code?: string } } } | null;
  return (e?.code ?? e?.body?.error?.code) === "cursorMismatch";
}

/**
 * What a chip asks `GET /search` for, shared by the web and the app. Comments
 * whose text matched come with the posts (OSO-1583), on "Alle" and under
 * Opslag, and people on "Alle" when `people` (OSO-1427). The server sends
 * neither kind unless `types` names it, so an installed app that cannot draw
 * them never gets one.
 */
export function searchTypesParam(type: SearchType | undefined, people: boolean): string {
  if (type === "posts") return "posts,comments";
  if (type) return type;
  return `posts,groups,events,comments${people ? ",users" : ""}`;
}

/**
 * A refusal whose error names the `types` field, whatever 4xx carries it: the
 * server answers an unknown type `validationFailed`, a 422 with
 * `error.fields[].path === "types"` (pinned in backend/test/api-v1-search.test.ts).
 * The web's `ThetaError` has the fields on itself, the app's `ApiError` in its raw body.
 */
function refusesTypes(error: unknown): boolean {
  const e = error as { status?: number; fields?: unknown; body?: { error?: { fields?: unknown } } } | null;
  const fields = e?.fields ?? e?.body?.error?.fields;
  const status = e?.status ?? 0;
  return status >= 400 && status < 500 && Array.isArray(fields) && fields.some((f: { path?: string } | null) => f?.path === "types");
}

/**
 * A SERVER OLDER THAN THE COMMENT ARM refuses `types=…,comments` with a 422
 * naming `types`. A web deploy or an app update can reach people before the
 * backend does, and the backend can be rolled back, so the search is then
 * asked once more without `comments` and that answer used. Any other failure
 * is the caller's, untouched.
 */
export async function searchWithoutCommentsIfRefused<T>(types: string, run: (types: string) => Promise<T>): Promise<T> {
  try {
    return await run(types);
  } catch (error) {
    const without = types.split(",").filter((t) => t !== "comments").join(",");
    if (without === types || without === "" || !refusesTypes(error)) throw error;
    return run(without);
  }
}
