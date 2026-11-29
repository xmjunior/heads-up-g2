$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

$preflightScript = Join-Path $root 'scripts\preflight.cjs'
if (Test-Path -LiteralPath $preflightScript) {
    Write-Host '[0/3] Running preflight checks (config, ports, services)...' -ForegroundColor Cyan
    & node $preflightScript '--mode=sim' '--no-network'
    if ($LASTEXITCODE -ne 0) {
        Write-Error 'Preflight check failed. Resolve the FAIL item(s) above before launching the simulator.'
        exit 6
    }
}

Write-Host '[2/3] Checking that port 5173 is free...' -ForegroundColor Cyan
$listeners = @(Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue)
if ($listeners.Count -gt 0) {
    $pids = ($listeners | Select-Object -ExpandProperty OwningProcess -Unique) -join ', '
    Write-Error "Port 5173 is already occupied by PID(s) $pids. Close the previous G2/Vite window first; this launcher will not attach to an unknown or stale server."
    exit 2
}

Write-Host '[2/3] Opening a dedicated Vite window using the extracted folder as its working directory...' -ForegroundColor Cyan
$viteArgs = '/d /k "npm run dev -- --host 127.0.0.1 --strictPort"'
$viteWindow = Start-Process -FilePath $env:ComSpec -ArgumentList $viteArgs -WorkingDirectory $root -PassThru

$deadline = (Get-Date).AddSeconds(60)
$ready = $false
while ((Get-Date) -lt $deadline) {
    if ($viteWindow.HasExited) {
        Write-Error "Vite console closed before becoming ready (exit $($viteWindow.ExitCode)). Read the separate Vite window; the simulator was not launched."
        exit 3
    }
    try {
        $response = Invoke-WebRequest -Uri 'http://127.0.0.1:5173/' -UseBasicParsing -TimeoutSec 2
        if ($response.StatusCode -eq 200 -and $response.Content -match 'Telegram G2' -and $response.Content -match '/src/main.ts') {
            $ready = $true
            break
        }
    } catch {
        # Vite can need a few seconds to initialize after npm starts.
    }
    Start-Sleep -Seconds 1
}

if (-not $ready) {
    Write-Error 'Vite did not serve the expected Telegram G2 index.html within 60 seconds. The Vite window remains open so its actual error can be read. No simulator was started.'
    exit 4
}

Write-Host '[3/3] Vite is serving the exact Telegram G2 page. Launching the official simulator...' -ForegroundColor Green
$simulator = Join-Path $root 'node_modules\.bin\evenhub-simulator.cmd'
if (-not (Test-Path -LiteralPath $simulator)) {
    Write-Error 'The project-local EvenHub simulator command is missing.'
    exit 5
}
& $simulator 'http://127.0.0.1:5173' '--automation-port' '9898'
$simExit = $LASTEXITCODE
if ($simExit -ne 0) {
    Write-Error "EvenHub simulator exited with code $simExit. Vite remains open for diagnosis."
}
exit $simExit
