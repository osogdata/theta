import { config } from "../../config.ts";

/**
 * LINEAR, FOR TURNING FEEDBACK INTO AN ISSUE
 *
 * A port of `discourse-plugin/lib/theta/linear_client.rb`. Three operations,
 * one GraphQL endpoint: create an issue, upload an attachment to Linear so it
 * lives on the issue, and read issues' workflow states back for the sync.
 *
 * WHY ATTACHMENTS ARE RE-UPLOADED RATHER THAN LINKED. A Theta upload URL is
 * only reachable to someone with a Theta session, and protected media is not
 * reachable at all without one. An issue whose screenshots 403 for whoever
 * picks it up is an issue without screenshots, so the bytes are copied to
 * Linear's own asset store and the markdown points there.
 *
 * FAILURE SHAPES, AND WHY THEY DIFFER. `createIssue` and `issueState` are the
 * operation the admin asked for, so they surface. `uploadFile` is best-effort
 * and returns null: a screenshot that would not copy must not stop the issue
 * from being created, and the description falls back to naming the URL.
 * `issueState` and `issueStates` also swallow: one deleted issue must not abort a
 * bulk sync.
 */

const ENDPOINT = "https://api.linear.app/graphql";

/**
 * Linear is not fast, and neither is a file upload to its asset store.
 *
 * EXPORTED BECAUSE A SECOND PLACE HAS TO KNOW IT. `POST /admin/feedbacks/
 * {id}/linear-issue` claims the row before it calls out here (drizzle/0022),
 * and the claim's takeover window has to be LONGER than the slowest legitimate
 * conversation with Linear, or a slow request would have its claim stolen
 * mid-create. That window is computed from this number and the attachment
 * bound, so raising either one cannot silently invalidate the other.
 */
export const LINEAR_CALL_TIMEOUT_MS = 30_000;

const GRAPHQL_TIMEOUT_MS = LINEAR_CALL_TIMEOUT_MS;

/**
 * Issue numbers per `issueStates` request. The sync used to read one issue
 * per request (543 issues every 15 minutes on prod, 2026-12) and ran into
 * Linear's hourly request limit; batched, the same pass is six requests.
 */
export const ISSUE_STATES_BATCH = 100;

/** "OSO-123" → team key and number; null for anything else. */
export function parseIssueIdentifier(identifier: string): { team: string; number: number } | null {
  const match = /^([A-Za-z0-9]+)-(\d+)$/.exec(identifier);
  if (!match) return null;
  const number = Number(match[2]);
  return Number.isSafeInteger(number) ? { team: match[1]!.toUpperCase(), number } : null;
}
const UPLOAD_TIMEOUT_MS = LINEAR_CALL_TIMEOUT_MS;

export class LinearError extends Error {}

export interface LinearIssue {
  id: string;
  identifier: string;
  url: string;
}

export interface LinearClient {
  readonly configured: boolean;
  createIssue(input: {
    title: string;
    description: string;
  }): Promise<LinearIssue>;
  /** The asset URL to embed, or null on any failure. */
  uploadFile(input: {
    filename: string;
    contentType: string;
    data: Buffer;
  }): Promise<string | null>;
  /**
   * Many issues' states in as few requests as Linear allows: one per
   * `ISSUE_STATES_BATCH` identifiers, filtered by team key and number. The
   * map holds every identifier Linear answered for; one it did not (deleted,
   * moved to another team, not of the `KEY-123` shape) is absent, and the
   * caller may ask `issueState` for it. `null` when Linear could not be
   * asked at all, so the caller does NOT fall back to one request per issue
   * just when Linear is refusing requests.
   */
  issueStates(identifiers: readonly string[]): Promise<Map<string, string | null> | null>;
  /** The issue's state, or null when it cannot be read. */
  issueState(
    id: string,
  ): Promise<{ identifier: string; stateType: string | null } | null>;
  /**
   * An existing issue, by identifier ("OSO-123") or UUID, for linking a
   * feedback to it. `null` when Linear has no such issue; THROWS
   * `LinearError` when Linear cannot be asked — the two must not look alike,
   * or an outage would read as "no such issue".
   */
  findIssue(
    id: string,
  ): Promise<(LinearIssue & { stateType: string | null }) | null>;
  /** Post a markdown comment on an issue. Answers the comment's id. Throws. */
  createComment(input: { issueId: string; body: string }): Promise<string>;
}

interface Logger {
  error(obj: Record<string, unknown>, msg: string): void;
}

/**
 * The unconfigured client. Every call throws rather than returning a fake
 * success — the ROUTE is responsible for checking `configured` first and
 * answering 422, exactly as the controller's `client.configured?` guard did.
 */
const UNCONFIGURED: LinearClient = {
  configured: false,
  createIssue() {
    return Promise.reject(new LinearError("Linear er ikke konfigureret"));
  },
  uploadFile() {
    return Promise.resolve(null);
  },
  issueStates() {
    return Promise.resolve(null);
  },
  issueState() {
    return Promise.resolve(null);
  },
  findIssue() {
    return Promise.reject(new LinearError("Linear er ikke konfigureret"));
  },
  createComment() {
    return Promise.reject(new LinearError("Linear er ikke konfigureret"));
  },
};

async function graphql(
  apiKey: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        // Linear takes the personal API key raw in Authorization — no
        // "Bearer" prefix. With one it answers 400 on every call.
        authorization: apiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(GRAPHQL_TIMEOUT_MS),
    });
  } catch (err) {
    throw new LinearError(
      `Linear var ikke til at nå: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new LinearError(`Ugyldigt svar fra Linear (${response.status})`);
  }

  const parsed = body as {
    errors?: { message?: string }[];
    data?: Record<string, unknown>;
  };

  // GraphQL reports failures in the body at HTTP 200, so the errors array is
  // checked BEFORE the status — a 200 carrying errors is still a failure.
  if (parsed.errors && parsed.errors.length > 0) {
    throw new LinearError(
      parsed.errors.map((e) => e.message ?? "ukendt fejl").join("; "),
    );
  }
  if (!response.ok) throw new LinearError(`Linear svarede ${response.status}`);

  return parsed.data ?? {};
}

export function linearClient(log?: Logger): LinearClient {
  const settings = config().linear;
  if (!settings) return UNCONFIGURED;
  const { apiKey, teamId, projectId } = settings;

  return {
    configured: true,

    async createIssue({ title, description }) {
      const input: Record<string, unknown> = { teamId, title, description };
      if (projectId) input["projectId"] = projectId;

      const data = await graphql(
        apiKey,
        `mutation IssueCreate($input: IssueCreateInput!) {
           issueCreate(input: $input) {
             success
             issue { id identifier url }
           }
         }`,
        { input },
      );

      const result = data["issueCreate"] as
        | { success?: boolean; issue?: LinearIssue }
        | undefined;
      if (!result?.success || !result.issue) {
        throw new LinearError("issueCreate failed");
      }
      return result.issue;
    },

    async uploadFile({ filename, contentType, data }) {
      try {
        const meta = await graphql(
          apiKey,
          `mutation FileUpload($contentType: String!, $filename: String!, $size: Int!) {
             fileUpload(contentType: $contentType, filename: $filename, size: $size) {
               success
               uploadFile {
                 uploadUrl
                 assetUrl
                 headers { key value }
               }
             }
           }`,
          { contentType, filename, size: data.byteLength },
        );

        const fileUpload = meta["fileUpload"] as
          | {
              success?: boolean;
              uploadFile?: {
                uploadUrl: string;
                assetUrl: string;
                headers?: { key: string; value: string }[];
              };
            }
          | undefined;
        const upload = fileUpload?.uploadFile;
        if (!fileUpload?.success || !upload) return null;

        // Linear hands back the exact headers its storage signature covers.
        // They are applied ON TOP of ours, so a header it also names wins —
        // signing is over the set it chose, and overriding one invalidates it.
        const headers = new Headers({
          "content-type": contentType,
          "cache-control": "public, max-age=31536000",
        });
        for (const h of upload.headers ?? []) headers.set(h.key, h.value);

        const put = await fetch(upload.uploadUrl, {
          method: "PUT",
          headers,
          body: new Uint8Array(data),
          signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
        });
        if (!put.ok) return null;

        return upload.assetUrl;
      } catch (err) {
        log?.error(
          { err: err instanceof Error ? err.message : String(err), filename },
          "linear upload_file failed",
        );
        return null;
      }
    },

    async findIssue(id) {
      let data: Record<string, unknown>;
      try {
        data = await graphql(
          apiKey,
          `query FindIssue($id: String!) {
             issue(id: $id) { id identifier url state { type } }
           }`,
          { id },
        );
      } catch (err) {
        // Linear answers an unknown identifier with an "Entity not found"
        // GraphQL error, not a null — that one is an answer, not an outage.
        if (err instanceof LinearError && /not found/i.test(err.message)) return null;
        throw err;
      }
      const issue = data["issue"] as
        | { id?: string; identifier?: string; url?: string; state?: { type?: string } }
        | null
        | undefined;
      if (!issue?.id || !issue.identifier || !issue.url) return null;
      return {
        id: issue.id,
        identifier: issue.identifier,
        url: issue.url,
        stateType: issue.state?.type ?? null,
      };
    },

    async createComment({ issueId, body }) {
      const data = await graphql(
        apiKey,
        `mutation CommentCreate($input: CommentCreateInput!) {
           commentCreate(input: $input) { success comment { id } }
         }`,
        { input: { issueId, body } },
      );
      const result = data["commentCreate"] as
        | { success?: boolean; comment?: { id?: string } }
        | undefined;
      if (!result?.success || !result.comment?.id) {
        throw new LinearError("commentCreate failed");
      }
      return result.comment.id;
    },

    async issueStates(identifiers) {
      const byTeam = new Map<string, number[]>();
      for (const identifier of new Set(identifiers)) {
        const parsed = parseIssueIdentifier(identifier);
        if (!parsed) continue;
        byTeam.set(parsed.team, [...(byTeam.get(parsed.team) ?? []), parsed.number]);
      }

      const states = new Map<string, string | null>();
      try {
        for (const [team, numbers] of byTeam) {
          for (let i = 0; i < numbers.length; i += ISSUE_STATES_BATCH) {
            const chunk = numbers.slice(i, i + ISSUE_STATES_BATCH);
            let after: string | null = null;
            // One page holds the whole chunk; the loop is for a Linear that
            // pages smaller than it was asked to.
            for (;;) {
              const data = await graphql(
                apiKey,
                `query IssueStates($filter: IssueFilter!, $first: Int!, $after: String) {
                   issues(filter: $filter, first: $first, after: $after, includeArchived: true) {
                     nodes { identifier state { type } }
                     pageInfo { hasNextPage endCursor }
                   }
                 }`,
                {
                  // Closed issues are archived after a while; they are the
                  // ones the sync is looking for, hence includeArchived.
                  filter: { team: { key: { eq: team } }, number: { in: chunk } },
                  first: ISSUE_STATES_BATCH,
                  after,
                },
              );
              const issues = data["issues"] as
                | {
                    nodes?: { identifier?: string; state?: { type?: string } | null }[];
                    pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
                  }
                | undefined;
              for (const node of issues?.nodes ?? []) {
                if (node.identifier) states.set(node.identifier, node.state?.type ?? null);
              }
              if (!issues?.pageInfo?.hasNextPage || !issues.pageInfo.endCursor) break;
              after = issues.pageInfo.endCursor;
            }
          }
        }
      } catch (err) {
        log?.error(
          { err: err instanceof Error ? err.message : String(err), count: identifiers.length },
          "linear issue_states failed",
        );
        return null;
      }
      return states;
    },

    async issueState(id) {
      try {
        // `$id: String!` resolves either the UUID or the human identifier
        // ("OSO-42"), which is what we store.
        const data = await graphql(
          apiKey,
          `query IssueState($id: String!) {
             issue(id: $id) { id identifier state { name type } }
           }`,
          { id },
        );
        const issue = data["issue"] as
          | { identifier?: string; state?: { type?: string } }
          | null
          | undefined;
        if (!issue) return null;
        return {
          identifier: issue.identifier ?? id,
          stateType: issue.state?.type ?? null,
        };
      } catch (err) {
        log?.error(
          { err: err instanceof Error ? err.message : String(err), id },
          "linear issue_state failed",
        );
        return null;
      }
    },
  };
}

/* ------------------------------------------------------------------ tests */

let override: LinearClient | null = null;

/** Install a stub. Tests only — nothing in `src/` calls this. */
export function setLinearClient(client: LinearClient | null): void {
  override = client;
}

/** The client a route should use. */
export function currentLinearClient(log?: Logger): LinearClient {
  return override ?? linearClient(log);
}
