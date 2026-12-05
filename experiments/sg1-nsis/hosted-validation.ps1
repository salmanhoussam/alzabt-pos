# Prototype validation only. ISO-1 currently refuses this new workflow, by design.
# Do not run or change this guard without separately reviewed host authorization.
$ErrorActionPreference = 'Stop'
function Assert-Hosted {
  & node e2e/ci-host-guard.mjs
  if ($LASTEXITCODE -ne 0) { throw 'ISO-1 refused: no machine-level action may run' }
}
Assert-Hosted
$target = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Alzabt-SG1-Architecture-Prototype'
$data = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Alzabt-SG1-Architecture-Prototype-Data'
$backup = Join-Path $data 'backups'
$setup = (Resolve-Path 'release/sg1-prototype-setup.exe').Path
$evidence = Join-Path $env:RUNNER_TEMP 'sg1-prototype-evidence'
function Snapshot([string]$name) {
  Assert-Hosted
  $result = [ordered]@{ scenario=$name; timestamp=[DateTime]::UtcNow.ToString('o'); files=@(); registry=@(); shortcuts=@() }
  foreach ($root in @($target, $data)) {
    if (Test-Path -LiteralPath $root) {
      $result.files += @(Get-Item -LiteralPath $root -Force | Select-Object FullName,Attributes,Length)
      $result.files += @(Get-ChildItem -LiteralPath $root -Recurse -Force | ForEach-Object {
        [pscustomobject]@{ FullName=$_.FullName; Attributes="$($_.Attributes)"; Length=$_.Length; SHA256=if (!$_.PSIsContainer) { (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash } else { $null } }
      })
    }
  }
  foreach ($key in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Alzabt-SG1-Architecture-Prototype', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Alzabt-SG1-Architecture-Prototype')) {
    if (Test-Path -LiteralPath $key) { $result.registry += @(Get-ItemProperty -LiteralPath $key) }
  }
  foreach ($dir in @([Environment]::GetFolderPath('DesktopDirectory'), [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Startup'))) {
    if (Test-Path -LiteralPath $dir) { $result.shortcuts += @(Get-ChildItem -LiteralPath $dir -Filter '*SG1*Prototype*' -Force | Select-Object FullName,Length,Attributes) }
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
if ((Test-Path -LiteralPath $target) -or (Test-Path -LiteralPath $data)) { throw 'Synthetic namespace is not clean' }
New-Item -ItemType Directory -Path $evidence -ErrorAction Stop | Out-Null
New-Item -ItemType Directory -Path $backup -Force | Out-Null
[IO.File]::WriteAllText((Join-Path $data 'ledger.synthetic.txt'), 'synthetic-ledger-do-not-delete')
[IO.File]::WriteAllText((Join-Path $backup 'backup.synthetic.txt'), 'synthetic-backup-do-not-delete')
Snapshot 'before'
Run-Checked $setup @('/S', '/D=C:\SG1-CUSTOM-DESTINATION-REFUSE') 2
Snapshot 'after-custom-refusal'
Assert-SnapshotEqual 'before' 'after-custom-refusal'
Run-Checked $setup @('/S') 0
Snapshot 'after-install'
if (!(Test-Path -LiteralPath (Join-Path $target 'payload.txt'))) { throw 'Synthetic payload absent' }
Run-Checked $setup @('/S') 2
Snapshot 'after-conflict-refusal'
Assert-SnapshotEqual 'after-install' 'after-conflict-refusal'
$uninstall = Join-Path $target 'Uninstall.exe'
Run-Checked $uninstall @('--delete-app-data') 2
Snapshot 'after-delete-data-refusal'
Assert-SnapshotEqual 'after-install' 'after-delete-data-refusal'
Run-Checked $uninstall @() 0
for ($i=0; $i -lt 60 -and (Test-Path -LiteralPath $target); $i++) { Start-Sleep -Seconds 1 }
Snapshot 'after-uninstall'
if (Test-Path -LiteralPath $target) { throw 'Uninstall worker did not finish successfully' }
if ((Get-Content -Raw -LiteralPath (Join-Path $data 'ledger.synthetic.txt')) -ne 'synthetic-ledger-do-not-delete') { throw 'Synthetic ledger changed' }
if ((Get-Content -Raw -LiteralPath (Join-Path $backup 'backup.synthetic.txt')) -ne 'synthetic-backup-do-not-delete') { throw 'Synthetic backup changed' }
# Interruption, reparse/substitution, inaccessible paths and multi-principal cases are NOT yet
# implemented here; this incomplete matrix must never be reported as full validation.
