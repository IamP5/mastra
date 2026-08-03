/**
 * Pure resolution logic for the KB internal-link hook (G9, ticket 12).
 *
 * `Markdown`'s `link` renderer flags scheme-less relative hrefs with
 * `data-internal-href`; `KbPage` wires `onInternalLink` to this resolver to
 * turn a click into an in-app `/kb/*` navigation. Kept dependency-free (no
 * `node:path`) so it stays trivially bundleable for the browser.
 */

/** POSIX join + `.`/`..` normalization, without ever escaping above the join root. */
function posixJoin(dir: string, href: string): string {
  const parts = [...(dir ? dir.split('/') : []), ...href.split('/')];
  const stack: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return stack.join('/');
}

/**
 * Resolve a clicked link's href against the directory of `currentDocPath`
 * (mount-relative POSIX path of the doc currently open). Returns the
 * resolved mount-relative path when it targets another markdown doc, or
 * `null` when it doesn't (non-.md target, empty after stripping) — callers
 * should fall through to default anchor behavior in that case.
 */
export function resolveInternalKbLink(currentDocPath: string, href: string): string | null {
  const stripped = href.split('#')[0]!.split('?')[0]!;
  if (!stripped) return null;

  const lastSlash = currentDocPath.lastIndexOf('/');
  const dir = lastSlash === -1 ? '' : currentDocPath.slice(0, lastSlash);
  const resolved = posixJoin(dir, stripped);

  return resolved.endsWith('.md') ? resolved : null;
}
