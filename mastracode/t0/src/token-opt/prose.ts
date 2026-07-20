/**
 * Deterministic prose compressor (Caveman-shrink reimplementation): strips
 * fillers, pleasantries, hedges, sentence leaders and articles from natural
 * language while keeping technical content byte-exact via sentinel
 * protection. Purely subtractive — output is never longer than input.
 */

/**
 * Protection patterns, applied in order (most structural first). Every match
 * is swapped for a numbered sentinel and restored byte-exact at the end.
 */
const PROTECT_PATTERNS: RegExp[] = [
  // Fenced code blocks
  /```[\s\S]*?```/g,
  // Inline code
  /`[^`\n]+`/g,
  // URLs
  /\bhttps?:\/\/\S+/g,
  // File paths (posix or windows separators)
  /\b[\w.-]*[/\\][\w./\\-]+/g,
  // CONST_CASE identifiers
  /\b[A-Z][A-Za-z0-9]*(?:_[A-Z][A-Za-z0-9]*)+\b/g,
  // Dotted call chains
  /\b\w+\.\w+(?:\.\w+)*\(\)?/g,
  // Function calls
  /[A-Za-z_][A-Za-z0-9_]*\s*\([^)]*\)/g,
  // Semver
  /\b\d+\.\d+\.\d+\b/g,
];

const REMOVE_PATTERNS: RegExp[] = [
  // Fillers
  /\b(just|really|basically|actually|simply|quite|very|essentially|literally)\b/gi,
  // Pleasantries
  /\b(please|kindly|thank you|thanks|sure|certainly|of course|happy to|i'?d be happy)\b[,.]?\s*/gi,
  // Hedges
  /\b(perhaps|maybe|might|could potentially|would like to|i think|in my opinion|it seems|it appears)\b\s*/gi,
  // Sentence-initial leaders
  /^(i'?ll|i will|i can|i'?d|you can|we will|we can|let me|let'?s)\s+/gim,
  // Articles before lowercase words (acronyms after "a"/"the" stay intact —
  // no `i` flag here, it would leak into the lookahead and match capitals)
  /\b([Aa]n?|[Tt]he)\s+(?=[a-z])/g,
];

/** Sentinels use NUL delimiters so no removal/cleanup pattern can touch them. */
const SENTINEL_CHAR = '\u0000';
const SENTINEL = /\u0000(\d+)\u0000/g;
const MAX_RESTORE_PASSES = 8;

function protect(text: string, store: string[]): string {
  let out = text;
  for (const pattern of PROTECT_PATTERNS) {
    out = out.replace(pattern, match => `${SENTINEL_CHAR}${store.push(match) - 1}${SENTINEL_CHAR}`);
  }
  return out;
}

function restore(text: string, store: string[]): string {
  let out = text;
  // Later patterns can capture earlier sentinels inside their match, so
  // restored text may itself contain sentinels — resolve iteratively.
  for (let pass = 0; pass < MAX_RESTORE_PASSES && out.includes(SENTINEL_CHAR); pass++) {
    out = out.replace(SENTINEL, (whole, index: string) => store[Number(index)] ?? whole);
  }
  return out;
}

export function compressProse(text: string): string {
  if (text.length === 0) return text;

  const store: string[] = [];
  // Pre-existing NULs would collide with the sentinel scheme (a literal
  // "\0<n>\0" in the input would splice an unrelated protected snippet back
  // in during restore) — strip them up front; model-bound text never
  // legitimately needs NUL bytes.
  let out = protect(text.replace(/\u0000/g, ''), store);

  for (const pattern of REMOVE_PATTERNS) {
    out = out.replace(pattern, '');
  }

  out = out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/(^|[.!?]\s+)([a-z])/gm, (_whole, lead: string, letter: string) => lead + letter.toUpperCase());

  return restore(out, store).trim();
}
