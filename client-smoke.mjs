// dsh-workspaces client 冒烟：假 React 求值 + 三组断言。
//   [1] 模块形状 + 槽位注册（actions 主槽 / utilities 回退）+ CSS token 卫生
//   [2] 胶囊三段状态文案（工作区 / N 根 · M 只读 / held/N 根 · M lost）
//   [3] 抽屉渲染标记（工作区名 / W·R 徽标 / 主根 / 存在性 / 黄条 / 重新授予 / 重启提示）
// 直接运行：node client-smoke.mjs（成功 exit 0 / 失败 exit 1）。
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("./client.js", import.meta.url), "utf8");
let failures = 0;
const fail = (m) => { failures++; console.log("FAIL:", m); };
const ok = (m) => console.log("ok:", m);

/* ---------- 捕获 client 模块（假 window/document） ---------- */
let clientCaptured = null;
globalThis.window = { __ModuleLoader__: { load(spec) { clientCaptured = spec; } } };
globalThis.document = { createElement: () => ({ style: {}, setAttribute() {} }), head: { appendChild() {}, removeChild() {} } };
await import(new URL("./client.js", import.meta.url).href);

const hStub = (type, props, ...children) => ({ type, props: props || {}, children });
const reactStub = {
  createElement: hStub,
  Fragment: "Fragment",
  useState: (v) => [typeof v === "function" ? v() : v, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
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
    for (const key of ["children"]) if (node[key] !== undefined) renderAll(node[key], `${where}.${key}`);
    return;
  }
  throw new Error(`无法递归渲染 @${where}: ${typeof node}`);
}
function flattenText(node, out = []) {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { node.forEach((n) => flattenText(n, out)); return out; }
  if (typeof node.type === "function") { flattenText(node.type(node.props ?? {}), out); return out; }
  flattenText(node.children ?? [], out);
  return out;
}

const { chipState, rootRows, DrawerView, DrawerOverlay, store, patch } = clientExports.__testViews;

/* ====================== [1] 模块形状 + 槽位 + CSS 卫生 ====================== */
{
  const shapeOk = clientCaptured?.id === "@local/dsh-workspaces";
  const injectOk = Array.isArray(clientExports.inject) && clientExports.inject.includes("slots");

  const slotRegs = [];
  clientExports.apply({
    slots: {
      inject: (_slot, cb) => { cb(); return () => {}; },
      register: (reg, comp) => { slotRegs.push({ reg, comp }); return () => {}; },
    },
  });
  const names = slotRegs.map((s) => s.reg?.name);
  const actions = slotRegs.find((s) => s.reg?.name === "conversation.session.header.actions");
  const utilities = slotRegs.find((s) => s.reg?.name === "conversation.session.header.utilities");
  const overlay = slotRegs.find((s) => s.reg?.name === "shell.overlay");
  const slotsOk =
    actions?.reg?.id === "dsh-workspaces" &&
    utilities?.reg?.id === "dsh-workspaces" &&
    overlay?.reg?.id === "dsh-workspaces.drawer";

  const TOKEN_WHITELIST = new Set([
    "label-primary", "label-secondary", "label-tertiary", "label-caption", "label-on-color",
    "bg-base", "bg-layer-1", "bg-layer-2", "bg-layer-3",
    "border-l1", "border-l2", "border-l3", "border-l4",
    "state-business-primary", "state-business-tertiary", "state-success-primary",
    "state-warn-primary", "state-warn-tertiary", "state-warn-label", "state-warn-secondary",
    "state-error-primary", "state-error-secondary",
    "button-primary-fill", "button-primary-hover", "interactive-bg-hover", "bg-overlay",
  ]);
  const usedTokens = [...new Set([...SRC.matchAll(/--dsw-alias-([a-z0-9-]+)/g)].map((m) => m[1]))];
  const badTokens = usedTokens.filter((t) => !TOKEN_WHITELIST.has(t));
  const varAll = [...SRC.matchAll(/var\((--dsw-alias-[a-z0-9-]+)(\s*,)?/g)];
  const noFallback = varAll.filter((m) => !m[2]).map((m) => m[1]);
  const cssOk = badTokens.length === 0 && noFallback.length === 0;

  const allOk = shapeOk && injectOk && slotsOk && cssOk;
  allOk
    ? ok(`[1] 模块形状 + 槽位（actions 主槽 / utilities 回退，id=dsh-workspaces）+ CSS token 全白名单且 var() 带逗号回退`)
    : fail(
        `[1] shape=${shapeOk} inject=${injectOk} slots=${JSON.stringify(names)} badTokens=${JSON.stringify(badTokens)} noFallback=${JSON.stringify(noFallback)}`,
      );
}

/* ====================== [2] 胶囊三段状态文案 ====================== */
{
  const idle = chipState({ workspaceId: null, expected: [], readonly: [], missing: [] });
  const on = chipState({
    workspaceId: "eco", workspaceName: "生态设计项目",
    expected: [{ path: "/a" }, { path: "/b" }, { path: "/c" }], readonly: [{ path: "/r" }], missing: [],
  });
  const warn = chipState({
    workspaceId: "eco", workspaceName: "生态设计项目",
    expected: [{ path: "/a" }, { path: "/b" }, { path: "/c" }], readonly: [], missing: ["/b", "/c"],
  });
  const okIdle = idle.cls === "idle" && idle.text === "工作区";
  const okOn = on.cls === "on" && on.text === "3 根 · 1 只读";
  const okWarn = warn.cls === "warn" && warn.text === "1/3 根 · 2 lost";
  okIdle && okOn && okWarn
    ? ok(`[2] 胶囊三态：idle=「${idle.text}」 on=「${on.text}」 warn=「${warn.text}」`)
    : fail(`[2] idle=「${idle.text}」 on=「${on.text}」 warn=「${warn.text}」`);
}

/* ====================== [3] 抽屉渲染标记 ====================== */
{
  const fixture = {
    workspaceId: "eco",
    workspaceName: "生态设计项目",
    cwd: "/a/src",
    expected: [{ path: "/a", exists: true }, { path: "/b", exists: false }],
    readonly: [{ path: "/r", exists: true }],
    granted: [{ path: "/a" }],
    missing: ["/b"],
    extra: [],
  };
  const rows = rootRows(fixture);
  const tree = DrawerView({ active: fixture, rows, busy: false, error: "", onGrant: () => {}, onClose: () => {} });
  let renderedText = "";
  try {
    renderAll(tree, "drawer");
    renderedText = flattenText(tree).join(" | ");
  } catch (e) {
    fail(`[3] 抽屉渲染抛错: ${e.message}`);
  }
  const markers = [
    "生态设计项目", "主根", "目录不存在", "lost", "1 根未授予 · 一键重授", "重新授予",
    "已打开的终端/构建进程要重启才拿到权限", "/a", "/b", "/r",
  ];
  const missing = markers.filter((m) => !renderedText.includes(m));
  // W/R 徽标：检查物化后的 badge 文本（徽标渲染为 rw→"W"、ro→"R"）
  const hasW = renderedText.includes("W") && renderedText.includes("R");
  const mainOk = rows.some((r) => r.main) && rows.find((r) => r.path === "/a")?.main === true;
  missing.length === 0 && hasW && mainOk
    ? ok("[3] 抽屉渲染标记齐全（工作区名 / W·R 徽标 / 主根 / 存在性 / 黄条 / 重新授予 / 重启提示）")
    : fail(`[3] 缺标记=${JSON.stringify(missing)} W/R=${hasW} 主根判定=${mainOk}`);
}

/* ====================== [4] store 接线：胶囊 ↔ 抽屉（跨槽位同步 + 关闭清理） ====================== */
{
  // 未打开时 overlay 不渲染；patch({open:true}) 后渲染抽屉；关闭后回到 null。
  const closed = DrawerOverlay();
  patch({ open: false, active: null, busy: false, error: "", loaded: true });
  const closedAgain = DrawerOverlay();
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
    loaded: true,
  });
  const openTree = DrawerOverlay();
  let openText = "";
  try {
    renderAll(openTree, "overlay");
    openText = flattenText(openTree).join(" | ");
  } catch (e) {
    fail(`[4] 打开态抽屉渲染抛错: ${e.message}`);
  }
  const emptyWhenClosed = closed === null && closedAgain === null;
  const openShowsDrawer = openTree !== null && openText.includes("AI 统一") && openText.includes("1 根未授予");
  // store 打开态与胶囊共享：胶囊文案应进入警示态
  const chip = chipState(store.active);
  const chipWarn = chip.cls === "warn" && chip.text === "0/1 根 · 1 lost";
  patch({ open: false });
  emptyWhenClosed && openShowsDrawer && chipWarn
    ? ok(`[4] store 接线：关闭态不渲染 / 打开态渲染抽屉 / 胶囊同步为「${chip.text}」`)
    : fail(`[4] closed=${emptyWhenClosed} open=${openShowsDrawer} chip=${chip.cls}/${chip.text}`);
}

/* ---------- 收尾 ---------- */
if (failures) {
  console.log(`\n=== 存在 ${failures} 项 FAIL ===`);
  process.exit(1);
}
console.log("\n=== 全部断言 PASS ===");
process.exit(0);
