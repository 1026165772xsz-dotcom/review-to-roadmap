$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$webDirectory = Join-Path $projectRoot "web"
$appUrl = "http://localhost:3000/"
$localProxy = "http://127.0.0.1:7890"

$host.UI.RawUI.WindowTitle = "App AI Review Copilot Local Server"

function Test-AppReady {
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $connection = $client.ConnectAsync("127.0.0.1", 3000)
    return $connection.Wait(500) -and $client.Connected
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

function Test-LocalProxy {
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $connection = $client.ConnectAsync("127.0.0.1", 7890)
    return $connection.Wait(500) -and $client.Connected
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

function Open-AppBrowser {
  param([string]$Url)
  $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
  $startInfo.FileName = $Url
  $startInfo.UseShellExecute = $true
  [System.Diagnostics.Process]::Start($startInfo) | Out-Null
}

if (Test-AppReady) {
  Write-Host "App AI Review Copilot is already running. Opening the browser..." -ForegroundColor Green
  Open-AppBrowser $appUrl
  Start-Sleep -Seconds 2
  exit 0
}

if (Test-LocalProxy) {
  # Node 24 can route fetch requests through the standard proxy variables.
  $env:HTTP_PROXY = $localProxy
  $env:HTTPS_PROXY = $localProxy
  $env:NO_PROXY = "localhost,127.0.0.1"
  $env:NODE_USE_ENV_PROXY = "1"
  Write-Host "Local network proxy detected. Apple collection is enabled." -ForegroundColor Green
} else {
  Write-Host "Local proxy was not detected. Apple collection may be unavailable." -ForegroundColor Yellow
  Write-Host "JSON and CSV import will still work." -ForegroundColor Yellow
}

$bundledNode = Join-Path $env:USERPROFILE `
  ".cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
$vinextCli = Join-Path $webDirectory "node_modules\vinext\dist\cli.js"

if (-not (Test-Path $vinextCli)) {
  Write-Host "Project dependencies are incomplete: vinext was not found." -ForegroundColor Red
  Write-Host "Open Codex and ask it to restore the local dependencies." -ForegroundColor Yellow
  Read-Host "Press Enter to close this window"
  exit 1
}

if (Test-Path $bundledNode) {
  $nodeExecutable = $bundledNode
} else {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) {
    Write-Host "Node.js was not found. Start the project through Codex." `
      -ForegroundColor Red
    Read-Host "Press Enter to close this window"
    exit 1
  }
  $nodeExecutable = $node.Source
}

Write-Host "Starting App AI Review Copilot..." -ForegroundColor Cyan

Write-Host ""
Write-Host "The browser will open automatically when the website is ready." -ForegroundColor Green
Write-Host "Keep this window open. Closing it stops the local website." -ForegroundColor Yellow
Write-Host ""

# Start the browser from a background readiness probe. The server itself runs
# directly in this window, avoiding a Windows PowerShell Path/PATH collision
# that can make Start-Process fail before Node is launched.
$browserJob = Start-Job -ArgumentList $appUrl -ScriptBlock {
  param($url)
  for ($attempt = 0; $attempt -lt 60; $attempt += 1) {
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
      $connection = $client.ConnectAsync("127.0.0.1", 3000)
      if ($connection.Wait(500) -and $client.Connected) {
        $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
        $startInfo.FileName = $url
        $startInfo.UseShellExecute = $true
        [System.Diagnostics.Process]::Start($startInfo) | Out-Null
        return
      }
    } catch {
      # Keep waiting while the local development server starts.
    } finally {
      $client.Dispose()
    }
    Start-Sleep -Milliseconds 500
  }
}

Push-Location $webDirectory
try {
  # Windows PowerShell can surface a native process's stderr as
  # NativeCommandError. Vinext writes harmless proxy warnings to stderr, so
  # keep them visible without letting ErrorActionPreference=Stop kill it.
  $previousErrorActionPreference = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  & $nodeExecutable $vinextCli dev --hostname 127.0.0.1 --port 3000
} finally {
  $ErrorActionPreference = $previousErrorActionPreference
  Pop-Location
  Stop-Job $browserJob -ErrorAction SilentlyContinue
  Remove-Job $browserJob -Force -ErrorAction SilentlyContinue
}
