# dsh-workspaces

把「一个会话 = 一个工作目录」升级为 **一个会话 = 一个多根工作区**：在不改 DSH 源码的前提下，用插件把工作区里声明的多个根目录，按需注册为**当前会话**的可写根。

> 当前版本 **v0.8.1 = 抽屉里的字不再跟着宿主放大**：v0.8.0 打开后底部「子代理继承工作区授权」那行字明显大一圈——根因不在那一行，而在**继承**：`.dsw-pop` 从来没声明过 `font-size`，凡是没显式设字号的节点（那行标题、空态文案、路径第二行、徽标）全部继承到宿主文档默认字号（14~16px），于是跟旁边 12.5px 的目录名摆在一起像两个系统拼的。修法是**把字号钉在抽屉自己的层级里**：`.dsw-pop` 补 12px 基线兜底，新增 `.dsw-sec-title`（12.5/500，与目录行名称同级），其余按「标题 13 → 行名 12.5 → 按钮/空态 12 → 说明 11 → 路径/分区 10.5 → 徽标 10」重排为 0.5px 步进的阶梯，顺手统一了原来 10.5/11/11.5 三档混用的次级说明，并删掉 v0.8.0 重画后遗留的死样式（`.dsw-iconbtn` / `.dsw-lock` / `.dsw-ra-act` / `.dsw-btn--danger`）。从此「字号只能来自抽屉阶梯、不能来自宿主」由 `tests/css.test.js` 守门（继承链写死在表里，漏一个节点就红）。详见 `docs/dsh-workspaces-UI检讨_第三轮_字号.md`。
>
> 上一版 **v0.8.0 = 抽屉「看得懂、跟得上语言」**：三处改动。(1) **分区与路径可视**——抽屉固定宽度、按语义分三段（`工作区目录` / `本会话另加` / `需要处理`），每行第二行用 mono 小字显示真实路径（中段省略、点击复制），`W|R` 开关与「移除 / 重新授权」按行归属分段，不再混排；(2) **文案跟随宿主语言**——client 注册进宿主 `ctx.locale` 命名空间（`dsh-workspaces`），预览/桌面 GUI 里切换中英文即时生效，宿主没有 locale 服务时静默回退到内置 zh/en 字典 + `<html lang>`；(3) **错误码本地化**——宿主 `safety.js`/`routes.js` 只返回机器码（`not-absolute`/`outside-boundary`/`fs-unreadable`…）与原始 OS detail，人话文案移到客户端按语言映射，`error` 里不再有硬编码中文。同时删掉 v0.6.2 的「临时添加目录」分支（原生工作区并入后它已无存在意义——未登记会话现在显示的是真实的会话边界 + 可加目录）。详见 `docs/dsh-workspaces-UI检讨_第二轮_20261211.md`。
>
> 更早 **v0.7.0 = 把宿主原生工作区并进来**（修你真机遇到的那个缺陷）：以前插件只认自己的 `workspaces.yaml`，于是「新建会话」落在 DSH 自带的 `default-workspace` 上时被判成「未登记工作区」，胶囊退化成 `1 根 · 会话边界`、抽屉只有主根一行、也没有可加目录的上下文——而**它其实是原生登记过、真实可写的完整工作区**。v0.7 起工作区宇宙 = **原生 `workspaceRegistry` ∪ YAML 注册表 ∪ 覆盖层**：同一主根（按物理路径 realpath 比较，吃掉 `/tmp`→`/private/tmp` 这类差异）两源合成一个工作区，`id`/`name`/`roots` 沿用 YAML（手写优先），`nativeId`/`sessionIds` 取原生；原生独有工作区整体并入（`origin: native`）。判定顺序：**会话 id 命中 `sessionIds`（宿主 attachSession，最权威）→ 物理路径主根 → id==目录名**。这样 `default-workspace` 也会显示完整根列表、W|R 可切、可「添加目录」，底部「子代理继承」也回来了。v0.6.3 的视觉收敛、v0.6.2 临时授权、v0.6.1 真实边界、v0.6 越界门控、v0.5.2 会话级解析、v0.4 扇出与继承、v0.3 根实体模型全部保留。

## 为什么

DSH 的沙箱按会话授予可写根（`ctx.sandboxPolicy.registerWritableRoot`）。真实工作常常是「代码仓库 + 文档仓 + 素材目录」三四处来回改，逐个 `cd` 或反复 `/add-dir` 很碎；而把根开成 `~` 或整盘又等于放弃隔离。

dsh-workspaces 的目标形态：**工作区（workspaces.yaml）声明根与权限（RW/RO），会话内按需授予、可撤销、可审计**，UI 上表现为标题旁的胶囊 + 抽屉（A3 形态，已定稿原型），`lost` 状态（会话恢复后授权丢失）在 UI 里显式提示重授权。

## 目录

```
index.js             Host 装配：自动授予 + ws_workspace 工具 + 路由 + agent/created 绑定当前会话
client.js            Client 半区：标题旁工作区胶囊 + 工作区抽屉（A3 形态，plain JS 无构建）
probe/index.js       P0 探针模块：ws_probe 工具（status / inspect / grant / revoke），由 index.js 在闸门开启时装配
lib/manifest.js      注册表解析与校验（~/.dsh/workspaces/workspaces.yaml）
lib/roots.js         覆盖层（~/.dsh/workspaces/manual-roots.yaml）：新增根 + mode 覆写，原子读写与合并
lib/grants.js        GrantLedger：会话级授权台账（记录 + diff），不写盘
lib/active.js        「当前活跃工作区」解析 + active 块（v0.4 精确主根匹配 / expected / missing / lost）
lib/scope.js         v0.4 扇出：live 会话视图、同区会话判定、子代理继承闸门、按根聚合结果
lib/settings.js      工作区设置（~/.dsh/workspaces/settings.yaml）：子代理继承开关 + 工作区覆盖，原子写
lib/probe.js         探针逻辑：会话解析、目录预检、服务形状、grant/revoke 执行、渲染
lib/cold.js          v0.5.2 冷解析索引：sessionQuery → id/cwd（懒加载 + 4s TTL + 单飞）
lib/routes.js        HTTP 路由：/api/dsh-workspaces/{status,registry,path,grant,add,revoke,setmode,remove,inherit}（9 条；v0.5 起按 ?session= / body.sessionId 解析会话，契约见 docs/P1-CONTRACT.md）
lib/sdk.js           供后续 client 半区使用的占位 SDK（当前未启用）
cordis.patch.yml     bundle patch：单入口（探针由主插件按闸门自行装配）
tests/               node:test 单测（66 项，零外部依赖）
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

`ws_status()` 保留为 `action=status` 的只读别名。

工作区从哪来（v0.7）：**原生 WorkspaceRegistry ∪ `~/.dsh/workspaces/workspaces.yaml` ∪ 覆盖层 `manual-roots.yaml`**。原生工作区（宿主「新建会话」时自动建的那个 `default-workspace`）不需要你在 YAML 里再登记一遍——它本来就带真实可写根，插件现在会直接把它当工作区用（`origin: native`），同时也把它的 `sessionIds` 当作最权威的成员归属。宿主没挂 `workspaceRegistry` 时自动退回只认 YAML（`native.available=false` + 原因），行为与 v0.6 一致。授予只对**本会话**生效：resume、fork、子 agent 都要各自重新授予（P0 实测），这也正是 UI 里 `lost` 徽标的来源。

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

### 新增根（v0.3）

popover 里「添加目录」= 校验目录存在 → 对当前会话授予可写 → 写入覆盖层（幂等，重复添加不重复写）。等价 HTTP：`POST /api/dsh-workspaces/add {path}`；切模式 `POST /setmode {path, mode}`；移除 `POST /remove {path}`。模型侧暂无新增动作（保持 3 动作，避免工具面膨胀）。

### 工作区级扇出（v0.4）

一个工作区 = 一个沙箱边界组。授予/撤销不再只作用于「发起操作的那个会话」，而是覆盖**同工作区所有 live 会话**：

- **成员判定**：会话 `header.cwd` **精确等于**该工作区的主根（`roots[0]`）才算成员。子目录、次级根都不算 —— 前缀包含在复盘中会被证明会把「cwd 在根下子目录」的外部会话误吸进来（见 [docs/授权模型检讨_20261211.md](docs/授权模型检讨_20261211.md)）。
- **扇出**：`/grant` `/revoke` `/setmode` `/add` `/remove` 以及 `ws_workspace` 工具对同区所有 live 会话逐个执行，返回 `scope.sessions` 与按根聚合的 `granted[{path,sessions}]`；部分失败不中断（`failed[{path,sessions,error}]`）。
- **自动授予**：`agent/created` 时，root 会话照旧自动补授；**子代理会话**取决于继承开关（见下）。
- **子代理继承**：`~/.dsh/workspaces/settings.yaml` 的 `subagentInherit`（全局，默认 `true`）可被按工作区覆盖；popover 里「子代理继承：开/关」即写该文件。关掉只影响**新出现的**子代理会话，已授不回收。

```yaml
version: 1
subagentInherit: true          # 新增子代理会话是否自动继承本工作区授权
workspaces:
  - id: proj-a
    subagentInherit: false     # 本工作区覆盖
```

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

## 根模型（v0.3）

一个工作区的根 = 注册表声明根 ∪ 覆盖层新增根，按 `path` 去重后**同一优先级**参与最长前缀匹配与自动授予。

| 根类型 | `source` | 可切 `W`/`R` | 可移除 | 说明 |
|---|---|---|---|---|
| 会话边界根（= 会话 cwd） | `session` | ✗ | ✗ | v0.6.1：写权限来自会话 cwd 的沙箱边界，插件按根撤销无效 → 只显示「不可撤销」 |
| 声明根 | `registry` | ✓ | ✗ | 来自 `workspaces.yaml`，切只读即撤销，行保留 |
| 新增根 | `manual` | ✓ | ✓（「移除」） | 会话内「添加目录」产生，落 `manual-roots.yaml` |
| 审批根 | `approval` | ✓（`W` 幂等 / `R`＝收回） | ✗（收回即 `R`） | v0.6.1：越界审批卡批准后授予本会话的额外根，v0.6.3 起 `R` 即 `/revoke-grant` 收回（行随授权消失）；不写覆盖层 |

> v0.6.1 起 `roots` 的来源不再是「注册表 ∪ 覆盖层」，而是 **注册表 ∪ 覆盖层 ∪ 宿主实时边界**——审批根与会话 cwd 都会出行。胶囊根数也统一按 `roots` 计，数字与抽屉行永远一致。

`W` = 切 `rw` 并授予；`R` = 切 `ro` 并撤销。对 `registry`/`manual` 根只**改行内模式，不删行**，只有「移除」才删覆盖层条目；对 `approval` 根，`R` 就是收回本会话授权（行随之消失）。v0.4 起，这里的授予/撤销都会扇出到同工作区全部 live 会话（见上节）。

## 越界批准（v0.6）

两个宿主接缝，不动 DSH 源码、不自建弹窗：

1. **越界写 → 原生审批卡 → 授予本次会话**：监听 `tools/pre-execute`。`write`/`edit`/`apply_patch` 的目标落在会话可写根之外时，用原生 `approval.request` 问人；批准后把**目标所在目录**（目标不存在则取已存在的最近祖先）授予本会话，然后交回宿主执行；拒绝则直接 `deny`。系统目录、根、家目录、符号链接不做审批选项，直接拒绝。
2. **模型知情**：`systemPrompt.context`（`order: 118`）在每轮装配注入「本会话可写根」清单（RW/RO/待授予），模型不用盲试就知道边界。

纪律：插件自身任何异常都交回 `next()`，让宿主策略照常拒绝——插件永远不是放行路径。批准只授**本会话**；要给整个工作区放权仍走「添加根」。完整判定链表见 [docs/P1-CONTRACT.md](docs/P1-CONTRACT.md) §5。

**收回（v0.6.1）**：审批得来的根只活在宿主 `sandboxPolicy` 登记里、没有覆盖层条目，所以抽屉里给它「收回」（`POST /revoke-grant` → dispose 登记，行消失），不需要重启 DSH。cwd 主边界与已登记工作区根会被拒绝并给出引导（前者换会话/切只读，后者走 `W`/`R` 或「移除」）。

**未登记工作区（v0.6.1）**：会话 cwd 不在 `workspaces.yaml` 里时，胶囊不再假报「工作区 · 未打开」，而是显示「<cwd 末段> / N 根 · 会话边界」（虚线边框）——因为越界审批根在这种会话里同样生效，旧的「未打开」会和实际能力矛盾。

```bash
# 真机验证清单（重启 DSH 后）
# 1) 界外写一次：模型/工具写 /tmp 或 ~/Documents 外的文件 → 应出现原生审批卡
# 2) 点批准 → 写入成功，ws_workspace(status) 出现 source=approval 的根
# 3) 再写一次 → 不再弹窗
# 4) 点拒绝 → 工具报错文案含「已拒绝」与 ws_workspace 提示
```

## 已知限制（诚实清单）

- **Windows**：据宿主实现，`registerWritableRoot` 只对 file tools 生效，shell 不受约束；跨平台行为待实测。
- **主根不可撤销**：见上表；「额外」授予只影响台账。
- **扇出只覆盖 live 会话**：会话结束后授权随之消失；恢复（resume）后需重新走自动补授或手动点「全部重新批准」。
- **成员判定只看主根**：两个工作区若主根互为父子目录，cwd 永远只命中主根精确相等的那个；子目录会话不会被任何工作区认领。
- **新增根不清理磁盘**：「移除」只删登记，不删目录，也不会删覆盖层之外的任何东西。
- **审批根的收回是进程内有效**：`/revoke-grant` 撤的是本次进程的 `sandboxPolicy` 登记；DSH 重启后本就没有该登记（本来也不持久化），无需额外处理。
- **客户端 UI 未经真机全链路验证**：`npm run test:client` 是假 React 结构冒烟（槽位/token/文案/定位），真实 GUI 内的点击流仍需人工过一遍。
- 安装路径（profile bundles 注册）尚未端到端验证，见安装一节注记。

## 测试

```bash
npm test              # node --test "tests/*.test.js"，125 项，零依赖
npm run test:client   # client 半区冒烟（假 React，9 组断言：槽位/CSS token/胶囊/抽屉/定位/继承/i18n/路径省略/locale 接线）
npm run check         # node --check 各入口文件
```

覆盖：注册表与覆盖层归一化/合并/原子读写、路径展开与安全拦截、授权台账 diff、active 块（roots/lost/最长前缀）、探针四动作、十条路由（含 add/setmode/remove/revoke-grant 全链路）、插件注册面、client 槽位与文案、越界闸门（目标提取/边界判定/可授予目录/审批通过·拒绝·抛错·缺服务·系统目录七种分支）、v0.6.1 真实边界（审批根出行与收回、未登记会话按会话边界显示、cwd 主边界与已登记根拒收回）、v0.8.0 错误码契约（宿主发出的每个 `code` 在 zh/en 字典里都有文案、占位符成对、键集一致）、v0.8.1 字号阶梯（抽屉根必须有基线、每个承载文字的类都能解析到抽屉内字号、字号落在 0.5px 步进集合、层级单调不反）。

## 下一步（v0.9 候选）

0. 真机回归 v0.8.1：重开 DSH 打开抽屉，横向看一遍字号——底部「子代理继承工作区授权」应与上方目录名同大（12.5px）、说明小一号（11px），全文没有哪一行明显跳大；
1. 真机回归 v0.8.0 语言：把语言切到英文再切回中文，分区标题、路径第二行、`W|R`、错误提示应即时跟随且无混排；
1. 真机回归「路径第二行」：长路径中段省略 + 点击复制（`navigator.clipboard`）在沙箱 `file://` 预览里是否可用，不可用则退回「只显示不复制」；
2. 覆盖层支持跨工作区移动根、以及「声明根永久改 mode」（需改注册表而非覆盖层）；
3. 审批卡上展示「将授予哪个目录」；`bash` 越界命令的静态目标解析。
