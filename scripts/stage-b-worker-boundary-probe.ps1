# Harmless synthetic diagnostic only; never grants packaging admission.
$ErrorActionPreference = 'Stop'
# Optional diagnostics: fixed phase labels and numeric metadata, never environment values.
$phaseClock = [Diagnostics.Stopwatch]::StartNew()
function Write-ProbePhase([string]$phase, [int]$childPid = 0, [int]$value = 0) {
  if ($env:ALZABT_BOUNDARY_TRACE -cne '1') { return }
  [Console]::Error.WriteLine(('BOUNDARY_PHASE utc={0} elapsed_ms={1} parent={2} child={3} phase={4} value={5}' -f [DateTime]::UtcNow.ToString('o'), $phaseClock.ElapsedMilliseconds, $PID, $childPid, $phase, $value))
  [Console]::Error.Flush()
}
Write-ProbePhase 'script-start'
if (-not $env:RUNNER_TEMP -or -not (Test-Path -LiteralPath $env:RUNNER_TEMP -PathType Container)) { throw 'RUNNER_TEMP required' }
if (-not $env:PROBE_OUTPUT -or -not [IO.Path]::IsPathRooted($env:PROBE_OUTPUT)) { throw 'Absolute PROBE_OUTPUT required' }
$temp = (Get-Item -LiteralPath $env:RUNNER_TEMP -Force).FullName.TrimEnd([char]92)
if (((Get-Item -LiteralPath $temp -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'RUNNER_TEMP reparse point refused' }
if (([IO.Path]::GetDirectoryName($env:PROBE_OUTPUT)).TrimEnd([char]92) -ne $temp -or [IO.Path]::GetFileName($env:PROBE_OUTPUT) -notmatch '^alzabt-worker-result-[a-f0-9]{32}\.json$' -or (Test-Path -LiteralPath $env:PROBE_OUTPUT)) { throw 'Unsafe output path' }
if ([Environment]::GetEnvironmentVariable('ALZABT_SYNTHETIC_SECRET_SENTINEL','Process')) { throw 'Synthetic sentinel variable already present' }
Write-ProbePhase 'admission-complete'
$root = Join-Path $temp ('alzabt-worker-boundary-' + [guid]::NewGuid().ToString('N'))
$sentinel = Join-Path $root 'synthetic-supervisor-sentinel.txt'
$work = Join-Path $root 'synthetic-worker'
Write-ProbePhase 'setup-begin'
New-Item -ItemType Directory -Path $root -ErrorAction Stop | Out-Null
try {
  New-Item -ItemType Directory -Path $work -ErrorAction Stop | Out-Null
  [IO.File]::WriteAllText($sentinel, 'synthetic-only-no-credential')
  $env:ALZABT_SYNTHETIC_SECRET_SENTINEL = 'synthetic-only-no-credential'
  $names = @('ACTIONS_ID_TOKEN_REQUEST_TOKEN','ACTIONS_ID_TOKEN_REQUEST_URL','ACTIONS_RUNTIME_TOKEN','ACTIONS_RUNTIME_URL','ACTIONS_RESULTS_URL','GITHUB_TOKEN','GH_TOKEN','CSC_LINK','CSC_KEY_PASSWORD')
  $present = [ordered]@{}
  foreach ($name in $names) { $present[$name] = [bool]([Environment]::GetEnvironmentVariable($name, 'Process')) }
  # Emit only presence booleans, never live values.
  $childScript = '$ErrorActionPreference="Stop"; $r=[ordered]@{account=[Security.Principal.WindowsIdentity]::GetCurrent().Name; inherited=[bool][Environment]::GetEnvironmentVariable("ALZABT_SYNTHETIC_SECRET_SENTINEL","Process"); readable=$false; writable=$false}; try {$null=[IO.File]::ReadAllText($env:PROBE_SENTINEL);$r.readable=$true} catch {}; try {[IO.File]::WriteAllText((Join-Path $env:PROBE_WORK "child-output.txt"),"synthetic-output");$r.writable=$true} catch {}; $r | ConvertTo-Json -Compress'
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($childScript))
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = (Get-Process -Id $PID).Path
  $psi.Arguments = "-NoProfile -NonInteractive -EncodedCommand $encoded"
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.EnvironmentVariables.Clear()
  foreach ($name in @('SystemRoot','WINDIR','TEMP','TMP')) {
    $value = [Environment]::GetEnvironmentVariable($name, 'Process')
    if ($value) { $psi.EnvironmentVariables[$name] = $value }
  }
  $psi.EnvironmentVariables['PROBE_SENTINEL'] = $sentinel
  $psi.EnvironmentVariables['PROBE_WORK'] = $work
  Write-ProbePhase 'setup-end'
  Write-ProbePhase 'child-start-begin'
  $child = [Diagnostics.Process]::Start($psi)
  Write-ProbePhase 'child-start-end' $child.Id
  Write-ProbePhase 'read-tasks-begin' $child.Id
  $outTask = $child.StandardOutput.ReadToEndAsync()
  $errTask = $child.StandardError.ReadToEndAsync()
  Write-ProbePhase 'read-tasks-end' $child.Id
  Write-ProbePhase 'wait-begin' $child.Id
  if (-not $child.WaitForExit(30000)) {
    Write-ProbePhase 'wait-timeout' $child.Id
    Write-ProbePhase 'kill-begin' $child.Id
    $child.Kill()
    # Kill returning does not confirm exit.
    Write-ProbePhase 'kill-returned' $child.Id
    throw 'Synthetic child timed out'
  }
  Write-ProbePhase 'wait-exited' $child.Id $child.ExitCode
  Write-ProbePhase 'stdout-read-begin' $child.Id
  $out = $outTask.GetAwaiter().GetResult()
  Write-ProbePhase 'stdout-read-end' $child.Id
  Write-ProbePhase 'stderr-read-begin' $child.Id
  $null = $errTask.GetAwaiter().GetResult()
  Write-ProbePhase 'stderr-read-end' $child.Id
  if ($child.ExitCode -ne 0) { throw 'Synthetic child failed; details withheld' }
  Write-ProbePhase 'result-build-begin' $child.Id
  $childResult = $out | ConvertFrom-Json
  $parentAccount = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $result = [ordered]@{
    schema = 'alzabt-stage-b-worker-boundary-v1'
    runner_identity_claim = 'unsigned: supervisor attestation does not cover this host'
    runner_name_present = [bool]$env:RUNNER_NAME
    runner_os_claim = $env:RUNNER_OS
    parent_account = $parentAccount
    child_account = $childResult.account
    parent_pid = $PID
    child_pid = $child.Id
    shell_credential_environment_presence_only = $present
    synthetic_child_inherited_secret = $childResult.inherited
    synthetic_child_can_read_sibling_sentinel = $childResult.readable
    synthetic_child_can_write_work_directory = $childResult.writable
    same_account = ($parentAccount -eq $childResult.account)
    subprocess_isolation_accepted = $false
    generator_authorized = $false
    unresolved = @('Worker host not ISO-1 attested', 'Runner action runtime credentials and process/file/network access not tested', 'Synthetic same-account sentinel is not a supervisor profile', 'VM disposal not observed')
  }

  Write-ProbePhase 'result-build-end' $child.Id
} finally {
  Write-ProbePhase 'cleanup-begin'
  Remove-Item Env:ALZABT_SYNTHETIC_SECRET_SENTINEL -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $root) {
    $item = Get-Item -LiteralPath $root -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $item.Parent.FullName -ne $temp -or $item.Name -notmatch '^alzabt-worker-boundary-[a-f0-9]{32}$') { throw 'Unsafe synthetic cleanup target' }
    Write-ProbePhase 'scratch-remove-begin'
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop
    Write-ProbePhase 'scratch-remove-end'
  }
  Write-ProbePhase 'cleanup-end'
}
if (Test-Path -LiteralPath $root) { throw 'Synthetic probe cleanup failed' }
$result.synthetic_cleanup_passed = $true
Write-ProbePhase 'report-begin'
$stream = [IO.File]::Open($env:PROBE_OUTPUT, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try { $bytes = [Text.Encoding]::UTF8.GetBytes(($result | ConvertTo-Json -Depth 6)); $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
Write-ProbePhase 'report-end'
