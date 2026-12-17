<#
Master CI pilot R2 — ISO probe job helpers (dot-sourced by the iso-probe job; Windows PowerShell 5.1 and PowerShell 7).
Review fixes before pilot R2 (management conditional authorization, 2026-12-17):
  1. Paths are resolved and existence-checked, then passed as ONE quoted -EncodedCommand with a genuine -Grant array.
  2. Exit status never comes from a possibly stale $LASTEXITCODE: the inner command presets a sentinel (99),
     catches terminating errors (97) and treats "script ended without exit" as failure (98); the outer reads the
     child PROCESS exit code from Start-Process.
  3. Receipts are explicit JSON files; the summarizer fails closed on any missing or malformed one.
  4. No password is ever written by these helpers; Invoke-SecretScan proves it is absent from the evidence.
  5. Residue is checked by name pattern, by the provisioned SID (account, profile) and on every granted path (ACEs).
#>

function ConvertTo-ProbeQuoted([string]$s) { "'" + ($s -replace "'", "''") + "'" }

function Resolve-ProbeDirectory([string]$p) {
  if ([string]::IsNullOrWhiteSpace($p)) { throw 'ISO CI: empty path' }
  $full = (Resolve-Path -LiteralPath $p -ErrorAction Stop).ProviderPath
  if (-not (Test-Path -LiteralPath $full -PathType Container)) { throw "ISO CI: not a directory: $full" }
  if (-not [IO.Path]::IsPathRooted($full)) { throw "ISO CI: not absolute: $full" }
  $full
}

# Runs `& <script> <arguments>` in a fresh Windows PowerShell 5.1 and returns the PROCESS exit code.
function Invoke-ProbeScript([string]$Script, [string]$Arguments, [string]$LogBase) {
  $inner = "`$ErrorActionPreference='Stop'; `$global:LASTEXITCODE = 99; try { & $(ConvertTo-ProbeQuoted $Script) $Arguments; if (`$null -eq `$LASTEXITCODE) { exit 98 }; exit `$LASTEXITCODE } catch { [Console]::Error.WriteLine('TERMINATING: ' + `$_.Exception.Message); exit 97 }"
  Set-Content -LiteralPath "$LogBase.command.txt" -Value $inner -Encoding utf8
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($inner))
  $p = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc) -NoNewWindow -PassThru -RedirectStandardOutput "$LogBase.stdout.txt" -RedirectStandardError "$LogBase.stderr.txt"
  # Read the handle immediately: without it, Start-Process -PassThru -NoNewWindow can report ExitCode as $null
  # (measured locally in the R2 review: every case came back null before this line existed).
  $null = $p.Handle
  $p.WaitForExit()
  $code = $p.ExitCode
  if ($null -eq $code) { $code = 96 }
  Set-Content -LiteralPath "$LogBase.exit.txt" -Value $code
  $code
}

# Success is NEVER the exit code alone (an earlier native command inside the script can leave $LASTEXITCODE at 0
# when a script ends without `exit` — measured in the R2 review). Callers require exit 0 AND a positive JSON result.
function Test-ProbePositive($Code, $Result) { ($Code -eq 0) -and ($null -ne $Result) -and ($Result.ok -eq $true) }

# The LAST line of stdout that parses as a JSON object, or $null.
function Read-ProbeResult([string]$LogBase) {
  $lines = @(Get-Content -LiteralPath "$LogBase.stdout.txt" -ErrorAction SilentlyContinue | Where-Object { $_ -match '^\s*\{' })
  for ($i = $lines.Count - 1; $i -ge 0; $i--) { try { return ($lines[$i] | ConvertFrom-Json) } catch { } }
  $null
}

function Test-ProbeAce([string]$Path, [string]$Sid) {
  if (-not (Test-Path -LiteralPath $Path)) { return $false }
  @((Get-Acl -LiteralPath $Path).Access | Where-Object {
      try { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq $Sid } catch { $false } }).Count -ne 0
}

function Get-ProbeResidue([string]$Name, [string]$Sid, [string[]]$GrantPaths, [string]$Credential) {
  $byPattern = @(Get-LocalUser | Where-Object { $_.Name -match '^aziso[0-9a-f]{8}$' } | ForEach-Object Name)
  $profilesByPattern = @(Get-CimInstance Win32_UserProfile | Where-Object { $_.LocalPath -match '\\aziso[0-9a-f]{8}(\.|$)' } | ForEach-Object LocalPath)
  $r = [ordered]@{
    probeUsersByPattern = $byPattern
    probeProfilesByPattern = $profilesByPattern
    credentialFile = (Test-Path -LiteralPath $Credential)
    credentialTemp = (Test-Path -LiteralPath "$Credential.tmp")
    sid = $Sid
    userBySid = $false; profileBySid = $false; acesBySid = @()
  }
  if ($Sid) {
    $r.userBySid = [bool](Get-LocalUser -SID $Sid -ErrorAction SilentlyContinue)
    $r.profileBySid = [bool](Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $Sid })
    $r.acesBySid = @($GrantPaths | Where-Object { $_ -and (Test-ProbeAce $_ $Sid) })
  }
  $r.clean = ($byPattern.Count -eq 0 -and $profilesByPattern.Count -eq 0 -and -not $r.credentialFile -and -not $r.credentialTemp -and -not $r.userBySid -and -not $r.profileBySid -and $r.acesBySid.Count -eq 0)
  $r
}

# Proves the secret is absent from every evidence file WITHOUT ever writing it anywhere.
function Invoke-SecretScan([string]$Secret, [string]$Dir) {
  if ([string]::IsNullOrEmpty($Secret)) { return [ordered]@{ clean = $false; filesScanned = 0; matches = @(); note = 'no secret available to scan for' } }
  $files = @(Get-ChildItem -LiteralPath $Dir -Recurse -File)
  $hits = @()
  foreach ($f in $files) {
    $text = [IO.File]::ReadAllText($f.FullName)
    if ($text.Contains($Secret)) { $hits += $f.Name }
  }
  [ordered]@{ clean = ($hits.Count -eq 0); filesScanned = $files.Count; matches = $hits }
}
