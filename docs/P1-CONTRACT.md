# P1 接口契约（v0.6.1）—— host 与 client 的唯一约定

本文件是冻结契约：host 半区按它实现路由，client 半区只依赖它。改动需双方同步并升版本。

## 0. v0.4 变化摘要

授权从「会话级」升为**工作区级扇出**（v0.3 的根实体模型不变）：

- 写操作路由（`grant/revoke/setmode/add/remove`）与 `ws_workspace` 工具一次作用于**同工作区全部 live 会话**，响应带 `scope` 与按根聚合结果；
- 成员判定收敛为**精确主根**：`session.header.cwd === workspace.roots[0].path`（不再是最长前缀；子目录/次级根不算）；
- `active` 块新增 `scope`；`roots[]` 新增 `appliedTo`（该根被几个 live 会话持有）；
- 快照新增 `settings` 块；新增 `POST /inherit` 切换子代理继承开关（写 `settings.yaml`）。
- 新增子代理会话是否自动补授，由 `subagentInherit`（全局默认 `true`，工作区可覆盖）控制。

## 0. v0.6.1 变化摘要（真实边界入账）

真机验证 v0.6 暴露两个「显示与实际不一致」的缺陷，v0.6.1 修的是**口径**：UI 显示的根 = 宿主真实裁决的可写根。

- `active` 块新增 `unregistered` / `boundaryMode`；`roots[]` 新增 `source: "session" | "approval"` 与 `revocable`；
- `roots[]` 数据源从「注册表 ∪ 覆盖层」扩为「注册表 ∪ 覆盖层 ∪ 宿主实时边界」：审批得来的额外根、会话 cwd 本身都会出行；
- 新增 `POST /revoke-grant`：收回本会话级的额外根（dispose 授予登记，不写覆盖层）；cwd 主边界与已登记根被拒绝；
- 胶囊新增 `scoped` 态：cwd 未登记为工作区但有真实写边界 → 「N 根 · 会话边界」，不再假报「未打开」。

起因：① 新批准的目录只让胶囊数字 +1，抽屉里没有行（`roots` 只含注册表根，`extra` 无人渲染）；② 切到未登记工作区的会话仍显示「工作区 · 未打开」，而越界审批根照样生效。

## 0. 会话参数（v0.5）

GUI 侧的抽屉挂在 `conversation.session.header.utilities` 上，宿主只给**字符串 sessionId**；而授权账本按 Session **对象身份**入账。所以：

- `GET /status?session=<sessionId>`：解析该会话的 cwd 出 `active`；**省略参数**时才用插件绑定的会话（老客户端兼容）；
- 写路由（`grant/add/revoke/setmode/remove/inherit`）请求体额外接受 `"sessionId": string`，语义同上；
- 解析顺序（v0.5.2）：

  | 步 | 来源 | 说明 |
  |---|---|---|
  | 1 | `exec.agent.session` | 工具调用自带，最权威 |
  | 2 | `agents.list()` **多键归一匹配** | `header.id` / `session.id` / `header.agentId` / `header.conversationId` / `header.threadId` / `agent.id` / `agent.agentId`；匹配前剥掉 `session:` / `agent-` 之类类型前缀 |
  | 3 | 宿主 `sessions.get(id)` | live 但未进 agents 列表时 |
  | 4 | 宿主 `sessionQuery.listSessions()` 冷读 | **v0.5.2**：目标会话还没 live 时从持久化语料取 `header.cwd`，返回合成会话壳（`cold: true`），4s TTL + 单飞缓存 |
  | 5 | 无 | 带 `session` 参数却解析不到 → 响应顶层 `pending: true`、`session: null`，**不回落绑定会话** |

  - v0.5.1 起因：GUI 传入的 `sessionId` 与 `session.header.id` 不是同一个键，单键匹配落空 → 永远回落绑定会话 → 胶囊不跟随切换。多键归一后两者都能命中。
  - v0.5.2 起因：多键不是根因。真机 `diag.log` 显示切到会话 B 的那次请求比宿主 `agent/created` 早 **26ms**，`agents.list()` 里根本没有 B，于是回落到绑定会话 A → 读到 A 的工作区/根。现在冷读兜底，且**任何情况下都不拿别的会话顶替**。
- 响应字段（v0.5.2 新增）：
  - `session: { id, cwd, cold }`——`cold: true` 表示「按持久化语料解析、授权账本尚未就绪」；
  - `pending: boolean`——带 `session` 参数但当前无法解析（刚建未落盘）；客户端应短退避重试（200/400/600ms，最多 3 次），而非显示别的会话状态。
- 客户端诊断参数（v0.5.1，只读、无副作用）：所有请求带 `cv=<客户端版本>` 与 `prop=1|0`（1 = slot 确实传下了 sessionId）。开启 `~/.dsh/workspaces/debug.on` 后，host 把「原始 URL / requested / resolved / 宿主可见会话键」写入 `~/.dsh/workspaces/diag.log`，用于区分「客户端没拿到 id」与「拿到了但解析不到」。

## 1. 路由

| 方法 | 路径 | 请求体 | 说明 |
|---|---|---|---|
| GET | `/api/dsh-workspaces/status` | `?session` | 只读快照，胶囊 5s 轮询 + 切会话即时拉取（按 sessionId 解析，可能 `cold`/`pending`） |
| GET | `/api/dsh-workspaces/registry` | — | 注册表归一化结果 + 覆盖层（调试/审计） |
| GET | `/api/dsh-workspaces/path` | — | 会话 cwd、目录预检、家目录展开 |
| POST | `/api/dsh-workspaces/grant` | `{ "path"?: string }` | 省略 `path` = 授予当前工作区全部 rw 根 |
| POST | `/api/dsh-workspaces/add` | `{ "path": string }` | 新增根：目录校验 → 授予 → 写覆盖层（幂等） |
| POST | `/api/dsh-workspaces/revoke` | `{ "path": string }` | 撤销单个根（= 切只读，行保留） |
| POST | `/api/dsh-workspaces/setmode` | `{ "path": string, "mode": "rw"\|"ro" }` | 显式切模式：rw 授予 / ro 撤销并写覆盖层 |
| POST | `/api/dsh-workspaces/remove` | `{ "path": string }` | 删覆盖层条目 + 撤销（声明根拒绝） |
| POST | `/api/dsh-workspaces/revoke-grant` | `{ "path": string }` | **v0.6.1** 收回本会话级额外根（审批/添加得来的）；cwd 主边界与已登记根 → 400 |
| POST | `/api/dsh-workspaces/inherit` | `{ "enabled": boolean }` | 切换当前工作区的子代理继承开关（写 `settings.yaml`） |

约定：所有路由 `requestBody: "buffered"`；鉴权走 dsh-web 签名 Cookie，只能从 GUI 内调用（裸 curl 一律 401，不代表路由不存在）。

失败一律 `{ ok: false, error, active? }`，HTTP 400；成功 `{ ok: true, ... , active }`。

写操作（`grant/revoke/setmode/add/remove`）成功响应额外带扇出结果（`inherit` 只带开关本身）：

```jsonc
{
  "ok": true,
  "scope": { "sessions": 3, "subagentInherit": true },   // 本次扇出覆盖的 live 会话数
  "granted": [{ "path": "/abs/a", "sessions": 3 }],      // 成功：按根聚合（同根多会话合并）
  "failed":  [{ "path": "/abs/b", "sessions": 1, "error": "…" }], // 部分失败不中断，最多保留前 3 条 error
  "active": { /* 见下 */ }
}
```

### `active` 块（各路由共用同一结构）

```jsonc
{
  "workspaceId": "eco",              // null = 当前 cwd 不落在任何工作区（原生 ∪ YAML ∪ 覆盖层）
  "workspaceName": "生态设计项目",     // v0.6.1：未登记时退化为 cwd 末段（对话框标题里不再出现「工作区」占位）
  "matchedBy": "primary",            // primary（精确主根）| id（工作区 id == cwd 目录名）| session（v0.7：宿主 attach 的 sessionIds 命中）| none
  "nativeId": "019ac0f2-…",          // v0.7：命中原生 WorkspaceRegistry 工作区时给宿主 id；来自 YAML/覆盖层则 null
  "origin": "native",                // v0.7：native | yaml | native+yaml（该工作区数据从哪来）
  "unregistered": false,             // v0.6.1：true = cwd 没登记成工作区（UI 按会话边界显示）
  "boundaryMode": "workspace-write", // v0.6.1：宿主 sandboxPolicy.resolve 的真实模式；null = 服务不可用
  "cwd": "/abs/cwd",
  "roots": [                         // 注册表 ∪ 覆盖层 ∪ 宿主实时边界的全部根（唯一权威列表）
    { "path": "/abs/a", "mode": "rw", "source": "registry", "overridden": false,
      "addedAt": "", "exists": true, "granted": true, "lost": false, "appliedTo": 3 },
    { "path": "/abs/m", "mode": "ro", "source": "manual", "overridden": false,
      "addedAt": "2026-12-11T09:26:16.418Z", "exists": true, "granted": false, "lost": false, "appliedTo": 0 },
    // v0.6.1：以下两类行来自真实边界，不在注册表/覆盖层里
    { "path": "/abs/cwd",  "mode": "rw", "source": "session",  "exists": true, "revocable": false }, // 会话主边界，收不掉
    { "path": "/abs/out",  "mode": "rw", "source": "approval", "exists": true, "revocable": true  }  // 越界审批得来，可「收回」
  ],
  "expected":  [{ "path": "/abs/a", "mode": "rw", "exists": true, "source": "registry" }], // rw 且存在 → 应授予
  "readonly":  [{ "path": "/abs/m", "mode": "ro", "exists": true, "source": "manual" }],   // ro：只登记不授予
  "granted":   [{ "path": "/abs/a", "at": "…", "source": "auto" }],
  "missing":   ["/abs/a"],           // expected - granted → UI 显示「lost」
  "extra":     [],                   // granted - expected → UI 显示「额外」
  "lost":      false,
  "scope": { "sessions": 3, "subagentInherit": true,  // v0.4：同区 live 会话数 + 继承开关
             "settingsErrors": [] }
}
```

`roots[].source`（v0.6.1 四态）：`registry` 工作区声明根 / `manual` 覆盖层新增根 / `session` 会话 cwd 本身（宿主主边界）/ `approval` 越界审批授予的额外根。只有 `session`/`approval` 行带 `revocable` 语义：前者恒 `false`（宿主 cwd 决定，插件撤不掉），后者 `true`（可以 `/revoke-grant` 收回）。

`workspaceId` 判定（v0.7）：**先把三源合并成一个工作区宇宙**（原生 `workspaceRegistry` ∪ YAML 注册表 ∪ 覆盖层），再按顺序匹配：

1. `matchedBy: "session"` — 会话 id 出现在某工作区 `sessionIds` 里（宿主 `attachSession` 的原生归属，最权威；同 cwd 多个工作区时它定归属）。
2. `matchedBy: "primary"` — `session.cwd` 经**物理路径规范化**（realpath，处理 `/tmp`→`/private/tmp`、`~` 软链）后等于某工作区主根。
3. `matchedBy: "id"` — 工作区 `id` == cwd 目录名。
4. 否则 `null`。

合并规则：同一主根（物理路径相等）的原生工作区与 YAML 工作区**合成一个**，`id`/`name`/`roots`（含 `mode`）沿用 YAML（用户手写优先），`nativeId` + `sessionIds` 取原生；原生独有工作区整条并入（`origin: "native"`，`id` = 原生 uuid）；YAML 独有保持 `origin: "yaml"`。`roots` 追加 YAML 声明时可带 `mode: ro`。覆盖层新增的根只影响根列表，**不参与成员判定**。

> v0.7 之前只认 YAML 注册表，于是「新建会话」落在宿主自带的 `default-workspace`（真实可写、原生登记）上会被判成「未登记工作区 → 会话边界」，抽屉里只有主根一行、没有「添加目录」上去的行——真机缺陷，v0.7 用原生合并修掉。

`scope.sessions` 统计同区 live 会话数（root + 子代理），`subagentInherit` 是生效值（工作区覆盖 > 全局），`settingsErrors` 透传设置文件解析错误。

快照（`/status`）顶层另有：

```jsonc
{
  "settings": { "path": "/Users/me/.dsh/workspaces/settings.yaml", "exists": true,
                "subagentInherit": true, "workspaces": [{"id":"eco","subagentInherit":false}], "errors": [] },
  "native": { "available": true, "error": null, "count": 2 },   // v0.7：宿主 workspaceRegistry 探测结果
  "universe": [ { "id": "u-<uuid>", "name": "default-workspace", "origin": "native",
                  "nativeId": "u-<uuid>", "sessions": 1, "roots": [{"path": "/abs", "mode": "rw"}] } ],
  "session": { "id": "…", "cwd": "/abs", "isSubagent": false }   // v0.7：本次请求解析到的会话身份
}
```

`native.available=false` 时只走 YAML（老行为），`native.error` 说明原因（宿主没挂服务 / 未实现 `list()`）；原生接口异常不会让任何路由报错。

`lost`：`missing.length > 0` 且会话存在——即会话恢复后授权丢失，UI 提示重授。`ro` 根永远不会进 `missing`（本来就不该授予）。

### 覆盖层格式（`manual-roots.yaml`）

```yaml
version: 1
workspaces:
  - id: eco
    roots:
      - path: /Users/me/scratch      # 必须绝对路径；相对路径整条丢弃并记 errors
        mode: ro                     # rw | ro，缺省 rw
        addedAt: 2026-12-11T09:26:16.418Z
```

坏数据（非对象 / 缺 id / 非绝对路径 / 同工作区重复 path）进 `errors`，其余照常生效；写入用「临时文件 + rename」原子替换。文件缺失 = 空覆盖层，不是错误。

## 2. 工具（模型侧）

- `ws_workspace` — `action: "status" | "grant" | "revoke"`，`path?`。返回文本 + `active` 摘要。
- `ws_status()` — `action=status` 的只读别名。
- `ws_probe` — P0 探针，仅在闸门开启（`DSH_WORKSPACES_PROBE=1` 或 `~/.dsh/workspaces/probe.on`）时装配。

## 3. client 半区

- 包清单：`exports["./client"] = "./client.js"`，`dsh.client = { platform: "web", immediately: true }`。
- 形态：`window.__ModuleLoader__.load({ id, factory(require) {...} })`，React 通过 `require("react")` 取；`inject: ["slots", "uiWorkspace", "remoteAccess"]`（弹层走 `shell.overlay` 槽，不额外 inject）。
- **胶囊**挂 `conversation.session.header.utilities`（只挂这一处，不挂 `actions`），定宽防抖动；点开为 `shell.overlay` 浮层 `dsh-workspaces.pop`，无遮罩、点外部/ESC 关闭。
- 胶囊文案：未打开（无任何根）→「工作区 / 未打开」；**未登记但有真实边界**（v0.6.1）→「<cwd 末段> / N 根 · 会话边界」虚线边框；正常 →「N 根 · M 只读」；有 lost →「1/N 根 · M lost」+ 警示色。根数统一按 `active.roots` 计（不再用 `expected+extra`，否则审批根会让数字与抽屉行对不上）。
- popover 内容自上而下：工作区名 + `work:id` → 根行列表 → 添加目录输入行 → 底栏 `[全部重新批准]`。
- 根行语义：
  - **主根**（= 会话 cwd 的根）：只给文字「不可撤销」，不给 `W/R`（写权限来自会话 cwd 沙箱边界，按根撤销无效）；若主根本身是新增根，仍可「移除」。
  - **声明根**：`W`/`R` 分段切换，行保留；不可移除。
  - **新增根**（`source=manual`）：`W`/`R` 切换 + 「移除」；移除删的是覆盖层登记，不是磁盘目录。
  - **审批根**（`source=approval`，v0.6.1）：标「审批」tag，只给「收回」（POST `/revoke-grant`）；不给 `W`/`R`——它的存在就是会话级授予，切模式会写出无意义的覆盖层条目。
  - **会话边界根**（`source=session`，v0.6.1）：标「会话边界」tag，只显示「不可撤销」，无任何动作按钮；popover 说明文案改为「按会话实时边界显示（主边界收不掉，审批根可收回）」。
- popover 根行上方显示 `scope` 行：「同区 N 个 live 会话 · 子代理继承：开/关」（点击调 `/inherit`，写入中禁点 + 「设置中…」）；设置文件解析失败时追加「设置文件异常」标记。
- 数据来源只经上面十条路由，不直连引擎。

## 4. 已知约束（别踩）

- 授予是**会话级且进程 spawn 时固定**：popover 必须提示「已打开的终端/构建进程要重启才拿到权限」。
- 子 agent 继承由 `settings.yaml` 控制：默认继承（`subagentInherit: true`），但只对**新出现**的子代理会话生效，已授不回收；扇出操作不受此开关限制（显式操作总是覆盖同区全部 live 会话）。
- 扇出只覆盖**当前 live** 会话：结束后授权随会话消失，resume 后需重新补授（自动或点「全部重新批准」）。
- 成员判定只看主根：两个工作区主根互为父子时，cwd 只命中精确相等的那一个。
- 主根不可通过插件撤销：`ws_workspace({action:"revoke"})` 只影响台账与登记根，会话 cwd 的写权限来自沙箱边界。
- 路由返回必须是无损 JSON（`toLosslessJson` 已就位），client 侧不要依赖 `undefined` 字段。

## 5. v0.6 越界批准（tools/pre-execute）

方向 A 的 V2「越界可批准」+ D3「复用原生审批卡」，全部在宿主既有接缝上完成，不自建弹窗、不改 DSH 源码。

### 5.1 接缝与顺序

监听 `tools/pre-execute`（异步 waterfall，参数 `(execution, next)`）：

```ts
ctx.on("tools/pre-execute", async (execution, next) => {
  // 自己出错也必须交回 next()：宿主策略仍会拒绝越界写，插件绝不能成为放行路径
  return (await decide(execution)) ?? next()
})
```

它在**权限策略之前**，所以：插件说 `next()` → 宿主策略照常判（越界仍被拒）；插件返回 `{ kind: "deny", reason }` → 直接拒绝，宿主策略不再跑。

### 5.2 判定链（每步都可短路）

| # | 条件 | 动作 |
|---|---|---|
| 1 | `execution.agent.session` 不存在 | `next()`（无会话身份不越俎代庖） |
| 2 | `sandboxPolicy.resolve({session}).mode !== "workspace-write"` | `next()`（`read-only` 授予也写不进；`danger-full-access` 本就不设限） |
| 3 | 工具不在 `["write","edit","apply_patch"]` | `next()`（`read`/`bash`/`glob`… 不受管；shell 越界仍由宿主策略兜） |
| 4 | 解析目标为空（参数不合法） | `next()`（让工具自己报参数错） |
| 5 | 全部目标都在可写根内 | `next()`（零打扰） |
| 6 | 目标可授予目录不可用（系统目录/根/家目录/符号链接） | `{ kind: "deny" }`，不弹审批 |
| 7 | 无 `approval` 服务 | `next()`（交回宿主拒绝，绝不静默放行） |
| 8 | 原生审批 `allowed-once` | `grantRoot(session, 可授予目录)` → `next()` |
| 9 | 审批拒绝 / 抛错 | `{ kind: "deny", reason }`（不授予、不执行） |

目标提取：`write`/`edit` 取 `file_path`；`apply_patch` 取所有 `*** Add/Update/Delete File:` 与 `*** Move to:`（相对路径按 `session.header.cwd` 解析，`~` 展开）。

可授予目录 = 目标自身（已存在且是目录）否则第一个已存在的祖先目录（且不是文件）；系统目录、`/`、家目录本身、含符号链接的路径一律拒绝。

### 5.3 授权语义

- **只授本会话**：一次越界批准 ≠ 给同工作区其它会话放权（后者是「添加根」`action=add` 的语义，走扇出）。
- 账本条目 `source: "approval"`、`label: "越界批准（本会话）"`，`ws_workspace(action=status)` 可见，会话结束即消失（与其它会话级授权一致）。
- 授予后同一会话的后续写入直接命中第 5 步，不再弹窗；审批拒绝不写任何账本。

### 5.3.1 收回（v0.6.1，`POST /revoke-grant`）

审批得来的根只活在宿主的 `sandboxPolicy` 登记里，**没有**覆盖层条目可写，因此 v0.6 只能重启 DSH 让它消失。v0.6.1 补上收回：

| 目标 | 结果 |
|---|---|
| 本会话级授予记录存在（`source=approval`/`manual`） | `revokeRoot(session, path)` → dispose 宿主登记 → 行消失，HTTP 200 |
| `path === session.header.cwd` | 400「会话 cwd 是沙箱主边界，收不掉；可切换只读或换会话」 |
| `path` 属于已登记工作区根（`locate` 命中） | 400「请用 W/R 或移除（会持久化），不走会话级收回」 |
| 无本会话授予记录 | 400「可能已收回或非本会话授予」 |

只影响当前会话：审批根本来就是会话级的（不扇出），会话结束即消失。

### 5.4 模型知情（systemPrompt.context）

`inject` 不变，装配时 `ctx.systemPrompt.context({ name: "WORKSPACES_BOUNDARY", order: 118, text })` 注册只读运行期上下文：

```
Workspace writable roots for this session (cwd /a/b):
- RW /a/b (writable)
- RO /c (read-only)
- RW /d (rw, not yet granted)
Writes outside these roots are blocked; the harness asks the user at that moment, and an approved outside directory is granted for this session only.
Use ws_workspace(action=status) for the live view; ...
```

`order: 118` 夹在 `approval-policy` 与 `subagent` 之间；每轮装配重算（会话切换后立刻反映）；无绑定会话 / 注册表为空时返回空串（不注入任何文字）。
