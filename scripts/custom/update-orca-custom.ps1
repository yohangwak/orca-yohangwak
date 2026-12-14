<#
.SYNOPSIS
  One-click side-by-side updater for Orca Custom (yohangwak/orca-yohangwak) on Windows x64.
  Never touches Official Orca (%LOCALAPPDATA%\Programs\orca).
#>
param(
  [switch]$Launch,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Repo = 'yohangwak/orca-yohangwak'
$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\orca-custom'
$StagingDir = Join-Path $env:LOCALAPPDATA 'Programs\.orca-custom.staging'
$BackupDir  = Join-Path $env:LOCALAPPDATA 'Programs\.orca-custom.backup'
$VersionMarker = Join-Path $InstallDir '.custom-release-tag'
$ApiUrl = "https://api.github.com/repos/$Repo/releases/latest"

Write-Host "==> Checking latest release on $Repo..."
$Headers = @{
  Accept       = 'application/vnd.github+json'
  'User-Agent' = 'orca-yohangwak-win-updater'
}
$Release = Invoke-RestMethod -Uri $ApiUrl -Headers $Headers -TimeoutSec 20
$Tag = [string]$Release.tag_name
if (-not $Tag) {
  throw "Could not resolve latest release tag from $ApiUrl"
}

$Asset = $Release.assets | Where-Object { $_.name -eq 'orca-yohangwak-win-x64-portable.zip' } | Select-Object -First 1
if (-not $Asset) {
  throw "Release $Tag does not contain orca-yohangwak-win-x64-portable.zip yet (CI may still be building)."
}

$CurrentTag = if (Test-Path $VersionMarker) { (Get-Content $VersionMarker -Raw).Trim() } else { '' }
if (-not $Force -and $CurrentTag -eq $Tag -and (Test-Path (Join-Path $InstallDir 'Orca.exe'))) {
  Write-Host "Already up to date: $Tag"
  if ($Launch) { Start-Process (Join-Path $InstallDir 'Orca.exe') }
  exit 0
}

# Only check whether Orca Custom itself is running; never kill Official Orca.
$CustomExe = Join-Path $InstallDir 'Orca.exe'
$RunningCustom = Get-Process -Name 'Orca' -ErrorAction SilentlyContinue | Where-Object {
  try { $_.Path -eq $CustomExe } catch { $false }
}
if ($RunningCustom) {
  throw "Orca Custom is currently running ($CustomExe). Quit Orca Custom first, then re-run."
}

$TempZip = Join-Path $env:TEMP ("orca-yohangwak-$Tag-$PID.zip")
Write-Host "==> Downloading $Tag ($($Asset.name))..."
Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $TempZip -Headers $Headers -UseBasicParsing

try {
  if (Test-Path $StagingDir) { Remove-Item $StagingDir -Recurse -Force }
  New-Item -ItemType Directory -Path $StagingDir -Force | Out-Null
  Write-Host "==> Extracting to staging..."
  Expand-Archive -Path $TempZip -DestinationPath $StagingDir -Force

  $StagedExe = Join-Path $StagingDir 'Orca.exe'
  if (-not (Test-Path $StagedExe)) {
    throw "Extracted archive is missing Orca.exe"
  }
  Set-Content -Path (Join-Path $StagingDir '.custom-release-tag') -Value $Tag -NoNewline

  # Preserve this updater script if someone placed it inside $InstallDir.
  if ($PSCommandPath -and $PSCommandPath.StartsWith($InstallDir, [System.StringComparison]::OrdinalIgnoreCase)) {
    Copy-Item -Path $PSCommandPath -Destination (Join-Path $StagingDir (Split-Path $PSCommandPath -Leaf)) -Force
  }

  if (Test-Path $BackupDir) { Remove-Item $BackupDir -Recurse -Force }
  if (Test-Path $InstallDir) {
    Move-Item -Path $InstallDir -Destination $BackupDir -Force
  }
  try {
    Move-Item -Path $StagingDir -Destination $InstallDir -Force
    if (Test-Path $BackupDir) { Remove-Item $BackupDir -Recurse -Force }
  } catch {
    if ((Test-Path $BackupDir) -and -not (Test-Path $InstallDir)) {
      Move-Item -Path $BackupDir -Destination $InstallDir -Force
    }
    throw
  }

  # Refresh Desktop and Start Menu shortcuts for Orca Custom.
  $Wsh = New-Object -ComObject WScript.Shell
  $DesktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Orca Custom.lnk'
  $StartMenuLink = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Orca Custom.lnk'
  foreach ($LinkPath in @($DesktopLink, $StartMenuLink)) {
    $Sc = $Wsh.CreateShortcut($LinkPath)
    $Sc.TargetPath = $CustomExe
    $Sc.WorkingDirectory = $InstallDir
    $Sc.IconLocation = "$CustomExe,0"
    $Sc.Description = "Orca Custom ($Tag)"
    $Sc.Save()
  }

  Write-Host "DONE: Updated Orca Custom to $Tag ($CustomExe)"
  if ($Launch) {
    Start-Process $CustomExe
  }
} finally {
  if (Test-Path $TempZip) { Remove-Item $TempZip -Force -ErrorAction SilentlyContinue }
  if (Test-Path $StagingDir) { Remove-Item $StagingDir -Recurse -Force -ErrorAction SilentlyContinue }
}
