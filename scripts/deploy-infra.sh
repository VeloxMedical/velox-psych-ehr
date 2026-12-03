#!/usr/bin/env bash
# Provisions or updates the Azure infrastructure, then builds and starts the image.
# First run: generate secrets once and keep them in your password manager:
#   export DB_ADMIN_PASSWORD="$(openssl rand -base64 30 | tr -d '/+=')"
#   export SESSION_KEY="$(openssl rand -base64 32)"
# Then:
#   APP_ORIGIN=https://pehr.veloxmedicalcenter.com ./scripts/deploy-infra.sh <resource-group> <location> <prefix> [env]
#   e.g. ./scripts/deploy-infra.sh velox-psych-rg southcentralus veloxpsych
# Re-runs must pass the SAME DB_ADMIN_PASSWORD and SESSION_KEY (a new SESSION_KEY signs everyone out
# and resets every authenticator enrollment).
# Optional: APP_SKU (default B1, PEHR's own plan), DB_GEO=false, IMAGE_TAG, AUTH_MODE=local|entra (default local),
#   EXISTING_PLAN=<name of an App Service plan in the same resource group> to share a plan (e.g. the WEHR plan),
#   STEDI_MODE=test|production (default test), STEDI_API_KEY, STEDI_WEBHOOK_SECRET,
#   AI_PROVIDER=off|anthropic (default off) with ANTHROPIC_API_KEY (sign Anthropic's BAA first),
#   SPEECH=true (create Azure AI Speech for live transcription), PORTAL=false (turn the patient portal off).
# Secrets passed once are kept in Key Vault; later runs without them leave the stored values in place only if you
# pass them again (Bicep re-creates the app settings), so keep them in your password manager or set them in Key Vault.
# AUTH_MODE=entra also needs ENTRA_TENANT_ID, ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET.
# Session timeout: SESSION_IDLE_MINUTES (default 30, 5-60) and SESSION_MAX_HOURS (default 12, 1-24) set the template values.
# Note: this resets app settings to the template, so it removes SETUP_TOKEN if you set one by hand.
# Code is released with scripts/promote.sh, not here: if the app already exists, the image it is
# running is kept. Only the very first run (or IMAGE_TAG=...) builds and deploys an image.
set -euo pipefail
RG="${1:?resource group}"; LOC="${2:?location, e.g. southcentralus}"; PREFIX="${3:?prefix, e.g. veloxpsych}"; ENVN="${4:-prod}"
: "${DB_ADMIN_PASSWORD:?}" "${SESSION_KEY:?}"
AUTH_MODE="${AUTH_MODE:-local}"
ENTRA_ARGS=()
if [ "$AUTH_MODE" = entra ]; then
  : "${ENTRA_TENANT_ID:?}" "${ENTRA_CLIENT_ID:?}" "${ENTRA_CLIENT_SECRET:?}"
  ENTRA_ARGS=(entraTenantId="$ENTRA_TENANT_ID" entraClientId="$ENTRA_CLIENT_ID" entraClientSecret="$ENTRA_CLIENT_SECRET")
fi
INT_ARGS=(stediMode="${STEDI_MODE:-test}" aiProvider="${AI_PROVIDER:-off}" speechEnabled="${SPEECH:-false}" portalEnabled="${PORTAL:-true}")
[ -n "${STEDI_API_KEY:-}" ] && INT_ARGS+=(stediApiKey="$STEDI_API_KEY")
[ -n "${STEDI_WEBHOOK_SECRET:-}" ] && INT_ARGS+=(stediWebhookSecret="$STEDI_WEBHOOK_SECRET")
[ -n "${ANTHROPIC_API_KEY:-}" ] && INT_ARGS+=(anthropicApiKey="$ANTHROPIC_API_KEY")
[ -n "${EXISTING_PLAN:-}" ] && INT_ARGS+=(existingPlanName="$EXISTING_PLAN")
cd "$(dirname "$0")/.."

az group create -n "$RG" -l "$LOC" --tags app=velox-psych-ehr dataClassification=PHI -o none
APPN="$PREFIX-$ENVN"; CUR=""
if [ -z "${IMAGE_TAG:-}" ]; then
  CUR=$(az webapp config show -g "$RG" -n "$APPN" --query linuxFxVersion -o tsv 2>/dev/null | sed 's/^DOCKER|//' || true)
fi
[ -n "$CUR" ] && echo "Keeping the running image: $CUR"
MAPS_ID="${MAPS_CLIENT_ID:-$(az webapp config appsettings list -g "$RG" -n "$APPN" --query "[?name=='MAPS_CLIENT_ID'].value | [0]" -o tsv 2>/dev/null || true)}"
OUT=$(az deployment group create -g "$RG" -n "pehr-$(date +%Y%m%d%H%M)" -f infra/main.bicep \
  -p prefix="$PREFIX" env="$ENVN" authMode="$AUTH_MODE" "${ENTRA_ARGS[@]}" "${INT_ARGS[@]}" \
     dbAdminPassword="$DB_ADMIN_PASSWORD" sessionKey="$SESSION_KEY" imageTag="${IMAGE_TAG:-latest}" ${CUR:+imageRef=$CUR} ${SESSION_IDLE_MINUTES:+sessionIdleMinutes=$SESSION_IDLE_MINUTES} ${SESSION_MAX_HOURS:+sessionMaxHours=$SESSION_MAX_HOURS} \
     ${APP_ORIGIN:+appOrigin=$APP_ORIGIN} ${APP_SKU:+appSku=$APP_SKU} ${MAPS_ID:+mapsClientId=$MAPS_ID} ${DB_GEO:+dbGeoBackup=$DB_GEO} \
  --query properties.outputs -o json)
ACR=$(jq -r .acrName.value <<<"$OUT"); APP=$(jq -r .appName.value <<<"$OUT")
if [ -n "$CUR" ]; then
  echo "Infrastructure updated; the app still runs $CUR. Release code with scripts/promote.sh."
  exit 0
fi
echo "Infrastructure ready. Building image in $ACR ..."
TAG="${IMAGE_TAG:-latest}"
az acr build -r "$ACR" -t "velox-psych:$TAG" --build-arg GIT_SHA="$(git rev-parse HEAD 2>/dev/null || echo dev)" . -o none
az webapp restart -g "$RG" -n "$APP"
echo "Deployed. Open $(jq -r .appUrl.value <<<"$OUT")"
