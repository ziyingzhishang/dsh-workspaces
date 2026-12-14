// dsh-workspaces client 冒烟（v0.8.0）：假 React 求值 + 七组断言。
//   [1] 模块形状 + 槽位注册（仅 utilities 胶囊 / shell.overlay 弹层）+ CSS token 卫生 + 无遮罩 + 胶囊自适应限宽
//   [2] 胶囊状态纯函数（已登记工作区：可写/混合/待授权/空；未登记一律不渲染）
//   [3] popover 渲染：标题 + 分区（需要处理/工作区目录/本会话另加）+ 行标签 + 写/读分段 + 移除 + 路径可点复制
//   [4] store 接线：关闭不渲染 / 打开渲染 / 胶囊同步
//   [5] popover 定位纯函数：下方对齐、右侧与底部越界回收
//   [6] 子代理继承开关（aria-checked 开/关、保存中、设置文件异常）
//   [7] 国际化：zh/en 键集一致、按 <html lang> 切语言、宿主错误码本地化
// 直接运行：node client-smoke.mjs（成功 exit 0 / 失败 exit 1）。
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("./client.js", import.meta.url), "utf8");
let failures = 0;
const fail = (m) => { failures++; console.log("FAIL:", m); };
const ok = (m) => console.log("ok:", m);

/* ---------- 捕获 client 模块（假 window） ---------- */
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

/* ---------- 递归渲染 + 文本/属性摊平 ---------- */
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
function collectAttrs(node, key, out = []) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) { node.forEach((n) => collectAttrs(n, key, out)); return out; }
  if (typeof node.type === "function") { collectAttrs(node.type(node.props ?? {}), key, out); return out; }
  const v = node.props?.[key];
  if (typeof v === "string") out.push(v);
  collectAttrs(node.props?.children ?? node.children ?? [], key, out);
  return out;
}
function collectClasses(node, out = []) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) { node.forEach((n) => collectClasses(n, out)); return out; }
  if (typeof node.type === "function") { collectClasses(node.type(node.props ?? {}), out); return out; }
  const cls = node.props?.className;
  if (typeof cls === "string") out.push(cls);
  collectClasses(node.props?.children ?? node.children ?? [], out);
  return out;
}

const { chipState, rootRows, displayPath, positionPop, ChipView, RootRowView, PopView, PopOverlay, store, patch, t, DICT, serverError } = clientExports.__testViews;
const noop = () => {};

/** 切换界面语言（宿主把 <html lang> 同步成 zh-CN / en）。 */
function withLang(lang, fn) {
  const prev = globalThis.document;
  globalThis.document = { documentElement: { lang } };
  try { return fn(); } finally { globalThis.document = prev; }
}

/** 已登记工作区：主目录 + 只读声明根 + 本会话另加 + 待重新授权根。 */
const FIXTURE = {
  workspaceId: "eco",
  workspaceName: "生态设计项目",
  cwd: "/a/src",
  scope: { sessions: 2, subagentInherit: false, settingsErrors: [] },
  roots: [
    { path: "/a", mode: "rw", source: "registry", revocable: false, exists: true, granted: true },
    { path: "/r", mode: "ro", source: "registry", revocable: false, exists: true, granted: true },
    { path: "/m", mode: "rw", source: "manual", revocable: true, exists: true, granted: true },
    { path: "/b", mode: "rw", source: "registry", revocable: false, exists: true, granted: false, lost: true },
  ],
};

function pop(over = {}) {
  return PopView({
    active: FIXTURE,
    rows: rootRows(FIXTURE),
    busy: false, busyPath: null, error: "", note: "",
    addOpen: false, addPath: "", addBusy: false, addError: "",
    style: { position: "fixed" },
    onGrant: noop, onReapprove: noop, onSetMode: noop, onRemove: noop, onCopy: noop, onClose: noop,
    onToggleInherit: noop, inheritBusy: false,
    onToggleAdd: noop, onAddChange: noop, onAddSubmit: noop, onAddCancel: noop,
    onPick: noop, canPick: false,
    ...over,
  });
}

/* ====================== [1] 模块形状 + 槽位 + CSS 卫生 ====================== */
{
  const shapeOk = clientCaptured?.id === "@ziyingzhishang/dsh-workspaces";
  const injectOk =
    Array.isArray(clientExports.inject) &&
    ["slots", "uiWorkspace", "remoteAccess"].every((n) => clientExports.inject.includes(n));

  const slotRegs = [];
  clientExports.apply({
    uiWorkspace: null,
    remoteAccess: null,
    slots: {
      inject: (_slot, cb) => { cb(); return () => {}; },
      register: (reg, comp) => { slotRegs.push({ reg, comp }); return () => {}; },
    },
  });
  const utilities = slotRegs.find((s) => s.reg?.name === "conversation.session.header.utilities");
  const overlay = slotRegs.find((s) => s.reg?.name === "shell.overlay");
  const actions = slotRegs.find((s) => s.reg?.name === "conversation.session.header.actions");
  const slotsOk = utilities?.reg?.id === "dsh-workspaces" && overlay?.reg?.id === "dsh-workspaces.pop" && actions === undefined;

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
  const badTokens = usedTokens.filter((tk) => !TOKEN_WHITELIST.has(tk));
  const varAll = [...SRC.matchAll(/var\((--dsw-alias-[a-z0-9-]+)(\s*,)?/g)];
  const noFallback = varAll.filter((m) => !m[2]).map((m) => m[1]);
  const noMask = /\.dsw-catch\{[^}]*\}/.test(SRC) && !/\.dsw-catch\{[^}]*background/.test(SRC);
  // 胶囊不再写死 220px：名称与状态各自限宽，长工作区名/多根时仍稳。
  const chipStable = /\.dsw-chip\{[^}]*max-width:300px/.test(SRC) && /\.dsw-chip-name\{[^}]*max-width:132px/.test(SRC);
  const newCss = [".dsw-sec{", ".dsw-rpath{", ".dsw-rrow--attention", ".dsw-chip:focus-visible"].every((c) => SRC.includes(c));
  const cssOk = badTokens.length === 0 && noFallback.length === 0 && noMask && chipStable && newCss;

  shapeOk && injectOk && slotsOk && cssOk
    ? ok("[1] 模块形状 + 槽位（仅 utilities 胶囊 / overlay 弹层）+ token 白名单 + 无遮罩 + 胶囊自适应限宽 + 新样式")
    : fail(`[1] shape=${shapeOk} inject=${injectOk} slots=${JSON.stringify(slotRegs.map((s) => s.reg?.name))} badTokens=${JSON.stringify(badTokens)} noFallback=${JSON.stringify(noFallback)} noMask=${noMask} stable=${chipStable} newCss=${newCss}`);
}

/* ====================== [2] 胶囊状态纯函数 ====================== */
{
  const mixed = chipState({ workspaceId: "eco", workspaceName: "生态设计项目", roots: [{ path: "/a", mode: "rw" }, { path: "/b", mode: "rw" }, { path: "/c", mode: "rw" }, { path: "/r", mode: "ro" }] });
  const plain = chipState({ workspaceId: "eco", workspaceName: "生态设计项目", roots: [{ path: "/a", mode: "rw" }, { path: "/b", mode: "rw" }] });
  const empty = chipState({ workspaceId: "eco", workspaceName: "空项目", roots: [] });
  const warn = chipState({ workspaceId: "eco", workspaceName: "生态设计项目", roots: [{ path: "/b", mode: "rw", lost: true }, { path: "/a", mode: "rw" }] });
  const unregistered = chipState({ workspaceId: null, cwd: "/tmp/x", roots: [{ path: "/tmp/x", mode: "rw", source: "session" }] });

  const mixedOk = mixed.cls === "on" && mixed.text === "3 可写 · 1 只读" && mixed.title === "工作区：生态设计项目";
  const plainOk = plain.cls === "on" && plain.text === "2 个可写";
  const emptyOk = empty.cls === "idle" && empty.text === "无目录";
  const warnOk = warn.cls === "warn" && warn.text === "1 个待授权";
  // 插件只面向 DSH 工作区：没有 workspaceId 的会话不渲染胶囊（v0.8.0 收窄）。
  const unregOk = unregistered === null;

  const chipTree = ChipView({ state: mixed, open: false, onClick: noop, innerRef: null });
  const cls = collectClasses(chipTree);
  const shapeOk = ["dsw-chip-dot", "dsw-chip-name", "dsw-chip-n", "dsw-chip-caret"].every((c) => cls.some((x) => x.includes(c)));
  const ariaChk = collectAttrs(chipTree, "aria-expanded")[0] === "false" && collectAttrs(chipTree, "aria-haspopup")[0] === "dialog";
  const caretShown = flattenText(chipTree).join("").includes("▾");

  mixedOk && plainOk && emptyOk && warnOk && unregOk && shapeOk && ariaChk && caretShown
    ? ok(`[2] 胶囊：混合=「${mixed.text}」/ 全可写=「${plain.text}」/ 空=「${empty.text}」/ 待授权=「${warn.text}」/ 未登记=不渲染（dot+名称+文案+caret，aria-expanded）`)
    : fail(`[2] mixed=${mixedOk}(${mixed.text}) plain=${plainOk}(${plain.text}) empty=${emptyOk} warn=${warnOk}(${warn.text}) unreg=${unregOk} shape=${shapeOk} aria=${ariaChk} caret=${caretShown}`);
}

/* ====================== [3] popover 渲染 ====================== */
{
  const tree = pop({ note: "已添加目录：m", addOpen: true, addPath: "/m", addError: "目录不存在：/x" });
  let text = "";
  let cls = [];
  try {
    renderAll(tree, "pop");
    text = flattenText(tree).join(" | ");
    cls = collectClasses(tree);
  } catch (e) {
    fail(`[3] 渲染抛错: ${e.message}`);
  }
  const titles = collectAttrs(tree, "title");
  const json = JSON.stringify(tree);

  const sectionsOk = ["需要处理", "工作区目录", "本会话另加"].every((m) => text.includes(m));
  const tagsOk = ["主目录", "只读", "本会话", "需授权"].every((m) => text.includes(m));
  const pathsInline = ["/a", "/r", "/m", "/b"].every((pth) => text.includes(pth));
  const pathTitles = ["/a", "/r", "/m", "/b"].every((pth) => titles.some((x) => x === pth || x.startsWith(pth + "\n")));
  const rowsOk = cls.filter((c) => c.includes("dsw-rrow")).length === 4;
  const headerOk = cls.some((c) => c.includes("dsw-pop-hd")) && cls.some((c) => c.includes("dsw-pop-ft")) && text.includes("生态设计项目");
  const descOk = text.includes("1 个目录需要重新授权");
  // 输入行打开时：底栏不再重复「添加」按钮，改由输入行的「添加」提交。
  const addOpenOk = cls.some((c) => c.includes("dsw-addinput")) && text.includes("取消") && !text.includes("＋ 添加目录");
  const noteErrOk = text.includes("已添加目录") && text.includes("目录不存在：/x");
  const closedTree = pop();
  renderAll(closedTree, "pop-closed");
  const closedText = flattenText(closedTree).join(" | ");
  const footerOk = ["全部重新授权", "＋ 添加目录", "完成"].every((m) => closedText.includes(m));

  const rows = rootRows(FIXTURE);
  const mainRow = rows.find((r) => r.path === "/a");
  const mainTree = RootRowView({ row: mainRow, busy: false, busyPath: null, onSetMode: noop, onReapprove: noop, onRemove: noop, onCopy: noop });
  const mainCls = collectClasses(mainTree);
  const mainText = flattenText(mainTree).join("");
  // 主目录：只标注「主目录」，不给写/读开关（写权限来自沙箱边界，插件收不掉）。
  const mainOk = mainCls.some((c) => c.includes("dsw-rrow--main")) && !mainCls.some((c) => c.includes("dsw-seg"));

  const manualRow = rows.find((r) => r.path === "/m");
  const manualTree = RootRowView({ row: manualRow, busy: false, busyPath: null, onSetMode: noop, onReapprove: noop, onRemove: noop, onCopy: noop });
  const manualCls = collectClasses(manualTree);
  const manualText = flattenText(manualTree).join("");
  const manualOk = manualCls.some((c) => c.includes("dsw-seg")) && manualText.includes("写") && manualText.includes("读") && manualText.includes("移除");

  const declaredRow = rows.find((r) => r.path === "/r");
  const declaredTree = RootRowView({ row: declaredRow, busy: false, busyPath: null, onSetMode: noop, onReapprove: noop, onRemove: noop, onCopy: noop });
  const declaredText = flattenText(declaredTree).join("");
  const noRemoveOnDeclared = !declaredText.includes("移除");

  const lostRow = rows.find((r) => r.path === "/b");
  const lostTree = RootRowView({ row: lostRow, busy: false, busyPath: null, onSetMode: noop, onReapprove: noop, onRemove: noop, onCopy: noop });
  const lostCls = collectClasses(lostTree);
  const lostOk = flattenText(lostTree).join("").includes("重新授权") && lostCls.some((c) => c.includes("dsw-rrow--attention"));

  // 空工作区：给引导文案，不给根行。
  const emptyTree = pop({ active: { workspaceId: "eco", workspaceName: "空项目", roots: [] }, rows: [] });
  renderAll(emptyTree, "empty");
  const emptyText = flattenText(emptyTree).join(" | ");
  const emptyOk = emptyText.includes("还没有目录") && emptyText.includes("添加目录");

  sectionsOk && tagsOk && pathsInline && pathTitles && rowsOk && headerOk && descOk && addOpenOk && noteErrOk && footerOk && mainOk && manualOk && noRemoveOnDeclared && lostOk && emptyOk
    ? ok("[3] popover：分区/标签/路径内联可点/写读分段/移除/重新授权/空态/底栏")
    : fail(`[3] sections=${sectionsOk} tags=${tagsOk} paths=${pathsInline} pathTitles=${pathTitles} rows=${rowsOk} header=${headerOk} desc=${descOk} addOpen=${addOpenOk} note=${noteErrOk} footer=${footerOk} main=${mainOk} manual=${manualOk} declNoRemove=${noRemoveOnDeclared} lost=${lostOk} empty=${emptyOk}`);
}

/* ====================== [4] store 接线 ====================== */
{
  patch({ open: false, active: null, busy: false, error: "", loaded: true });
  const closed = PopOverlay();
  patch({
    open: true,
    active: FIXTURE,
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
  const chip = chipState(store.active);
  const okClosed = closed === null;
  const okOpen = openTree !== null && openText.includes("生态设计项目") && openText.includes("完成");
  const okChip = chip.cls === "warn" && chip.text === "1 个待授权";
  patch({ open: false });
  okClosed && okOpen && okChip
    ? ok(`[4] store 接线：关闭不渲染 / 打开渲染 popover / 胶囊同步「${chip.text}」`)
    : fail(`[4] closed=${okClosed} open=${okOpen} chip=${chip.cls}/${chip.text}`);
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
    : fail(`[5] below=${JSON.stringify(below)} right=${JSON.stringify(rightEdge)} bottom=${JSON.stringify(bottomEdge)}`);
}

/* ====================== [6] 子代理继承开关 ====================== */
{
  const offTree = pop();
  renderAll(offTree, "inherit-off");
  const offText = flattenText(offTree).join(" | ");
  const offJson = JSON.stringify(offTree);
  const offOk =
    offText.includes("子代理继承工作区授权") &&
    offText.includes("新建的子代理会话自动获得同一写边界") &&
    offJson.includes('"aria-checked":"false"') &&
    offJson.includes("dsw-switch");

  const onTree = pop({ active: { ...FIXTURE, scope: { sessions: 1, subagentInherit: true, settingsErrors: [] } } });
  const onJson = JSON.stringify(onTree);
  const onOk = onJson.includes('"aria-checked":"true"');
  const busyOk = flattenText(pop({ inheritBusy: true })).join(" | ").includes("保存中…");
  const errTree = pop({ active: { ...FIXTURE, scope: { sessions: 2, subagentInherit: true, settingsErrors: ["settings 顶层应是对象"] } } });
  const errOk = JSON.stringify(errTree).includes("settings 顶层应是对象");

  offOk && onOk && busyOk && errOk
    ? ok("[6] 继承开关：文案说明 + aria-checked 开/关 + 保存中 + 设置文件异常提示")
    : fail(`[6] off=${offOk} on=${onOk} busy=${busyOk} err=${errOk}`);
}

/* ====================== [7] 国际化 ====================== */
{
  const zhKeys = Object.keys(DICT.zh).sort();
  const enKeys = Object.keys(DICT.en).sort();
  const parityOk = zhKeys.length === enKeys.length && zhKeys.every((k, i) => k === enKeys[i]);
  const allEmpty = [...Object.values(DICT.zh), ...Object.values(DICT.en)].every((v) => typeof v === "string" && v.trim() !== "");

  // 默认（无 document）= 中文。
  const zhVars = t("chip.writable", { n: 2 });
  const zhErr = t("err.not-absolute");
  // 宿主把 lang 切成 en-CN / en：全部英文。
  const en = withLang("en-US", () => ({
    chip: chipState({ workspaceId: "eco", workspaceName: "生态设计项目", roots: [{ path: "/a", mode: "rw" }, { path: "/b", mode: "rw" }, { path: "/c", mode: "rw" }, { path: "/r", mode: "ro" }] }),
    stream: t("chip.writable", { n: 2 }),
    err: t("err.not-absolute"),
    popText: (() => { const tr = pop(); renderAll(tr, "en"); return flattenText(tr).join(" | "); })(),
  }));
  // 未知语言码 → 落英文（非中文一律英文，避免混排）。
  const fr = withLang("fr", () => t("mode.rw"));

  const enOk =
    en.chip.cls === "on" && en.chip.text === "3 writable · 1 read-only" &&
    en.stream === "2 writable" &&
    en.err.includes("absolute path") &&
    ["Needs attention", "Needs access", "Workspace folders", "Write", "Read", "Remove", "Grant all again", "+ Add folder"].every((m) => en.popText.includes(m));
  const zhServiceErr = serverError({ code: "fs-unreadable", error: "EACCES" });
  const enServiceErr = withLang("en", () => serverError({ code: "fs-unreadable", error: "EACCES" }));
  const unknownErrOk = zhServiceErr.includes("无法访问") && enServiceErr.includes("EACCES");
  const fallbackOk = withLang("en", () => serverError({ code: "not-a-real-code", error: "boom" })).includes("boom");

  parityOk && allEmpty && zhVars === "2 个可写" && zhErr.includes("绝对路径") && enOk && unknownErrOk && fallbackOk && fr === "writable"
    ? ok("[7] 国际化：zh/en 键集一致 · 无 document=中文 · en 全英 · 未知语言落英文 · 错误码本地化 + detail 兜底")
    : fail(`[7] parity=${parityOk}(${zhKeys.length}/${enKeys.length}) empty=${allEmpty} zhVars=${zhVars} zhErr=${zhErr} en=${enOk}(${JSON.stringify(en.chip.text)}) unknownErr=${unknownErrOk} fallback=${fallbackOk} fr=${fr}`);
}

/* ====================== [8] 路径中段省略 ====================== */
{
  const short = "/a/b";
  const long = "/Users/xudong/Documents/04_AI_Space/AI 统一/dsh-workspaces/lib/client-error-codes.md";
  const shortOk = displayPath(short) === short;
  const longOk = displayPath(long).includes("…") && displayPath(long).length <= 46 && displayPath(long).startsWith("/Users/xudon") && displayPath(long).endsWith(".md");
  shortOk && longOk
    ? ok(`[8] 路径省略：短路径原样「${short}」· 长路径中段折叠「${displayPath(long)}」`)
    : fail(`[8] short=${shortOk} long=${displayPath(long)}`);
}

/* ====================== [9] 宿主 locale 接线 ====================== */
{
  const calls = { register: null, bind: null, unsub: 0 };
  const registry = {
    register: (ns, dicts) => { calls.register = { ns, dicts }; return () => {}; },
    bind: () => (key) => (key === "mode.rw" ? "HOST-WRITABLE" : key),
    subscribe: () => () => { calls.unsub += 1; },
  };
  const slots = {
    inject: (_slot, cb) => { cb(); return () => {}; },
    register: () => () => {},
  };
  const dispose = clientExports.apply({ uiWorkspace: null, remoteAccess: null, slots, locale: registry });
  const boundOk = t("mode.rw") === "HOST-WRITABLE";
  const dictOk =
    calls.register?.ns === "dsh-workspaces" &&
    Object.keys(calls.register.dicts).sort().join() === "en,zh" &&
    Object.keys(calls.register.dicts.zh).length === Object.keys(DICT.zh).length;
  dispose();
  const resetOk = t("mode.rw") === DICT.zh["mode.rw"] && calls.unsub === 1;

  // 旧宿主没有 locale 服务 → 不抛错，落内置字典。
  let degradedOk = false;
  try {
    const dispose2 = clientExports.apply({ uiWorkspace: null, remoteAccess: null, slots });
    degradedOk = t("mode.rw") === DICT.zh["mode.rw"];
    dispose2();
  } catch (e) {
    degradedOk = false;
  }

  boundOk && dictOk && resetOk && degradedOk
    ? ok("[9] 宿主 locale：注册 zh/en 字典 + bind 生效 + 卸载复位 + 无 locale 服务静默降级")
    : fail(`[9] bound=${boundOk} dict=${dictOk} reset=${resetOk}(unsub=${calls.unsub}) degraded=${degradedOk}`);
}

/* ---------- 收尾 ---------- */
if (failures) {
  console.log(`\n=== 存在 ${failures} 项 FAIL ===`);
  process.exit(1);
}
console.log("\n=== 全部断言 PASS ===");
process.exit(0);
