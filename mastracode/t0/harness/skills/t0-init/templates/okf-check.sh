#!/usr/bin/env bash
# OKF v0.1 conformance check for the docs/ knowledge bundle (see .t0-code/knowledge.md).
# - Every non-reserved .md must open with YAML frontmatter containing a non-empty `type`.
# - index.md files must NOT have frontmatter, except the bundle root (okf_version lives there).
# Installed at .t0-code/knowledge/okf-check.sh — it locates the repo root relative to its own path.
set -euo pipefail
cd "$(dirname "$0")/../.."

BUNDLE="docs"
fail=0

while IFS= read -r f; do
  base="$(basename "$f")"
  first="$(head -1 "$f")"
  if [[ "$base" == "index.md" || "$base" == "log.md" ]]; then
    if [[ "$first" == "---" && "$f" != "$BUNDLE/index.md" ]]; then
      echo "FAIL $f: reserved file must not have frontmatter (only the bundle-root index may)"
      fail=1
    fi
    continue
  fi
  if [[ "$first" != "---" ]]; then
    echo "FAIL $f: missing YAML frontmatter"
    fail=1
    continue
  fi
  if ! awk 'NR==1{next} /^---$/{exit} /^type:[[:space:]]*[^[:space:]]/{found=1} END{exit !found}' "$f"; then
    echo "FAIL $f: frontmatter has no non-empty type field"
    fail=1
  fi
done < <(find "$BUNDLE" -name '*.md' | sort)

if [[ "$fail" -eq 0 ]]; then
  echo "OKF check passed: $(find "$BUNDLE" -name '*.md' | wc -l | tr -d ' ') markdown files conformant"
fi
exit "$fail"
