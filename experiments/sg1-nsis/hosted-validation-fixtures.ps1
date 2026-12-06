# Local, synthetic-only checks of the comparison and evidence helpers. No installer is executed.
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'hosted-validation.ps1'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($source, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'harness syntax error' }
$text = Get-Content -Raw -LiteralPath $source
$header = $text.Substring(0, $text.IndexOf('function Set-Diagnostic'))
Invoke-Expression $header
foreach ($name in @('Set-Diagnostic','Digest','RegistryFingerprint','Assert-Equal','Assert-Absent','Tree','RegistryState','WorkerState','Assert-Cleanup','Record','Start-CheckedProcess','Run-Checked')) {
  $fn = @($ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true))
  if ($fn.Count -ne 1) { throw 'missing helper' }
  Invoke-Expression $fn[0].Extent.Text
}
function Expect-Mismatch([object]$left, [object]$right) {
  $failed = $false
  try { Assert-Equal $left $right } catch { $failed = $true }
  if (!$failed) { throw 'fixture mismatch was not detected' }
}
function Assert-Hosted { } # Mock admission only for the child-output fixture; no installer is executed.
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('sg1-validation-fixtures-' + [guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Path $fixture | Out-Null
  $evidence = Join-Path $fixture 'evidence'
  New-Item -ItemType Directory -Path $evidence | Out-Null
  $data = Join-Path $fixture 'data'
  New-Item -ItemType Directory -Path (Join-Path $data 'backups') -Force | Out-Null
  [IO.File]::WriteAllText((Join-Path $data 'ledger.synthetic.txt'), 'synthetic-ledger')
  [IO.File]::WriteAllText((Join-Path $data 'backups/backup.synthetic.txt'), 'synthetic-backup')
  $baseline = @(Tree $data)
  Assert-Equal $baseline @(Tree $data)
  [IO.File]::WriteAllText((Join-Path $data 'leftover.synthetic.txt'), 'leftover')
  Expect-Mismatch $baseline @(Tree $data)
  Remove-Item -LiteralPath (Join-Path $data 'leftover.synthetic.txt')
  [IO.File]::WriteAllText((Join-Path $data 'backups/backup.synthetic.txt'), 'changed')
  Expect-Mismatch $baseline @(Tree $data)
  $missing = Join-Path $fixture 'custom-destination'
  Assert-Absent $missing
  [IO.File]::WriteAllText($missing, 'unexpected')
  $failed = $false; try { Assert-Absent $missing } catch { $failed = $true }
  if (!$failed) { throw 'unexpected custom destination was not detected' }
  $marker = 'FAKE-SECRET-DO-NOT-EMIT-7342'
  if (@(RegistryFingerprint 'HKCU/64/uninstall' 'unrelated' @($marker)).Count -ne 0) { throw 'unrelated registry included' }
  $first = @(RegistryFingerprint 'HKCU/64/uninstall' 'Alzabt-SG1' @($marker))
  $second = @(RegistryFingerprint 'HKCU/64/uninstall' 'Alzabt-SG1' @('different'))
  if ($first.Count -ne 1) { throw 'relevant registry omitted' }
  Expect-Mismatch $first $second
  Expect-Mismatch @() $first
  Expect-Mismatch @() @((Digest 'synthetic-shortcut'))
  Expect-Mismatch @() @((Digest 'sg1-prototype-worker'))
  # Exercise the same cleanup scan used by the hosted validation path.
  $tempRoot = Join-Path $fixture 'temp-root'
  New-Item -ItemType Directory -Path $tempRoot | Out-Null
  $tempBaseline = @(WorkerState @($tempRoot))
  New-Item -ItemType Directory -Path (Join-Path $tempRoot 'ns1234.tmp') | Out-Null
  [IO.File]::WriteAllText((Join-Path $tempRoot 'ns1234.tmp/prototype.exe'), 'synthetic')
  $failed = $false; try { Assert-Cleanup $tempBaseline @($tempRoot) } catch { $failed = $true }
  if (!$failed) { throw 'NSIS extraction leftover was not detected' }
  Remove-Item -LiteralPath (Join-Path $tempRoot 'ns1234.tmp') -Recurse -Force
  New-Item -ItemType Directory -Path (Join-Path $tempRoot 'unusual-name') | Out-Null
  [IO.File]::WriteAllText((Join-Path $tempRoot 'unusual-name/prototype.exe'), 'synthetic')
  $failed = $false; try { Assert-Cleanup $tempBaseline @($tempRoot) } catch { $failed = $true }
  if (!$failed) { throw 'nonstandard extraction leftover was not detected' }
  Write-Output 'PASS: NSIS and nonstandard extraction leftovers rejected by production cleanup check.'

  # Simulate the reviewed post-install regression through the real process boundary.
  # The payload is outside the temporary scan and remains a legitimate installed file.
  Remove-Item -LiteralPath (Join-Path $tempRoot 'unusual-name') -Recurse -Force
  $savedTemp = $env:TEMP; $savedTmp = $env:TMP
  $env:TEMP = $tempRoot; $env:TMP = $tempRoot
  $env:SG1_FIXTURE_ROOT = $tempRoot
  $env:SG1_FIXTURE_PAYLOAD = Join-Path $fixture 'installed-payload'
  $simulator = Join-Path $fixture 'simulated-install.cjs'
  @'
const fs = require('fs'), path = require('path');
fs.mkdirSync(process.env.SG1_FIXTURE_PAYLOAD, {recursive:true});
fs.writeFileSync(path.join(process.env.SG1_FIXTURE_PAYLOAD, 'payload.txt'), 'synthetic payload');
if (process.env.SG1_FIXTURE_LEAVE === 'true') {
  const dir = path.join(process.env.SG1_FIXTURE_ROOT, 'ns-regression.tmp');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'prototype.exe'), 'synthetic extraction');
}
'@ | Set-Content -LiteralPath $simulator -Encoding UTF8
  try {
    if ([IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') -ine $tempRoot.TrimEnd('\')) { throw 'fixture temp root not isolated' }
    $workerBaseline = @(WorkerState)
    Assert-Equal @() $workerBaseline
    $node = (Get-Command node -ErrorAction Stop).Source
    $env:SG1_FIXTURE_LEAVE = 'true'
    $failed = $false
    try {
      Run-Checked $node @("`"$simulator`"") 0 'INSTALL_PROCESS'
      $installedSnapshot = @(WorkerState) # previously this could hide the leftover
      Record 'post-install-regression'
    } catch {
      if ($script:diagnostic -cne 'INSTALL_PROCESS_CLEANUP') { throw }
      $failed = $true
      $installedSnapshot = @(WorkerState) # demonstrate what the old baseline would have captured
    }
    if (!$failed -or $installedSnapshot.Count -eq 0) { throw 'post-install boundary did not reject extraction leftover' }
    Assert-Equal $installedSnapshot @(WorkerState)
    Remove-Item -LiteralPath (Join-Path $tempRoot 'ns-regression.tmp') -Recurse -Force
    Assert-Cleanup $workerBaseline # later cleanup alone would have passed
    if (Test-Path -LiteralPath (Join-Path $evidence 'post-install-regression.json')) { throw 'failed install emitted PASS evidence' }
    $env:SG1_FIXTURE_LEAVE = 'false'
    Run-Checked $node @("`"$simulator`"") 0 'INSTALL_PROCESS'
    if (!(Test-Path -LiteralPath (Join-Path $env:SG1_FIXTURE_PAYLOAD 'payload.txt'))) { throw 'legitimate payload missing' }
    Record 'post-install-clean'
    if ((Get-Content -Raw -LiteralPath (Join-Path $evidence 'post-install-clean.json')) -cne '{"passed":true}') { throw 'clean install did not produce evidence' }
    Write-Output 'PASS: post-install leftover fails before evidence even if removed later; clean installed payload passes.'
  } finally {
    $env:TEMP = $savedTemp; $env:TMP = $savedTmp
    Remove-Item Env:SG1_FIXTURE_ROOT,Env:SG1_FIXTURE_PAYLOAD,Env:SG1_FIXTURE_LEAVE -ErrorAction SilentlyContinue
  }

  # Leave an artifact for the failure-handler fixture below.
  New-Item -ItemType Directory -Path (Join-Path $tempRoot 'unusual-name') | Out-Null
  [IO.File]::WriteAllText((Join-Path $tempRoot 'unusual-name/prototype.exe'), 'synthetic')

  # Execute the actual top-level failure handler with the production cleanup
  # functions and an isolated temp root. The child must stay failed.
  $outerTry = @($ast.EndBlock.Statements | Where-Object { $_ -is [Management.Automation.Language.TryStatementAst] })[-1]
  $catchBody = $outerTry.CatchClauses[0].Body.Extent.Text
  $digestDef = @($ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Digest' }, $true))[0].Extent.Text
  $equalDef = @($ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-Equal' }, $true))[0].Extent.Text
  $workerDef = @($ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'WorkerState' }, $true))[0].Extent.Text.Replace('function WorkerState(', 'function RealWorkerState(')
  $cleanupDef = @($ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-Cleanup' }, $true))[0].Extent.Text
  $childScript = Join-Path $fixture 'failure-handler.ps1'
  @($digestDef, $equalDef, $workerDef, $cleanupDef,
    'function WorkerState { RealWorkerState @($env:SG1_FIXTURE_ROOT) }',
    'function Assert-Hosted { }', '$workerBaseline = @(); $phase = "fixture"',
    ('try { throw "synthetic failure" } catch ' + $catchBody)) | Set-Content -LiteralPath $childScript -Encoding UTF8
  $env:SG1_FIXTURE_ROOT = $tempRoot
  $ErrorActionPreference = 'Continue'
  $failureOutput = @(& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $childScript 2>&1)
  $failureExit = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  Remove-Item Env:SG1_FIXTURE_ROOT
  if ($failureExit -eq 0 -or !(($failureOutput | Out-String).Contains('SG1 cleanup validation failed'))) { throw 'failure cleanup handler did not reject leftover' }
  Write-Output 'PASS: production failure handler reruns cleanup and retains failure.'

  # The private fixture key is isolated from real uninstall entries, with both views
  # read through the actual hosted RegistryState implementation.
  $regPath = 'Software\SG1-Validation-Fixture-' + [guid]::NewGuid().ToString('N')
  $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryView]::Registry64)
  try {
    $root = $base.CreateSubKey($regPath)
    $root.Dispose()
    $beforeReg = @(RegistryState $regPath $false @([Microsoft.Win32.RegistryHive]::CurrentUser))
    $entry = $base.CreateSubKey($regPath + '\neutral')
    $entry.SetValue('Publisher', 'synthetic SG1 marker')
    $entry.Dispose()
    $afterReg = @(RegistryState $regPath $false @([Microsoft.Win32.RegistryHive]::CurrentUser))
    Expect-Mismatch $beforeReg $afterReg
    $entry = $base.OpenSubKey($regPath + '\neutral', $true)
    $entry.SetValue('Publisher', 'synthetic SG1 changed')
    $entry.Dispose()
    Expect-Mismatch $afterReg @(RegistryState $regPath $false @([Microsoft.Win32.RegistryHive]::CurrentUser))
    $base.DeleteSubKey($regPath + '\neutral')
    Assert-Equal $beforeReg @(RegistryState $regPath $false @([Microsoft.Win32.RegistryHive]::CurrentUser))
    $entry = $base.CreateSubKey($regPath + '\unrelated')
    $entry.SetValue('Publisher', $marker)
    $entry.Dispose()
    $privateOutput = @(RegistryState $regPath $false @([Microsoft.Win32.RegistryHive]::CurrentUser) *>&1 | Out-String)
    if (($privateOutput -join '').Contains($marker)) { throw 'registry secret leaked' }
    Assert-Equal $beforeReg @(RegistryState $regPath $false @([Microsoft.Win32.RegistryHive]::CurrentUser))
    Write-Output 'PASS: neutral Publisher marker addition, modification and removal detected; unrelated secret omitted.'
  } finally {
    $base.DeleteSubKeyTree($regPath, $false)
    $base.Dispose()
  }
  Record 'fixture'
  $record = Get-Content -Raw -LiteralPath (Join-Path $evidence 'fixture.json')
  if ($record -cne '{"passed":true}' -or $record.Contains($marker)) { throw 'evidence was not sanitized' }
  $node = (Get-Command node -ErrorAction Stop).Source
  $failed = $false
  try {
    $output = @(Run-Checked $node @('-e', '"console.log(''FAKE-SECRET-DO-NOT-EMIT-7342'');console.error(''FAKE-SECRET-DO-NOT-EMIT-7342'');process.exit(7)"') 0 'INSTALL_PROCESS')
  } catch {
    $failed = $true
    if (($_ | Out-String).Contains($marker)) { throw 'child error leaked' }
  }
  if (!$failed -or (($output | Out-String).Contains($marker))) { throw 'child failure or output was not contained' }
  Write-Output 'Synthetic fixtures passed: retained data, leftovers, custom path, registry, shortcuts, workers and sanitized evidence.'
} finally {
  if (Test-Path -LiteralPath $fixture) { Remove-Item -LiteralPath $fixture -Recurse -Force }
}
