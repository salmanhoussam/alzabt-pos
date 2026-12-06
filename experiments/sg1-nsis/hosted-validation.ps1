# Synthetic hosted validation only. No raw snapshots or child output are written to evidence.
$ErrorActionPreference = 'Stop'
$phase = 'admission'
$script:diagnostic = 'ADMISSION'
$script:allowedDiagnostics = @(
  'ADMISSION','INITIAL_PATHS','INITIAL_EVIDENCE','INITIAL_WORKERS','INITIAL_OUTPUT',
  'CUSTOM_SNAPSHOT','CUSTOM_REGISTRY','CUSTOM_DESTINATION','CUSTOM_STATE','CUSTOM_RECORD',
  'PROFILE_HOST','PROFILE_FIXTURE','PROFILE_SNAPSHOT','PROFILE_STATE','PROFILE_CONTENT','PROFILE_REMOVE','PROFILE_RECORD',
  'INSTALL_PAYLOAD','INSTALL_FIXTURE_HOST','INSTALL_FIXTURE_DIRECTORY','INSTALL_FIXTURE_LEDGER','INSTALL_FIXTURE_BACKUP',
  'INSTALL_SNAPSHOT','REINSTALL_STATE','DELETE_STATE','INSTALL_RECORD',
  'UNEXPECTED_HOST','UNEXPECTED_FIXTURE','UNEXPECTED_SNAPSHOT','UNEXPECTED_STATE','UNEXPECTED_CONTENT','UNEXPECTED_REMOVE','UNEXPECTED_RECORD',
  'FINAL_SNAPSHOT','FINAL_TARGET','FINAL_CONFLICT','FINAL_CUSTOM','FINAL_REGISTRY','FINAL_SHORTCUTS','FINAL_CLEANUP','FINAL_DATA','FINAL_RECORD',
  'INTERNAL_DIAGNOSTIC'
)
foreach ($name in @('CUSTOM_PROCESS','PROFILE_PROCESS','INSTALL_PROCESS','REINSTALL_PROCESS','DELETE_PROCESS','UNEXPECTED_PROCESS','UNINSTALL_PROCESS')) {
  foreach ($suffix in @('HOST','LAUNCH','WAIT','TIMEOUT','EXIT_EXPECTED_0','EXIT_EXPECTED_2','EXIT_0','EXIT_2','EXIT_OTHER','DISPOSE','CLEANUP')) {
    $script:allowedDiagnostics += "${name}_${suffix}"
  }
}
function Set-Diagnostic([string]$id) {
  if ($id -cnotin $script:allowedDiagnostics) { $script:diagnostic = 'INTERNAL_DIAGNOSTIC'; throw 'invalid diagnostic' }
  $script:diagnostic = $id
}
# Read-only categories for the harness process. Child-token equivalence is not assumed.
# Observation failures are reported as UNKNOWN and never change admission or execution.
function Write-PrincipalCategories {
  $auth = 'UNKNOWN'; $interactive = 'UNKNOWN'; $elevation = 'UNKNOWN'; $owner = 'UNKNOWN'; $knownFolders = 'UNKNOWN'
  try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try {
      if ($null -ne $identity.User) {
        $auth = if ($identity.IsAuthenticated -and !$identity.IsAnonymous -and !$identity.User.IsWellKnown([Security.Principal.WellKnownSidType]::LocalSystemSid)) { 'SUPPORTED' } else { 'UNSUPPORTED' }
        $sid = New-Object Security.Principal.SecurityIdentifier([Security.Principal.WellKnownSidType]::InteractiveSid, $null)
        $interactive = if ($identity.Groups.Contains($sid)) { 'PRESENT' } else { 'ABSENT' }
        try {
          if ($null -eq ('Sg1TokenCategory' -as [type])) {
            Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Sg1TokenCategory {
  [DllImport("advapi32.dll", SetLastError=true)]
  private static extern bool GetTokenInformation(IntPtr token, int cls, out int value, int len, out int used);
  public static int Elevation(IntPtr token) { int value, used; return GetTokenInformation(token, 20, out value, 4, out used) ? value : -1; }
}
'@ -ErrorAction Stop -WarningAction SilentlyContinue | Out-Null
          }
          $value = [Sg1TokenCategory]::Elevation($identity.Token)
          if ($value -eq 0) { $elevation = 'NOT_ELEVATED' } elseif ($value -eq 1) { $elevation = 'ELEVATED' }
        } catch { }
        try {
          $profile = [Environment]::GetFolderPath('UserProfile')
          $local = [Environment]::GetFolderPath('LocalApplicationData')
          $roaming = [Environment]::GetFolderPath('ApplicationData')
          if (!$profile -or !$local -or !$roaming) { throw 'known folders unavailable' }
          $profile = [IO.Path]::GetFullPath($profile).TrimEnd('\')
          $local = [IO.Path]::GetFullPath($local).TrimEnd('\')
          $roaming = [IO.Path]::GetFullPath($roaming).TrimEnd('\')
          $knownFolders = if ($local -ieq (Join-Path $profile 'AppData\Local') -and $roaming -ieq (Join-Path $profile 'AppData\Roaming')) { 'MATCH' } else { 'MISMATCH' }
          $profileOwner = (Get-Acl -LiteralPath $profile -ErrorAction Stop).GetOwner([Security.Principal.SecurityIdentifier])
          $owner = if ($profileOwner.Equals($identity.User)) { 'MATCH' } else { 'MISMATCH' }
        } catch { }
      }
    } finally { $identity.Dispose() }
  } catch { }
  try { [Console]::Out.WriteLine("SG1 harness principal: AUTH=$auth INTERACTIVE_SID=$interactive ELEVATION=$elevation PROFILE_OWNER=$owner KNOWN_FOLDERS=$knownFolders") } catch { }
}
function Assert-Hosted {
  & node e2e/ci-host-guard.mjs 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'host admission failed' }
}
function Digest([string]$value) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($value))).Replace('-', '') }
  finally { $sha.Dispose() }
}
# Only SG1-related registry records participate; the caller never writes their contents or digests.
function RegistryFingerprint([string]$location, [string]$name, [string[]]$fields) {
  $material = @($location, $name) + @($fields)
  if (($material -join "`n") -notmatch '(?i)alzabt|sg1') { return }
  Digest (ConvertTo-Json -InputObject $material -Compress -Depth 5)
}
function Assert-Equal([object]$a, [object]$b) {
  if ((ConvertTo-Json -InputObject $a -Depth 12 -Compress) -cne (ConvertTo-Json -InputObject $b -Depth 12 -Compress)) { throw 'state mismatch' }
}
function Assert-Absent([string]$path) {
  try { $null = Get-Item -LiteralPath $path -Force -ErrorAction Stop; throw 'unexpected path exists' }
  catch [System.Management.Automation.ItemNotFoundException] { }
}
function Tree([string]$root) {
  if (!(Test-Path -LiteralPath $root)) { return @() }
  $items = @(Get-Item -LiteralPath $root -Force) + @(Get-ChildItem -LiteralPath $root -Force -Recurse | Sort-Object FullName)
  $result = @()
  foreach ($item in $items) {
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'reparse point in synthetic tree' }
    $relative = $item.FullName.Substring($root.Length)
    $hash = if ($item.PSIsContainer) { '' } else { (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash }
    $result += Digest (ConvertTo-Json -InputObject @($relative, [string]$item.Attributes, $hash) -Compress)
  }
  return @($result)
}
# All values, names and types of each uninstall entry are inspected privately.
function RegistryState([string]$uninstallPath = 'Software\Microsoft\Windows\CurrentVersion\Uninstall', [bool]$includeRun = $true, [object[]]$hives = @([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryHive]::LocalMachine)) {
  $result = @()
  foreach ($hive in $hives) {
    foreach ($view in @([Microsoft.Win32.RegistryView]::Registry32, [Microsoft.Win32.RegistryView]::Registry64)) {
      $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
      try {
        $uninstall = $base.OpenSubKey($uninstallPath)
        if ($null -ne $uninstall) {
          try { foreach ($name in ($uninstall.GetSubKeyNames() | Sort-Object)) {
            $entry = $uninstall.OpenSubKey($name)
            if ($null -eq $entry) { throw 'registry entry unavailable' }
            try {
              $fields = @()
              foreach ($valueName in ($entry.GetValueNames() | Sort-Object)) {
                $kind = $entry.GetValueKind($valueName)
                $value = $entry.GetValue($valueName, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                if ($null -eq $value) { throw 'registry value unavailable' }
                # JSON preserves arrays and numeric types; base64 preserves binary bytes.
                if ($value -is [byte[]]) {
                  $fields += [Text.Encoding]::UTF8.GetString($value)
                  $fields += [Text.Encoding]::Unicode.GetString($value)
                  $value = [Convert]::ToBase64String($value)
                }
                $fields += (ConvertTo-Json -InputObject @($valueName, [string]$kind, $value) -Compress -Depth 8)
              }
              $result += @(RegistryFingerprint "$hive/$view/uninstall" $name $fields)
            } finally { $entry.Dispose() }
          } } finally { $uninstall.Dispose() }
        }
        if ($includeRun) { foreach ($key in @('Run','RunOnce')) {
          $run = $base.OpenSubKey("Software\Microsoft\Windows\CurrentVersion\$key")
          if ($null -ne $run) { try { foreach ($name in ($run.GetValueNames() | Sort-Object)) {
            $value = $run.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if ($null -eq $value) { throw 'registry value unavailable' }
            if ($value -is [byte[]]) { $value = [Convert]::ToBase64String($value) }
            $result += @(RegistryFingerprint "$hive/$view/$key" $name @((ConvertTo-Json -InputObject @([string]$run.GetValueKind($name),$value) -Compress -Depth 8)))
          } } finally { $run.Dispose() } }
        } }
      } finally { $base.Dispose() }
    }
  }
  return @($result | Sort-Object)
}
function ShortcutState {
  $result = @()
  foreach ($folder in @('DesktopDirectory','Programs','Startup','CommonDesktopDirectory','CommonPrograms','CommonStartup')) {
    $dir = [Environment]::GetFolderPath($folder)
    if (Test-Path -LiteralPath $dir) {
      foreach ($item in @(Get-ChildItem -LiteralPath $dir -Force | Where-Object { $_.Name -match '(?i)alzabt|sg1' })) {
        if ($item.PSIsContainer -or (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw 'unexpected shortcut object' }
        $result += Digest (ConvertTo-Json -InputObject @($folder, $item.Name, [string]$item.Attributes, (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash) -Compress)
      }
    }
  }
  return @($result | Sort-Object)
}
# NSIS uses the process temporary directory. Scan its immediate child directories,
# regardless of their names, for the prototype executable, plus worker names.
# Do not follow reparse points or silently ignore access failures.
function WorkerState([string[]]$roots = @([IO.Path]::GetTempPath(), $env:TEMP, $env:TMP)) {
  $result = @()
  $roots = @($roots | Where-Object { ![string]::IsNullOrWhiteSpace($_) } | ForEach-Object { [IO.Path]::GetFullPath($_).TrimEnd('\') } | Sort-Object -Unique)
  if ($roots.Count -eq 0) { throw 'temporary boundary unavailable' }
  foreach ($root in $roots) {
    $directory = Get-Item -LiteralPath $root -Force -ErrorAction Stop
    if (!$directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'temporary boundary ambiguous' }
    foreach ($item in @(Get-ChildItem -LiteralPath $root -Force -ErrorAction Stop)) {
      if ($item.Name -like 'sg1-prototype-*') { $result += Digest "$root/$($item.Name)" }
      if (!$item.PSIsContainer) { continue }
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'temporary boundary ambiguous' }
      # Enumerate rather than Test-Path: permission failures must not look absent.
      foreach ($child in @(Get-ChildItem -LiteralPath $item.FullName -Force -ErrorAction Stop)) {
        if ($child.Name -ieq 'prototype.exe') {
          if ($child.PSIsContainer -or ($child.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'temporary artifact ambiguous' }
          $result += Digest (ConvertTo-Json -InputObject @($root,$item.Name,$child.Name,[string]$child.Attributes,(Get-FileHash -LiteralPath $child.FullName -Algorithm SHA256 -ErrorAction Stop).Hash) -Compress)
        }
      }
    }
  }
  return @($result | Sort-Object)
}
function Assert-Cleanup($baseline, [string[]]$roots = @([IO.Path]::GetTempPath(), $env:TEMP, $env:TMP)) {
  Assert-Equal $baseline @(WorkerState $roots)
}
function Capture {
  Assert-Hosted
  return @{ target=@(Tree $target); data=@(Tree $data); conflict=@(Tree $conflict); registry=@(RegistryState); shortcuts=@(ShortcutState); workers=@(WorkerState) }
}
function Record([string]$name) {
  # Names are fixed by this script, not derived from the machine or child output.
  [IO.File]::WriteAllText((Join-Path $evidence "$name.json"), '{"passed":true}')
}
function Start-CheckedProcess($start) { [Diagnostics.Process]::Start($start) }
function Run-Checked([string]$exe, [string[]]$arguments, [int]$expected, [string]$operation) {
  Set-Diagnostic "${operation}_HOST"
  Assert-Hosted
  Set-Diagnostic "${operation}_LAUNCH"
  $start = New-Object Diagnostics.ProcessStartInfo
  $start.FileName = $exe
  $start.Arguments = $arguments -join ' ' # fixed literals only; no shell is used
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $proc = Start-CheckedProcess $start
  if ($null -eq $proc) { throw 'synthetic process unavailable' }
  $primary = $null
  $cleanupFailed = $false
  try {
    Set-Diagnostic "${operation}_WAIT"
    try {
      $out = $proc.StandardOutput.ReadToEndAsync(); $err = $proc.StandardError.ReadToEndAsync()
      # Progress is not a scenario PASS; flush before the potentially unbounded wait.
      try { [Console]::Out.WriteLine("SG1 progress: $script:diagnostic"); [Console]::Out.Flush() } catch { }
      $proc.WaitForExit(); $null = $out.GetAwaiter().GetResult(); $null = $err.GetAwaiter().GetResult()
    }
    catch {
      $errorType = $_.Exception
      while ($null -ne $errorType) {
        if ($errorType -is [TimeoutException]) { Set-Diagnostic "${operation}_TIMEOUT"; break }
        $errorType = $errorType.InnerException
      }
      throw
    }
    if ($proc.ExitCode -ne $expected) {
      $category = if ($proc.ExitCode -eq 0) { 'EXIT_0' } elseif ($proc.ExitCode -eq 2) { 'EXIT_2' } else { 'EXIT_OTHER' }
      Set-Diagnostic "${operation}_${category}"
      throw 'unexpected synthetic process exit code'
    }
    $category = if ($expected -eq 0) { 'EXIT_EXPECTED_0' } else { 'EXIT_EXPECTED_2' }
    Set-Diagnostic "${operation}_${category}"
    Write-Host "SG1 process: $script:diagnostic"
  } catch {
    $primary = $script:diagnostic
  } finally {
    try { $proc.Dispose() } catch {
      if ($null -eq $primary) { $primary = "${operation}_DISPOSE" }
      else { [Console]::Error.WriteLine("SG1 process cleanup: ${operation}_DISPOSE") }
    }
    # Check the original temporary boundary before any caller can snapshot or record a scenario.
    try { Assert-Cleanup $workerBaseline } catch { $cleanupFailed = $true }
  }
  if ($cleanupFailed) { [Console]::Error.WriteLine("SG1 cleanup: ${operation}_CLEANUP") }
  if ($null -ne $primary) { Set-Diagnostic $primary; throw 'synthetic process failed' }
  if ($cleanupFailed) { Set-Diagnostic "${operation}_CLEANUP"; throw 'synthetic cleanup failed' }
}
try {
  Set-Diagnostic 'ADMISSION'
  Assert-Hosted
  Write-PrincipalCategories
  Set-Diagnostic 'INITIAL_PATHS'
  $target = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Alzabt-SG1-Architecture-Prototype'
  $data = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Alzabt-SG1-Architecture-Prototype-Data'
  $backup = Join-Path $data 'backups'
  $conflict = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Alzabt POS'
  $custom = 'C:\SG1-CUSTOM-DESTINATION-REFUSE'
  $setup = (Resolve-Path 'release/sg1-prototype-setup.exe').Path
  $externalUninstall = (Resolve-Path 'release/Uninstall.exe').Path
  $evidence = Join-Path $env:RUNNER_TEMP 'sg1-prototype-evidence'
  foreach ($path in @($target,$data,$conflict,$custom,$evidence)) { Assert-Absent $path }
  Set-Diagnostic 'INITIAL_EVIDENCE'
  New-Item -ItemType Directory -Path $evidence -ErrorAction Stop | Out-Null
  Set-Diagnostic 'INITIAL_WORKERS'
  Set-Variable -Name workerBaseline -Option ReadOnly -Value @(WorkerState)
  Set-Diagnostic 'INITIAL_OUTPUT'
  'synthetic_started=true' >> $env:GITHUB_OUTPUT
  $phase = 'custom-refusal'
  Set-Diagnostic 'CUSTOM_SNAPSHOT'
  $before = Capture
  # Require a clean relevant baseline, then compare every privately inventoried value.
  Set-Diagnostic 'CUSTOM_REGISTRY'
  if (@($before.registry).Count -ne 0) { throw 'relevant registry baseline not clean' }
  Set-Diagnostic 'CUSTOM_PROCESS_LAUNCH'
  Run-Checked $setup @('/S', '/D=C:\SG1-CUSTOM-DESTINATION-REFUSE') 2 'CUSTOM_PROCESS'
  Set-Diagnostic 'CUSTOM_DESTINATION'
  Assert-Absent $custom
  Set-Diagnostic 'CUSTOM_STATE'
  Assert-Equal $before (Capture)
  Set-Diagnostic 'CUSTOM_RECORD'
  Record $phase
  $phase = 'profile-conflict'
  Set-Diagnostic 'PROFILE_HOST'
  Assert-Hosted
  Set-Diagnostic 'PROFILE_FIXTURE'
  New-Item -ItemType Directory -Path $conflict -ErrorAction Stop | Out-Null
  [IO.File]::WriteAllText((Join-Path $conflict 'synthetic-conflict.txt'), 'synthetic-conflict')
  Set-Diagnostic 'PROFILE_SNAPSHOT'
  $conflictBefore = Capture
  Set-Diagnostic 'PROFILE_PROCESS_LAUNCH'
  Run-Checked $setup @('/S') 2 'PROFILE_PROCESS'
  Set-Diagnostic 'PROFILE_STATE'
  Assert-Equal $conflictBefore (Capture)
  Set-Diagnostic 'PROFILE_CONTENT'
  if ((Get-Content -Raw -LiteralPath (Join-Path $conflict 'synthetic-conflict.txt')) -cne 'synthetic-conflict') { throw 'fixture changed' }
  Set-Diagnostic 'PROFILE_REMOVE'
  Assert-Hosted
  Remove-Item -LiteralPath (Join-Path $conflict 'synthetic-conflict.txt')
  Remove-Item -LiteralPath $conflict
  Set-Diagnostic 'PROFILE_RECORD'
  Record $phase
  $phase = 'install-and-refusals'
  Set-Diagnostic 'INSTALL_PROCESS_LAUNCH'
  Run-Checked $setup @('/S') 0 'INSTALL_PROCESS'
  Set-Diagnostic 'INSTALL_PAYLOAD'
  if (!(Test-Path -LiteralPath (Join-Path $target 'payload.txt'))) { throw 'payload absent' }
  Set-Diagnostic 'INSTALL_FIXTURE_HOST'
  Assert-Hosted
  Set-Diagnostic 'INSTALL_FIXTURE_DIRECTORY'
  New-Item -ItemType Directory -Path $backup -Force | Out-Null
  Set-Diagnostic 'INSTALL_FIXTURE_LEDGER'
  [IO.File]::WriteAllText((Join-Path $data 'ledger.synthetic.txt'), 'synthetic-ledger-do-not-delete')
  Set-Diagnostic 'INSTALL_FIXTURE_BACKUP'
  [IO.File]::WriteAllText((Join-Path $backup 'backup.synthetic.txt'), 'synthetic-backup-do-not-delete')
  Set-Diagnostic 'INSTALL_SNAPSHOT'
  $installed = Capture
  Set-Diagnostic 'REINSTALL_PROCESS_LAUNCH'
  Run-Checked $setup @('/S') 2 'REINSTALL_PROCESS'
  Set-Diagnostic 'REINSTALL_STATE'
  Assert-Equal $installed (Capture)
  Set-Diagnostic 'DELETE_PROCESS_LAUNCH'
  Run-Checked (Join-Path $target 'Uninstall.exe') @('--delete-app-data') 2 'DELETE_PROCESS'
  Set-Diagnostic 'DELETE_STATE'
  Assert-Equal $installed (Capture)
  Set-Diagnostic 'INSTALL_RECORD'
  Record $phase
  $phase = 'unexpected-file-refusal'
  Set-Diagnostic 'UNEXPECTED_HOST'
  Assert-Hosted
  Set-Diagnostic 'UNEXPECTED_FIXTURE'
  [IO.File]::WriteAllText((Join-Path $target 'unexpected.synthetic.txt'), 'preserve-me')
  Set-Diagnostic 'UNEXPECTED_SNAPSHOT'
  $unexpected = Capture
  Set-Diagnostic 'UNEXPECTED_PROCESS_LAUNCH'
  Run-Checked $externalUninstall @('--complete-uninstall') 2 'UNEXPECTED_PROCESS'
  Set-Diagnostic 'UNEXPECTED_STATE'
  Assert-Equal $unexpected (Capture)
  Set-Diagnostic 'UNEXPECTED_CONTENT'
  if ((Get-Content -Raw -LiteralPath (Join-Path $target 'unexpected.synthetic.txt')) -cne 'preserve-me') { throw 'fixture changed' }
  Set-Diagnostic 'UNEXPECTED_REMOVE'
  Assert-Hosted
  Remove-Item -LiteralPath (Join-Path $target 'unexpected.synthetic.txt')
  Set-Diagnostic 'UNEXPECTED_RECORD'
  Record $phase
  $phase = 'external-uninstall'
  Set-Diagnostic 'UNINSTALL_PROCESS_LAUNCH'
  Run-Checked $externalUninstall @('--complete-uninstall') 0 'UNINSTALL_PROCESS'
  Set-Diagnostic 'FINAL_SNAPSHOT'
  $after = Capture
  Set-Diagnostic 'FINAL_TARGET'
  Assert-Absent $target
  Set-Diagnostic 'FINAL_CONFLICT'
  Assert-Absent $conflict
  Set-Diagnostic 'FINAL_CUSTOM'
  Assert-Absent $custom
  Set-Diagnostic 'FINAL_REGISTRY'
  Assert-Equal $before.registry $after.registry
  Set-Diagnostic 'FINAL_SHORTCUTS'
  Assert-Equal $before.shortcuts $after.shortcuts
  Set-Diagnostic 'FINAL_CLEANUP'
  Assert-Cleanup $workerBaseline
  Set-Diagnostic 'FINAL_DATA'
  Assert-Equal $installed.data $after.data
  Set-Diagnostic 'FINAL_RECORD'
  Record $phase
} catch {
  # Recheck the bounded cleanup boundary even after an intermediate failure.
  # This is read-only; never attempt an unsafe automatic uninstall or deletion.
  if ($null -ne $workerBaseline) {
    try { Assert-Hosted; Assert-Cleanup $workerBaseline } catch { [Console]::Error.WriteLine('SG1 cleanup validation failed') }
  }
  # Never print exceptions, paths, registry values, tokens, or child stdout/stderr.
  [Console]::Error.WriteLine("SG1 synthetic validation failed: $script:diagnostic")
  exit 1
}
# Installed-image completion, interruption, ACL denial, path substitution and multiple principals remain untested.
