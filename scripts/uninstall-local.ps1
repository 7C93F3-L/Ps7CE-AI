param(
    [switch]$PlanOnly,
    [switch]$PassThru,
    [string]$AppDataRoot = $env:APPDATA
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'plugin-local.ps1')
Assert-Ps7ceIdentity
$info = Read-Ps7cePluginList
$registered = @($info.plugins | Where-Object { $_.pluginId -eq $pluginId }).Count
$paths = @($target, $backupRoot)
# Photoshop stores plugin data separately per host version and plugin category.
$storage = Join-Path $uxpRoot 'PluginsStorage\PHSP'
Assert-Ps7cePath $storage
if (Test-Path -LiteralPath $storage -PathType Container) {
    foreach ($version in Get-ChildItem -LiteralPath $storage -Directory -Force) {
        Assert-Ps7cePath $version.FullName
        foreach ($category in Get-ChildItem -LiteralPath $version.FullName -Directory -Force) {
            $paths += Join-Path $category.FullName $pluginId
        }
    }
}
# Match our new prefix and the two legacy AI installer formats, never ps7ce-ppt-*.
$infoDir = [IO.Path]::GetDirectoryName($infoPath)
$temps = @()
if (Test-Path -LiteralPath $infoDir -PathType Container) {
    foreach ($file in Get-ChildItem -LiteralPath $infoDir -File -Force) {
        if ($file.Name -match '^PS\.json\.ps7ce-((ai-)?[0-9a-f]{32}|\d{8}-\d{6}-\d{3}-[0-9a-f]{8})\.tmp$') {
            Assert-Ps7cePath $file.FullName
            $temps += $file.FullName
        }
    }
}
# Preflight every tree before changing the shared plugin list. No paths from
# PS.json or old receipts are used as removal targets.
foreach ($path in $paths) { Assert-Ps7ceTree $path }
$existing = @($paths | Where-Object { Test-Path -LiteralPath $_ })
if ($PlanOnly) {
    [pscustomobject]@{pluginList=$infoPath; registrations=$registered; targets=@($existing + $temps)} | ConvertTo-Json -Depth 5
    return
}
Assert-Ps7ceHostClosed
if ($registered) {
    $info.plugins = @($info.plugins | Where-Object { $_.pluginId -ne $pluginId })
    Write-Ps7cePluginList $info
}
if (@((Read-Ps7cePluginList).plugins | Where-Object { $_.pluginId -eq $pluginId }).Count) {
    throw 'Plugin registration was not removed.'
}
foreach ($path in $existing) {
    Assert-Ps7ceTree $path
    Remove-Item -LiteralPath $path -Recurse -Force
}
foreach ($path in $temps) {
    Assert-Ps7cePath $path
    Remove-Item -LiteralPath $path -Force
}
foreach ($path in ($paths + $temps)) {
    if (Test-Path -LiteralPath $path) { throw ('Uninstall verification failed: ' + $path) }
}
if ($PassThru) {
    [pscustomobject]@{removed=@($existing + $temps); registrationsRemoved=$registered}
} elseif ($registered -or $existing.Count -or $temps.Count) {
    Write-Output 'Ps7CE-AI removed, including settings, cache and installation backups.'
} else {
    Write-Output 'Ps7CE-AI is already uninstalled.'
}
