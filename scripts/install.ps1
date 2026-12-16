<#
.SYNOPSIS
    Bootstraps Bates on Windows (PowerShell 5.1 and PowerShell 7+).

.DESCRIPTION
    Builds Bates (unless -SkipBuild is specified), registers a primary
    repository, writes BOM-free UTF-8 MCP client configs pointing to node.exe
    and packages\cli\dist\index.js, and optionally installs the Windows Task
    Scheduler background service.

.PARAMETER RepoPath
    Path to the primary repository to initialize/register in Bates.
    If omitted, the script prompts for the primary repository path.

.PARAMETER Client
    MCP client config(s) to update: antigravity, claude, codex, gemini, all, or none.
    Defaults to 'all'.

.PARAMETER InstallService
    Install and start the Bates background Task Scheduler service.

.PARAMETER SkipBuild
    Skip 'npm install' and 'npm run build' and reuse existing dist artifacts.
#>
[CmdletBinding()]
param(
    [Parameter()]
    [string]$RepoPath = '',

    [Parameter()]
    [ValidateSet('antigravity', 'claude', 'codex', 'gemini', 'all', 'none')]
    [string]$Client = 'all',

    [Parameter()]
    [switch]$InstallService,

    [Parameter()]
    [switch]$SkipBuild
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Utf8NoBom {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path,

        [Parameter(Mandatory = $true)]
        [string]$Content
    )

    $fullPath = [System.IO.Path]::GetFullPath($Path)
    $parentDir = [System.IO.Path]::GetDirectoryName($fullPath)
    if (-not [string]::IsNullOrWhiteSpace($parentDir)) {
        if (-not (Test-Path -LiteralPath $parentDir -PathType Container)) {
            [void](New-Item -ItemType Directory -Path $parentDir -Force)
        }
    }

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($fullPath, $Content, $utf8NoBom)
}

function Join-PathParts {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string[]]$Parts
    )

    return [System.IO.Path]::Combine($Parts)
}

function Resolve-FullInputPath {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$InputPath
    )

    $trimmed = $InputPath.Trim()
    if ([System.IO.Path]::IsPathRooted($trimmed)) {
        return [System.IO.Path]::GetFullPath($trimmed)
    }
    $currentDir = (Get-Location).Path
    return [System.IO.Path]::GetFullPath((Join-Path $currentDir $trimmed))
}

function Resolve-NodeExecutable {
    [CmdletBinding()]
    param()

    $cmd = Get-Command 'node.exe' -ErrorAction SilentlyContinue
    if ($null -eq $cmd) {
        $cmd = Get-Command 'node' -ErrorAction SilentlyContinue
    }
    if ($null -eq $cmd) {
        throw 'Node.js (node.exe) was not found in PATH. Install Node.js 24+ (26 recommended) and re-run.'
    }

    $nodePath = $cmd.Source
    $versionOut = & $nodePath --version 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to execute '$nodePath --version': $versionOut"
    }
    return $nodePath
}

function Invoke-NativeChecked {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$Command,

        [Parameter()]
        [string[]]$Arguments = @(),

        [Parameter(Mandatory = $true)]
        [string]$FailureContext
    )

    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$FailureContext failed with exit code $LASTEXITCODE."
    }
}

function Set-JsonMcpClientConfig {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$ClientName,

        [Parameter(Mandatory = $true)]
        [string]$TargetPath,

        [Parameter(Mandatory = $true)]
        [string]$NodeExe,

        [Parameter(Mandatory = $true)]
        [string]$CliEntry,

        [Parameter(Mandatory = $true)]
        [string]$PrimaryRepo
    )

    $fullTarget = [System.IO.Path]::GetFullPath($TargetPath)
    $doc = $null
    $merged = $false

    if (Test-Path -LiteralPath $fullTarget -PathType Leaf) {
        $rawText = [System.IO.File]::ReadAllText($fullTarget, [System.Text.Encoding]::UTF8)
        if (-not [string]::IsNullOrWhiteSpace($rawText)) {
            $doc = ConvertFrom-Json -InputObject $rawText
            if ($null -eq $doc -or ($doc -isnot [System.Management.Automation.PSCustomObject])) {
                throw "Invalid JSON root in ${fullTarget}: expected a JSON object."
            }
            $merged = $true
        }
    }

    if ($null -eq $doc) {
        $doc = New-Object PSObject
    }

    $mcpServersProp = $doc.PSObject.Properties['mcpServers']
    if ($null -eq $mcpServersProp -or $null -eq $mcpServersProp.Value) {
        $mcpServers = New-Object PSObject
        $doc | Add-Member -MemberType NoteProperty -Name 'mcpServers' -Value $mcpServers -Force
    }
    else {
        if ($mcpServersProp.Value -isnot [System.Management.Automation.PSCustomObject]) {
            throw "Invalid 'mcpServers' in ${fullTarget}: expected a JSON object."
        }
        $mcpServers = $mcpServersProp.Value
    }

    $entry = New-Object PSObject
    $entry | Add-Member -MemberType NoteProperty -Name 'command' -Value $NodeExe
    $entry | Add-Member -MemberType NoteProperty -Name 'args' -Value @($CliEntry, 'mcp', '--repo', $PrimaryRepo)
    $mcpServers | Add-Member -MemberType NoteProperty -Name 'bates' -Value $entry -Force

    $json = (ConvertTo-Json -InputObject $doc -Depth 16) + "`n"
    Write-Utf8NoBom -Path $fullTarget -Content $json

    if ($merged) {
        Write-Host "Updated $ClientName MCP config at $fullTarget (UTF-8 without BOM)"
    }
    else {
        Write-Host "Created $ClientName MCP config at $fullTarget (UTF-8 without BOM)"
    }
}

$batesRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$cliEntryPath = Join-PathParts @($batesRoot, 'packages', 'cli', 'dist', 'index.js')
$nodeExePath = Resolve-NodeExecutable

Write-Host "Bates root      : $batesRoot"
Write-Host "Node executable : $nodeExePath"
Write-Host "PowerShell      : $($PSVersionTable.PSVersion)"

if (-not $SkipBuild) {
    $npmCmd = Get-Command 'npm.cmd' -ErrorAction SilentlyContinue
    if ($null -eq $npmCmd) {
        $npmCmd = Get-Command 'npm' -ErrorAction SilentlyContinue
    }
    if ($null -eq $npmCmd) {
        throw 'npm was not found in PATH. Re-run with -SkipBuild if packages are already built.'
    }

    Push-Location $batesRoot
    try {
        $nodeModulesDir = Join-Path $batesRoot 'node_modules'
        if (-not (Test-Path -LiteralPath $nodeModulesDir -PathType Container)) {
            Write-Host 'Installing npm dependencies...'
            Invoke-NativeChecked -Command $npmCmd.Source -Arguments @('install') -FailureContext 'npm install'
        }

        Write-Host 'Building Bates workspaces...'
        Invoke-NativeChecked -Command $npmCmd.Source -Arguments @('run', 'build') -FailureContext 'npm run build'
    }
    finally {
        Pop-Location
    }
}

if (-not (Test-Path -LiteralPath $cliEntryPath -PathType Leaf)) {
    throw "Built CLI entry not found at $cliEntryPath. Run 'npm run build' or omit -SkipBuild."
}

$selectedRepoInput = $RepoPath
if ([string]::IsNullOrWhiteSpace($selectedRepoInput)) {
    Write-Host ''
    Write-Host "Default primary repository: $batesRoot"
    $promptAnswer = Read-Host 'Which repository should be registered as primary? (Press Enter for default)'
    if ([string]::IsNullOrWhiteSpace($promptAnswer)) {
        $selectedRepoInput = $batesRoot
    }
    else {
        $selectedRepoInput = $promptAnswer.Trim()
    }
}

$resolvedPrimaryRepo = Resolve-FullInputPath -InputPath $selectedRepoInput
if (-not (Test-Path -LiteralPath $resolvedPrimaryRepo -PathType Container)) {
    throw "Primary repository directory does not exist: $resolvedPrimaryRepo"
}

$repoDbPath = Join-PathParts @($resolvedPrimaryRepo, '.bates', 'bates.db')
$legacyRepoDbPath = Join-PathParts @($resolvedPrimaryRepo, '.bureauhaus', 'bureauhaus.db')
$repoName = Split-Path -Leaf $resolvedPrimaryRepo
if ([string]::IsNullOrWhiteSpace($repoName)) {
    $repoName = 'Bates'
}

if (-not (Test-Path -LiteralPath $repoDbPath -PathType Leaf) -and -not (Test-Path -LiteralPath $legacyRepoDbPath -PathType Leaf)) {
    Write-Host "Initializing Bates board in $resolvedPrimaryRepo..."
    Invoke-NativeChecked -Command $nodeExePath -Arguments @($cliEntryPath, 'init', '--dir', $resolvedPrimaryRepo, '--name', $repoName) -FailureContext 'bates init'
}
else {
    Write-Host "Registering existing Bates board in $resolvedPrimaryRepo as active primary project..."
    Invoke-NativeChecked -Command $nodeExePath -Arguments @($cliEntryPath, 'projects', 'add', $resolvedPrimaryRepo, '--name', $repoName, '--use') -FailureContext 'bates projects add'
}

$userHome = [Environment]::GetFolderPath('UserProfile')
if ([string]::IsNullOrWhiteSpace($userHome)) {
    $userHome = $HOME
}

$targetClients = @()
if ($Client -eq 'all') {
    $targetClients = @('antigravity', 'claude', 'codex', 'gemini')
}
elseif ($Client -ne 'none') {
    $targetClients = @($Client)
}

foreach ($item in $targetClients) {
    switch ($item) {
        'antigravity' {
            $cfgPath = Join-PathParts @($userHome, '.gemini', 'config', 'mcp_config.json')
            Set-JsonMcpClientConfig -ClientName 'antigravity' -TargetPath $cfgPath -NodeExe $nodeExePath -CliEntry $cliEntryPath -PrimaryRepo $resolvedPrimaryRepo
        }
        'claude' {
            $cfgPath = Join-PathParts @($userHome, '.claude.json')
            Set-JsonMcpClientConfig -ClientName 'claude' -TargetPath $cfgPath -NodeExe $nodeExePath -CliEntry $cliEntryPath -PrimaryRepo $resolvedPrimaryRepo
        }
        'gemini' {
            $cfgPath = Join-PathParts @($userHome, '.gemini', 'settings.json')
            Set-JsonMcpClientConfig -ClientName 'gemini' -TargetPath $cfgPath -NodeExe $nodeExePath -CliEntry $cliEntryPath -PrimaryRepo $resolvedPrimaryRepo
        }
        'codex' {
            Invoke-NativeChecked -Command $nodeExePath -Arguments @($cliEntryPath, 'config', 'codex', '--write', '--use-node', '--cli-entry', $cliEntryPath, '--repo', $resolvedPrimaryRepo) -FailureContext 'bates config codex --write'
        }
    }
}

if ($InstallService) {
    Write-Host 'Installing Bates Windows background service (Task Scheduler)...'
    Invoke-NativeChecked -Command $nodeExePath -Arguments @($cliEntryPath, 'service', 'install') -FailureContext 'bates service install'
}

Write-Host ''
Write-Host 'Bates Windows setup complete.'
Write-Host "  Primary repo : $resolvedPrimaryRepo"
Write-Host "  CLI entry    : $cliEntryPath"
if ($InstallService) {
    Write-Host '  Service      : Installed (check with: bates service status)'
}
else {
    Write-Host '  Service      : Not installed (optional: pass -InstallService or run: bates service install)'
}
Write-Host '  Ops Board UI : http://127.0.0.1:8767/'
