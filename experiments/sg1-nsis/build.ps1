param([Parameter(Mandatory=$true)][string]$Makensis)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$output = Join-Path $root 'release'
New-Item -ItemType Directory -Force -Path $output | Out-Null
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:exe /optimize+ /out:"$output\sg1-prototype-helper.exe" "$PSScriptRoot\Prototype.cs" "$PSScriptRoot\Completion.cs" "$PSScriptRoot\Eligibility.cs"
if ($LASTEXITCODE -ne 0) { throw 'C# prototype compilation failed' }
Copy-Item -LiteralPath "$output\sg1-prototype-helper.exe" -Destination "$output\Uninstall.exe" -Force
Push-Location $PSScriptRoot
try {
  & $Makensis /V4 setup.nsi
  if ($LASTEXITCODE -ne 0) { throw 'NSIS compilation failed' }
} finally { Pop-Location }
Get-FileHash -Algorithm SHA256 (Join-Path $output 'sg1-prototype-helper.exe'), (Join-Path $output 'Uninstall.exe'), (Join-Path $output 'sg1-prototype-setup.exe')
