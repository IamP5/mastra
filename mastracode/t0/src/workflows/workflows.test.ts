/**
 * Control-flow tests for the three t0-code workflows, driven by a scripted
 * fake subagent invoker (the runner's test seam). These verify the jd-port
 * invariants: terminal {signal} outputs, caps, carried loop state, the
 * defensive patterns (dead reviewer ⇒ synthetic red, degenerate reviser ⇒
 * prior recommendation kept), and the split-context prompt wiring.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { configureT0Runner, type AgentCallOptions } from './runner.js';
import { implementTicketsWorkflow } from './implement-tickets.js';
import { wayfinderGrillingWorkflow } from './wayfinder-grilling.js';
import { wayfinderResearchWorkflow } from './wayfinder-research.js';

type Handler = (prompt: string, options: AgentCallOptions) => unknown;

interface RecordedCall {
  label: string;
  prompt: string;
  modelTier: string;
}

function script(handlers: Array<[matcher: string, handler: Handler]>) {
  const calls: RecordedCall[] = [];
  const invokeAgent = async (prompt: string, options: AgentCallOptions & { schema?: unknown }) => {
    calls.push({ label: options.label, prompt, modelTier: options.modelTier });
    for (const [matcher, handler] of handlers) {
      if (options.label.startsWith(matcher)) return handler(prompt, options);
    }
    throw new Error(`no scripted handler for label "${options.label}"`);
  };
  return { calls, invokeAgent };
}

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length) restores.pop()!();
});

async function run(workflow: { createRun: () => Promise<any> }, inputData: Record<string, unknown>) {
  const wfRun = await workflow.createRun();
  return wfRun.start({ inputData });
}

const greenGate = () => ({ green: true, tail: 'all checks passed' });

describe('implement-tickets', () => {
  it('returns BASELINE RED without touching the queue when init.sh is red', async () => {
    const { calls, invokeAgent } = script([['baseline', () => ({ green: false, tail: 'lint exploded' })]]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(implementTicketsWorkflow, {});
    expect(result.status).toBe('success');
    expect(result.result).toMatchObject({ signal: 'BASELINE RED', detail: 'lint exploded', results: [] });
    expect(calls.map(c => c.label)).toEqual(['baseline']);
  });

  it('returns BASELINE RED when the baseline agent itself dies (never a clean pass)', async () => {
    const { invokeAgent } = script([
      [
        'baseline',
        () => {
          throw new Error('agent crashed');
        },
      ],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(implementTicketsWorkflow, {});
    expect(result.result).toMatchObject({ signal: 'BASELINE RED', detail: 'baseline agent failed' });
  });

  it('dryRun lists the queue and claims nothing', async () => {
    const { calls, invokeAgent } = script([
      ['baseline', greenGate],
      ['queue:dry', () => '#3 add the port\n#5 wire the adapter'],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(implementTicketsWorkflow, { dryRun: true });
    expect(result.result).toMatchObject({ signal: 'DRY RUN', queue: '#3 add the port\n#5 wire the adapter' });
    expect(calls.map(c => c.label)).toEqual(['baseline', 'queue:dry']);
  });

  it('returns QUEUE EMPTY when no ticket qualifies', async () => {
    const { invokeAgent } = script([
      ['baseline', greenGate],
      ['queue:', () => ({ found: false })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(implementTicketsWorkflow, {});
    expect(result.result).toEqual({ signal: 'QUEUE EMPTY', results: [] });
  });

  it('drains a solo-scope ticket end to end: claim → plan → implement → live → review → verify → close', async () => {
    let queueCalls = 0;
    const { calls, invokeAgent } = script([
      ['baseline', greenGate],
      [
        'queue:',
        () =>
          queueCalls++ === 0
            ? { found: true, number: 3, title: 'Add the port', body: 'Acceptance criteria: it works' }
            : { found: false },
      ],
      [
        'plan:#3',
        () => ({
          baseSha: 'abc123',
          sizing: 'fits one context',
          tasks: [{ id: 'solo', title: 'Add the port', instructions: 'do it', files: ['src/port.ts'] }],
        }),
      ],
      [
        'implement:#3',
        () => ({
          commits: ['feat(port): add the port (#3)'],
          criteria: [{ criterion: 'it works', evidence: 'test output: 1 passed' }],
          touchedApps: false,
          notes: 'found stale docs',
        }),
      ],
      ['live:#3', () => ({ pass: true, evidence: 'curl 200 OK' })],
      ['review:#3', () => ({ findings: [{ severity: 'yellow', file: 'src/port.ts', finding: 'naming nit', exactFix: 'n/a', persisting: false }] })],
      ['verify:#3', () => ({ green: true, tail: 'gate green tail' })],
      ['close:#3', () => ({ done: true })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(implementTicketsWorkflow, {});
    expect(result.status).toBe('success');
    expect(result.result).toMatchObject({
      signal: 'QUEUE DRAINED',
      results: [{ ticket: 3, title: 'Add the port', outcome: 'closed', commits: ['feat(port): add the port (#3)'] }],
    });

    const labels = calls.map(c => c.label);
    expect(labels).toEqual([
      'baseline',
      'queue:0',
      'plan:#3',
      'implement:#3',
      'live:#3:r1',
      'review:#3:r1',
      'verify:#3',
      'close:#3',
      'queue:1',
    ]);
    // model delegation: judgment/code stages are opus, mechanical stages sonnet
    expect(calls.find(c => c.label === 'plan:#3')!.modelTier).toBe('opus');
    expect(calls.find(c => c.label === 'queue:0')!.modelTier).toBe('sonnet');
    // second queue probe must skip the already-handled ticket
    expect(calls.find(c => c.label === 'queue:1')!.prompt).toContain('skip them): #3');
    // split-context reviewer generates the diff itself from baseSha
    expect(calls.find(c => c.label === 'review:#3:r1')!.prompt).toContain('git diff abc123..HEAD');
    // the close comment carries yellows + implementer notes for human triage
    const closePrompt = calls.find(c => c.label === 'close:#3')!.prompt;
    expect(closePrompt).toContain('naming nit');
    expect(closePrompt).toContain('found stale docs');
    expect(closePrompt).toContain('gate green tail');
  });

  it('halts the whole drain with ESCALATED when the planner escalates', async () => {
    const { calls, invokeAgent } = script([
      ['baseline', greenGate],
      ['queue:', () => ({ found: true, number: 9, title: 'Impossible', body: 'spec conflict' })],
      ['plan:#9', () => ({ baseSha: 'abc', sizing: 'n/a', tasks: [{ id: 'x', title: 'x', instructions: 'x', files: ['f'] }], escalate: 'missing decision' })],
      ['escalate:#9', () => ({ done: true })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(implementTicketsWorkflow, {});
    expect(result.result).toMatchObject({
      signal: 'ESCALATED',
      results: [{ ticket: 9, outcome: 'escalated', why: 'planning: missing decision' }],
    });
    // escalation swaps in-progress for needs-info on the ticket
    expect(calls.find(c => c.label === 'escalate:#9')!.prompt).toContain('--add-label needs-info');
    // the drain stopped — no implement/review stages ran
    expect(calls.some(c => c.label.startsWith('implement:'))).toBe(false);
  });

  it('treats a dead reviewer as a standing red (synthetic), escalating instead of merging unreviewed work', async () => {
    const { calls, invokeAgent } = script([
      ['baseline', greenGate],
      ['queue:', () => ({ found: true, number: 4, title: 'T', body: 'criteria' })],
      ['plan:#4', () => ({ baseSha: 'sha', sizing: 'solo', tasks: [{ id: 's', title: 's', instructions: 'i', files: ['f'] }] })],
      ['implement:#4', () => ({ commits: ['c'], criteria: [], touchedApps: false })],
      ['live:#4', () => ({ pass: true, skipped: true, evidence: 'no runtime surface' })],
      [
        'review:#4',
        () => {
          throw new Error('reviewer died');
        },
      ],
      ['escalate:#4', () => ({ done: true })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(implementTicketsWorkflow, {});
    expect(result.result).toMatchObject({ signal: 'ESCALATED' });
    const escalatePrompt = calls.find(c => c.label === 'escalate:#4')!.prompt;
    expect(escalatePrompt).toContain('red finding(s) standing');
    expect(escalatePrompt).toContain('the diff is unreviewed');
    // the reviewer only ran once — a dead reviewer is not retried into a pass
    expect(calls.filter(c => c.label.startsWith('review:#4')).length).toBe(1);
  });

  it('runs team scope in dependency waves and feeds implementer reports to the integrator', async () => {
    let queueCalls = 0;
    const { calls, invokeAgent } = script([
      ['baseline', greenGate],
      [
        'queue:',
        () => (queueCalls++ === 0 ? { found: true, number: 7, title: 'Big', body: 'many criteria' } : { found: false }),
      ],
      [
        'plan:#7',
        () => ({
          baseSha: 'base7',
          sizing: 'two slices + integration',
          overview: 'foundation then fan-out',
          tasks: [
            { id: 'core', title: 'Core', instructions: 'build core', files: ['src/core.ts'] },
            { id: 'edge', title: 'Edge', instructions: 'build edge', files: ['src/edge.ts'], dependsOn: ['core'] },
          ],
        }),
      ],
      ['impl:#7:core', () => ({ files: ['src/core.ts'], summary: 'core built' })],
      ['impl:#7:edge', () => ({ files: ['src/edge.ts'], summary: 'edge built, wire index export' })],
      [
        'integrate:#7',
        () => ({ commits: ['feat: big (#7)'], criteria: [{ criterion: 'c', evidence: 'e' }], touchedApps: true }),
      ],
      ['live:#7', () => ({ pass: true, evidence: 'exercised' })],
      ['review:#7', () => ({ findings: [] })],
      ['verify:#7', () => ({ green: true, tail: 'tail' })],
      ['close:#7', () => ({ done: true })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(implementTicketsWorkflow, {});
    expect(result.result).toMatchObject({ signal: 'QUEUE DRAINED' });
    const labels = calls.map(c => c.label);
    // waves respect dependsOn ordering: core before edge, integrator after both
    expect(labels.indexOf('impl:#7:core')).toBeLessThan(labels.indexOf('impl:#7:edge'));
    expect(labels.indexOf('impl:#7:edge')).toBeLessThan(labels.indexOf('integrate:#7'));
    const integratePrompt = calls.find(c => c.label === 'integrate:#7')!.prompt;
    expect(integratePrompt).toContain('core built');
    expect(integratePrompt).toContain('wire index export');
    // touchedApps=true makes verify demand the full build too
    expect(calls.find(c => c.label === 'verify:#7')!.prompt).toContain('full build');
  });

  it('escalates on a dependency cycle in the plan', async () => {
    const { calls, invokeAgent } = script([
      ['baseline', greenGate],
      ['queue:', () => ({ found: true, number: 8, title: 'Cyclic', body: 'b' })],
      [
        'plan:#8',
        () => ({
          baseSha: 'sha8',
          sizing: 'split',
          tasks: [
            { id: 'a', title: 'A', instructions: 'i', files: ['a.ts'], dependsOn: ['b'] },
            { id: 'b', title: 'B', instructions: 'i', files: ['b.ts'], dependsOn: ['a'] },
          ],
        }),
      ],
      ['escalate:#8', () => ({ done: true })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(implementTicketsWorkflow, {});
    expect(result.result).toMatchObject({ signal: 'ESCALATED' });
    expect(calls.find(c => c.label === 'escalate:#8')!.prompt).toContain('dependency cycle');
  });

  it('returns CLOSE FAILED (work committed) when the close is unconfirmed', async () => {
    const { invokeAgent } = script([
      ['baseline', greenGate],
      ['queue:', () => ({ found: true, number: 2, title: 'T2', body: 'b' })],
      ['plan:#2', () => ({ baseSha: 's', sizing: 'solo', tasks: [{ id: 's', title: 's', instructions: 'i', files: ['f'] }] })],
      ['implement:#2', () => ({ commits: ['c1'], criteria: [], touchedApps: false })],
      ['live:#2', () => ({ pass: true, skipped: true, evidence: 'docs only' })],
      ['review:#2', () => ({ findings: [] })],
      ['verify:#2', () => ({ green: true, tail: 't' })],
      ['close:#2', () => ({ done: false, note: 'gh failed' })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(implementTicketsWorkflow, {});
    expect(result.result).toMatchObject({
      signal: 'CLOSE FAILED',
      results: [{ ticket: 2, outcome: 'close-failed', commits: ['c1'] }],
    });
  });

  it('respects the maxTickets cap', async () => {
    let n = 0;
    const { calls, invokeAgent } = script([
      ['baseline', greenGate],
      ['queue:', () => ({ found: true, number: ++n, title: `T${n}`, body: 'b' })],
      ['plan:', () => ({ baseSha: 's', sizing: 'solo', tasks: [{ id: 's', title: 's', instructions: 'i', files: ['f'] }] })],
      ['implement:', () => ({ commits: ['c'], criteria: [], touchedApps: false })],
      ['live:', () => ({ pass: true, skipped: true, evidence: 'n/a' })],
      ['review:', () => ({ findings: [] })],
      ['verify:', () => ({ green: true, tail: 't' })],
      ['close:', () => ({ done: true })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(implementTicketsWorkflow, { maxTickets: 2 });
    expect(result.result).toMatchObject({ signal: 'QUEUE DRAINED' });
    expect((result.result as { results: unknown[] }).results).toHaveLength(2);
    expect(calls.filter(c => c.label.startsWith('close:')).length).toBe(2);
  });
});

describe('wayfinder-grilling', () => {
  const ticket = { number: 18, title: 'Pick the payment default', body: 'Proposed default: X. Unblocks: #20' };

  it('rejects without a map number (input validation, jd throw semantics)', async () => {
    const { invokeAgent } = script([]);
    restores.push(configureT0Runner({ invokeAgent }));
    await expect(run(wayfinderGrillingWorkflow, {})).rejects.toThrow(/map/);
  });

  it('returns NO GRILLING TICKETS on an empty frontier', async () => {
    const { invokeAgent } = script([['frontier', () => ({ tickets: [] })]]);
    restores.push(configureT0Runner({ invokeAgent }));
    const result = await run(wayfinderGrillingWorkflow, { map: 12 });
    expect(result.result).toEqual({ signal: 'NO GRILLING TICKETS', recommendations: [] });
  });

  it('dryRun returns the frontier without claiming', async () => {
    const { calls, invokeAgent } = script([['frontier', () => ({ tickets: [ticket] })]]);
    restores.push(configureT0Runner({ invokeAgent }));
    const result = await run(wayfinderGrillingWorkflow, { map: 12, dryRun: true });
    expect(result.result).toEqual({ signal: 'DRY RUN', frontier: [{ number: 18, title: ticket.title }] });
    expect(calls.some(c => c.label.startsWith('claim:'))).toBe(false);
  });

  it('produces a ratification packet: claim → 5-lens panel → advocate → clean refuters', async () => {
    const { calls, invokeAgent } = script([
      ['frontier', () => ({ tickets: [ticket] })],
      ['panel-notes', () => 'ADR-0003 binds vocabulary'],
      ['claim:#18', () => 'claimed'],
      [
        'grill:#18:0',
        () => ({
          objections: [
            { severity: 'red', objection: 'conflicts ADR-0003', proposedResolution: 'align naming', grounding: 'ADR-0003' },
            { severity: 'yellow', objection: 'consider later', proposedResolution: 'note it', grounding: 'PRD §2' },
          ],
        }),
      ],
      ['grill:#18', () => ({ objections: [] })],
      [
        'advocate:#18',
        () => ({
          recommendation: 'Adopt option X with ADR-0003 naming',
          rationale: 'grounded in ADR-0003',
          unresolvedForHuman: ['brand color'],
        }),
      ],
      ['refute:#18', () => ({ refuted: false, strongestObjection: 'none', grounding: 'checked ADRs' })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(wayfinderGrillingWorkflow, { map: 12 });
    expect(result.status).toBe('success');
    expect(result.result).toMatchObject({
      signal: 'RATIFICATION PACKET READY',
      checkpoint: expect.stringContaining('Present to the human'),
      recommendations: [
        {
          ticket: 18,
          recommendation: 'Adopt option X with ADR-0003 naming',
          unresolvedForHuman: ['brand color'],
          dissent: [],
          yellows: ['consider later (PRD §2)'],
        },
      ],
    });
    // exactly 5 lenses fanned out, exactly one tracker write (the claim)
    expect(calls.filter(c => c.label.startsWith('grill:#18:')).length).toBe(5);
    expect(calls.filter(c => c.label.startsWith('claim:')).length).toBe(1);
    expect(calls.find(c => c.label.startsWith('claim:'))!.modelTier).toBe('haiku');
    // split context: refuters see the recommendation but never the advocate's rationale
    const refuterPrompt = calls.find(c => c.label.startsWith('refute:'))!.prompt;
    expect(refuterPrompt).toContain('Adopt option X');
    expect(refuterPrompt).not.toContain('grounded in ADR-0003');
    // clean refuters → only one review round
    expect(calls.filter(c => c.label.startsWith('refute:#18:r2')).length).toBe(0);
  });

  it('keeps the prior recommendation with standing dissent when the reviser is degenerate', async () => {
    const { calls, invokeAgent } = script([
      ['frontier', () => ({ tickets: [ticket] })],
      ['panel-notes', () => 'notes'],
      ['claim:#18', () => 'claimed'],
      ['grill:#18', () => ({ objections: [] })],
      [
        'advocate:#18',
        () => ({ recommendation: 'Original recommendation', rationale: 'r', unresolvedForHuman: [] }),
      ],
      ['refute:#18', () => ({ refuted: true, strongestObjection: 'misses ADR-0005', grounding: 'ADR-0005' })],
      ['revise:#18', () => ({ recommendation: 'test', rationale: 'r', unresolvedForHuman: [] })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(wayfinderGrillingWorkflow, { map: 12 });
    const rec = (result.result as { recommendations: Array<Record<string, unknown>> }).recommendations[0]!;
    // degenerate reviser (< 300 chars) never destroys the advocate's rec
    expect(rec.recommendation).toBe('Original recommendation');
    expect(rec.dissent).toEqual(['misses ADR-0005 (ADR-0005)', 'misses ADR-0005 (ADR-0005)']);
    // the loop stopped after the degenerate revision — no second refutation round
    expect(calls.filter(c => c.label.startsWith('refute:#18:r2')).length).toBe(0);
  });

  it('skips a ticket whose advocate fails and continues the drain', async () => {
    const t2 = { number: 19, title: 'Second', body: 'b' };
    const { invokeAgent } = script([
      ['frontier', () => ({ tickets: [ticket, t2] })],
      ['panel-notes', () => 'notes'],
      ['claim:', () => 'claimed'],
      ['grill:', () => ({ objections: [] })],
      [
        'advocate:#18',
        () => {
          throw new Error('advocate died');
        },
      ],
      ['advocate:#19', () => ({ recommendation: 'Rec for #19', rationale: 'r', unresolvedForHuman: [] })],
      ['refute:', () => ({ refuted: false, strongestObjection: 'n', grounding: 'g' })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(wayfinderGrillingWorkflow, { map: 12 });
    const recs = (result.result as { recommendations: Array<{ ticket: number }> }).recommendations;
    expect(recs.map(r => r.ticket)).toEqual([19]);
    expect((result.result as { signal: string }).signal).toBe('RATIFICATION PACKET READY');
  });
});

describe('wayfinder-research', () => {
  const ticket = { number: 14, title: 'Is the status queryable?', body: 'Sources: docs. Unblocks: #21' };

  it('returns NO RESEARCH TICKETS on an empty frontier', async () => {
    const { invokeAgent } = script([['frontier', () => ({ tickets: [] })]]);
    restores.push(configureT0Runner({ invokeAgent }));
    const result = await run(wayfinderResearchWorkflow, { map: 12 });
    expect(result.result).toEqual({ signal: 'NO RESEARCH TICKETS', resolved: [] });
  });

  it('resolves a ticket with skipVerify (no skeptics dispatched)', async () => {
    const { calls, invokeAgent } = script([
      ['frontier', () => ({ tickets: [ticket] })],
      ['claim:#14', () => 'claimed'],
      [
        'plan:#14',
        () => ({ angles: [{ question: 'Q1', sources: ['https://docs.example'] }, { question: 'Q2', sources: ['https://spec.example'] }] }),
      ],
      [
        'research:#14',
        () => ({
          claims: [{ claim: 'status is queryable', verdict: 'VERIFIED', sourceUrl: 'https://docs.example', quote: 'q', loadBearing: true }],
        }),
      ],
      ['record:#14', () => ({ docPath: 'docs/research/status.md', commit: 'docs(research): status — resolves #14', gist: 'yes, queryable' })],
      ['fog:#14', () => ({ actions: ['none'] })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(wayfinderResearchWorkflow, { map: 12, skipVerify: true });
    expect(result.result).toMatchObject({
      signal: 'RESOLVED',
      resolved: [{ ticket: 14, docPath: 'docs/research/status.md', gist: 'yes, queryable', fogActions: ['none'] }],
    });
    expect(calls.filter(c => c.label.startsWith('research:#14:')).length).toBe(2);
    expect(calls.some(c => c.label.startsWith('skeptic:'))).toBe(false);
  });

  it('downgrades a refuted load-bearing claim to UNVERIFIED with dissent — never deletes it', async () => {
    const { calls, invokeAgent } = script([
      ['frontier', () => ({ tickets: [ticket] })],
      ['claim:#14', () => 'claimed'],
      ['plan:#14', () => ({ angles: [{ question: 'Q1', sources: ['https://docs.example'] }] })],
      [
        'research:#14',
        () => ({
          claims: [
            { claim: 'API supports webhooks', verdict: 'VERIFIED', sourceUrl: 'https://docs.example', quote: 'q', loadBearing: true },
            { claim: 'minor detail', verdict: 'VERIFIED', sourceUrl: 'https://docs.example', quote: 'q', loadBearing: false },
          ],
        }),
      ],
      ['skeptic:#14:0', () => ({ refuted: true, reason: 'docs say webhooks are beta-only' })],
      ['skeptic:#14:1', () => ({ refuted: false, reason: 'source supports it' })],
      ['record:#14', () => ({ docPath: 'docs/research/webhooks.md', commit: 'c', gist: 'unsettled' })],
      ['fog:#14', () => ({ actions: ['none'] })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(wayfinderResearchWorkflow, { map: 12 });
    expect(result.result).toMatchObject({ signal: 'RESOLVED' });
    // only the load-bearing claim got skeptics (2 of them)
    expect(calls.filter(c => c.label.startsWith('skeptic:')).length).toBe(2);
    // the record agent sees the downgraded claim with its dissent, not a deletion
    const recordPrompt = calls.find(c => c.label === 'record:#14')!.prompt;
    expect(recordPrompt).toContain('"verdict": "UNVERIFIED"');
    expect(recordPrompt).toContain('docs say webhooks are beta-only');
    expect(recordPrompt).toContain('minor detail');
  });

  it('leaves the ticket claimed+open when the record agent fails, and continues', async () => {
    const t2 = { number: 15, title: 'Second question', body: 'b' };
    const { calls, invokeAgent } = script([
      ['frontier', () => ({ tickets: [ticket, t2] })],
      ['claim:', () => 'claimed'],
      ['plan:', () => ({ angles: [{ question: 'Q', sources: ['s'] }] })],
      ['research:', () => ({ claims: [] })],
      [
        'record:#14',
        () => {
          throw new Error('record died');
        },
      ],
      ['record:#15', () => ({ docPath: 'docs/research/second.md', commit: 'c', gist: 'answered' })],
      ['fog:#15', () => ({ actions: ['none'] })],
    ]);
    restores.push(configureT0Runner({ invokeAgent }));

    const result = await run(wayfinderResearchWorkflow, { map: 12, skipVerify: true });
    const resolved = (result.result as { resolved: Array<{ ticket: number }> }).resolved;
    expect(resolved.map(r => r.ticket)).toEqual([15]);
    // no fog check for the failed ticket
    expect(calls.some(c => c.label === 'fog:#14')).toBe(false);
  });
});
