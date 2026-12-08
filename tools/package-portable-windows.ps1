param(
  [Parameter(Mandatory = $true)]
  [string]$NodeExecutable,

  [Parameter(Mandatory = $true)]
  [string]$Version
)

$ErrorActionPreference = 'Stop'
$versionPattern = '^build-[0-9a-f]{40}$'
if ($Version -notmatch $versionPattern) {
  throw "Release tag '$Version' must be build- followed by the full lowercase commit hash."
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$tempRoot = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }
$stage = Join-Path $tempRoot ("pluton-portable-" + [guid]::NewGuid().ToString('N'))
$artifactDirectory = Join-Path $repoRoot 'release-assets'
$archive = Join-Path $artifactDirectory "Pluton-Windows-x64-$Version.zip"

try {
  New-Item -ItemType Directory -Force -Path $stage | Out-Null
  New-Item -ItemType Directory -Force -Path $artifactDirectory | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $stage 'runtime') | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $stage 'server') | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $stage 'server\dist') | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $stage 'server\public') | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $stage 'sample-vault') | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $stage 'node_modules\@pluton\nova-core') | Out-Null

  Copy-Item (Join-Path $repoRoot 'server\dist\*') (Join-Path $stage 'server\dist') -Recurse
  Copy-Item (Join-Path $repoRoot 'server\public\*') (Join-Path $stage 'server\public') -Recurse
  Copy-Item (Join-Path $repoRoot 'server\package.json') (Join-Path $stage 'server\package.json')
  Copy-Item (Join-Path $repoRoot 'sample-vault\*') (Join-Path $stage 'sample-vault') -Recurse

  $serverPackage = Get-Content (Join-Path $repoRoot 'server\package.json') -Raw | ConvertFrom-Json
  $corePackage = Get-Content (Join-Path $repoRoot 'packages\nova-core\package.json') -Raw | ConvertFrom-Json
  $runtimeDependencies = [ordered]@{}

  foreach ($dependency in $corePackage.dependencies.PSObject.Properties) {
    $runtimeDependencies[$dependency.Name] = $dependency.Value
  }
  foreach ($dependency in $serverPackage.dependencies.PSObject.Properties) {
    if ($dependency.Name -ne '@pluton/nova-core') {
      $runtimeDependencies[$dependency.Name] = $dependency.Value
    }
  }

  $runtimePackage = @{
    name = 'pluton-portable'
    version = $serverPackage.version
    private = $true
    type = 'module'
    dependencies = $runtimeDependencies
  }
  $runtimePackage |
    ConvertTo-Json -Depth 10 |
    Set-Content -Path (Join-Path $stage 'package.json') -Encoding utf8

  npm install --omit=dev --no-audit --no-fund --no-package-lock --prefix $stage
  if ($LASTEXITCODE -ne 0) {
    throw "Installing portable production dependencies failed with exit code $LASTEXITCODE."
  }

  $coreTarget = Join-Path $stage 'node_modules\@pluton\nova-core'
  New-Item -ItemType Directory -Force -Path $coreTarget | Out-Null
  Copy-Item (Join-Path $repoRoot 'packages\nova-core\package.json') $coreTarget
  $coreDistTarget = Join-Path $coreTarget 'dist'
  New-Item -ItemType Directory -Force -Path $coreDistTarget | Out-Null
  Copy-Item (Join-Path $repoRoot 'packages\nova-core\dist\*') $coreDistTarget -Recurse

  Copy-Item $NodeExecutable (Join-Path $stage 'runtime\node.exe')
  $nodeLicense = Join-Path (Split-Path -Parent $NodeExecutable) 'LICENSE'
  $bundledNodeLicense = Join-Path $stage 'runtime\NODE-LICENSE.txt'
  if (Test-Path $nodeLicense) {
    Copy-Item $nodeLicense $bundledNodeLicense
  } else {
    $nodeVersion = (& $NodeExecutable --version).Trim()
    Invoke-WebRequest `
      -Uri "https://raw.githubusercontent.com/nodejs/node/$nodeVersion/LICENSE" `
      -OutFile $bundledNodeLicense `
      -TimeoutSec 30
  }

  Copy-Item (Join-Path $PSScriptRoot 'Start-Pluton.cmd') $stage
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $archive -CompressionLevel Optimal -Force
  Write-Host "Created $archive"
}
finally {
  if (Test-Path $stage) {
    Remove-Item -LiteralPath $stage -Recurse -Force
  }
}
