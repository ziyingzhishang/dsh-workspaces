/**
 * 主按钮对比色审计（v0.8.3）。
 *
 * 真机反馈（dark 模式）：抽屉底部「＋ 添加目录」渲染成一个**空白白色胶囊**——文字看不见。
 *
 * 根因不是「颜色没设」，而是**把宿主两个语义不同的 token 硬配成一对**：
 *   底色 = --dsw-alias-button-primary-fill = var(--dsw-alias-brand-primary)
 *         暗色主题 → --dsw-static-neutral-bluish-50 = #f9fafb（近白）
 *   文字 = --dsw-alias-label-on-color      = #ffffff
 *   → 白底白字。
 *
 * 这个测试把「前景必须跟着实际底色算」变成红灯约束：
 *  1) 浅底 → 深字；深底 → 白字；任何情况下不允许前景与底色撞色；
 *  2) 解析不了的颜色（未定义 / 现代色彩空间 / 全透明）必须退回品牌蓝 + 白字，不许留白；
 *  3) CSS 里禁止再把「primary 填充」和「on-color」配成一对，必须走 --dsw-pri-* 运行时变量；
 *  4) PopView 渲染出来的根节点必须带上 --dsw-pri-bg / --dsw-pri-fg / --dsw-pri-hover 三件套，
 *     且暗色主题（填充近白）下前景是深色。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "client.js"), "utf8");

/* ---------- 用假 window / 假 React 求值真模块（与 client-smoke.mjs 同一条路） ---------- */
let captured = null;
globalThis.window = { __ModuleLoader__: { load: (mod) => { captured = mod; } } };
await import(join(ROOT, "client.js"));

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
const views = captured.factory((name) => {
  if (name === "react") return reactStub;
  throw new Error("no " + name);
}).__testViews;
const { contrastPair, parseColor, relativeLuminance, accentPair, CSS, PopView } = views;

/** WCAG 对比度（1~21）。 */
function ratio(a, b) {
  const la = relativeLuminance(parseColor(a));
  const lb = relativeLuminance(parseColor(b));
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/* ---------- 1. 颜色解析 ---------- */
test("parseColor：hex / rgb / rgba 都能解，其它形态返回 null", () => {
  assert.deepEqual(parseColor("#f9fafb"), { r: 249, g: 250, b: 251, a: 1 });
  assert.deepEqual(parseColor("#0f0"), { r: 0, g: 255, b: 0, a: 1 });
  assert.deepEqual(parseColor("rgb(15, 17, 21)"), { r: 15, g: 17, b: 21, a: 1 });
  assert.deepEqual(parseColor("rgba(59,130,246,.5)"), { r: 59, g: 130, b: 246, a: 0.5 });
  assert.deepEqual(parseColor("rgb(255 255 255 / 50%)"), { r: 255, g: 255, b: 255, a: 0.5 });
  for (const bad of ["", "  ", "var(--x)", "oklch(0.9 0 0)", "color(display-p3 1 0 0)", "transparent", "currentColor"]) {
    assert.equal(parseColor(bad), null, `${JSON.stringify(bad)} 不该被当成颜色`);
  }
});

/* ---------- 2. 宿主暗色主题：近白填充 → 深色文字 ---------- */
test("暗色主题（primary 填充 = #f9fafb）→ 深字，且对比度达到 AA", () => {
  const pair = contrastPair("#f9fafb");
  assert.equal(pair.bg, "#f9fafb");
  assert.equal(pair.fg, "#101114");
  assert.ok(ratio(pair.bg, pair.fg) >= 4.5, `对比度 ${ratio(pair.bg, pair.fg)} 不足 AA`);
  // 悬停：浅底要压暗，而不是提亮成一片白
  assert.ok(relativeLuminance(parseColor(pair.hover)) < relativeLuminance(parseColor(pair.bg)));
});

/* ---------- 3. 宿主亮色主题 / 品牌色填充 → 白字 ---------- */
test("亮色主题（primary 填充 = #0f1115）与品牌蓝填充 → 白字", () => {
  const light = contrastPair("#0f1115");
  assert.equal(light.fg, "#ffffff");
  assert.ok(ratio(light.bg, light.fg) >= 4.5);
  assert.ok(relativeLuminance(parseColor(light.hover)) > relativeLuminance(parseColor(light.bg)));

  const blue = contrastPair("#3b82f6");
  assert.equal(blue.fg, "#ffffff");
  assert.ok(ratio(blue.bg, blue.fg) >= 3, "品牌色大字/按钮至少 3:1");
});

/* ---------- 4. 兜底：解析不了就退回品牌蓝，绝不留白 ---------- */
test("解析不了的颜色一律退回品牌蓝 + 白字（不允许出现白底白字）", () => {
  for (const input of ["", undefined, null, "var(--dsw-alias-brand-primary)", "oklch(0.97 0.01 250)", "rgba(0,0,0,0)"]) {
    const pair = contrastPair(input);
    assert.equal(pair.bg, "#3b82f6", `${JSON.stringify(input)} 的兜底底色必须是品牌蓝`);
    assert.equal(pair.fg, "#ffffff");
    assert.ok(ratio(pair.bg, pair.fg) >= 3);
  }
});

/* ---------- 5. token 读取：真机形态（近白 token）与读不到 token 两种情形 ---------- */
test("accentPair：读到暗色主题 token 用深字，读不到则用品牌蓝白字", () => {
  const fakeDoc = (token) => ({
    documentElement: {},
    defaultView: { getComputedStyle: () => ({ getPropertyValue: (name) => (name === "--dsw-alias-button-primary-fill" ? token : "") }) },
  });

  const dark = accentPair(fakeDoc("#f9fafb"));
  assert.equal(dark.bg, "#f9fafb");
  assert.equal(dark.fg, "#101114");

  const light = accentPair(fakeDoc("#0f1115"));
  assert.equal(light.fg, "#ffffff");

  // 宿主没定义这个 token（自定义主题 / 读不到 style）→ 兜底蓝
  const none = accentPair(fakeDoc(""));
  assert.equal(none.bg, "#3b82f6");
  assert.equal(none.fg, "#ffffff");

  // node 环境没有 document → 同样兜底，不许抛
  assert.equal(accentPair(null).bg, "#3b82f6");
});

/* ---------- 6. CSS 卫生：不许再出现「primary 填充 + on-color」这对错配 ---------- */
test("CSS：primary 按钮的前景/悬停必须走 --dsw-pri-*，不得再写死 on-color", () => {
  const start = SRC.indexOf("const CSS = `");
  const css = SRC.slice(start, SRC.indexOf("\n`;", start));

  const rule = (sel) => {
    const m = new RegExp(`^\\${sel}\\{([^}]*)\\}`, "m").exec(css);
    assert.ok(m, `CSS 里找不到 ${sel}`);
    return m[1];
  };

  const primary = rule(".dsw-btn--primary");
  assert.ok(/background:var\(--dsw-pri-bg,/.test(primary), "底色必须优先取 --dsw-pri-bg");
  assert.ok(/color:var\(--dsw-pri-fg,/.test(primary), "文字必须取 --dsw-pri-fg");
  assert.ok(!/--dsw-alias-label-on-color/.test(primary), "不许再用 --dsw-alias-label-on-color 配 primary 填充");

  const hover = rule(".dsw-btn--primary:hover");
  assert.ok(/background:var\(--dsw-pri-hover,/.test(hover), "悬停必须取 --dsw-pri-hover");

  // 全表扫描：同一规则里同时出现 primary 填充与 label-on-color 就是白底白字的温床
  for (const m of css.matchAll(/^([^{}\n]+)\{([^}]*)\}/gm)) {
    const body = m[2];
    const fill = /--dsw-alias-button-primary-fill/.test(body) || /--dsw-alias-brand-primary/.test(body);
    const onColor = /--dsw-alias-label-on-color/.test(body);
    assert.ok(!(fill && onColor), `规则 ${m[1].trim()} 把 primary 填充和 label-on-color 配在一起了`);
  }
});

/* ---------- 7. 渲染：PopView 根节点带三件套，暗色主题下前景是深色 ---------- */
test("PopView 根节点注入 --dsw-pri-* 三件套（暗色主题下前景转深色）", () => {
  const render = () =>
    PopView({
      active: {
        workspaceId: "acme",
        workspaceName: "acme",
        cwd: "/tmp/acme",
        scope: { subagentInherit: true, settingsErrors: [] },
        roots: [{ path: "/tmp/acme", mode: "rw", source: "session", exists: true, granted: true }],
      },
      rows: [{ path: "/tmp/acme", name: "acme", mode: "rw", source: "session", exists: true, granted: true, group: "workspace" }],
      busy: false,
      busyPath: null,
      error: "",
      note: "",
      addOpen: false,
      addPath: "",
      addBusy: false,
      addError: "",
      style: { position: "fixed", left: 10, top: 20 },
      onGrant: () => {}, onReapprove: () => {}, onSetMode: () => {}, onRemove: () => {}, onCopy: () => {},
      onClose: () => {}, onToggleInherit: () => {}, inheritBusy: false,
      onToggleAdd: () => {}, onAddChange: () => {}, onAddSubmit: () => {}, onAddCancel: () => {},
      onPick: () => {}, canPick: false, popRef: null,
    });

  // node 环境：兜底品牌蓝
  const plain = render();
  assert.equal(plain.props.style["--dsw-pri-bg"], "#3b82f6");
  assert.equal(plain.props.style["--dsw-pri-fg"], "#ffffff");
  assert.equal(plain.props.style.position, "fixed", "原有定位样式不能被覆盖掉");

  // 模拟宿主暗色主题：填充近白 → 深字
  const prev = globalThis.document;
  globalThis.document = {
    documentElement: {},
    defaultView: { getComputedStyle: () => ({ getPropertyValue: (n) => (n === "--dsw-alias-button-primary-fill" ? "#f9fafb" : "") }) },
  };
  try {
    const dark = render();
    assert.equal(dark.props.style["--dsw-pri-bg"], "#f9fafb");
    assert.equal(dark.props.style["--dsw-pri-fg"], "#101114");
    assert.ok(relativeLuminance(parseColor(dark.props.style["--dsw-pri-hover"])) < 1);
  } finally {
    if (prev === undefined) delete globalThis.document;
    else globalThis.document = prev;
  }
});
