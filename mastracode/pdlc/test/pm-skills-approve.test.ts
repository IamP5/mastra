// pm-skills-approve.test.ts — substring-presence sentinel test (same style
// as subagents.test.ts's instruction assertions): pm-backlog and pm-handoff
// must carry sanctioned copy for the "landing the ready flip" moment (`pdlc
// approve <spec-id>`, run by the PM themselves) and must never leak the
// underlying pdlc-sync.mjs script or raw JSON into what the agent says.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const skillsDir = path.join(here, '..', 'harness', 'skills');

function readSkill(id: string): string {
  return fs.readFileSync(path.join(skillsDir, id, 'SKILL.md'), 'utf8');
}

/**
 * Isolates just the "Landing the ready flip" section — pm-handoff's `## The
 * run` legitimately shells out to `pdlc-sync.mjs tracker` elsewhere in the
 * file (an unrelated, already-established agent-facing subcommand); this
 * ticket's forbidden-vocabulary rule is scoped to the PM-facing copy this
 * section sanctions, not every pdlc-sync.mjs mention in the whole skill.
 */
function readyFlipSection(text: string): string {
  const match = text.match(/## Landing the ready flip\n([\s\S]*?)(?:\n## |$)/);
  if (!match) throw new Error('missing "## Landing the ready flip" section');
  return match[1] ?? '';
}

describe.each(['pm-backlog', 'pm-handoff'])('%s SKILL.md — landing the ready flip', (id) => {
  it('tells the agent to hand the PM `pdlc approve <spec-id>`, never pdlc-sync.mjs or raw JSON', () => {
    const section = readyFlipSection(readSkill(id));
    expect(section).toContain('pdlc approve');
    expect(section).not.toContain('pdlc-sync.mjs');
    expect(section).not.toMatch(/\{"ok"/); // no raw JSON example ever quoted at the PM
  });
});
