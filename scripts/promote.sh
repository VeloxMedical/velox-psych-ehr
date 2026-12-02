#!/usr/bin/env bash
# Releases to PRODUCTION the exact image that is running on staging. Run it yourself in Azure Cloud Shell.
# The usual way is now to say "merge" to Claude (main moves to the staging commit and
# .github/workflows/deploy-production.yml releases it); this script is the manual fallback and rollback.
#
#   ./scripts/promote.sh                 # release what staging is running now
#   ./scripts/promote.sh 2d41152         # same, but refuse unless staging is running that commit
#   ./scripts/promote.sh --image <ref>   # put a specific earlier image back (rollback)
#
# Production is pinned by image digest, so re-tagging an image later can never change what runs.
# Each release is logged to ~/velox-psych-releases.log with the previous image, for rollback.
# Note: database migrations run when the new version starts; rolling back the code does not undo them.
set -euo pipefail
PREFIX="${PREFIX:-veloxpsych}"; PROD_ENV="${PROD_ENV:-prod}"; REPO="${REPO:-VeloxMedical/velox-psych-ehr}"
PROD_APP="$PREFIX-$PROD_ENV"; STG_APP="$PREFIX-stg"; LOG="$HOME/velox-psych-releases.log"

RG=$(az webapp list --query "[?name=='$PROD_APP'].resourceGroup | [0]" -o tsv)
[ -n "$RG" ] || { echo "Production app $PROD_APP not found (az account show)."; exit 1; }
fx() { az webapp config show -g "$RG" -n "$1" --query linuxFxVersion -o tsv | sed 's/^DOCKER|//'; }
url() { # custom domain if bound, otherwise azurewebsites.net
  local h; h=$(az webapp show -g "$RG" -n "$1" --query "hostNames[?!ends_with(@, 'azurewebsites.net')] | [0]" -o tsv)
  [ -n "$h" ] && [ "$h" != "None" ] || h=$(az webapp show -g "$RG" -n "$1" --query defaultHostName -o tsv)
  echo "https://$h"
}
health() { curl -fsS --max-time 10 "$1/healthz" 2>/dev/null || true; }

PROD_URL=$(url "$PROD_APP"); PROD_IMG=$(fx "$PROD_APP")
PROD_VER=$(health "$PROD_URL" | jq -r '.version // "unknown"' 2>/dev/null || echo unknown)

if [ "${1:-}" = "--image" ]; then
  TARGET="${2:?image reference, e.g. from ~/velox-psych-releases.log}"; SHA=""
  echo "ROLLBACK: production will run $TARGET"
else
  STG_IMG=$(fx "$STG_APP"); STG_URL=$(url "$STG_APP")
  SHA="${STG_IMG##*:}"
  [[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "Staging runs '$STG_IMG', which isn't a commit build from the pipeline. Deploy to staging first."; exit 1; }
  if [ -n "${1:-}" ] && [[ "$SHA" != "$1"* ]]; then
    echo "Staging is running ${SHA:0:7}, not $1. Push $1 to the staging branch and test it there first."; exit 1
  fi
  STG_VER=$(health "$STG_URL" | jq -r '.version // ""' 2>/dev/null || true)
  [ "$STG_VER" = "$SHA" ] || { echo "Staging at $STG_URL is not healthy on ${SHA:0:7} (reports '${STG_VER:-no answer}')."; exit 1; }
  ACR="${STG_IMG%%/*}"; ACR_NAME="${ACR%%.*}"
  DIGEST=$(az acr repository show -n "$ACR_NAME" --image "velox-psych:$SHA" --query digest -o tsv)
  TARGET="$ACR/velox-psych@$DIGEST"
  echo "Release ${SHA:0:7} (tested on $STG_URL) to production"
  [[ "$PROD_VER" =~ ^[0-9a-f]{40}$ ]] && echo "Changes: https://github.com/$REPO/compare/$PROD_VER...$SHA"
fi
echo "  production now: ${PROD_VER:0:7}  ($PROD_IMG)"
echo "  production new: ${SHA:0:7}  ($TARGET)"
echo "Database migrations in the new version run when it starts."
CODE="${SHA:0:7}"; [ -n "$CODE" ] || CODE="ROLLBACK"
read -r -p "Type $CODE to release to $PROD_URL: " ans
[ "$ans" = "$CODE" ] || { echo "Cancelled; production unchanged."; exit 1; }

printf '%s\t%s\tfrom %s\tto %s\n' "$(date -u +%FT%TZ)" "$(az account show --query user.name -o tsv)" "$PROD_IMG" "$TARGET" >> "$LOG"
az webapp config set -g "$RG" -n "$PROD_APP" --linux-fx-version "DOCKER|$TARGET" -o none
az webapp restart -g "$RG" -n "$PROD_APP" -o none
echo "Waiting for $PROD_URL to come up ..."
for _ in $(seq 1 40); do
  H=$(health "$PROD_URL")
  if [ -n "$H" ] && { [ -z "$SHA" ] || [ "$(jq -r .version <<<"$H")" = "$SHA" ]; }; then
    echo "Production is healthy: $H"
    echo "If anything is wrong, roll back with: ./scripts/promote.sh --image $PROD_IMG"
    [ -n "$SHA" ] && echo "Tell Claude: released ${SHA:0:7} (so main is moved to match production)."
    exit 0
  fi
  sleep 15
done
echo "Production did not report healthy on the new version within 10 minutes."
echo "Check the log stream, or roll back: ./scripts/promote.sh --image $PROD_IMG"; exit 1
