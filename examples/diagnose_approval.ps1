[CmdletBinding()]
param(
    [string]$ConfigPath,
    [ValidateSet('home', 'other', 'unknown')]
    [string]$ConsoleState = 'home',
    [ValidateSet('update-required', 'other', 'unknown')]
    [string]$MenuState = 'update-required',
    [switch]$PreferIpv6,
    [ValidateRange(1, 2147483647)]
    [int]$InterfaceIndex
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
    preferIpv6 = [bool]$PreferIpv6
    consoleState = $ConsoleState
    menuState = $MenuState
}
if ($PreferIpv6 -and -not $PSBoundParameters.ContainsKey('InterfaceIndex')) {
    # Read the existing route; this does not contact the console or change networking.
    $probeRouteInterfaces = @(Find-NetRoute -RemoteIPAddress $probeOptions.clientHost |
        Select-Object -ExpandProperty InterfaceIndex -Unique)
    if ($probeRouteInterfaces.Count -ne 1) {
        throw 'Could not select one LAN adapter. Pass -InterfaceIndex with the adapter index from Get-NetIPInterface -AddressFamily IPv6.'
    }
    $probeOptions.interface = [string]$probeRouteInterfaces[0]
} elseif ($PSBoundParameters.ContainsKey('InterfaceIndex')) {
    $probeOptions.interface = [string]$InterfaceIndex
}
$probeLogName = if ($PreferIpv6) { 'dt-approval-diagnostic-ipv6.log' } else { 'dt-approval-diagnostic.log' }
$probeOutputEncoding = $OutputEncoding
try {
    $OutputEncoding = [Text.UTF8Encoding]::new($false)
    $probeOptions | ConvertTo-Json -Compress |
        node (Join-Path $PSScriptRoot 'diagnose_approval.cjs') --config $ConfigPath |
        Tee-Object -FilePath (Join-Path $probeRoot $probeLogName)
    $probeExitStatus = $LASTEXITCODE
} finally {
    $OutputEncoding = $probeOutputEncoding
    Remove-Variable probeOptions -ErrorAction SilentlyContinue
}
exit $probeExitStatus
