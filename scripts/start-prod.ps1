<#
.SYNOPSIS
  AI News Studio — Lanceur Production Windows
.DESCRIPTION
  Vérifie Node.js, ffmpeg, ffprobe et la présence de .env (sans jamais afficher de secrets),
  construit dist/ si nécessaire (ou avec -Rebuild / --rebuild), exécute le smoke test
  (sauf -SkipSmoke), définit NODE_ENV=production et démarre le serveur Node de production.
.EXAMPLE
  .\scripts\start-prod.ps1
  .\scripts\start-prod.ps1 -Rebuild
  .\scripts\start-prod.ps1 --rebuild -SkipSmoke
#>

param(
    [switch]$Rebuild,
    [switch]$SkipSmoke,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$ExtraArgs
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if ($ExtraArgs -contains "--rebuild") {
    $Rebuild = $true
}
if ($ExtraArgs -contains "--skip-smoke") {
    $SkipSmoke = $true
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot

try {
    Write-Host ""
    Write-Host "======================================================" -ForegroundColor Cyan
    Write-Host "       AI NEWS STUDIO — PRODUCTION WINDOWS LAUNCH     " -ForegroundColor Cyan
    Write-Host "======================================================" -ForegroundColor Cyan
    Write-Host ""

    # 1. Check Node.js (>= 20)
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCmd) {
        Write-Host "[ERREUR] Node.js v20+ est requis et introuvable dans PATH." -ForegroundColor Red
        Write-Host "Installez Node.js LTS depuis https://nodejs.org/ puis relancez ce script." -ForegroundColor Yellow
        exit 1
    }
    $nodeVersionRaw = (& node -v).Trim()
    $nodeMajor = [int](($nodeVersionRaw.TrimStart('v') -split '\.')[0])
    if ($nodeMajor -lt 20) {
        Write-Host "[ERREUR] Node.js $nodeVersionRaw détecté ; version 20+ requise (22 LTS recommandée)." -ForegroundColor Red
        exit 1
    }
    Write-Host "[OK] Node.js $nodeVersionRaw" -ForegroundColor Green

    # 2. Check .env presence (NEVER print secret contents)
    $envFile = Join-Path $RepoRoot ".env"
    if (-not (Test-Path $envFile -PathType Leaf)) {
        Write-Host "[ERREUR] Fichier .env manquant à la racine du projet : $envFile" -ForegroundColor Red
        Write-Host "Action requise :" -ForegroundColor Yellow
        Write-Host "  1. Copiez .env.production.example vers .env : Copy-Item .env.production.example .env" -ForegroundColor Yellow
        Write-Host "  2. Renseignez au minimum STUDIO_ACCESS_TOKEN et EXPORT_AUTH_SECRET si le serveur n'est pas limité à 127.0.0.1." -ForegroundColor Yellow
        Write-Host "  3. Ajoutez vos clés médias/actualités facultatives puis relancez .\scripts\start-prod.ps1." -ForegroundColor Yellow
        exit 1
    }
    Write-Host "[OK] Fichier .env détecté (contenu non affiché par sécurité)" -ForegroundColor Green

    # 3. Check ffmpeg and ffprobe (honoring FFMPEG_PATH / FFPROBE_PATH if set in current env)
    $ffmpegBin = if ($env:FFMPEG_PATH -and $env:FFMPEG_PATH.Trim()) { $env:FFMPEG_PATH.Trim() } else { "ffmpeg" }
    $ffprobeBin = if ($env:FFPROBE_PATH -and $env:FFPROBE_PATH.Trim()) {
        $env:FFPROBE_PATH.Trim()
    } elseif ($ffmpegBin -ne "ffmpeg" -and (Split-Path -Parent $ffmpegBin)) {
        Join-Path (Split-Path -Parent $ffmpegBin) ("ffprobe" + [System.IO.Path]::GetExtension($ffmpegBin))
    } else {
        "ffprobe"
    }

    if (-not (Get-Command $ffmpegBin -ErrorAction SilentlyContinue)) {
        Write-Host "[ERREUR] FFmpeg introuvable ($ffmpegBin)." -ForegroundColor Red
        Write-Host "Installez FFmpeg (ex: winget install Gyan.FFmpeg) ou définissez FFMPEG_PATH dans .env." -ForegroundColor Yellow
        exit 1
    }
    if (-not (Get-Command $ffprobeBin -ErrorAction SilentlyContinue)) {
        Write-Host "[ERREUR] FFprobe introuvable ($ffprobeBin)." -ForegroundColor Red
        Write-Host "Vérifiez que ffprobe est installé avec FFmpeg ou définissez FFPROBE_PATH dans .env." -ForegroundColor Yellow
        exit 1
    }
    Write-Host "[OK] FFmpeg & FFprobe disponibles" -ForegroundColor Green

    # 4. Build dist/ if missing or --rebuild / -Rebuild requested
    $distIndex = Join-Path $RepoRoot "dist\index.html"
    if ($Rebuild -or -not (Test-Path $distIndex -PathType Leaf)) {
        Write-Host "[BUILD] Exécution de npm run build..." -ForegroundColor Cyan
        & npm run build
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[ERREUR] Échec du build production (code $LASTEXITCODE)." -ForegroundColor Red
            exit $LASTEXITCODE
        }
    } else {
        Write-Host "[OK] Build dist/ déjà présent (utilisez -Rebuild ou --rebuild pour recompiler)" -ForegroundColor Green
    }

    # 5. Run production smoke suite unless skipped
    if (-not $SkipSmoke) {
        Write-Host "[SMOKE] Exécution de npm run smoke..." -ForegroundColor Cyan
        & npm run smoke
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[ERREUR] Échec du smoke test de production (code $LASTEXITCODE)." -ForegroundColor Red
            exit $LASTEXITCODE
        }
    } else {
        Write-Host "[INFO] Smoke test ignoré (-SkipSmoke)" -ForegroundColor Yellow
    }

    # 6. Launch standalone production HTTP server
    $env:NODE_ENV = "production"
    Write-Host ""
    Write-Host "[START] Démarrage du serveur de production AI News Studio (NODE_ENV=production)..." -ForegroundColor Green
    & node server.ts
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
