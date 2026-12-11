import test from "node:test";
import assert from "node:assert/strict";
import { grantRoot, revokeRoot, listGrants, hasGrant, diffGrants } from "../lib/grants.js";

/** 假宿主服务：记录 registerWritableRoot 的调用与撤销（不触碰真实 sandbox）。 */
function fakeServices({ throws } = {}) {
  const calls = [];
  return {
    calls,
    sandboxPolicy: {
      registerWritableRoot(session, directory) {
        if (throws !== undefined) throw throws;
        calls.push({ session, directory });
        return () => calls.push({ revoked: directory });
      },
    },
  };
}

const sessionA = { header: { id: "sess-a" } };
const sessionB = { header: { id: "sess-b" } };

test("grantRoot：授予成功、登记成为 idempotent、disposer 可用", () => {
  const services = fakeServices();
  const first = grantRoot(services, sessionA, "/tmp/ws", { label: "eco" });
  assert.equal(first.ok, true);
  assert.equal(services.calls.length, 1);

  const second = grantRoot(services, sessionA, "/tmp/ws");
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true);
  assert.equal(services.calls.length, 1, "重复授予不应二次调用底层注册");

  const grants = listGrants(sessionA);
  assert.equal(grants.length, 1);
  assert.equal(grants[0].path, "/tmp/ws");
  assert.equal(grants[0].label, "eco");
  assert.equal(hasGrant(sessionA, "/tmp/ws"), true);

  const revoked = revokeRoot(sessionA, "/tmp/ws");
  assert.equal(revoked.ok, true);
  assert.deepEqual(services.calls.at(-1), { revoked: "/tmp/ws" });
  assert.equal(hasGrant(sessionA, "/tmp/ws"), false);
  assert.deepEqual(listGrants(sessionA), []);
});

test("grantRoot：缺少 Session / 缺少服务 / 底层抛错时结构化失败，不伪造成功", () => {
  const services = fakeServices();
  assert.equal(grantRoot(services, null, "/tmp/ws").ok, false);
  assert.equal(grantRoot({}, sessionA, "/tmp/ws").ok, false);
  assert.match(grantRoot({}, sessionA, "/tmp/ws").error, /sandboxPolicy/);

  const throwing = fakeServices({ throws: new Error("absolute path required") });
  const result = grantRoot(throwing, sessionA, "relative/path");
  assert.equal(result.ok, false);
  assert.match(result.error, /absolute path/);
  assert.deepEqual(listGrants(sessionA), [], "失败的授予不应留下账本记录");
});

test("会话间隔离：A 的授予不影响 B", () => {
  const services = fakeServices();
  grantRoot(services, sessionB, "/tmp/b-only");
  assert.equal(hasGrant(sessionA, "/tmp/b-only"), false);
  assert.equal(hasGrant(sessionB, "/tmp/b-only"), true);
});

test("empty path 拒绝", () => {
  const services = fakeServices();
  assert.equal(grantRoot(services, sessionA, "  ").ok, false);
});

test("diffGrants：待授予 / 已授予 / 额外（手授予）分段", () => {
  const registry = {
    workspaces: [
      { id: "eco", name: "生态", roots: [{ path: "/tmp/one", mode: "rw" }, { path: "/tmp/ro", mode: "ro" }] },
      { id: "dev", name: "开发", roots: [{ path: "/tmp/two", mode: "rw" }] },
    ],
  };
  const diff = diffGrants(registry, [
    { path: "/tmp/one", source: "registry" },
    { path: "/tmp/manual", source: "probe" },
  ]);
  assert.deepEqual(diff.toGrant.map((x) => x.path), ["/tmp/two"]);
  assert.deepEqual(diff.already.map((x) => x.path), ["/tmp/one"]);
  assert.deepEqual(diff.extra.map((x) => x.path), ["/tmp/manual"]);
});

test("revoke 未授予的目录给出错误而非静默成功", () => {
  assert.equal(revokeRoot(sessionA, "/tmp/never").ok, false);
  assert.equal(revokeRoot(null, "/tmp/never").ok, false);
});
