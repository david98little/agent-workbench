# 智能体工作台

一套跑在个人电脑上的「Agent 工作团队」：一个事项台账、一个定时/事件中台、一组角色技能。目标是让 Agent 全天自己发现事情、派活、干活、验收、汇报，人只负责看汇报、做决策、验收结果。

不是聊天机器人，也不是通用 Agent 框架——它是把 Claude Code / Codex 这类编码 Agent 当成员工来编排的一套配置。

## 它解决什么

一个人同时跟十几个事项、三四个协作方时，真正耗神的不是干活，是：

- 记不住谁答应了什么、哪件事卡在哪一步
- 汇报时凭印象说状态，说的和实际对不上
- 每天重复「扫一遍会话、整理一遍进展、发一遍汇总」

这套东西把这三件事变成机器活：台账是唯一事实表，定时规则负责扫和推，七个角色各管一段，人只在需要拍板时被打断。

## 架构

三层，缺一不可：

```
┌─────────────────────────────────────────────┐
│  角色层  七个 skill：调度/侦察/执行/审核/    │
│          沟通/汇报/待办管家                  │
├─────────────────────────────────────────────┤
│  中台    agent-autoloop：cron + 事件 + 卡片  │
│          规则把「什么时候、谁、做什么」串起来 │
├─────────────────────────────────────────────┤
│  台账    task-engine：SQLite，事项唯一事实源 │
│          阶段(流程) + 现状(事实) 两层状态     │
└─────────────────────────────────────────────┘
```

三个设计约束：

1. **台账是唯一共享黑板**。Agent 之间不直接对话，全部通过台账读写交接。
2. **阶段和现状分离**。`stage` 是工作流位置（待确认/执行中/待验收/已完成），`status` 是事实状态（已上线/停滞/等待外部）。汇报只报事实，阶段用于流转。
3. **审核不重跑**。审核角色只查四件事：范围有没有覆盖权威清单、是不是按标准干的、输出是否满足要求、证据能否追溯。不重复执行一遍。

## 七个角色

| 角色 | 职责 | 默认触发 |
|---|---|---|
| 调度 | 读台账挑事项、建任务单、派单、控并行数 | 工作日 08:45 |
| 侦察 | 扫会话/飞书/部署信号/负责人回复，写回台账 | 每 2–10 分钟 |
| 执行 | 按验收清单干活，产出覆盖矩阵与证据 | `task.assigned` 事件 |
| 审核 | 范围/规范/输出/证据四查，通过才进待验收 | `task.submitted` 事件 |
| 沟通 | 跟进督办、拟回复草稿（对外发送永远先问） | 工作日 10:30 |
| 汇报 | 晨间/收工简报、决策周报 | 09:00 / 17:30 / 周五 |
| 待办管家 | 月度盘点、清理、拆分、规划 | 每月 1 日 |

规则与角色的对应关系集中在 `autoloop/rules.template.json` 里，改规则不用改代码。

## 目录

```
task-engine/       台账 CLI（te.mjs）与任务单模板
autoloop/          中台规则模板 + 通知插件
  rules.template.json   规则模板，占位符由 bin/render-rules.mjs 渲染
  plugins/notify/       桌面通知通道（点击可跳回会话，支持飞书镜像）
skills/            七个角色的技能说明，安装到 ~/.claude/skills
scripts/
  agent/           决策日志、任务工作目录
  feishu/          发卡、台账同步、部署信号监听、负责人回复监听等
  lib/larkcli.mjs  跨平台定位飞书 CLI
  session-scan.mjs 扫历史会话提取情报
  env/             会话跳转脚本（Windows / macOS 各一份）
config/            配置模板
install/           安装脚本（sh / ps1）
docs/              设计与运行手册
```

## 安装

前置：Node.js 22+（台账用了内置的 `node:sqlite`），以及 [agent-autoloop](https://github.com/) 中台、飞书 CLI（`@larksuite/cli`）按需。

**macOS / Linux**

```bash
./install/install.sh
```

**Windows**

```powershell
powershell -ExecutionPolicy Bypass -File install\install.ps1
```

两个脚本做的事一样：把 `task-engine` 装到 `~/.task-engine`、脚本装到 `~/.claude/scripts`、技能装到 `~/.claude/skills`、通知插件装到 `~/.agent-autoloop/plugins`，并生成 `~/.workbench/config.json`。默认不覆盖已有目录，加 `--force` / `-Force` 覆盖（覆盖前自动备份）。

## 配置

编辑 `~/.workbench/config.json`：

```json
{
  "worker": "my-machine",
  "workdir": "/Users/me/work",
  "feishu": {
    "tenant": "your-tenant",
    "chatId": "oc_xxx",
    "ownerOpenId": "ou_xxx",
    "baseToken": "xxx",
    "tableId": "tblxxx",
    "tableUrl": "https://your-tenant.feishu.cn/wiki/xxx"
  }
}
```

然后渲染规则：

```bash
node bin/render-rules.mjs
```

它会把模板里的 `{{HOME}}`、`{{WORKDIR}}`、`{{FEISHU_CHAT_ID}}` 等占位符替换成真实值，写出 `~/.agent-autoloop/rules.json`。渲染后仍会校验一遍 JSON 合法性。

不想全量用规则也行——`rules.template.json` 里每条规则的 prompt 都是独立的，删掉不需要的即可。

## 安全

- 仓库里**没有任何凭证**。所有密钥、chat id、open id、Base token 都是占位符，运行时从 `~/.workbench/config.json` 或环境变量取。
- 脚本读取的环境变量：`FEISHU_CHAT_ID`、`FEISHU_OWNER_OPEN_ID`、`FEISHU_BASE_TOKEN`、`FEISHU_TABLE_ID`、`FEISHU_SOURCE_BASE_TOKEN`、`FEISHU_SOURCE_TABLE_ID`、`FEISHU_PROJECT_FIELD_ID`、`LARK_CLI_ENTRY`、`TE_HOME`、`TE_BIN`。
- 台账与本机数据（`*.db`、`*.jsonl`、`outbox/`、`logs/`）已在 `.gitignore` 中排除。
- 对外发送（给本人以外的人发消息）默认永远需要人工确认，规则里写死。

## 许可

MIT
