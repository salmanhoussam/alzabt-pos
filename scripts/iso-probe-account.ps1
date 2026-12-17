<#
ISO-1 disposable probe account — R2 (2026-12-17, corrects ISO-ABBAS-R2-01).

Creates or removes ONE temporary, standard (non-admin) local Windows account on a GitHub-hosted Windows runner,
so the three ISO-1 live tests can run their child process under a genuinely unauthorized account instead of
being skipped on `runneradmin`. Nothing here changes the production policy (e2e/_isolation.mjs,
e2e/isolated-accounts.json) or spoofs an identity: the probe is a real account and the guard reads the real token.

SAFETY INTERLOCK (against accidental local use, not a security boundary): the real operations refuse unless
GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted, RUNNER_OS=Windows, the current account is runneradmin
AND the process is elevated.

R2 — RECOVERABLE PROVISIONING:
  1. The state record is written FIRST (exclusive create, ACL restricted to runneradmin BEFORE any secret is
     written), naming the account, a per-run nonce and the planned work folder — before any account mutation.
     If that write fails, nothing has been changed.
  2. The account is created with the description "Alzabt ISO-1 disposable probe <nonce>". Removal deletes an
     account ONLY when both its name and that exact description match the record: a pre-existing or unrelated
     account is never touched, even if a record names it.
  3. The record is updated after every mutation (via a restricted temp file + replace), but removal does not trust
     that progress list: it discovers what actually exists (account by name+nonce, ACEs for the account's SID on
     the recorded folders, the profile, the work folder), so a failure or crash between a mutation and its
     record update is still recovered.
  4. Any failure during Create triggers the same removal (rollback) in-process. A crash leaves the record behind,
     and a later `-Mode Remove` recovers from it.
  5. Removal attempts every step even if earlier steps fail, verifies there is no residue, and deletes the record
     only when nothing is left; otherwise it keeps the record (state cleanup-incomplete) so the cleanup can be
     retried. Removing with no record touches nothing and succeeds (repeated cleanup is safe).
  6. The password is never printed; results carry names, SIDs and problems only.

  Create: powershell -File scripts/iso-probe-account.ps1 -Mode Create -Credential <file> -Grant <dir>[,<dir>...]
  Remove: powershell -File scripts/iso-probe-account.ps1 -Mode Remove -Credential <file>

Tests dot-source this file (which defines the functions and runs nothing) and drive Invoke-ProbeCreate /
Invoke-ProbeRemove with an in-memory mock of the operations (tests/helpers/isoProbeAccountHarness.ps1). The real
operations are only built by New-RealOps, which asserts the hosted-runner interlock first.
#>
param(
  [ValidateSet('Create', 'Remove')][string]$Mode,
  [string]$Credential,
  [string[]]$Grant = @()
)
$ErrorActionPreference = 'Stop'
$script:ProbeSchema = 'alzabt-iso-probe-v2'
$script:ProbeNamePattern = '^aziso[0-9a-f]{8}$'
$script:ProbeDescriptionPrefix = 'Alzabt ISO-1 disposable probe '

function Assert-HostedRunner {
  if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') { throw 'ISO probe: only on a GitHub-hosted Windows runner' }
  if ([Environment]::UserName -ne 'runneradmin') { throw 'ISO probe: only as runneradmin' }
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'ISO probe: elevation required' }
}

function New-RandomText([int]$Length, [string]$Alphabet) {
  # RandomNumberGenerator.Create works on Windows PowerShell 5.1 and PowerShell 7 alike.
  $bytes = New-Object byte[] ($Length * 4)
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  -join (0..($Length - 1) | ForEach-Object { $Alphabet[[BitConverter]::ToUInt32($bytes, $_ * 4) % $Alphabet.Length] })
}

function ConvertTo-ProbeMap($obj) {
  $m = [ordered]@{}
  foreach ($p in $obj.PSObject.Properties) { $m[$p.Name] = $p.Value }
  $m
}

function Write-ProbeRestricted([string]$Path, [string]$Text) {
  # Exclusive create of an EMPTY file, restrict its ACL, only then write the secret-bearing content.
  $fs = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  $fs.Dispose()
  try {
    & icacls.exe $Path /inheritance:r /grant:r 'runneradmin:F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "ISO probe: cannot restrict $Path" }
    [IO.File]::WriteAllText($Path, $Text, (New-Object Text.UTF8Encoding($false)))
  } catch {
    Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    throw
  }
}

function New-RealOps {
  Assert-HostedRunner
  @{
    TempRoot          = { $env:RUNNER_TEMP }
    ResolvePath       = { param($p) (Resolve-Path -LiteralPath $p).Path }
    RecordExists      = { param($path) Test-Path -LiteralPath $path }
    ReadRecord        = { param($path) Get-Content -Raw -LiteralPath $path | ConvertFrom-Json }
    WriteRecordNew    = { param($path, $json) Write-ProbeRestricted $path $json }
    WriteRecordUpdate = { param($path, $json)
      $tmp = "$path.tmp"
      if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }
      Write-ProbeRestricted $tmp $json
      Move-Item -LiteralPath $tmp -Destination $path -Force }
    DeleteRecord      = { param($path) Remove-Item -LiteralPath $path -Force; if (Test-Path -LiteralPath "$path.tmp") { Remove-Item -LiteralPath "$path.tmp" -Force } }
    UserExists        = { param($n) [bool](Get-LocalUser -Name $n -ErrorAction SilentlyContinue) }
    GetUser           = { param($n) $u = Get-LocalUser -Name $n -ErrorAction SilentlyContinue; if ($u) { @{ name = $u.Name; sid = $u.SID.Value; description = $u.Description } } }
    NewUser           = { param($n, $pw, $desc)
      $u = New-LocalUser -Name $n -Password (ConvertTo-SecureString $pw -AsPlainText -Force) -AccountNeverExpires -PasswordNeverExpires -UserMayNotChangePassword -Description $desc
      $u.SID.Value }
    AddUsers          = { param($n) Add-LocalGroupMember -Group 'Users' -Member $n }
    IsAdmin           = { param($sid) @(Get-LocalGroupMember -Group 'Administrators' | Where-Object { $_.SID.Value -eq $sid }).Count -ne 0 }
    StopUserProcesses = { param($n)
      Get-CimInstance Win32_Process | ForEach-Object {
        $owner = Invoke-CimMethod -InputObject $_ -MethodName GetOwner -ErrorAction SilentlyContinue
        if ($owner -and $owner.User -eq $n) { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
      } }
    RemoveUser        = { param($n) Remove-LocalUser -Name $n }
    ProfileExists     = { param($sid) [bool](Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $sid }) }
    RemoveProfile     = { param($sid) Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $sid } | ForEach-Object { Remove-CimInstance -InputObject $_ } }
    DirExists         = { param($p) Test-Path -LiteralPath $p }
    IsReparse         = { param($p) ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 }
    NewDir            = { param($p) New-Item -ItemType Directory -Path $p | Out-Null }
    RemoveDir         = { param($p) Remove-Item -LiteralPath $p -Recurse -Force }
    Grant             = { param($p, $who, $rights) & icacls.exe $p /grant "${who}:$rights" | Out-Null; if ($LASTEXITCODE -ne 0) { throw "ISO probe: cannot grant $p" } }
    Ungrant           = { param($p, $sid) & icacls.exe $p /remove:g "*$sid" | Out-Null; if ($LASTEXITCODE -ne 0) { throw "ISO probe: cannot remove the grant on $p" } }
    HasAce            = { param($p, $sid)
      @((Get-Acl -LiteralPath $p).Access | Where-Object {
        try { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq $sid } catch { $false } }).Count -ne 0 }
  }
}

function Invoke-ProbeCreate($Ops, [string]$Credential, [string[]]$Grant) {
  if (& $Ops.RecordExists $Credential) { throw 'ISO probe: a state record already exists; run -Mode Remove first' }
  $name = 'aziso' + (New-RandomText 8 '0123456789abcdef')
  if (& $Ops.UserExists $name) { throw 'ISO probe: name collision with an existing account; nothing changed' }
  $nonce = New-RandomText 16 '0123456789abcdef'
  $description = $script:ProbeDescriptionPrefix + $nonce
  $work = Join-Path (& $Ops.TempRoot) ('iso-probe-' + $name)
  if (& $Ops.DirExists $work) { throw 'ISO probe: work folder already exists; nothing changed' }
  $grants = @($Grant | Where-Object { $_ } | ForEach-Object { & $Ops.ResolvePath $_ })
  # Random per run; always satisfies the default complexity policy (one of each class + 28 mixed).
  $password = (New-RandomText 1 'ABCDEFGHJKLMNPQRSTUVWXYZ') + (New-RandomText 1 'abcdefghijkmnopqrstuvwxyz') + (New-RandomText 1 '23456789') + (New-RandomText 1 '!#%+-=?@_') + (New-RandomText 28 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!#%+-=?@_')
  $rec = [ordered]@{ schema = $script:ProbeSchema; state = 'provisioning'; user = $name; nonce = $nonce; description = $description; sid = $null; password = $password; workDir = $work; grants = $grants; done = @() }
  # 1. The record exists before ANY account mutation. If this throws, nothing was changed.
  & $Ops.WriteRecordNew $Credential ($rec | ConvertTo-Json -Depth 4)
  $save = { & $Ops.WriteRecordUpdate $Credential ($rec | ConvertTo-Json -Depth 4) }
  try {
    $rec.sid = & $Ops.NewUser $name $password $description; $rec.done += 'user'; & $save
    & $Ops.AddUsers $name; $rec.done += 'group:Users'; & $save
    if (& $Ops.IsAdmin $rec.sid) { throw 'ISO probe: account must not be an administrator' }
    & $Ops.NewDir $work; $rec.done += 'workDir'; & $save
    & $Ops.Grant $work $name '(OI)(CI)M'; $rec.done += 'grant:workDir'; & $save
    foreach ($g in $grants) { & $Ops.Grant $g $name '(OI)(CI)RX'; $rec.done += "grant:$g"; & $save }
    $rec.state = 'ready'; & $save
    return [ordered]@{ ok = $true; created = $name; sid = $rec.sid; workDir = $work; administrator = $false }
  } catch {
    $err = $_.Exception.Message
    $rollback = Invoke-ProbeRemove -Ops $Ops -Credential $Credential
    return [ordered]@{ ok = $false; error = $err; rollback = $rollback }
  }
}

function Invoke-ProbeRemove($Ops, [string]$Credential) {
  if (-not (& $Ops.RecordExists $Credential)) {
    return [ordered]@{ ok = $true; removed = $null; note = 'no state record: nothing this run created is known, nothing touched'; problems = @() }
  }
  $problems = @()
  $rec = ConvertTo-ProbeMap (& $Ops.ReadRecord $Credential)
  if ($rec.schema -ne $script:ProbeSchema -or "$($rec.user)" -notmatch $script:ProbeNamePattern -or "$($rec.nonce)" -notmatch '^[0-9a-f]{16}$' -or $rec.description -ne ($script:ProbeDescriptionPrefix + $rec.nonce)) {
    return [ordered]@{ ok = $false; removed = $null; problems = @('unexpected state record: nothing touched') }
  }
  $expectedWork = Join-Path (& $Ops.TempRoot) ('iso-probe-' + $rec.user)
  $workOk = ($rec.workDir -eq $expectedWork)
  if (-not $workOk) { $problems += 'recorded work folder is not this run''s expected path: left untouched' }
  $sid = $rec.sid
  $u = & $Ops.GetUser $rec.user
  $ours = $false
  if ($u) {
    if ($u.description -ne $rec.description) {
      $problems += "account $($rec.user) exists but is not the one this run created: left untouched"
    } else {
      $ours = $true
      $sid = $u.sid
      if (-not $rec.sid) { $rec.sid = $sid; try { & $Ops.WriteRecordUpdate $Credential ($rec | ConvertTo-Json -Depth 4) } catch { $problems += "record: $($_.Exception.Message)" } }
    }
  }
  if ($ours) {
    try { & $Ops.StopUserProcesses $rec.user } catch { $problems += "processes: $($_.Exception.Message)" }
    try { & $Ops.RemoveUser $rec.user } catch { $problems += "user: $($_.Exception.Message)" }
  }
  $paths = @()
  if ($workOk) { $paths += $rec.workDir }
  $paths += @($rec.grants)
  $sidIsOurs = $sid -and (-not $u -or $ours)
  if ($sidIsOurs) {
    foreach ($p in $paths) {
      try { if ((& $Ops.DirExists $p) -and (& $Ops.HasAce $p $sid)) { & $Ops.Ungrant $p $sid } } catch { $problems += "grant $($p): $($_.Exception.Message)" }
    }
    try { if (& $Ops.ProfileExists $sid) { & $Ops.RemoveProfile $sid } } catch { $problems += "profile: $($_.Exception.Message)" }
  }
  if ($workOk) {
    try {
      if (& $Ops.DirExists $rec.workDir) {
        if (& $Ops.IsReparse $rec.workDir) { $problems += 'work folder is a reparse point: not followed, left in place' }
        else { & $Ops.RemoveDir $rec.workDir }
      }
    } catch { $problems += "work folder: $($_.Exception.Message)" }
  }
  # Verify: nothing this run created may remain.
  if ($ours -and (& $Ops.GetUser $rec.user)) { $problems += 'user still present' }
  if ($sidIsOurs) {
    if (& $Ops.ProfileExists $sid) { $problems += 'profile still present' }
    foreach ($p in $paths) { if ((& $Ops.DirExists $p) -and (& $Ops.HasAce $p $sid)) { $problems += "grant still present on $p" } }
  }
  if ($workOk -and (& $Ops.DirExists $rec.workDir)) { $problems += 'work folder still present' }
  $problems = @($problems | Select-Object -Unique)
  if ($problems.Count -eq 0) {
    try { & $Ops.DeleteRecord $Credential } catch { $problems += "record delete: $($_.Exception.Message)" }
  }
  if ($problems.Count -ne 0) {
    $rec.state = 'cleanup-incomplete'
    $rec['problems'] = $problems
    try { & $Ops.WriteRecordUpdate $Credential ($rec | ConvertTo-Json -Depth 4) } catch { }
    return [ordered]@{ ok = $false; removed = $(if ($ours) { $rec.user } else { $null }); problems = $problems }
  }
  return [ordered]@{ ok = $true; removed = $(if ($ours) { $rec.user } else { $null }); problems = @() }
}

if ($MyInvocation.InvocationName -ne '.') {
  if (-not $Mode -or -not $Credential) { throw 'usage: -Mode Create|Remove -Credential <file> [-Grant <dir>...]' }
  $ops = New-RealOps
  $result = if ($Mode -eq 'Create') { Invoke-ProbeCreate -Ops $ops -Credential $Credential -Grant $Grant } else { Invoke-ProbeRemove -Ops $ops -Credential $Credential }
  $result | ConvertTo-Json -Compress -Depth 5
  if ($result.ok) { exit 0 } else { exit 1 }
}
