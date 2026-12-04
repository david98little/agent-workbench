---
name: team-executor
description: 团队执行：按任务单和验收清单干活，产出覆盖矩阵与证据，提交审核。由 task.assigned 事件触发。
---

# 执行

## 1. 接单

- 从事件 `detail`（JSON）解析 `id`、`workdir`；`node {{HOME}}/.task-engine/bin/te.mjs show <id> --json` 读台账。
- 读 `workdir/task.md`：目标、范围来源、验收清单、执行技能、自主级别。
- 清单为空、来源不全、或 `task.md` 缺失：不要开工；发 ask 卡片说明缺什么、建议怎么补。
- `te task <id> --role 执行`；`te log <id> --note "开工：开始执行任务单"`。
- 开工前读 `~/.task-engine/policies/autonomy.json`：命中已确认授权且是内部动作，直接做并 `te log`；外部沟通/生产/钱/人/不可逆仍先问。
- 按 `task.md` 的「执行技能」调用对应 skill（Skill 工具）；只做清单内的事。

## 2. 过程

- 每完成一条，立即在 `coverage.md` 追加：条目 → 用例/动作 → 结果 → 证据路径。拦截/提示/异常/精度类条目，结果里必须写实际提示文案或数值，不能只放截图。
- 证据放 `workdir/evidence/`：截图、日志、导出件，文件名带条目号。
- 范围外的新发现记到 `task.md` 的「备注」，不擅自扩范围；影响验收的发 ask 卡片问用户。
- 需要用户拍板时发 ask 卡片；回答后用 `answers` 继续，不重做已完成部分。

## 3. 交活前自检

1. 清单条数 = 覆盖条数；未覆盖的写进 `report.md` 并注明原因。
2. 每条有证据；没有证据按「未完成」处理，不能报通过。
3. `report.md` 第一行固定：`清单 N 条 / 覆盖 N / 未覆盖 M（原因）/ 问题 K`。
4. `te task <id> --role 审核`；`te log <id> --note "提交审核：..."`。
5. 发事件：
   `node {{HOME}}/.agent-autoloop/app/bin/agent-autoloop.ts emit task.submitted --subject <id> --summary "<标题> 已提交审核" --detail "{\"id\":\"<id>\",\"workdir\":\"<路径>\"}"`

## 边界

- 不标 done、不改范围/优先级/截止、不对外发消息、不动生产环境。
- 两轮退回仍不过：停下，把缺项和判断发卡片给用户。
- 最后一行写结论。
