# 更新日志

**[English](CHANGELOG.md) · 简体中文**

版本号遵循 `0.x` 语义：`0.8.x` 为界面上可见的修复与打磨，`0.x.0` 为能力新增。每条都写明**根因**而不只是改了什么——这份日志同时是决策记录。

## v0.8.4

**打包：插件现在可以从 npm 装，包名 `@ziyingzhishang/dsh-workspaces`。** 它无法沿用开发名 `@local/dsh-workspaces` 发布：`@local` 只是本地链接用的占位作用域，不是本账号在 npm 上拥有的 scope，`npm publish` 会被直接拒绝。改名后，「发布身份」与「`cordis.patch.yml` 里插入插件行时用的包名」是同一个，用户装的就是文档里写的。

- **新增**：`publishConfig.access = "public"`（scoped 包默认是私有），`engines.node >= 20` 与文档里的前置保持一致，`prepublishOnly = npm run check && npm test` —— 语法检查或测试不过，就发不到 registry。
- **变更**：README 与更新日志的安装说明改为 `pnpm add @ziyingzhishang/dsh-workspaces`；原来「把 clone 链接进 profile」的流程保留为 *从源码安装* 一节，开发时用它更顺手（该模式下 GUI 直接从工作副本加载 `client.js`）。
- **不变**：发布包只含插件本体（`index.js`、`client.js`、`probe/index.js`、`lib/*.js`、`cordis.patch.yml`，外加两份 CHANGELOG）。测试、截图工具与 `docs/` 下的检讨文档留在仓库里——文档维持中文是明确决定，英文只作为入口（README 与这份日志的双语版）。
- **真机验证**：从 npm 装进 `~/.dsh/profiles/desktop` 后，插件在宿主里显示为运行中（enabled），胶囊显示「1 个可写」，抽屉三区块正常展开；在 设置 → 通用设置 → 语言 之间切换 中文 ↔ English，抽屉文案与胶囊的可访问标签即时跟随，无需重启。**没验到的部分**（待授权/空态、插件卡片缺 description 行——属宿主 registry 元数据缓存，非插件问题）写进了[真机验证记录](docs/真机验证_v0.8.4_20261214.md)，不含糊过去。
- **文档门禁**：`npm run check` 现在会跑 `tools/check-docs.mjs`（也可单跑 `npm run check:docs`），过时的 README 再也不可能跟着版本一起发出去。它不信文字、直接**实测**测试数（badge、正文「N 项」、目录树 block 三处都对齐），校验所有相对链接/图片可解析、双语互链闭环、英文文件里不许混中文、每份 `docs/` 笔记必须在两个 README 里被列出，并让 `package.json`／最新 git tag／CHANGELOG 首条版本号三方一致。它当场抓到了真实漂移：两个 README 都还写着 *125 项 / 19 个文件*（实际 132 / 20），且第二轮、第三轮 UI 检讨都没被链接。加 `--remote` 还会对每个链接路径在 `raw.githubusercontent.com` 上做 HEAD 实测。

## v0.8.3

**修：暗色主题下「添加目录」按钮是一枚空白白胶囊。** 抽屉的主按钮把 `--dsw-alias-button-primary-fill` 和 `--dsw-alias-label-on-color` 配在一起，前提是「彩色填充 + 白字」。而宿主的暗色主题把这个关系反了过来：primary 填充解析成**近白底**（蓝调暗色是 `#f9fafb`，暖调暗色是 `#fffbf3`），`label-on-color` 仍是 `#ffffff` —— 白底白字，文案直接不可见。在真机截图上按像素取证：胶囊内部全为近白，没有任何字形像素。

修法**不是**再写死一组颜色（任何固定配色都会被下一个主题打脸）。`client.js` 新增一组运行时小工具 `parseColor` / `contrastPair` / `accentPair`：读取 `--dsw-alias-button-primary-fill` 的**计算值**，再用 canvas 探针实测真实渲染色（应对 token 走 `var()` 链与渐变的情况），按 WCAG 对比度在白字 / 近黑字之间取一个，最后挂到弹层根节点变成 `--dsw-pri-bg` / `--dsw-pri-fg` / `--dsw-pri-hover`。CSS 只认这三个变量，于是无论什么主题按钮都读得清——包括这插件没见过的主题。读不到 token 时退回品牌蓝 + 白字，永不出现白底白字。

- **新增**：`tests/theme.test.js` —— 配色矩阵（暗色反转 / 亮色 / 品牌蓝 / 解析不了）带 AA 对比度下限，另加两条结构守卫：主按钮 CSS 只许用 `--dsw-pri-*`（不许再碰 `label-on-color`），`PopView` 根节点必须注入那三个变量。
- **修复**：截图链路此前在「说谎」。`tools/render-shots.mjs` 用的是插件自带的兜底色，主题反转这一支永远不出现，所以暗色下的回归在 README 图里看不出来。现在它注入**真实宿主暗色主题 token**（取自线上 GUI 采样：底色 `#2b2722`、primary 填充 `#fffbf3`、`label-on-color #ffffff`），并给 `accentPair` 一个返回这些值的假 `document`，让出图与桌面端走同一条配色路径。已据此重出全部截图。

## v0.8.2

- **修：英文抽屉里「子代理继承」的说明被硬切**。继承区复用了分区标题的容器 `.dsw-sec-lab`，而它是 `white-space: nowrap` + `text-overflow: ellipsis`（为「分区名 + 计数」这种单行结构设计）。中文文案短，塞得下；英文 `New subagent sessions automatically get the same write boundary.` 直接溢出被裁，且 ellipsis 不会渲染在子元素上，于是断在半截单词。改为独立的 `.dsw-inherit-lab`（`flex:1; min-width:0`，允许换行）。
- **修：英文文案 `1 folder(s) need re-granting`**。补单数键 `pop.desc.attentionOne`（`1 folder needs re-granting`），`n > 1` 仍走复数键。中文侧同步补键，`tests/i18n.test.js` 的键集一致性照旧守门。
- **新增**：`tools/render-shots.mjs` + `tools/render-shots.sh` —— README 截图的生成链路。用**真实** `client.js` 组件与真实 CSS 渲染静态页（假 React 求值真模块，取 `__testViews` 的 `ChipView` / `PopView` 与 `chipState` / `rootRows` 数据流），再由 headless Chromium（2x）截图。图里的每一像素都出自线上代码，不画示意图，因此不会随代码漂移。

## v0.8.1

**修：抽屉里的字不再跟着宿主放大。** v0.8.0 打开后底部「子代理继承工作区授权」那行字明显大一圈——根因不在那一行，而在**继承**：`.dsw-pop` 从来没声明过 `font-size`，凡是没显式设字号的节点（那行标题、空态文案、路径第二行、徽标）全部继承到宿主文档默认字号（14~16px），于是跟旁边 12.5px 的目录名摆在一起像两个系统拼的。修法是**把字号钉在抽屉自己的层级里**：`.dsw-pop` 补 12px 基线兜底，新增 `.dsw-sec-title`（12.5/500，与目录行名称同级），其余按「标题 13 → 行名 12.5 → 按钮/空态 12 → 说明 11 → 路径/分区 10.5 → 徽标 10」重排为 0.5px 步进的阶梯，顺手统一了原来 10.5/11/11.5 三档混用的次级说明，并删掉 v0.8.0 重画后遗留的死样式（`.dsw-iconbtn` / `.dsw-lock` / `.dsw-ra-act` / `.dsw-btn--danger`）。从此「字号只能来自抽屉阶梯、不能来自宿主」由 `tests/css.test.js` 守门（继承链写死在表里，漏一个节点就红）。详见 `docs/dsh-workspaces-UI检讨_第三轮_字号.md`。

## v0.8.0

**抽屉「看得懂、跟得上语言」**，三处改动：

1. **分区与路径可视**——抽屉固定宽度、按语义分三段（`工作区目录` / `本会话另加` / `需要处理`），每行第二行用 mono 小字显示真实路径（中段省略、点击复制），`W|R` 开关与「移除 / 重新授权」按行归属分段，不再混排。
2. **文案跟随宿主语言**——client 注册进宿主 `ctx.locale` 命名空间（`dsh-workspaces`），预览/桌面 GUI 里切换中英文即时生效，宿主没有 locale 服务时静默回退到内置 zh/en 字典 + `<html lang>`。
3. **错误码本地化**——宿主 `safety.js` / `routes.js` 只返回机器码（`not-absolute` / `outside-boundary` / `fs-unreadable` …）与原始 OS detail，人话文案移到客户端按语言映射，`error` 里不再有硬编码中文。

同时删掉 v0.6.2 的「临时添加目录」分支（原生工作区并入后它已无存在意义——未登记会话现在显示的是真实的会话边界 + 可加目录）。详见 `docs/dsh-workspaces-UI检讨_第二轮_20261211.md`。

## v0.7.0

**把宿主原生工作区并进来**（修真机遇到的缺陷）：以前插件只认自己的 `workspaces.yaml`，于是「新建会话」落在 DSH 自带的 `default-workspace` 上时被判成「未登记工作区」，胶囊退化成 `1 根 · 会话边界`、抽屉只有主根一行、也没有可加目录的上下文——而**它其实是原生登记过、真实可写的完整工作区**。

v0.7 起工作区宇宙 = **原生 `workspaceRegistry` ∪ YAML 注册表 ∪ 覆盖层**：同一主根（按物理路径 realpath 比较，吃掉 `/tmp`→`/private/tmp` 这类差异）两源合成一个工作区，`id`/`name`/`roots` 沿用 YAML（手写优先），`nativeId`/`sessionIds` 取原生；原生独有工作区整体并入（`origin: native`）。判定顺序：**会话 id 命中 `sessionIds`（宿主 attachSession，最权威）→ 物理路径主根 → id == 目录名**。这样 `default-workspace` 也会显示完整根列表、`W|R` 可切、可「添加目录」，底部「子代理继承」也回来了。

宿主没挂 `workspaceRegistry` 时自动退回只认 YAML（`native.available=false` + 原因），行为与 v0.6 一致。

## v0.6.x

- **v0.6.3**：视觉收敛——胶囊配色统一、抽屉瘦身、根行统一 `W|R`。
- **v0.6.2**：未登记会话可临时添加目录（`/add-temp`）。
- **v0.6.1**：真实边界——`roots` 不再是「注册表 ∪ 覆盖层」，而是 **∪ 宿主实时边界**：审批根与会话 cwd 都会出行，胶囊根数与抽屉行数永远一致；审批根可「收回」（`/revoke-grant`，不必重启）；未登记会话按会话边界显示（虚线胶囊），不再假报「未打开」。
- **v0.6.0**：越界批准——监听 `tools/pre-execute`，界外写触发**原生审批卡**（不自建弹窗），批准即授予目标目录（不存在的目标取已存在最近祖先），拒绝直接 `deny`；`systemPrompt.context` 每轮注入可写根清单让模型知情。插件自身异常一律 `next()`，永不作放行路径。

## v0.5.x

- **v0.5.2**：冷解析索引 `lib/cold.js`——`sessionQuery → id/cwd`，懒加载 + 4s TTL + 单飞，避免每次请求都去翻会话库。
- **v0.5.1**：路由按 `?session=` / `body.sessionId` 解析会话，取代「取第一个 active」的猜测。
- **v0.5.0**：Host / Client 分离——Host 出 `/api/dsh-workspaces/*` 与 `ws_workspace` 工具，Client 挂在 `conversation.session.header.actions` 槽位渲染胶囊与抽屉。

## v0.4.0

**工作区级扇出**：一个工作区 = 一个沙箱边界组。授予/撤销覆盖**同工作区所有 live 会话**（成员判定：`header.cwd` **精确等于**主根），返回 `scope.sessions` 与按根聚合的 `granted[{path,sessions}]`，部分失败不中断；`agent/created` 时 root 会话自动补授，子代理会话取决于 `subagentInherit` 开关（全局默认 `true`，可按工作区覆盖）。

> 成员判定为什么不用前缀匹配：复盘中被证明会把「cwd 在根下子目录」的外部会话误吸进来，见 `docs/授权模型检讨_20261211.md`。

## v0.3.0

**根实体模型**：工作区的根 = 注册表声明根 ∪ 覆盖层新增根，按 `path` 去重后同一优先级参与最长前缀匹配与自动授予；引入 `source`（`session` / `registry` / `manual` / `approval`）、`W`/`R` 语义、「移除」只删登记不删目录。

## v0.1.0 – v0.2.0

- **v0.2.0**：P0 权限边界探针（`ws_probe`：`status` / `inspect` / `grant` / `revoke`），双闸门（`DSH_WORKSPACES_PROBE=1` 或 `~/.dsh/workspaces/probe.on`），未开闸零副作用。实测结论见 `docs/P0-RESULTS.md`。
- **v0.1.0**：单入口装配——主插件按探针闸门内部装配探针模块，避免 bundle patch 第二条条目的 subpath 解析风险。
