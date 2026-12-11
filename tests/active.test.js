import test from "node:test";
import assert from "node:assert/strict";
import { resolveActiveWorkspace, buildActive, normalizeDir, isWithin } from "../lib/active.js";

const workspaces = [
  {
    id: "eco",
    name: "生态设计项目",
    roots: [
      { path: "/base/eco", mode: "rw" },
      { path: "/base/eco/docs", mode: "rw" },
      { path: "/base/shared", mode: "ro" },
    ],
  },
  { id: "other", name: "另一个", roots: [{ path: "/base/other", mode: "rw" }] },
];

test("normalizeDir：去尾斜杠、消解 . 与 ..、非字符串空串", () => {
  assert.equal(normalizeDir("/a/b/"), "/a/b");
  assert.equal(normalizeDir("/a/./b/../c"), "/a/c");
  assert.equal(normalizeDir("  /a  "), "/a");
  assert.equal(normalizeDir(undefined), "");
  assert.equal(normalizeDir(""), "");
});

test("isWithin：按路径段比较，/a/bc 不命中 /a/b", () => {
  assert.equal(isWithin("/a/b", "/a/b"), true);
  assert.equal(isWithin("/a/b", "/a/b/c"), true);
  assert.equal(isWithin("/a/b", "/a/bc"), false);
  assert.equal(isWithin("", "/a"), false);
});

test("resolveActiveWorkspace：v0.4 精确主根 —— cwd === roots[0] 才算归属成员", () => {
  const hit = resolveActiveWorkspace(workspaces, "/base/eco");
  assert.equal(hit.workspace.id, "eco");
  assert.equal(hit.matchedBy, "primary");
  assert.equal(hit.matchedRoot, "/base/eco");
  // 子目录会话不再并入（前缀包含会把外部子目录会话误吸进本工作区）。
  assert.equal(resolveActiveWorkspace(workspaces, "/base/eco/docs/sub").workspace, null);
  // 次级根（即使 rw）也不定义归属成员。
  assert.equal(resolveActiveWorkspace(workspaces, "/base/eco/docs").workspace, null);
});

test("resolveActiveWorkspace：cwd 不在任何根下时退回 id == 目录名", () => {
  const hit = resolveActiveWorkspace(workspaces, "/elsewhere/other");
  assert.equal(hit.workspace.id, "other");
  assert.equal(hit.matchedBy, "id");
});

test("resolveActiveWorkspace：都没命中 → null/none", () => {
  const hit = resolveActiveWorkspace(workspaces, "/elsewhere/unknown");
  assert.equal(hit.workspace, null);
  assert.equal(hit.matchedBy, "none");
});

test("buildActive：expected/readonly/missing/extra/lost 按契约组装", () => {
  const session = { header: { id: "s1", cwd: "/base/eco" } };
  const active = buildActive({
    workspaces,
    session,
    granted: [{ path: "/base/eco", at: "2026-12-11T00:00:00Z", source: "auto" }, { path: "/tmp/manual", source: "manual" }],
    checkExists: false,
  });
  assert.equal(active.workspaceId, "eco");
  assert.equal(active.workspaceName, "生态设计项目");
  assert.deepEqual(active.expected.map((r) => r.path), ["/base/eco", "/base/eco/docs"]);
  assert.deepEqual(active.readonly.map((r) => r.path), ["/base/shared"]);
  assert.deepEqual(active.missing, ["/base/eco/docs"]);
  assert.deepEqual(active.extra.map((r) => r.path), ["/tmp/manual"]);
  assert.equal(active.lost, true);
});

test("buildActive：无会话时不抛错，全空且 lost=false", () => {
  const active = buildActive({ workspaces, session: null, granted: [] });
  assert.equal(active.workspaceId, null);
  assert.deepEqual(active.expected, []);
  assert.deepEqual(active.missing, []);
  assert.equal(active.lost, false);
});

test("buildActive：ro 根即使用户持有也不算 missing（本来就不该授予）", () => {
  const session = { header: { cwd: "/base/eco" } };
  const active = buildActive({ workspaces, session, granted: [{ path: "/base/shared" }], checkExists: false });
  assert.equal(active.workspaceId, "eco");
  assert.deepEqual(active.readonly.map((r) => r.path), ["/base/shared"]);
  assert.deepEqual(active.missing, ["/base/eco", "/base/eco/docs"], "只统计 rw 根");
  assert.equal(active.expected.some((r) => r.path === "/base/shared"), false);
});
