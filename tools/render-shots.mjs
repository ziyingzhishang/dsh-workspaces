// README 截图生成器：用 client.js 的**真实组件 + 真实 CSS** 渲染出静态页，再用 Chrome headless 截图。
//
// 为什么不用手绘示意图：示意图会随代码漂移，且「看起来像」不等于「就是」。
// 这里走的是与 client-smoke.mjs 同一条路——假 React 求值真模块，拿到 __testViews 里的
// ChipView / PopView 与真实数据流（chipState / rootRows），所以图里的每一个像素都出自
// 线上代码；差的只有宿主给的 CSS token（回落到 client.js 内置的暗色兜底值）。
//
// 用法：
//   node tools/render-shots.mjs          # 生成 docs/img/*.html（可先用浏览器打开检查）
//   bash tools/render-shots.sh           # 上一步 + Chrome headless 出图到 docs/img/*.png
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "docs", "img");

/* ---------- 捕获 client 模块（与 client-smoke.mjs 相同的假宿主） ---------- */
let captured = null;
globalThis.window = { __ModuleLoader__: { load: (mod) => { captured = mod; } } };

/* ---------- 假 document：只为了让 accentPair 读到「真机暗色主题」的 token ----------
 * 真机采样（AI 统一 · 暗色暖调）：弹层底色 #2b2722，primary 填充 #fffbf3（近白），
 * 而 --dsw-alias-label-on-color 也是 #fff —— 这正是 v0.8.2 白底白字的现场。
 * 出图必须带上这组值，否则截图用的是内置兜底，永远发现不了这个坑。 */
const HOST_TOKENS = {
  "--dsw-alias-button-primary-fill": "#fffbf3",
  "--dsw-alias-label-on-color": "#ffffff",
};
function fakeDoc(lang) {
  return {
    documentElement: { lang },
    body: { appendChild() {}, removeChild() {} },
    defaultView: { getComputedStyle: () => ({ getPropertyValue: (n) => HOST_TOKENS[n] ?? "", backgroundColor: "" }) },
    createElement: () => ({ style: {}, remove() {} }),
  };
}
globalThis.document = fakeDoc("zh");
await import(join(ROOT, "client.js"));

const h = (type, props, ...children) => ({
  type,
  props: { ...(props ?? {}), children: children.length > 1 ? children : children[0] },
});
const react = {
  createElement: h,
  Fragment: "Fragment",
  useState: (v) => [typeof v === "function" ? v() : v, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
  useRef: () => ({ current: null }),
};
const exports_ = captured.factory((name) => {
  if (name === "react") return react;
  throw new Error("no " + name);
});
const { chipState, rootRows, ChipView, PopView, CSS } = exports_.__testViews;

/* ---------- 极简 React → HTML 序列化 ---------- */
const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** React style 对象 → 内联 CSS 文本。 */
function styleText(style) {
  if (!style || typeof style !== "object") return "";
  return Object.entries(style)
    .map(([k, v]) => {
      const prop = k.startsWith("--") ? k : k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
      return `${prop}:${v}`;
    })
    .join(";");
}

/** 属性白名单：事件、ref、key、React 私有字段一律不落到 DOM。 */
const SKIP_ATTR = /^(on[A-Z]|ref$|key$|children$|__)/;

function attrs(props) {
  const out = [];
  for (const [k, v] of Object.entries(props ?? {})) {
    if (SKIP_ATTR.test(k) || v == null) continue;
    if (k === "children") continue;
    if (k === "style") {
      const s = styleText(v);
      if (s) out.push(`style="${esc(s)}"`);
      continue;
    }
    if (k === "className") { out.push(`class="${esc(v)}"`); continue; }
    if (k === "htmlFor") { out.push(`for="${esc(v)}"`); continue; }
    if (k === "tabIndex") { out.push(`tabindex="${esc(v)}"`); continue; }
    if (k === "spellCheck") continue;
    if (typeof v === "boolean") { if (v) out.push(k); continue; }
    out.push(`${k}="${esc(v)}"`);
  }
  return out.length ? " " + out.join(" ") : "";
}

function toHtml(node) {
  if (node === null || node === undefined || node === false || node === true) return "";
  if (typeof node === "string" || typeof node === "number") return esc(node);
  if (Array.isArray(node)) return node.map(toHtml).join("");
  if (typeof node.type === "function") return toHtml(node.type(node.props ?? {}));
  if (node.type === "Fragment") return toHtml(node.props?.children);
  const { children, ...rest } = node.props ?? {};
  const tag = node.type;
  const inner = toHtml(children);
  const voidTag = /^(input|br|hr|img|meta|link)$/.test(tag);
  return voidTag ? `<${tag}${attrs(rest)}>` : `<${tag}${attrs(rest)}>${inner}</${tag}>`;
}

/* ---------- 示例数据（结构与真实 /status 响应一致） ---------- */
const CWD = "/Users/dev/work/acme-corp/frontend";
const workspace = {
  workspaceId: "acme-corp",
  workspaceName: "acme-corp",
  cwd: CWD,
  scope: { subagentInherit: true, settingsErrors: [] },
  roots: [
    // 会话边界根：主目录，只标注不给开关
    { path: CWD, mode: "rw", source: "session", exists: true, granted: true },
    // 声明根（RO）：显示只读徽标
    { path: "/Users/dev/work/acme-corp/platform-services/design-docs", mode: "ro", source: "registry", exists: true, granted: true },
    // 待重新授权：会话恢复后授权丢失，"需要处理" 分区
    { path: "/Users/dev/work/acme-corp/shared-assets", mode: "rw", source: "registry", exists: true, granted: false },
    // 本会话另加：可移除
    { path: "/Users/dev/data/fixtures", mode: "rw", source: "manual", exists: true, granted: true },
  ],
};

const noop = () => {};
const rows = rootRows(workspace);
const popHtml = (active) =>
  toHtml(
    PopView({
      active,
      rows: rootRows(active),
      busy: false,
      busyPath: null,
      error: "",
      note: "",
      addOpen: false,
      addPath: "",
      addBusy: false,
      addError: "",
      onGrant: noop, onReapprove: noop, onSetMode: noop, onRemove: noop, onCopy: noop,
      onClose: noop, onToggleInherit: noop, inheritBusy: false,
      onToggleAdd: noop, onAddChange: noop, onAddSubmit: noop, onAddCancel: noop,
      onPick: noop, canPick: false, popRef: null,
    }),
  );

/* ---------- 页面外壳（只用宿主暗色底 + 我们的真 CSS） ---------- */
/* 真机暗色暖调主题的关键 token（数值取自线上截图采样；其余回落到 client.js 内置兜底） */
const HOST_CSS = `
:root{
  --dsw-alias-bg-layer-1:#242119;
  --dsw-alias-bg-layer-2:#2b2722;
  --dsw-alias-bg-layer-3:#3a3631;
  --dsw-alias-label-primary:#fdf7ef;
  --dsw-alias-label-secondary:#d9d0c3;
  --dsw-alias-label-tertiary:#a89e90;
  --dsw-alias-label-caption:#8d8478;
  --dsw-alias-border-l1:rgba(255,240,220,.10);
  --dsw-alias-border-l2:rgba(255,240,220,.16);
  --dsw-alias-border-l3:rgba(255,240,220,.24);
  --dsw-alias-interactive-bg-hover:rgba(255,240,220,.08);
  --dsw-alias-button-primary-fill:#fffbf3;
  --dsw-alias-button-primary-hover:#f2ece1;
  --dsw-alias-label-on-color:#ffffff;
  --dsw-alias-state-business-primary:#ef765d;
  --dsw-alias-state-business-tertiary:rgba(239,118,93,.14);
  --dsw-alias-state-success-primary:#4fbf7a;
  --dsw-alias-state-success-tertiary:rgba(79,191,122,.16);
  --dsw-alias-state-warn-primary:#e8a33d;
  --dsw-alias-state-warn-tertiary:rgba(232,163,61,.14);
  --dsw-alias-state-warn-label:#e8a33d;
  --dsw-alias-state-error-primary:#ef5f5f;
  --dsw-alias-state-error-secondary:rgba(239,95,95,.10);
  --dsw-alias-bg-mask-1:rgba(0,0,0,.46);
}
`;

const PAGE_CSS = `
*{box-sizing:border-box}
body{margin:0;background:#1a1814;color:#fdf7ef;
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB",sans-serif;
  -webkit-font-smoothing:antialiased;display:flex;align-items:center;justify-content:center}
/* .dsw-pop 线上是 position:fixed（浮层），静态出图改成常规流，视觉不变 */
.shot .dsw-pop{position:static;animation:none;box-shadow:0 18px 44px rgba(0,0,0,.42),0 2px 8px rgba(0,0,0,.28)}
.bar{display:flex;align-items:center;gap:14px;padding:10px 14px;border:1px solid rgba(128,128,128,.18);
  border-radius:12px;background:#1c1c1f}
.bar .lab{font-size:11px;color:#8f949b;min-width:64px}
`;

function page(bodyHtml, { w, h: height }) {
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<style>${HOST_CSS}${CSS}${PAGE_CSS}
html,body{width:${w}px;height:${height}px;overflow:hidden}</style></head>
<body><div class="shot" style="width:${w}px;height:${height}px;display:flex;align-items:center;justify-content:center">${bodyHtml}</div></body></html>`;
}

mkdirSync(OUT, { recursive: true });
const written = [];

/* 1) 抽屉（中文，全部分区 + 继承开关） */
writeFileSync(join(OUT, "drawer-zh.html"), page(popHtml(workspace), { w: 424, h: 520 }));
written.push("drawer-zh.html");

/* 2) 抽屉（英文）：把 documentElement.lang 换成 en，走的是线上同一套 t() 与 DICT */
const before = globalThis.document;
globalThis.document = fakeDoc("en");
writeFileSync(join(OUT, "drawer-en.html"), page(popHtml({ ...workspace, workspaceName: "acme-corp" }), { w: 424, h: 520 }));
globalThis.document = before;
written.push("drawer-en.html");

/* 3) 胶囊四态：可写 / 混合 / 待授权 / 无目录 */
const caps = [
  ["可写", { ...workspace, roots: workspace.roots.filter((r) => r.mode === "rw" && r.granted !== false && r.lost !== true).slice(0, 3) }],
  ["混合", { ...workspace, roots: workspace.roots.filter((r) => !(r.granted === false)) }],
  ["待授权", { ...workspace, roots: workspace.roots.filter((r) => r.path.includes("shared-assets")) }],
  ["无目录", { ...workspace, roots: [] }],
];
const capHtml = caps
  .map(([label, active]) => {
    const state = chipState(active);
    return `<div class="bar"><span class="lab">${esc(label)}</span>${toHtml(ChipView({ state, open: false, onClick: noop, innerRef: null }))}</div>`;
  })
  .join("");
writeFileSync(
  join(OUT, "capsule-states.html"),
  page(`<div style="display:flex;flex-direction:column;gap:8px">${capHtml}</div>`, { w: 424, h: 272 }),
);
written.push("capsule-states.html");

console.log("写出:", written.join(" "), `(rows=${rows.length})`);
