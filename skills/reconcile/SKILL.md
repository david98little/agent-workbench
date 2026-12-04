---
name: reconcile
description: 简报/盘点/派单前对账——把台账、卡片、负责人消息、用户会话和部署/测试证据对齐，修正实况并结案过期卡。
---

# 对账

## 何时用

- `daily-brief`、`daily-review`、`team-dispatcher` 组稿或派单前。
- 用户说“这个早就完成了/上线了/忽略了”。
- 台账状态和现实不符。

## 输入

- `te list --json --all` + `te show`。
- `agent-autoloop status --json` 的 open cards / recentCards。
- 负责人近 N 天飞书回复（按 owner-reply 的搜索方式或 lark-cli）。
- 用户近 N 天会话（`session-scan.mjs`）。
- 部署/测试信号（watch-deploy / feedback 事件）。
- 项目文档。

## 步骤

1. 列出 active 事项和 open cards。
2. 逐条找最新证据：用户原话、负责人消息、会话、部署/测试、台账事件。
3. 按 `object-modeling` 判 stage/status：
   - 用户明确说完成/上线/忽略 → done/已上线，并 resolve 相关卡。
   - 负责人说完成/上线 → review（除非用户已确认）。
   - 测试通过且有证据 → review。
   - 无证据或超 N 天无动作 → 停滞/待核实；有明确外部对象和日期 → 等待外部。
   - 证据冲突 → 待核实，只问一次。
4. 变更写 `te status` / `te stage` + `te log`（来源 + 日期）；不擅自删除或合并。
5. 对每张 open card：如果事实已经回答，`agent-autoloop resolve <号> "<事实>"`；否则保留为真待决策。
6. 输出快照（不发送消息，由调用方组稿）：

```
对账完成：改 N 条、结案 M 张卡、待决策 K 条
变更：事项｜状态｜证据
待决策：卡片号｜一句话问题
```
