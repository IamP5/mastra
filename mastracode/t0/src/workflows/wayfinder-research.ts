/**
 * wayfinder-research — Mastra-native port of the jd-harness workflow: drain a
 * wayfinder map's frontier RESEARCH tickets AFK.
 *
 * Pattern (bun.com/blog/bun-in-rust): while (task = todo.pop()) { result =
 * work(task); feedback = parallel([review, review]); apply(feedback) } — the
 * reviewers get a SPLIT context (claim + source only, never the researcher's
 * reasoning) and are told to assume the claim is wrong. Skeptic dissent
 * DOWNGRADES verdicts to UNVERIFIED — it never deletes claims.
 *
 * Research tickets are AFK by the wayfinder contract, so this workflow fully
 * resolves them: OKF research doc + index line, commit of ONLY those files
 * (never stash/reset), resolution comment, close, Decisions-so-far pointer on
 * the map, and fog graduation when a fog entry explicitly names this outcome
 * as its trigger (the one sanctioned way this workflow may create issues).
 *
 * Model delegation: opus = judgment (plan, skeptics) · sonnet = exploration
 * and writing (frontier, researchers, record, fog) · haiku = mechanical
 * (claim). `skipVerify: true` skips the skeptic pass for a cheap/fast drain.
 */
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';

import { agentCall, parallelAgents, pipelineMap, wfLog, wfPhase } from './runner.js';
import {
  buildRepoContext,
  frontierSchema,
  frontierTicketSchema,
  terminalSchema,
} from './shared.js';

export const wayfinderResearchMeta = {
  name: 'wayfinder-research',
  description:
    'Drain a wayfinder map frontier of research tickets: parallel primary-source research, two split-context skeptics per load-bearing claim, OKF research doc, close with evidence',
  whenToUse: 'A wayfinder map has open wayfinder:research tickets to resolve AFK',
  phases: [
    { title: 'Frontier', detail: 'open + unblocked + unassigned research sub-issues, map order' },
    { title: 'Research', detail: 'per ticket: plan angles, parallel primary-source researchers' },
    { title: 'Verify', detail: 'two split-context skeptics per load-bearing claim' },
    { title: 'Record', detail: 'OKF doc + index + commit, resolve ticket, update map' },
  ],
} as const;

const DEFAULT_MAX_TICKETS = 99;

// ---------------------------------------------------------------------------
// Structured-output schemas (zod ports of the jd JSON schemas)
// ---------------------------------------------------------------------------

const planSchema = z.object({
  angles: z.array(
    z.object({
      question: z.string().describe('one investigable sub-question'),
      sources: z
        .array(z.string())
        .describe('candidate PRIMARY sources (official docs URLs, spec, law text)'),
    }),
  ),
});

const claimSchema = z.object({
  claim: z.string().describe('one atomic factual claim'),
  verdict: z
    .enum(['VERIFIED', 'ABSENT', 'UNVERIFIED'])
    .describe('ABSENT = the capability/fact is confirmed NOT to exist in the source'),
  sourceUrl: z.string().describe('the primary source that owns this claim'),
  quote: z.string().describe('short quote or precise pointer grounding the verdict'),
  loadBearing: z.boolean().describe('true if a wrong answer here changes a decision downstream'),
});
type Claim = z.infer<typeof claimSchema>;

const findingsSchema = z.object({ claims: z.array(claimSchema) });

const refutationSchema = z.object({
  refuted: z.boolean(),
  reason: z.string().describe('what the source actually says, cited'),
});
type Refutation = z.infer<typeof refutationSchema>;

const recordSchema = z.object({
  docPath: z.string(),
  commit: z.string(),
  gist: z.string().describe('the one-line answer appended to Decisions so far'),
});

const fogSchema = z.object({ actions: z.array(z.string()) });

/** A claim as recorded: possibly downgraded with skeptic dissent attached. */
const finalClaimSchema = z.looseObject({
  claim: z.string(),
  verdict: z.string(),
  sourceUrl: z.string(),
  quote: z.string(),
  loadBearing: z.boolean(),
  dissent: z.string().optional(),
});
type FinalClaim = z.infer<typeof finalClaimSchema>;

// ---------------------------------------------------------------------------
// Workflow input + loop state
// ---------------------------------------------------------------------------

const inputSchema = z.object({
  map: z.number().int().describe('wayfinder map issue number (required)'),
  ticket: z.number().int().optional().describe('resolve a single ticket instead of the whole frontier'),
  maxTickets: z.number().int().positive().optional().describe('cap on tickets resolved this run (default 99)'),
  dryRun: z.boolean().optional().describe('list the frontier only; claim nothing'),
  skipVerify: z.boolean().optional().describe('skip the adversarial skeptic pass for a cheap/fast drain'),
  repo: z.string().optional().describe('owner/name override; defaults to the checked-out repository'),
});

const resolvedEntrySchema = z.looseObject({
  ticket: z.number(),
  title: z.string(),
  docPath: z.string().optional(),
  commit: z.string().optional(),
  gist: z.string().optional(),
  fogActions: z.array(z.string()),
});

const loopStateSchema = z.object({
  map: z.number(),
  repo: z.string().optional(),
  skipVerify: z.boolean(),
  todo: z.array(frontierTicketSchema),
  index: z.number(),
  resolved: z.array(resolvedEntrySchema),
  done: z.boolean(),
  terminal: terminalSchema.optional(),
});
type LoopState = z.infer<typeof loopStateSchema>;

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

const frontierStep = createStep({
  id: 'frontier',
  description: 'open + unblocked + unassigned research sub-issues of the map, in map order',
  inputSchema,
  outputSchema: loopStateSchema,
  execute: async ({ inputData }) => {
    if (typeof inputData.map !== 'number') {
      throw new Error('args.map (wayfinder map issue number) is required');
    }
    const repo = buildRepoContext(inputData.repo);
    const max = inputData.maxTickets ?? DEFAULT_MAX_TICKETS;

    wfPhase('Frontier');
    const frontier = await agentCall(
      inputData.ticket
        ? `Fetch issue #${inputData.ticket} from ${repo.name} (gh issue view ${inputData.ticket}${repo.flag} --json number,title,body,labels,assignees). Confirm it carries the wayfinder:research label and has no assignee; if either check fails, return an empty tickets list. Otherwise return it as the single ticket.`
        : `Find the frontier RESEARCH tickets of wayfinder map #${inputData.map} on ${repo.name}.
1. gh api graphql sub-issues query for issue ${inputData.map} — { repository(owner:"<owner>", name:"<name>") { issue(number:${inputData.map}) { subIssues(first:50) { nodes { number state } } } } }${repo.graphqlHint}. Keep OPEN sub-issues, in this order (map order).
2. For each: gh issue view <n>${repo.flag} --json number,title,body,labels,assignees and gh api repos/${repo.apiPath}/issues/<n> --jq .issue_dependencies_summary.blocked_by
3. Keep only: label wayfinder:research, no assignees, blocked_by count 0.
Return them in map order with full bodies.`,
      { label: 'frontier', schema: frontierSchema, modelTier: 'sonnet' },
    );
    const todo = frontier ? frontier.tickets.slice(0, max) : [];
    wfLog(`frontier: ${todo.length} research ticket(s) takeable`);

    const state: LoopState = {
      map: inputData.map,
      repo: inputData.repo,
      skipVerify: inputData.skipVerify ?? false,
      todo,
      index: 0,
      resolved: [],
      done: false,
    };
    if (!todo.length) {
      return { ...state, done: true, terminal: { signal: 'NO RESEARCH TICKETS', resolved: [] } };
    }
    if (inputData.dryRun) {
      return {
        ...state,
        done: true,
        terminal: { signal: 'DRY RUN', frontier: todo.map(t => ({ number: t.number, title: t.title })) },
      };
    }
    return state;
  },
});

/** One ticket per iteration: claim → plan angles → parallel researchers → skeptics → record → fog. */
const researchTicketStep = createStep({
  id: 'research-ticket',
  description: 'parallel primary-source research, skeptic verification, OKF record, ticket resolution',
  inputSchema: loopStateSchema,
  outputSchema: loopStateSchema,
  execute: async ({ inputData }) => {
    const state = inputData;
    if (state.done || state.terminal) return { ...state, done: true };
    const t = state.todo[state.index];
    if (!t) return { ...state, done: true };

    const repo = buildRepoContext(state.repo);
    const tag = `#${t.number}`;
    const resolved = [...state.resolved];
    const advance = (): LoopState => ({
      ...state,
      resolved,
      index: state.index + 1,
      done: state.index + 1 >= state.todo.length,
    });

    // claim before any work — concurrent sessions skip assigned tickets
    await agentCall(`Run: gh issue edit ${t.number}${repo.flag} --add-assignee @me — then reply "claimed".`, {
      label: `claim:${tag}`,
      effort: 'low',
      modelTier: 'haiku',
    });

    wfPhase('Research');
    const plan = await agentCall(
      `Split this wayfinder research ticket into 2-4 independently investigable angles, each with candidate PRIMARY sources (official provider docs, spec text, law text — never blog posts about them). The ticket body already names sources and required outputs; honor them.

Ticket ${tag} — ${t.title}

${t.body}`,
      { label: `plan:${tag}`, schema: planSchema, modelTier: 'opus' },
    );
    if (!plan) {
      wfLog(`${tag}: plan agent failed — skipping ticket`);
      return advance();
    }

    const findings = await parallelAgents(
      plan.angles.map(
        (a, i) => () =>
          agentCall(
            `Research ONE angle of a verification question against PRIMARY sources only. Fetch the official docs with your available web tooling (web fetch/search tools, or curl via the shell); follow every claim to the source that owns it. Distinguish VERIFIED (source states it) / ABSENT (source confirms the capability or fact does NOT exist) / UNVERIFIED (docs are silent or ambiguous — never guess). Quote the grounding line for each claim.

Angle: ${a.question}
Candidate sources: ${a.sources.join(', ')}

Parent ticket for context (do not investigate the other angles):
${t.title}
${t.body}`,
            { label: `research:${tag}:${i}`, schema: findingsSchema, modelTier: 'sonnet' },
          ),
      ),
    );
    const claims: Claim[] = findings
      .filter((f): f is NonNullable<typeof f> => Boolean(f))
      .flatMap(f => f.claims);
    wfLog(`${tag}: ${claims.length} claims from ${plan.angles.length} angles`);

    let final: FinalClaim[] = claims;
    if (!state.skipVerify) {
      wfPhase('Verify');
      // Split-context adversarial review: skeptics see ONLY the claim +
      // source, never the researcher's reasoning, and are told to assume it
      // is wrong. Both must fail to refute. Only load-bearing claims get
      // skeptics.
      const verified = await pipelineMap(claims, async c => {
        if (!c.loadBearing) return { claim: c, refutations: [] as Refutation[] };
        const skeptics = await parallelAgents(
          [0, 1].map(
            k => () =>
              agentCall(
                `Adversarial verification. Assume the following claim is WRONG and try to refute it by independently checking the primary source yourself (fetch it — do not trust the claim's quote). A claim marked ABSENT means "the source confirms this does not exist" — refute it by finding the capability documented.

Claim (verdict: ${c.verdict}): ${c.claim}
Source: ${c.sourceUrl}

refuted=true only with cited evidence; refuted=false if the source genuinely supports the claim.`,
                { label: `skeptic:${tag}:${k}`, schema: refutationSchema, modelTier: 'opus' },
              ),
          ),
        );
        return {
          claim: c,
          refutations: skeptics.filter((r): r is Refutation => Boolean(r)).filter(r => r.refuted),
        };
      });
      // downgrade refuted claims to UNVERIFIED with the dissent — never delete
      final = verified.map(({ claim, refutations }) =>
        refutations.length
          ? { ...claim, verdict: 'UNVERIFIED', dissent: refutations.map(r => r.reason).join(' | ') }
          : claim,
      );
      const downgraded = final.filter(c => c.dissent).length;
      wfLog(`${tag}: verify done — ${downgraded} claim(s) downgraded by skeptics`);
    }

    wfPhase('Record');
    const rec = await agentCall(
      `Record and resolve wayfinder research ticket ${tag} ("${t.title}") of map #${state.map} on ${repo.name}. Adversarially verified findings (dissent = a skeptic's standing refutation; treat those claims as unsettled):

${JSON.stringify(final, null, 1)}

Steps — follow the repo's OKF bundle rules (.t0-code/knowledge.md) exactly:
1. Write docs/research/<short-slug>.md: YAML frontmatter (type: Research, title, description, tags, timestamp from \`date -Iseconds\`), then the question, method (primary sources + adversarial verification), a findings table (claim | verdict | source), each dissent, and an "Implications" section naming what this unblocks (read the ticket body's "Unblocks" line).
2. Add the doc to docs/research/index.md following its existing listing style.
3. Run .t0-code/knowledge/okf-check.sh — must pass.
4. git add ONLY those two files and commit ("docs(research): <slug> — resolves #${t.number}"). NEVER run git stash, git reset, or any git command touching other files.
5. gh issue comment ${t.number}${repo.flag} — the resolution: the answer in 3-6 sentences, the VERIFIED/ABSENT/UNVERIFIED tallies, a link to the doc. Then gh issue close ${t.number}${repo.flag}.
6. Append to the map's "## Decisions so far" (gh issue view ${state.map}${repo.flag} --json body, edit, gh issue edit ${state.map}${repo.flag} --body-file …): "- [${t.title}](<the ticket's issue URL>) — <one-line gist>". Change nothing else in the map body.

Ticket body for context:
${t.body}`,
      { label: `record:${tag}`, schema: recordSchema, modelTier: 'sonnet' },
    );
    if (!rec) {
      wfLog(`${tag}: record agent failed — ticket left claimed+open for manual resolution`);
      return advance();
    }

    const fog = await agentCall(
      `Wayfinder fog-graduation check for map #${state.map} on ${repo.name}. Research ticket ${tag} ("${t.title}") just resolved: ${rec.gist}

Read the map body's "## Not yet specified" section (gh issue view ${state.map}${repo.flag} --json body). ONLY IF a fog entry explicitly names this ticket's outcome as its trigger AND the outcome fired (e.g. "only if the research finds the status is NOT queryable"), graduate it: create the new ticket as a child issue (gh issue create with the right wayfinder:<type> label; link as sub-issue: POST repos/${repo.apiPath}/issues/${state.map}/sub_issues -F sub_issue_id=<database id from gh api repos/${repo.apiPath}/issues/<n> --jq .id>; wire any blocked_by edge the same way via issues/<child>/dependencies/blocked_by), and remove that fog line from the map body. If no trigger fired — the common case — do nothing. Report each action taken, or ["none"].`,
      { label: `fog:${tag}`, schema: fogSchema, modelTier: 'sonnet' },
    );
    resolved.push({ ticket: t.number, title: t.title, ...rec, fogActions: fog ? fog.actions : ['fog agent failed'] });
    wfLog(`${tag}: resolved — ${rec.gist}`);
    return advance();
  },
});

const finishStep = createStep({
  id: 'finish',
  description: 'map the drain state to the terminal {signal} output',
  inputSchema: loopStateSchema,
  outputSchema: terminalSchema,
  execute: async ({ inputData }) => {
    if (inputData.terminal) return inputData.terminal;
    return {
      signal: inputData.resolved.length ? 'RESOLVED' : 'NO TICKETS RESOLVED',
      resolved: inputData.resolved,
    };
  },
});

export const wayfinderResearchWorkflow = createWorkflow({
  id: 'wayfinder-research',
  description: wayfinderResearchMeta.description,
  inputSchema,
  outputSchema: terminalSchema,
})
  .then(frontierStep)
  .dowhile(researchTicketStep, async ({ inputData }) => !inputData.done)
  .then(finishStep)
  .commit();
