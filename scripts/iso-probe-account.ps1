<#
ISO-1 disposable probe account (2026-12-17). Creates or removes ONE temporary, standard (non-admin) local
Windows account on a GitHub-hosted Windows runner, so the three ISO-1 live tests can run their child process
under a genuinely unauthorized account instead of being skipped on `runneradmin`.

Nothing here changes the production policy (e2e/_isolation.mjs, e2e/isolated-accounts.json) or spoofs an
identity: the probe is a real account, and the guard reads the real token of the process it runs in.

SAFETY INTERLOCK (against accidental local use, not a security boundary): refuses unless GITHUB_ACTIONS=true,
RUNNER_ENVIRONMENT=github-hosted, RUNNER_OS=Windows, the current account is runneradmin AND the process is
elevated. It never runs on a developer or shop machine by mistake.

  Create: pwsh scripts/iso-probe-account.ps1 -Mode Create -Credential <file> -Grant <dir>[,<dir>...]
  Remove: pwsh scripts/iso-probe-account.ps1 -Mode Remove -Credential <file>
#>
param(
  [Parameter(Mandatory = $true)][ValidateSet('Create', 'Remove')][string]$Mode,
  [Parameter(Mandatory = $true)][string]$Credential,
  [string[]]$Grant = @()
)
$ErrorActionPreference = 'Stop'

function Assert-HostedRunner {
  if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') { throw 'ISO probe: only on a GitHub-hosted Windows runner' }
  if ([Environment]::UserName -ne 'runneradmin') { throw 'ISO probe: only as runneradmin' }
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'ISO probe: elevation required' }
}

function New-RandomText([int]$Length, [string]$Alphabet) {
  $bytes = New-Object byte[] ($Length * 4)
  [Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  -join (0..($Length - 1) | ForEach-Object { $Alphabet[[BitConverter]::ToUInt32($bytes, $_ * 4) % $Alphabet.Length] })
}

Assert-HostedRunner

if ($Mode -eq 'Create') {
  if (Test-Path -LiteralPath $Credential) { throw 'ISO probe: credential file already exists' }
  $name = 'aziso' + (New-RandomText 8 '0123456789abcdef')
  if (Get-LocalUser -Name $name -ErrorAction SilentlyContinue) { throw 'ISO probe: name collision' }
  # Random per run; always satisfies the default complexity policy (one of each class + 28 mixed).
  $password = (New-RandomText 1 'ABCDEFGHJKLMNPQRSTUVWXYZ') + (New-RandomText 1 'abcdefghijkmnopqrstuvwxyz') + (New-RandomText 1 '23456789') + (New-RandomText 1 '!#%+-=?@_') + (New-RandomText 28 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!#%+-=?@_')
  $secure = ConvertTo-SecureString $password -AsPlainText -Force
  $user = New-LocalUser -Name $name -Password $secure -AccountNeverExpires -PasswordNeverExpires -UserMayNotChangePassword -Description 'Alzabt ISO-1 disposable probe (synthetic)'
  Add-LocalGroupMember -Group 'Users' -Member $name
  $admins = @(Get-LocalGroupMember -Group 'Administrators' | Where-Object { $_.SID -eq $user.SID })
  if ($admins.Count -ne 0) { throw 'ISO probe: account must not be an administrator' }
  $work = Join-Path $env:RUNNER_TEMP ('iso-probe-' + $name)
  New-Item -ItemType Directory -Path $work | Out-Null
  & icacls.exe $work /grant "${name}:(OI)(CI)M" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'ISO probe: cannot grant the work folder' }
  foreach ($g in $Grant) {
    $full = (Resolve-Path -LiteralPath $g).Path
    & icacls.exe $full /grant "${name}:(OI)(CI)RX" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "ISO probe: cannot grant read to $full" }
  }
  $record = [ordered]@{ schema = 'alzabt-iso-probe-v1'; user = $name; sid = $user.SID.Value; password = $password; workDir = $work; grants = @($Grant | ForEach-Object { (Resolve-Path -LiteralPath $_).Path }) }
  $record | ConvertTo-Json | Set-Content -LiteralPath $Credential -Encoding utf8
  & icacls.exe $Credential /inheritance:r /grant:r 'runneradmin:F' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'ISO probe: cannot restrict the credential file' }
  [ordered]@{ created = $name; sid = $user.SID.Value; workDir = $work; administrator = $false } | ConvertTo-Json -Compress
  exit 0
}

# Remove: every step attempted; any leftover is reported and fails the step.
$r = Get-Content -Raw -LiteralPath $Credential | ConvertFrom-Json
if ($r.schema -ne 'alzabt-iso-probe-v1' -or $r.user -notmatch '^aziso[0-9a-f]{8}$') { throw 'ISO probe: unexpected credential record' }
$problems = @()
Get-CimInstance Win32_Process | ForEach-Object {
  $owner = Invoke-CimMethod -InputObject $_ -MethodName GetOwner -ErrorAction SilentlyContinue
  if ($owner -and $owner.User -eq $r.user) { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
try { Remove-LocalUser -Name $r.user } catch { $problems += "user: $($_.Exception.Message)" }
Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $r.sid } | ForEach-Object { try { Remove-CimInstance -InputObject $_ } catch { $problems += "profile: $($_.Exception.Message)" } }
foreach ($g in @($r.grants)) { & icacls.exe $g /remove:g $r.sid | Out-Null; if ($LASTEXITCODE -ne 0) { $problems += "grant: $g" } }
if (Test-Path -LiteralPath $r.workDir) { Remove-Item -LiteralPath $r.workDir -Recurse -Force -ErrorAction SilentlyContinue }
Remove-Item -LiteralPath $Credential -Force
if (Get-LocalUser -Name $r.user -ErrorAction SilentlyContinue) { $problems += 'user still present' }
if (Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $r.sid }) { $problems += 'profile still present' }
if (Test-Path -LiteralPath $r.workDir) { $problems += 'work folder still present' }
[ordered]@{ removed = $r.user; problems = $problems } | ConvertTo-Json -Compress
if ($problems.Count -ne 0) { exit 1 }
exit 0
