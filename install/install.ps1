# 安装智能体工作台到当前用户目录（Windows）。
# 用法：powershell -ExecutionPolicy Bypass -File install\install.ps1 [-Force]
param([switch]$Force)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$HomeDir = $env:USERPROFILE

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw "需要 Node.js 22 或更高版本" }
$major = [int](node -p "process.versions.node.split('.')[0]")
if ($major -lt 22) { throw "需要 Node.js 22+，当前 $major" }

function Install-Dir {
  param($Src, $Dst, $Label)
  if ((Test-Path $Dst) -and (-not $Force)) {
    Write-Host "跳过 $Label（已存在：$Dst）"
    return
  }
  if (Test-Path $Dst) {
    $bak = "$Dst.bak-$(Get-Date -Format 'yyyyMMddHHmmss')"
    Move-Item -LiteralPath $Dst -Destination $bak
    Write-Host "已备份旧版本 $bak"
  }
  $parent = Split-Path -Parent $Dst
  if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  Copy-Item -LiteralPath $Src -Destination $Dst -Recurse -Force
  Write-Host "已安装 $Label → $Dst"
}

Install-Dir "$Root\task-engine" "$HomeDir\.task-engine" "台账引擎"

foreach ($part in @("agent", "feishu", "env", "lib")) {
  Install-Dir "$Root\scripts\$part" "$HomeDir\.claude\scripts\$part" "脚本 $part"
}
Install-Dir "$Root\scripts\session-scan.mjs" "$HomeDir\.claude\scripts\session-scan.mjs" "脚本 session-scan"

foreach ($d in Get-ChildItem "$Root\skills" -Directory) {
  Install-Dir $d.FullName "$HomeDir\.claude\skills\$($d.Name)" "技能 $($d.Name)"
}

Install-Dir "$Root\autoloop\plugins\notify" "$HomeDir\.agent-autoloop\plugins\notify" "通知插件"

$cfgDir = "$HomeDir\.workbench"
if (-not (Test-Path $cfgDir)) { New-Item -ItemType Directory -Path $cfgDir -Force | Out-Null }
$cfgPath = "$cfgDir\config.json"
if (-not (Test-Path $cfgPath)) {
  Copy-Item "$Root\config\workbench.config.example.json" $cfgPath
  Write-Host "已生成 $cfgPath（请填写飞书相关字段）"
}

if (Test-Path $cfgPath) {
  node "$Root\bin\render-rules.mjs" --config $cfgPath
}

Write-Host @"

下一步：
  1. 编辑 $cfgPath，填飞书 tenant / chatId / ownerOpenId / baseToken / tableId
  2. node bin\render-rules.mjs
  3. 安装并初始化中台：见 docs/runbook.md
"@
