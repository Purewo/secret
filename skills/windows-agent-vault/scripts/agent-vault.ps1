param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$VaultArgs
)

$ErrorActionPreference = "Stop"
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path

if (-not (Test-Path -LiteralPath (Join-Path $ProjectRoot "src\agent_vault\client.py"))) {
    $Locator = Join-Path $PSScriptRoot "vault-project.local"
    if (-not (Test-Path -LiteralPath $Locator -PathType Leaf)) {
        throw "Installed Skill needs the local Agent Vault checkout path in $Locator"
    }
    $ProjectRoot = (Resolve-Path -LiteralPath (Get-Content -LiteralPath $Locator -Raw -Encoding UTF8).Trim()).Path
}
if (-not (Test-Path -LiteralPath (Join-Path $ProjectRoot "src\agent_vault\client.py"))) {
    throw "Agent Vault checkout not found: $ProjectRoot"
}

$uv = Get-Command uv -ErrorAction Stop
if ($VaultArgs -and $VaultArgs[0] -eq 'sync-client') {
    $ClientArgs = @($VaultArgs | Select-Object -Skip 1)
    & $uv.Source run --project $ProjectRoot python -m agent_vault.client @ClientArgs
} else {
    & $uv.Source run --project $ProjectRoot agent-vault @VaultArgs
}
exit $LASTEXITCODE
