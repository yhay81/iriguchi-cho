[CmdletBinding()]
param(
    [switch]$Local
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$SqlPath = Join-Path $PSScriptRoot "product-metrics.sql"
$Wrangler = Join-Path $RepoRoot "node_modules\.bin\wrangler.cmd"
$Target = if ($Local) { "--local" } else { "--remote" }
$Sql = (Get-Content $SqlPath) -join " "

$Output = & $Wrangler d1 execute iriguchi-cho $Target --json --command $Sql
if ($LASTEXITCODE -ne 0) {
    throw "D1 metrics query failed with exit code $LASTEXITCODE"
}

$Payload = ($Output -join [Environment]::NewLine) | ConvertFrom-Json
$Row = $Payload[0].results[0]
if (-not $Row) {
    throw "D1 metrics query returned no result"
}

function Get-Percent {
    param([int]$Numerator, [int]$Denominator)
    if ($Denominator -eq 0) { return $null }
    return [Math]::Round(($Numerator / $Denominator) * 100, 1)
}

$Users = [int]$Row.users
$Creators = [int]$Row.creators
$Viewers = [int]$Row.profile_viewers
$OutboundUsers = [int]$Row.outbound_users

[ordered]@{
    generated_at = (Get-Date).ToUniversalTime().ToString("o")
    service = "iriguchi-cho"
    environment = if ($Local) { "local" } else { "production" }
    funnel = [ordered]@{
        users = $Users
        creators = $Creators
        editors = [int]$Row.editors
        profile_viewers = $Viewers
        outbound_users = $OutboundUsers
        reporters = [int]$Row.reporters
        deleters = [int]$Row.deleters
        returned = [int]$Row.returned
    }
    depth = [ordered]@{
        active_profiles = [int]$Row.active_profiles
        hidden_profiles = [int]$Row.hidden_profiles
        profiles_with_three_viewers = [int]$Row.profiles_with_three_viewers
        profiles_with_two_outbound_users = [int]$Row.profiles_with_two_outbound_users
        qualified_profiles = [int]$Row.qualified_profiles
        profiles_updated_later = [int]$Row.profiles_updated_later
    }
    rates = [ordered]@{
        create_percent = Get-Percent $Creators $Users
        public_to_outbound_percent = Get-Percent $OutboundUsers $Viewers
        edit_percent = Get-Percent ([int]$Row.editors) $Creators
    }
} | ConvertTo-Json -Depth 4
