param(
    [Parameter(Mandatory)][string]$Subscription,
    [string]$ResourceGroup = "rg-testpilot-mcp",
    [string]$Location = "eastus",
    [switch]$ValidateOnly
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$template = Join-Path $root "infra\main.bicep"

function Invoke-Azure {
    param([Parameter(ValueFromRemainingArguments)][string[]]$Arguments)
    $result = & az @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Azure CLI failed: $($Arguments[0..1] -join ' ')" }
    return $result
}

$account = Invoke-Azure @("account", "show", "--query", "id", "-o", "tsv")
if ($account -ne $Subscription) { throw "Select the approved subscription with az account set before deploying." }
if (-not $env:MCP_API_KEY) { throw "MCP_API_KEY must be loaded in the environment. Reuse the key in existing Studio connections." }

Invoke-Azure @("bicep", "build", "--file", $template, "--stdout") | Out-Null
if ($ValidateOnly) {
    Write-Output "Template compiled; subscription and MCP_API_KEY checked. No resources changed."
    return
}

$tag = "deploy-" + (Get-Date -Format "yyyyMMddHHmmss")
$parameters = Join-Path ([System.IO.Path]::GetTempPath()) ("testpilot-mcp-" + [guid]::NewGuid() + ".json")
try {
    @{
        location = @{ value = $Location }
        resourceGroupName = @{ value = $ResourceGroup }
        mcpApiKey = @{ value = $env:MCP_API_KEY }
        imageTag = @{ value = $tag }
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $parameters -Encoding utf8

    $base = @("deployment", "sub", "create", "--subscription", $Subscription, "--location", $Location, "--template-file", $template, "--parameters", "@$parameters")
    $outputs = (Invoke-Azure ($base + @("--name", "mcp-foundation", "--query", "properties.outputs", "-o", "json"))) | ConvertFrom-Json
    $registry = $outputs.registryName.value
    $roles = Invoke-Azure @("role", "assignment", "list", "--scope", $outputs.registryId.value, "--query", "[?principalId=='$($outputs.identityPrincipalId.value)' && roleDefinitionName=='AcrPull'].id", "-o", "tsv")
    if (-not $roles) { throw "The MCP identity does not have AcrPull on its registry." }

    Invoke-Azure @("acr", "build", "--subscription", $Subscription, "--registry", $registry, "--image", "testpilot-mcp:$tag", "--file", "Dockerfile", $root, "--no-logs", "--output", "none")
    $endpoint = Invoke-Azure ($base + @("--name", "mcp-service", "--parameters", "deployApp=true", "--query", "properties.outputs.endpoint.value", "-o", "tsv"))
    $health = $endpoint -replace '/mcp$', '/healthz'
    $response = Invoke-RestMethod -Uri $health -TimeoutSec 120
    if (-not $response.ok) { throw "Deployed MCP health check failed." }
    Write-Output "MCP endpoint: $endpoint"
}
finally {
    Remove-Item -LiteralPath $parameters -Force -ErrorAction SilentlyContinue
}
