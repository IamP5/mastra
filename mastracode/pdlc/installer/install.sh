#!/usr/bin/env bash
# pdlc-studio installer (ticket 18 §A) — curl | bash.
#
#   curl -fsSL <release-url>/install.sh | bash
#
# Provisions a private Node 22 runtime and the pdlc-studio app entirely under
# $HOME/.pdlc-studio/ — it never touches system Node, nvm, or any global
# state besides ONE marker-guarded PATH line appended to the user's shell rc.
# No sudo, ever. Re-running this script is the repair path: every step is
# idempotent (checked before it does anything destructive).
#
# Publish channel: GitHub Release tarballs, NOT npm — see
# scripts/build-release.mjs's header for why (the package is `private: true`
# with `workspace:^` deps that a bare `npm pack` can't install standalone).
#
# macOS and Linux only. Windows is deferred — this script exits with a clear
# message rather than attempting anything on win32/MSYS/Cygwin.
set -euo pipefail

# ---------------------------------------------------------------------------
# Config (overridable via env for testing / self-hosted mirrors)
# ---------------------------------------------------------------------------
PDLC_HOME="${PDLC_HOME:-$HOME/.pdlc-studio}"
PDLC_RELEASE_REPO="${PDLC_RELEASE_REPO:-mastra-ai/pdlc-studio-releases}"
PDLC_RELEASE_TAG="${PDLC_RELEASE_TAG:-latest}"
# Direct tarball URL override — bypasses GitHub Releases entirely (used by
# the smoke-test skill and CI, which build a tarball locally rather than
# publishing one).
PDLC_RELEASE_TARBALL_URL="${PDLC_RELEASE_TARBALL_URL:-}"
NODE_VERSION="${PDLC_NODE_VERSION:-22.19.0}"

RUNTIME_DIR="$PDLC_HOME/runtime"
APP_DIR="$PDLC_HOME/app"
BIN_DIR="$PDLC_HOME/bin"
INSTALL_JSON="$PDLC_HOME/install.json"

log() { printf '[pdlc-install] %s\n' "$1"; }
die() {
  printf '[pdlc-install] error: %s\n' "$1" >&2
  exit 1
}

# ---------------------------------------------------------------------------
# 1. OS/arch detection — macOS + Linux only
# ---------------------------------------------------------------------------
case "$(uname -s)" in
  Darwin) OS=darwin ;;
  Linux) OS=linux ;;
  *) die "unsupported OS ($(uname -s)) — pdlc-studio's installer supports macOS and Linux only (Windows is deferred; see the docs for a manual install)." ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) ARCH=x64 ;;
  arm64 | aarch64) ARCH=arm64 ;;
  *) die "unsupported CPU architecture ($(uname -m))." ;;
esac

log "detected $OS/$ARCH"

mkdir -p "$PDLC_HOME" "$RUNTIME_DIR" "$APP_DIR" "$BIN_DIR"

# ---------------------------------------------------------------------------
# 2. Private Node runtime — never touches system Node/nvm.
# ---------------------------------------------------------------------------
NODE_DIST="node-v${NODE_VERSION}-${OS}-${ARCH}"
NODE_HOME="$RUNTIME_DIR/$NODE_DIST"
NODE_BIN="$NODE_HOME/bin/node"
NPM_BIN="$NODE_HOME/bin/npm"

if [ -x "$NODE_BIN" ]; then
  log "private Node runtime already present ($NODE_DIST) — skipping download"
else
  NODE_URL="https://nodejs.org/dist/v${NODE_VERSION}/${NODE_DIST}.tar.gz"
  log "downloading Node ${NODE_VERSION} ($OS/$ARCH)"
  TMP_NODE_TARBALL="$(mktemp)"
  trap 'rm -f "$TMP_NODE_TARBALL"' EXIT
  curl -fsSL "$NODE_URL" -o "$TMP_NODE_TARBALL" || die "failed to download Node from $NODE_URL"
  tar -xzf "$TMP_NODE_TARBALL" -C "$RUNTIME_DIR"
  rm -f "$TMP_NODE_TARBALL"
  trap - EXIT
fi

[ -x "$NODE_BIN" ] || die "Node runtime missing at $NODE_BIN after extraction"

# ---------------------------------------------------------------------------
# 3. App tarball — unpack into $APP_DIR (fresh unpack every run: the repair
#    path re-fetches, since a partial/corrupt prior unpack is the most common
#    reason to re-run this script).
# ---------------------------------------------------------------------------
if [ -n "$PDLC_RELEASE_TARBALL_URL" ]; then
  TARBALL_URL="$PDLC_RELEASE_TARBALL_URL"
elif [ "$PDLC_RELEASE_TAG" = "latest" ]; then
  # NOT releases/latest/download/... — GitHub's "latest release" resolution
  # excludes prereleases, and the publish workflow always writes the literal
  # tag "latest" (see .github/workflows/pdlc-prebuilt.yml), so resolve that
  # tag directly rather than relying on GitHub's separate "latest release"
  # concept, which the workflow's `prerelease` setting could otherwise defeat.
  TARBALL_URL="https://github.com/${PDLC_RELEASE_REPO}/releases/download/latest/pdlc-studio.tar.gz"
else
  TARBALL_URL="https://github.com/${PDLC_RELEASE_REPO}/releases/download/${PDLC_RELEASE_TAG}/pdlc-studio.tar.gz"
fi

log "downloading pdlc-studio from $TARBALL_URL"
TMP_APP_TARBALL="$(mktemp)"
trap 'rm -f "$TMP_APP_TARBALL"' EXIT
curl -fsSL "$TARBALL_URL" -o "$TMP_APP_TARBALL" || die "failed to download the app tarball from $TARBALL_URL (set PDLC_RELEASE_TARBALL_URL to override)"

rm -rf "$APP_DIR"
mkdir -p "$APP_DIR"
tar -xzf "$TMP_APP_TARBALL" -C "$APP_DIR"
rm -f "$TMP_APP_TARBALL"
trap - EXIT

[ -f "$APP_DIR/package.json" ] || die "app tarball did not contain a package.json at its root"

# ---------------------------------------------------------------------------
# 4. Private npm install — public deps only (the monorepo-internal closure is
#    vendored as vendor/*.tgz + package.json overrides by build-release.mjs).
#    `npm ci` (not `npm install`) so the shipped package-lock.json pins every
#    public/transitive dep to exact resolved versions — deterministic across
#    re-runs and reproducible for rollback to an older tarball.
# ---------------------------------------------------------------------------
log "installing dependencies (this can take a minute)"
(cd "$APP_DIR" && "$NPM_BIN" ci --omit=dev --no-audit --no-fund) || die "npm ci failed inside $APP_DIR"

# ---------------------------------------------------------------------------
# 5. bin/pdlc shim — always points at THIS install's private Node + app.
# ---------------------------------------------------------------------------
SHIM_PATH="$BIN_DIR/pdlc"
cat > "$SHIM_PATH" <<EOF
#!/usr/bin/env bash
exec "$NODE_BIN" "$APP_DIR/dist/cli.js" "\$@"
EOF
chmod +x "$SHIM_PATH"
log "wrote shim at $SHIM_PATH"

# ---------------------------------------------------------------------------
# 6. PATH — ONE marker-guarded line, appended at most once, to whichever
#    shell rc the user's current shell uses. Never touches any other line.
# ---------------------------------------------------------------------------
PATH_MARKER="# added by pdlc-studio installer"
PATH_LINE="export PATH=\"$BIN_DIR:\$PATH\" $PATH_MARKER"

detect_rc_file() {
  case "${SHELL:-}" in
    */zsh) echo "$HOME/.zshrc" ;;
    */bash) echo "$HOME/.bashrc" ;;
    *) echo "$HOME/.profile" ;;
  esac
}

RC_FILE="$(detect_rc_file)"
touch "$RC_FILE"
if grep -qF "$PATH_MARKER" "$RC_FILE" 2>/dev/null; then
  log "PATH already configured in $RC_FILE — leaving it as-is"
else
  printf '\n%s\n' "$PATH_LINE" >> "$RC_FILE"
  log "added pdlc-studio to PATH in $RC_FILE (restart your shell, or run: export PATH=\"$BIN_DIR:\$PATH\")"
fi

# ---------------------------------------------------------------------------
# 7. git probe — record-only. Never invokes xcode-select or any installer;
#    a missing git is reported, not acted on (the wizard's GitHub screen
#    degrades to local-only mode when git/gh aren't available).
# ---------------------------------------------------------------------------
if command -v git >/dev/null 2>&1; then
  GIT_AVAILABLE=true
  GIT_VERSION="$(git --version 2>/dev/null | head -n1)"
else
  GIT_AVAILABLE=false
  GIT_VERSION=""
fi

cat > "$INSTALL_JSON" <<EOF
{
  "installedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "os": "$OS",
  "arch": "$ARCH",
  "nodeVersion": "$NODE_VERSION",
  "gitAvailable": $GIT_AVAILABLE,
  "gitVersion": "$GIT_VERSION"
}
EOF
log "wrote $INSTALL_JSON"

# ---------------------------------------------------------------------------
# 8. Verify.
# ---------------------------------------------------------------------------
INSTALLED_VERSION="$("$SHIM_PATH" --version 2>/dev/null || true)"
if [ -z "$INSTALLED_VERSION" ]; then
  die "install finished but \"$SHIM_PATH --version\" did not print anything — something is broken"
fi
# Require a semver-shaped value (e.g. "0.1.0") — guards against garbage
# output (terminal escape codes, error text, help text) silently passing this
# check just because it happened to be non-empty.
case "$INSTALLED_VERSION" in
  [0-9]*.[0-9]*.*) ;;
  *) die "install finished but \"$SHIM_PATH --version\" printed something that doesn't look like a version: \"$INSTALLED_VERSION\"" ;;
esac
log "pdlc-studio $INSTALLED_VERSION installed"

echo ""
echo "pdlc-studio is installed."
echo "Run: pdlc"
if ! command -v pdlc >/dev/null 2>&1; then
  echo "(open a new shell, or run: export PATH=\"$BIN_DIR:\$PATH\")"
fi
