// dsh-workspaces client 冒烟：假 React 求值 + 五组断言（对齐 A3 原型的 popover 形态）。
//   [1] 模块形状 + 槽位注册（actions 主槽 / utilities 回退 / shell.overlay 弹层）+ CSS token 卫生 + 无遮罩
//   [2] 胶囊三段式（名称 + 状态文案）：工作区/未打开 · N 根 · M 只读 · held/N 根 · M lost
//   [3] popover 渲染标记（标题 · work:id · 说明 · 根行 · 主根/lost/目录不存在 · W/R 分段 · 按钮组）
//   [4] store 接线：关闭不渲染 / 打开渲染 / 胶囊同步
//   [5] popover 定位纯函数：胶囊下方对齐、右侧与底部越界回收、空间不足时上翻
// 直接运行：node client-smoke.mjs（成功 exit 0 / 失败 exit 1）。
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("./client.js", import.meta.url), "utf8");
let failures = 0;
const fail = (m) => { failures++; console.log("FAIL:", m); };
const ok = (m) => console.log("ok:", m);

/* ---------- 捕获 client 模块（假 window/document） ---------- */
let clientCaptured = null;
globalThis.window = { __ModuleLoader__: { load: (mod) => { clientCaptured = mod; } } };
await import("./client.js");

const hStub = (type, props, ...children) => ({
  type,
  props: { ...(props ?? {}), children: children.length > 1 ? children : children[0] },
});
const reactStub = {
  createElement: hStub,
  Fragment: "Fragment",
  useState: (v) => [typeof v === "function" ? v() : v, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
  useRef: () => ({ current: null }),
};
const clientExports = clientCaptured.factory((name) => {
  if (name === "react") return reactStub;
  throw new Error("no " + name);
});

/* ---------- 递归渲染 + 文本摊平（假 React 求值纯视图） ---------- */
function renderAll(node, where) {
  if (node === null || node === undefined || typeof node === "string" || typeof node === "number" || typeof node === "boolean") return;
  if (Array.isArray(node)) { node.forEach((n, i) => renderAll(n, `${where}[${i}]`)); return; }
  if (typeof node.type === "function") { renderAll(node.type(node.props ?? {}), `${where}<${node.type.name || "comp"}>`); return; }
  if (typeof node === "object") {
    const kids = node.props?.children ?? node.children;
    if (kids !== undefined) renderAll(kids, `${where}.children`);
    return;
  }
  throw new Error(`无法递归渲染 @${where}: ${typeof node}`);
}
function flattenText(node, out = []) {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { node.forEach((n) => flattenText(n, out)); return out; }
  if (typeof node.type === "function") { flattenText(node.type(node.props ?? {}), out); return out; }
  flattenText(node.props?.children ?? node.children ?? [], out);
  return out;
}
/** 收集所有 host/组件的某个属性（如 title / aria-checked），穿透函数组件。 */
function collectAttrs(node, key, out = []) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) { node.forEach((n) => collectAttrs(n, key, out)); return out; }
  if (typeof node.type === "function") { collectAttrs(node.type(node.props ?? {}), key, out); return out; }
  const v = node.props?.[key];
  if (typeof v === "string") out.push(v);
  collectAttrs(node.props?.children ?? node.children ?? [], key, out);
  return out;
}

/** 收集所有 host 元素（className 序列），供结构断言。 */
function collectClasses(node, out = []) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) { node.forEach((n) => collectClasses(n, out)); return out; }
  if (typeof node.type === "function") { collectClasses(node.type(node.props ?? {}), out); return out; }
  const cls = node.props?.className;
  if (typeof cls === "string") out.push(cls);
  collectClasses(node.props?.children ?? node.children ?? [], out);
  return out;
}

const { chipState, rootRows, positionPop, ChipView, RootRowView, PopView, PopOverlay, store, patch } = clientExports.__testViews;

/* ====================== [1] 模块形状 + 槽位 + CSS 卫生 ====================== */
{
  const shapeOk = clientCaptured?.id === "@local/dsh-workspaces";
  const injectOk =
    Array.isArray(clientExports.inject) &&
    clientExports.inject.includes("slots") &&
    clientExports.inject.includes("uiWorkspace") &&
    clientExports.inject.includes("remoteAccess");

  const slotRegs = [];
  clientExports.apply({
    uiWorkspace: null,
    remoteAccess: null,
    slots: {
      inject: (_slot, cb) => { cb(); return () => {}; },
      register: (reg, comp) => { slotRegs.push({ reg, comp }); return () => {}; },
    },
  });
  const names = slotRegs.map((s) => s.reg?.name);
  const actions = slotRegs.find((s) => s.reg?.name === "conversation.session.header.actions");
  const utilities = slotRegs.find((s) => s.reg?.name === "conversation.session.header.utilities");
  const overlay = slotRegs.find((s) => s.reg?.name === "shell.overlay");
  // 回归守卫：只挂右侧 utilities；actions 是标题紧邻区，挂那里会跟着标题宽度漂移（真机反馈 1）。
  const slotsOk =
    utilities?.reg?.id === "dsh-workspaces" && overlay?.reg?.id === "dsh-workspaces.pop" && actions === undefined;

  // 只允许 DSH 真实存在的 alias token（主机 app.asar 里逐条核对过，见 docs/P1-CONTRACT.md）。
  const TOKEN_WHITELIST = new Set([
    "label-primary", "label-secondary", "label-tertiary", "label-caption", "label-on-color",
    "bg-base", "bg-layer-1", "bg-layer-2", "bg-layer-3", "bg-mask-1",
    "border-l1", "border-l2", "border-l3", "border-l4",
    "state-business-primary", "state-business-tertiary",
    "state-success-primary", "state-success-tertiary",
    "state-warn-primary", "state-warn-tertiary", "state-warn-label", "state-warn-secondary",
    "state-error-primary", "state-error-secondary",
    "button-primary-fill", "button-primary-hover", "interactive-bg-hover",
  ]);
  const usedTokens = [...new Set([...SRC.matchAll(/--dsw-alias-([a-z0-9-]+)/g)].map((m) => m[1]))];
  const badTokens = usedTokens.filter((t) => !TOKEN_WHITELIST.has(t));
  const varAll = [...SRC.matchAll(/var\((--dsw-alias-[a-z0-9-]+)(\s*,)?/g)];
  const noFallback = varAll.filter((m) => !m[2]).map((m) => m[1]);
  // 原型一致性：不铺全屏暗色遮罩（点击层必须透明），且不出现右侧抽屉容器类名。
  const noMask = /\.dsw-catch\{[^}]*\}/.test(SRC) && !/\.dsw-catch\{[^}]*background/.test(SRC) && !SRC.includes("dsw-mask") && !SRC.includes("dsw-drawer");
  // 位置稳定：胶囊限宽 + 状态文案定宽右对齐（label 变宽不会推着胶囊跑）。
  const chipStable = /\.dsw-chip\{[^}]*width:220px/.test(SRC) && /\.dsw-chip-n\{[^}]*min-width:78px/.test(SRC);
  const addUiCss = /\.dsw-addinput\{/.test(SRC) && /\.dsw-note\{/.test(SRC) && /\.dsw-lock\{/.test(SRC);
  const cssOk = badTokens.length === 0 && noFallback.length === 0 && noMask && chipStable && addUiCss;

  const allOk = shapeOk && injectOk && slotsOk && cssOk;
  allOk
    ? ok(`[1] 模块形状 + 槽位（仅 utilities 胶囊 / overlay 弹层 id=dsh-workspaces.pop，不挂 actions）+ token 全白名单 + 无遮罩 + 胶囊定宽 220`)
    : fail(`[1] shape=${shapeOk} inject=${injectOk} slots=${JSON.stringify(names)} badTokens=${JSON.stringify(badTokens)} noFallback=${JSON.stringify(noFallback)} noMask=${noMask} stable=${chipStable} addCss=${addUiCss}`);
}

/* ====================== [2] 胶囊三段式（名称 + 状态文案） ====================== */
{
  const idle = chipState({ workspaceId: null, expected: [], readonly: [], missing: [] });
  const on = chipState({
    workspaceId: "eco", workspaceName: "生态设计项目",
    expected: [{ path: "/a" }, { path: "/b" }, { path: "/c" }], readonly: [{ path: "/r" }], missing: [],
  });
  const plain = chipState({
    workspaceId: "eco", workspaceName: "生态设计项目",
    expected: [{ path: "/a" }, { path: "/b" }], readonly: [], missing: [],
  });
  const warn = chipState({
    workspaceId: "eco", workspaceName: "生态设计项目",
    expected: [{ path: "/a" }, { path: "/b" }, { path: "/c" }], readonly: [], missing: ["/b", "/c"],
  });
  const okIdle = idle.cls === "idle" && idle.name === "工作区" && idle.text === "未打开";
  const okOn = on.cls === "on" && on.name === "生态设计项目" && on.text === "3 根 · 1 只读";
  const okPlain = plain.text === "2 根 · 已批准";
  const okWarn = warn.cls === "warn" && warn.text === "1/3 根 · 2 lost";

  // 三段渲染：dot + 名称 + 文案 + caret
  const chipTree = ChipView({ state: on, open: false, onClick: () => {}, innerRef: null });
  const cls = collectClasses(chipTree);
  const chipShape = ["dsw-chip-dot", "dsw-chip-name", "dsw-chip-n", "dsw-chip-caret"].every((c) => cls.some((x) => x.includes(c)));
  const caretShown = flattenText(chipTree).join("").includes("▾");

  okIdle && okOn && okPlain && okWarn && chipShape && caretShown
    ? ok(`[2] 胶囊三段式：idle=「${idle.name}/${idle.text}」 on=「${on.name}/${on.text}」 warn=「${warn.text}」（dot+名称+文案+caret）`)
    : fail(`[2] idle=${idle.cls}/${idle.name}/${idle.text} on=${on.text} plain=${plain.text} warn=${warn.text} shape=${chipShape} caret=${caretShown}`);
}

/* ====================== [3] popover 渲染标记 + W/R 可操作性 + 添加目录 ====================== */
{
  const fixture = {
    workspaceId: "eco",
    workspaceName: "生态设计项目",
    cwd: "/a/src",
    expected: [{ path: "/a", exists: true }, { path: "/b", exists: false }],
    readonly: [{ path: "/r", exists: true }],
    granted: [{ path: "/a" }],
    missing: ["/b"],
    extra: [{ path: "/m", source: "manual" }],
  };
  const rows = rootRows(fixture);
  const noop = () => {};
  const tree = PopView({
    active: fixture, rows, busy: false, busyPath: null, error: "", note: "已授予可写：m",
    addOpen: true, addPath: "/m", addBusy: false, addError: "路径无效",
    style: { position: "fixed" },
    onGrant: noop, onReapprove: noop, onSetMode: noop, onRemove: noop, onClose: noop,
    onToggleAdd: noop, onAddChange: noop, onAddSubmit: noop, onAddCancel: noop,
    onPick: noop, canPick: false,
  });
  let renderedText = "";
  let cls = [];
  try {
    renderAll(tree, "pop");
    renderedText = flattenText(tree).join(" | ");
    cls = collectClasses(tree);
  } catch (e) {
    fail(`[3] popover 渲染抛错: ${e.message}`);
  }
  // v0.6.2：标题不再带 work:id，路径移到行 title（行内只留名称），移除统一成图标按钮（title 承载文案）。
  const markers = [
    "生态设计项目", "不可撤销", "目录不存在", "lost", "重新批准",
    "收起输入", "路径无效", "已授予可写", "全部重新批准",
  ];
  const popJson = JSON.stringify(tree);
  const missing = markers.filter((m) => !renderedText.includes(m));
  const hasRow = cls.filter((c) => c.includes("dsw-rrow")).length === 4;
  const hasHeader = cls.some((c) => c.includes("dsw-pop-hd")) && cls.some((c) => c.includes("dsw-pop-ft"));
  const hasInput = cls.some((c) => c.includes("dsw-addinput"));
  // 添加中：提交按钮切到「添加中…」并禁用。
  const busyTree = PopView({
    active: fixture, rows, busy: false, busyPath: null, error: "", note: "",
    addOpen: true, addPath: "/m", addBusy: true, addError: "",
    style: { position: "fixed" },
    onGrant: noop, onReapprove: noop, onSetMode: noop, onRevokeAll: noop, onClose: noop,
    onToggleAdd: noop, onAddChange: noop, onAddSubmit: noop, onAddCancel: noop,
  });
  renderAll(busyTree, "popbusy");
  const busyText = flattenText(busyTree).join("");
  const busyOk = busyText.includes("添加中…");

  // 底栏语义收敛：不再有「关闭工作区」「取消」「批准并打开」。
  const goneMarkers = ["关闭工作区", "批准并打开"];
  // 「取消」只保留在添加目录的输入行（表单取消），底栏不再有。
  const goneOk = goneMarkers.every((m) => !renderedText.includes(m));

  const mainRow = rows.find((r) => r.path === "/a");
  const mainOk = mainRow?.main === true && mainRow?.source === "registry";
  const iconOk = mainRow?.icon === "⌂";

  // 主根：只给文字「不可撤销」，不给 W/R（会话 cwd 的写权限来自沙箱边界，按根撤销无效）。
  const mainTree = RootRowView({ row: mainRow, busy: false, busyPath: null, onSetMode: noop, onReapprove: noop });
  const mainCls = collectClasses(mainTree);
  const mainText = flattenText(mainTree).join("");
  const mainNoSeg = !mainCls.some((c) => c.includes("dsw-seg")) && !mainText.includes("重新批准") && mainText.includes("不可撤销");

  // 手动根 + 可撤销的声明根：W/R 必须真的渲染成两个按钮。
  const manualRow = rows.find((r) => r.path === "/m");
  const manualTree = RootRowView({ row: manualRow, busy: false, busyPath: null, onSetMode: noop, onReapprove: noop, onRemove: noop });
  const manualCls = collectClasses(manualTree);
  const manualText = flattenText(manualTree).join("");
  const manualOk =
    manualCls.some((c) => c.includes("dsw-seg")) && manualText.includes("W") && manualText.includes("R");
  // 手动根额外给「移除」图标（统一 iconbtn + title 文案）；主根/声明根不给。
  const manualJson = JSON.stringify(manualTree);
  const manualRemoveOk = manualCls.some((c) => c.includes("dsw-iconbtn")) && manualJson.includes("移除该根");
  const declaredRow = rows.find((r) => r.path === "/r");
  const declaredTree = RootRowView({ row: declaredRow, busy: false, busyPath: null, onSetMode: noop, onReapprove: noop, onRemove: noop });
  const declaredText = flattenText(declaredTree).join("");
  const noRemoveOnDeclared = !JSON.stringify(declaredTree).includes("移除该根");
  // 全路径只进 title（悬浮提示），行内不再直出；主根也不再多一行英文。
  const titles = collectAttrs(tree, "title");
  const pathInTitle = titles.includes("/a") && titles.includes("/m") && !renderedText.includes("/a");
  const noWorkId = !popJson.includes("work: eco");

  missing.length === 0 && hasRow && hasHeader && hasInput && mainOk && iconOk && mainNoSeg && manualOk && manualRemoveOk && noRemoveOnDeclared && pathInTitle && noWorkId && busyOk && goneOk
    ? ok("[3] popover：4 根行 / 路径只进 title / 无 work:id / 主根仅「不可撤销」 / 手动根 W·R+移除图标 / 底栏无旧按钮")
    : fail(
        `[3] 缺=${JSON.stringify(missing)} rows=${hasRow} hd/ft=${hasHeader} input=${hasInput} 主根=${mainOk} icon=${iconOk} 主根无段=${mainNoSeg} 手动段=${manualOk} 手动移除=${manualRemoveOk} 声明根无移除=${noRemoveOnDeclared} pathTitle=${pathInTitle} noWorkId=${noWorkId} 忙碌态=${busyOk} 旧按钮=${goneOk}`,
      );
}

/* ====================== [4] store 接线：胶囊 ↔ popover ====================== */
{
  patch({ open: false, active: null, busy: false, error: "", loaded: true });
  const closed = PopOverlay();
  patch({
    open: true,
    active: {
      workspaceId: "ai-unified",
      workspaceName: "AI 统一",
      cwd: "/Users/xudong/Documents/04_AI_Space/AI 统一",
      expected: [{ path: "/Users/xudong/Documents/04_AI_Space/AI 统一", exists: true }],
      readonly: [],
      granted: [],
      missing: ["/Users/xudong/Documents/04_AI_Space/AI 统一"],
      extra: [],
      lost: true,
    },
    anchor: { left: 600, top: 40, bottom: 66, right: 720 },
    loaded: true,
  });
  const openTree = PopOverlay();
  let openText = "";
  try {
    renderAll(openTree, "overlay");
    openText = flattenText(openTree).join(" | ");
  } catch (e) {
    fail(`[4] 打开态渲染抛错: ${e.message}`);
  }
  const emptyWhenClosed = closed === null;
  const openShowsPop = openTree !== null && openText.includes("AI 统一") && openText.includes("全部重新批准");
  const chip = chipState(store.active);
  const chipWarn = chip.cls === "warn" && chip.text === "0/1 根 · 1 lost";
  patch({ open: false });
  emptyWhenClosed && openShowsPop && chipWarn
    ? ok(`[4] store 接线：关闭不渲染 / 打开渲染 popover / 胶囊同步为「${chip.text}」`)
    : fail(`[4] closed=${emptyWhenClosed} open=${openShowsPop} chip=${chip.cls}/${chip.text}`);
}

/* ====================== [6] v0.4 扇出可视：scope 行 + 子代理继承开关 ====================== */
{
  const fixture = {
    workspaceId: "eco",
    workspaceName: "生态设计项目",
    cwd: "/a/src",
    scope: { sessions: 3, subagentInherit: false, settingsErrors: [] },
    expected: [{ path: "/a", exists: true }],
    readonly: [],
    granted: [{ path: "/a" }],
    missing: [],
    extra: [],
  };
  const rows = rootRows(fixture);
  const noop = () => {};
  const baseProps = {
    active: fixture, rows, busy: false, busyPath: null, error: "", note: "",
    addOpen: false, addPath: "", addBusy: false, addError: "",
    style: { position: "fixed" },
    onGrant: noop, onReapprove: noop, onSetMode: noop, onRemove: noop, onClose: noop,
    onToggleAdd: noop, onAddChange: noop, onAddSubmit: noop, onAddCancel: noop,
    onPick: noop, canPick: false, onToggleInherit: noop,
  };
  const offTree = PopView({ ...baseProps, inheritBusy: false });
  renderAll(offTree, "inherit-off");
  const offText = flattenText(offTree).join(" | ");
  const offJson = JSON.stringify(offTree);
  const offOk =
    offJson.includes("同区 3 个 live 会话") &&
    offText.includes("子代理继承") &&
    offJson.includes('"aria-checked":"false"') &&
    offJson.includes("dsw-switch");

  const onTree = PopView({ ...baseProps, active: { ...fixture, scope: { sessions: 1, subagentInherit: true, settingsErrors: [] } }, inheritBusy: false });
  const onText = flattenText(onTree).join(" | ");
  const onJson = JSON.stringify(onTree);
  const onOk = onJson.includes("同区 1 个 live 会话") && onJson.includes('"aria-checked":"true"');

  const busyText = flattenText(PopView({ ...baseProps, inheritBusy: true })).join(" | ");
  const busyOk = busyText.includes("设置保存中…");

  const errTree = PopView({ ...baseProps, active: { ...fixture, scope: { sessions: 2, subagentInherit: true, settingsErrors: ["settings 顶层应是对象"] } } });
  const errText = flattenText(errTree).join(" | ");
  const errOk = errText.includes("设置文件异常");

  offOk && onOk && busyOk && errOk
    ? ok("[6] 扇出可视：独立分区（同区 N 个 live 会话）+ 子代理继承 toggle（aria-checked 开/关）+ 设置中 + 设置文件异常")
    : fail(`[6] off=${offOk} on=${onOk} busy=${busyOk} err=${errOk} text=${JSON.stringify([offText, onText])}`);
}

/* ====================== [5] popover 定位 ====================== */
{
  const vp = { width: 1200, height: 800 };
  const below = positionPop({ left: 500, top: 40, bottom: 66, right: 600 }, vp);
  const rightEdge = positionPop({ left: 1100, top: 40, bottom: 66, right: 1200 }, vp);
  const bottomEdge = positionPop({ left: 500, top: 700, bottom: 726, right: 600 }, vp);
  const belowOk = below.top === 72 && below.left === 494 && below.width === 392;
  const clampOk = rightEdge.left === 1200 - 392 - 8;
  const flipOk = bottomEdge.bottom === 800 - (700 - 6) && bottomEdge.top === undefined;
  belowOk && clampOk && flipOk
    ? ok(`[5] 定位：下方对齐 top=${below.top} left=${below.left} · 右侧回收 left=${rightEdge.left} · 底部上翻 bottom=${bottomEdge.bottom}`)
    : fail(`[5] below=${JSON.stringify(below)} right=${JSON.stringify(rightEdge)} bottomEdge=${JSON.stringify(bottomEdge)}`);
}

/* ====================== [7] v0.6.1 真实边界：审批根出行 + 未登记会话按会话边界显示 ====================== */
{
  // 未登记工作区但有真实边界：胶囊要说「N 根 · 会话边界」，而不是「未打开」。
  const scopedActive = {
    workspaceId: null,
    workspaceName: "sandbox-demo",
    unregistered: true,
    cwd: "/tmp/sandbox-demo",
    boundaryMode: "workspace-write",
    expected: [],
    readonly: [],
    extra: [{ path: "/tmp/approved", source: "approval" }],
    missing: [],
    roots: [
      { path: "/tmp/sandbox-demo", mode: "rw", source: "session", exists: true, revocable: false },
      { path: "/tmp/approved", mode: "rw", source: "approval", exists: true, revocable: true },
    ],
  };
  const scoped = chipState(scopedActive);
  const css = SRC;
  const scopedCssOk = /\.dsw-chip--scoped[^{]*\{[^}]*dashed/.test(css) === false && css.includes(".dsw-chip--on,.dsw-chip--scoped");
  const scopedOk = scoped.cls === "scoped" && scoped.name === "sandbox-demo" && scoped.text === "2 根 · 会话边界" && scopedCssOk;
  const stillIdle = chipState({ workspaceId: null, expected: [], readonly: [], missing: [] });
  const idleOk = stillIdle.cls === "idle" && stillIdle.text === "未打开";

  const rows = rootRows(scopedActive);
  const approvedRow = rows.find((r) => r.path === "/tmp/approved");
  const sessionRow = rows.find((r) => r.path === "/tmp/sandbox-demo");
  const mapOk = approvedRow?.source === "approval" && approvedRow?.revocable === true && sessionRow?.source === "session" && sessionRow?.revocable === false;

  const noop = () => {};
  const pop = PopView({
    active: scopedActive, rows, busy: false, busyPath: null, error: "", note: "",
    addOpen: false, addPath: "", addBusy: false, addError: "", style: { position: "fixed" },
    onGrant: noop, onReapprove: noop, onSetMode: noop, onRemove: noop, onRevokeGrant: noop, onClose: noop,
    onToggleAdd: noop, onAddChange: noop, onAddSubmit: noop, onAddCancel: noop, onPick: noop, canPick: false,
  });
  renderAll(pop, "scoped");
  const popText = flattenText(pop).join(" | ");
  // 行必须真的画出来（缺陷①：只计数不出行）；审批根给「收回」，会话边界根给「会话边界」标注。
  const popTitles = collectAttrs(pop, "title");
  const popOk =
    popText.includes("会话边界 · 未登记为工作区") &&
    popTitles.some((t) => t.includes("收回本会话")) &&
    popTitles.includes("/tmp/approved");

  // v0.6.3：审批根与会话边界根给同一组 W|R（R=收回本会话授权），不再只显一个 ⊖ 图标。
  const approvedTree = RootRowView({ row: approvedRow, busy: false, busyPath: null, onSetMode: noop, onReapprove: noop, onRemove: noop, onRevokeGrant: noop });
  const approvedCls = collectClasses(approvedTree);
  const approvedText = flattenText(approvedTree).join("");
  const approvedJson = JSON.stringify(approvedTree);
  const approvedOk =
    approvedCls.some((c) => c.includes("dsw-seg")) &&
    approvedText.includes("W") && approvedText.includes("R") &&
    approvedJson.includes("收回本会话对该目录的写授权") &&
    !approvedCls.some((c) => c.includes("dsw-iconbtn"));

  // 回归：已登记工作区的渲染不受影响（作用域字段缺失时按旧口径）。
  const registered = chipState({
    workspaceId: "eco", workspaceName: "生态设计项目",
    expected: [{ path: "/a" }, { path: "/b" }], readonly: [], missing: [],
  });
  const regOk = registered.cls === "on" && registered.text === "2 根 · 已批准";

  scopedOk && idleOk && mapOk && popOk && approvedOk && regOk
    ? ok(`[7] 未登记会话=「${scoped.name}/${scoped.text}」 · 胶囊主色统一 · 审批根与会话边界根同给 W|R · 登记工作区口径不变`)
    : fail(`[7] scoped=${scopedOk}(${scoped.cls}/${scoped.text}/css=${scopedCssOk}) idle=${idleOk} map=${mapOk} pop=${popOk} approved=${approvedOk} reg=${regOk} text=${JSON.stringify(popText)}`);
}

/* ---------- 收尾 ---------- */
if (failures) {
  console.log(`\n=== 存在 ${failures} 项 FAIL ===`);
  process.exit(1);
}
console.log("\n=== 全部断言 PASS ===");
process.exit(0);
