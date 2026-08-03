#!/usr/bin/env bash
# Superseded pull-first logic removed (issue 10 §9 amendment: recovery and
# rebase-abort must precede pull — a dirty tree makes `git pull --rebase`
# mechanically unexecutable, and autostash is banned). All ordering now lives
# in pdlc-sync.mjs's session-init subcommand, which hooks.json invokes
# directly. This script is kept only as the manifest-tracked asset ticket 04
# already shipped; it forwards verbatim.
set -euo pipefail
exec node "$(git rev-parse --show-toplevel)/.pdlc/pdlc-sync.mjs" session-init
