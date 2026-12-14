# P0 权限边界探针 · 操作手册

目的：在**不改 DSH 源码**的前提下，用 6 步实测把 `registerWritableRoot` 的真实语义测出来，作为 P1 授予策略的输入。
结论回填到 `docs/P0-RESULTS.md`（本文末尾有模板）。

> 全程只做一次授予、一次撤销，作用域限于当前会话；出现「写到了预期之外的位置」立即停止并记录。

## 0. 前置

- [ ] DSH 已重启，且 profile 的 bundle 列表含 `@ziyingzhishang/dsh-workspaces`（见 README 安装一节）
- [ ] 准备一个**一次性**验证目录：`mkdir -p /tmp/dsw-p0 && echo hi > /tmp/dsw-p0/a.txt`
- [ ] 该目录**不在**当前会话工作区内（这是探针的关键：验证「跨出 workspace 的根授予」）
- [ ] 记下当前会话工作区：`pwd` → 记为 `WS0`

## 1. 开闸并确认服务形状

```bash
DSH_WORKSPACES_PROBE=1 <启动 DSH 的命令>   # 或用文件闸门
```

或：

```bash
mkdir -p ~/.dsh/workspaces && touch ~/.dsh/workspaces/probe.on   # 然后重启 DSH
```

会话内：

```
ws_probe(action="inspect")
```

**预期**：`sandboxPolicy.present = true`，`methods` 含 `registerWritableRoot`（可能还有 `overrideOf` / `snapshot` 之类，如实抄下来）。
**若 present=false**：宿主没有暴露该服务 → 记录实际 `serviceKeys`，P1 方案改走「审批卡 + 显式写」路线，停止后续步骤。

| 记 | 值 |
|---|---|
| sandboxPolicy.methods | |
| serviceKeys | |
| sessions / tools present | |

## 2. 基线：未授予时写入应被拒

在 `/tmp/dsw-p0/` 里新建文件（用写文件工具或 shell 均可）：

- 写工具：尝试写 `/tmp/dsw-p0/probe-baseline.txt`
- shell：`echo x > /tmp/dsw-p0/shell-baseline.txt`

**预期**：写工具被沙箱拒绝（`[sandbox: file access denied under ...]`）；shell 结果取决于宿主策略，**如实记录**（这本身是判定项：Windows 下 shell 不受约束的先验，在 macOS 上是否一致）。

```
ws_probe(action="status")   # grants 应为 []
```

## 3. 授予

```
ws_probe(action="grant", path="/tmp/dsw-p0")
```

**预期**：`ok=true`，`data.grants` 含该路径；返回里能看到底层调用是否成功（拿不到返回值时记录 `note`）。
**若报错**：把错误全文抄进结果表——错误形态决定 P1 要不要 try/catch 兜底。

## 4. 授予是否立刻影响「已存在的进程」

紧接着**不重启**，再写一次 `/tmp/dsw-p0/probe-after-grant.txt`。

**预期（先验）**：仍在**新进程**里才生效 → 写工具可能仍被拒。如实记录，这是问题 4 的答案。

## 5. 会话作用域与 lost 状态

1. 当前会话 `ws_probe(action="status")` → 应能看到 1 条 grant；
2. **新开一个会话**（同一 DSH 进程），跑 `ws_probe(action="status")`
   → 若看到 0 条：授予是**会话级**，符合设计；若看到 1 条：授予是**进程级**，P1 必须做跨会话隔离；
3. **重启 DSH**，恢复（resume）原会话，再 `ws_probe(action="status")`
   → 预期 0 条 = UI 的 `lost` 状态成立，P1 必须提供「重新授权」入口。

| 场景 | grants 数 | 结论 |
|---|---|---|
| 同一会话 | | |
| 同进程新会话 | | |
| 重启后 resume 原会话 | | |
| fork 出的子会话 | | |

## 6. 撤销与收尾

```
ws_probe(action="revoke", path="/tmp/dsw-p0")
ws_probe(action="status")          # grants 应为 []
```

再写一次 → 预期恢复被拒（若仍能写，说明撤销不即时，P1 需读快照而非缓存）。
收尾：`rm -rf /tmp/dsw-p0`，删掉 `~/.dsh/workspaces/probe.on`（若用了文件闸门）。

## 结论模板（填进 docs/P0-RESULTS.md）

```markdown
### 环境
- DSH 版本 / 启动命令：
- 平台：macOS <ver> · Node <ver>
- 会话：<session id> · 工作区 <WS0>

### 观察
| # | 问题 | 实测 | 与先验是否一致 |
|---|---|---|---|
| 1 | 服务存在性与签名 | | |
| 2 | 授予是否影响其他会话 | | |
| 3 | resume 后是否 lost | | |
| 4 | 已存在进程是否获权 | | |
| 5 | 撤销是否即时 | | |
| 6 | shell 是否受同一约束 | | |

### 对 P1 的输入
- 授予时机：
- lost 提示：
- 兜底/审批卡：
- 未测到 / 存疑：
```

## 失败分支速查

| 现象 | 处理 |
|---|---|
| `ws_probe` 不存在 | 闸门没开或插件未加载；先 `ws_status` 在不在 |
| `inspect` 里 sandboxPolicy 缺失 | 停止，改路线（审批卡 + 显式写），把 serviceKeys 抄全 |
| grant 抛错 | 抄全文，别重试第三次；换路径形态（有无尾斜杠 / symlink）各试一次即止 |
| 授予后仍写不进 | 记录，并与「新进程是否可写」对比，结论可能是「需在会话创建时注册」 |
