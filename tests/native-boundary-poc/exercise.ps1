param([ValidateSet('test','writer','contender')] [string]$Mode='test', [string]$FixtureRoot)
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'NativeHandles.cs')
$all = [uint32]7

function Open-Native([string]$path, [uint32]$access, [uint32]$share, [uint32]$creation=3, [uint32]$flags=0) {
  [NativeHandles]::Open($path, $access, $share, $creation, $flags)
}
function Assert-True($ok, [string]$message) { if (-not $ok) { throw $message } }
function Error-Code($errorRecord) {
  $e = $errorRecord.Exception
  while ($null -ne $e) { if ($e -is [System.ComponentModel.Win32Exception]) { return $e.NativeErrorCode }; $e = $e.InnerException }
  throw $errorRecord
}
function Expect-NativeError([scriptblock]$action, [int[]]$codes, [string]$label) {
  $actual = 0
  try { & $action } catch { $actual = Error-Code $_ }
  if ($codes -notcontains $actual) { throw "$label expected error $($codes -join ',') but got $actual" }
  Write-Output "PASS $label (win32=$actual)"
}
if ($Mode -ne 'test') {
  $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
  $candidate = [IO.Path]::GetFullPath($FixtureRoot).TrimEnd('\')
  if ([IO.Path]::GetDirectoryName($candidate) -ine $temp -or [IO.Path]::GetFileName($candidate) -cnotmatch '^alzabt-native-poc-[0-9a-f]{32}$') { throw 'child requires a synthetic fixture root' }
  $item = Get-Item -LiteralPath $candidate -Force
  if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'child fixture root refused' }
  $File = Join-Path $candidate 'held.txt'
  $Signal = Join-Path $candidate 'writer'
}
if ($Mode -eq 'writer') {
  $h = Open-Native $File ([NativeHandles]::Write) $all ([NativeHandles]::CreateNew)
  try {
    [NativeHandles]::WriteText($h, '123')
    [NativeHandles]::Rewind($h)
    $ready = Open-Native "$Signal.ready" ([NativeHandles]::Write) 0 ([NativeHandles]::CreateNew)
    try { [NativeHandles]::WriteText($ready, 'ready') } finally { $ready.Dispose() }
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while (-not [IO.File]::Exists("$Signal.go")) { if ([DateTime]::UtcNow -gt $deadline) { throw 'writer timeout' }; Start-Sleep -Milliseconds 50 }
    [NativeHandles]::WriteText($h, '999')
  } finally { $h.Dispose() }
  exit 0
}
if ($Mode -eq 'contender') {
  $sid = Open-Native "$File.sid" ([NativeHandles]::Write) 0 ([NativeHandles]::CreateNew)
  try { [NativeHandles]::WriteText($sid, [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) } finally { $sid.Dispose() }
  try { $h = Open-Native $File ([NativeHandles]::Write) $all; $h.Dispose(); exit 2 }
  catch { if ((Error-Code $_) -ne 32) { throw }; exit 0 }
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('alzabt-native-poc-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($root) | Out-Null
$child = $null
try {
  Write-Output "Synthetic fixture: $root"
  Write-Output "Windows: $([Environment]::OSVersion.VersionString); volume: $([IO.DriveInfo]::new([IO.Path]::GetPathRoot($root)).DriveFormat)"
  Write-Output 'Child and parent token user SIDs are checked for equality in the contention test.'
  $f = Join-Path $root 'held.txt'
  $signal = Join-Path $root 'writer'
  $args = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',('"' + $PSCommandPath + '"'),'-Mode','writer','-FixtureRoot',('"' + $root + '"'))
  $child = Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList $args -RedirectStandardOutput (Join-Path $root 'child.out') -RedirectStandardError (Join-Path $root 'child.err')
  $null = $child.Handle
  $deadline = [DateTime]::UtcNow.AddSeconds(25)
  while (-not [IO.File]::Exists("$signal.ready")) { $child.Refresh(); if ($child.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw "writer failed or timed out: $([IO.File]::ReadAllText((Join-Path $root 'child.err')))" }; Start-Sleep -Milliseconds 50 }
  Expect-NativeError { $h = Open-Native $f ([NativeHandles]::Read) ([NativeHandles]::ShareRead); $h.Dispose() } @(32) 'existing writer forces exclusive read admission to refuse'
  [IO.File]::WriteAllText("$signal.go", 'go')
  if (-not $child.WaitForExit(25000) -or $child.ExitCode -ne 0) { throw "writer did not complete (exit=$($child.ExitCode)): $([IO.File]::ReadAllText((Join-Path $root 'child.err')))" }
  Assert-True ([IO.File]::ReadAllText($f) -eq '999') 'pre-existing writer did not retain its write authority'
  Write-Output 'PASS pre-existing writer retains write authority after rejected admission'
  $child = $null
  $h = Open-Native $f ([NativeHandles]::Read) ([NativeHandles]::ShareRead)
  try {
    Assert-True ([NativeHandles]::ReadText($h) -eq '999') 'bound read mismatch'
    $args = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',('"' + $PSCommandPath + '"'),'-Mode','contender','-FixtureRoot',('"' + $root + '"'))
    $child = Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList $args -RedirectStandardOutput (Join-Path $root 'contender.out') -RedirectStandardError (Join-Path $root 'contender.err')
    $null = $child.Handle
    if (-not $child.WaitForExit(25000) -or $child.ExitCode -ne 0) { throw "cross-process contender unexpected exit $($child.ExitCode)" }
    $child = $null
    Assert-True ([IO.File]::ReadAllText("$f.sid") -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) 'child SID mismatch'
    [NativeHandles]::Rewind($h)
    Assert-True ([NativeHandles]::ReadText($h) -eq '999') 'bound content changed after attempted competing write'
    Write-Output 'PASS retained read handle excludes later same-SID write open in child'
    Write-Output 'PASS same retained file handle reads identical bytes after competing open'
  } finally { $h.Dispose() }
  $fresh = Join-Path $root 'exclusive.txt'
  $h = Open-Native $fresh ([NativeHandles]::Write) 0 ([NativeHandles]::CreateNew)
  try {
    [NativeHandles]::WriteText($h, 'created')
    Expect-NativeError { $h2 = Open-Native $fresh ([NativeHandles]::Write) $all ([NativeHandles]::CreateNew); $h2.Dispose() } @(80,183) 'CREATE_NEW collision preserves object'
  } finally { $h.Dispose() }
  Assert-True ([IO.File]::ReadAllText($fresh) -eq 'created') 'exclusive file changed'

  $parent = Open-Native $root ([NativeHandles]::Read) ([NativeHandles]::ShareRead -bor [NativeHandles]::ShareWrite) 3 ([NativeHandles]::BackupSemantics -bor [NativeHandles]::OpenReparsePoint)
  try {
    $tag = [NativeHandles]::Tag($parent)
    Assert-True (($tag.Attributes -band 0x400) -eq 0) 'fixture parent unexpectedly reparse'
    Write-Output "PASS opened parent is non-reparse (attributes=$($tag.Attributes), tag=$($tag.Tag))"
    foreach ($kind in @('file','directory')) {
      $src = Join-Path $root "src-$kind"; $dst = Join-Path $root "dst-$kind"; $newName = "published-$kind"
      if ($kind -eq 'file') { [IO.File]::WriteAllText($src,'source'); [IO.File]::WriteAllText($dst,'existing') }
      else { [IO.Directory]::CreateDirectory($src) | Out-Null; [IO.Directory]::CreateDirectory($dst) | Out-Null; [IO.File]::WriteAllText((Join-Path $dst 'sentinel'),'existing') }
      $flags = if ($kind -eq 'directory') { [NativeHandles]::BackupSemantics } else { 0 }
      $source = Open-Native $src ([NativeHandles]::Delete) $all 3 $flags
      try {
        Expect-NativeError { [NativeHandles]::RenameNoReplace($source,$parent,"dst-$kind") } @(87) "handle-relative $kind rename attempt returned invalid parameter"
        Expect-NativeError { [NativeHandles]::RenameAbsoluteNoReplace($source,$dst) } @(80,183) "absolute-path $kind rename refuses collision"
        if ($kind -eq 'directory') {
          Assert-True ([IO.Directory]::Exists($src) -and [IO.File]::Exists((Join-Path $dst 'sentinel'))) 'directory collision altered fixtures'
          $empty = Join-Path $root 'empty-destination'; [IO.Directory]::CreateDirectory($empty) | Out-Null
          Expect-NativeError { [NativeHandles]::RenameAbsoluteNoReplace($source,$empty) } @(80,183) 'directory rename refuses empty directory collision'
          $fileDestination = Join-Path $root 'file-destination'; [IO.File]::WriteAllText($fileDestination, 'keep')
          Expect-NativeError { [NativeHandles]::RenameAbsoluteNoReplace($source,$fileDestination) } @(80,183) 'directory rename refuses file collision'
          Assert-True ([IO.File]::ReadAllText($fileDestination) -eq 'keep') 'file collision altered fixture'
        }
        [NativeHandles]::RenameAbsoluteNoReplace($source,(Join-Path $root $newName))
        Assert-True (Test-Path -LiteralPath (Join-Path $root $newName)) "$kind rename missing output"
        Assert-True (Test-Path -LiteralPath $dst) "$kind collision destination lost"
        if ($kind -eq 'file') { Assert-True ([IO.File]::ReadAllText($dst) -eq 'existing') 'collision file changed' }
        else { Assert-True ([IO.File]::ReadAllText((Join-Path $dst 'sentinel')) -eq 'existing') 'collision directory changed' }
        Write-Output "PASS absolute-path $kind rename succeeds to absent name and preserves collision"
      } finally { $source.Dispose() }
    }
  } finally { $parent.Dispose() }
  $lockedDir = Join-Path $root 'locked-parent'; $movedDir = Join-Path $root 'moved-parent'
  [IO.Directory]::CreateDirectory($lockedDir) | Out-Null
  $lockedHandle = Open-Native $lockedDir ([NativeHandles]::Read) ([NativeHandles]::ShareRead -bor [NativeHandles]::ShareWrite) 3 ([NativeHandles]::BackupSemantics -bor [NativeHandles]::OpenReparsePoint)
  try { Expect-NativeError { [NativeHandles]::MoveNoReplace($lockedDir,$movedDir) } @(32) 'retained directory blocks rename without delete sharing' } finally { $lockedHandle.Dispose() }
  [NativeHandles]::MoveNoReplace($lockedDir,$movedDir)
  Assert-True ([IO.Directory]::Exists($movedDir) -and -not [IO.Directory]::Exists($lockedDir)) 'directory rename control failed'
  Write-Output 'PASS same directory rename succeeds after handle closes'
  $target = Join-Path $root 'target'; $junction = Join-Path $root 'junction'
  [IO.Directory]::CreateDirectory($target) | Out-Null
  New-Item -ItemType Junction -Path $junction -Target $target | Out-Null
  $jh = Open-Native $junction ([NativeHandles]::Read) $all 3 ([NativeHandles]::BackupSemantics -bor [NativeHandles]::OpenReparsePoint)
  try { $tag = [NativeHandles]::Tag($jh); Assert-True (($tag.Attributes -band 0x400) -ne 0 -and $tag.Tag -ne 0) 'junction not identified'; Write-Output "PASS opened junction identified as reparse (tag=$($tag.Tag))" } finally { $jh.Dispose() }
  Write-Output 'All synthetic assertions passed.'
} finally {
  if ($null -ne $child) { $child.Refresh(); if (-not $child.HasExited) { $child.Kill(); $child.WaitForExit() } }
  Write-Output "Synthetic fixture retained without recursive cleanup: $root"
}
