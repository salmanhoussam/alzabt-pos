# Synthetic hosted validation only. No raw snapshots or child output are written to evidence.
$ErrorActionPreference = 'Stop'
$phase = 'admission'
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
function Run-Checked([string]$exe, [string[]]$arguments, [int]$expected) {
  Assert-Hosted
  $start = New-Object Diagnostics.ProcessStartInfo
  $start.FileName = $exe
  $start.Arguments = $arguments -join ' ' # fixed literals only; no shell is used
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $proc = [Diagnostics.Process]::Start($start)
  try {
    $out = $proc.StandardOutput.ReadToEndAsync(); $err = $proc.StandardError.ReadToEndAsync()
    $proc.WaitForExit(); $null = $out.GetAwaiter().GetResult(); $null = $err.GetAwaiter().GetResult()
    if ($proc.ExitCode -ne $expected) { throw 'unexpected synthetic process exit code' }
  } finally {
    $proc.Dispose()
    # Check the original temporary boundary before any caller can snapshot or record a scenario.
    Assert-Cleanup $workerBaseline
  }
}
try {
  Assert-Hosted
  $target = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Alzabt-SG1-Architecture-Prototype'
  $data = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Alzabt-SG1-Architecture-Prototype-Data'
  $backup = Join-Path $data 'backups'
  $conflict = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Alzabt POS'
  $custom = 'C:\SG1-CUSTOM-DESTINATION-REFUSE'
  $setup = (Resolve-Path 'release/sg1-prototype-setup.exe').Path
  $externalUninstall = (Resolve-Path 'release/Uninstall.exe').Path
  $evidence = Join-Path $env:RUNNER_TEMP 'sg1-prototype-evidence'
  foreach ($path in @($target,$data,$conflict,$custom,$evidence)) { Assert-Absent $path }
  New-Item -ItemType Directory -Path $evidence -ErrorAction Stop | Out-Null
  Set-Variable -Name workerBaseline -Option ReadOnly -Value @(WorkerState)
  'synthetic_started=true' >> $env:GITHUB_OUTPUT
  $phase = 'custom-refusal'
  $before = Capture
  # Require a clean relevant baseline, then compare every privately inventoried value.
  if (@($before.registry).Count -ne 0) { throw 'relevant registry baseline not clean' }
  Run-Checked $setup @('/S', '/D=C:\SG1-CUSTOM-DESTINATION-REFUSE') 2
  Assert-Absent $custom
  Assert-Equal $before (Capture); Record $phase
  $phase = 'profile-conflict'
  Assert-Hosted
  New-Item -ItemType Directory -Path $conflict -ErrorAction Stop | Out-Null
  [IO.File]::WriteAllText((Join-Path $conflict 'synthetic-conflict.txt'), 'synthetic-conflict')
  $conflictBefore = Capture
  Run-Checked $setup @('/S') 2
  Assert-Equal $conflictBefore (Capture)
  if ((Get-Content -Raw -LiteralPath (Join-Path $conflict 'synthetic-conflict.txt')) -cne 'synthetic-conflict') { throw 'fixture changed' }
  Assert-Hosted
  Remove-Item -LiteralPath (Join-Path $conflict 'synthetic-conflict.txt')
  Remove-Item -LiteralPath $conflict
  Record $phase
  $phase = 'install-and-refusals'
  Run-Checked $setup @('/S') 0
  if (!(Test-Path -LiteralPath (Join-Path $target 'payload.txt'))) { throw 'payload absent' }
  Assert-Hosted
  New-Item -ItemType Directory -Path $backup -Force | Out-Null
  [IO.File]::WriteAllText((Join-Path $data 'ledger.synthetic.txt'), 'synthetic-ledger-do-not-delete')
  [IO.File]::WriteAllText((Join-Path $backup 'backup.synthetic.txt'), 'synthetic-backup-do-not-delete')
  $installed = Capture
  Run-Checked $setup @('/S') 2
  Assert-Equal $installed (Capture)
  Run-Checked (Join-Path $target 'Uninstall.exe') @('--delete-app-data') 2
  Assert-Equal $installed (Capture); Record $phase
  $phase = 'unexpected-file-refusal'
  Assert-Hosted
  [IO.File]::WriteAllText((Join-Path $target 'unexpected.synthetic.txt'), 'preserve-me')
  $unexpected = Capture
  Run-Checked $externalUninstall @('--complete-uninstall') 2
  Assert-Equal $unexpected (Capture)
  if ((Get-Content -Raw -LiteralPath (Join-Path $target 'unexpected.synthetic.txt')) -cne 'preserve-me') { throw 'fixture changed' }
  Assert-Hosted
  Remove-Item -LiteralPath (Join-Path $target 'unexpected.synthetic.txt')
  Record $phase
  $phase = 'external-uninstall'
  Run-Checked $externalUninstall @('--complete-uninstall') 0
  $after = Capture
  Assert-Absent $target
  Assert-Absent $conflict
  Assert-Absent $custom
  Assert-Equal $before.registry $after.registry
  Assert-Equal $before.shortcuts $after.shortcuts
  Assert-Cleanup $workerBaseline
  Assert-Equal $installed.data $after.data
  Record $phase
} catch {
  # Recheck the bounded cleanup boundary even after an intermediate failure.
  # This is read-only; never attempt an unsafe automatic uninstall or deletion.
  if ($null -ne $workerBaseline) {
    try { Assert-Hosted; Assert-Cleanup $workerBaseline } catch { [Console]::Error.WriteLine('SG1 cleanup validation failed') }
  }
  # Never print exceptions, paths, registry values, tokens, or child stdout/stderr.
  [Console]::Error.WriteLine("SG1 synthetic validation failed during $phase")
  exit 1
}
# Installed-image completion, interruption, ACL denial, path substitution and multiple principals remain untested.
