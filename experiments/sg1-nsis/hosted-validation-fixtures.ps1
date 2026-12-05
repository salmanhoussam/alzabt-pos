# Local, synthetic-only checks of the comparison and evidence helpers. No installer or registry access.
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'hosted-validation.ps1'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($source, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'harness syntax error' }
foreach ($name in @('Digest','RegistryFingerprint','Assert-Equal','Assert-Absent','Tree','RegistryState','WorkerState','Assert-Cleanup','Record','Run-Checked')) {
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
    $output = @(Run-Checked $node @('-e', '"console.log(''FAKE-SECRET-DO-NOT-EMIT-7342'');console.error(''FAKE-SECRET-DO-NOT-EMIT-7342'');process.exit(7)"') 0)
  } catch {
    $failed = $true
    if (($_ | Out-String).Contains($marker)) { throw 'child error leaked' }
  }
  if (!$failed -or (($output | Out-String).Contains($marker))) { throw 'child failure or output was not contained' }
  Write-Output 'Synthetic fixtures passed: retained data, leftovers, custom path, registry, shortcuts, workers and sanitized evidence.'
} finally {
  if (Test-Path -LiteralPath $fixture) { Remove-Item -LiteralPath $fixture -Recurse -Force }
}
