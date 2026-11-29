param(
  [string]$BackendUrl = 'https://telegram-g2-backend.onrender.com'
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

function Verify-Last([string]$Stage) {
  if ($LASTEXITCODE -ne 0) { throw "$Stage FAILED (exit $LASTEXITCODE). No final package." }
}

try {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Install Node.js 22+ before running this script.' }
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'npm not available.' }
  if (-not (Get-Command npx -ErrorAction SilentlyContinue)) { throw 'npx not available.' }

  $parsed = [uri]$BackendUrl
  $origin = $parsed.GetLeftPart([System.UriPartial]::Authority).TrimEnd('/')
  if ($parsed.Scheme -ne 'https' -or $origin -ne $BackendUrl.TrimEnd('/')) {
    throw 'Production backend must be an HTTPS origin without path or query.'
  }
  if ($origin -ne 'https://telegram-g2-backend.onrender.com') {
    throw 'Unexpected backend origin. This kit is restricted to the verified G2 backend.'
  }

  Write-Host '[1/6] Validating the exact G2 backend origin...' -ForegroundColor Cyan
  $manifest = Get-Content -LiteralPath '.\app.json' -Raw | ConvertFrom-Json
  $network = @($manifest.permissions | Where-Object { $_.name -eq 'network' })
  if ($network.Count -ne 1) { throw 'Exactly one network permission required.' }
  $network[0].whitelist = @('http://127.0.0.1:3000','http://localhost:3000',$origin)
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'app.json'), ($manifest | ConvertTo-Json -Depth 20), $utf8)
  $env:VITE_BACKEND_URL = $origin

  Write-Host '[2/6] Installing pinned npm dependencies; no global changes...' -ForegroundColor Cyan
  npm ci --include=dev --no-audit --no-fund
  Verify-Last 'npm ci'

  Write-Host '[3/6] Running all project tests...' -ForegroundColor Cyan
  npm test
  Verify-Last 'npm test'

  Write-Host '[4/6] Building production frontend for G2 HTTPS...' -ForegroundColor Cyan
  npm run build
  Verify-Last 'npm run build'
  if (-not (Test-Path -LiteralPath '.\dist\index.html')) { throw 'dist/index.html missing after build' }

  Write-Host '[5/6] Packing with official EvenHub CLI (SDK 0.0.14)...' -ForegroundColor Cyan
  $filename = 'MEGALAB_HEADS_UP_G2_HTTPS_27NOV2026.ehpk'
  if (Test-Path -LiteralPath $filename) { Remove-Item -LiteralPath $filename -Force }
  npx --no-install evenhub pack app.json dist --sdk-ver 0.0.14 -o $filename
  Verify-Last 'EvenHub pack'

  Write-Host '[6/6] Verifying output magic, size and SHA-256...' -ForegroundColor Cyan
  if (-not (Test-Path -LiteralPath $filename)) { throw 'Output EHPK not present' }
  $path = Join-Path $PSScriptRoot $filename
  $bytes = [IO.File]::ReadAllBytes($path)
  if ($bytes.Length -le 1000 -or [Text.Encoding]::ASCII.GetString($bytes,0,4) -ne 'EHPK') {
    throw 'Output is not an EHPK package or is unexpectedly small'
  }
  $digest = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
  $report = @(
    'MEGALAB HEADS UP G2 - PACKAGE BUILT (NOT YET SUBMITTED)',
    "UTC: $([DateTime]::UtcNow.ToString('u'))",
    "Backend: $origin",
    "Filename: $filename",
    "Size bytes: $($bytes.Length)",
    "SHA256: $digest",
    'npm ci: PASS',
    'npm test: PASS',
    'vite and tsc build: PASS',
    'official EvenHub CLI pack: PASS',
    'Still pending: EvenHub runtime demo, video, public repo, DoraHacks submission receipt',
    'This package intentionally contains NO Telegram or backend access token.'
  )
  $report | Out-File -FilePath 'BUILD_RECEIPT_G2.txt' -Encoding UTF8
  Write-Host "SUCCESS. Package: $path" -ForegroundColor Green
  Write-Host "SHA256: $digest" -ForegroundColor Green
  Write-Host 'No official contest submission has been made.' -ForegroundColor Yellow
} catch {
  Write-Host "BUILD FAILED: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
