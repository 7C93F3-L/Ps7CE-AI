# Shared by the current-user Windows installer and uninstaller.
$pluginId = 'com.ps7ce.photoshop'
$uxpRoot = [IO.Path]::GetFullPath((Join-Path $AppDataRoot 'Adobe\UXP'))
$externalRoot = Join-Path $uxpRoot 'Plugins\External'
$target = Join-Path $externalRoot $pluginId
$infoPath = Join-Path $uxpRoot 'PluginsInfo\v1\PS.json'
$backupRoot = Join-Path $uxpRoot 'Ps7CEBackups'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Assert-Ps7cePath([string]$Path) {
    $absolute = [IO.Path]::GetFullPath($Path)
    if (-not $absolute.StartsWith($uxpRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw ('Outside the UXP directory: ' + $absolute)
    }
    $parent = [IO.Path]::GetDirectoryName($uxpRoot)
    while ($absolute -and $absolute -ne $parent) {
        if ((Test-Path -LiteralPath $absolute) -and ((Get-Item -LiteralPath $absolute -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw ('Linked paths are not supported: ' + $absolute)
        }
        $absolute = [IO.Path]::GetDirectoryName($absolute)
    }
}
function Assert-Ps7ceTree([string]$Path) {
    Assert-Ps7cePath $Path
    if (-not (Test-Path -LiteralPath $Path)) { return }
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) { throw ('Expected a directory: ' + $Path) }
    foreach ($entry in Get-ChildItem -LiteralPath $Path -Force) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ('Linked contents: ' + $entry.FullName) }
        if ($entry.PSIsContainer) { Assert-Ps7ceTree $entry.FullName }
    }
}
function Assert-Ps7ceHostClosed {
    if (Get-Process -Name Photoshop -ErrorAction SilentlyContinue) {
        throw 'Photoshop is running. Save your work and close Photoshop first.'
    }
}
function Read-Ps7cePluginList {
    Assert-Ps7cePath $infoPath
    if (-not (Test-Path -LiteralPath $infoPath)) { return [pscustomobject]@{ plugins = @() } }
    $raw = [IO.File]::ReadAllText($infoPath, $utf8)
    if (-not $raw.TrimStart().StartsWith('{')) { throw 'Unexpected PS.json format.' }
    $list = ConvertFrom-Json -InputObject $raw
    if ($null -ne $list.plugins -and $list.plugins -isnot [array]) { throw 'Unexpected plugin list format.' }
    if (-not ($list.PSObject.Properties.Name -contains 'plugins')) {
        $list | Add-Member -NotePropertyName plugins -NotePropertyValue @()
    }
    return $list
}
function Write-Ps7cePluginList($List) {
    Assert-Ps7cePath $infoPath
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($infoPath))
    $tmp = $infoPath + '.ps7ce-ai-' + [guid]::NewGuid().ToString('N') + '.tmp'
    Assert-Ps7cePath $tmp
    try {
        [IO.File]::WriteAllText($tmp, (ConvertTo-Json -InputObject $List -Depth 100), $utf8)
        if (Test-Path -LiteralPath $infoPath) {
            [IO.File]::Replace($tmp, $infoPath, [System.Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($tmp, $infoPath)
        }
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }
    }
}
function Assert-Ps7ceIdentity {
    Assert-Ps7ceTree $target
    $installedManifest = Join-Path $target 'manifest.json'
    if (Test-Path -LiteralPath $installedManifest) {
        $existing = Get-Content -LiteralPath $installedManifest -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($existing.id -ne $pluginId) { throw 'A different plugin occupies the destination. No changes made.' }
    }
}
