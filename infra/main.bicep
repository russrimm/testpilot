targetScope = 'subscription'

param location string = 'eastus'
param resourceGroupName string = 'rg-testpilot-mcp'
param deployApp bool = false
param imageTag string = 'latest'

@secure()
param mcpApiKey string

resource group 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: resourceGroupName
  location: location
  tags: { application: 'testpilot-mcp' }
}

module mcp './mcp.bicep' = {
  name: 'testpilot-mcp'
  scope: group
  params: {
    location: location
    deployApp: deployApp
    imageTag: imageTag
    mcpApiKey: mcpApiKey
  }
}

output registryName string = mcp.outputs.registryName
output identityPrincipalId string = mcp.outputs.identityPrincipalId
output registryId string = mcp.outputs.registryId
output endpoint string = mcp.outputs.endpoint
