/**
 * implement-tickets — Mastra-native port of the jd-harness workflow of the
 * same name: drain the READY-FOR-AGENT implementation queue, the AFK
 * counterpart of /work-tickets as one continuous loop:
 *
 *   while (ticket = queue.pop()) {
 *     plan(ticket)                         // planner sizes the scope: solo, or waves
 *     for (wave of plan.waves) implement() // parallel implementers, edits only
 *     integrate()                          // team scope: wire seams, green gate, commit
 *     liveTest()                           // real client; fixer on red (cap 3)
 *     for (round of 1..10) review(); fix() // adversarial reviewer, exactFix per red
 *     verify(); close(evidence)
 *   }
 *
 * Faithfully preserved from the jd original: control flow, caps
 * (LIVE_ROUNDS=3, REVIEW_ROUNDS=10, maxTickets default 99), the wave
 * scheduler with cycle detection, carried review state (disproved /
 * claimedFixed / dissent / standingReds), split-context reviewer (generates
 * the diff itself, never sees implementer notes), the defensive patterns
 * (dead reviewer ⇒ synthetic red; dead fixer ⇒ synthesized claimedFixed so
 * persistence is judged next round), NO_NEW_ISSUES, escalation stopping the
 * whole drain, and every terminal `{signal}` output.
 *
 * Adapted for t0-code: repo-specific bindings are neutral (AGENTS.md +
 * `.t0-code/` config docs replace the jd monorepo's paths); the close step's
 * manual observation append is gone — Mastra's observational memory observes
 * automatically. The jd token-budget check (`BUDGET EXHAUSTED`) has no
 * equivalent here: Mastra workflows carry no token budget, so the drain is
 * capped by `maxTickets` alone.
 */
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';

import { agentCall, parallelAgents, wfLog, wfPhase } from './runner.js';
import {
  buildRepoContext,
  gateSchema,
  terminalSchema,
  textSchema,
  type RepoContext,
} from './shared.js';

export const implementTicketsMeta = {
  name: 'implement-tickets',
  description:
    'Drain the ready-for-agent queue: an opus planner sizes each ticket and orchestrates parallel opus implementers with disjoint file ownership, integrates and commits, live-tests as a real client, then an adversarial reviewer hands the fixer exact instructions until zero reds (cap 10), init.sh gate, close with evidence — never files new GitHub issues',
  whenToUse:
    'ready-for-agent tickets exist and the human wants the queue drained AFK with adversarial review at each step',
  phases: [
    { title: 'Baseline', detail: './init.sh must be green before any ticket' },
    { title: 'Queue', detail: 'next open + ready-for-agent + unassigned + unblocked, re-discovered each iteration' },
    { title: 'Plan', detail: 'the planner reads the issue + code and SIZES the scope', model: 'opus' },
    { title: 'Implement', detail: 'solo implementer, or parallel disjoint-file waves (edits only)', model: 'opus' },
    { title: 'Integrate', detail: 'team scope only: wire the seams, green the gate, commit', model: 'opus' },
    { title: 'Live test', detail: 'a real client exercises the change; a fixer clears reds (cap 3 rounds)', model: 'opus' },
    { title: 'Review', detail: 'adversarial reviewer on the diff, exactFix per red, fixer applies (cap 10 rounds)', model: 'opus' },
    { title: 'Verify', detail: 'full init.sh gate (+ full build when app code touched), one repair attempt' },
    { title: 'Close', detail: 'per-criterion evidence, in-progress removed' },
  ],
} as const;

const LIVE_ROUNDS = 3;
const REVIEW_ROUNDS = 10;
const DEFAULT_MAX_TICKETS = 99;

// ---------------------------------------------------------------------------
// Shared prompt fragments (adapted from the jd originals per the t0 contract)
// ---------------------------------------------------------------------------

const COMMENT_RULE_POINTER = `Comment policy (binding): read the "Comment policy (binding)" section of AGENTS.md (if present) and apply it verbatim. AGENTS.md is the sole source of truth for the rule, its banned forms, and its traps.`;

const BINDING = `Read docs/adr/index.md — EVERY Accepted ADR listed there is BINDING, then read the ADRs touching your area and follow their file paths into the code. Flag conflicts in your output, never silently override. Domain rules: .t0-code/domain.md (if present). Match your task against the "Skill routing" table in AGENTS.md and read every matching skill BEFORE writing code — those skills carry repo-ratified technique that overrides generic habits.`;

const NO_NEW_ISSUES = `NEVER create GitHub issues (no gh issue create, under any label). This loop DELIVERS the ticket's work; anything you discover outside the ticket's scope goes in your returned notes/summary — it reaches the closing comment for human triage, never the issue tracker.`;

const TOOLCHAIN = `Use the repository's package manager and scripts exactly as AGENTS.md documents them (never substitute another package manager); scope package runs to the narrowest filter the toolchain supports.`;

// ---------------------------------------------------------------------------
// Structured-output schemas (zod ports of the jd JSON schemas)
// ---------------------------------------------------------------------------

const nextSchema = z.object({
  found: z.boolean(),
  number: z.number().int().optional(),
  title: z.string().optional(),
  body: z.string().optional(),
});

const planSchema = z.object({
  baseSha: z.string().describe('git rev-parse HEAD taken BEFORE any change'),
  sizing: z
    .string()
    .describe(
      'the scope judgment: why this ticket fits ONE implementer, or why it is too big and must split (which boundaries make the split safe)',
    ),
  overview: z.string().optional().describe('the implementation strategy in a few sentences — handed to the integrator'),
  tasks: z
    .array(
      z.object({
        id: z.string().describe('short slug, e.g. "port", "adapter", "edge"'),
        title: z.string(),
        instructions: z
          .string()
          .describe(
            'self-contained brief: what to build, which acceptance criteria it covers (quote them), the TDD seams, existing patterns to follow (file:line), and every gotcha found reading the code',
          ),
        files: z
          .array(z.string())
          .describe(
            'files/paths this task OWNS — must be disjoint from every other task it can run concurrently with',
          ),
        dependsOn: z.array(z.string()).optional().describe('task ids that must finish first'),
      }),
    )
    .min(1),
  escalate: z
    .string()
    .optional()
    .describe('set ONLY if the ticket cannot be implemented as specified (spec conflict, missing decision) — why'),
});

const taskResSchema = z.object({
  files: z.array(z.string()).describe('every file created or modified'),
  summary: z
    .string()
    .describe('what was built + anything the integrator must wire (including edits needed OUTSIDE the owned files)'),
  evidence: z
    .string()
    .optional()
    .describe('actual command/test output per criterion this brief covers, not assertions'),
  escalate: z.string().optional().describe('set ONLY if the brief cannot be implemented as written — why'),
});

const implSchema = z.object({
  commits: z.array(z.string()),
  criteria: z.array(
    z.object({
      criterion: z.string(),
      evidence: z.string().describe('actual command output / file:line, not assertion'),
    }),
  ),
  touchedApps: z.boolean().describe('true if application (deployable app) code changed — e.g. anything under apps/'),
  notes: z.string().optional().describe('out-of-scope discoveries for the closing comment (human triage)'),
  escalate: z
    .string()
    .optional()
    .describe('set ONLY if integration proves the ticket unimplementable as specified — why'),
});

const liveSchema = z.object({
  pass: z.boolean(),
  skipped: z
    .boolean()
    .optional()
    .describe(
      'true (with pass=true) ONLY when the required infrastructure is unavailable or the change has no runtime surface to exercise',
    ),
  evidence: z
    .string()
    .describe('commands run + actual responses proving each scenario, ~40 lines max — pasted into the closing comment'),
  failures: z
    .array(
      z.object({
        scenario: z.string(),
        expected: z.string(),
        actual: z.string(),
      }),
    )
    .optional(),
});

const reviewFindingSchema = z.object({
  severity: z
    .enum(['red', 'yellow'])
    .describe(
      "red = would be wrong to merge AND is inside this ticket's scope; yellow = note for the closing comment / future triage",
    ),
  file: z.string(),
  finding: z.string(),
  exactFix: z
    .string()
    .describe(
      'precise, actionable instructions for the fixer: file:line, what to change, and what correct looks like — the fixer must not need to re-derive the diagnosis',
    ),
  persisting: z
    .boolean()
    .describe(
      "true ONLY if this is the same defect as one the previous round's fixer claimed to have fixed — i.e. the fix did not properly correct it",
    ),
});
type ReviewFinding = z.infer<typeof reviewFindingSchema>;

const reviewSchema = z.object({ findings: z.array(reviewFindingSchema) });

const fixOutcomeSchema = z.object({
  finding: z.string().describe('the finding text, verbatim enough to match'),
  outcome: z
    .enum(['fixed', 'disproved'])
    .describe(
      'there is no "could not fix" — every non-disproved finding must be fixed; the next review round judges whether the fix landed',
    ),
  note: z
    .string()
    .describe('fixed: what changed (file:line); disproved: the code citation (file:line) proving the finding wrong'),
});
type FixOutcome = z.infer<typeof fixOutcomeSchema>;

const fixSchema = z.object({ outcomes: z.array(fixOutcomeSchema) });

// ---------------------------------------------------------------------------
// Workflow input + loop state
// ---------------------------------------------------------------------------

const inputSchema = z.object({
  spec: z.number().int().optional().describe('work a spec issue\'s open sub-issues, in map (dependency) order'),
  tickets: z.array(z.number().int()).optional().describe('explicit candidate ticket list, worked in order'),
  maxTickets: z.number().int().positive().optional().describe('cap on tickets drained this run (default 99)'),
  dryRun: z.boolean().optional().describe('list the queue only; claim and change nothing'),
  repo: z.string().optional().describe('owner/name override; defaults to the checked-out repository'),
});

const resultEntrySchema = z.looseObject({
  ticket: z.number(),
  title: z.string(),
  outcome: z.string(),
});
type ResultEntry = z.infer<typeof resultEntrySchema>;

const loopStateSchema = z.object({
  spec: z.number().optional(),
  tickets: z.array(z.number()).optional(),
  maxTickets: z.number(),
  repo: z.string().optional(),
  iteration: z.number(),
  results: z.array(resultEntrySchema),
  done: z.boolean(),
  terminal: terminalSchema.optional(),
});
type LoopState = z.infer<typeof loopStateSchema>;

interface Ticket {
  number: number;
  title: string;
  body: string;
}

function scopeDesc(state: LoopState, repo: RepoContext): string {
  if (state.tickets?.length) {
    return `Candidate list (work in this order): ${state.tickets.map(n => '#' + n).join(', ')}. Take the first that qualifies.`;
  }
  if (state.spec) {
    return `Candidates are the OPEN sub-issues of spec issue #${state.spec} (gh api graphql sub-issues query${repo.graphqlHint}, map order = dependency order). Take the first that qualifies.`;
  }
  return `Candidates: gh issue list${repo.flag} --label ready-for-agent --state open --json number --search "sort:created-asc". Take the oldest that qualifies.`;
}

function qualifyRule(repo: RepoContext): string {
  return `A ticket QUALIFIES only if: open, carries the ready-for-agent label, has NO assignee, and has no open blocker (gh api repos/${repo.apiPath}/issues/<n> --jq .issue_dependencies_summary.blocked_by is 0).`;
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

const baselineStep = createStep({
  id: 'baseline',
  description: 'init.sh must be green before any ticket; handles dryRun',
  inputSchema,
  outputSchema: loopStateSchema,
  execute: async ({ inputData }) => {
    const state: LoopState = {
      spec: inputData.spec,
      tickets: inputData.tickets,
      maxTickets: inputData.maxTickets ?? DEFAULT_MAX_TICKETS,
      repo: inputData.repo,
      iteration: 0,
      results: [],
      done: false,
    };
    const repo = buildRepoContext(inputData.repo);

    wfPhase('Baseline');
    const baseline = await agentCall(
      `Run ./init.sh in the repo root (the full verification gate: install + check-types + lint + test). green=true only if it exits 0. Include the last ~30 lines as tail. Do NOT fix anything — this is a health probe.`,
      { label: 'baseline', schema: gateSchema, modelTier: 'sonnet' },
    );
    if (!baseline || !baseline.green) {
      return {
        ...state,
        done: true,
        terminal: { signal: 'BASELINE RED', detail: baseline ? baseline.tail : 'baseline agent failed', results: [] },
      };
    }
    wfLog('baseline green');

    if (inputData.dryRun) {
      wfPhase('Queue');
      const q = await agentCall(
        `List the current implementation queue WITHOUT claiming or changing anything. ${scopeDesc(state, repo)} ${qualifyRule(repo)} Reply with every qualifying ticket in order as "#<n> <title>", or QUEUE EMPTY.`,
        { label: 'queue:dry', modelTier: 'sonnet' },
      );
      return { ...state, done: true, terminal: { signal: 'DRY RUN', queue: q } };
    }
    return state;
  },
});

/**
 * One full ticket: claim → plan → implement (solo or waves) → integrate →
 * live-test loop → adversarial review/fix loop → verify gate → close.
 * Escalation (or CLOSE FAILED) stops the whole drain by setting `terminal`.
 */
const processTicketStep = createStep({
  id: 'process-ticket',
  description: 'claim, plan, implement, live-test, review, verify, and close the next qualifying ticket',
  inputSchema: loopStateSchema,
  outputSchema: loopStateSchema,
  execute: async ({ inputData }) => {
    const state = inputData;
    if (state.done || state.terminal) return { ...state, done: true };
    if (state.iteration >= state.maxTickets) return { ...state, done: true };

    const repo = buildRepoContext(state.repo);
    const results = [...state.results];
    const advance = (partial: Partial<LoopState> = {}): LoopState => ({
      ...state,
      results,
      iteration: state.iteration + 1,
      ...partial,
    });

    // Escalation is a full stop: post the comment, swap labels, halt the drain
    // rather than building the next ticket on a questionable base.
    const escalate = async (t: Ticket, why: string): Promise<LoopState> => {
      await agentCall(
        `On ${repo.name}: post a comment on issue ${t.number} (gh issue comment${repo.flag}) titled "implement-tickets escalation", body: ${JSON.stringify(why)}. Then gh issue edit ${t.number}${repo.flag} --remove-label in-progress --add-label needs-info. Reply done.`,
        { label: `escalate:#${t.number}`, effort: 'low', schema: textSchema, modelTier: 'sonnet' },
      );
      results.push({ ticket: t.number, title: t.title, outcome: 'escalated', why });
      return advance({ done: true, terminal: { signal: 'ESCALATED', results } });
    };

    wfPhase('Queue');
    const next = await agentCall(
      `Find and CLAIM the next implementation ticket on ${repo.name}. ${scopeDesc(state, repo)} ${qualifyRule(repo)}
${results.length ? `Already handled this run (skip them): ${results.map(r => '#' + r.ticket).join(', ')}.` : ''}
If one qualifies: claim it (gh issue edit <n>${repo.flag} --add-assignee @me --add-label in-progress) and return found=true with its number, title, and full body. If none qualifies, found=false.`,
      { label: `queue:${state.iteration}`, schema: nextSchema, modelTier: 'sonnet' },
    );
    if (!next || !next.found || next.number === undefined) {
      return advance({ done: true });
    }
    const t: Ticket = { number: next.number, title: next.title ?? '', body: next.body ?? '' };
    const tag = `#${t.number}`;
    wfLog(`${tag}: claimed — ${t.title}`);

    wfPhase('Plan');
    // The planner owns the understanding: it reads the issue AND the code it
    // touches, then hands implementers self-contained briefs. Parallelism is
    // earned, not assumed — concurrent tasks MUST own disjoint file sets.
    const plan = await agentCall(
      `You are the planning orchestrator for GitHub issue ${tag} on ${repo.name}. Read the issue below, then read the ACTUAL CODE it touches — follow its file paths, open the modules, understand the existing patterns before decomposing. ${BINDING}

Produce the implementation plan the implementer agent(s) will execute:
- FIRST record baseSha: git rev-parse HEAD.
- SIZE THE SCOPE, and record the judgment in sizing. The default is ONE task — a single implementer that holds the whole ticket in one context; most tickets fit. Split ONLY when the ticket is genuinely too big for one agent — many acceptance criteria spanning multiple packages, independent slices with real parallelism to gain, or a change surface one context cannot hold. A split you cannot justify in sizing is the wrong plan.
- If you DO split, the team design is YOURS — no cap on task count: shape as many tasks, waves, and dependency edges as the work genuinely needs (a wide parallel fan, a pipeline of dependent stages, foundation-then-fan-out — whatever fits). The only hard constraints come from the SHARED WORKING TREE: tasks with no dependsOn between them run in parallel on it, so their file sets MUST be disjoint — any file two tasks would both need (composition roots, shared contracts, index exports, test setup) belongs to exactly ONE task, or to a later task that dependsOn both, or is left to the integrator (say so in overview).
- Every acceptance criterion is covered by exactly one task; each task's instructions are SELF-CONTAINED (the implementer sees only its brief + the issue): what to build, quoted criteria it covers, TDD seams, existing patterns to imitate (file:line), and every gotcha you found reading the code.
- ${NO_NEW_ISSUES}
- You PLAN only — make no code changes. If the ticket cannot be implemented as specified (spec conflict, missing decision), set escalate with the reason.

Issue ${tag} — ${t.title}

${t.body}`,
      { label: `plan:${tag}`, schema: planSchema, modelTier: 'opus' },
    );
    if (!plan || plan.escalate) {
      return escalate(t, plan ? `planning: ${plan.escalate}` : 'planner agent failed');
    }
    wfLog(
      `${tag}: plan — ${plan.tasks.length === 1 ? 'solo scope' : `${plan.tasks.length} parallel tasks`}: ${plan.sizing}`,
    );

    let impl: z.infer<typeof implSchema>;
    if (plan.tasks.length === 1) {
      // Solo scope: one implementer holds the whole ticket, builds AND commits
      // itself — no integrator overhead for work that fits a single context.
      wfPhase('Implement');
      const solo = plan.tasks[0]!;
      const soloRes = await agentCall(
        `Implement GitHub issue ${tag} on ${repo.name}, exactly within its acceptance criteria. The planner sized this ticket as one-implementer scope and left you this brief — follow it, it encodes what the planner learned reading the code:

## ${solo.title}

${solo.instructions}

Rules:
- ${BINDING}
- TDD at the seams the issue implies: red test first per criterion where a public seam exists, then green. Tests assert observable behavior through the module's public interface, never internals; adapters test against fakes/contract tests, no live network.
- ${COMMENT_RULE_POINTER}
- ${NO_NEW_ISSUES}
- ${TOOLCHAIN}
- STAY IN SCOPE: the issue's "What to build" + "Acceptance criteria" are the boundary.
- Commit ONLY files you touched, in one or more conventional commits referencing ${tag} (e.g. "feat(scope): ... (${tag})"). NEVER run git stash, git reset, git checkout -- or any command touching files you did not change.
- For every acceptance criterion return concrete evidence (actual test/command output or file:line), not assertions. Out-of-scope discoveries go in notes.
- If the ticket CANNOT be implemented as specified (spec conflict, missing decision), set escalate with the reason and make NO commits.

Issue ${tag} — ${t.title}

${t.body}`,
        { label: `implement:${tag}`, schema: implSchema, modelTier: 'opus' },
      );
      if (!soloRes || soloRes.escalate) {
        return escalate(t, soloRes ? `implementation: ${soloRes.escalate}` : 'implementer agent failed');
      }
      impl = soloRes;
      wfLog(`${tag}: implemented — ${impl.commits.length} commit(s)`);
    } else {
      wfPhase('Implement');
      // Waves by dependsOn; within a wave, implementers run in parallel. They
      // EDIT ONLY — no git mutations (shared tree, index.lock races) — the
      // integrator commits.
      const done = new Set<string>();
      const pending = [...plan.tasks];
      const taskReports: Array<{ task: string; title: string } & z.infer<typeof taskResSchema>> = [];
      let waveFailure: string | null = null;
      while (pending.length && !waveFailure) {
        const wave = pending.filter(task => (task.dependsOn ?? []).every(d => done.has(d)));
        if (!wave.length) {
          waveFailure = `plan has a dependency cycle among: ${pending.map(p => p.id).join(', ')}`;
          break;
        }
        wfLog(`${tag}: wave — ${wave.map(w => w.id).join(', ')}`);
        const waveResults = await parallelAgents(
          wave.map(
            task => () =>
              agentCall(
                `You are implementer "${task.id}" on a team building GitHub issue ${tag} in parallel on ONE SHARED working tree. Your brief from the planner:

## ${task.title}

${task.instructions}

Files you OWN (create/modify ONLY these): ${task.files.join(', ')}

Rules:
- ${BINDING}
- TDD at the seams your brief implies: red test first per criterion where a public seam exists, then green. Tests assert observable behavior through the module's public interface, never internals; adapters test against fakes/contract tests, no live network.
- ${COMMENT_RULE_POINTER}
- ${NO_NEW_ISSUES}
- ${TOOLCHAIN}
- DO NOT run ANY git command that mutates state (commit, add, stash, reset, checkout, restore) — teammates are editing this tree right now and the integrator commits for everyone. Read-only git (diff, log, show) is fine.
- If correctness genuinely requires changing a file OUTSIDE your owned list, DO NOT touch it — describe exactly what's needed in your summary; the integrator wires it.
- Verify your own slice with the narrowest checks that prove it (the repo's scoped check-types/test commands). Repo-wide red caused by teammates' in-flight work is expected — report only YOUR slice's status.
- Return every file you touched, evidence (actual output) per criterion your brief covers, and a summary of what you built + what the integrator must wire.

Issue ${tag} — ${t.title}

${t.body}`,
                { label: `impl:${tag}:${task.id}`, schema: taskResSchema, modelTier: 'opus' },
              ),
          ),
        );
        // An implementer's escalate is NOT a hard stop: it flows to the
        // integrator, which adjudicates — cross-ownership residue is
        // integration work, not a dead ticket.
        for (let w = 0; w < wave.length; w++) {
          const r = waveResults[w];
          if (!r) {
            waveFailure = `implementer "${wave[w]!.id}" failed (no result)`;
            break;
          }
          taskReports.push({ task: wave[w]!.id, title: wave[w]!.title, ...r });
          done.add(wave[w]!.id);
        }
        for (const task of wave) {
          const idx = pending.indexOf(task);
          if (idx !== -1) pending.splice(idx, 1);
        }
      }
      if (waveFailure) {
        return escalate(
          t,
          `implementation: ${waveFailure}. Working tree may hold uncommitted partial work since ${plan.baseSha} — inspect before re-running.`,
        );
      }

      wfPhase('Integrate');
      const integrated = await agentCall(
        `You are the integrator for issue ${tag} on ${repo.name}: ${taskReports.length} implementer(s) finished on this shared working tree — every change since ${plan.baseSha} is UNCOMMITTED and is the ticket's implementation. Planner's overview: ${plan.overview || 'n/a'}

Implementer reports:
${JSON.stringify(taskReports, null, 1)}
${
  taskReports.some(r => r.escalate)
    ? `
ADJUDICATE the report(s) carrying escalate — an implementer could not deliver part of its brief inside its owned files. Cross-ownership residue (work another task's changes left in files the reporter did not own — broken fixtures, un-updated call sites, seams to wire) is YOURS to do: the reports spell out what is needed; do it, that is what integration is. Set your own escalate ONLY for a genuine spec conflict or missing decision that no amount of integration work can resolve.
`
    : ''
}
1. Wire the seams: composition roots, exports, and everything a report flagged as "needed outside my files". ${BINDING} ${COMMENT_RULE_POINTER} ${NO_NEW_ISSUES}
2. Green the gate: run ./init.sh; fix what it flags — integration breaks at task boundaries, and genuine defects inside a task's slice too (you are the last hand before review).
3. Commit: one or more logical conventional commits referencing ${tag} (e.g. "feat(scope): ... (${tag})"). Commit ONLY files the implementers or you touched — NEVER git stash, git reset, or git checkout -- on anything else.
4. Return commits, per-criterion evidence for EVERY acceptance criterion (fold in implementer evidence, re-verify anything doubtful — actual output, not assertions), touchedApps (true if application code changed), and notes (implementers' out-of-scope discoveries, for the closing comment).
Set escalate ONLY if integration proves the ticket unimplementable as specified.

Issue ${tag} — ${t.title}

${t.body}`,
        { label: `integrate:${tag}`, schema: implSchema, modelTier: 'opus' },
      );
      if (!integrated || integrated.escalate) {
        return escalate(t, integrated ? `integration: ${integrated.escalate}` : 'integrator agent failed');
      }
      impl = integrated;
      wfLog(`${tag}: integrated — ${impl.commits.length} commit(s)`);
    }

    wfPhase('Live test');
    // Prove the change actually RUNS before anyone reviews it: a real client
    // drives the booted app from the outside. The tester never edits code; a
    // separate fixer applies corrections; exhausting the cap escalates.
    let liveEvidence = '';
    for (let round = 1; round <= LIVE_ROUNDS; round++) {
      const live = await agentCall(
        `Live-test issue ${tag} as a REAL CLIENT — not unit tests; prove the implemented behavior works end to end. The change is git diff ${plan.baseSha}..HEAD (generate it yourself to see what changed and pick the right interface). Derive one scenario per acceptance criterion below, plus the obvious abuse case, and exercise each from the OUTSIDE:

- Service/API behavior: boot the REAL service the way the repo documents it (AGENTS.md, init.sh, docker-compose files, and any integration-test scripts show the working pattern) against disposable infrastructure — e.g. a dockerized test database with a scratch database/schema named for this ticket, with migrations applied — then drive it with a real client (plain curl or the repo's own client): assert status codes and response bodies, and check persisted state where a criterion demands it.
- Browser behavior (when a web app changed): drive the running app in a real browser using the browser-automation tooling the repo provides (check AGENTS.md and the available skills), verifying each criterion as a user would see it.
- If the required infrastructure is unavailable, or the change has no runtime surface at all (docs/types/config only): return pass=true with skipped=true and say why in evidence.

Rules: NEVER modify source files — you test, a separate fixer fixes. Kill every process you start and drop any scratch database when done. pass=true ONLY if every scenario behaved exactly as the criteria demand. Each failure needs scenario, expected, and actual, precise enough for a fixer to act without re-running you. Keep evidence to the commands + key responses (~40 lines).

Issue ${tag} — ${t.title}

${t.body}`,
        { label: `live:${tag}:r${round}`, schema: liveSchema, modelTier: 'opus' },
      );
      if (live && live.pass) {
        liveEvidence = live.skipped ? '' : live.evidence;
        wfLog(`${tag}: live test ${live.skipped ? 'skipped — no runtime surface' : 'green'}`);
        break;
      }
      const failures =
        live && live.failures && live.failures.length
          ? live.failures
          : [
              {
                scenario: 'live-test agent',
                expected: 'a pass/fail verdict with evidence',
                actual: live ? live.evidence : 'agent failed or was skipped',
              },
            ];
      wfLog(`${tag}: live test round ${round} red — ${failures.length} failure(s)`);
      if (round === LIVE_ROUNDS) {
        return escalate(t, `live test red after ${LIVE_ROUNDS} rounds. Failures: ${JSON.stringify(failures)}`);
      }
      await agentCall(
        `The live test for issue ${tag} FAILED — a real client drove the booted app against the changes since ${plan.baseSha} and observed these failures:

${JSON.stringify(failures, null, 1)}

Tester evidence:
${live ? live.evidence : 'n/a'}

Fix the CODE so the real behavior meets the acceptance criteria. ${BINDING} ${COMMENT_RULE_POINTER} ${NO_NEW_ISSUES} Extend the automated tests so the fix is locked in; tests go through public seams. Commit ONLY the files you touch, referencing ${tag}. NEVER run git stash, git reset, or git checkout -- on files you did not change.

Issue for context:
${t.body}`,
        { label: `live-fix:${tag}:r${round}`, schema: textSchema, modelTier: 'opus' },
      );
    }

    wfPhase('Review');
    // Split context: ONE adversarial advisor per round — it sees the issue +
    // the diff it generates itself, never the implementers' notes. Every red
    // carries exactFix. The loop exits ONLY at zero reds; the NEXT round's
    // reviewer judges each fix — a red marked persisting means the fix didn't
    // land, so that round's fixer starts from scratch. Disproofs carry forward
    // so findings don't resurrect. Cap REVIEW_ROUNDS → escalate, never merge.
    const dissent: ReviewFinding[] = [];
    const seenYellow = new Set<string>();
    const disproved: FixOutcome[] = [];
    let claimedFixed: FixOutcome[] = [];
    let standingReds: ReviewFinding[] = [];
    for (let round = 1; round <= REVIEW_ROUNDS; round++) {
      const review = await agentCall(
        `Adversarial code review of issue ${tag} — you are the single advisor this round. ASSUME THE CODE IS WRONG and try to prove it, on ALL THREE lenses:

1. BUG HUNT: logic errors, unhandled failure paths, race/idempotency holes, off-by-ones, broken error handling, tests that pass without testing the criterion.
2. CONFORMANCE: read docs/adr/index.md — EVERY Accepted ADR there is binding. Also read the repo's code-review skill (if the "Skill routing" table in AGENTS.md lists one), plus any skill the diff matches in that table. Flag violations of those ADRs/skills and unmet or silently-narrowed acceptance criteria.
3. COMMENT BLOAT: ${COMMENT_RULE_POINTER} A diff that adds justifying/narrative comments is red — and the exactFix is refactoring the code so the comment becomes unnecessary, never just deleting words.

Generate the diff yourself: git diff ${plan.baseSha}..HEAD — that diff plus the issue below is your whole subject; judge the code, not its author's intent. Cite file + evidence per finding; no ungrounded findings. For every RED, write exactFix as instructions a fixer executes verbatim: file:line, what to change, what correct looks like.

SCOPE GUARDRAILS — a finding is red ONLY if it is (a) introduced or made reachable by THIS diff, AND (b) breaks an acceptance criterion, violates a binding ADR or matched skill rule, or is a genuine defect. Everything else — pre-existing code the diff merely brushes, hypothetical hardening, robustness beyond the criteria, style preferences not backed by an ADR/skill — is yellow AT MOST; yellows land in the closing comment for triage and never block this ticket. Findings previously DISPROVED with code citations (below) must not be re-raised unless you can refute the disproof itself:
${JSON.stringify(disproved)}

PERSISTENCE JUDGMENT: the previous round's fixer claims to have FIXED these findings:
${JSON.stringify(claimedFixed)}
For each red you report, set persisting=true if it is the same defect as one of those claims — that verdict means the fixer did not properly correct it. Fresh defects get persisting=false.

Issue ${tag} — ${t.title}

${t.body}`,
        { label: `review:${tag}:r${round}`, schema: reviewSchema, modelTier: 'opus' },
      );
      // A dead reviewer is NOT a clean review: zero findings must come from a
      // verdict, never from an agent error, or an unfixed red sails through.
      if (!review) {
        standingReds = [
          {
            severity: 'red',
            file: 'n/a',
            finding: `review agent returned no verdict in round ${round} (agent error) — the diff is unreviewed`,
            exactFix: 'n/a — infra failure, re-run the review',
            persisting: false,
          },
        ];
        break;
      }
      const findings = review.findings;
      for (const f of findings.filter(f => f.severity === 'yellow')) {
        const key = f.file + '|' + f.finding;
        if (!seenYellow.has(key)) {
          seenYellow.add(key);
          dissent.push(f);
        }
      }
      const reds = findings.filter(f => f.severity === 'red');
      wfLog(`${tag}: review round ${round} — ${reds.length} red / ${findings.length} findings`);
      if (!reds.length) {
        standingReds = [];
        break;
      }
      standingReds = reds;
      if (round === REVIEW_ROUNDS) break;

      // The reviewer's verdict escalates the fixer's brief: a persisting red
      // means the last fixer's attempt did not land, so this round starts the
      // fix from scratch.
      const escalating = reds.some(f => f.persisting);
      if (escalating) {
        wfLog(`${tag}: round ${round} — reviewer judged the previous fix(es) did not land, dispatching the escalation fixer`);
      }
      const fix = await agentCall(
        `Fix these adversarial-review findings on the working tree of ${repo.name} (current branch, changes since ${plan.baseSha} implement issue ${tag}). Each finding carries exactFix — the reviewer's precise instructions; execute them (extend them only where the code demands it, never narrow them).${escalating ? ' You are the escalation fixer: findings marked persisting=true were already attempted by a first-line fixer and the reviewer judged the fix DID NOT LAND — implement a correct fix from scratch, do not patch around the failed attempt.' : ''} For EACH finding return an outcome:
- fixed: you changed the code so the finding is no longer true. PROPERLY fixed — no stubs, no suppressed checks, no weakened tests, no justifying comment papering over it. There is no "could not fix": the next review round judges your work.
- disproved: you can cite code (file:line) proving the finding factually wrong. Only with the citation.

${BINDING} ${COMMENT_RULE_POINTER} ${NO_NEW_ISSUES} Extend tests so each fix is locked in. Commit ONLY the files you touch, referencing ${tag}. NEVER run git stash, git reset, or git checkout -- on files you did not change. Findings:

${JSON.stringify(reds, null, 1)}

Issue for context:
${t.body}`,
        { label: `fix:${tag}:r${round}${escalating ? ':escalated' : ''}`, schema: fixSchema, modelTier: 'opus' },
      );
      const outcomes = fix ? fix.outcomes : [];
      disproved.push(...outcomes.filter(o => o.outcome === 'disproved'));
      claimedFixed = fix
        ? outcomes.filter(o => o.outcome === 'fixed')
        : reds.map(r => ({
            finding: r.finding,
            outcome: 'fixed' as const,
            note: 'fixer agent failed — treat every re-observed defect as persisting',
          }));
    }
    if (standingReds.length) {
      return escalate(
        t,
        `${standingReds.length} red finding(s) standing after ${REVIEW_ROUNDS} review rounds: ${JSON.stringify(standingReds)}`,
      );
    }

    wfPhase('Verify');
    const verify = await agentCall(
      `Full verification gate on ${repo.name} for issue ${tag}: run ./init.sh (install + check-types + lint + test)${impl.touchedApps ? " AND the repo's full build (application code was touched)" : ''}. If red, you get ONE repair attempt: fix, commit only files you touch (referencing ${tag}), re-run the gate. green=true only if the final run exits 0. tail = last ~30 lines of the final run.`,
      { label: `verify:${tag}`, schema: gateSchema, modelTier: 'opus' },
    );
    if (!verify || !verify.green) {
      return escalate(t, `verification gate red after one repair attempt. Tail:\n\n${verify ? verify.tail : 'verify agent failed'}`);
    }
    wfLog(`${tag}: gate green`);

    wfPhase('Close');
    const closed = await agentCall(
      `Close issue ${tag} on ${repo.name} per the repo's Definition of done:
1. gh issue close ${t.number}${repo.flag} --comment — the comment: what shipped (commits since ${plan.baseSha}), then EVERY acceptance criterion with its evidence verbatim from this JSON: ${JSON.stringify(impl.criteria)}, then the verification-gate tail:\n${verify.tail}\n${liveEvidence ? `Then a "Live test (real client)" section with this evidence verbatim: ${JSON.stringify(liveEvidence)}.` : ''}${dissent.length || impl.notes ? `Then a "Notes for human triage" section (yellows + out-of-scope discoveries — these are NOT new issues, filing any is the human's call): ${JSON.stringify([...dissent.map(d => d.finding + ' — ' + d.file), ...(impl.notes ? [impl.notes] : [])])}.` : ''}
2. gh issue edit ${t.number}${repo.flag} --remove-label in-progress
Set done=true ONLY after verifying the issue state is CLOSED (gh issue view ${t.number}${repo.flag} --json state).`,
      { label: `close:${tag}`, effort: 'low', schema: textSchema, modelTier: 'opus' },
    );
    if (!closed || !closed.done) {
      results.push({ ticket: t.number, title: t.title, outcome: 'close-failed', commits: impl.commits });
      return advance({
        done: true,
        terminal: {
          signal: 'CLOSE FAILED',
          detail: `work for ${tag} is committed and verified green, but the close step did not confirm — verify gh issue state manually`,
          results,
        },
      });
    }
    results.push({ ticket: t.number, title: t.title, outcome: 'closed', commits: impl.commits });
    wfLog(`${tag}: closed`);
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
      signal: inputData.results.length ? 'QUEUE DRAINED' : 'QUEUE EMPTY',
      results: inputData.results,
    };
  },
});

export const implementTicketsWorkflow = createWorkflow({
  id: 'implement-tickets',
  description: implementTicketsMeta.description,
  inputSchema,
  outputSchema: terminalSchema,
})
  .then(baselineStep)
  .dowhile(processTicketStep, async ({ inputData }) => !inputData.done)
  .then(finishStep)
  .commit();
