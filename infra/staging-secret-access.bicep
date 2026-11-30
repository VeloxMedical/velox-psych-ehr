// Grants one identity read access to specific Key Vault secrets (one role assignment per secret,
// not on the whole vault). A separate module so the secrets can be created in the same deployment.
param kvName string
param secretNames array
param principalId string

var kvSecretsUser = '4633458b-17de-408a-b874-0445c86b69e6'
resource kv 'Microsoft.KeyVault/vaults@2023-07-01' existing = { name: kvName }
resource secret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = [for n in secretNames: {
  parent: kv
  name: n
}]
resource ra 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (n, i) in secretNames: {
  scope: secret[i]
  name: guid(kv.id, n, principalId, kvSecretsUser)
  properties: { principalId: principalId, principalType: 'ServicePrincipal', roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', kvSecretsUser) }
}]
