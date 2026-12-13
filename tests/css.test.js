/**
 * 抽屉字号阶梯审计（v0.8.1）。
 *
 * 真机反馈：抽屉底部「子代理继承工作区授权」字号格外大——因为它所在容器没设 font-size，
 * 一路继承到宿主文档默认字号（14~16px），而不是抽屉自己的排版尺度。
 *
 * 这个测试把「字号只能来自抽屉的阶梯，不能来自宿主」变成红灯约束：
 *  1) 抽屉根 `.dsw-pop` 必须给出字号基线（防止未显式声明的节点继承宿主默认）；
 *  2) 每个承载文字的类，要么自己声明字号，要么能从 CSS 里的祖先类继承到（继承链写死在表里）；
 *  3) 所有字号必须落在阶梯集合内（9 / 9.5 / 10 / 10.5 / 11 / 11.5 / 12 / 12.5 / 13），
 *     以 0.5px 为步进，避免出现 10.3 / 11.7 这种「看起来差不多、实际对不齐」的值；
 *  4) 设置行标题与目录行名称同级（12.5px），次要说明统一 11px。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "client.js"), "utf8");

/** 取出 CSS 模板字面量的内容（`const CSS = \`…\`;`）。 */
function cssText() {
  const start = SRC.indexOf("const CSS = `");
  const from = start + "const CSS = `".length;
  const end = SRC.indexOf("\n`;", from);
  assert.ok(start > 0 && end > from, "client.js 里找不到 CSS 模板字面量");
  return SRC.slice(from, end);
}

/**
 * 只收「单类、无伪类/伪元素/后代/子选择器」的基础规则，
 * 否则 `.dsw-btn:hover{}` 会覆盖 `.dsw-btn{}` 的字号（这是审计脚本本身最容易踩的坑）。
 */
function baseRules() {
  const rules = new Map();
  for (const m of cssText().matchAll(/^\.([a-z0-9-]+)\{([^}]*)\}/gm)) {
    rules.set(m[1], m[2]);
  }
  return rules;
}

function declaredSize(rules, cls) {
  const body = rules.get(cls);
  if (body === undefined) return null;
  const m = body.match(/font-size:\s*([0-9.]+)px/);
  return m ? Number(m[1]) : null;
}

/** 承载文字/需要读的类 → 它在 CSS 里的祖先链（CSS 继承是自上而下的）。 */
const INHERIT_CHAIN = {
  // 容器与结构
  "dsw-pop": [],
  "dsw-pop-body": ["dsw-pop"],
  "dsw-pop-hd": ["dsw-pop"],
  "dsw-pop-ft": ["dsw-pop"],
  "dsw-pop-sec": ["dsw-pop"],
  "dsw-pop-acts": ["dsw-pop"],
  "dsw-sec": ["dsw-pop-body"],
  "dsw-sec-lab": ["dsw-sec"],
  "dsw-sec-title": [],
  "dsw-sec-n": ["dsw-sec"],
  "dsw-sec-desc": [],
  "dsw-rrow": ["dsw-pop-body"],
  "dsw-rb": ["dsw-rrow"],
  "dsw-rn": [],
  "dsw-rname": ["dsw-rn"],
  "dsw-rpath": [],
  "dsw-ra": ["dsw-rrow"],
  "dsw-empty": [],
  "dsw-note": ["dsw-pop"],
  "dsw-pop-hint": ["dsw-pop-ft"],
  "dsw-pop-title": [],
  "dsw-pop-desc": [],
  "dsw-pop-mark": [],
  "dsw-tag": [],
  "dsw-lock": [],
  "dsw-addrow": ["dsw-pop"],
  "dsw-addinput": [],
  "dsw-btn": [],
  "dsw-linkbtn": [],
  "dsw-iconbtn": [],
};

/** 允许的字号阶梯：0.5px 步进，最小 9（装饰性 caret），最大 13（抽屉标题）。 */
const SCALE = new Set([9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13]);

/** 逐步向上找字号：先看自己，再看 CSS 里的祖先。 */
function resolveSize(rules, cls, seen = new Set()) {
  const own = declaredSize(rules, cls);
  if (own !== null) return { size: own, from: cls };
  if (seen.has(cls)) return null;
  seen.add(cls);
  for (const parent of INHERIT_CHAIN[cls] ?? []) {
    const hit = resolveSize(rules, parent, seen);
    if (hit !== null) return hit;
  }
  return null;
}

test("抽屉根 .dsw-pop 必须有字号基线（否则未声明字号的节点会继承宿主字号）", () => {
  const rules = baseRules();
  assert.equal(declaredSize(rules, "dsw-pop"), 12, "抽屉根应显式声明 12px 基线");
});

test("每个承载文字的类都能解析到抽屉内的字号（不存在继承宿主默认的漏网节点）", () => {
  const rules = baseRules();
  const unresolved = [];
  for (const cls of Object.keys(INHERIT_CHAIN)) {
    if (!rules.has(cls)) continue; // 未定义的类是纯结构钩子
    if (resolveSize(rules, cls) === null) unresolved.push(cls);
  }
  assert.deepEqual(unresolved, [], `这些类没有字号来源，会继承宿主默认：${unresolved.join(", ")}`);
});

test("所有字号都落在 0.5px 步进的阶梯内", () => {
  const rules = baseRules();
  const offScale = [];
  for (const [cls, body] of rules) {
    for (const m of body.matchAll(/font-size:\s*([0-9.]+)px/g)) {
      const size = Number(m[1]);
      if (!SCALE.has(size)) offScale.push(`${cls}=${size}`);
    }
  }
  assert.deepEqual(offScale, [], `越界字号（不在 ${[...SCALE].join("/")} 内）：${offScale.join(", ")}`);
});

test("设置行标题与目录行名称同级，次要说明全抽屉统一 11px", () => {
  const rules = baseRules();
  const rowName = resolveSize(rules, "dsw-rname");
  const settingTitle = resolveSize(rules, "dsw-sec-title");
  assert.equal(settingTitle.size, rowName.size, "「子代理继承」标题字号应与目录行名称一致");
  assert.equal(settingTitle.size, 12.5);

  // 次要说明：sec-desc / pop-hint / note / empty 同一档，避免 10.5/11/11.5 三档混用
  for (const cls of ["dsw-sec-desc", "dsw-pop-hint", "dsw-note"]) {
    assert.equal(resolveSize(rules, cls).size, 11, `${cls} 的次要说明字号应为 11px`);
  }

  // 空态/错误提示比它下面的说明大一级（12 > 11），否则两行字一样大、看不出主次
  assert.equal(resolveSize(rules, "dsw-empty").size, 12);
  assert.ok(
    resolveSize(rules, "dsw-empty").size > resolveSize(rules, "dsw-sec-desc").size,
    "空态主文案应大于其下方的提示文案",
  );
});

test("字号阶梯保持单调：标题 > 行名 > 正文/按钮 > 次要说明 > 路径/分区 > 徽标", () => {
  const rules = baseRules();
  const size = (cls) => resolveSize(rules, cls).size;
  const ladder = [
    ["dsw-pop-title", 13],
    ["dsw-rname", 12.5],
    ["dsw-btn", 12],
    ["dsw-sec-desc", 11],
    ["dsw-rpath", 10.5],
    ["dsw-tag", 10],
  ];
  for (const [cls, expected] of ladder) assert.equal(size(cls), expected, `${cls} 应为 ${expected}px`);
  const values = ladder.map(([cls]) => size(cls));
  for (let i = 1; i < values.length; i += 1) {
    assert.ok(values[i] <= values[i - 1], `阶梯应逐级不增，但 ${ladder[i][0]} 比 ${ladder[i - 1][0]} 还大`);
  }
});
