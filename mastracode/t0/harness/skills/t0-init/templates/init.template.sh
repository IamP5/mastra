#!/bin/bash
set -e

echo "=== Harness init: {{REPO_NAME}} ==="

# --- Knowledge bundle conformance (OKF — .t0-code/knowledge.md) ---
bash "$(dirname "$0")/.t0-code/knowledge/okf-check.sh"

# --- Environment + verification gate ---
# Replace this block with the project's real commands (confirmed with the user):
# install dependencies, typecheck, lint, test — in that order, each failing loudly.
{{VERIFICATION}}

echo "=== Verification complete ==="
echo ""
echo "Next steps:"
echo "1. Pick ONE issue: gh issue list --label ready-for-agent --state open"
echo "2. Claim it, implement only that issue, re-run ./init.sh before closing"
