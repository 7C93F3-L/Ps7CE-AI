param(
    [switch]$PlanOnly,
    [switch]$PassThru,
    [string]$AppDataRoot = $env:APPDATA
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'plugin-local.ps1')
$source = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\plugin')).Path
$manifest = Get-Content -LiteralPath (Join-Path $source 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.id -ne $pluginId -or -not $manifest.version -or $manifest.host.app -ne 'PS') { throw 'Unexpected plugin identity or version.' }
foreach ($file in @('index.html', 'main.js', 'src\models\registry.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $source $file) -PathType Leaf)) {
        throw ('Incomplete plugin. Extract the entire ZIP. Missing ' + $file)
    }
}
Assert-Ps7ceIdentity
Assert-Ps7cePath $backupRoot
$info = Read-Ps7cePluginList
$plugins = @($info.plugins | Where-Object { $_.pluginId -ne $pluginId })
$plugins += [pscustomobject][ordered]@{
    hostMinVersion = $manifest.host.minVersion
    name = $manifest.name
    path = ('$localPlugins\External\' + $pluginId)
    pluginId = $pluginId
    status = 'enabled'
    type = 'uxp'
    versionString = $manifest.version
}
$info.plugins = @($plugins)
$hadList = Test-Path -LiteralPath $infoPath
$hadPlugin = Test-Path -LiteralPath $target
if ($PlanOnly) {
    [pscustomobject]@{source=$source; target=$target; pluginList=$infoPath; existingList=$hadList; replacement=$hadPlugin; proposedList=$info} | ConvertTo-Json -Depth 100
    return
}
Assert-Ps7ceHostClosed
$stamp = (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '-' + [guid]::NewGuid().ToString('N')
$backup = Join-Path $backupRoot $stamp
$old = Join-Path $backup 'plugin'
$stage = Join-Path $backup 'incoming'
$oldList = Join-Path $backup 'PS.json'
foreach ($path in @($old,$stage,$oldList)) { Assert-Ps7cePath $path }
[void][IO.Directory]::CreateDirectory($backup)
$receipt = [ordered]@{ target=$target; pluginList=$infoPath; hadPlugin=$hadPlugin; hadList=$hadList; version=$manifest.version }
[IO.File]::WriteAllText((Join-Path $backup 'receipt.json'), ($receipt | ConvertTo-Json), $utf8)
if ($hadList) { Copy-Item -LiteralPath $infoPath -Destination $oldList }
# Stage and verify a complete replacement before moving the existing plugin.
function Get-Ps7ceFileHash([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($algorithm.ComputeHash($stream)) }
    finally { $stream.Dispose(); $algorithm.Dispose() }
}
Copy-Item -LiteralPath $source -Destination $stage -Recurse -Force
Assert-Ps7ceTree $stage
foreach ($file in Get-ChildItem -LiteralPath $source -File -Recurse -Force) {
    $destination = Join-Path $stage $file.FullName.Substring($source.Length + 1)
    if ((Get-Ps7ceFileHash $file.FullName) -ne (Get-Ps7ceFileHash $destination)) {
        throw ('Staging verification failed: ' + $destination)
    }
}
[void][IO.Directory]::CreateDirectory($externalRoot)
$replaced = $false
$activated = $false
$wroteList = $false
try {
    Assert-Ps7ceHostClosed
    Assert-Ps7ceIdentity
    if ($hadPlugin) {
        [IO.Directory]::Move($target, $old)
        $replaced = $true
    }
    [IO.Directory]::Move($stage, $target)
    $activated = $true
    Write-Ps7cePluginList $info
    $wroteList = $true
    $registered = @((Read-Ps7cePluginList).plugins | Where-Object { $_.pluginId -eq $pluginId })
    $installed = Get-Content -LiteralPath (Join-Path $target 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($registered.Count -ne 1 -or $registered[0].versionString -ne $manifest.version -or $installed.id -ne $pluginId -or $installed.version -ne $manifest.version) {
        throw 'Installation verification failed.'
    }
} catch {
    $failure = $_.Exception.Message
    if ($activated) { [IO.Directory]::Move($target, $stage) }
    if ($replaced) { [IO.Directory]::Move($old, $target) }
    if ($wroteList) {
        if ($hadList) { Copy-Item -LiteralPath $oldList -Destination $infoPath -Force }
        else { Remove-Item -LiteralPath $infoPath -Force }
    }
    throw ($failure + ' Backup: ' + $backup)
}
if ($PassThru) {
    [pscustomobject]@{target=$target; backup=$backup; version=$manifest.version; replaced=$replaced}
    return
}
Write-Output ('Installed Ps7CE-AI ' + $manifest.version + ' in ' + $target)
Write-Output ('Backup and receipt: ' + $backup)
Write-Output 'Start Photoshop, then open Plugins > Ps7CE-AI.'
