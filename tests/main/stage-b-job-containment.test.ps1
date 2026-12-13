param([string]$NodeExecutable, [string]$ExpectedNodeVersion)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Add-Type -Path (Join-Path $repo 'scripts\stage-b-job-containment.cs')
# CI passes one pinned executable; standalone use resolves exactly one command.
if ($NodeExecutable) {
  $command = (Resolve-Path -LiteralPath $NodeExecutable -ErrorAction Stop).ProviderPath
} else {
  $command = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
}
$resolved = @(& $command -p 'process.execPath')
if ($LASTEXITCODE -ne 0 -or $resolved.Count -ne 1) { throw 'Node executable resolution failed' }
$exe = (Resolve-Path -LiteralPath ([string]$resolved[0]) -ErrorAction Stop).ProviderPath
if ($NodeExecutable -and $exe -ine $command) { throw 'Pinned Node executable identity mismatch' }
$version = @(& $exe --version)
if ($LASTEXITCODE -ne 0 -or $version.Count -ne 1) { throw 'Node version probe failed' }
if ($ExpectedNodeVersion -and $version[0] -cne "v$ExpectedNodeVersion") { throw 'Pinned Node version mismatch' }
$fixture = (Resolve-Path -LiteralPath (Join-Path $repo 'tests\main\stage-b-job-fixture.cjs') -ErrorAction Stop).ProviderPath
if (!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $fixture -PathType Leaf)) { throw 'Native fixture input missing' }
Write-Output "CONTAINMENT_INPUT: command=$command; executable=$exe; fixture=$fixture; node=$($version[0]); pwsh=$($PSVersionTable.PSVersion)"
$minimal = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
$minimal.Add('SystemRoot', $env:SystemRoot)
$minimal.Add('WINDIR', $env:SystemRoot)
$minimal.Add('PATH', (Join-Path $env:SystemRoot 'System32'))
$minimal.Add('TEMP', [IO.Path]::GetTempPath())
$minimal.Add('TMP', [IO.Path]::GetTempPath())
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('alzabt-job-fixture-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
try {
  foreach ($mode in @('parent', 'timeout')) {
    $dir = Join-Path $testRoot $mode
    New-Item -ItemType Directory -Path $dir | Out-Null
    $dir = (Resolve-Path -LiteralPath $dir -ErrorAction Stop).ProviderPath
    Write-Output "CONTAINMENT_CASE: mode=$mode; directory=$dir"
    $arguments = '"' + $fixture + '" ' + $mode + ' "' + $dir + '"'
    $timedOut = $false
    try {
      $timeout = if ($mode -eq 'timeout') { 3000 } else { 20000 }
      $exitCode = [Alzabt.StageB.JobContainment]::RunSyntheticFixture($exe, $arguments, $dir, $minimal, $timeout)
      if ($exitCode -ne 0) { throw "fixture exit $exitCode" }
    } catch [System.TimeoutException] { $timedOut = $true }
    catch {
      $cause = $_.Exception
      while ($null -ne $cause) {
        if ($cause -is [System.ComponentModel.Win32Exception]) {
          Write-Output "CONTAINMENT_NATIVE_ERROR: mode=$mode; code=$($cause.NativeErrorCode); message=$($cause.Message)"
        }
        $cause = $cause.InnerException
      }
      throw
    }
    if ($timedOut -ne ($mode -eq 'timeout')) { throw "wrong timeout outcome: $mode" }
    $childId = [int][IO.File]::ReadAllText((Join-Path $dir 'ready'))
    if (Get-Process -Id $childId -ErrorAction SilentlyContinue) { throw "descendant survived: $mode" }
    Start-Sleep -Seconds 6
    if (Test-Path -LiteralPath (Join-Path $dir 'escaped')) { throw "descendant escaped: $mode" }
    Write-Output "PASS: $mode terminates descendants"
  }
  try {
    [Alzabt.StageB.JobContainment]::RunSyntheticFixture($exe, '', $testRoot, $minimal, 0) | Out-Null
    throw 'zero timeout accepted'
  } catch [System.ArgumentException] { Write-Output 'PASS: invalid deadline refused' }
} finally {
  Remove-Item -LiteralPath $testRoot -Recurse -Force
}
