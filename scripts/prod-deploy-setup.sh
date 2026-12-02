#!/usr/bin/env bash
# One-time set-up so that saying "merge" to Claude releases to production through GitHub Actions.
# Run it yourself in Azure Cloud Shell, from the repo folder:   bash ./scripts/prod-deploy-setup.sh
#
# Creates a separate GitHub login for production ("github-velox-psych-prod") that:
#   - works only from the main branch of this repo (federated credential, no secret to leak),
#   - may only change the production web app (Website Contributor on that app) and pull images (AcrPull).
# Then sets the GitHub repository variables AZURE_PROD_CLIENT_ID, PROD_APP and PROD_URL.
# Undo: bash ./scripts/prod-deploy-setup.sh --remove   (promote.sh keeps working either way)
set -euo pipefail
PREFIX="${PREFIX:-veloxpsych}"; PROD_ENV="${PROD_ENV:-prod}"; REPO="${REPO:-VeloxMedical/velox-psych-ehr}"
APP="$PREFIX-$PROD_ENV"; NAME="github-velox-psych-prod"

appid=$(az ad app list --display-name "$NAME" --query "[0].appId" -o tsv)
if [ "${1:-}" = "--remove" ]; then
  [ -n "$appid" ] && az ad app delete --id "$appid" && echo "Removed $NAME."
  gh variable delete AZURE_PROD_CLIENT_ID -R "$REPO" 2>/dev/null || true
  echo "GitHub can no longer release to production. Use ./scripts/promote.sh."; exit 0
fi

command -v gh >/dev/null && gh auth status >/dev/null 2>&1 || { echo "Sign in to GitHub first: gh auth login"; exit 1; }
RG=$(az webapp list --query "[?name=='$APP'].resourceGroup | [0]" -o tsv)
[ -n "$RG" ] || { echo "Production app $APP not found in this subscription (az account show)."; exit 1; }
app_id=$(az webapp show -g "$RG" -n "$APP" --query id -o tsv)
acr=$(gh variable get ACR_NAME -R "$REPO" 2>/dev/null || true)
[ -n "$acr" ] || acr=$(az acr list -g "$RG" --query "[0].name" -o tsv)
acr_id=$(az acr show -n "$acr" --query id -o tsv)
host=$(az webapp show -g "$RG" -n "$APP" --query "hostNames[?!ends_with(@, 'azurewebsites.net')] | [0]" -o tsv)
[ -n "$host" ] && [ "$host" != "None" ] || host=$(az webapp show -g "$RG" -n "$APP" --query defaultHostName -o tsv)

[ -n "$appid" ] || appid=$(az ad app create --display-name "$NAME" --query appId -o tsv)
spid=$(az ad sp show --id "$appid" --query id -o tsv 2>/dev/null || az ad sp create --id "$appid" --query id -o tsv)

# GitHub may present the repo by name or by its permanent IDs; trust both, for main only.
subjects=("main-branch|repo:$REPO:ref:refs/heads/main")
if ids=$(gh api "repos/$REPO" --jq '"\(.owner.login)@\(.owner.id)/\(.name)@\(.id)"' 2>/dev/null) && [ -n "$ids" ]; then
  subjects+=("main-branch-ids|repo:$ids:ref:refs/heads/main")
fi
for pair in "${subjects[@]}"; do
  if ! az ad app federated-credential list --id "$appid" --query "[?name=='${pair%%|*}']" -o tsv | grep -q .; then
    az ad app federated-credential create --id "$appid" -o none --parameters "$(jq -n --arg n "${pair%%|*}" --arg s "${pair#*|}" \
      '{name:$n,issuer:"https://token.actions.githubusercontent.com",subject:$s,audiences:["api://AzureADTokenExchange"],description:"Releases main to the production app only"}')"
  fi
done
for pair in "Website Contributor|$app_id" "AcrPull|$acr_id"; do
  az role assignment create --assignee-object-id "$spid" --assignee-principal-type ServicePrincipal \
    --role "${pair%%|*}" --scope "${pair#*|}" -o none 2>/dev/null || true
done

gh variable set AZURE_PROD_CLIENT_ID --body "$appid" -R "$REPO" >/dev/null
gh variable set PROD_APP --body "$APP" -R "$REPO" >/dev/null
gh variable set PROD_URL --body "https://$host" -R "$REPO" >/dev/null
echo "Done. GitHub can now release main to https://$host (only main; only the production app)."
echo "Azure can take a few minutes to apply the new permissions. Tell Claude: production login is set up."
