# P0 结论（已跑完）

状态：**两轮实测完成，六问中 5 问有真机证据、1 问（resume lost）仅有源码+观察旁证**。执行方法见 [P0-PROBE-RUNBOOK.md](P0-PROBE-RUNBOOK.md)。对 P1 的三条输入在最后一节。

## 环境

- DSH：Desktop 版，2026-12-11 两次重启后实测（第 2 轮 GUI `http://127.0.0.1:65282`）
- 平台：macOS（Apple Silicon）· Node 24
- 会话：`session-7286e301-…`（root，workspace-write）· 工作区 `/Users/xudong/Documents/04_AI_Space/AI 统一`
- 探针闸门：`~/.dsh/workspaces/probe.on` 存在 → 探针装配
- 授予目标：`/Users/xudong/dsw-p0-target`（工作区外的空目录，专为实验新建）

## 观察表（六问）

| # | 问题 | 实测 | 与先验是否一致 |
|---|---|---|---|
| 1 | `sandboxPolicy` 存在性与方法签名 | 服务存在，方法：`registerWritableRoot / resolve / overrideOf / sessionWorkspaceRoot`。`registerWritableRoot(session, dir)` 实测可调、接受真实 Session 对象、无异常返回 | ✅ 一致 |
| 2 | 授予是否影响同进程其他会话 | **否**。root 会话授予后，同进程 subagent（独立 session，`permissionPreset=workspace-write`）`touch` 该目录 → `exit=1`，`Operation not permitted` | ✅ 一致（授予是会话级的） |
| 3 | 重启后 resume 原会话是否 `lost` | 半证据：第 1 轮跨重启 resume 后 `ws_status` 显示「已授予：空」（当时无任何授予，故只能证明「不继承历史」，不能证明「曾有授予也会 lost」）。**未做「先授予再重启」的直接测** | ⚠️ 未直接验证；源码语义 + 该观察一致 |
| 4 | 已存在的进程是否立刻获权 | **否**。先起一个长命 bash（`sleep 12; echo > 目标/race-after-grant.txt`），在它睡眠期间授予 → 该写仍 `Operation not permitted`；随后**新起**的 bash 写同一目录成功。即沙箱 profile 在**进程 spawn 时固定** | ✅ 一致 |
| 5 | 撤销是否即时 | **是**。`revoke` 后立刻用原生 write 写同一路径 → `[sandbox: file access denied under workspace-write mode]`；系统提示里的「Additional writable directories」同时消失 | ✅ 一致 |
| 6 | shell 是否受同一约束 | **是**。未授予时 `touch` 被内核 EPERM 拒绝；授予后**新起**的 bash 写入成功（macOS 上授对对受限子进程同样生效，与 Windows 不同） | ✅ 一致（与 Windows 的差异也确认） |

## 关键补充发现（不是六问里的，但影响 P1）

1. **授予立刻反映到会话上下文**：`grant` 之后同一会话的系统提示里立即出现 `Additional writable directories: ["/Users/xudong/dsw-p0-target"]`，撤销后立即消失 —— 说明授予是「活的对象」而非写入配置文件。
2. **拒绝有两种文案**：file 工具走宿主守卫（`[sandbox: file access denied under workspace-write mode]` + 可提权提示）；bash 里的写入走内核 Seatbelt（`Operation not permitted` EPERM）。P1 的错误归一必须两种都认。
3. **工具输出必须无损 JSON**：探针首次调用 `grant/revoke` 时，返回值里带 `undefined` 键 → 宿主报 `value is not lossless JSON`，**真实结论被吞掉**（但副作用已成执行）。已加 `toLosslessJson` 递归清洗（本文件第 2 轮实测即靠系统提示旁证出结论）。
4. **`/tmp` 在本机是默认可写的**（workspace-write 下 `mkdir /tmp/xxx` 与写入均成功），所以 P0/P1 的「拒绝」基线**不能**用 `/tmp`，必须用主目录下的路径。
5. **服务可达性**：未写进 `inject` 的服务，`ctx.<name>` 直接抛错；用 `ctx.get(name)` 反射可读到。探针据此保持「不 inject sandboxPolicy 也能加载并如实报告」的特性。

## 对 P1 的输入

- **授予时机**：打开工作区时就对「当前活跃 Session」授予（必须传 Session 对象身份，不能传 id 字符串）；任何 resume / fork / 新 subagent 会话都要**各自重新授予**，不能靠继承。
- **`lost` 提示策略**：因为 (a) 授权不随历史保存、(b) 已有进程不获权，UI 的「lost」不能只判「是否授予过」，还要判「本会话当前是否持有」；重启/恢复后一律显示「待授予」，并提供一键重授。**已打开的终端/构建进程需要重启才拿到权限**，这条要写进抽屉的提示文案（"新命令才生效"）。
- **兜底 / 审批卡**：宿主已有的 `file` 拒绝文案自带提权提示，P1 不需要自建拦截卡；只需把「工作区外写入」映射成插件侧的显式提示 + 一键授予。子 agent 无继承权限 → 派工给成员时若需写工作区外，必须由 Lead 会话内先授予对应成员会话（或让成员自行申请审批）。
- **未测到 / 存疑**：
  - 六问 #3（授予后重启是否 `lost`）——未直接测；建议 P1 落地抽屉时用一条真机用例补测。
  - 路由 `/api/dsh-workspaces/*` 是否真的注册成功——未鉴权一律 401，curl 无法区分；要在 GUI 侧（带 Cookie）验证。
