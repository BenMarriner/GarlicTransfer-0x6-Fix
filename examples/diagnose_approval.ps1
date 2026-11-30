[CmdletBinding()]
param(
    [string]$ConfigPath,
    [ValidateSet('home', 'other', 'unknown')]
    [string]$ConsoleState = 'home',
    [ValidateSet('update-required', 'other', 'unknown')]
    [string]$MenuState = 'update-required'
)

$ErrorActionPreference = 'Stop'
# Protocol rejection is an expected nonzero native exit, handled below.
$PSNativeCommandUseErrorActionPreference = $false
$probeRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $ConfigPath) {
    $probeConfigCandidates = @((Join-Path $probeRoot 'config.ini'))
    if ($env:APPDATA) {
        $probeConfigCandidates += (Join-Path $env:APPDATA 'garlic-transfer\config.ini')
    }
    $ConfigPath = $probeConfigCandidates |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
        Select-Object -First 1
}
if (-not $ConfigPath -or -not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
    throw 'No config.ini found. Pass -ConfigPath with the existing authorized GarlicTransfer configuration.'
}

Write-Host 'Leave the PS5 at its home screen. Do not press its power button during this probe.'
$probeOptions = @{
    clientHost = (Read-Host 'PS5 IPv4 address')
    accountId = (Read-Host 'Decimal PSN account ID')
    hardware = 3
    preferIpv6 = $false
    consoleState = $ConsoleState
    menuState = $MenuState
}
$probeOutputEncoding = $OutputEncoding
try {
    $OutputEncoding = [Text.UTF8Encoding]::new($false)
    $probeOptions | ConvertTo-Json -Compress |
        node (Join-Path $PSScriptRoot 'diagnose_approval.cjs') --config $ConfigPath |
        Tee-Object -FilePath (Join-Path $probeRoot 'dt-approval-diagnostic.log')
    $probeExitStatus = $LASTEXITCODE
} finally {
    $OutputEncoding = $probeOutputEncoding
    Remove-Variable probeOptions -ErrorAction SilentlyContinue
}
exit $probeExitStatus
