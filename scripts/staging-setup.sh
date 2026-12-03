#!/usr/bin/env bash
# Sets up the staging site (stg-pehr) next to production. Run in Azure Cloud Shell from the repo root.
#
#   ./scripts/staging-setup.sh infra    # staging app, database, secrets, GitHub deploy login (re-runnable)
#   ./scripts/staging-setup.sh domain   # after the DNS records exist: custom domain + managed certificate
#   ./scripts/staging-setup.sh stedi    # optional: store a Stedi TEST API key for staging (prompts, hidden); otherwise payer responses are simulated
#
# Optional environment: PREFIX (veloxpsych), PROD_ENV (prod), STG_HOST (stg-pehr.veloxmedicalcenter.com), SESSION_IDLE_MINUTES (30), SESSION_MAX_HOURS (12),
#   REPO (VeloxMedical/velox-psych-ehr), PLAN (production's App Service plan, if shared with another app), SPEECH=true (use production's Azure AI Speech key).
#
# What staging can reach: its own database server, its own stg-* Key Vault secrets and its own
# stg-files container. GitHub's deploy login can update the staging app and push images, nothing else.
# Production is released only by you, with scripts/promote.sh.
set -euo pipefail
CMD="${1:-infra}"
PREFIX="${PREFIX:-veloxpsych}"; PROD_ENV="${PROD_ENV:-prod}"
STG_HOST="${STG_HOST:-stg-pehr.veloxmedicalcenter.com}"
REPO="${REPO:-VeloxMedical/velox-psych-ehr}"
PROD_APP="$PREFIX-$PROD_ENV"; STG_APP="$PREFIX-stg"
GH_APP_NAME="velox-psych-github-staging"
cd "$(dirname "$0")/.."
TMPS=(); trap 'rm -f "${TMPS[@]}"' EXIT
tmpfile() { local f; f=$(mktemp); chmod 600 "$f"; TMPS+=("$f"); echo "$f"; }

RG=$(az webapp list --query "[?name=='$PROD_APP'].resourceGroup | [0]" -o tsv)
[ -n "$RG" ] || { echo "Production app $PROD_APP not found in this subscription (az account show)."; exit 1; }
SUB=$(az account show --query id -o tsv); TENANT=$(az account show --query tenantId -o tsv)
KV=$(az keyvault list -g "$RG" --query "[0].name" -o tsv); KV_ID=$(az keyvault show -n "$KV" -g "$RG" --query id -o tsv)
secret_exists() { az resource show --ids "$KV_ID/secrets/$1" -o none 2>/dev/null; }
put_secret() { # name, value-file (ARM control plane, so it works with the vault's public access off)
  az rest --method put -o none \
    --url "https://management.azure.com$KV_ID/secrets/$1?api-version=2023-07-01" --body @"$2"
}

infra() {
  local first=false st=false sp="${SPEECH:-false}" plan img params out
  local maps; maps=$(az webapp config appsettings list -g "$RG" -n "$PROD_APP" --query "[?name=='MAPS_CLIENT_ID'].value | [0]" -o tsv 2>/dev/null || true); [ "$maps" = "None" ] && maps=""
  # First run = the staging app doesn't exist yet. Until then nothing depends on the stg-* secrets,
  # so they are (re)generated; afterwards they're kept, so sessions and authenticators survive.
  az webapp show -g "$RG" -n "$STG_APP" -o none 2>/dev/null || first=true
  secret_exists stg-stedi-api-key && st=true
  plan="${PLAN:-$(az webapp show -g "$RG" -n "$PROD_APP" --query appServicePlanId -o tsv | sed 's#.*/##')}"
  img=$(az webapp config show -g "$RG" -n "$STG_APP" --query linuxFxVersion -o tsv 2>/dev/null || true)
  [ -n "$img" ] || img=$(az webapp config show -g "$RG" -n "$PROD_APP" --query linuxFxVersion -o tsv)
  img="${img#DOCKER|}"
  echo "Resource group $RG · staging app $STG_APP · first run: $first · image: $img"

  # Database size (first run only): STG_DB_SKU/STG_DB_TIER if set; otherwise try the Burstable sizes
  # Azure lists for the region, smallest first, then production's size (known to work for this
  # subscription). A size the subscription can't use fails fast with SkuNotAvailable; we move on.
  local loc pgname cands=() token="" sku tier ok=false errf
  loc=$(az group show -n "$RG" --query location -o tsv)
  pgname="$PREFIX-stg-pg-$(az postgres flexible-server list -g "$RG" --query "[?starts_with(name, '$PREFIX-$PROD_ENV-pg-')].name | [0]" -o tsv | sed "s/^$PREFIX-$PROD_ENV-pg-//")"
  if ! $first; then
    cands=("Standard_B1ms Burstable")   # not used: the database server is left alone after the first run
  elif [ -n "${STG_DB_SKU:-}" ]; then
    cands=("$STG_DB_SKU ${STG_DB_TIER:-Burstable}")
  else
    local avail c prodsku
    avail=$(az postgres flexible-server list-skus -l "$loc" -o json 2>/dev/null \
      | jq -r '[.. | objects | select((.name? | type) == "string" and (.name | test("^Standard_B[0-9]+m?s$"))) | .name] | unique | .[]' || true)
    for c in Standard_B1ms Standard_B2s Standard_B2ms; do grep -qx "$c" <<<"$avail" && cands+=("$c Burstable"); done
    prodsku=$(az postgres flexible-server list -g "$RG" --query "[?starts_with(name, '$PREFIX-$PROD_ENV-pg-')] | [0].[sku.name, sku.tier]" -o tsv | paste -sd' ')
    [ -n "$prodsku" ] && cands+=("$prodsku")
  fi
  $first && token=$(openssl rand -hex 20)

  for c in "${cands[@]}"; do
    read -r sku tier <<<"$c"
    if $first; then
      # A server left in a failed state (earlier attempt, or the size just tried) blocks the next try.
      local state; state=$(az postgres flexible-server show -g "$RG" -n "$pgname" --query state -o tsv 2>/dev/null || true)
      if [ -n "$state" ] && [ "$state" != "Ready" ]; then
        echo "Removing staging database server $pgname (state '$state') left by an earlier attempt ..."
        # Azure often drops a failed server on its own; deleting one that's already going is harmless.
        [ "$state" = "Dropping" ] || az postgres flexible-server delete -g "$RG" -n "$pgname" --yes -o none 2>/dev/null || true
        for _ in $(seq 1 60); do
          az postgres flexible-server show -g "$RG" -n "$pgname" -o none 2>/dev/null || break
          sleep 10
        done
      fi
      echo "Deploying staging resources with database size $sku ($tier); creating the server takes about 10 minutes ..."
    else
      echo "Updating staging resources ..."
    fi
    # Parameters go through a private temp file, not the command line.
    params=$(tmpfile); errf=$(tmpfile)
    if $first; then
      jq -n --arg p "$PREFIX" --arg e "$PROD_ENV" --arg o "https://$STG_HOST" --arg i "$img" \
        --arg db "$(openssl rand -base64 30 | tr -d '/+=')" --arg sk "$(openssl rand -base64 32)" --arg t "$token" \
        --argjson st "$st" --argjson sp "$sp" --arg plan "$plan" --arg sku "$sku" --arg tier "$tier" --argjson idle "${SESSION_IDLE_MINUTES:-30}" --argjson maxh "${SESSION_MAX_HOURS:-12}" --arg maps "$maps" \
        '{dbSku:{value:$sku},dbTier:{value:$tier},prefix:{value:$p},prodEnv:{value:$e},appOrigin:{value:$o},imageRef:{value:$i},firstRun:{value:true},
          dbAdminPassword:{value:$db},sessionKey:{value:$sk},setupToken:{value:$t},
          stediTestEnabled:{value:$st},speechEnabled:{value:$sp},planName:{value:$plan},sessionIdleMinutes:{value:$idle},sessionMaxHours:{value:$maxh},mapsClientId:{value:$maps}}' > "$params"
    else
      jq -n --arg p "$PREFIX" --arg e "$PROD_ENV" --arg o "https://$STG_HOST" --arg i "$img" \
        --argjson st "$st" --argjson sp "$sp" --arg plan "$plan" --arg sku "$sku" --arg tier "$tier" --argjson idle "${SESSION_IDLE_MINUTES:-30}" --argjson maxh "${SESSION_MAX_HOURS:-12}" --arg maps "$maps" \
        '{dbSku:{value:$sku},dbTier:{value:$tier},prefix:{value:$p},prodEnv:{value:$e},appOrigin:{value:$o},imageRef:{value:$i},firstRun:{value:false},
          stediTestEnabled:{value:$st},speechEnabled:{value:$sp},planName:{value:$plan},sessionIdleMinutes:{value:$idle},sessionMaxHours:{value:$maxh},mapsClientId:{value:$maps}}' > "$params"
    fi
    if out=$(az deployment group create -g "$RG" -n "pehr-stg-$(date +%Y%m%d%H%M%S)" -f infra/staging.bicep \
        -p @"$params" --query properties.outputs -o json 2>"$errf"); then
      ok=true; rm -f "$params" "$errf"; break
    fi
    rm -f "$params"
    if $first && grep -q SkuNotAvailable "$errf"; then
      echo "  Size $sku isn't available to this subscription in $loc; trying the next size."
      rm -f "$errf"; continue
    fi
    cat "$errf" >&2; exit 1
  done
  $ok || { echo "None of these database sizes could be created in $loc: ${cands[*]}. Choose one with STG_DB_SKU=<size> STG_DB_TIER=<tier> $0 infra"; exit 1; }
  $first && echo "Staging database: $pgname ($sku, $tier)"
  local app_id acr acr_id host verify
  app_id=$(jq -r .appId.value <<<"$out"); acr=$(jq -r .acrName.value <<<"$out"); host=$(jq -r .defaultHost.value <<<"$out")
  verify=$(jq -r .verificationId.value <<<"$out"); acr_id=$(az acr show -n "$acr" --query id -o tsv)

  # ---- GitHub deploy login: trusted only for the staging branch, allowed only on staging + image push
  local appid spid
  appid=$(az ad app list --display-name "$GH_APP_NAME" --query "[0].appId" -o tsv)
  [ -n "$appid" ] || appid=$(az ad app create --display-name "$GH_APP_NAME" --query appId -o tsv)
  spid=$(az ad sp show --id "$appid" --query id -o tsv 2>/dev/null || az ad sp create --id "$appid" --query id -o tsv)
  # GitHub may present the repo by name (repo:Owner/repo) or by its permanent IDs
  # (repo:Owner@<id>/repo@<id>), depending on the organization's OIDC settings. Trust both forms,
  # for the staging branch only.
  local subjects=("staging-branch|repo:$REPO:ref:refs/heads/staging") ids
  if ids=$(gh api "repos/$REPO" --jq '"\(.owner.login)@\(.owner.id)/\(.name)@\(.id)"' 2>/dev/null) && [ -n "$ids" ]; then
    subjects+=("staging-branch-ids|repo:$ids:ref:refs/heads/staging")
  else
    echo "Couldn't read the repo's GitHub IDs (run 'gh auth login'); only the name-based login was added."
  fi
  for pair in "${subjects[@]}"; do
    if ! az ad app federated-credential list --id "$appid" --query "[?name=='${pair%%|*}']" -o tsv | grep -q .; then
      az ad app federated-credential create --id "$appid" -o none --parameters "$(jq -n --arg n "${pair%%|*}" --arg s "${pair#*|}" \
        '{name:$n,issuer:"https://token.actions.githubusercontent.com",subject:$s,audiences:["api://AzureADTokenExchange"],description:"Deploys the staging branch to the staging app only"}')"
    fi
  done
  for pair in "Website Contributor|$app_id" "AcrPush|$acr_id"; do
    az role assignment create --assignee-object-id "$spid" --assignee-principal-type ServicePrincipal \
      --role "${pair%%|*}" --scope "${pair#*|}" -o none 2>/dev/null || true
  done

  # ---- Look for any older GitHub login that could deploy to production (the old deploy.yml used one)
  local found=0 prodid
  prodid=$(az ad app list --display-name github-velox-psych-prod --query "[0].appId" -o tsv)  # the merge-to-release login (prod-deploy-setup.sh), main only
  for id in $(az ad app list --show-mine --query "[].appId" -o tsv); do
    [ "$id" = "$appid" ] || [ "$id" = "$prodid" ] && continue
    while IFS=$'\t' read -r name subj; do
      [ -n "$subj" ] || continue
      case "$subj" in repo:$REPO:*|repo:${REPO,,}:*)
        found=1
        echo "WARNING: app registration $id has GitHub credential '$name' ($subj)."
        echo "         It lets GitHub deploy outside staging. Remove it with:"
        echo "         az ad app federated-credential delete --id $id --federated-credential-id $name";;
      esac
    done < <(az ad app federated-credential list --id "$id" --query "[].[name,subject]" -o tsv 2>/dev/null)
  done
  [ $found = 0 ] && echo "No other GitHub deploy logins found for $REPO."

  # ---- GitHub repository variables (identifiers, not secrets)
  local vars=( "AZURE_CLIENT_ID=$appid" "AZURE_TENANT_ID=$TENANT" "AZURE_SUBSCRIPTION_ID=$SUB"
    "AZURE_RESOURCE_GROUP=$RG" "ACR_NAME=$acr" "STAGING_APP=$STG_APP" "STAGING_URL=https://$STG_HOST" )
  if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
    for v in "${vars[@]}"; do gh variable set "${v%%=*}" --body "${v#*=}" -R "$REPO" >/dev/null; done
    echo "GitHub variables set on $REPO."
  else
    echo; echo "Add these under GitHub → $REPO → Settings → Secrets and variables → Actions → Variables"
    echo "(or run 'gh auth login' and re-run this script):"; printf '  %s\n' "${vars[@]}"
  fi

  az webapp restart -g "$RG" -n "$STG_APP" -o none
  echo
  echo "DNS records to add for $STG_HOST (then run: ./scripts/staging-setup.sh domain):"
  echo "  CNAME  ${STG_HOST%%.*}         →  $host"
  echo "  TXT    asuid.${STG_HOST%%.*}   →  $verify"
  if $first; then
    echo
    echo "Staging first-admin setup token (shown once; keep it in your password manager, don't paste it in chat):"
    echo "  $token"
    echo "Open https://$STG_HOST/setup.html after the domain step and create the staging administrator."
  fi
}

domain() {
  local app_id thumb=""
  app_id=$(az webapp show -g "$RG" -n "$STG_APP" --query id -o tsv)
  az webapp config hostname add -g "$RG" --webapp-name "$STG_APP" --hostname "$STG_HOST" -o none
  echo "Requesting the managed certificate (a few minutes) ..."
  az webapp config ssl create -g "$RG" -n "$STG_APP" --hostname "$STG_HOST" -o none || true
  for _ in $(seq 1 30); do
    for id in $(az resource list -g "$RG" --resource-type Microsoft.Web/certificates --query "[].id" -o tsv); do
      read -r cn tp < <(az resource show --ids "$id" --query "[properties.canonicalName, properties.thumbprint]" -o tsv | paste -sd' ')
      [ "$cn" = "$STG_HOST" ] && [ -n "$tp" ] && thumb="$tp"
    done
    [ -n "$thumb" ] && break; sleep 20
  done
  [ -n "$thumb" ] || { echo "Certificate not issued yet; re-run this step in a few minutes."; exit 1; }
  # Bind with SNI through ARM (the CLI's bind command has failed here before).
  az rest --method put -o none \
    --url "https://management.azure.com$app_id/hostNameBindings/$STG_HOST?api-version=2023-12-01" \
    --body "$(jq -n --arg t "$thumb" '{properties:{sslState:"SniEnabled",thumbprint:$t}}')"
  echo "Bound $STG_HOST ($thumb)."; curl -fsS "https://$STG_HOST/healthz" && echo
}

stedi() {
  local f; f=$(tmpfile)
  read -rs -p "Stedi TEST API key for staging (never the production key): " k; echo
  [ -n "$k" ] || { echo "No key entered."; exit 1; }
  jq -n --arg v "$k" '{properties:{value:$v}}' > "$f"; unset k
  put_secret stg-stedi-api-key "$f"; rm -f "$f"
  echo "Stored stg-stedi-api-key. Updating the staging app ..."
  infra
}

case "$CMD" in infra) infra;; domain) domain;; stedi) stedi;; *) echo "usage: $0 infra|domain|stedi"; exit 2;; esac
