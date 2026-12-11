# P1 接口契约（v0.3）—— host 与 client 的唯一约定

本文件是冻结契约：host 半区按它实现路由，client 半区只依赖它。改动需双方同步并升版本。

## 0. v0.3 变化摘要

根从「注册表里的静态声明」升为**一等实体**：

- 会话内新增的根持久化到覆盖层 `~/.dsh/workspaces/manual-roots.yaml`（`DSH_WORKSPACES_MANUAL` 可覆盖路径），与注册表声明的根**同一优先级**参与最长前缀匹配；
- 每个根带 `mode: rw|ro`；`W`/`R` 只切模式（并授予/撤销），**不再删除根行**；
- 只有 `remove` 才删除覆盖层条目（声明根不可移除，只能切只读）。

## 1. 路由

| 方法 | 路径 | 请求体 | 说明 |
|---|---|---|---|
| GET | `/api/dsh-workspaces/status` | — | 只读快照，popover 打开时轮询 |
| GET | `/api/dsh-workspaces/registry` | — | 注册表归一化结果 + 覆盖层（调试/审计） |
| GET | `/api/dsh-workspaces/path` | — | 会话 cwd、目录预检、家目录展开 |
| POST | `/api/dsh-workspaces/grant` | `{ "path"?: string }` | 省略 `path` = 授予当前工作区全部 rw 根 |
| POST | `/api/dsh-workspaces/add` | `{ "path": string }` | 新增根：目录校验 → 授予 → 写覆盖层（幂等） |
| POST | `/api/dsh-workspaces/revoke` | `{ "path": string }` | 撤销单个根（= 切只读，行保留） |
| POST | `/api/dsh-workspaces/setmode` | `{ "path": string, "mode": "rw"\|"ro" }` | 显式切模式：rw 授予 / ro 撤销并写覆盖层 |
| POST | `/api/dsh-workspaces/remove` | `{ "path": string }` | 删覆盖层条目 + 撤销（声明根拒绝） |

约定：所有路由 `requestBody: "buffered"`；鉴权走 dsh-web 签名 Cookie，只能从 GUI 内调用（裸 curl 一律 401，不代表路由不存在）。

失败一律 `{ ok: false, error, active? }`，HTTP 400；成功 `{ ok: true, ... , active }`。

### `active` 块（各路由共用同一结构）

```jsonc
{
  "workspaceId": "eco",              // null = 当前 cwd 不落在任何已登记工作区
  "workspaceName": "生态设计项目",
  "matchedBy": "prefix",             // prefix | id | none
  "cwd": "/abs/cwd",
  "roots": [                         // 合并注册表声明 + 覆盖层后的全部根（唯一权威列表）
    { "path": "/abs/a", "mode": "rw", "source": "registry", "overridden": false,
      "addedAt": "", "exists": true, "granted": true, "lost": false },
    { "path": "/abs/m", "mode": "ro", "source": "manual", "overridden": false,
      "addedAt": "2026-12-11T09:26:16.418Z", "exists": true, "granted": false, "lost": false }
  ],
  "expected":  [{ "path": "/abs/a", "mode": "rw", "exists": true, "source": "registry" }], // rw 且存在 → 应授予
  "readonly":  [{ "path": "/abs/m", "mode": "ro", "exists": true, "source": "manual" }],   // ro：只登记不授予
  "granted":   [{ "path": "/abs/a", "at": "…", "source": "auto" }],
  "missing":   ["/abs/a"],           // expected - granted → UI 显示「lost」
  "extra":     [],                   // granted - expected → UI 显示「额外」
  "lost":      false
}
```

`workspaceId` 判定：用 `session.cwd` 与每个根的 `path` 做**最长前缀匹配**（`/a/b` 命中 `/a` 但优先 `/a/b`）；无命中再退回「工作区 `id` == cwd 目录名」；仍无 → `null`。覆盖层新增的根同样参与匹配。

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
- 胶囊三段文案：未打开 →「工作区 / 未打开」；正常 →「N 根 · M 只读」；有 lost →「1/N 根 · M lost」+ 警示色。
- popover 内容自上而下：工作区名 + `work:id` → 根行列表 → 添加目录输入行 → 底栏 `[全部重新批准]`。
- 根行语义：
  - **主根**（= 会话 cwd 的根）：只给文字「不可撤销」，不给 `W/R`（写权限来自会话 cwd 沙箱边界，按根撤销无效）；若主根本身是新增根，仍可「移除」。
  - **声明根**：`W`/`R` 分段切换，行保留；不可移除。
  - **新增根**（`source=manual`）：`W`/`R` 切换 + 「移除」；移除删的是覆盖层登记，不是磁盘目录。
- 数据来源只经上面八条路由，不直连引擎。

## 4. 已知约束（别踩）

- 授予是**会话级且进程 spawn 时固定**：popover 必须提示「已打开的终端/构建进程要重启才拿到权限」。
- 子 agent 不继承授予：Lead 会话授予不影响成员会话。
- 主根不可通过插件撤销：`ws_workspace({action:"revoke"})` 只影响台账与登记根，会话 cwd 的写权限来自沙箱边界。
- 路由返回必须是无损 JSON（`toLosslessJson` 已就位），client 侧不要依赖 `undefined` 字段。
