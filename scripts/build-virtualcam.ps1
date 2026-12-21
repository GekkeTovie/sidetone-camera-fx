<#
.SYNOPSIS
Builds the bundled OBS Virtual Camera DirectShow filter from the source in
virtualcam\obs-studio.

.DESCRIPTION
Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-virtualcam.ps1 [-Arch all|x64|x86]
Needs Visual Studio 2022 (or Build Tools) with the C++ workload and the
Windows 10/11 SDK. Output: virtualcam\bin\obs-virtualcam-module64.dll and/or
obs-virtualcam-module32.dll.
#>
param(
  [ValidateSet('all', 'x64', 'x86')]
  [string]$Arch = 'all'
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Obs = Join-Path $Root 'virtualcam\obs-studio'
$Vc = Join-Path $Obs 'plugins\win-dshow\virtualcam-module'
$Ds = Join-Path $Obs 'deps\libdshowcapture\src\source'
$Bin = Join-Path $Root 'virtualcam\bin'

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path $vswhere)) {
  throw 'vswhere.exe not found. Install Visual Studio 2022 Build Tools.'
}
$vsInstall = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath | Select-Object -First 1
if (-not $vsInstall) {
  throw 'Visual Studio C++ build tools not found.'
}

function Build-Arch([string]$Target) {
  if ($Target -eq 'x64') {
    $vcvars = 'vcvars64.bat'
    $outName = 'obs-virtualcam-module64.dll'
    $defName = 'virtualcam-module64.def'
  } else {
    $vcvars = 'vcvars32.bat'
    $outName = 'obs-virtualcam-module32.dll'
    $defName = 'virtualcam-module32.def'
  }
  $vcvarsPath = Join-Path $vsInstall "VC\Auxiliary\Build\$vcvars"
  if (-not (Test-Path $vcvarsPath)) { throw "Not found: $vcvarsPath" }

  # Import the MSVC environment from vcvars into this process.
  $saved = @{}
  $envLines = & cmd.exe /d /c "call `"$vcvarsPath`" >nul && set"
  if ($LASTEXITCODE -ne 0) { throw "vcvars failed for $Target" }
  foreach ($line in $envLines) {
    if ($line -match '^([^=]+)=(.*)$') {
      $name = $Matches[1]
      $value = $Matches[2]
      if (-not $saved.ContainsKey($name)) {
        $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
      }
      try { [Environment]::SetEnvironmentVariable($name, $value, 'Process') } catch { }
    }
  }

  $objDir = Join-Path $Root "virtualcam\obj\$Target"
  New-Item -ItemType Directory -Force -Path $objDir, $Bin | Out-Null
  $outDll = Join-Path $objDir $outName

  $sources = @(
    (Join-Path $Vc 'virtualcam-module.cpp'),
    (Join-Path $Vc 'virtualcam-filter.cpp'),
    (Join-Path $Vc 'placeholder.cpp'),
    (Join-Path $Vc 'sleepto.c'),
    (Join-Path $Obs 'plugins\win-dshow\shared-memory-queue.c'),
    (Join-Path $Obs 'plugins\win-dshow\tiny-nv12-scale.c'),
    (Join-Path $Ds 'output-filter.cpp'),
    (Join-Path $Ds 'dshow-formats.cpp'),
    (Join-Path $Ds 'dshow-media-type.cpp'),
    (Join-Path $Ds 'dshow-base.cpp'),
    (Join-Path $Ds 'dshow-enum.cpp'),
    (Join-Path $Ds 'log.cpp')
  )
  $clArgs = @(
    '/nologo', '/LD', '/O2', '/MT', '/EHsc', '/W3',
    '/DUNICODE', '/D_UNICODE', '/DNOMINMAX', '/DVIRTUALCAM_AVAILABLE', '/DOBS_LEGACY',
    '/FIstdlib.h', '/wd4005', '/wd4018', '/wd4127', '/wd4201', '/wd4996',
    "/I$(Join-Path $Obs 'plugins\win-dshow')",
    "/I$Vc",
    "/I$(Join-Path $Obs 'deps\libdshowcapture\src')",
    "/I$Obs"
  ) + $sources + @(
    "/Fe:$outDll",
    '/link', "/DEF:$(Join-Path $Vc "cmake\windows\$defName")", '/NOLOGO',
    'gdiplus.lib', 'strmiids.lib', 'ole32.lib', 'oleaut32.lib', 'uuid.lib',
    'winmm.lib', 'user32.lib', 'gdi32.lib', 'advapi32.lib', 'shell32.lib',
    'setupapi.lib', 'cfgmgr32.lib'
  )
  try {
    Push-Location $objDir
    & cl.exe @clArgs
    if ($LASTEXITCODE -ne 0) { throw "cl.exe failed for $Target" }
  } finally {
    Pop-Location
    foreach ($name in $saved.Keys) {
      [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process')
    }
  }
  Copy-Item -Force $outDll (Join-Path $Bin $outName)
  Write-Host "[vcam] built virtualcam\bin\$outName"
}

function Build-Writer {
  $vcvarsPath = Join-Path $vsInstall 'VC\Auxiliary\Build\vcvars64.bat'
  $saved = @{}
  $envLines = & cmd.exe /d /c "call `"$vcvarsPath`" >nul && set"
  if ($LASTEXITCODE -ne 0) { throw 'vcvars failed for x64 writer' }
  foreach ($line in $envLines) {
    if ($line -match '^([^=]+)=(.*)$') {
      $name = $Matches[1]; $value = $Matches[2]
      if (-not $saved.ContainsKey($name)) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
      try { [Environment]::SetEnvironmentVariable($name, $value, 'Process') } catch { }
    }
  }
  $objDir = Join-Path $Root 'virtualcam\obj\writer'
  New-Item -ItemType Directory -Force -Path $objDir, $Bin | Out-Null
  $outExe = Join-Path $Bin 'camera-fx-vcam-writer.exe'
  $sources = @(
    (Join-Path $Root 'virtualcam\writer\vcam-writer.cpp'),
    (Join-Path $Obs 'plugins\win-dshow\shared-memory-queue.c'),
    (Join-Path $Obs 'plugins\win-dshow\tiny-nv12-scale.c')
  )
  $clArgs = @(
    '/nologo', '/O2', '/MT', '/EHsc', '/W3',
    '/DUNICODE', '/D_UNICODE', '/DNOMINMAX', '/FIstdlib.h',
    '/I' + (Join-Path $Obs 'plugins\win-dshow'),
    '/Fe:' + $outExe
  ) + $sources + @('/link', '/NOLOGO')
  try {
    Push-Location $objDir
    & cl.exe @clArgs
    if ($LASTEXITCODE -ne 0) { throw 'cl.exe failed for the frame writer' }
  } finally {
    Pop-Location
    foreach ($name in $saved.Keys) {
      [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process')
    }
  }
  Write-Host '[vcam] built virtualcam\bin\camera-fx-vcam-writer.exe'
}

function Build-Setup {
  $vcvarsPath = Join-Path $vsInstall 'VC\Auxiliary\Build\vcvars64.bat'
  $saved = @{}
  $envLines = & cmd.exe /d /c "call `"$vcvarsPath`" >nul && set"
  if ($LASTEXITCODE -ne 0) { throw 'vcvars failed for x64 setup helper' }
  foreach ($line in $envLines) {
    if ($line -match '^([^=]+)=(.*)$') {
      $name = $Matches[1]; $value = $Matches[2]
      if (-not $saved.ContainsKey($name)) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
      try { [Environment]::SetEnvironmentVariable($name, $value, 'Process') } catch { }
    }
  }
  $objDir = Join-Path $Root 'virtualcam\obj\setup'
  New-Item -ItemType Directory -Force -Path $objDir, $Bin | Out-Null
  $outExe = Join-Path $Bin 'camera-fx-vcam-setup.exe'
  $clArgs = @(
    '/nologo', '/O2', '/MT', '/EHsc', '/W3', '/DUNICODE', '/D_UNICODE', '/DNOMINMAX',
    '/Fe:' + $outExe,
    (Join-Path $Root 'virtualcam\setup\vcam-setup.cpp'),
    '/link', '/NOLOGO', 'shell32.lib', 'advapi32.lib', 'ole32.lib', 'user32.lib'
  )
  try {
    Push-Location $objDir
    & cl.exe @clArgs
    if ($LASTEXITCODE -ne 0) { throw 'cl.exe failed for the virtual camera setup helper' }
  } finally {
    Pop-Location
    foreach ($name in $saved.Keys) {
      [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process')
    }
  }
  Write-Host '[vcam] built virtualcam\bin\camera-fx-vcam-setup.exe'
}

if ($Arch -eq 'all') {
  Build-Arch 'x64'
  Build-Arch 'x86'
} else {
  Build-Arch $Arch
}
Build-Writer
Build-Setup
