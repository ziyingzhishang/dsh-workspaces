# dsh-workspaces

把「一个会话 = 一个工作目录」升级为 **一个会话 = 一个多根工作区**：在不改 DSH 源码的前提下，用插件把工作区里声明的多个根目录，按需注册为**当前会话**的可写根。

> 当前版本 **v0.2.0 = P1 自动授予 + 胶囊/抽屉**：新会话按其 cwd 自动授予所属工作区的 RW 根；`ws_workspace` 工具可查/授/撤；标题旁胶囊 + 工作区抽屉（client 半区）。P0 权限边界已实测，结论见 [docs/P0-RESULTS.md](docs/P0-RESULTS.md)。

## 为什么

DSH 的沙箱按会话授予可写根（`ctx.sandboxPolicy.registerWritableRoot`）。真实工作常常是「代码仓库 + 文档仓 + 素材目录」三四处来回改，逐个 `cd` 或反复 `/add-dir` 很碎；而把根开成 `~` 或整盘又等于放弃隔离。

dsh-workspaces 的目标形态：**工作区（workspaces.yaml）声明根与权限（RW/RO），会话内按需授予、可撤销、可审计**，UI 上表现为标题旁的胶囊 + 抽屉（A3 形态，已定稿原型），`lost` 状态（会话恢复后授权丢失）在 UI 里显式提示重授权。

## 目录

```
index.js             Host 装配：自动授予 + ws_workspace 工具 + 路由 + agent/created 绑定当前会话
client.js            Client 半区：标题旁工作区胶囊 + 工作区抽屉（A3 形态，plain JS 无构建）
probe/index.js       P0 探针模块：ws_probe 工具（status / inspect / grant / revoke），由 index.js 在闸门开启时装配
lib/manifest.js      注册表解析与校验（~/.dsh/workspaces/workspaces.yaml）
lib/grants.js        GrantLedger：会话级授权台账（记录 + diff），不写盘
lib/active.js        「当前活跃工作区」解析 + active 块（最长前缀匹配 / expected / missing / lost）
lib/probe.js         探针逻辑：会话解析、目录预检、服务形状、grant/revoke 执行、渲染
lib/routes.js        HTTP 路由：/api/dsh-workspaces/{status,registry,path,grant,revoke}（契约见 docs/P1-CONTRACT.md）
lib/sdk.js           供后续 client 半区使用的占位 SDK（当前未启用）
cordis.patch.yml     bundle patch：单入口（探针由主插件按闸门自行装配）
tests/               node:test 单测（38 项，零外部依赖）
docs/                DESIGN（接缝与决策）· P0-RESULTS（实测结论）· P1-CONTRACT（host↔client 契约）
```

## 安装（本机 profile）

1. 把仓库放进本机插件位（或直接 `link:`）：

```bash
# 方式 A：link 到仓库
cd ~/.dsh/profiles/desktop
pnpm add "link:/path/to/dsh-workspaces"
```

2. 在 profile 的 `package.json` 里把包加到 bundle 列表（与 `@local/superagent-mode`、`@local/html-live-preview` 同样的注册方式）：

```json
"dsh": { "profile": { "bundles": [ "...", "@local/dsh-workspaces" ] } }
```

3. `pnpm install`，然后**重启 DSH**。bundle patch 会在组装时把 `dsh-workspaces` 与 `dsh-workspaces-probe` 两行插入组合。

4. 验证：会话里应出现 `ws_status` 工具；探针要显式开闸后才有 `ws_probe`（见下）。

> 以上第 2–3 步是与本机既有插件一致的注册路径，**尚未在本仓库内做端到端验证**；P0 探针跑通即视为该路径验证完成，届时把实测差异回写到本节。

## 用法

### ws_workspace（随插件启用）

```
ws_workspace({ action: "status" })            # 当前工作区 / 各根 / 授予状态 / lost
ws_workspace({ action: "grant" })             # 授予当前工作区全部 RW 根（= 重新授予 / 修复 lost）
ws_workspace({ action: "revoke", path: "/abs/root" })   # 撤销单个根
```

`ws_status()` 保留为 `action=status` 的只读别名。授予只对**本会话**生效：resume、fork、子 agent 都要各自重新授予（P0 实测），这也正是 UI 里 `lost` 徽标的来源。

### ws_probe（P0 探针，需开闸）

开闸二选一：

- 环境变量 `DSH_WORKSPACES_PROBE=1`（启动 DSH 时带上，或写进 profile 环境）
- 文件闸门 `~/.dsh/workspaces/probe.on`

然后：

```
ws_probe(action="inspect")   # 宿主是否真有 sandboxPolicy / tools / sessions，方法名是什么
ws_probe(action="status")    # 当前会话 + 已授予根的台账
ws_probe(action="grant", path="/abs/path")    # 只对当前会话授予可写根
ws_probe(action="revoke", path="/abs/path")   # 撤销
```

探针未开闸时零副作用：不注册工具、不写盘。

### 注册表格式

`~/.dsh/workspaces/workspaces.yaml`（缺失时按空表处理）：

```yaml
version: 1
workspaces:
  - id: proj-a
    name: 项目 A
    roots:
      - path: /Users/me/code/proj-a     # 必须是绝对路径
        mode: rw                        # rw | ro，缺省 rw
      - path: /Users/me/docs/proj-a
        mode: ro
```

校验规则：`id` 必填且唯一、根路径必须是绝对路径、`mode` 只接受 `rw|ro`。坏根被丢弃并记入 `errors`，**不会**让整张表失败。

## P0：权限边界探针

探针要回答的问题（决定 P1 授予策略怎么写）：

| # | 问题 | 判定依据 |
|---|---|---|
| 1 | `registerWritableRoot` 在当前宿主是否真的存在、签名是否接收绝对路径 | `inspect` 的 `sandboxPolicy.methods` |
| 2 | 授予只影响本会话，还是影响进程内其他会话 | 授予后另开会话 `ws_probe(status)` 是否看到 |
| 3 | resume / fork 之后授予是否丢失（即 UI 的 `lost` 状态） | 授予 → 重启/恢复 → `status` |
| 4 | 已存在的进程是否获得新授予（结论：不获得，新进程才获得） | 授予后立刻用写工具验证 |
| 5 | 撤销是否即时生效，且不影响其他根 | grant → revoke → 写测试 |

完整步骤、预期观察与记录模板见 [docs/P0-PROBE-RUNBOOK.md](docs/P0-PROBE-RUNBOOK.md)。

## 已知限制（v0.1 诚实清单）

- **无 UI**：胶囊/抽屉是 v0.2 的 client 半区，本版没有 `client/` 目录，也没有 `dsh.client` 声明。
- **不自动授予**：`ws_status` 只读；授予必须显式走探针。
- **授权不写盘**：台账在内存里，进程结束即失（这是探测项，不是 bug）。
- **Windows**：据宿主实现，`registerWritableRoot` 只对 file tools 生效，shell 不受约束；跨平台行为待实测。
- 安装路径（profile bundles 注册）尚未端到端验证，见安装一节注记。

## 测试

```bash
npm test          # node --test "tests/*.test.js"，29 项，零依赖
```

覆盖：注册表校验与路径展开、授权台账 diff、探针四动作与渲染、插件注册面（`name/inject/apply`）。

## 下一步（v0.2）

1. P0 结论回填 → 定授予策略（何时授、授什么、如何提示 `lost`）；
2. client 半区：标题胶囊 + 抽屉（A3 形态），读 `/api/dsh-workspaces/*`；
3. 复用原生审批卡做越界拦截提示，不自建弹窗。
