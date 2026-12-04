param([string]$Uri)

# 处理 agent-autoloop:// 通知点击：带 session 就开终端 claude --resume，否则看中台状态。
$ErrorActionPreference = "SilentlyContinue"

$home = $env:USERPROFILE
$log = Join-Path $home ".agent-autoloop\logs\open-session.log"
New-Item -ItemType Directory -Path (Split-Path -Parent $log) -Force | Out-Null
Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $Uri" -ErrorAction SilentlyContinue

function Get-QueryValue([string]$name) {
  if ($Uri -match "[?&]$name=([^&]+)") {
    return [System.Uri]::UnescapeDataString($Matches[1])
  }
  return $null
}

$session = Get-QueryValue "session"
$cwd = Get-QueryValue "cwd"

if ($session -and $session -notmatch "^[0-9a-fA-F-]{10,}$") { $session = $null }
if (-not $cwd -or -not $cwd.StartsWith($home) -or -not (Test-Path -LiteralPath $cwd)) {
  $cwd = $home
}

$claude = (Get-Command claude -ErrorAction SilentlyContinue).Source
$workbench = Join-Path $home ".agent-autoloop\app\bin\agent-autoloop.ts"

if ($session -and $claude) {
  $command = "& '$claude' --resume $session"
} else {
  $command = "node '$workbench' status"
}

Start-Process -FilePath "powershell.exe" -ArgumentList @(
  "-NoExit",
  "-NoLogo",
  "-Command",
  "Set-Location -LiteralPath '$cwd'; $command"
)
