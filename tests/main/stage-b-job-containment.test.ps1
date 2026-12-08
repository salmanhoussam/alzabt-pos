$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Add-Type -Path (Join-Path $repo 'scripts\stage-b-job-containment.cs')
$exe = (Get-Command node.exe -CommandType Application).Source
$fixture = Join-Path $repo 'tests\main\stage-b-job-fixture.cjs'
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
    $arguments = '"' + $fixture + '" ' + $mode + ' "' + $dir + '"'
    $timedOut = $false
    try {
      $timeout = if ($mode -eq 'timeout') { 3000 } else { 20000 }
      $exitCode = [Alzabt.StageB.JobContainment]::RunSyntheticFixture($exe, $arguments, $dir, $minimal, $timeout)
      if ($exitCode -ne 0) { throw "fixture exit $exitCode" }
    } catch [System.TimeoutException] { $timedOut = $true }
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
