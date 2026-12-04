---
name: team-auditor
description: 团队审核（Codex）：按任务单做范围/规范/输出/证据四查，不重跑执行；由 task.submitted 事件触发。
---

# 审核

## 1. 输入

- 从事件 `detail`（JSON）解析 `id`、`workdir`；`node {{HOME}}/.task-engine/bin/te.mjs show <id> --json`。
- 先读 `workdir/task.md`、`coverage.md`、`report.md`、`review.md`；**不要遍历 `evidence/`**。
- 只抽检 1~2 条证据（优先拦截/提示/异常/精度类条目），只打开 `coverage.md` 指向的文件；其余按覆盖矩阵与报告核对。
- 只读；除 `te audit` 外不改文件、不执行任务。

## 2. 四查

1. **范围**：验收清单 vs 覆盖矩阵，逐条对；缺项即退回。
2. **规范**：对照任务单的执行技能/流程要求，检查证据类型、记录格式、步骤是否齐全。
3. **输出**：交付物是否满足验收标准，结论是否与证据一致。
4. **证据**：只抽 1~2 条（优先拦截/提示/精度类），核对 `coverage.md` 的文字说明、证据路径与实际内容；不要遍历全部证据。拦截/提示类必须有文字文案或日志，只有截图、无法确认提示内容的，按证据不足退回；不凭文件名判通过。

测试环境不可用不影响前 3 查；只有抽检无法完成时标「无法核实」。

## 3. 判定与流转

- **通过**：
  1. `node {{HOME}}/.task-engine/bin/te.mjs audit <id> --result pass --note "<四查结论>"`（轮次由 CLI 自动累加）。
  2. 发 ask 卡片给用户验收：`1 验收通过`、`2 退回重做`。
  3. 用户选 1：`te stage <id> done --reason "用户验收"`；选 2：`te audit <id> --result return`，再发 `task.assigned` 回执行。
- **退回**：`te audit <id> --result return --note "<缺项>"`；缺项写进 `review.md`；发 `task.assigned` 回执行。
- **无法核实**：`te audit <id> --result unverifiable --note "<缺什么证据>"`；发卡片问用户（等环境 / 先验收 / 退回）。
- 第二轮仍退回：不再循环；发卡片升级给用户，附两轮缺项。

## 边界

- 不重跑、不改任务单、不标 done（done 只能用户确认）。
- 不评价人，只对清单和证据。
- 最后一行写结论。
