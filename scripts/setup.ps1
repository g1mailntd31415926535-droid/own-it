# One-time Windows setup: isolated venv, Python deps, models, translation conversion, frontend build.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 [-SkipVinAI] [-SkipBenchData]
param([switch]$SkipVinAI = $true, [switch]$SkipBenchData)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Step($m) { Write-Host "`n==> $m" -ForegroundColor Cyan }

Step "Checking prerequisites"
$py = (Get-Command python -ErrorAction SilentlyContinue)
if (-not $py) { throw "Python 3.11-3.12 is required (python.org). Not found on PATH." }
python --version
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw "Node.js 20+ is required (nodejs.org)." }
node --version

Step "Creating virtual environment .venv"
if (-not (Test-Path .venv)) { python -m venv .venv }
$vpy = Join-Path $root ".venv\Scripts\python.exe"
& $vpy -m pip install --upgrade pip --timeout 120
& $vpy -m pip install -r requirements.txt --timeout 120 --retries 10

Step "Downloading models (faster-whisper + OpenVINO INT8 tiny/base/small, Kokoro-82M examiner voice)"
& $vpy scripts\download_models.py --groups fw,ov,tts

Step "Converting OPUS-MT translation models to CTranslate2 INT8 (one-time; needs CPU torch)"
if (-not (Test-Path models\translation\opus-mt-vi-en\model.bin)) {
  & $vpy -m pip install -r requirements-convert.txt --index-url https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple --timeout 120 --retries 10
  if ($SkipVinAI) { & $vpy scripts\convert_translation_models.py } else { & $vpy scripts\convert_translation_models.py --vinai }
}

if (-not $SkipBenchData) {
  Step "Downloading benchmark speech samples (FLEURS dev, CC-BY-4.0)"
  if (-not (Test-Path data\fleurs\vi_vn\manifest.jsonl)) { & $vpy benchmarks\download_samples.py --n 40 }
  if (-not (Test-Path data\fleurs\parallel.json)) { Push-Location benchmarks; & $vpy make_parallel.py 200; Pop-Location }
  if (-not (Test-Path data\tts_technical\manifest.jsonl)) { powershell -ExecutionPolicy Bypass -File benchmarks\make_tts_technical.ps1 }
}

Step "Building frontend"
Push-Location frontend
npm.cmd install --no-fund --no-audit
npm.cmd run build
Pop-Location

Step "Local AI (optional, free)"
if (Get-Command ollama -ErrorAction SilentlyContinue) {
  Write-Host "Ollama found. Installed models:"; ollama list
  Write-Host "If none is listed, a small model works as fallback:  ollama pull qwen2.5:3b"
} else { Write-Host "Ollama not found (optional). Install from https://ollama.com for an offline AI fallback." }
if (-not (Test-Path .env)) { Copy-Item .env.example .env; Write-Host "Created .env from .env.example - add your free Gemini key there or in Settings." }
Push-Location frontend
Pop-Location

Write-Host "`nSetup complete. Launch with:  powershell -ExecutionPolicy Bypass -File scripts\launch.ps1" -ForegroundColor Green
