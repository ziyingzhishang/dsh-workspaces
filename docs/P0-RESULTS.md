# P0 结论（进行中）

状态：**第 1 轮已跑（装配层结论），第 2 轮待跑（授予层结论）** —— 本文是 [P0-PROBE-RUNBOOK.md](P0-PROBE-RUNBOOK.md) 的执行记录位。跑完后按模板回填，并把三条「对 P1 的输入」同步到 `docs/DESIGN.md` 的「未决」一节。

## 第 1 轮实测（装配层，2026-12-11 15:09 重启后）

| 检查项 | 实测结果 | 结论 |
|---|---|---|
| bundle patch 是否生效 | `@local/dsh-workspaces` 进 profile `dsh.profile.bundles` 后，`ws_status`、`ws_probe` 两个工具**均出现在模型工具表且可调用** | ✅ 单入口 + `cordis.patch.yml` 的 `insert` 方案可行 |
| 只读路由是否注册 | `curl /api/dsh-workspaces/status` 与 `/api/definitely-not-a-route-xyz` **同为 401** | ⚠️ 未鉴权时一律 401，无法据此判存在；路由有效性待 GUI 侧验证 |
| `sandboxPolicy` 可达性 | `ws_probe inspect` 里 `sandboxPolicy / sessions / agents` 全报「缺失」，但 header 列出宿主确有这 4 个服务 | ❌ **关键发现**：未写进 `inject` 时 `ctx.<service>` 直接抛错，`safeGet` 降级后探针拿不到服务，等于探针失效 |
| 修复 | `safeGet` 增加 `ctx.get(key)` 反射回落；`resolveSession` 增加 sessions/agents 枚举兜底；单测 29 项全绿（commit `58f520b`） | 需再重启一次让新代码加载 |
| resume 会话的可写根 | 本会话跨重启 resume 后 `ws_status` 显示「当前会话已授予：空」 | ✅ 与先验一致：授权不随 Session 历史保存/继承 |

## 环境

- DSH 版本 / 启动命令：
- 平台：macOS · Node
- 会话：`<session id>` · 工作区 `<WS0>`
- 探针闸门：环境变量 / `probe.on`

## 观察表

| # | 问题 | 实测 | 与先验是否一致 |
|---|---|---|---|
| 1 | `sandboxPolicy` 存在性与方法签名 | | |
| 2 | 授予是否影响同进程其他会话 | | |
| 3 | 重启后 resume 原会话是否 `lost` | | |
| 4 | 已存在的进程是否立刻获权 | | |
| 5 | 撤销是否即时 | | |
| 6 | shell 是否受同一约束 | | |

## 对 P1 的输入

- 授予时机：
- `lost` 提示策略：
- 兜底 / 审批卡：
- 未测到 / 存疑：
