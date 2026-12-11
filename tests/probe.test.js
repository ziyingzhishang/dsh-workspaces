import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveSession, precheckDirectory, inspectServices, runProbe, renderProbe } from "../lib/probe.js";

const rootSession = { header: { id: "root-1", cwd: "/tmp/cwd", origin: "user" } };

test("resolveSession：优先 exec.agent.session，其次 exec.session，最后 bound", () => {
  const viaAgent = resolveSession({ agent: { session: rootSession } }, undefined);
  assert.equal(viaAgent.session, rootSession);
  assert.equal(viaAgent.source, "exec.agent.session");

  const viaExec = resolveSession({ session: rootSession }, undefined);
  assert.equal(viaExec.source, "exec.session");

  const viaBound = resolveSession(undefined, { session: rootSession, origin: "startup" });
  assert.equal(viaBound.session, rootSession);
  assert.match(viaBound.source, /agent\/created/);

  const none = resolveSession(undefined, undefined);
  assert.equal(none.session, null);
  assert.match(none.hint, /agent\/created/);
});

test("precheckDirectory：目录 / 缺失 / 空值三态", () => {
  const dir = mkdtempSync(join(tmpdir(), "dsw-probe-"));
  assert.equal(precheckDirectory(dir).isDirectory, true);
  const missing = precheckDirectory(join(dir, "nope"));
  assert.equal(missing.exists, false);
  assert.match(missing.note, /不存在/);
  assert.equal(precheckDirectory("").isDirectory, false);
});

test("inspectServices：不存在的服务报缺失，存在的给出方法名", () => {
  const ctx = { sandboxPolicy: { registerWritableRoot() {}, overrideOf() {} }, tools: { register() {} } };
  const shape = inspectServices(ctx);
  assert.equal(shape.sandboxPolicy.present, true);
  assert.ok(shape.sandboxPolicy.methods.includes("registerWritableRoot"));
  assert.equal(shape.sessions.present, false);
  assert.ok(shape.serviceKeys.includes("sandboxPolicy"));
});

test("runProbe status：无会话时 ok=false 且说明如何补救", () => {
  const value = runProbe("status", {}, { ctx: {}, exec: undefined, bound: undefined });
  assert.equal(value.ok, false);
  assert.match(value.note, /agent\/created/);
  assert.deepEqual(value.data.grants, []);
});

test("runProbe grant：目录预检失败即拒绝，不触达 sandboxPolicy", () => {
  let called = 0;
  const ctx = { sandboxPolicy: { registerWritableRoot() { called += 1; } } };
  const value = runProbe("grant", { path: "/definitely/not/here-xyz" }, { ctx, exec: { session: rootSession } });
  assert.equal(value.ok, false);
  assert.match(value.error, /预检失败/);
  assert.equal(called, 0);
});

test("runProbe grant → status 全链路（假服务）", () => {
  const dir = mkdtempSync(join(tmpdir(), "dsw-grant-"));
  const ctx = { sandboxPolicy: { registerWritableRoot() { return () => {}; } } };
  const exec = { session: rootSession };
  const granted = runProbe("grant", { path: dir }, { ctx, exec });
  assert.equal(granted.ok, true);
  assert.equal(granted.data.grants.length, 1);

  const status = runProbe("status", {}, { ctx, exec });
  assert.equal(status.ok, true);
  assert.equal(status.data.grants.length, 1);
  assert.equal(status.data.session.id, "root-1");

  const revoked = runProbe("revoke", { path: dir }, { ctx, exec });
  assert.equal(revoked.ok, true);
  assert.equal(runProbe("status", {}, { ctx, exec }).data.grants.length, 0);
});

test("未知 action 报错而非静默", () => {
  assert.equal(runProbe("nope", {}, { ctx: {} }).ok, false);
});

test("renderProbe：成功/失败/服务形状三种形态都能渲染成 ContentBlock[]", () => {
  const ok = renderProbe({ ok: true, action: "status", data: { grants: [], diff: { toGrant: [], already: [], extra: [] }, registry: { path: "/x", exists: false, workspaces: 0, errors: [] } } });
  assert.equal(ok[0].type, "text");
  assert.match(ok[0].text, /✅/);

  const bad = renderProbe({ ok: false, action: "grant", error: "boom" });
  assert.match(bad[0].text, /❌/);
  assert.match(bad[0].text, /boom/);

  const inspect = renderProbe({ ok: true, action: "inspect", data: { services: inspectServices({ tools: { register() {} } }) } });
  assert.match(inspect[0].text, /sandboxPolicy: 缺失/);
});
