/**
 * 错误码 ⇄ 文案 一致性（v0.8.0 契约：宿主只回 code，客户端本地化）。
 * 宿主任何地方新冒出一个 code，都必须先在 client 的 zh/en 字典里有对应文案，
 * 否则用户会看到裸码（`err.xxx`）——这里把它变成红灯。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** 宿主侧发出 code 的位置：业务返回、路由 fail、闸门拒绝原因。 */
function hostCodes() {
  const files = [join(ROOT, "index.js")];
  for (const name of readdirSync(join(ROOT, "lib"))) {
    if (name.endsWith(".js")) files.push(join(ROOT, "lib", name));
  }
  const codes = new Set();
  const patterns = [/code:\s*"([a-z][a-z0-9-]*)"/g, /\bfail\("([a-z][a-z0-9-]*)"/g, /return\s+"([a-z][a-z0-9-]*)";/g];
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    for (const re of patterns) {
      for (const m of src.matchAll(re)) codes.add(m[1]);
    }
  }
  return codes;
}

let dictCache = null;
async function clientDict() {
  if (dictCache !== null) return dictCache;
  let captured = null;
  globalThis.window = { __ModuleLoader__: { load: (mod) => { captured = mod; } } };
  await import(join(ROOT, "client.js"));
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
    Fragment: "Fragment",
    useState: (v) => [typeof v === "function" ? v() : v, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useRef: () => ({ current: null }),
  };
  dictCache = captured.factory((name) => {
    if (name === "react") return react;
    throw new Error("unexpected module: " + name);
  }).__testViews.DICT;
  return dictCache;
}

test("宿主发出的每个错误码都有 zh/en 文案（不留裸码）", async () => {
  const DICT = await clientDict();
  const codes = hostCodes();
  assert.ok(codes.size > 10, `应识别出宿主错误码，实际 ${codes.size}`);

  const missingZh = [];
  const missingEn = [];
  for (const code of codes) {
    if (typeof DICT.zh[`err.${code}`] !== "string") missingZh.push(code);
    if (typeof DICT.en[`err.${code}`] !== "string") missingEn.push(code);
  }
  assert.deepEqual(missingZh, [], `缺中文文案：${missingZh.join(", ")}`);
  assert.deepEqual(missingEn, [], `缺英文文案：${missingEn.join(", ")}`);
});

test("zh/en 字典键集完全一致（含 err.*）", async () => {
  const DICT = await clientDict();
  const zh = Object.keys(DICT.zh).sort();
  const en = Object.keys(DICT.en).sort();
  assert.deepEqual(zh, en);
  for (const key of zh) {
    assert.equal(typeof DICT.zh[key], "string");
    assert.equal(typeof DICT.en[key], "string");
    assert.notEqual(DICT.zh[key].trim(), "");
    assert.notEqual(DICT.en[key].trim(), "");
  }
});

test("占位符在 zh/en 里成对出现（{detail} 不丢）", async () => {
  const DICT = await clientDict();
  const holders = (text) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
  const bad = [];
  for (const key of Object.keys(DICT.zh)) {
    const zh = holders(DICT.zh[key]);
    const en = holders(DICT.en[key] || "");
    if (zh.size !== en.size || [...zh].some((name) => !en.has(name))) bad.push(key);
  }
  assert.deepEqual(bad, []);
});
