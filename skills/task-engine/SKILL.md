---
name: task-engine
description: 个人事项台账（任务引擎记录层）——记一条、看板、查事项、推进阶段、绑定会话。当用户说「记一条」「记到台账」「看板」「台账」「事项进展」「推进/搁置/归档/验收某事项」，或 Agent 工作中识别到值得跟踪的新事项需要登记时使用。
---

# 事项台账 task-engine

## 一、是什么

个人任务引擎的记录层：需求、事项、候选统一记在一张台账里，按阶段管理。

- 库：`~/.task-engine/engine.db`（SQLite，Node 内置 node:sqlite，零依赖）
- CLI：`node {{HOME}}/.task-engine/bin/te.mjs <命令>`
- 阶段：`pending 待确认 → doing 执行中 → review 待验收 → done 已完成`；旁路 `shelved 搁置`、`archived 归档`

## 二、什么时候记（含粒度与命名）

- 用户明说「记一条 / 记到台账 / 这个跟一下」→ 直接记。
- 会话里出现新需求、新事项但用户没明说 → **先问一句**再记；候选默认记成 `pending`。
- 台账不是飞书待办的替代：正式待办仍走飞书待办表，台账管过程跟踪（谁在干、到哪一步、证据在哪）。

**粒度（2026-11-24 用户校准）**：一条事项 = 一个**需求 / 功能 / 活动 / 交付物**，不是一个动作或环节。
「冒烟复测、核对、沟通、评审、写汇报材料」这类环节属于某个事项的**进展**，记成该事项的 `log`，
**不单独建条目**。新建前先 `te list` 查：能归入现有事项的，用 `te log` 补进展；实在不属于任何现有事项才建条。

**命名**：对象+交付物，≤14 字，不带「待确认/跟进/核对」等环节词或状态词。

**阶段判定必须有证据**：阶段按会话记录、飞书消息、文档来定，**跨会话交叉取证**（比如「交接给负责人」可能发生在别的会话）。
证据不足才留 `pending`，并在 note 写清楚缺什么。禁止凭感觉批量填阶段。

**类型**：每条事项标 `个人` 或 `公司`（`--kind`）。公司业务/客户项目→公司；个人工具、个人事务→个人。新建时必填。

**负责人**（`--owner`，2026-11-25 加）：填外部对接人的姓名（开发、科室联系人等）；本人负责的事项留空。跟进督办和负责人回复监听都靠这个字段，姓名写飞书通讯录里的本名。

## 三、命令（路径一律写全）

```bash
# 记一条（可带优先级、截止日期）
node {{HOME}}/.task-engine/bin/te.mjs add --title "后台用户反馈模块上线前复测" --source manual --project 示例项目 --priority 高 --due 2026-11-28 --kind 公司 --owner 负责人 --note "来源：会话 xxx"

# 优先级 / 截止日期 / 类型（高/中/低；个人/公司；传空字符串清空）
node {{HOME}}/.task-engine/bin/te.mjs meta T-20260101-02 --priority 高 --due 2026-11-27 --kind 公司 --owner 负责人

# 看板（默认不显示已归档；--json 给程序用）
node {{HOME}}/.task-engine/bin/te.mjs list
node {{HOME}}/.task-engine/bin/te.mjs list --stage review

# 详情与上下文
node {{HOME}}/.task-engine/bin/te.mjs show T-20260101-01
node {{HOME}}/.task-engine/bin/te.mjs context T-20260101-01   # JSON：事项+允许的下一阶段+时间线

# 推进阶段（不允许的跳转会被拒；确需跳步加 --force）
node {{HOME}}/.task-engine/bin/te.mjs stage T-20260101-01 doing --reason "确认开始"
node {{HOME}}/.task-engine/bin/te.mjs stage T-20260101-01 review
node {{HOME}}/.task-engine/bin/te.mjs stage T-20260101-01 done --reason "用户验收通过"

# 进展日志 / 建议 / 绑定主会话
node {{HOME}}/.task-engine/bin/te.mjs log T-20260101-01 --note "已完成 3 条用例"
node {{HOME}}/.task-engine/bin/te.mjs advice T-20260101-01 --note "建议下一步（简报维护）"
node {{HOME}}/.task-engine/bin/te.mjs session T-20260101-01 "claude://resume?session=xxx"

# 改名 / 环节并入事项（源条目归档、事件迁移）
node {{HOME}}/.task-engine/bin/te.mjs rename T-20260101-01 --title "精简后的名称"
node {{HOME}}/.task-engine/bin/te.mjs merge T-20260101-01 T-20260101-05
```

## 三·五、与简报、表格巡检的关系

- **简报（工作日 09:00 / 13:30 / 18:00）不做全量**：只展开「高优先级」「截止 ≤2 天」「已逾期」「待验收」的事项，其余一行汇总。所以**优先级和截止日期是必填级信息**，新建或整理事项时尽量补上。
- **飞书表「批注」列**：用户在表里写批注，表格巡检（每 10 分钟）读取并按批注调整事项（阶段/优先级/截止/具体工作），完成后把该列清空。Agent 不要主动写这一列。
- 「建议下一步」由简报 agent 维护，人只看不写。

## 四、规矩

- **待验收 → 已完成只能由用户确认**（用户点头、或飞书/桌面卡片选了「通过」）；Agent 不许自行标 done。
- 开工前先 `context` 读时间线，用户定过的事不重复问；拿不准的阶段变化先问。
- 事项 id 形如 `T-YYYYMMDD-NN`；向用户汇报时写成「T-20260101-01《名称》」。
- 一件事项绑一条主会话（`session` 子命令）；通知里的可点击链接指向它。
- 跨项目、跨会话合并同一件事时，用 `log` 补充来源，不重复建条目。
