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
7. **根是一等实体，覆盖层而不是改写注册表（v0.3）。** 会话内新增根写 `~/.dsh/workspaces/manual-roots.yaml`，与声明根合并后同一优先级参与匹配；`W`/`R` 只改 `mode` 并授予/撤销，删行只由 `remove` 完成。理由：注册表是用户手写配置（不该被插件回写），而「去声明一个根」的摩擦远高于会话内临时添加；合并而非分层，避免出现「同 path 两条根谁优先」的歧义。
8. **主根不提供 `W`/`R`。** 会话 cwd 的写权限来自沙箱边界（session cwd 本身即 workspace-write 根），插件撤销它无效——给出按钮就是撒谎。UI 上以「不可撤销」文字明示。
9. **授权按工作区扇出，成员判定用精确主根（v0.4）。** 用户的心智模型是「工作区 = 一个沙箱边界组」，不是「一个会话」。因此写操作覆盖同区**全部 live 会话**；成员判定取 `cwd === roots[0]` 而非最长前缀——前缀包含会把「cwd 在根下子目录」的兄弟会话吸进来（授权作用域被悄悄放大），精确相等是唯一不会误匹配的定义。次级根、覆盖层新增根只影响根列表，不定义成员。
10. **子代理继承默认开、可按工作区关。** 默认继承避免每个子代理都要手动补授（最常见的失望点）；关掉是给「临时/不可信子代理」留闸门。开关只作用于**新出现**的会话，已授不回收——回收会打断正在跑的成员任务。设置落在 `~/.dsh/workspaces/settings.yaml`（原子写，坏文件回落默认并上报 `errors`），不写进注册表：注册表是用户手写配置，插件不回写。

11. **状态必须按「你正在看的那个会话」解析（v0.5）。** 抽屉挂 `conversation.session.header.utilities`，宿主只传 sessionId 字符串；账本按 Session 对象身份入账，若一律用绑定会话，切到别的会话就会看到错误的工作区与 lost 徽标（甚至把授权扇到错的工作区）。解析链：exec 会话 → live 列表 → 宿主 `sessions.get(id)` → 绑定会话；（v0.5.2 修正：未知 id 不再回落——见决策 13。）

12. **id 匹配要多键 + 归一，不能假设 GUId 的 sessionId 等于 `header.id`（v0.5.1）。** 真机验证发现 v0.5 的胶囊在切换会话后仍显示旧状态：单键（`header.id`）匹配在 `agents.list()` 返回 agent 包裹对象时全部落空，于是每次都回落绑定会话。改为多键匹配（`header.id`/`session.id`/`agentId`/`conversationId`/`threadId`/`agent.id`）并把 `session:`、`agent-` 之类类型前缀归一掉；同时客户端每个请求带 `cv`/`prop` 自证参数、host 在 `debug.on` 存在时把「请求 URL / 解析结果 / 宿主可见键」落 `diag.log`——把「客户端没拿到 id」与「拿到了但解析不到」从猜测题改成判读题。

13. **切会话是竞态，必须冷读兜底、且绝不跨会话顶替（v0.5.2）。** 真机 `diag.log` 给出确定性证据：请求 `?session=B` 发生在宿主 `agent/created(B)` 之前 **26ms**，此刻 `agents.list()` 里没有任何 B 的条目，旧逻辑回落到绑定会话 A，于是把 A 的工作区与根当作 B 的显示出来。三条推论：①「多键匹配」只解决键形态，不解决时序；②任何「找不到就回落绑定会话」的兜底都会在竞态窗口里撒谎，必须删掉；③真正需要的只是 `header.cwd` 一个字段，因此用宿主 `sessionQuery.listSessions()` 冷读持久化语料即可，不必等会话 live（4s TTL + 单飞，代价只在切会话的那一次）。冷解析返回 `cold: true`（有工作区、无授权账本），确实解析不到返回 `pending: true`，客户端短退避重试到 live 命中——把「猜时间」换成「问状态」。

## 版本规划

| 版本 | 内容 | 依赖 |
|---|---|---|
| v0.1（已交付） | host 骨架：注册表、`ws_status`、只读路由、P0 探针 | — |
| v0.2（已交付） | 会话级自动授予 + `ws_workspace`（status/grant/revoke）+ grant/revoke 路由 + client 半区（标题胶囊 + popover） | P0 结论 ✅ |
| v0.3（已交付） | 根升为一等实体：覆盖层新增根 + `mode` + `W`/`R` 只切模式 + `add/setmode/remove` 路由 + popover 内添加/切换/移除 | v0.2 |
| v0.4（当前） | 工作区级扇出：写操作覆盖同区全部 live 会话 + 精确主根成员判定 + `settings.yaml` 子代理继承开关（`/inherit`）+ popover 显示 `scope` | v0.3 |
| v0.5（当前） | 会话级解析：`/status?session=` + 写路由 `body.sessionId`，GUI 切会话即切视图（不再读绑定会话） | v0.4 |
| v0.5.1（当前） | 会话级解析修正：多键归一匹配 + 客户端 `cv`/`prop` 自证 + `diag.log` 诊断（默认关闭） | v0.5 |
| v0.5.2（当前） | 切会话竞态修复：`sessionQuery` 冷读兜底（`cold`） + 取消绑定会话回落（`pending`） + 客户端短退避重试 | v0.5.1 |
| v0.6（next） | 工作区切换（多工作区并存时不猜）、ro 根误写拦截（复用原生审批卡）、审计面（授予/撤销时间线） | v0.5 |

## P0 结论已回填（详见 [P0-RESULTS.md](P0-RESULTS.md)）

- **授予时机**：已定 → 打开工作区时立即对「当前活跃 Session」授予（传 Session 对象，不能传 id）；resume / fork / 新 subagent 会话各自重新授予，不继承。
- **`lost` 提示**：已定 → 只信「本会话当前是否持有」，重启/恢复后显示「待授予」+ 一键重授；抽屉需注明「已打开的终端/构建进程要重启才拿到权限」。
- **兜底**：已定 → 不自建拦截卡，复用宿主 file 拒绝文案里的提权提示；工作区外写入映射为插件侧显式提示 + 一键授予。
- **Windows 差异**：仍待测（本机仅 macOS）。已知 macOS 上 shell 受同一约束；Windows 侧 file 工具与受限进程授权范围不同（DSH 系统提示明说），UI 若要区分「可写」与「可被 bash 写」需在 Windows 上补测。
- **未测到**：授予后重启是否 `lost`（六问 #3）；`/api/dsh-workspaces/*` 路由是否真的注册成功（未鉴权一律 401，需 GUI 侧验证）。
