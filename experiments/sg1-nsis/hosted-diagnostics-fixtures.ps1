# Synthetic fault injection only: no installer, registry, or POS process is run.
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'hosted-validation.ps1'
$text = Get-Content -Raw -LiteralPath $source
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseInput($text, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'harness parse failed' }
$header = $text.Substring(0, $text.IndexOf('function Set-Diagnostic'))
Invoke-Expression $header
foreach ($name in @('Set-Diagnostic','Write-PrincipalCategories','Run-Checked')) {
  $fn = @($ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true))
  if ($fn.Count -ne 1) { throw 'production function missing' }
  Invoke-Expression $fn[0].Extent.Text
}
$secret = 'FAKE-SECRET-DO-NOT-EMIT-7342'
$invalidRejected=$false
try { Set-Diagnostic $secret } catch { $invalidRejected=$true; if ($_.Exception.Message.Contains($secret)) { throw 'invalid identifier leaked' } }
if (!$invalidRejected -or $script:diagnostic -cne 'INTERNAL_DIAGNOSTIC') { throw 'invalid identifier was not rejected' }
$priorOut=[Console]::Out; $principalSink=New-Object IO.StringWriter
try { [Console]::SetOut($principalSink); Write-PrincipalCategories } finally { [Console]::SetOut($priorOut) }
if ($principalSink.ToString().Trim() -cnotmatch '^SG1 harness principal: AUTH=(SUPPORTED|UNSUPPORTED|UNKNOWN) INTERACTIVE_SID=(PRESENT|ABSENT|UNKNOWN) ELEVATION=(ELEVATED|NOT_ELEVATED|UNKNOWN) PROFILE_OWNER=(MATCH|MISMATCH|UNKNOWN) KNOWN_FOLDERS=(MATCH|MISMATCH|UNKNOWN)$') { throw 'principal category output invalid' }
function Assert-Hosted { if ($script:mode -eq 'HOST') { throw $secret } }
function Assert-Cleanup($baseline) { $script:cleanupCalls++; if ($script:cleanupFails) { throw $secret } }
function Start-CheckedProcess($start) {
  if ($script:mode -eq 'LAUNCH') { throw $secret }
  $reader = [pscustomobject]@{}
  $reader | Add-Member ScriptMethod ReadToEndAsync { [Threading.Tasks.Task]::FromResult('FAKE-SECRET-DO-NOT-EMIT-7342') }
  $p = [pscustomobject]@{ StandardOutput=$reader; StandardError=$reader; ExitCode=$script:exitCode }
  $p | Add-Member ScriptMethod WaitForExit {
    [Console]::Out.WriteLine('FIXTURE_WAIT_ENTERED')
    if ($script:mode -eq 'TIMEOUT') { throw [TimeoutException]::new('FAKE-SECRET-DO-NOT-EMIT-7342') }
    if ($script:mode -eq 'WAIT') { throw 'FAKE-SECRET-DO-NOT-EMIT-7342' }
  }
  $p | Add-Member ScriptMethod Dispose { if ($script:mode -eq 'DISPOSE') { throw 'FAKE-SECRET-DO-NOT-EMIT-7342' } }
  return $p
}
$workerBaseline = @()
$unitCount = 0
foreach ($operation in @('CUSTOM_PROCESS','PROFILE_PROCESS','INSTALL_PROCESS','REINSTALL_PROCESS','DELETE_PROCESS','UNEXPECTED_PROCESS','UNINSTALL_PROCESS')) {
  foreach ($case in @(
    @{ mode='HOST'; expected=0; exit=0; id='HOST'; cleanup=0 },
    @{ mode='LAUNCH'; expected=0; exit=0; id='LAUNCH'; cleanup=0 },
    @{ mode='WAIT'; expected=0; exit=0; id='WAIT'; cleanup=1 },
    @{ mode='TIMEOUT'; expected=0; exit=0; id='TIMEOUT'; cleanup=1 },
    @{ mode='EXIT'; expected=0; exit=0; id='EXIT_EXPECTED_0'; cleanup=1; success=$true },
    @{ mode='EXIT'; expected=2; exit=2; id='EXIT_EXPECTED_2'; cleanup=1; success=$true },
    @{ mode='EXIT'; expected=2; exit=0; id='EXIT_0'; cleanup=1 },
    @{ mode='EXIT'; expected=0; exit=2; id='EXIT_2'; cleanup=1 },
    @{ mode='EXIT'; expected=0; exit=73; id='EXIT_OTHER'; cleanup=1 },
    @{ mode='DISPOSE'; expected=0; exit=0; id='DISPOSE'; cleanup=1 },
    @{ mode='EXIT'; expected=0; exit=0; id='CLEANUP'; cleanup=1; cleanupFail=$true },
    @{ mode='EXIT'; expected=0; exit=2; id='EXIT_2'; cleanup=1; cleanupFail=$true }
  )) {
    $script:mode=$case.mode; $script:exitCode=$case.exit; $script:cleanupCalls=0; $script:cleanupFails=($case.cleanupFail -eq $true)
    $previousError=[Console]::Error; $errorSink=New-Object IO.StringWriter; [Console]::SetError($errorSink)
    $previousOut=[Console]::Out; $progressSink=New-Object IO.StringWriter; [Console]::SetOut($progressSink)
    $failed=$false; $caught=''; $output=''
    try { try { $output = @(Run-Checked 'synthetic' @() $case.expected $operation 6>&1) | Out-String } catch { $failed=$true; $caught=$_.Exception.Message } }
    finally { [Console]::SetError($previousError); [Console]::SetOut($previousOut) }
    if ($failed -eq ($case.success -eq $true)) { throw 'unexpected process fixture outcome' }
    if ($script:diagnostic -cne "${operation}_$($case.id)") { throw "wrong process diagnostic: $($case.mode), expected ${operation}_$($case.id), got $script:diagnostic" }
    if ($script:cleanupCalls -ne $case.cleanup) { throw 'wrong cleanup count' }
    if ($script:cleanupFails -and !$errorSink.ToString().Contains("${operation}_CLEANUP")) { throw 'missing separate cleanup diagnostic' }
    $progress=$progressSink.ToString()
    if ($case.cleanup -eq 1) {
      $marker="SG1 progress: ${operation}_WAIT"
      if ($progress.IndexOf($marker) -lt 0 -or $progress.IndexOf('FIXTURE_WAIT_ENTERED') -le $progress.IndexOf($marker)) { throw 'wait progress marker missing or late' }
    } elseif ($progress.Contains('SG1 progress:')) { throw 'wait progress emitted before launch' }
    if (($output + $errorSink.ToString() + $progress).Contains($secret)) { throw 'secret escaped process diagnostic' }
    # HOST and LAUNCH exceptions are sanitized by the production top-level catch.
    if ($case.mode -notin @('HOST','LAUNCH') -and $caught.Contains($secret)) { throw 'secret escaped process wrapper' }
    $unitCount++
  }
}
# Execute the actual top-level control flow with only filesystem/process/host
# dependencies replaced by synthetic mocks. Inject at every static boundary.
$mainStart = $text.IndexOf("try {`n  Set-Diagnostic 'ADMISSION'")
if ($mainStart -lt 0) { $mainStart = $text.IndexOf("try {`r`n  Set-Diagnostic 'ADMISSION'") }
if ($mainStart -lt 0) { throw 'main harness not found' }
$main = $text.Substring($mainStart)
$ids = @([regex]::Matches($main, "Set-Diagnostic '([A-Z0-9_]+)'") | ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique)
$mocked = $text.Replace('function Set-Diagnostic(', 'function Real-Set-Diagnostic(')
$mocked = $mocked.Replace("[Environment]::GetFolderPath('LocalApplicationData')", '$env:SG1_FIXTURE_LOCAL')
$mocked = $mocked.Replace("[Environment]::GetFolderPath('ApplicationData')", '$env:SG1_FIXTURE_ROAMING')
$mocked = $mocked.Replace("`$custom = 'C:\SG1-CUSTOM-DESTINATION-REFUSE'", '$custom = $env:SG1_FIXTURE_CUSTOM')
$overrides = @'
function Set-Diagnostic([string]$id) {
  Real-Set-Diagnostic $id
  if ($env:SG1_FIXTURE_INJECT -ceq $id) { throw 'FAKE-SECRET-DO-NOT-EMIT-7342' }
}
function Assert-Hosted { }
function Write-PrincipalCategories { }
function WorkerState { return @() }
function Assert-Cleanup($baseline) { }
function Capture { return @{ target=@(); data=@(); conflict=@(); registry=@(); shortcuts=@(); workers=@() } }
function Start-CheckedProcess($start) {
  if ($script:diagnostic -eq 'INSTALL_PROCESS_LAUNCH') {
    New-Item -ItemType Directory -Path $target | Out-Null
    [IO.File]::WriteAllText((Join-Path $target 'payload.txt'), 'synthetic')
    [IO.File]::WriteAllText((Join-Path $target 'Uninstall.exe'), 'synthetic')
  }
  if ($script:diagnostic -eq 'UNINSTALL_PROCESS_LAUNCH') {
    Remove-Item -LiteralPath (Join-Path $target 'payload.txt'),(Join-Path $target 'Uninstall.exe')
    Remove-Item -LiteralPath $target
  }
  $code = if ($script:diagnostic -in @('INSTALL_PROCESS_LAUNCH','UNINSTALL_PROCESS_LAUNCH')) { 0 } else { 2 }
  $reader = [pscustomobject]@{}
  $reader | Add-Member ScriptMethod ReadToEndAsync { [Threading.Tasks.Task]::FromResult('FAKE-SECRET-DO-NOT-EMIT-7342') }
  $p = [pscustomobject]@{ StandardOutput=$reader; StandardError=$reader; ExitCode=$code }
  $p | Add-Member ScriptMethod WaitForExit { if ($env:SG1_FIXTURE_HANG -eq 'true') { [Threading.Thread]::Sleep(30000) } }
  $p | Add-Member ScriptMethod Dispose { }
  return $p
}
'@
$marker = "try {`n  Set-Diagnostic 'ADMISSION'"
if (!$mocked.Contains($marker)) { $marker = "try {`r`n  Set-Diagnostic 'ADMISSION'" }
$mocked = $mocked.Replace($marker, ($overrides + "`r`n" + $marker))
$root = Join-Path ([IO.Path]::GetTempPath()) ('sg1-diagnostic-fixtures-' + [guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Path $root | Out-Null
  $child = Join-Path $root 'mocked-harness.ps1'
  [IO.File]::WriteAllText($child, $mocked)
  $flowCount=0
  foreach ($id in @($ids) + @('')) {
    $caseRoot=Join-Path $root ('case-' + $flowCount)
    foreach ($p in @('local','roaming','runner','release')) { New-Item -ItemType Directory -Path (Join-Path $caseRoot $p) -Force | Out-Null }
    [IO.File]::WriteAllText((Join-Path $caseRoot 'release/sg1-prototype-setup.exe'), 'fixture')
    [IO.File]::WriteAllText((Join-Path $caseRoot 'release/Uninstall.exe'), 'fixture')
    $start=New-Object Diagnostics.ProcessStartInfo
    $start.FileName=(Get-Command powershell.exe -ErrorAction Stop).Source
    $start.Arguments="-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$child`""
    $start.WorkingDirectory=$caseRoot; $start.UseShellExecute=$false; $start.CreateNoWindow=$true
    $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
    $start.EnvironmentVariables['SG1_FIXTURE_LOCAL']=Join-Path $caseRoot 'local'
    $start.EnvironmentVariables['SG1_FIXTURE_ROAMING']=Join-Path $caseRoot 'roaming'
    $start.EnvironmentVariables['SG1_FIXTURE_CUSTOM']=Join-Path $caseRoot 'custom'
    $start.EnvironmentVariables['SG1_FIXTURE_INJECT']=$id
    $start.EnvironmentVariables['RUNNER_TEMP']=Join-Path $caseRoot 'runner'
    $start.EnvironmentVariables['GITHUB_OUTPUT']=Join-Path $caseRoot 'output.txt'
    $p=[Diagnostics.Process]::Start($start)
    try { $out=$p.StandardOutput.ReadToEndAsync(); $err=$p.StandardError.ReadToEndAsync(); $p.WaitForExit(); $combined=$out.Result+$err.Result; $code=$p.ExitCode } finally { $p.Dispose() }
    if ($id) {
      if ($code -eq 0 -or !$combined.Contains("SG1 synthetic validation failed: $id")) { throw "boundary fixture failed: $id" }
    } else {
      if ($code -ne 0) { throw 'success flow failed' }
      $records=@(Get-ChildItem -LiteralPath (Join-Path $caseRoot 'runner/sg1-prototype-evidence') -File)
      if ($records.Count -ne 5) { throw 'success evidence count differs' }
    }
    if ($combined.Contains($secret)) { throw 'secret escaped boundary diagnostic' }
    $evidenceDir=Join-Path $caseRoot 'runner/sg1-prototype-evidence'
    if (Test-Path -LiteralPath $evidenceDir) { foreach ($record in @(Get-ChildItem -LiteralPath $evidenceDir -File)) { if ((Get-Content -Raw -LiteralPath $record.FullName) -cne '{"passed":true}') { throw 'unsafe evidence' } } }
    $flowCount++
  }
  # Simulate an external job termination while the first mocked process wait is
  # blocked. Only this fixture's own child is stopped; no installer is launched.
  $caseRoot=Join-Path $root 'external-termination'
  foreach ($p in @('local','roaming','runner','release')) { New-Item -ItemType Directory -Path (Join-Path $caseRoot $p) -Force | Out-Null }
  [IO.File]::WriteAllText((Join-Path $caseRoot 'release/sg1-prototype-setup.exe'), 'fixture')
  [IO.File]::WriteAllText((Join-Path $caseRoot 'release/Uninstall.exe'), 'fixture')
  $start=New-Object Diagnostics.ProcessStartInfo
  $start.FileName=(Get-Command powershell.exe -ErrorAction Stop).Source
  $start.Arguments="-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$child`""
  $start.WorkingDirectory=$caseRoot; $start.UseShellExecute=$false; $start.CreateNoWindow=$true
  $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
  $start.EnvironmentVariables['SG1_FIXTURE_LOCAL']=Join-Path $caseRoot 'local'
  $start.EnvironmentVariables['SG1_FIXTURE_ROAMING']=Join-Path $caseRoot 'roaming'
  $start.EnvironmentVariables['SG1_FIXTURE_CUSTOM']=Join-Path $caseRoot 'custom'
  $start.EnvironmentVariables['SG1_FIXTURE_INJECT']=''
  $start.EnvironmentVariables['SG1_FIXTURE_HANG']='true'
  $start.EnvironmentVariables['RUNNER_TEMP']=Join-Path $caseRoot 'runner'
  $start.EnvironmentVariables['GITHUB_OUTPUT']=Join-Path $caseRoot 'output.txt'
  $p=[Diagnostics.Process]::Start($start); $seen=''
  try {
    $read=$p.StandardOutput.ReadLineAsync()
    if (!$read.Wait(15000)) { throw 'wait progress was not observable before termination' }
    $seen=$read.Result
    if ($seen -cne 'SG1 progress: CUSTOM_PROCESS_WAIT' -or $seen.Contains($secret)) { throw 'external termination progress was invalid' }
  } finally {
    if (!$p.HasExited) { $p.Kill(); $p.WaitForExit() }
    $p.Dispose()
  }
  $evidenceDir=Join-Path $caseRoot 'runner/sg1-prototype-evidence'
  if ((Test-Path -LiteralPath $evidenceDir) -and @(Get-ChildItem -LiteralPath $evidenceDir -File).Count -ne 0) { throw 'external termination emitted PASS evidence' }
  "PASS: $unitCount process cases, $flowCount boundary/success flows and 1 external-termination progress check; no fake secret emitted."
} finally {
  $resolved=[IO.Path]::GetFullPath($root)
  $temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath())
  if (!$resolved.StartsWith($temp, [StringComparison]::OrdinalIgnoreCase)) { throw 'fixture cleanup boundary invalid' }
  if (Test-Path -LiteralPath $resolved) { Remove-Item -LiteralPath $resolved -Recurse -Force }
}
