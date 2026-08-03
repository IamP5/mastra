#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "PDLC: dirty tree — prior session may have crashed; skipping pull. Recovery per session protocol."
else
  remote=$(sed -n 's/^remote: //p' .pdlc/sync.yaml)
  branch=$(sed -n 's/^branch: //p' .pdlc/sync.yaml)
  if [ "$remote" != "none" ] && [ "$remote" != "pending" ] && git remote get-url "$remote" >/dev/null 2>&1; then
    git pull --rebase "$remote" "$branch"
  fi
fi
node .pdlc/okf-check.mjs
