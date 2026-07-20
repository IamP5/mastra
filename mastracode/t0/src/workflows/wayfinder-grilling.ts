/**
 * wayfinder-grilling — Mastra-native port of the jd-harness workflow: drain a
 * wayfinder map's frontier GRILLING tickets into a RATIFICATION PACKET —
 * grilling without the human in the seat (spec-loop Scope B shape).
 *
 * HITL contract (spec-loop): exactly ONE human checkpoint, at the end — this
 * workflow writes NOTHING to docs/, the tracker, or the map except claiming
 * each ticket (assignee). It returns recommendations; the invoking session
 * presents them to the human and, on ratification, resolves per Wayfinding
 * operations (resolution comment, close, Decisions-so-far pointer, fog
 * graduation). On rejection: unclaim, post the panel's findings as a comment,
 * leave the ticket open.
 *
 * Pattern (bun.com/blog/bun-in-rust): work → parallel([review, review]) →
 * apply. The grill panel produces grounded objections, an advocate drafts the
 * recommendation, then two SPLIT-CONTEXT refuters (they see ONLY the question
 * + recommendation, never the advocate's reasoning, and must assume it is
 * wrong) drive revision rounds (cap 2; standing refutations become recorded
 * dissent). A failed or degenerate reviser (< 300 chars) never destroys the
 * advocate's recommendation.
 *
 * Model delegation: opus = judgment (advocate, refuters, reviser) · sonnet =
 * exploration (frontier, panel notes, grill lenses) · haiku = mechanical
 * (claim).
 */
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';

import { agentCall, parallelAgents, wfLog, wfPhase } from './runner.js';
import {
  buildRepoContext,
  frontierSchema,
  frontierTicketSchema,
  terminalSchema,
  type FrontierTicket,
} from './shared.js';

export const wayfinderGrillingMeta = {
  name: 'wayfinder-grilling',
  description:
    'Drain a wayfinder map frontier of grilling tickets into a ratification packet: lensed grill panel, advocate recommendation, two split-context refuters, revision rounds — no writes except the claim',
  whenToUse:
    'A wayfinder map has open wayfinder:grilling tickets and the human wants AFK recommendations to ratify at one checkpoint',
  phases: [
    { title: 'Frontier', detail: 'open + unblocked + unassigned grilling sub-issues, map order' },
    { title: 'Context', detail: 'condense map + ADR index + decisions-so-far into panel notes' },
    { title: 'Grill', detail: 'per ticket: lensed panel attacks the proposed default' },
    { title: 'Review', detail: 'advocate drafts, two split-context refuters, revise (cap 2)' },
  ],
} as const;

const DEFAULT_MAX_TICKETS = 99;
const REVISE_ROUNDS = 2;
/** Below this length a "revised" recommendation is a degenerate placeholder. */
const DEGENERATE_RECOMMENDATION_LENGTH = 300;

const CHECKPOINT =
  'Present to the human. Ratified → resolution comment + close + Decisions-so-far pointer + fog graduation. Rejected → remove assignee, post findings as a comment, leave open.';

/**
 * The five grill lenses. Adapted from the jd originals: repo-specific stack
 * and LGPD bindings are generalized to what the target repo's own docs define
 * (t0-init seeds AGENTS.md, the ADR index, and the PRD they point at).
 */
const LENSES = [
  'domain consistency: vocabulary and behavior vs the ADR index, the PRD, and decisions already on the map',
  'scope: the tracer-bullet MVP cut; hidden scope and gold-plating',
  "technical feasibility in this repo's documented stack (read AGENTS.md and the ADR index for what the stack actually is)",
  'edge cases and failure modes across the domain lifecycles the map and PRD describe',
  'security, privacy, and regulatory compliance: identity, external integrations, personal data',
] as const;

// ---------------------------------------------------------------------------
// Structured-output schemas (zod ports of the jd JSON schemas)
// ---------------------------------------------------------------------------

const objectionSchema = z.object({
  severity: z.enum(['red', 'yellow']),
  objection: z.string(),
  proposedResolution: z.string(),
  grounding: z.string().describe('ADR/PRD/doc/map citation; taste-only is invalid — return nothing instead'),
});
type Objection = z.infer<typeof objectionSchema>;

const objectionsSchema = z.object({ objections: z.array(objectionSchema) });

const recommendationSchema = z.object({
  recommendation: z
    .string()
    .describe('the recommended option per sub-decision in the ticket, stated as decisions to ratify'),
  rationale: z.string().describe('cited grounding per sub-decision (ADR/PRD/doc/research)'),
  unresolvedForHuman: z
    .array(z.string())
    .describe(
      'sub-decisions where grounding genuinely runs out — pure preference or missing external facts. Batch for the checkpoint; never guess.',
    ),
});
type Recommendation = z.infer<typeof recommendationSchema>;

const refutationSchema = z.object({
  refuted: z.boolean().describe('true only for a grounded, decision-changing flaw'),
  strongestObjection: z.string(),
  grounding: z.string(),
});
type Refutation = z.infer<typeof refutationSchema>;

// ---------------------------------------------------------------------------
// Workflow input + loop state
// ---------------------------------------------------------------------------

const inputSchema = z.object({
  map: z.number().int().describe('wayfinder map issue number (required)'),
  ticket: z.number().int().optional().describe('grill a single ticket instead of the whole frontier'),
  maxTickets: z.number().int().positive().optional().describe('cap on tickets grilled this run (default 99)'),
  dryRun: z.boolean().optional().describe('list the frontier only; claim nothing'),
  repo: z.string().optional().describe('owner/name override; defaults to the checked-out repository'),
});

const recommendationEntrySchema = z.object({
  ticket: z.number(),
  title: z.string(),
  recommendation: z.string(),
  rationale: z.string(),
  unresolvedForHuman: z.array(z.string()),
  dissent: z.array(z.string()),
  yellows: z.array(z.string()),
});

const loopStateSchema = z.object({
  map: z.number(),
  repo: z.string().optional(),
  todo: z.array(frontierTicketSchema),
  index: z.number(),
  notes: z.string(),
  recommendations: z.array(recommendationEntrySchema),
  done: z.boolean(),
  terminal: terminalSchema.optional(),
});
type LoopState = z.infer<typeof loopStateSchema>;

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

const frontierStep = createStep({
  id: 'frontier',
  description: 'open + unblocked + unassigned grilling sub-issues of the map, in map order',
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
        ? `Fetch issue #${inputData.ticket} from ${repo.name} (gh issue view ${inputData.ticket}${repo.flag} --json number,title,body,labels,assignees). Confirm it carries the wayfinder:grilling label and has no assignee; if either check fails, return an empty tickets list. Otherwise return it as the single ticket.`
        : `Find the frontier GRILLING tickets of wayfinder map #${inputData.map} on ${repo.name}.
1. gh api graphql sub-issues query for issue ${inputData.map} — { repository(owner:"<owner>", name:"<name>") { issue(number:${inputData.map}) { subIssues(first:50) { nodes { number state } } } } }${repo.graphqlHint}. Keep OPEN sub-issues, in this order (map order).
2. For each: gh issue view <n>${repo.flag} --json number,title,body,labels,assignees and gh api repos/${repo.apiPath}/issues/<n> --jq .issue_dependencies_summary.blocked_by
3. Keep only: label wayfinder:grilling, no assignees, blocked_by count 0.
Return them in map order with full bodies.`,
      { label: 'frontier', schema: frontierSchema, modelTier: 'sonnet' },
    );
    const todo = frontier ? frontier.tickets.slice(0, max) : [];
    wfLog(`frontier: ${todo.length} grilling ticket(s) takeable`);

    const state: LoopState = {
      map: inputData.map,
      repo: inputData.repo,
      todo,
      index: 0,
      notes: '',
      recommendations: [],
      done: false,
    };
    if (!todo.length) {
      return { ...state, done: true, terminal: { signal: 'NO GRILLING TICKETS', recommendations: [] } };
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

const panelContextStep = createStep({
  id: 'panel-context',
  description: 'condense map + ADR index + PRD decisions into ~1 page of panel notes, computed once',
  inputSchema: loopStateSchema,
  outputSchema: loopStateSchema,
  execute: async ({ inputData }) => {
    if (inputData.done || inputData.terminal) return inputData;
    const repo = buildRepoContext(inputData.repo);

    wfPhase('Context');
    const notes = await agentCall(
      `Condense panel context (~1 page) for grilling decisions on this project. Read and distill:
- the wayfinder map body: gh issue view ${inputData.map}${repo.flag} --json body (Destination, Notes, Decisions so far — decisions already made BIND the panel)
- docs/adr/index.md — every ADR as a one-liner with status (accepted vs draft)
- the project PRD in docs/ (the map's Destination names it) — the decision-status legend and any "Open decisions" section only
- docs/grilling-agenda.md, if it exists — items marked already-resolved (they must not be re-litigated)
Return dense markdown notes a grill panel can cite: vocabulary, binding decisions, draft-ADR defaults, resolved items.`,
      { label: 'panel-notes', modelTier: 'sonnet' },
    );
    return { ...inputData, notes: notes ?? '(panel notes unavailable — the panel-notes agent failed; ground objections directly in the repo docs)' };
  },
});

/** One ticket per iteration: claim → 5-lens grill panel → advocate → refute/revise (cap 2). */
const grillTicketStep = createStep({
  id: 'grill-ticket',
  description: 'lensed grill panel, advocate recommendation, two split-context refuters, revision rounds',
  inputSchema: loopStateSchema,
  outputSchema: loopStateSchema,
  execute: async ({ inputData }) => {
    const state = inputData;
    if (state.done || state.terminal) return { ...state, done: true };
    const t = state.todo[state.index];
    if (!t) return { ...state, done: true };

    const repo = buildRepoContext(state.repo);
    const tag = `#${t.number}`;
    const recommendations = [...state.recommendations];
    const advance = (): LoopState => ({
      ...state,
      recommendations,
      index: state.index + 1,
      done: state.index + 1 >= state.todo.length,
    });

    // claim before any work — the ONLY tracker write this workflow makes
    await agentCall(`Run: gh issue edit ${t.number}${repo.flag} --add-assignee @me — then reply "claimed".`, {
      label: `claim:${tag}`,
      effort: 'low',
      modelTier: 'haiku',
    });

    wfPhase('Grill');
    const panels = await parallelAgents(
      LENSES.map(
        (lens, i) => () =>
          agentCall(
            `Grill this wayfinder decision through ONE lens only: ${lens}.
Attack the ticket's proposed default — wrong, missing, or under-specified. Ground every objection in the panel notes, the ticket's cited sources (read them from the repo if needed), or the map's decisions; return NO objection rather than an ungrounded one. red = would change the decision; yellow = worth noting at ratification.

Panel notes:
${state.notes}

Ticket ${tag} — ${t.title}
${t.body}`,
            { label: `grill:${tag}:${i}`, schema: objectionsSchema, modelTier: 'sonnet' },
          ),
      ),
    );
    const objections: Objection[] = panels
      .filter((p): p is NonNullable<typeof p> => Boolean(p))
      .flatMap(p => p.objections);
    const redCount = objections.filter(o => o.severity === 'red').length;
    wfLog(`${tag}: panel returned ${redCount} red / ${objections.length} objections`);

    wfPhase('Review');
    const advocateRec = await agentCall(
      `You are the advocate. Converge this wayfinder grilling ticket on a recommended option per sub-decision, resolving the panel's red objections (adjust the default where an objection stands; defend it with citations where it doesn't). Sub-decisions that are pure human preference or need missing external facts go in unresolvedForHuman — never guess those.

Panel notes:
${state.notes}

Ticket ${tag} — ${t.title}
${t.body}

Panel objections:
${JSON.stringify(objections, null, 1)}`,
      { label: `advocate:${tag}`, schema: recommendationSchema, modelTier: 'opus' },
    );
    if (!advocateRec) {
      // per-ticket skip — the drain continues with the next ticket
      wfLog(`${tag}: advocate failed — skipping ticket`);
      return advance();
    }
    let rec: Recommendation = advocateRec;

    // Split-context adversarial review: refuters see ONLY question + recommendation.
    let dissent: Refutation[] = [];
    for (let round = 1; round <= REVISE_ROUNDS; round++) {
      const currentRec = rec;
      const refutations = (
        await parallelAgents(
          [0, 1].map(
            k => () =>
              agentCall(
                `Adversarial review of a decision recommendation. Assume it is WRONG. You see only the question and the recommendation — not its author's reasoning. Find the strongest grounded refutation: check it against the repo's ADRs (docs/adr/), the PRD, and the map's prior decisions (gh issue view ${state.map}${repo.flag} --json body) yourself. refuted=true only for a grounded, decision-changing flaw; internal-consistency nitpicks are yellow-grade — refuted=false.

Question (ticket ${tag} — ${t.title}):
${t.body}

Recommendation:
${currentRec.recommendation}

Unresolved-for-human (do not refute these — they are already flagged):
${currentRec.unresolvedForHuman.join('; ') || 'none'}`,
                { label: `refute:${tag}:r${round}.${k}`, schema: refutationSchema, modelTier: 'opus' },
              ),
          ),
        )
      )
        .filter((r): r is Refutation => Boolean(r))
        .filter(r => r.refuted);
      if (!refutations.length) {
        dissent = [];
        break;
      }
      wfLog(`${tag}: review round ${round} — ${refutations.length} refutation(s)`);
      dissent = refutations;
      if (round === REVISE_ROUNDS) break; // standing refutations become recorded dissent
      const revised = await agentCall(
        `Revise this recommendation to answer the refutations — adjust where they stand, rebut with citations where they don't. Keep unresolvedForHuman honest.

Panel notes:
${state.notes}

Ticket ${tag} — ${t.title}
${t.body}

Current recommendation:
${JSON.stringify(rec, null, 1)}

Refutations:
${JSON.stringify(refutations, null, 1)}`,
        { label: `revise:${tag}:r${round}`, schema: recommendationSchema, modelTier: 'opus' },
      );
      // schema validation can't catch a degenerate placeholder ("test") —
      // sanity-gate length, and never let a failed reviser destroy the
      // advocate's recommendation: keep the prior rec, dissent stands.
      if (!revised || revised.recommendation.length < DEGENERATE_RECOMMENDATION_LENGTH) {
        wfLog(`${tag}: reviser failed or degenerate — keeping prior recommendation, dissent stands`);
        break;
      }
      rec = revised;
    }

    recommendations.push({
      ticket: t.number,
      title: t.title,
      recommendation: rec.recommendation,
      rationale: rec.rationale,
      unresolvedForHuman: rec.unresolvedForHuman,
      dissent: dissent.map(d => `${d.strongestObjection} (${d.grounding})`),
      yellows: objections.filter(o => o.severity === 'yellow').map(o => `${o.objection} (${o.grounding})`),
    });
    wfLog(
      `${tag}: recommendation ready (${rec.unresolvedForHuman.length} unresolved-for-human, ${dissent.length} standing dissent)`,
    );
    return advance();
  },
});

const finishStep = createStep({
  id: 'finish',
  description: 'assemble the ratification packet with the single-checkpoint handoff',
  inputSchema: loopStateSchema,
  outputSchema: terminalSchema,
  execute: async ({ inputData }) => {
    if (inputData.terminal) return inputData.terminal;
    // The invoking session now holds the single human checkpoint: present each
    // entry; on ratification resolve per Wayfinding operations; on rejection
    // unclaim + comment findings.
    return {
      signal: inputData.recommendations.length ? 'RATIFICATION PACKET READY' : 'NO RECOMMENDATIONS PRODUCED',
      checkpoint: CHECKPOINT,
      recommendations: inputData.recommendations,
    };
  },
});

export const wayfinderGrillingWorkflow = createWorkflow({
  id: 'wayfinder-grilling',
  description: wayfinderGrillingMeta.description,
  inputSchema,
  outputSchema: terminalSchema,
})
  .then(frontierStep)
  .then(panelContextStep)
  .dowhile(grillTicketStep, async ({ inputData }) => !inputData.done)
  .then(finishStep)
  .commit();
