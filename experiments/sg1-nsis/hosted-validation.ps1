# Prototype validation only. The existing ISO-1 guard accepts only its pinned
# signed workflow context. Separate review is required before adding any step.
$ErrorActionPreference = 'Stop'
function Assert-Hosted {
  & node e2e/ci-host-guard.mjs
  if ($LASTEXITCODE -ne 0) { throw 'ISO-1 refused: no machine-level action may run' }
}
Assert-Hosted
$target = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Alzabt-SG1-Architecture-Prototype'
$data = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Alzabt-SG1-Architecture-Prototype-Data'
$backup = Join-Path $data 'backups'
$conflict = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Alzabt POS'
$setup = (Resolve-Path 'release/sg1-prototype-setup.exe').Path
$externalUninstall = (Resolve-Path 'release/Uninstall.exe').Path
$evidence = Join-Path $env:RUNNER_TEMP 'sg1-prototype-evidence'
function Snapshot([string]$name) {
  Assert-Hosted
  $result = [ordered]@{ scenario=$name; timestamp=[DateTime]::UtcNow.ToString('o'); files=@(); registry=@(); shortcuts=@() }
  foreach ($root in @($target, $data, $conflict)) {
    if (Test-Path -LiteralPath $root) {
      $result.files += @(Get-Item -LiteralPath $root -Force | Select-Object FullName,Attributes,Length)
      $result.files += @(Get-ChildItem -LiteralPath $root -Recurse -Force | ForEach-Object {
        [pscustomobject]@{ FullName=$_.FullName; Attributes="$($_.Attributes)"; Length=$_.Length; SHA256=if (!$_.PSIsContainer) { (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash } else { $null } }
      })
    }
  }
  foreach ($hive in @([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryHive]::LocalMachine)) {
    foreach ($view in @([Microsoft.Win32.RegistryView]::Registry32, [Microsoft.Win32.RegistryView]::Registry64)) {
      $root = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
      try {
        $uninstalls = $root.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Uninstall')
        if ($null -ne $uninstalls) {
          try { foreach ($name in ($uninstalls.GetSubKeyNames() | Sort-Object)) {
            $entry = $uninstalls.OpenSubKey($name)
            if ($null -eq $entry) { throw 'Inaccessible uninstall entry' }
            try { $matches = $name -like '*alzabt*'; foreach ($field in @('DisplayName','InstallLocation','UninstallString','QuietUninstallString','DisplayIcon')) { $value = $entry.GetValue($field, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); if ($value -is [string] -and $value -like '*alzabt*') { $matches = $true } }; if ($matches) {
              $values = [ordered]@{}; foreach ($value in ($entry.GetValueNames() | Sort-Object)) { $values[$value] = @{ kind="$($entry.GetValueKind($value))"; value=$entry.GetValue($value, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } }
              $result.registry += [pscustomobject]@{ hive="$hive"; view="$view"; key="Uninstall\$name"; values=$values }
            } } finally { $entry.Dispose() }
          } } finally { $uninstalls.Dispose() }
        }
        foreach ($name in @('Run','RunOnce')) {
          $run = $root.OpenSubKey("Software\Microsoft\Windows\CurrentVersion\$name")
          if ($null -ne $run) { try { foreach ($value in ($run.GetValueNames() | Sort-Object)) {
            $raw = $run.GetValue($value, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if ($value -like '*alzabt*' -or ($raw -is [string] -and $raw -like '*alzabt*')) { $result.registry += [pscustomobject]@{ hive="$hive"; view="$view"; key=$name; name=$value; kind="$($run.GetValueKind($value))"; value=$raw } }
          } } finally { $run.Dispose() } }
        }
      } finally { $root.Dispose() }
    }
  }
  foreach ($dir in @([Environment]::GetFolderPath('DesktopDirectory'), [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('CommonDesktopDirectory'), [Environment]::GetFolderPath('CommonPrograms'), [Environment]::GetFolderPath('CommonStartup'))) {
    if (Test-Path -LiteralPath $dir) { $result.shortcuts += @(Get-ChildItem -LiteralPath $dir -Filter '*alzabt*' -Force | Sort-Object FullName | Select-Object FullName,Length,Attributes) }
  }
  $result | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $evidence "$name.json") -Encoding UTF8
}
function Run-Checked([string]$exe, [string[]]$arguments, [int]$expected) {
  Assert-Hosted
  $params = @{ FilePath=$exe; Wait=$true; PassThru=$true }
  if ($arguments.Count -gt 0) { $params.ArgumentList = $arguments }
  $proc = Start-Process @params
  [pscustomobject]@{ executable=$exe; arguments=($arguments -join ' '); expected=$expected; actual=$proc.ExitCode } | ConvertTo-Json -Compress | Add-Content -LiteralPath (Join-Path $evidence 'exit-codes.jsonl')
  if ($proc.ExitCode -ne $expected) { throw "Unexpected exit code: $($proc.ExitCode), expected $expected" }
}
function Assert-SnapshotEqual([string]$left, [string]$right) {
  $a = Get-Content -Raw -LiteralPath (Join-Path $evidence "$left.json") | ConvertFrom-Json
  $b = Get-Content -Raw -LiteralPath (Join-Path $evidence "$right.json") | ConvertFrom-Json
  foreach ($field in @('files', 'registry', 'shortcuts')) {
    if ((ConvertTo-Json -InputObject @($a.$field) -Depth 8 -Compress) -cne (ConvertTo-Json -InputObject @($b.$field) -Depth 8 -Compress)) { throw "Snapshot mismatch in ${field}: $left / $right" }
  }
}
Assert-Hosted
if ((Test-Path -LiteralPath $target) -or (Test-Path -LiteralPath $data) -or (Test-Path -LiteralPath $conflict)) { throw 'Synthetic namespace or conflict fixture is not clean' }
New-Item -ItemType Directory -Path $evidence -ErrorAction Stop | Out-Null
Snapshot 'before'
Run-Checked $setup @('/S', '/D=C:\SG1-CUSTOM-DESTINATION-REFUSE') 2
Snapshot 'after-custom-refusal'
Assert-SnapshotEqual 'before' 'after-custom-refusal'
Assert-Hosted
New-Item -ItemType Directory -Path $conflict -ErrorAction Stop | Out-Null
[IO.File]::WriteAllText((Join-Path $conflict 'synthetic-conflict.txt'), 'synthetic-conflict')
Snapshot 'before-profile-conflict'
Run-Checked $setup @('/S') 2
Snapshot 'after-profile-conflict'
Assert-SnapshotEqual 'before-profile-conflict' 'after-profile-conflict'
Assert-Hosted
if ((Get-Content -Raw -LiteralPath (Join-Path $conflict 'synthetic-conflict.txt')) -ne 'synthetic-conflict') { throw 'Conflict fixture changed' }
Remove-Item -LiteralPath (Join-Path $conflict 'synthetic-conflict.txt')
Remove-Item -LiteralPath $conflict
Run-Checked $setup @('/S') 0
if (!(Test-Path -LiteralPath (Join-Path $target 'payload.txt'))) { throw 'Synthetic payload absent' }
Assert-Hosted
New-Item -ItemType Directory -Path $backup -Force | Out-Null
[IO.File]::WriteAllText((Join-Path $data 'ledger.synthetic.txt'), 'synthetic-ledger-do-not-delete')
[IO.File]::WriteAllText((Join-Path $backup 'backup.synthetic.txt'), 'synthetic-backup-do-not-delete')
Snapshot 'after-install'
Run-Checked $setup @('/S') 2
Snapshot 'after-conflict-refusal'
Assert-SnapshotEqual 'after-install' 'after-conflict-refusal'
$uninstall = Join-Path $target 'Uninstall.exe'
Run-Checked $uninstall @('--delete-app-data') 2
Snapshot 'after-delete-data-refusal'
Assert-SnapshotEqual 'after-install' 'after-delete-data-refusal'
Assert-Hosted
[IO.File]::WriteAllText((Join-Path $target 'unexpected.synthetic.txt'), 'preserve-me')
Snapshot 'before-failed-cleanup'
Run-Checked $externalUninstall @('--complete-uninstall') 2
Snapshot 'after-failed-cleanup'
Assert-SnapshotEqual 'before-failed-cleanup' 'after-failed-cleanup'
Assert-Hosted
if ((Get-Content -Raw -LiteralPath (Join-Path $target 'unexpected.synthetic.txt')) -ne 'preserve-me') { throw 'Unexpected file changed' }
Remove-Item -LiteralPath (Join-Path $target 'unexpected.synthetic.txt')
Run-Checked $externalUninstall @('--complete-uninstall') 0
Snapshot 'after-uninstall'
if (Test-Path -LiteralPath $target) { throw 'Uninstall did not finish successfully' }
if ((Get-Content -Raw -LiteralPath (Join-Path $data 'ledger.synthetic.txt')) -ne 'synthetic-ledger-do-not-delete') { throw 'Synthetic ledger changed' }
if ((Get-Content -Raw -LiteralPath (Join-Path $backup 'backup.synthetic.txt')) -ne 'synthetic-backup-do-not-delete') { throw 'Synthetic backup changed' }
# Installed-image self-deletion, interruption, reparse/substitution, inaccessible paths and
# multi-principal cases remain untested; this matrix is not full validation.
