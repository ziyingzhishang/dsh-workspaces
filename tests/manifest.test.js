import test from "node:test";
import assert from "node:assert/strict";
import { normalizeRegistry, writableRoots, expandPath } from "../lib/manifest.js";
import { homedir } from "node:os";

test("expandPath 展开 ~ 与 $HOME，空值返回空串", () => {
  assert.equal(expandPath("~/a/b"), `${homedir()}/a/b`);
  assert.equal(expandPath("~"), homedir());
  assert.equal(expandPath("$HOME/x"), `${homedir()}/x`);
  assert.equal(expandPath("  "), "");
  assert.equal(expandPath(undefined), "");
});

test("normalizeRegistry：合法注册表归一化", () => {
  const result = normalizeRegistry({
    version: 1,
    workspaces: [
      { id: "eco", name: "生态设计项目", roots: [{ path: "/tmp/eco", mode: "rw" }] },
      { id: "ro-only", roots: ["/tmp/ro"] },
    ],
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.workspaces.length, 2);
  assert.equal(result.workspaces[0].name, "生态设计项目");
  assert.equal(result.workspaces[1].name, "ro-only"); // 缺 name 回退 id
  assert.deepEqual(result.workspaces[1].roots, [{ path: "/tmp/ro", mode: "rw" }]);
});

test("normalizeRegistry：拒绝相对路径 / 重复 id / 非法 mode（坏根被丢弃，工作区保留）", () => {
  const result = normalizeRegistry({
    version: 1,
    workspaces: [
      { id: "a", roots: [{ path: "relative/dir" }] },
      { id: "a", roots: [{ path: "/tmp/a2" }] },
      { id: "b", roots: [{ path: "/tmp/b", mode: "rx" }] },
    ],
  });
  assert.deepEqual(result.workspaces.map((w) => w.id), ["a", "b"], "重复 id 的第二项被跳过");
  assert.deepEqual(result.workspaces.map((w) => w.roots.length), [0, 0], "坏根被丢弃而不是让整表失败");
  assert.equal(result.errors.length, 3);
  assert.match(result.errors.join("\n"), /绝对路径/);
  assert.match(result.errors.join("\n"), /id 重复/);
  assert.match(result.errors.join("\n"), /rw \| ro/);
});

test("normalizeRegistry：同工作区内重复根被拒", () => {
  const result = normalizeRegistry({ workspaces: [{ id: "x", roots: [{ path: "/tmp/x" }, { path: "/tmp/x" }] }] });
  assert.equal(result.workspaces.length, 1);
  assert.equal(result.workspaces[0].roots.length, 1);
  assert.match(result.errors[0], /重复/);
});

test("normalizeRegistry：版本不支持时给错误但仍归一", () => {
  const result = normalizeRegistry({ version: 2, workspaces: [] });
  assert.match(result.errors[0], /version/);
});

test("writableRoots 只保留 rw 且跨工作区去重", () => {
  const registry = {
    workspaces: [
      { id: "a", roots: [{ path: "/tmp/shared", mode: "rw" }, { path: "/tmp/ro", mode: "ro" }] },
      { id: "b", roots: [{ path: "/tmp/shared", mode: "rw" }] },
    ],
  };
  assert.deepEqual(writableRoots(registry), [{ path: "/tmp/shared", workspaceId: "a" }]);
});
