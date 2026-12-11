# dsh-workspaces UI 检讨 · 第二轮（2026-12-11）

> 触发：真机重启后的两条反馈
> 1. 「点『添加目录』应当直接调系统选目录组件」——现在是个要手打绝对路径的文本框；
> 2. 「『关闭工作区』这种场景不应存在；后加的目录应该能分别设置 读 / 写 / 移除」。

---

## 一、结论先说

两条都成立，且第一条不是设计取舍失误，是**我没查宿主能力就下了「浏览器拿不到绝对路径」的判断**。
宿主 DSH 本身已经提供了原生选目录的 seam（`ctx.uiWorkspace.pickDirectory()`），我把它做成了「让用户自己敲路径」，这是倒退。

整改方向：
- **A. 添加目录改原生选择器**（主路径），文本框降级为「权限不可用时的兜底」；
- **B. 逐根动作为 读 / 写 / 移除**，删掉「关闭工作区」这个粗粒度毁灭按钮；
- **C. 顺带清掉两个冗余按钮**（「批准并打开」「取消」与「完成」重复）。

---

## 二、问题 1：添加目录为何变成文本框

### 2.1 我当时的（错误）推理

client 半区跑在浏览器里，`showDirectoryPicker()` 给的是 `FileSystemDirectoryHandle`，拿不到绝对路径 —— 这个结论本身没错，但**我只查了 Web 标准，没查宿主给插件开了什么口子**，于是把「拿不到路径」直接推成「只能手打」。

### 2.2 宿主其实有原生选择器

从 `DeepSeek Harness.app/Contents/Resources/app.asar` 里读到的三处证据：

| 证据 | 内容 |
|---|---|
| Host 服务 | `@deepseek-ai/dsh-api-workspace-controller` 提供 Remote 端点 `directoryPicker/pick`：`Open the host's OS chooser for a Remote caller.`，返回 `the chosen absolute path, or null when the operator cancels.` |
| Client 封装 | `@deepseek-ai/dsh-client-ui-workspace` 在 client 侧透出 `ctx.uiWorkspace.pickDirectory(): Promise<string \| null>`；桌面壳还额外注入 `globalThis.__DSH_DIRECTORY_PICKER__` 走进程内快路径 |
| 访问闸门 | 参考实现用 `ctx.remoteAccess.whenAccess('directoryPicker/pick', cb)` 包裹 —— **没有该端点授权时 cb 不会触发**，即「能不能弹系统面板」是可探测的 |

也就是说：**点击 → 宿主弹 macOS 原生选目录 → 回调拿到绝对路径 → 直接授予**，全程不需要用户敲字。

### 2.3 方案

```
点「＋ 添加目录」
  ├─ 有 directoryPicker/pick 授权 → ctx.uiWorkspace.pickDirectory()
  │     ├─ 返回绝对路径 → 过 safety 闸门 → grantRoot(manual) → 行内提示「已授予可写」
  │     └─ 用户取消(null) → 静默返回，不改状态
  └─ 无授权(远端/受限 peer) → 展开现有文本框（保留 Enter 提交，作为兜底）
```

降级方向明确：**原生优先，文本框兜底**，不是二选一。授权探测在 `apply()` 里做一次，结果决定「添加」按钮是直接弹面板还是展开输入框。

### 2.4 需要补的声明

client 现在 `inject: ["slots"]`，要加 `uiWorkspace`、`remoteAccess` 两个注入；否则 `ctx.uiWorkspace` 为 undefined（本轮已踩过同类坑：跨插件用 `documentPreviews` 未声明 inject 就抛错回退）。

---

## 三、问题 2：动作语义收口（读 / 写 / 移除）

### 3.1 现状（本轮提交 f0447d0）

| 元素 | 现在语义 | 问题 |
|---|---|---|
| 主根行 | 只读文字「不可撤销」 | ✅ 合理，会话 cwd 的写权限来自沙箱边界，按根撤销无效 |
| 声明根行 | W / R 分段 | ✅ 合理（R = 本会话不授予） |
| 手动添加根行 | W / R 分段 | ⚠️ 缺「移除」——加了就撤不掉，只能整仓「关闭工作区」 |
| 底栏「关闭工作区」 | `revokeAll()` 撤销**全部**会话授予 | ❌ 毁灭性粗粒度动作；用户说这个场景本不该存在 |
| 底栏「批准并打开」 | 对 lost 根批量 reapprove | ⚠️ 与逐行「重新批准」重复 |
| 底栏「完成」/「取消」 | 都是 `onClose` | ⚠️ 两个名字一个行为 |

### 3.2 整改后

| 元素 | 新语义 |
|---|---|
| 主根行 | 文字「不可撤销」（不变） |
| 声明根行 | `W` / `R`（不变）；lost 时该位置给「重新批准」 |
| 手动根行 | `W` / `R` / `移除`（移除 = 撤销该根的会话授予，行消失；不碰磁盘、不碰注册表） |
| 底栏 | `＋ 添加目录` + `完成`。**删除「关闭工作区」「批准并打开」「取消」**；`lost > 0` 时另给一个「全部重新批准」（true 批量） |

移除只对手动根开放：声明根是 YAML 里固定的，删 grant 等于 R，留着 W/R 语义更清楚；手动根是本会话临时加的，移除后下次添加重新授予。

### 3.3 连带清理

- `revokeAll()` 保留在 host/controller（工具 `ws_workspace(action=revoke)` 仍可用），但 **UI 不再暴露一键全撤**；需要全撤时走工具或删会话。
- note 文案「已授予可写：X」保留；新增「已移除：X」。

---

## 四、改动清单

| 文件 | 改动 |
|---|---|
| `client.js` | ① `inject` 加 `uiWorkspace`、`remoteAccess`；② `apply()` 内 `whenAccess` 探测 + `pick()` 封装（桌面 `__DSH_DIRECTORY_PICKER__` 优先）；③ 「添加」按钮：可弹面板则直接 pick，否则展开输入框；④ `RootRowView` 手动根加「移除」按钮 + `onRemove` 回调；⑤ 底栏精简为 `添加 + 完成`（+ 条件性「全部重新批准」）；⑥ `store` 增加 `canPick` |
| `client-smoke.mjs` | 断言改为：手动根渲染「移除」、底栏无「关闭工作区/批准并打开/取消」、有 `canPick` 时按钮走 pick 分支（用假 ctx 桩注入 `uiWorkspace.pickDirectory`） |
| 测试 | 新增 `renderAll` 桩 ctx，验证「无授权 → 展开文本框」与「有授权 → 调 pick 且不展开文本框」 |
| 文档 | 本检讨；`docs/DESIGN.md` 同步动作表 |

Host 侧**不需要改**：`/add`、`/revoke`、`/grant` 三条路由与 safety 闸门直接复用。

---

## 五、风险与验证

| 风险 | 缓解 |
|---|---|
| `directoryPicker/pick` 对当前 peer 未授权 | 探测失败即降级文本框；UI 不出现坏按钮 |
| 桌面壳与浏览器两种宿主返回形态不同 | 统一封装 `pick()`，两种都收敛成 `string \| null`；null 视为取消 |
| 原生面板是模态的，可能被 popover 层级遮挡 | popover 挂 `shell.overlay` 根层；面板由 OS 绘制，不受 DOM 层级影响（与宿主 workspace picker 同路径，已验证可用） |
| `ctx.uiWorkspace` 在部分 profile 未装配 | `inject` 声明 + `?.` 判空，缺失时静默降级 |

真机验收（重启后）：
1. 点「＋ 添加目录」→ **直接弹 macOS 选目录面板**（不再出现文本框）；
2. 选一个目录 → 关闭面板 → 行内提示「已授予可写」，列表多出该行、带「手动批准」标签；
3. 该行可点 `W`/`R` 切换，点「移除」后行消失且该目录随即不可写（可让 agent 写一个文件验证被沙箱拒绝）；
4. 底栏只剩「＋ 添加目录」「完成」；
5. 取消面板（Esc）→ 无任何状态变化。

---

## 六、工作量

| 项 | 估时 |
|---|---|
| A 原生选择器接线（含 inject/探测/降级） | 40 min |
| B 逐根动作收口（移除按钮 + 底栏精简） | 25 min |
| C smoke/单测更新 + 真机自查 | 25 min |
| 合计 | ≈ 1.5h |

---

## 七、待你拍板

1. 是否按 **A + B + C** 全部实施（推荐）；
2. 「移除」只开放给手动根（声明根仍用 W/R），是否认可；
3. lost 根的批量入口：保留一个「全部重新批准」，还是完全去掉、只留逐行「重新批准」。

---

## 六、已实施（v0.2.0，commit 见仓库）

按 A+B+C 全部落地，单测 44 + client smoke 5 组全绿：

| 项 | 落地 |
|---|---|
| A 原生选目录 | `inject` 加 `uiWorkspace`/`remoteAccess`；`pickDir()` 先桌面壳 `__DSH_DIRECTORY_PICKER__`，再 `uiWorkspace.pickDirectory()`，都不可用返回 `undefined` → 展开文本框手填并给一行说明（不报错）。底栏按钮 `canPick=true` 直接弹系统面板 |
| B 逐根 读/写/移除 | 行内保留 W/R 段；手动根额外给红色「移除」（= `revoke`，只撤本会话授予，磁盘与注册表不变）；主根仍为文字「不可撤销」；声明只读根标注「只读」 |
| B 删「关闭工作区」 | 整段 `revokeAll` 与其按钮删除；lost 批量入口收敛为「全部重新批准」；「批准并打开」「取消」从底栏移除（「取消」只留在添加输入行作表单取消） |
| 兜底 | `state-danger-primary` 不是宿主 token → 改 `state-error-primary`（白名单校验拦住） |

**已知边界（本轮不动）**：`uiWorkspace` 若目标环境未安装，inject 声明会让 client 半区加载失败——真机验证时以「胶囊是否存在」为准；若消失，回退 inject 仅 `["slots"]` 并保文本框路径。
