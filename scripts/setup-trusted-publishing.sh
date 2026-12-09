#!/usr/bin/env bash
# Trust this repository's release workflow to publish every public workspace
# package to npm through OIDC (npm trusted publishing).
#
# Run it once, locally, as an npm owner of the @api-extractor-tools packages:
#
#   scripts/setup-trusted-publishing.sh            # configure every package
#   scripts/setup-trusted-publishing.sh --dry-run  # show what it would do
#
# Requirements (from `npm help trust`):
#   - npm 11.15.0 or later. Older npm is bypassed with `npx npm@^11.15.0`.
#   - You are logged in (`npm login`) with 2FA enabled on your account.
#     Granular tokens that bypass 2FA are not accepted.
#   - Each package already exists on the registry.
#
# The first `npm trust` call asks for 2FA in the browser. Tick the option to
# skip 2FA for the next 5 minutes so the remaining packages go through.
set -euo pipefail

REPO="mike-north/api-extractor-tools"
WORKFLOW="release.yml"
ENVIRONMENT="npm-publish"

DRY_RUN=false
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

cd "$(dirname "$0")/.."

# Use the installed npm when it is new enough, otherwise a pinned one.
NPM=(npm)
if ! node -e '
  const [a, b] = process.argv[1].split(".").map(Number)
  process.exit(a > 11 || (a === 11 && b >= 15) ? 0 : 1)
' "$(npm --version)"; then
  echo "npm $(npm --version) is older than 11.15.0; using npx npm@^11.15.0"
  NPM=(npx --yes npm@^11.15.0)
fi

user="$("${NPM[@]}" whoami)" || {
  echo "Not logged in to npm. Run 'npm login' first." >&2
  exit 1
}
echo "Logged in to npm as $user"

# Every public workspace package, from its package.json.
# (A read loop rather than mapfile, which macOS's bash 3.2 lacks.)
packages=()
while IFS= read -r name; do
  packages+=("$name")
done < <(node -e '
  const fs = require("fs")
  for (const dir of fs.readdirSync("tools")) {
    const file = `tools/${dir}/package.json`
    if (!fs.existsSync(file)) continue
    const pkg = JSON.parse(fs.readFileSync(file, "utf8"))
    if (!pkg.private) console.log(pkg.name)
  }
')
echo "Packages: ${#packages[@]}"
if ((${#packages[@]} == 0)); then
  echo "No public packages found under tools/." >&2
  exit 1
fi

failed=()
for pkg in "${packages[@]}"; do
  echo
  echo "== $pkg"
  if ! "${NPM[@]}" view "$pkg" name >/dev/null; then
    echo "   could not read it from the registry (missing, or a network or auth error)" >&2
    failed+=("$pkg")
    continue
  fi

  # The registry allows one trusted publisher per package, so skip packages
  # that already have one. With no configuration, the list prints nothing.
  # If listing fails (for example it wants 2FA, which cannot prompt inside
  # $(...)), go on: creating runs on the terminal, and a conflict is an error.
  if existing="$("${NPM[@]}" trust list "$pkg" --json 2>/dev/null)" &&
    [[ -n "$existing" ]]; then
    echo "   already has a trusted publisher; leaving it as is:"
    echo "$existing" | sed 's/^/   /'
    echo "   (to replace it: npm trust revoke --id <id> $pkg, then rerun)"
    continue
  fi

  cmd=("${NPM[@]}" trust github "$pkg"
    --repo "$REPO" --file "$WORKFLOW" --env "$ENVIRONMENT"
    --allow-publish --yes)
  if $DRY_RUN; then
    echo "   would run: ${cmd[*]}"
    continue
  fi
  if "${cmd[@]}"; then
    echo "   trusted $REPO/.github/workflows/$WORKFLOW ($ENVIRONMENT)"
  else
    failed+=("$pkg")
  fi
  # npm recommends a pause between calls to avoid rate limiting.
  sleep 2
done

echo
if ((${#failed[@]})); then
  echo "Failed: ${failed[*]}" >&2
  echo "Rerun the script to retry; configured packages are skipped." >&2
  exit 1
fi
echo "Done. Check one with: npm trust list ${packages[0]}"
echo "After the first release publishes through OIDC, delete the NPM_TOKEN"
echo "secret. Disallowing token publishing on npmjs.com also blocks manual"
echo "'pnpm release' from your machine."
