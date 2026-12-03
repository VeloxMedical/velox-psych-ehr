#!/usr/bin/env bash
# One-time set-up for address lookup (Azure Maps, covered by Microsoft's HIPAA BAA).
# Run it yourself in Azure Cloud Shell, from the repo folder:   bash ./scripts/maps-setup.sh
#
# Creates the Azure Maps account "veloxpsych-maps" (Gen2) with key sign-in turned off, lets the production
# and staging apps' managed identities use it ("Azure Maps Data Reader"), and sets MAPS_CLIENT_ID on both
# apps (they restart). No keys are created or stored. Free tier: 5,000 address searches a month.
set -euo pipefail
PREFIX="${PREFIX:-veloxpsych}"; PROD_ENV="${PROD_ENV:-prod}"; LOC="${MAPS_LOCATION:-eastus}"
PROD_APP="$PREFIX-$PROD_ENV"; STG_APP="$PREFIX-stg"; NAME="$PREFIX-maps"
RG=$(az webapp list --query "[?name=='$PROD_APP'].resourceGroup | [0]" -o tsv)
[ -n "$RG" ] || { echo "Production app $PROD_APP not found (az account show)."; exit 1; }
az config set extension.use_dynamic_install=yes_without_prompt -o none 2>/dev/null || true

if ! az maps account show -n "$NAME" -g "$RG" -o none 2>/dev/null; then
  echo "Creating Azure Maps account $NAME ..."
  az maps account create -n "$NAME" -g "$RG" --kind Gen2 --sku G2 --location "$LOC" --accept-tos -o none
fi
az maps account update -n "$NAME" -g "$RG" --disable-local-auth true -o none 2>/dev/null || echo "(Couldn't turn off key sign-in here; you can in the portal: Azure Maps → Authentication.)"
MAPS_ID=$(az maps account show -n "$NAME" -g "$RG" --query properties.uniqueId -o tsv)
SCOPE=$(az maps account show -n "$NAME" -g "$RG" --query id -o tsv)

for APP in "$PROD_APP" "$STG_APP"; do
  az webapp show -g "$RG" -n "$APP" -o none 2>/dev/null || { echo "  $APP not found; skipped."; continue; }
  PID=$(az webapp identity show -g "$RG" -n "$APP" --query principalId -o tsv)
  az role assignment create --assignee-object-id "$PID" --assignee-principal-type ServicePrincipal --role "Azure Maps Data Reader" --scope "$SCOPE" -o none 2>/dev/null || true
  az webapp config appsettings set -g "$RG" -n "$APP" --settings MAPS_CLIENT_ID="$MAPS_ID" -o none
  echo "  $APP: address lookup on"
done
echo "Done. Permissions can take a few minutes to apply; addresses can still be typed meanwhile."
echo "Tell Claude: address lookup is set up"
