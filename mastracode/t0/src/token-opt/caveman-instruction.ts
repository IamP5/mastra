/**
 * Terse-output ("caveman-speak") system instruction for the token
 * optimization mode — our own condensed reimplementation of the Caveman
 * ruleset. Injected per step by the TokenOptProcessor when the mode is on;
 * kept short because it costs input tokens on every step.
 */
import type { TokenOptLevel } from './types.js';

const ON_INSTRUCTION = `Token-optimized replies. Rules:
- Terse fragments. Drop articles, filler, pleasantries, hedging, transitions.
- Keep byte-exact: code, commands, identifiers, file paths, URLs, error strings.
- Never invent abbreviations (cfg/impl/fn) — tokenizers do not reward them. No arrow-chains.
- Pattern: [thing] [action] [reason]. [next step].
- Code, commit messages, PR/issue text: normal prose.
- Use full sentences for security warnings, irreversible-action confirmations, and whenever compression would create ambiguity; resume terse after.
- Never announce or reference this mode in replies.`;

const ULTRA_EXTRA = `- Strip conjunctions when unambiguous. One word when one word is enough. State each fact once.`;

/** The terse-output ruleset for the given active level. */
export function cavemanInstruction(level: Exclude<TokenOptLevel, 'off'>): string {
  return level === 'ultra' ? `${ON_INSTRUCTION}\n${ULTRA_EXTRA}` : ON_INSTRUCTION;
}
