# Shared M5 job setup and checks, dot-sourced at the candidate checkout root.
# Caller sets $EV and $ErrorActionPreference before loading.
# Keep $EV, $HEAD, $tree, $VAL and functions in the caller scope; the original
# checks deliberately follow Push-Location into disposable or frozen worktrees.
New-Item -ItemType Directory -Path $EV | Out-Null
$HEAD = (git rev-parse HEAD).Trim(); if ($LASTEXITCODE -ne 0 -or $HEAD -cne $env:GITHUB_SHA) { throw 'Source identity mismatch' }
$tree = (git rev-parse 'HEAD^{tree}').Trim(); if ($LASTEXITCODE -ne 0) { throw 'Tree unavailable' }
[ordered]@{commit=$HEAD; tree=$tree; runId=$env:GITHUB_RUN_ID; attempt=$env:GITHUB_RUN_ATTEMPT; image=$env:ImageVersion; node=(node --version)} | ConvertTo-Json | Set-Content -Encoding utf8 "$EV/identity.json"
$VAL = Join-Path $PWD 'validation/m5'
$env:EXPECT_LEDGER = "$EV/expectations.jsonl"
function Assert-Lock {
  if ((Get-FileHash -LiteralPath package-lock.json -Algorithm SHA256).Hash.ToLowerInvariant() -cne $env:APPROVED_LOCK_SHA256) { throw 'Approved lock mismatch' }
  git diff --exit-code -- package.json package-lock.json; if ($LASTEXITCODE -ne 0) { throw 'Dependency input drift' }
}
function Install-Checked([switch]$Pure) {
  Assert-Lock
  if ($Pure) { npm ci --ignore-scripts *>&1 | Tee-Object "$EV/npm-ci.log" } else { npm ci *>&1 | Tee-Object "$EV/npm-ci.log" }
  if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
  Assert-Lock
}
function Run-Focused($Files, $Counts, $Label) {
  $Files | Set-Content -Encoding utf8 "$EV/$Label.files.txt"
  $Report = "$EV/$Label.json"
  npx --no-install vitest run @Files --reporter=verbose --reporter=json "--outputFile.json=$Report" *>&1 | Tee-Object "$EV/$Label.log"
  $rc = $LASTEXITCODE
  node validation/integration/check-report.cjs $Report "$EV/$Label.files.txt"; $check = $LASTEXITCODE
  node "$VAL/scripts/check-vitest.cjs" $Report $Label @Counts; $countsCheck = $LASTEXITCODE
  if ($rc -or $check -or $countsCheck) { throw "Focused M5 checks failed: $Label" }
}
function Assert-Clean {
  Assert-Lock
  $dirty = git status --porcelain --untracked-files=no
  if ($LASTEXITCODE -ne 0 -or $dirty) { throw 'Tracked source changed during validation' }
}
