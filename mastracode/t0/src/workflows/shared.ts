/**
 * Schemas and helpers shared by the three t0-code workflows (ports of the
 * schema consts every jd workflow file repeated).
 */
import { z } from 'zod';

/**
 * Terminal workflow output: every exit path returns `{ signal: '...' }` plus
 * signal-specific extras (results, recommendations, checkpoint, detail, …).
 * Loose so each workflow's extras pass through unstripped — the invoking
 * session branches on `signal`.
 */
export const terminalSchema = z.looseObject({
  signal: z.string(),
});
export type Terminal = z.infer<typeof terminalSchema>;

/** Verification gate result (jd GATE). */
export const gateSchema = z.object({
  green: z.boolean(),
  tail: z.string().describe('last ~30 lines of output — pasted into evidence'),
});

/** Generic ack (jd TEXT). */
export const textSchema = z.object({
  done: z.boolean(),
  note: z.string().optional(),
});

/** A wayfinder ticket with its full body (jd FRONTIER item). */
export const frontierTicketSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string(),
});
export type FrontierTicket = z.infer<typeof frontierTicketSchema>;

/** Frontier query result (jd FRONTIER). */
export const frontierSchema = z.object({
  tickets: z.array(frontierTicketSchema),
});

/**
 * Repo addressing for prompts. The jd originals hardcoded
 * `IamP5/jd-monorepo`; t0-code targets whatever repository the session is in,
 * so prompts either carry an explicit `--repo owner/name` (when the caller
 * passed one) or rely on gh's cwd inference (`{owner}/{repo}` placeholders in
 * `gh api` paths are auto-filled from the checked-out repo).
 */
export interface RepoContext {
  /** Human-readable repo reference for prose ("On <name>: …"). */
  name: string;
  /** ` --repo owner/name` or empty — appended to gh subcommands. */
  flag: string;
  /** Path segment for `gh api repos/<apiPath>/...`. */
  apiPath: string;
  /** Hint for GraphQL queries that need explicit owner/name values. */
  graphqlHint: string;
}

export function buildRepoContext(repo: string | undefined): RepoContext {
  if (repo) {
    return {
      name: repo,
      flag: ` --repo ${repo}`,
      apiPath: repo,
      graphqlHint: `; the repository is ${repo}`,
    };
  }
  return {
    name: 'the current repository',
    flag: '',
    apiPath: '{owner}/{repo}',
    graphqlHint: '; resolve the owner and name first with gh repo view --json owner,name',
  };
}
