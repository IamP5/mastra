// Reference orchestration shape for the spec loop (t0-code ships the panel shape
// natively as the `wayfinder-grilling` workflow via the `t0_workflow` tool; use this
// file as documentation of the shape when running it via parallel subagents instead).
// ADAPT before running: pass { idea, repoNotes }; trim LENSES to the idea's size —
// fill the stack/domain/compliance placeholders from the repo's `.t0-code/` config.
// Publishes nothing — returns a review packet for the human checkpoint.
export const meta = {
  name: 'spec-grill',
  description: 'Idea → grilled PRD → ADR drafts → issue drafts (review packet only)',
  phases: [
    { title: 'Draft', detail: 'PRD first draft' },
    { title: 'Grill', detail: 'adversarial panel, rounds until no red objections' },
    { title: 'ADRs', detail: 'detect, draft, conflict-check' },
    { title: 'Issues', detail: 'tracer-bullet decomposition + per-issue gates' },
  ],
}

const OBJECTIONS = {
  type: 'object',
  required: ['objections'],
  properties: {
    objections: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'objection', 'proposedResolution', 'grounding'],
        properties: {
          severity: { enum: ['red', 'yellow'] },
          objection: { type: 'string' },
          proposedResolution: { type: 'string' },
          grounding: { type: 'string', description: 'ADR/PRD/doc citation; taste-only is invalid' },
        },
      },
    },
  },
}

const LENSES = [
  'domain consistency: vocabulary and behavior vs the ADR index and existing PRD',
  'scope: the tracer-bullet MVP cut; hidden scope and gold-plating',
  'technical feasibility in this stack (fill in the repo stack from .t0-code/ config)',
  'edge cases and failure modes across the domain core lifecycles (fill in from the domain glossary)',
  'security and compliance: identity, integrations, personal data (fill in the regulatory lens /t0-init configured)',
]

phase('Draft')
let prd = await agent(
  `Draft a PRD for this idea, following the conventions in the repo notes. Return full markdown.
Idea:\n${args.idea}\n\nRepo notes:\n${args.repoNotes}`,
  { label: 'draft-prd' },
)

phase('Grill')
const unresolved = []
for (let round = 1; round <= 3; round++) {
  const panels = await parallel(
    LENSES.map((lens, i) => () =>
      agent(
        `Grill this PRD through ONE lens only: ${lens}.
Attack it — wrong, missing, or under-specified. Ground every objection in the repo notes or the PRD itself; return no objection rather than an ungrounded one.
Repo notes:\n${args.repoNotes}\n\nPRD:\n${prd}`,
        { label: `grill:${i}`, phase: 'Grill', schema: OBJECTIONS },
      ),
    ),
  )
  const objections = panels.filter(Boolean).flatMap((p) => p.objections)
  const reds = objections.filter((o) => o.severity === 'red')
  log(`grill round ${round}: ${reds.length} red / ${objections.length} objections`)
  unresolved.push(...objections.filter((o) => o.severity === 'yellow'))
  if (!reds.length) break
  prd = await agent(
    `Revise this PRD to resolve the objections below. If an objection is an architecture-changing
choice only the human can make, do NOT guess — keep the PRD conservative and list it verbatim in a
final "## Unresolved" section. Return full revised markdown.
PRD:\n${prd}\n\nObjections:\n${JSON.stringify(reds, null, 2)}`,
    { label: `revise:r${round}`, phase: 'Grill' },
  )
}

phase('ADRs')
const DECISIONS = {
  type: 'object',
  required: ['decisions'],
  properties: { decisions: { type: 'array', items: { type: 'string' } } },
}
const VERDICT = {
  type: 'object',
  required: ['refuted', 'reason'],
  properties: { refuted: { type: 'boolean' }, reason: { type: 'string' } },
}
const detected = await agent(
  `List architecture decisions this PRD implies that NO existing ADR in the repo notes covers.
One line each; empty list if none.\nRepo notes:\n${args.repoNotes}\n\nPRD:\n${prd}`,
  { schema: DECISIONS },
)
const adrs = (
  await pipeline(
    detected.decisions,
    (d) =>
      agent(
        `Draft an ADR (house style per repo notes) for this decision:\n${d}\n\nContext PRD:\n${prd}\nRepo notes:\n${args.repoNotes}`,
        { phase: 'ADRs', label: 'draft-adr' },
      ),
    (draft, d) =>
      agent(
        `Try to REFUTE this ADR draft against the existing ADR set: conflict, duplication, or
not-actually-an-architecture-decision. Default refuted=true when uncertain.
Repo notes:\n${args.repoNotes}\n\nDraft:\n${draft}`,
        { phase: 'ADRs', label: 'refute-adr', schema: VERDICT },
      ).then((v) => (v && !v.refuted ? { decision: d, draft } : null)),
  )
).filter(Boolean)

phase('Issues')
const ISSUES = {
  type: 'object',
  required: ['issues'],
  properties: {
    issues: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title', 'body', 'blockedBy'],
        properties: {
          title: { type: 'string' },
          body: { type: 'string', description: 'exact /to-tickets shape: ## What to build / ## Acceptance criteria / ## Blocked by' },
          blockedBy: { type: 'array', items: { type: 'string' }, description: 'titles of blocking issues in this batch' },
        },
      },
    },
  },
}
const GATE = {
  type: 'object',
  required: ['readyForAgent', 'blockingQuestions'],
  properties: {
    readyForAgent: { type: 'boolean' },
    blockingQuestions: { type: 'array', items: { type: 'string' } },
  },
}
const decomposed = await agent(
  `Decompose this PRD into tracer-bullet vertical-slice issues, each independently grabbable,
bodies in the exact /to-tickets shape from the repo notes. First issue = thinnest end-to-end slice.
Repo notes:\n${args.repoNotes}\n\nPRD:\n${prd}`,
  { schema: ISSUES },
)
const gated = await parallel(
  decomposed.issues.map((iss) => () =>
    agent(
      `Blindspot-pass this issue draft: (a) is every acceptance criterion mechanically verifiable,
(b) does any architecture-changing unknown remain? readyForAgent=false if either fails, with the
questions.\nSibling issue titles: ${decomposed.issues.map((s) => s.title).join('; ')}
Issue:\n${JSON.stringify(iss, null, 2)}\nRepo notes:\n${args.repoNotes}`,
      { phase: 'Issues', label: 'gate', schema: GATE },
    ).then((g) => ({ ...iss, gate: g })),
  ),
)

return {
  prd,
  adrs,
  issues: gated.filter(Boolean).map((i) => ({
    title: i.title,
    body: i.body,
    blockedBy: i.blockedBy,
    label: i.gate && i.gate.readyForAgent ? 'ready-for-agent' : 'needs-info',
    questions: i.gate ? i.gate.blockingQuestions : ['gate agent failed — re-run'],
  })),
  unresolved,
}
