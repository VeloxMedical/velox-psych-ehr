// Velox Psych EHR (PEHR): Azure infrastructure
// App Service (Linux container, VNet-integrated) + PostgreSQL Flexible Server (private access)
// + Blob Storage and Key Vault behind private endpoints + Container Registry + Log Analytics.
// Every service used here is covered by the Microsoft HIPAA BAA. Deploy into a subscription
// whose tenant has accepted the Microsoft Product Terms / DPA that include the BAA.

targetScope = 'resourceGroup'

func kvRef(vault string, secret string) string => '@Microsoft.KeyVault(VaultName=${vault};SecretName=${secret})'

@description('Short, globally unique name (letters and digits). The app is served at https://<prefix>-<env>.azurewebsites.net.')
@maxLength(14)
param prefix string

@description('Environment tag, e.g. prod or staging.')
param env string = 'prod'

param location string = resourceGroup().location

@description('Public origin users open, e.g. https://pehr.veloxmedicalcenter.com. Leave empty to use the azurewebsites.net host.')
param appOrigin string = ''

@description('Stedi clearinghouse mode: test (Stedi test key, mock payer responses) or production (live payers). Simulate is for staging only.')
@allowed([ 'test', 'production' ])
param stediMode string = 'test'

@secure()
@description('Stedi API key (Stedi portal → API keys). Leave empty on the first deploy; add it later with: az keyvault secret set --name stedi-api-key.')
param stediApiKey string = ''

@secure()
@description('Shared secret (24+ characters) Stedi sends with webhook calls. Leave empty to set it later.')
param stediWebhookSecret string = ''

@description('AI scribe: off, or anthropic (requires a signed BAA with Anthropic before real patient data is sent).')
@allowed([ 'off', 'anthropic' ])
param aiProvider string = 'off'

@secure()
@description('Anthropic API key (only with aiProvider = anthropic).')
param anthropicApiKey string = ''

@description('Model used by the AI scribe.')
param aiModel string = 'claude-sonnet-5-5'

@description('Create an Azure AI Speech resource for live session transcription (covered by the Microsoft BAA).')
param speechEnabled bool = false
@description('Azure Maps account unique ID for address lookup (scripts/maps-setup.sh). Empty = addresses are typed by hand.')
param mapsClientId string = ''

@description('Patient portal on or off.')
param portalEnabled bool = true

@description('Existing App Service plan to share (for example the WEHR plan, in the same resource group). Leave empty to create a new plan.')
param existingPlanName string = ''

@description('Container image tag, used only when imageRef is empty (first deploy).')
param imageTag string = 'latest'

@description('Full image reference to keep running, e.g. myacr.azurecr.io/velox-psych@sha256:... Production images are set by scripts/promote.sh; deploy-infra.sh passes the current one so infrastructure updates never change the running code.')
param imageRef string = ''

@description('local = Velox user accounts managed in Settings (username, password, authenticator app). entra = Microsoft Entra ID single sign-on.')
@allowed([ 'local', 'entra' ])
param authMode string = 'local'

@description('Entra only: tenant (directory) ID.')
param entraTenantId string = ''

@description('Entra only: application (client) ID of the app registration.')
param entraClientId string = ''

@secure()
@description('Entra only: client secret of the app registration.')
param entraClientSecret string = ''

@secure()
@description('PostgreSQL administrator password (store it in your password manager).')
param dbAdminPassword string

@secure()
@description('32 random bytes, base64. Encrypts session cookies.')
param sessionKey string

@description('App Service plan SKU. PEHR runs on its own B1 plan (live + staging); move up to B2 with az appservice plan update if it gets busy.')
param appSku string = 'B1'

@description('PostgreSQL compute SKU and tier.')
param dbSku string = 'Standard_D2ds_v5'
param dbTier string = 'GeneralPurpose'

@description('Zone-redundant high availability for PostgreSQL (roughly doubles database cost).')
param dbHighAvailability bool = false

@description('Geo-redundant backups for PostgreSQL (not available in every region).')
param dbGeoBackup bool = true

param clinicTimeZone string = 'America/Chicago'

@description('Sign users out after this many minutes without activity (HIPAA automatic logoff). 5 to 60.')
@minValue(5)
@maxValue(60)
param sessionIdleMinutes int = 30

@description('Longest a session may last before signing in again, in hours. 1 to 24.')
@minValue(1)
@maxValue(24)
param sessionMaxHours int = 12

var suffix = uniqueString(resourceGroup().id)
var names = {
  law: '${prefix}-${env}-logs'
  vnet: '${prefix}-${env}-vnet'
  plan: '${prefix}-${env}-plan'
  app: '${prefix}-${env}'
  pg: '${prefix}-${env}-pg-${take(suffix, 6)}'
  kv: take('${prefix}${env}kv${suffix}', 24)
  st: take(toLower('${prefix}${env}st${suffix}'), 24)
  acr: take(toLower('${prefix}${env}acr${suffix}'), 50)
  speech: '${prefix}-${env}-speech'
}
var origin = empty(appOrigin) ? 'https://${names.app}.azurewebsites.net' : appOrigin
var tags = { app: 'velox-psych-ehr', env: env, dataClassification: 'PHI' }

// ---------- monitoring ----------
resource law 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: names.law
  location: location
  tags: tags
  properties: { sku: { name: 'PerGB2018' }, retentionInDays: 365 }
}

// ---------- network ----------
// Outbound internet (Stedi, DoseSpot, Fax.Plus, AI) leaves through a NAT gateway with one fixed public IP.
resource natIp 'Microsoft.Network/publicIPAddresses@2024-01-01' = {
  name: '${names.vnet}-nat-ip'
  location: location
  tags: tags
  sku: { name: 'Standard' }
  properties: { publicIPAllocationMethod: 'Static' }
}
resource nat 'Microsoft.Network/natGateways@2024-01-01' = {
  name: '${names.vnet}-nat'
  location: location
  tags: tags
  sku: { name: 'Standard' }
  properties: { idleTimeoutInMinutes: 10, publicIpAddresses: [ { id: natIp.id } ] }
}
resource vnet 'Microsoft.Network/virtualNetworks@2024-01-01' = {
  name: names.vnet
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: [ '10.40.0.0/16' ] }
    subnets: [
      {
        name: 'app'
        properties: {
          addressPrefix: '10.40.1.0/24'
          natGateway: { id: nat.id }
          delegations: [ { name: 'web', properties: { serviceName: 'Microsoft.Web/serverFarms' } } ]
        }
      }
      {
        name: 'db'
        properties: {
          addressPrefix: '10.40.2.0/24'
          delegations: [ { name: 'pg', properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' } } ]
        }
      }
      {
        name: 'pe'
        properties: { addressPrefix: '10.40.3.0/24', privateEndpointNetworkPolicies: 'Disabled' }
      }
    ]
  }
}
var appSubnetId = '${vnet.id}/subnets/app'
var dbSubnetId = '${vnet.id}/subnets/db'
var peSubnetId = '${vnet.id}/subnets/pe'

var zoneNames = [
  '${names.pg}.private.postgres.database.azure.com'
  'privatelink.blob.${environment().suffixes.storage}'
  'privatelink.vaultcore.azure.net'
]
resource zones 'Microsoft.Network/privateDnsZones@2024-06-01' = [for z in zoneNames: {
  name: z
  location: 'global'
  tags: tags
}]
resource zoneLinks 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = [for (z, i) in zoneNames: {
  parent: zones[i]
  name: 'vnet'
  location: 'global'
  properties: { registrationEnabled: false, virtualNetwork: { id: vnet.id } }
}]

// ---------- PostgreSQL ----------
resource pg 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: names.pg
  location: location
  tags: tags
  sku: { name: dbSku, tier: dbTier }
  properties: {
    version: '16'
    administratorLogin: 'veloxadmin'
    administratorLoginPassword: dbAdminPassword
    authConfig: { activeDirectoryAuth: 'Disabled', passwordAuth: 'Enabled' }
    storage: { storageSizeGB: 64, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: 35, geoRedundantBackup: dbGeoBackup ? 'Enabled' : 'Disabled' }
    highAvailability: { mode: dbHighAvailability ? 'ZoneRedundant' : 'Disabled' }
    network: { delegatedSubnetResourceId: dbSubnetId, privateDnsZoneArmResourceId: zones[0].id, publicNetworkAccess: 'Disabled' }
  }
  dependsOn: [ zoneLinks ]
}
resource pgDb 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: pg
  name: 'velox'
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
}
resource pgLogConnections 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: pg
  name: 'log_connections'
  properties: { value: 'on', source: 'user-override' }
}
resource pgLogDisconnections 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: pg
  name: 'log_disconnections'
  properties: { value: 'on', source: 'user-override' }
  dependsOn: [ pgLogConnections ]
}

// ---------- Blob Storage (signatures, insurance cards, documents) ----------
resource st 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: names.st
  location: location
  tags: tags
  sku: { name: 'Standard_ZRS' }
  kind: 'StorageV2'
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    supportsHttpsTrafficOnly: true
    publicNetworkAccess: 'Disabled'
    defaultToOAuthAuthentication: true
    networkAcls: { defaultAction: 'Deny', bypass: 'AzureServices' }
    encryption: { requireInfrastructureEncryption: true, keySource: 'Microsoft.Storage', services: { blob: { enabled: true } } }
  }
}
resource blobSvc 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: st
  name: 'default'
  properties: {
    isVersioningEnabled: true
    deleteRetentionPolicy: { enabled: true, days: 30 }
    containerDeleteRetentionPolicy: { enabled: true, days: 30 }
  }
}
resource phiContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobSvc
  name: 'phi'
  properties: { publicAccess: 'None' }
}

// ---------- Key Vault ----------
resource kv 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: names.kv
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
    publicNetworkAccess: 'Disabled'
    networkAcls: { defaultAction: 'Deny', bypass: 'AzureServices' }
  }
}
var dbUrl = 'postgres://veloxadmin:${uriComponent(dbAdminPassword)}@${names.pg}.postgres.database.azure.com:5432/velox'
resource secDb 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: kv
  name: 'database-url'
  properties: { value: dbUrl }
}
resource secSession 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: kv
  name: 'session-key'
  properties: { value: sessionKey }
}
resource secStedi 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (!empty(stediApiKey)) {
  parent: kv
  name: 'stedi-api-key'
  properties: { value: stediApiKey }
}
resource secStediHook 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (!empty(stediWebhookSecret)) {
  parent: kv
  name: 'stedi-webhook-secret'
  properties: { value: stediWebhookSecret }
}
resource secAi 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (aiProvider == 'anthropic' && !empty(anthropicApiKey)) {
  parent: kv
  name: 'anthropic-api-key'
  properties: { value: anthropicApiKey }
}
// ---------- Azure AI Speech (optional, live transcription; the browser gets 10-minute tokens, never the key) ----------
resource speech 'Microsoft.CognitiveServices/accounts@2024-10-01' = if (speechEnabled) {
  name: names.speech
  location: location
  tags: tags
  kind: 'SpeechServices'
  sku: { name: 'S0' }
  properties: { customSubDomainName: names.speech, publicNetworkAccess: 'Enabled', disableLocalAuth: false }
}
resource secSpeech 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (speechEnabled) {
  parent: kv
  name: 'speech-key'
  properties: { value: speech!.listKeys().key1 }
}
resource secEntra 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (authMode == 'entra') {
  parent: kv
  name: 'entra-client-secret'
  properties: { value: entraClientSecret }
}

// ---------- private endpoints ----------
var endpoints = [
  { name: 'blob', target: st.id, group: 'blob', zone: 1 }
  { name: 'kv', target: kv.id, group: 'vault', zone: 2 }
]
resource pes 'Microsoft.Network/privateEndpoints@2024-01-01' = [for e in endpoints: {
  name: '${prefix}-${env}-pe-${e.name}'
  location: location
  tags: tags
  properties: {
    subnet: { id: peSubnetId }
    privateLinkServiceConnections: [ { name: e.name, properties: { privateLinkServiceId: e.target, groupIds: [ e.group ] } } ]
  }
}]
resource peZones 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-01-01' = [for (e, i) in endpoints: {
  parent: pes[i]
  name: 'default'
  properties: { privateDnsZoneConfigs: [ { name: e.name, properties: { privateDnsZoneId: zones[e.zone].id } } ] }
}]

// ---------- Container Registry (images hold no PHI) ----------
resource acr 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: names.acr
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: false }
}

// ---------- App Service ----------
resource newPlan 'Microsoft.Web/serverfarms@2023-12-01' = if (empty(existingPlanName)) {
  name: names.plan
  location: location
  tags: tags
  kind: 'linux'
  sku: { name: appSku }
  properties: { reserved: true }
}
resource sharedPlan 'Microsoft.Web/serverfarms@2023-12-01' existing = if (!empty(existingPlanName)) {
  name: existingPlanName
}
var planId = empty(existingPlanName) ? newPlan.id : sharedPlan.id
resource app 'Microsoft.Web/sites@2023-12-01' = {
  name: names.app
  location: location
  tags: tags
  kind: 'app,linux,container'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: planId
    httpsOnly: true
    clientAffinityEnabled: false
    virtualNetworkSubnetId: appSubnetId
    vnetRouteAllEnabled: true
    keyVaultReferenceIdentity: 'SystemAssigned'
    siteConfig: {
      linuxFxVersion: 'DOCKER|${empty(imageRef) ? '${acr.properties.loginServer}/velox-psych:${imageTag}' : imageRef}'
      acrUseManagedIdentityCreds: true
      alwaysOn: true
      http20Enabled: true
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      healthCheckPath: '/healthz'
      appSettings: concat([
        { name: 'NODE_ENV', value: 'production' }
        { name: 'PORT', value: '8080' }
        { name: 'WEBSITES_PORT', value: '8080' }
        { name: 'APP_ORIGIN', value: origin }
        { name: 'DATABASE_URL', value: kvRef(names.kv, 'database-url') }
        { name: 'DATABASE_SSL', value: 'require' }
        { name: 'SESSION_KEY', value: kvRef(names.kv, 'session-key') }
        { name: 'SESSION_IDLE_MINUTES', value: string(sessionIdleMinutes) }
        { name: 'SESSION_MAX_HOURS', value: string(sessionMaxHours) }
        { name: 'AUTH_MODE', value: authMode }
        { name: 'MFA_REQUIRED', value: 'true' }
        { name: 'STORAGE_DRIVER', value: 'azure' }
        { name: 'STORAGE_ACCOUNT_URL', value: st.properties.primaryEndpoints.blob }
        { name: 'STORAGE_CONTAINER', value: 'phi' }
        { name: 'CLINIC_TZ', value: clinicTimeZone }
        { name: 'WEBSITES_ENABLE_APP_SERVICE_STORAGE', value: 'false' }
      ], authMode == 'entra' ? [
        { name: 'ENTRA_TENANT_ID', value: entraTenantId }
        { name: 'ENTRA_CLIENT_ID', value: entraClientId }
        { name: 'ENTRA_CLIENT_SECRET', value: kvRef(names.kv, 'entra-client-secret') }
      ] : [], [
        { name: 'STEDI_MODE', value: stediMode }
        { name: 'PORTAL_ENABLED', value: portalEnabled ? 'true' : 'false' }
        { name: 'AI_PROVIDER', value: aiProvider }
        { name: 'AI_MODEL', value: aiModel }
      ], !empty(stediApiKey) ? [
        { name: 'STEDI_API_KEY', value: kvRef(names.kv, 'stedi-api-key') }
      ] : [], !empty(stediWebhookSecret) ? [
        { name: 'STEDI_WEBHOOK_SECRET', value: kvRef(names.kv, 'stedi-webhook-secret') }
      ] : [], aiProvider == 'anthropic' ? [
        { name: 'ANTHROPIC_API_KEY', value: kvRef(names.kv, 'anthropic-api-key') }
      ] : [], !empty(mapsClientId) ? [
        { name: 'MAPS_CLIENT_ID', value: mapsClientId }
      ] : [], speechEnabled ? [
        { name: 'SPEECH_REGION', value: location }
        { name: 'SPEECH_KEY', value: kvRef(names.kv, 'speech-key') }
      ] : [])
    }
  }
  dependsOn: [ secDb, secSession, secEntra, secStedi, secStediHook, secAi, secSpeech, pgDb ]
}

// ---------- role assignments for the app's managed identity ----------
var roles = {
  acrPull: '7f951dda-4ed3-4680-a7ca-43fe172d538d'
  kvSecretsUser: '4633458b-17de-408a-b874-0445c86b69e6'
  blobContributor: 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
}
resource raAcr 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: acr
  name: guid(acr.id, app.id, roles.acrPull)
  properties: { principalId: app.identity.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.acrPull) }
}
resource raKv 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: kv
  name: guid(kv.id, app.id, roles.kvSecretsUser)
  properties: { principalId: app.identity.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.kvSecretsUser) }
}
resource raBlob 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: st
  name: guid(st.id, app.id, roles.blobContributor)
  properties: { principalId: app.identity.principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobContributor) }
}

// ---------- diagnostic logs to Log Analytics ----------
resource diagApp 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  scope: app
  name: 'to-law'
  properties: {
    workspaceId: law.id
    logs: [ for c in [ 'AppServiceHTTPLogs', 'AppServiceConsoleLogs', 'AppServiceAppLogs', 'AppServiceAuditLogs', 'AppServicePlatformLogs' ]: { category: c, enabled: true } ]
    metrics: [ { category: 'AllMetrics', enabled: true } ]
  }
}
resource diagPg 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  scope: pg
  name: 'to-law'
  properties: { workspaceId: law.id, logs: [ { categoryGroup: 'allLogs', enabled: true } ], metrics: [ { category: 'AllMetrics', enabled: true } ] }
}
resource diagKv 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  scope: kv
  name: 'to-law'
  properties: { workspaceId: law.id, logs: [ { categoryGroup: 'audit', enabled: true } ], metrics: [ { category: 'AllMetrics', enabled: true } ] }
}
resource diagBlob 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  scope: blobSvc
  name: 'to-law'
  properties: { workspaceId: law.id, logs: [ { categoryGroup: 'audit', enabled: true } ], metrics: [ { category: 'Transaction', enabled: true } ] }
}

output appName string = app.name
output outboundIp string = natIp.properties.ipAddress
output appUrl string = origin
output defaultHost string = 'https://${app.properties.defaultHostName}'
output acrName string = acr.name
output acrLoginServer string = acr.properties.loginServer
output postgresServer string = pg.name
output keyVault string = kv.name
output storageAccount string = st.name
