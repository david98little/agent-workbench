# 运行手册

## 一、前置

- Node.js 22+（台账用了 `node:sqlite`，低版本没有）
- [agent-autoloop](https://github.com/) 中台
- 飞书 CLI：`npm i -g @larksuite/cli`，并完成 `lark-cli auth login`
- Windows 需要 PowerShell 5.1+；macOS / Linux 需要 bash

## 二、安装

```bash
# macOS / Linux
./install/install.sh

# Windows
powershell -ExecutionPolicy Bypass -File install\install.ps1
```

装完生成 `~/.workbench/config.json`，填好飞书字段后渲染规则：

```bash
node bin/render-rules.mjs
node bin/render-rules.mjs --dry-run    # 只看渲染结果，不写文件
```

## 三、启动中台

```bash
# 首次安装服务
agent-autoloop service install

# 查看状态：在线 Agent、等你决定的卡片、暂停的规则
agent-autoloop status

# 暂停 / 恢复某条规则
agent-autoloop pause <规则名>
agent-autoloop resume <规则名>

# 手动跑一次某条规则
agent-autoloop run <规则名>

# 看某一轮做了什么
agent-autoloop why <轮次号>
```

规则文件：`~/.agent-autoloop/rules.json`（由 `render-rules.mjs` 生成）。
改规则有两种方式：改模板再渲染，或直接用 `agent-autoloop` 的规则命令。

## 四、台账

```bash
TE=~/.task-engine/bin/te.mjs

node $TE list                      # 按阶段分组的看板
node $TE list --all                # 含归档
node $TE show <编号>               # 详情 + 时间线
node $TE context <编号>            # JSON，给 Agent 读的完整上下文

node $TE add --title "..." --kind 公司 --status 待确认
node $TE stage <编号> doing --reason "确认开始"
node $TE status <编号> 已上线 --note "12-02 生产环境确认"
node $TE log <编号> --note "进展"
node $TE audit <编号> --result pass --round 1
```

阶段跳转有校验，不允许的跳法会被拒绝；确需跳步加 `--force`。删事项不支持，只能 `merge` 或归档。

## 五、脚本

| 脚本 | 用途 |
|---|---|
| `scripts/session-scan.mjs` | 扫历史会话，提取交办与进展 |
| `scripts/feishu/send-card.mjs` | 发飞书卡片（安静时段自动转存） |
| `scripts/feishu/ledger-sync.mjs` | 台账 → 飞书表单向同步 |
| `scripts/feishu/watch-deploy.mjs` | 盯部署信号，产 `feedback.update` 事件 |
| `scripts/feishu/watch-owner-reply.mjs` | 盯负责人回复，产 `owner.reply` 事件 |
| `scripts/feishu/inbox-watch.mjs` | 盯本人私聊指令，产 `feishu.message` 事件 |
| `scripts/feishu/flush-outbox.mjs` | 安静时段结束后补发卡片 |
| `scripts/agent/decision-log.mjs` | 追加/查询决策日志 |

所有飞书脚本通过 `scripts/lib/larkcli.mjs` 定位 CLI，顺序是：`LARK_CLI_ENTRY` 环境变量 → 各平台全局安装路径 → `npm root -g` → 回退到 PATH 里的 `lark-cli`。

台账同步会从源表读「项目」字段的现有选项，源表地址用 `FEISHU_SOURCE_BASE_TOKEN` / `FEISHU_SOURCE_TABLE_ID` / `FEISHU_PROJECT_FIELD_ID` 指定；不填就跳过项目字段，不影响其余同步。

## 六、常见问题

**飞书授权失效**
`lark-cli auth status` 看状态，按设备码重新登录。

**安静时段没有推送**
正常。18:00–次日 09:00 的卡片会攒着，09:00 由「早间补发」规则统一发。

**桌面通知点击没反应**
Windows 需要注册 `agent-autoloop://` 协议，注册后要重启 Explorer 才生效。

**规则没跑**
`agent-autoloop status` 看是否被暂停；再看触发时间是否落在时段闸门外（很多规则带 09:00–18:00 的工作日闸门）。

**Codex 审核写不了文件**
中台里 `agents.codex.access` 要设成 `full`。

**渲染后规则跑不通**
`config.json` 里有字段没填。`render-rules.mjs` 会列出空的占位符。

## 七、备份

```bash
# 台账
cp ~/.task-engine/engine.db ~/.task-engine/backup/engine.db.bak-$(date +%Y%m%d)

# 中台
agent-autoloop backup <目录>
agent-autoloop restore <目录>    # 恢复前先停服务
```

规则模板和脚本以本仓库为准，不需要单独备份；本机数据（`*.db`、`*.jsonl`、`outbox/`）不入库。
