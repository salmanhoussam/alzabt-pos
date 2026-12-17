<#
Test harness for scripts/iso-probe-account.ps1 (ISO R2). It DOT-SOURCES the real script — which only defines its
functions — and drives Invoke-ProbeCreate / Invoke-ProbeRemove with MOCK operations. The mock "machine" (local
accounts, group membership, folders, ACEs, profiles) is a JSON file, so a crash in one process and the recovery in
a later process see the same state. No real account, ACL, profile or folder is created, and the hosted-runner
interlock is never bypassed: the real operations (New-RealOps) are never built here.

Fault injection (by operation name, e.g. NewUser, AddUsers, IsAdmin, NewDir, Grant, WriteRecordNew,
WriteRecordUpdate, RemoveUser, Ungrant, RemoveProfile, RemoveDir, DeleteRecord):
  -FailAt     the operation throws BEFORE its effect
  -FailAfter  the operation performs its effect, then throws (partial creation)
  -CrashAt    the process exits with code 99 before the effect (simulated crash: no rollback runs)
  -FailNth    which call of that operation is faulted (default 1)
  -AdminSid   the mock reports the created account as an administrator
  -Collide    the mock reports every candidate name as already existing
  -Reparse    the mock reports the work folder as a reparse point
#>
param(
  [Parameter(Mandatory = $true)][string]$Script,
  [Parameter(Mandatory = $true)][string]$StateFile,
  [Parameter(Mandatory = $true)][string]$Credential,
  [Parameter(Mandatory = $true)][ValidateSet('Create', 'Remove')][string]$Mode,
  [Parameter(Mandatory = $true)][string]$TempRoot,
  [string[]]$Grant = @(),
  [string]$FailAt = '',
  [string]$FailAfter = '',
  [string]$CrashAt = '',
  [int]$FailNth = 1,
  [switch]$AdminSid,
  [switch]$Collide,
  [switch]$Reparse
)
$ErrorActionPreference = 'Stop'
# Dot-sourcing binds the script's own param() names (Mode, Credential, Grant) in THIS scope: keep ours.
$keep = @{ Mode = $Mode; Credential = $Credential; Grant = $Grant }
. $Script
$Mode = $keep.Mode; $Credential = $keep.Credential; $Grant = $keep.Grant

$script:calls = @{}
function Load-State { Get-Content -Raw -LiteralPath $StateFile | ConvertFrom-Json }
function Save-State($s) { $s | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $StateFile -Encoding utf8 }
function Hit([string]$op, [scriptblock]$effect) {
  $script:calls[$op] = 1 + [int]$script:calls[$op]
  $nth = ($script:calls[$op] -eq $FailNth)
  if ($CrashAt -eq $op -and $nth) { exit 99 }
  if ($FailAt -eq $op -and $nth) { throw "INJECTED failure at $op" }
  $r = & $effect
  if ($FailAfter -eq $op -and $nth) { throw "INJECTED failure after $op effect" }
  $r
}
$seq = 0
$ops = @{
  TempRoot          = { $TempRoot }
  ResolvePath       = { param($p) $p }
  RecordExists      = { param($path) Test-Path -LiteralPath $path }
  ReadRecord        = { param($path) Get-Content -Raw -LiteralPath $path | ConvertFrom-Json }
  WriteRecordNew    = { param($path, $json) Hit 'WriteRecordNew' { $fs = [IO.File]::Open($path, [IO.FileMode]::CreateNew); $fs.Dispose(); [IO.File]::WriteAllText($path, $json) } }
  WriteRecordUpdate = { param($path, $json) Hit 'WriteRecordUpdate' { [IO.File]::WriteAllText($path, $json) } }
  DeleteRecord      = { param($path) Hit 'DeleteRecord' { Remove-Item -LiteralPath $path -Force } }
  UserExists        = { param($n) if ($Collide) { return $true }; [bool]@((Load-State).users | Where-Object { $_.name -eq $n }).Count }
  GetUser           = { param($n) $u = @((Load-State).users | Where-Object { $_.name -eq $n })[0]; if ($u) { @{ name = $u.name; sid = $u.sid; description = $u.description } } }
  NewUser           = { param($n, $pw, $desc) Hit 'NewUser' {
      $s = Load-State; $sid = 'S-1-5-21-1-2-3-' + (2000 + @($s.users).Count + [int]$s.seq); $s.seq = 1 + [int]$s.seq
      $s.users = @($s.users) + [pscustomobject]@{ name = $n; sid = $sid; description = $desc; groups = @() }; Save-State $s; $sid } }
  AddUsers          = { param($n) Hit 'AddUsers' { $s = Load-State; foreach ($u in $s.users) { if ($u.name -eq $n) { $u.groups = @($u.groups) + 'Users' } }; Save-State $s } }
  IsAdmin           = { param($sid) Hit 'IsAdmin' { [bool]$AdminSid } }
  StopUserProcesses = { param($n) Hit 'StopUserProcesses' { } }
  RemoveUser        = { param($n) Hit 'RemoveUser' { $s = Load-State; $s.users = @($s.users | Where-Object { $_.name -ne $n }); Save-State $s } }
  ProfileExists     = { param($sid) [bool]@((Load-State).profiles | Where-Object { $_ -eq $sid }).Count }
  RemoveProfile     = { param($sid) Hit 'RemoveProfile' { $s = Load-State; $s.profiles = @($s.profiles | Where-Object { $_ -ne $sid }); Save-State $s } }
  DirExists         = { param($p) [bool]@((Load-State).dirs | Where-Object { $_ -eq $p }).Count }
  IsReparse         = { param($p) [bool]$Reparse }
  NewDir            = { param($p) Hit 'NewDir' { $s = Load-State; $s.dirs = @($s.dirs) + $p; Save-State $s } }
  # Deleting a folder deletes its ACL too (as on Windows).
  RemoveDir         = { param($p) Hit 'RemoveDir' { $s = Load-State; $s.dirs = @($s.dirs | Where-Object { $_ -ne $p }); $s.aces = @($s.aces | Where-Object { $_.path -ne $p }); Save-State $s } }
  Grant             = { param($p, $who, $rights) Hit 'Grant' {
      $s = Load-State; $u = @($s.users | Where-Object { $_.name -eq $who })[0]; if (-not $u) { throw "no such account $who" }
      $s.aces = @($s.aces) + [pscustomobject]@{ path = $p; sid = $u.sid; rights = $rights }; Save-State $s
      # profile appears once the account has been used; model it at the first grant
      if (-not @($s.profiles | Where-Object { $_ -eq $u.sid }).Count) { $s.profiles = @($s.profiles) + $u.sid; Save-State $s } } }
  Ungrant           = { param($p, $sid) Hit 'Ungrant' { $s = Load-State; $s.aces = @($s.aces | Where-Object { -not ($_.path -eq $p -and $_.sid -eq $sid) }); Save-State $s } }
  HasAce            = { param($p, $sid) [bool]@((Load-State).aces | Where-Object { $_.path -eq $p -and $_.sid -eq $sid }).Count }
}

$result = if ($Mode -eq 'Create') { Invoke-ProbeCreate -Ops $ops -Credential $Credential -Grant $Grant } else { Invoke-ProbeRemove -Ops $ops -Credential $Credential }
$result | ConvertTo-Json -Compress -Depth 6
# Mirror the real script's exit contract.
if ($result.ok) { exit 0 } else { exit 1 }
