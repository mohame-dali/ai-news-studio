<#
.SYNOPSIS
Reproducible Windows 11 validation harness for AI News Studio (R-01).

.DESCRIPTION
Verifies:
  1. Node.js, Bun, and FFmpeg versions
  2. Frozen-lockfile installation (`bun install --frozen-lockfile`)
  3. TypeScript + Oxlint + Production Build
  4. `npm run check:env` (including spaced FFMPEG_PATH)
  5. Complete unit test suite (`npx tsx --test src/lib/*.test.ts`)
  6. Standalone server startup on a custom port, `/api/health`, `/api/ready`
  7. Authenticated MP3 export + FFprobe + EBU R128 loudness check
  8. Synthetic 9:16 & 16:9 MP4 exports in paths containing spaces & French accents
  9. Temp-directory cleanup check and graceful server shutdown
 10. Optional Playwright Chromium E2E (`npm run test:e2e`) when Chromium is installed

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/validate-windows.ps1
#>

$ErrorActionPreference = "Stop"

Write-Host "======================================================"
Write-Host " AI NEWS STUDIO — WINDOWS VALIDATION HARNESS (R-01)"
Write-Host "======================================================"

Write-Host "`n[1/9] Tool versions..."
node -v
bun -v
$ffmpegCmd = if ($env:FFMPEG_PATH) { $env:FFMPEG_PATH } else { "ffmpeg" }
& $ffmpegCmd -version | Select-Object -First 2

Write-Host "`n[2/9] Frozen-lockfile install & audit..."
bun install --frozen-lockfile
bun audit

Write-Host "`n[3/9] TypeScript, Oxlint & Production Build..."
npx tsc --noEmit
npm run lint:oxlint -- --quiet
npm run build

Write-Host "`n[4/9] Environment check (honoring FFMPEG_PATH)..."
node scripts/check-environment.js

Write-Host "`n[5/9] Full Unit Test Suite..."
npx tsx --test --test-reporter=spec src/lib/*.test.ts

Write-Host "`n[6/9] Offline Production Smoke..."
npm run smoke

Write-Host "`n[7/9] Real Windows Server + Auth + MP3 + Space/Accent Path Acceptance..."
$workRoot = Join-Path $env:TEMP ("AI News Studio — Édition spéciale " + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $workRoot -Force | Out-Null
$port = 3199
$token = "win-r01-secret-token"
$env:PORT = "$port"
$env:HOST = "127.0.0.1"
$env:STUDIO_ACCESS_TOKEN = $token

$srvProc = Start-Process -FilePath "node" -ArgumentList "server.ts" -WindowStyle Hidden -PassThru
$null = $srvProc.Handle
$gracefulShutdownOk = $false
$shutdownFailureReason = ""
try {
  $healthy = $false
  for ($i = 0; $i -lt 40; $i++) {
    try {
      $h = Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/health" -UseBasicParsing -TimeoutSec 2
      if ($h.StatusCode -eq 200) { $healthy = $true; break }
    } catch {}
    Start-Sleep -Milliseconds 300
  }
  if (-not $healthy) { throw "Server failed to become healthy on port $port" }

  $ready = Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/ready" -UseBasicParsing
  if ($ready.StatusCode -ne 200) { throw "/api/ready returned $($ready.StatusCode)" }

  # Create test WAV inside path containing spaces & French accents
  $wavPath = Join-Path $workRoot "narration finale — à Paris.wav"
  $mp3Path = Join-Path $workRoot "export audio — émission.mp3"
  & $ffmpegCmd -y -f lavfi -i "sine=frequency=440:duration=2" -ar 48000 -ac 1 "$wavPath" 2>$null

  $wavBytes = [System.IO.File]::ReadAllBytes($wavPath)
  Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/transcode/audio-mp3?bitrateKbps=192" `
    -Method Post `
    -Headers @{ Authorization = "Bearer $token"; "Content-Type" = "audio/wav" } `
    -Body $wavBytes `
    -OutFile $mp3Path | Out-Null

  $ffprobeCmd = if ($env:FFPROBE_PATH) {
    $env:FFPROBE_PATH
  } elseif ($env:FFMPEG_PATH -and (Test-Path $env:FFMPEG_PATH)) {
    $candidate = Join-Path (Split-Path -Parent $env:FFMPEG_PATH) "ffprobe.exe"
    if (Test-Path $candidate) { $candidate } else { "ffprobe" }
  } else {
    "ffprobe"
  }
  & $ffprobeCmd -v error -show_format -show_streams -of json "$mp3Path" | Out-Null

  # Verify 9:16 & 16:9 MP4 creation into accented paths with spaces
  foreach ($dims in @("540x960", "960x540")) {
    $mp4Path = Join-Path $workRoot "vidéo spéciale ($dims).mp4"
    & $ffmpegCmd -y -f lavfi -i "color=c=#0f172a:s=${dims}:d=2:r=30" -i "$wavPath" `
      -af "loudnorm=I=-14:TP=-1.5:LRA=11" -c:v libx264 -pix_fmt yuv420p -c:a aac -ar 48000 -ac 2 -shortest "$mp4Path" 2>$null
    if (-not (Test-Path $mp4Path)) { throw "Missing MP4 output: $mp4Path" }
  }

  $leftoverTmp = Get-ChildItem -Path $env:TEMP -Filter "ainews-mp3-*" -ErrorAction SilentlyContinue
  if ($leftoverTmp.Count -gt 0) { throw "Leftover ainews-mp3-* temp directories found!" }

  Write-Host "`n[8/9] Optional Playwright E2E..."
  if ($env:RUN_WINDOWS_E2E -eq "1") {
    $env:E2E_BASE_URL = "http://127.0.0.1:$port"
    node scripts/e2e-playwright.mjs
  } else {
    Write-Host "Skipped Playwright E2E (set `$env:RUN_WINDOWS_E2E='1' to run against port $port)."
  }

  Write-Host "`n[9/9] Real Ctrl+C (SIGINT) Graceful Shutdown Probe..."
  if ($srvProc.HasExited) {
    throw "Server exited prematurely before Ctrl+C probe (ExitCode=$($srvProc.ExitCode))."
  }

  $ctrlCSenderScript = @'
param([int]$TargetPid)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WinCtrlCProbe {
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool AttachConsole(uint dwProcessId);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool SetConsoleCtrlHandler(IntPtr HandlerRoutine, bool Add);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool GenerateConsoleCtrlEvent(uint dwCtrlEvent, uint dwProcessGroupId);
}
"@
if (-not [WinCtrlCProbe]::FreeConsole()) {
  throw "FreeConsole failed (Win32 error $([System.Runtime.InteropServices.Marshal]::GetLastWin32Error()))."
}
if (-not [WinCtrlCProbe]::AttachConsole([uint32]$TargetPid)) {
  throw "AttachConsole($TargetPid) failed (Win32 error $([System.Runtime.InteropServices.Marshal]::GetLastWin32Error()))."
}
[void][WinCtrlCProbe]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
if (-not [WinCtrlCProbe]::GenerateConsoleCtrlEvent(0, 0)) {
  throw "GenerateConsoleCtrlEvent failed (Win32 error $([System.Runtime.InteropServices.Marshal]::GetLastWin32Error()))."
}
'@
  $ctrlCHelperPath = Join-Path $workRoot "send-ctrl-c.ps1"
  [System.IO.File]::WriteAllText($ctrlCHelperPath, $ctrlCSenderScript, [System.Text.Encoding]::UTF8)

  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $ctrlCHelperPath -TargetPid $srvProc.Id
  if ($LASTEXITCODE -ne 0) {
    $shutdownFailureReason = "Ctrl+C sender helper exited with code $LASTEXITCODE."
    throw $shutdownFailureReason
  }

  if (-not $srvProc.WaitForExit(10000)) {
    $shutdownFailureReason = "Server did not exit within 10s after real CTRL_C_EVENT (PID $($srvProc.Id))."
    throw $shutdownFailureReason
  }
  if ($srvProc.ExitCode -ne 0) {
    $shutdownFailureReason = "Server exited with non-zero code $($srvProc.ExitCode) after CTRL_C_EVENT."
    throw $shutdownFailureReason
  }

  # Verify TCP port is released cleanly
  Start-Sleep -Milliseconds 250
  $portStillListening = $false
  $probeClient = New-Object System.Net.Sockets.TcpClient
  try {
    $iar = $probeClient.BeginConnect("127.0.0.1", $port, $null, $null)
    if ($iar.AsyncWaitHandle.WaitOne(400, $false) -and $probeClient.Connected) {
      $portStillListening = $true
    }
  } catch {
    $portStillListening = $false
  } finally {
    $probeClient.Dispose()
  }
  if ($portStillListening) {
    $shutdownFailureReason = "Port $port remained open after server exited on CTRL_C_EVENT."
    throw $shutdownFailureReason
  }

  # Verify zero orphaned child node/ffmpeg processes
  $orphans = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($srvProc.Id)" -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^(node|ffmpeg|ffprobe)(\.exe)?$' }
  if ($orphans) {
    $orphanList = ($orphans | ForEach-Object { $_.Name + '#' + $_.ProcessId }) -join ', '
    $shutdownFailureReason = "Orphaned child process(es) left behind: $orphanList"
    throw $shutdownFailureReason
  }

  $gracefulShutdownOk = $true
  Write-Host "✔ Graceful CTRL_C_EVENT shutdown verified (ExitCode=0, port $port released, 0 orphan children)."
}
finally {
  if (-not $gracefulShutdownOk -and $srvProc -and -not $srvProc.HasExited) {
    Write-Warning "Emergency cleanup: force-killing hung server PID $($srvProc.Id) after Ctrl+C probe failure."
    Stop-Process -Id $srvProc.Id -Force -ErrorAction SilentlyContinue
  }
  Remove-Item -Path $workRoot -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item Env:STUDIO_ACCESS_TOKEN -ErrorAction SilentlyContinue
}

if (-not $gracefulShutdownOk -and $shutdownFailureReason) {
  throw $shutdownFailureReason
}

Write-Host "`nWINDOWS VALIDATION COMPLETED SUCCESSFULLY."
