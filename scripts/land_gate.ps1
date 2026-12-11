<#
codwen-standard land gate - the command `agentq land` runs before it merges this repository.

It mirrors what CI enforces: the catalog validates, the facet checks run against the
repo itself (the same command a consumer runs), and the test suite passes. Those three
are what a bad release would break, and all three are cheap enough for a land slot.

Set CODWEN_SKIP_LAND_GATE=1 to skip (documentation-only lands).

Declared in the agentq config as landGate.standard. Exit non-zero to block the land.
#>
$ErrorActionPreference = 'Continue'
Set-Location (git rev-parse --show-toplevel)

if ($env:CODWEN_SKIP_LAND_GATE -eq '1') {
  Write-Host 'land_gate: skipped by CODWEN_SKIP_LAND_GATE'
  exit 0
}

Write-Host 'land_gate: node bin/codwen.mjs validate --root .'
& node bin/codwen.mjs validate --root .
if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine('land_gate: validate failed')
  exit 1
}

Write-Host 'land_gate: node bin/codwen.mjs check --root .'
& node bin/codwen.mjs check --root .
if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine('land_gate: check failed')
  exit 1
}

Write-Host 'land_gate: npm test'
& npm test
if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine('land_gate: tests failed')
  exit 1
}

Write-Host 'land_gate: OK'
exit 0
