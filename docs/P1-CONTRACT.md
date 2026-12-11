# P1（v0.2）接口契约 —— host 与 client 的唯一约定

本文件是冻结契约：host 半区按它实现路由，client 半区只依赖它。改动需双方同步并升版本。

## 1. 路由

| 方法 | 路径 | 请求体 | 说明 |
|---|---|---|---|
| GET | `/api/dsh-workspaces/status` | — | 只读快照，抽屉打开时轮询 |
| POST | `/api/dsh-workspaces/grant` | `{ "path"?: string }` | 省略 `path` = 授予「当前工作区」全部 rw 根 |
| POST | `/api/dsh-workspaces/revoke` | `{ "path": string }` | 撤销单个根 |

约定：所有路由 `requestBody: "buffered"`；鉴权走 dsh-web 签名 Cookie，只能从 GUI 内调用（裸 curl 一律 401，不代表路由不存在）。

### `active` 块（三张路由共用同一结构）

```jsonc
{
  "workspaceId": "eco",              // null = 当前 cwd 不落在任何已登记工作区
  "workspaceName": "生态设计项目",
  "expected": [{ "path": "/abs/a", "mode": "rw" }],   // 该工作区应授予的 rw 根
  "readonly": [{ "path": "/abs/b" }],                 // ro 根：只登记，不授予
  "granted":  [{ "path": "/abs/a", "at": "2026-12-11T07:00:00Z", "source": "auto" }],
  "missing":  ["/abs/a"],            // expected - granted → UI 显示「lost」
  "extra":    []                     // granted - expected → UI 显示「额外」
}
```

`workspaceId` 的判定：用 `session.cwd` 与每个根的 `path` 做**最长前缀匹配**（`/a/b` 命中 `/a` 但优先 `/a/b`）；无命中再退回「工作区 `id` == cwd 目录名」；仍无 → `null`。

## 2. 工具（模型侧）

- `ws_workspace` — 一个工具带三动作：`action: "status" | "grant" | "revoke"`，`path?`。返回文本 + `active` 摘要。
  （取代 v0.1 的只读 `ws_status`，保留 `ws_status` 作为 `action=status` 的别名，避免旧提示词失效。）

## 3. client 半区

- 包清单：`exports["./client"] = "./client.js"`，`dsh.client = { platform: "web", immediately: true }`（已由 host 侧改好，不要再动 package.json）。
- 形态：`window.__ModuleLoader__.load({ id, factory(require) {... return { inject: ["slots"], apply(ctx) {...} } } })`，React 通过 `require("react")` 取。
- **胶囊**挂 `conversation.session.header.actions`（若该 slot 不渲染，回退 `conversation.session.header.utilities`）。
- **抽屉**不占左侧栏位：胶囊点击后在 header 下方浮层（`position: fixed` 右上，宽 320，`z-index` 高于内容区），点遮罩/ESC 关闭。
- 视觉：直接照 `docs/dsh-work-prototype/A3-chip-drawer-dsh.html`（工作区外：`../../docs/dsh-work-prototype/`），色值用 `--dsw-alias-*` 实名 token 且每个 `var()` 带回退。
- 三段胶囊文案：未打开 →「工作区」；正常 →「3 根 · 1 只读」；有 lost →「1/3 根 · 2 lost」+ 警示色。
- 抽屉内容自上而下：工作区名 → 根列表（`W`/`R` 徽标 + 路径 + 「主根」标记 + 存在性）→ `missing` 时黄条「2 根未授予 · 一键重授」→ 底部 `[重新授予]`。
- 数据来源只经上面三条路由，不直连引擎。

## 4. 已知约束（别踩）

- 授予是**会话级且进程 spawn 时固定**：抽屉必须提示「已打开的终端/构建进程要重启才拿到权限」。
- 子 agent 不继承授予：Lead 会话授予不影响成员会话。
- 路由返回必须是无损 JSON（`toLosslessJson` 已就位），client 侧不要依赖 `undefined` 字段。
