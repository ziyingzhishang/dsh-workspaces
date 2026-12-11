# 设计说明（v0.1）

## 一句话

插件把「工作区声明」翻译成「会话级可写根」，全程不改 DSH 源码：注册表是配置面，`sandboxPolicy.registerWritableRoot` 是唯一执行面，UI 只是这两者的投影。

## 边界与接缝

```
workspaces.yaml ──► lib/manifest.js ──► (工作区 / 根 / 校验错误)
                                          │
                    lib/grants.js ◄───────┤ diff（待授予 / 已授予 / 额外）
                    (GrantLedger)         │
                          │               ▼
                          │      ws_status（只读工具）、/api/dsh-workspaces/*
                          ▼
              ctx.sandboxPolicy.registerWritableRoot(session, dir)  ← 唯一执行面（P1 才接）
                          │
                          ▼
              DSH 沙箱：file tools 的可写判定（会话级）
```

三条接缝各有明确归属，便于独立演进：

| 接缝 | 归属 | 不做什么 |
|---|---|---|
| 注册表（配置面） | `lib/manifest.js` | 不授予、不探测环境 |
| 台账（状态面） | `lib/grants.js` | 不做权限裁决（由 sandbox-policy 裁决） |
| 探测（证据面） | `lib/probe.js` + `probe/` | 不写盘、不改配置，只登记内存态 |

## 关键决策

1. **授予必须绑定会话对象，不是会话 id。** `registerWritableRoot(session, dir)` 以 Session 对象身份做 Map 键，传 id 字符串无效。因此插件用 `agent/created` 捕获活跃根 Agent 的 `session` 原对象，并在工具执行时优先用 `exec.agent.session`（本次调用一定绑定在某个 agent 上），捕获值只作兜底。多根 Agent 时标记 `ambiguous`，不猜。
2. **授权不落盘，且天然是 `lost` 的。** 宿主不把授权写进会话历史，resume/fork 后必须重新注册——这不是缺陷，是 UI「lost」徽标的来源。所以台账放 `WeakMap<session, Map<path, record>>`：进程结束自然清空，也不会持有会话造成泄漏。
3. **探针不进 inject `sandboxPolicy`。** 探针的存在意义之一就是「宿主没有该服务时也能加载并报告缺失」；写进 inject 会让插件 `application:failed`，诊断信息反而看不到。改用 `safeGet` 宽容读取（抛错降级为 `undefined`），缺失时由 `grantRoot` 归一成可读错误。主插件则只 inject 真正必需的 `tools`、`connection`。
4. **「能否写入」只认原生工具的证据。** 插件内直接 `fs.writeFile` 会绕过工具层沙箱，不能证明授权生效；探针只登记授权，写测试必须由模型用原生 write/bash 走一遍（runbook 第 4 步）。
5. **路由只读、且必须 `requestBody: "buffered"`。** 缺这个字段分发层直接 400（agent-bridge 的既有效训）。鉴权靠 dsh-web 签名 Cookie，裸 curl 验证不了，只能从 GUI 内调。
6. **坏数据不连坐。** 注册表里单个根写错只丢该根并记 `errors`，不会让整张表失败——工作区的存在性比单根的合法性更重要。

## 版本规划

| 版本 | 内容 | 依赖 |
|---|---|---|
| v0.1（当前） | host 骨架：注册表、`ws_status`、只读路由、P0 探针 | — |
| v0.2 | 授予策略（按需授予 / 重授权提示 / 越界拦截复用原生审批卡）+ client 半区（标题胶囊 + 抽屉，A3 形态） | P0 结论 |
| v0.3 | 多工作区切换、根级 RW/RO 校验、审计面 | v0.2 |

## 未决（等 P0 结论）

- 授予时机：会话创建时一次性授予 vs 首次写入被拒后按需授予（若「已存在的进程不获权」成立，就只能选前者）。
- `lost` 提示强度：静默重授 vs 顶部提示 vs 抽屉内标记。
- Windows 差异：shell 不消费授权，是否需要在 UI 上区分「可写」与「可被 bash 写」两种语义。
