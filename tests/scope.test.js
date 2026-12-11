// v0.4 扇出纯函数：会话视图提取 / 同区会话判定 / 子代理继承闸门 / 聚合。
import test from "node:test";
import assert from "node:assert/strict";
import { liveSessionViews, sessionsOfWorkspace, shouldAutoGrant, aggregate } from "../lib/scope.js";

const workspaces = [
  { id: "eco", name: "生态设计项目", roots: [{ path: "/base/eco", mode: "rw" }, { path: "/base/eco/docs", mode: "rw" }] },
  { id: "other", name: "另一个", roots: [{ path: "/base/other", mode: "rw" }] },
];
const agent = (id, cwd, origin = "user") => ({ session: { header: { id, cwd, origin } } });

test("liveSessionViews：只收 header.cwd 非空的会话，脏数据跳过", () => {
  const views = liveSessionViews([agent("a", "/x"), { session: null }, null, { session: { header: {} } }]);
  assert.deepEqual(views.map((v) => [v.id, v.cwd, v.origin]), [["a", "/x", "root"]]);
  assert.equal(liveSessionViews(undefined).length, 0);
});

test("sessionsOfWorkspace：cwd 精确等于主根才算成员（子目录/次级根不算）", () => {
  const agents = [agent("a", "/base/eco"), agent("b", "/base/eco/"), agent("c", "/base/eco/docs"), agent("d", "/base/eco/sub"), agent("e", "/base/other")];
  const hit = sessionsOfWorkspace(workspaces, agents, "eco");
  assert.deepEqual(hit.map((v) => v.id), ["a", "b"]);
  assert.equal(sessionsOfWorkspace(workspaces, agents, null).length, 0);
  assert.equal(sessionsOfWorkspace(workspaces, agents, "missing").length, 0);
});

test("sessionsOfWorkspace：includeCwd 并入尚未进列表的新会话（去重）", () => {
  const agents = [agent("a", "/base/eco")];
  const hit = sessionsOfWorkspace(workspaces, agents, "eco", "/base/eco/");
  assert.deepEqual(hit.map((v) => v.id), ["a"]);
  // 新会话的 id 无法从列表取到，这里只验证 cwd 合并逻辑不会重复。
  assert.equal(sessionsOfWorkspace(workspaces, [], "eco", "/base/eco").length, 0);
});

test("shouldAutoGrant：root 恒放行；子代理按工作区覆盖 > 全局", () => {
  const on = { subagentInherit: true, workspaces: new Map() };
  const off = { subagentInherit: false, workspaces: new Map() };
  const override = { subagentInherit: true, workspaces: new Map([["eco", { subagentInherit: false }]]) };
  assert.equal(shouldAutoGrant(on, "eco", "root"), true);
  assert.equal(shouldAutoGrant(on, "eco", "subagent"), true);
  assert.equal(shouldAutoGrant(off, "eco", "subagent"), false);
  assert.equal(shouldAutoGrant(override, "eco", "subagent"), false);
  assert.equal(shouldAutoGrant(override, "other", "subagent"), true);
});

test("aggregate：按根聚合会话数，部分失败保留前三条错误", () => {
  const result = aggregate([
    { path: "/a", ok: true },
    { path: "/a", ok: true },
    { path: "/b", ok: false, error: "e1" },
    { path: "/b", ok: false, error: "e2" },
    { path: "", ok: true },
  ]);
  assert.deepEqual(result.granted, [{ path: "/a", sessions: 2 }]);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].path, "/b");
  assert.equal(result.failed[0].sessions, 2);
  assert.match(result.failed[0].error, /e1/);
  assert.equal(result.okCount, 2);
  assert.equal(result.failCount, 2);
});
