/**
 * AFK subagent wiring (ticket 08): registers `pm-research`/`pm-benchmark` as
 * `AgentControllerSubagent`s so the built-in `subagent` tool exists at all —
 * core only creates it when `config.subagents?.length` is non-empty
 * (packages/core/src/agent-controller/agent-controller.ts), and the SDK
 * defaults `subagents` to `[]` (mastracode/sdk/src/index.ts). Without this,
 * pm-discovery's "fire AFK questions as parallel subagents" instruction is a
 * dead reference to a tool that was never registered.
 *
 * Both definitions are non-forked: a forked subagent ignores everything on
 * its definition (instructions/tools/allowedControllerTools) and instead
 * inherits the parent agent's conversation, which is exactly wrong here —
 * these subagents need their OWN narrow instructions and tool allowlist, and
 * they must run with no parent chat history (the harness fires several in
 * parallel; each task string is self-contained, naming its ticket path
 * repo-relative). Non-forked subagents still receive the parent's workspace
 * via tool context (`context?.workspace` in core's workspace tools), so
 * ticket 01's `readOnlyPaths` confinement carries over for free, and the
 * kb_status/kb_commit tools close over the pre-resolved mount regardless of
 * which agent instance calls them.
 *
 * Subagents have no skill loader, so the SKILL.md bodies' relative link to
 * `../shared/PROTOCOL.md` is dead in a fresh Agent — the protocol text is
 * inlined into `instructions` below instead of linked.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { AgentControllerSubagent } from '@mastra/core/agent-controller';
import { MC_TOOLS } from '@mastra/code-sdk/tool-names';

import { getHarnessDir } from './config.js';

/** Strips the `---\n...\n---\n` YAML frontmatter block a SKILL.md opens with. */
function stripFrontmatter(markdown: string): string {
  const match = markdown.match(/^---\n[\s\S]*?\n---\n/);
  return match ? markdown.slice(match[0].length).trimStart() : markdown;
}

/**
 * Strips every `<!-- main-session-only --> ... <!-- /main-session-only -->`
 * block from shared skill/protocol prose before it is inlined into a
 * subagent prompt (ticket 08). Those blocks hold claims that are only true
 * for the main session — e.g. "denied outright by the pre-tool-use hook" —
 * which is invisible in rendered markdown for main-agent skills that link
 * the file relatively, but must not leak into a subagent's `instructions`
 * string, since these subagents have no shell/hook at all
 * (`allowedWorkspaceTools` below excludes `execute_command`).
 *
 * Throws on an unbalanced/unclosed marker pair so a malformed edit to the
 * shared source fails loudly (in tests) instead of silently leaking the
 * block back into subagent prompts.
 */
function stripMainSessionOnly(markdown: string): string {
  const OPEN = '<!-- main-session-only -->';
  const CLOSE = '<!-- /main-session-only -->';
  let result = '';
  let cursor = 0;
  while (true) {
    const openIndex = markdown.indexOf(OPEN, cursor);
    if (openIndex === -1) {
      // No more opens: any stray close left in the remainder is unbalanced.
      if (markdown.indexOf(CLOSE, cursor) !== -1) {
        throw new Error(`stripMainSessionOnly: found "${CLOSE}" with no matching "${OPEN}"`);
      }
      result += markdown.slice(cursor);
      break;
    }
    const closeIndex = markdown.indexOf(CLOSE, openIndex + OPEN.length);
    if (closeIndex === -1) {
      throw new Error(`stripMainSessionOnly: found "${OPEN}" with no matching "${CLOSE}"`);
    }
    result += markdown.slice(cursor, openIndex);
    cursor = closeIndex + CLOSE.length;
  }
  return result;
}

function readSkillBody(skillId: string, harnessDir: string): string {
  const skillPath = join(harnessDir, 'skills', skillId, 'SKILL.md');
  return stripMainSessionOnly(stripFrontmatter(readFileSync(skillPath, 'utf8')));
}

function readProtocol(harnessDir: string): string {
  const protocolPath = join(harnessDir, 'skills', 'shared', 'PROTOCOL.md');
  return stripMainSessionOnly(readFileSync(protocolPath, 'utf8').trim());
}

/**
 * Preamble shared by both AFK subagents — decides everything the SKILL.md
 * bodies leave to session/protocol context that a fresh, history-less
 * subagent Agent does not have:
 *
 * - The parent session already ran session-open (the SessionStart hook runs
 *   `pdlc-sync.mjs session-init`) — never pull/repair/reset/stash here, just
 *   `kb_status` then work.
 * - Artifacts land only via `kb_commit` — these subagents have no shell
 *   (`allowedWorkspaceTools` below excludes `execute_command` and friends),
 *   so `kb_commit` is the only path to git that exists for them at all.
 * - `intent` is mandatory on every `kb_commit` call a research or benchmark
 *   run makes, because both runs stage more than one primary-verb doc in a
 *   single transition (a research run stages resolve(Question) + add(
 *   Research) + add(Evidence); a benchmark re-run stages run(Benchmark) +
 *   add(Evidence)) and `deriveCommitInfo` refuses a multi-primary commit
 *   with no selector. `intent` is a selector, not an authority: a wrong
 *   verb/type is refused, not honored — `type` is the doc's own frontmatter
 *   `type:` value, case-sensitive, and `id` is the file's basename minus
 *   `.md`.
 * - Concurrency: other subagents share this working tree. A `needs-you` or
 *   `needs-intent` result may reflect another subagent's mid-write files
 *   swept in by this run's own `git add -A`  — retry the commit rather than
 *   inventing a workaround; the commit lock and okf-check gate are the
 *   designed mitigations.
 */
const PREAMBLE = `You are running as an AFK subagent with no parent conversation history — the task text below is everything you know; if it neither names a ticket path nor explicitly states it is a ticketless run, you cannot proceed and should say so in your summary instead of guessing.

The parent session already opened this repo (the SessionStart hook ran session-init) — never pull, rebase, reset, or stash; just call \`kb_status\` first, then do the work described below. You have no shell — file and search tools only; every artifact lands via \`kb_commit\`.

**Always pass \`intent\` on \`kb_commit\`.** A research run stages resolve + add + add in one transition; a benchmark run stages run + add (or, for a first-ever benchmark, add + add). Every one of these is a multi-primary-verb commit, and \`kb_commit\` refuses those without a selector. Use \`resolve:Question:<NN-slug>\` for a ticket-fired research or benchmark run, \`run:Benchmark:<slug>\` for a ticketless benchmark re-run, or \`add:Benchmark:<slug>\` for a ticketless first-ever benchmark creation (no prior benchmark doc exists to "run" against). \`intent\` selects among the staged docs — it never overrides what the diff actually says, so a wrong verb or type (e.g. \`resolve:question:...\` lowercase, or \`run\` when the diff says \`add\`) is refused.

This working tree may be shared with other subagents running in parallel. If \`kb_commit\` comes back \`needs-you\` or \`needs-intent\` in a way that looks like someone else's in-flight write, retry once the transition below is actually complete rather than inventing a new commit strategy.

End your turn with a concise summary: the deltas or answer, and the repo-relative paths you landed.

---
`;

function buildInstructions(skillId: 'pm-research' | 'pm-benchmark', harnessDir: string): string {
  return `${PREAMBLE}\n${readSkillBody(skillId, harnessDir)}\n\n---\n\n${readProtocol(harnessDir)}`;
}

const AFK_ALLOWED_CONTROLLER_TOOLS = ['kb_status', 'kb_commit', 'web_search', 'web_extract'];

/**
 * Workspace tool allowlist for the AFK subagents. Neither Agent hooks nor
 * the guard-git PreToolUse hook are threaded into subagent Agents (hooks
 * only exist on `codeAgent`, mastracode/sdk/src/index.ts:598), so the only
 * mechanism that confines these subagents to file/search tools — and keeps
 * a shell out of their hands entirely — is core's `streamPrepareStep`
 * filtering (packages/core/src/agent-controller/tools.ts), which activates
 * only when the definition sets `allowedWorkspaceTools`. Deliberately
 * excludes `execute_command`, `get_process_output`, `kill_process`,
 * `delete_file`, and `ast_smart_edit`.
 */
const AFK_ALLOWED_WORKSPACE_TOOLS = [
  MC_TOOLS.VIEW,
  MC_TOOLS.WRITE_FILE,
  MC_TOOLS.STRING_REPLACE_LSP,
  MC_TOOLS.FIND_FILES,
  MC_TOOLS.SEARCH_CONTENT,
  MC_TOOLS.FILE_STAT,
  MC_TOOLS.MKDIR,
];

/**
 * `pm-research`/`pm-benchmark` — the two AFK subagent definitions pm-discovery
 * fires from the frontier. Both non-forked, both capped at 100 steps (these
 * runs chase primary sources and can take many tool calls), no
 * `defaultModelId` so each falls back to whatever model the current mode is
 * already using.
 *
 * `harnessDirOverride` optionally overrides the `import.meta.url`-derived
 * bundled harness directory (same override pattern as
 * `buildPdlcHarnessConfig`, config.ts) — callers running under a bundler that
 * rewrites/loses `import.meta.url` semantics (e.g. the web entry under
 * `mastra build`) must resolve the harness dir themselves and pass it here.
 */
export function buildPdlcSubagents(harnessDirOverride?: string): AgentControllerSubagent[] {
  const harnessDir = harnessDirOverride ?? getHarnessDir();
  return [
    {
      id: 'pm-research',
      name: 'PM Research',
      description:
        'Investigate a product question against high-trust primary sources and land the findings as an immutable Research doc in the bundle. Fired AFK by pm-discovery for `question_type: research` tickets.',
      instructions: buildInstructions('pm-research', harnessDir),
      allowedControllerTools: AFK_ALLOWED_CONTROLLER_TOOLS,
      allowedWorkspaceTools: AFK_ALLOWED_WORKSPACE_TOOLS,
      maxSteps: 100,
      forked: false,
    },
    {
      id: 'pm-benchmark',
      name: 'PM Benchmark',
      description:
        "Run or refresh a competitor benchmark — rewrite the competitor's living doc lens-by-lens so the git diff shows what changed. Fired AFK by pm-discovery for `question_type: benchmark` tickets.",
      instructions: buildInstructions('pm-benchmark', harnessDir),
      allowedControllerTools: AFK_ALLOWED_CONTROLLER_TOOLS,
      allowedWorkspaceTools: AFK_ALLOWED_WORKSPACE_TOOLS,
      maxSteps: 100,
      forked: false,
    },
  ];
}
