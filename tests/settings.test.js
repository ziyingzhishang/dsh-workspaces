// v0.4 工作区设置覆盖层：settings.yaml 读/写/覆盖优先级。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeSettings, readSettings, writeSettings, upsertInherit, effectiveInherit, toRawSettings } from "../lib/settings.js";

const tmpFile = () => join(mkdtempSync(join(tmpdir(), "dsws-settings-")), "settings.yaml");

test("normalizeSettings：缺失 = 全默认（继承开、无覆盖、无错误）", () => {
  const s = normalizeSettings(null);
  assert.equal(s.version, 1);
  assert.equal(s.subagentInherit, true);
  assert.equal(s.workspaces.size, 0);
  assert.deepEqual(s.errors, []);
});

test("normalizeSettings：脏条目收敛成 errors，不抛", () => {
  const s = normalizeSettings({ subagentInherit: "yes", workspaces: [{ id: "" }, { id: "eco", subagentInherit: false }, "junk"] });
  assert.equal(s.subagentInherit, true, "非布尔值回落默认");
  assert.deepEqual([...s.workspaces.keys()], ["eco"]);
  assert.equal(s.errors.length > 0, true);
});

test("readSettings：文件缺失 exists=false；写回后能读回覆盖", () => {
  const file = tmpFile();
  const missing = readSettings(file);
  assert.equal(missing.exists, false);
  assert.equal(missing.subagentInherit, true);

  const written = writeSettings({ version: 1, subagentInherit: true, workspaces: new Map([["eco", { subagentInherit: false }]]) }, file);
  assert.equal(written.ok, true);
  const back = readSettings(file);
  assert.equal(back.exists, true);
  assert.equal(effectiveInherit(back, "eco"), false);
  assert.equal(effectiveInherit(back, "other"), true, "未覆盖的工作区吃全局默认");
  assert.deepEqual(back.errors, []);
});

test("readSettings：YAML 解析失败 → exists=true + errors 上报（不抛）", () => {
  const file = tmpFile();
  writeFileSync(file, "workspaces: [unclosed\n  - :::", "utf8");
  const s = readSettings(file);
  assert.equal(s.exists, true);
  assert.equal(s.errors.length > 0, true);
  assert.equal(s.subagentInherit, true, "坏文件回落默认值");
});

test("upsertInherit：纯函数（不改入参）且幂等", () => {
  const base = new Map();
  const next = upsertInherit(base, "eco", false);
  assert.equal(base.size, 0);
  assert.equal(next.get("eco").subagentInherit, false);
  const again = upsertInherit(next, "eco", false);
  assert.equal(again.get("eco").subagentInherit, false);
  assert.deepEqual(toRawSettings({ subagentInherit: true, workspaces: again }).workspaces, [{ id: "eco", subagentInherit: false }]);
});
