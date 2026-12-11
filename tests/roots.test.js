// lib/roots.js：覆盖层（manual-roots.yaml）纯函数 + 原子读写。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  normalizeManual,
  readManual,
  writeManual,
  upsertRoot,
  dropRoot,
  mergeWorkspaceRoots,
  mergeWorkspaces,
  workspaceIdOfRoot,
  toRaw,
} from "../lib/roots.js";

const WS = { id: "demo", name: "演示", roots: [{ path: "/a", mode: "rw" }, { path: "/b", mode: "ro" }] };

test("normalizeManual：合法数据归一；缺 id / 相对路径 / 重复路径进 errors，不抛错", () => {
  const ok = normalizeManual({
    version: 1,
    workspaces: [{ id: "demo", roots: [{ path: "/x/", mode: "ro", addedAt: "t1" }] }],
  });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.map.get("demo"), [{ path: "/x", mode: "ro", addedAt: "t1" }]);

  const bad = normalizeManual({
    version: 1,
    workspaces: [{ roots: [] }, { id: "w", roots: [{ path: "rel" }, { path: "/dup" }, { path: "/dup" }] }],
  });
  assert.equal(bad.errors.length >= 2, true);
  assert.deepEqual(bad.map.get("w"), [{ path: "/dup", mode: "rw", addedAt: "" }]);
});

test("normalizeManual：非对象 / 非数组 / 未知 version 全部结构化报错", () => {
  assert.match(normalizeManual("x").errors[0], /对象/);
  assert.match(normalizeManual({ version: 1, workspaces: {} }).errors[0], /数组/);
  assert.match(normalizeManual({ version: 9, workspaces: [] }).errors[0], /version/);
});

test("upsertRoot / dropRoot 纯函数：不改入参，同 path 更新 mode", () => {
  const map = new Map([["demo", [{ path: "/x", mode: "rw", addedAt: "t0" }]]]);
  const up = upsertRoot(map, "demo", "/x/", "ro");
  assert.equal(up.get("demo")[0].mode, "ro");
  assert.equal(up.get("demo")[0].addedAt, "t0", "保留原 addedAt");
  assert.equal(map.get("demo")[0].mode, "rw", "入参不被修改");

  const added = upsertRoot(map, "demo", "/y", "rw");
  assert.deepEqual(added.get("demo").map((r) => r.path), ["/x", "/y"]);

  const dropped = dropRoot(added, "demo", "/x");
  assert.deepEqual(dropped.get("demo").map((r) => r.path), ["/y"]);
  assert.equal(added.get("demo").length, 2, "入参不被修改");

  assert.equal(dropRoot(new Map([["demo", [{ path: "/y", mode: "rw", addedAt: "" }]]]), "demo", "/y").has("demo"), false);
});

test("mergeWorkspaceRoots：声明根在前、新增根追加；同 path 以覆盖层 mode 为准并标 overridden", () => {
  const merged = mergeWorkspaceRoots(WS, [
    { path: "/a", mode: "ro" }, // 覆盖声明根 /a
    { path: "/c", mode: "ro", addedAt: "t" }, // 新增
  ]);
  assert.deepEqual(merged.map((r) => [r.path, r.mode, r.source, r.overridden]), [
    ["/a", "ro", "registry", true],
    ["/b", "ro", "registry", false],
    ["/c", "ro", "manual", false],
  ]);

  const same = mergeWorkspaceRoots(WS, [{ path: "/b", mode: "ro" }]);
  assert.equal(same[1].overridden, false, "mode 相同不算覆盖");
});

test("mergeWorkspaces + workspaceIdOfRoot：覆盖层新增根可反查工作区", () => {
  const map = new Map([["demo", [{ path: "/c", mode: "rw", addedAt: "" }]]]);
  const merged = mergeWorkspaces([WS], map);
  assert.equal(merged[0].roots.length, 3);
  assert.equal(workspaceIdOfRoot(merged, map, "/c"), "demo");
  assert.equal(workspaceIdOfRoot(merged, map, "/a"), "demo");
  assert.equal(workspaceIdOfRoot(merged, map, "/nope"), null);
});

test("读写往返：不存在=空不是错误；写入后可读回；坏 YAML 报错不抛", () => {
  const dir = mkdtempSync(join(tmpdir(), "dsws-roots-"));
  const file = join(dir, "manual.yaml");

  const empty = readManual(file);
  assert.equal(empty.exists, false);
  assert.deepEqual(empty.errors, []);
  assert.equal(empty.map.size, 0);

  const written = writeManual({ version: 1, map: new Map([["demo", [{ path: "/x", mode: "ro", addedAt: "t" }]]]) }, file);
  assert.equal(written.ok, true);
  assert.match(readFileSync(file, "utf8"), /manual-roots|version/, "必须落盘成 YAML");

  const back = readManual(file);
  assert.equal(back.exists, true);
  assert.deepEqual(back.map.get("demo"), [{ path: "/x", mode: "ro", addedAt: "t" }]);

  writeFileSync(file, "{ not yaml : [");
  const broken = readManual(file);
  assert.equal(broken.exists, true);
  assert.match(broken.errors[0], /读取失败/);
});

test("toRaw：Map → 可写对象，保持顺序与 mode", () => {
  const raw = toRaw({ map: new Map([["a", [{ path: "/1", mode: "ro", addedAt: "t" }]]]) });
  assert.deepEqual(raw, { version: 1, workspaces: [{ id: "a", roots: [{ path: "/1", mode: "ro", addedAt: "t" }] }] });
});
