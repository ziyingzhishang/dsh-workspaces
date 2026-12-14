<div align="center">

# dsh-workspaces

**[English](README.md) · 简体中文**

**一个会话，多个可写根。**<br>
给 DeepSeek Harness 装上「多根工作区」：把多个目录按需授予当前会话，随时收回，跨会话统一管理。

*One session, many writable roots — a multi-root workspace plugin for DeepSeek Harness.*

[![version](https://img.shields.io/badge/version-0.8.4-blue.svg)](CHANGELOG.zh-CN.md)
[![npm](https://img.shields.io/badge/npm-%40ziyingzhishang%2Fdsh--workspaces-cb3837.svg)](https://www.npmjs.com/package/@ziyingzhishang/dsh-workspaces)
[![tests](https://img.shields.io/badge/tests-132%20passing-brightgreen.svg)](tests)
[![platform](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows-6a737d.svg)](#已知限制诚实清单)
[![license](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)

<img src="docs/img/drawer-zh.png" width="360" alt="工作区抽屉：分区列出需要处理 / 工作区目录 / 本会话另加，每行可切写读、显示真实路径">

</div>

---

## 它解决什么问题

DSH 的沙箱按**会话**授予可写根（`ctx.sandboxPolicy.registerWritableRoot`）。而真实开发是「代码仓库 + 文档仓 + 素材目录」来回改。两种朴素解法都不好：反复 `/add-dir`、`cd` 切目录，碎且容易忘；把根开到 `~` 或整盘，等于放弃隔离。

中间那条路——**声明式的工作区 + 会话内按需授予 + 可见可撤销**——就是本插件。

| 没有插件 | 装了 dsh-workspaces |
|---|---|
| 会话只能写 cwd，跨仓改文档要重开会话或反复 `/add-dir` | 抽屉里对任意已声明根点一下「写」，即时可写 |
| 越界写被拒，只能人肉猜边界 | 越界写触发**原生审批卡**，批准即授予并记住（本会话内不再弹） |
| 到底哪几个根可写、哪个丢了授权，全凭记忆 | 胶囊 + 抽屉逐根显示 `写 / 读 / 待授权 / 已丢失 / 只读`，根数与行数永远一致 |
| 多会话各管各的，同一工作区要重复配置 | **工作区级扇出**：一次操作覆盖同工作区全部 live 会话 |
| 新建会话落在宿主自带工作区上时，插件「看不见」它 | **原生注册表 ∪ YAML ∪ 覆盖层**：宿主原生工作区直接可用 |

## 截图

<table>
<tr>
<td width="50%"><img src="docs/img/drawer-zh.png" alt="中文抽屉"><br><sub><b>抽屉（中文）</b>：三段式分区 · 每行真实路径（中段省略、点击复制）· 行级「写/读」</sub></td>
<td width="50%"><img src="docs/img/drawer-en.png" alt="English drawer"><br><sub><b>抽屉（English）</b>：文案跟随宿主语言，分区/按钮/错误码全部本地化</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/img/capsule-states.png" alt="胶囊四态"><br><sub><b>标题旁胶囊的四态</b>：可写（绿）· 混合（蓝，可写 N + 只读 M）· 待授权（黄，点开即重授）· 无目录（灰虚线）</sub></td>
</tr>
</table>

> 截图不是画的示意图：`tools/render-shots.mjs` 用**真实** `client.js` 组件、真实 CSS 与真实数据流（`chipState` / `rootRows`）渲染静态页，再 headless 截图。代码改了，重跑 `npm run shots` 就同步——图不会撒谎。

## 功能

- **多根工作区**：一个会话挂 N 个根，各自 `rw` / `ro`，按需授予。
- **胶囊 + 抽屉**（挂在会话标题栏右侧）：一眼看到边界状态，两三次点击完成授予/收回/加目录。
- **工作区级扇出**：授予、撤销、切模式对本工作区**所有 live 会话**同时生效，子代理可控继承。
- **越界审批接原生的卡**：界外写→原生审批→批准即授目标目录（目标不存在则取最近已存在祖先）→交回宿主执行；系统目录 / 根 / 家目录直接拒绝。插件自身异常一律 `next()`，**永不作放行路径**。
- **模型知情**：`systemPrompt.context` 每轮注入当前可写根清单，模型不必盲试边界。
- **原生工作区并入**：宿主「新建会话」自动建的 `default-workspace` 不用再手写 YAML，直接当工作区用（`origin: native`）。
- **双语言**：跟随宿主 `ctx.locale` 即时切换中/英文；宿主机码（`not-absolute` / `outside-boundary` …）在客户端映射成人话。
- **可审计**：`ws_workspace(status)` 随时给出根清单、来源、授予状态与丢失项。
- **零构建**：Host 与 Client 都是 plain JS（无打包器、无 TS 编译），改完重启即生效。

## 快速开始

前置：一个可用的 DSH（DeepSeek Harness）本机 profile，Node ≥ 20（开发环境 Node 24）。

两条路：在应用内的插件页装（不用终端），或走下面的命令行。

### 在应用内安装（不用终端）

桌面版自带插件管理器，装包与登记 profile 条目（bundle 已在清单里声明 `dsh.bundle.patch`）都由它完成，不必手改清单。

1. 侧边栏打开「插件」。
2. 点「添加插件」，在「包名或地址」里填 `@ziyingzhishang/dsh-workspaces` —— 同一个输入框也接受 GitHub 地址（`https://github.com/ziyingzhishang/dsh-workspaces`）或本地目录路径。
3. 「安装源」保持默认即可；只有当该源取不到这个包时才需要切换（可选 默认安装源 / npm 官方源 / 中国大陆镜像源 / 自定义地址）。
4. 点「安装」。出现「已安装，请重启 DSH 加载它」后，点「立即启用」，再重启 DSH。

后续升级：在插件页卸载，再装新版本 —— 第三方插件不提供自动更新。

### 从命令行安装

**1）从 npm 装进本机 profile**：

```bash
cd ~/.dsh/profiles/desktop
pnpm add @ziyingzhishang/dsh-workspaces
```

**2）加入 bundle 列表** —— 编辑 profile 的 `package.json`：

```json
"dsh": { "profile": { "bundles": [ "...", "@ziyingzhishang/dsh-workspaces" ] } }
```

**3）安装依赖并重启 DSH**：

```bash
pnpm install
```

重启后，会话标题栏右侧应出现工作区胶囊；会话里应能用 `ws_workspace` 工具。打开抽屉即可添加目录。

### 从源码安装（开发用）

```bash
git clone https://github.com/ziyingzhishang/dsh-workspaces.git
cd ~/.dsh/profiles/desktop
pnpm add "link:/absolute/path/to/dsh-workspaces"
```

同样改 bundle 列表后重启。源码模式下 `client.js` 直接从工作副本加载，改完重启即生效。

> 发布到 npm 的 tarball 只含插件本体（`index.js`、`client.js`、`probe/index.js`、`lib/*.js`、`cordis.patch.yml`）；测试、工具脚本与 `docs/` 下的检讨文档留在仓库。`prepublishOnly` 会在每次发布前跑 `npm run check && npm test`。

**（可选）P0 权限边界探针**，用来体检宿主接缝：

```bash
export DSH_WORKSPACES_PROBE=1     # 或建空文件 ~/.dsh/workspaces/probe.on
```

```js
ws_probe({ action: "inspect" })                        // 宿主是否有 sandboxPolicy / tools / sessions
ws_probe({ action: "grant", path: "/abs/path" })       // 只对当前会话授予
ws_probe({ action: "revoke", path: "/abs/path" })      // 撤销
```

未开闸时零副作用：不注册工具、不写盘。

## 使用

### 界面

| 位置 | 操作 | 结果 |
|---|---|---|
| 标题栏胶囊 | 单击 | 打开/关闭抽屉 |
| 抽屉 · 根行 | `写` / `读` | 切 `rw` / `ro`（撤销读即收回授权，行保留） |
| 抽屉 · 根行 | 点路径 | 复制真实绝对路径 |
| 抽屉 · 需要处理 | `重新授权` / `全部重新授权` | 修 `lost`（会话恢复后授权失效） |
| 抽屉 · 底部 | `+ 添加目录` | 校验存在 → 授予本会话 → 落覆盖层（幂等） |
| 抽屉 · 底部 | `子代理继承` 开关 | 新建子代理会话是否自动获得同一写边界 |
| 抽屉 · 本会话另加 | `移除` | 只删登记，不删目录 |

### 模型侧工具

```js
ws_workspace({ action: "status" })                      // 工作区 / 各根 / 授予状态 / lost
ws_workspace({ action: "grant" })                       // 授予当前工作区全部 rw 根（= 重授 / 修 lost）
ws_workspace({ action: "revoke", path: "/abs/root" })   // 撤销单个根
```

`ws_status()` 保留为 `action: "status"` 的只读别名。

### 注册表

`~/.dsh/workspaces/workspaces.yaml`（缺失按空表处理；YAML 里手写的 `id`/`name` 优先于原生）：

```yaml
version: 1
workspaces:
  - id: proj-a
    name: 项目 A
    roots:
      - path: /Users/me/code/proj-a      # 必须绝对路径
        mode: rw                          # rw | ro，缺省 rw
      - path: /Users/me/docs/proj-a
        mode: ro
```

设置文件 `~/.dsh/workspaces/settings.yaml`（全局 `subagentInherit`，可按工作区覆盖）：

```yaml
version: 1
subagentInherit: true
workspaces:
  - id: proj-a
    subagentInherit: false
```

覆盖层 `~/.dsh/workspaces/manual-roots.yaml` 由插件维护（「添加目录」/ 切模式写入，原子写），手改也无妨。

> 校验纪律：`id` 必填唯一、根必须是绝对路径、`mode` 只收 `rw|ro`。坏根被丢弃并记入 `errors`，**不会**让整张表失败。

## 工作原理

```mermaid
flowchart TD
  A[宿主 WorkspaceRegistry<br/>原生工作区 · sessionIds] --> D[工作区宇宙<br/>按 realpath 主根合并]
  B[workspaces.yaml<br/>声明根与 rw/ro] --> D
  C[manual-roots.yaml<br/>会话内新增根 · 模式覆写] --> D
  D --> E[按会话解析<br/>id 命中 → realpath 主根 → 目录名比对]
  E --> F[sandboxPolicy.registerWritableRoot<br/>逐根授予 · 工作区级扇出]
  F --> G[胶囊 / 抽屉 · ws_workspace 工具<br/>systemPrompt.context 边界清单]
  H[tools/pre-execute<br/>越界写] --> I[原生 approval.request 审批卡]
  I -->|批准| F
  I -->|拒绝| J[deny · 交回宿主]
```

四个宿主接缝，**不改 DSH 一行源码**：

1. `sandboxPolicy.registerWritableRoot` —— 授予/撤销的唯一通道（返回 dispose，撤销即调用）。
2. `tools/pre-execute` —— 越界写拦截；插件异常一律 `next()`，宿主策略照常拒绝。
3. `approval.request` —— 直接复用原生审批卡，不自建弹窗。
4. `systemPrompt.context`（`order: 118`）—— 每轮把可写根清单喂给模型。

客户端另外挂在 `conversation.session.header.actions` 槽位（胶囊）与 `shell.overlay` 根层（抽屉），两者靠模块级 store 通信。

## 权限模型

一个工作区的根 = 注册表声明根 ∪ 覆盖层新增根 ∪ **宿主实时边界**，按 `path` 去重后同一优先级参与最长前缀匹配与自动授予。

| 根类型 | `source` | 切 `W`/`R` | 可移除 | 说明 |
|---|---|---|---|---|
| 会话边界根（= 会话 cwd） | `session` | ✗ | ✗ | 写权限来自会话 cwd 的沙箱边界，按根撤销无效 → 只显示不可撤销 |
| 声明根 | `registry` | ✓ | ✗ | 来自 `workspaces.yaml`，切只读即撤销，行保留 |
| 新增根 | `manual` | ✓ | ✓ | 会话内「添加目录」产生，落覆盖层 |
| 审批根 | `approval` | ✓（`W` 幂等 / `R` = 收回） | ✗（收回即消失） | 越界审批卡批准后授予本会话，不写覆盖层、不必重启 |

`W` = 切 `rw` 并授予；`R` = 切 `ro` 并撤销。**成员判定只看主根**：会话 `header.cwd` 必须**精确等于**工作区主根（`roots[0]`）才算成员——前缀匹配会把「cwd 在根下子目录」的外部会话误吸进来，见 [授权模型检讨](docs/授权模型检讨_20261211.md)。

## 已知限制（诚实清单）

- **Windows**：据宿主实现，`registerWritableRoot` 只对 file tools 生效，shell 可能不受约束；跨平台行为待实测。
- **主根不可撤销**：见上表；对会话 cwd「额外」授权只影响台账。
- **扇出只覆盖 live 会话**：会话结束授权即消失；resume 后需重新自动补授或点「全部重新授权」。
- **成员判定只看主根**：两个工作区主根若互为父子目录，cwd 永远只命中精确相等的那一个。
- **「移除」不清理磁盘**：只删登记，不删目录。
- **审批根收回是进程内有效**：撤的是本次进程的 `sandboxPolicy` 登记（本就不持久化），重启后无需额外处理。
- **客户端 UI 未经全链路真机回归**：`npm run test:client` 是假 React 的结构冒烟（槽位/token/文案/定位），真实 GUI 点击流仍建议人过一遍。
- **应用内安装只验证到「装前检查」**：「添加插件」弹窗能从两个 registry 解析到 `@ziyingzhishang/dsh-workspaces`，在本机回答的是「该插件已安装」；干净 profile 上的首次安装尚未复现。命令行路径是端到端跑通过的那条。

## 开发

```bash
npm test            # node --test "tests/*.test.js" —— 132 项，零外部依赖
npm run test:client # client 半区冒烟（假 React，9 组断言）
npm run check       # node --check 各入口 + 文档门禁
npm run shots       # 重生成 README 截图：真实组件渲染静态页 → 无头 Chromium 出图（2x）
```

覆盖：注册表与覆盖层归一化/合并/原子读写、路径展开与安全拦截、授权台账 diff、active 块（roots/lost/最长前缀）、探针四动作、**十条路由**（含 add / setmode / remove / revoke-grant 全链路）、插件注册面、越界闸门（目标提取 / 边界判定 / 可授予目录 / 审批通过·拒绝·抛错·缺服务·系统目录七分支）、真实边界（审批根出行与收回、未登记会话按会话边界显示）、错误码契约（宿主每个 `code` 在 zh/en 字典都有文案、占位符成对、键集一致）、字号阶梯（抽屉根必须有基线、每个承载文字的类都能解析到抽屉内字号、层级单调不反）。

```
index.js            Host 装配：自动授予 + ws_workspace 工具 + 路由 + agent/created 绑定当前会话
client.js           Client 半区：标题旁胶囊 + 工作区抽屉（plain JS，无构建）
probe/index.js      P0 探针：ws_probe（status / inspect / grant / revoke），由闸门装配
lib/manifest.js     注册表解析校验        lib/roots.js     覆盖层原子读写与合并
lib/native.js       原生 WorkspaceRegistry 适配    lib/active.js  活跃工作区 + active 块
lib/grants.js       会话级授权台账        lib/scope.js     工作区扇出 / 子代理继承闸门
lib/safety.js       路径安全与可授予判定   lib/routes.js    10 条 HTTP 路由
lib/settings.js     设置文件原子写        lib/cold.js      冷会话解析索引
lib/probe.js        探针实现              lib/gate.js      探针闸门
tools/              README 截图生成（真实组件渲染 + headless 截图）
tests/              20 个 node:test 文件，132 项
docs/               DESIGN · P0-RESULTS · P1-CONTRACT · 两轮 UI 检讨（第二轮/第三轮）· 授权模型检讨 · v0.8.4 真机验证
```

文档：[设计接缝与决策](docs/DESIGN.md) · [P0 实测结论](docs/P0-RESULTS.md) · [Host↔Client 契约](docs/P1-CONTRACT.md) · [探针 Runbook](docs/P0-PROBE-RUNBOOK.md) · [UI 检讨·第二轮](docs/dsh-workspaces-UI检讨_第二轮_20261211.md) · [UI 检讨·第三轮（字号阶梯）](docs/dsh-workspaces-UI检讨_第三轮_字号.md) · [授权模型检讨](docs/授权模型检讨_20261211.md) · [v0.8.4 真机验证](docs/真机验证_v0.8.4_20261214.md) · [更新日志](CHANGELOG.zh-CN.md) · [English](README.md)

> `docs/` 下的设计与实测文档目前只有中文（面向实现者）；README 与更新日志为英文 + 简体中文双语。

## License

[MIT](LICENSE) © 2026 Stone Ray
