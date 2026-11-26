# Launch the speech engine (FastAPI + built React UI) on http://127.0.0.1:8765
# Usage: powershell -ExecutionPolicy Bypass -File scripts\launch.ps1 [-Dev] [-NoBrowser]
#   -Dev : also start the Vite dev server on http://127.0.0.1:5173 (hot reload, proxies to the backend)
param([switch]$Dev, [switch]$NoBrowser, [int]$Port = 8765)
$root = Split-Path -Parent $PSScriptRoot
$vpy = Join-Path $root ".venv\Scripts\python.exe"
if (-not (Test-Path $vpy)) { throw "Run scripts\setup.ps1 first (.venv not found)." }
if (-not (Test-Path (Join-Path $root "frontend\dist\index.html")) -and -not $Dev) {
  Write-Host "Frontend not built - building..."; Push-Location (Join-Path $root "frontend"); npm.cmd run build; Pop-Location
}
$env:PYTHONIOENCODING = "utf-8"
$backend = Start-Process -FilePath $vpy -ArgumentList "-m", "uvicorn", "server.app:app", "--host", "127.0.0.1", "--port", $Port `
  -WorkingDirectory (Join-Path $root "backend") -PassThru -NoNewWindow
Write-Host "Backend PID $($backend.Id) starting on http://127.0.0.1:$Port"
for ($i = 0; $i -lt 60; $i++) {
  try { Invoke-RestMethod "http://127.0.0.1:$Port/api/health" -TimeoutSec 1 | Out-Null; break } catch { Start-Sleep -Milliseconds 500 }
}
$url = "http://127.0.0.1:$Port"
if ($Dev) {
  # npm.cmd (not npm.ps1) so it works when PowerShell script execution is disabled
  Start-Process -FilePath "npm.cmd" -ArgumentList "run", "dev" -WorkingDirectory (Join-Path $root "frontend") -NoNewWindow
  $url = "http://127.0.0.1:5173"
}
Write-Host "Open $url  (Ctrl+C to stop)" -ForegroundColor Green
if (-not $NoBrowser) { Start-Process $url }
try { Wait-Process -Id $backend.Id } finally { if (-not $backend.HasExited) { Stop-Process -Id $backend.Id -Force } }
