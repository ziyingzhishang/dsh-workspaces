import test from "node:test";
import assert from "node:assert/strict";
import { apply as applyMain, renderStatus } from "../index.js";
import { apply as applyProbe, probeEnabled, safeGet, collectServices } from "../probe/index.js";
import { runProbe, inspectServices } from "../lib/probe.js";

/** Cordis 式 ctx 替身：未 inject 的服务名读取即抛错（复刻 "cannot get property X without inject"）。 */
function fakeCtx({ services = {}, declared = new Set() } = {}) {
  const registered = { tools: [], routes: [], events: [] };
  const ctx = {
    on(event, handler) {
      registered.events.push({ event, handler });
      return () => {};
    },
    tools: {
      register(def) {
        registered.tools.push(def);
        return () => {};
      },
    },
    connection: {
      fetch: {
        register(def) {
          registered.routes.push(def);
          return () => {};
        },
      },
    },
    registered,
  };
  for (const [key, value] of Object.entries(services)) {
    Object.defineProperty(ctx, key, {
      get() {
        if (!declared.has(key)) throw new Error(`cannot get property "${key}" without inject`);
        return value;
      },
      configurable: true,
    });
  }
  return ctx;
}

test("主插件 apply：注册 ws_status 工具 + 11 条路由 + agent/created 监听（闸门关）", () => {
  const previous = process.env.DSH_WORKSPACES_PROBE;
  const previousGate = process.env.DSH_WORKSPACES_GATE;
  // 闸门文件在开发机上可能真实存在（~/.dsh/workspaces/probe.on）→ 显式指向不存在的路径，
  // 让「闸门关」用例不依赖开发机状态。
  process.env.DSH_WORKSPACES_PROBE = "0";
  process.env.DSH_WORKSPACES_GATE = "/nonexistent/dsh-workspaces-probe.on";
  const ctx = fakeCtx();
  const dispose = applyMain(ctx);
  assert.deepEqual(ctx.registered.tools.map((t) => t.name), ["ws_workspace", "ws_status"]);
  assert.deepEqual(ctx.registered.routes.map((r) => r.path), [
    "/api/dsh-workspaces/status",
    "/api/dsh-workspaces/registry",
    "/api/dsh-workspaces/path",
    "/api/dsh-workspaces/grant",
    "/api/dsh-workspaces/add",
    "/api/dsh-workspaces/revoke",
    "/api/dsh-workspaces/setmode",
    "/api/dsh-workspaces/remove",
    "/api/dsh-workspaces/revoke-grant",
    "/api/dsh-workspaces/inherit",
  ]);
  assert.ok(ctx.registered.routes.every((r) => r.requestBody === "buffered"), "路由必须声明 requestBody");
  assert.deepEqual(ctx.registered.routes.map((r) => r.methods), [
    ["GET", "HEAD"], ["GET", "HEAD"], ["GET", "HEAD"], ["POST"], ["POST"], ["POST"], ["POST"], ["POST"], ["POST"], ["POST"],
  ]);
  assert.deepEqual(ctx.registered.events.map((e) => e.event), ["agent/created", "tools/pre-execute"]);
  assert.equal(ctx.registered.tools.some((t) => t.name === "ws_probe"), false, "闸门关时探针不装配");
  assert.equal(typeof dispose, "function");
  if (previous !== undefined) process.env.DSH_WORKSPACES_PROBE = previous;
  else delete process.env.DSH_WORKSPACES_PROBE;
  if (previousGate !== undefined) process.env.DSH_WORKSPACES_GATE = previousGate;
  else delete process.env.DSH_WORKSPACES_GATE;
});

test("主插件 apply：闸门开时同一入口内装配 ws_probe（单入口方案）", () => {
  const previous = process.env.DSH_WORKSPACES_PROBE;
  process.env.DSH_WORKSPACES_PROBE = "1";
  const ctx = fakeCtx();
  const dispose = applyMain(ctx);
  assert.deepEqual(ctx.registered.tools.map((t) => t.name), ["ws_workspace", "ws_status", "ws_probe"]);
  assert.equal(typeof dispose, "function");
  if (previous === undefined) delete process.env.DSH_WORKSPACES_PROBE;
  else process.env.DSH_WORKSPACES_PROBE = previous;
});

test("主插件 ws_status 别名：注册表缺失时仍返回结构化结果，不抛错", async () => {
  const ctx = fakeCtx();
  applyMain(ctx);
  const tool = ctx.registered.tools.find((t) => t.name === "ws_status");
  const value = await tool.execute({}, {});
  assert.equal(typeof value.ok, "boolean");
  assert.ok(Array.isArray(value.workspaces));
  assert.ok(Array.isArray(value.grants));
  assert.ok(value.active !== undefined, "必须带 active 块（抽屉数据源）");
  const blocks = tool.output.render({}, value);
  assert.match(blocks[0].text, /dsh-workspaces v0\.8\.0/);
});

test("主插件 ws_workspace：action=grant 在有 sandboxPolicy 时逐个授予 rw 根", async () => {
  const previous = process.env.DSH_WORKSPACES_REGISTRY;
  const os = await import("node:os");
  const path = await import("node:path");
  const fs = await import("node:fs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-"));
  const rootA = path.join(dir, "a");
  fs.mkdirSync(rootA);
  const registryFile = path.join(dir, "ws.yaml");
  fs.writeFileSync(
    registryFile,
    `version: 1\nworkspaces:\n  - id: demo\n    name: 演示\n    roots:\n      - path: ${rootA}\n        mode: rw\n`,
  );
  process.env.DSH_WORKSPACES_REGISTRY = registryFile;
  process.env.DSH_WORKSPACES_MANUAL = path.join(dir, "manual.yaml");

  const calls = [];
  const session = { header: { id: "s-1", cwd: rootA } };
  const ctx = fakeCtx();
  // 用 ctx.get 反射提供 sandboxPolicy（与真机路径一致）
  ctx.get = (key) => (key === "sandboxPolicy" ? { registerWritableRoot: (s, d) => { calls.push({ s, d }); return () => {}; } } : undefined);
  applyMain(ctx);
  const tool = ctx.registered.tools.find((t) => t.name === "ws_workspace");
  const value = await tool.execute({ action: "grant" }, { agent: { session } });
  assert.equal(value.active.workspaceId, "demo");
  assert.equal(value.failed.length, 0, JSON.stringify(value.failed));
  assert.deepEqual(calls.map((c) => c.d), [rootA]);
  assert.equal(calls[0].s, session, "必须传会话对象身份");
  assert.deepEqual(value.active.granted.map((g) => g.path), [rootA]);
  assert.equal(value.active.missing.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
  if (previous === undefined) delete process.env.DSH_WORKSPACES_REGISTRY;
  else process.env.DSH_WORKSPACES_REGISTRY = previous;
});

test("renderStatus：工作区/根/授予/额外/错误多种行都渲染", () => {
  const blocks = renderStatus({
    ok: false,
    registryPath: "/tmp/ws.yaml",
    registryExists: true,
    active: {
      workspaceId: "p",
      workspaceName: "项目 P",
      matchedBy: "prefix",
      cwd: "/a",
      expected: [{ path: "/a", mode: "rw", exists: true }, { path: "/c", mode: "rw", exists: true }],
      readonly: [{ path: "/b", exists: true }],
      granted: [{ path: "/a", at: "2026-12-11T00:00:00Z", source: "auto" }],
      missing: ["/c"],
      extra: [{ path: "/extra", source: "manual" }],
      lost: true,
    },
    errors: ["根路径必须是绝对路径"],
  });
  const text = blocks[0].text;
  assert.match(text, /项目 P/);
  assert.match(text, /✅ RW \/a/);
  assert.match(text, /RO \/b/);
  assert.match(text, /⛔ RW \/c.*待授予/);
  assert.match(text, /额外 \/extra/);
  assert.match(text, /1 根未授予/);
  assert.match(text, /注册表问题/);
});

test("probeEnabled：默认关闭；环境变量开闸/强关；闸门文件可覆盖", () => {
  const previous = process.env.DSH_WORKSPACES_PROBE;
  const previousGate = process.env.DSH_WORKSPACES_GATE;
  delete process.env.DSH_WORKSPACES_PROBE;
  process.env.DSH_WORKSPACES_GATE = "/nonexistent/probe.on";
  assert.equal(probeEnabled(), false, "默认应关闭（零副作用）");
  process.env.DSH_WORKSPACES_PROBE = "1";
  assert.equal(probeEnabled(), true);
  process.env.DSH_WORKSPACES_PROBE = "0";
  assert.equal(probeEnabled(), false, "=0 强关，不被真机闸门文件干扰");
  if (previous === undefined) delete process.env.DSH_WORKSPACES_PROBE;
  else process.env.DSH_WORKSPACES_PROBE = previous;
  if (previousGate === undefined) delete process.env.DSH_WORKSPACES_GATE;
  else process.env.DSH_WORKSPACES_GATE = previousGate;
});

test("探针 apply：未开闸时不注册任何工具/监听", () => {
  const previous = process.env.DSH_WORKSPACES_PROBE;
  const previousGate = process.env.DSH_WORKSPACES_GATE;
  delete process.env.DSH_WORKSPACES_PROBE;
  process.env.DSH_WORKSPACES_GATE = "/nonexistent/probe.on";
  const ctx = fakeCtx();
  const dispose = applyProbe(ctx);
  assert.equal(ctx.registered.tools.length, 0);
  assert.equal(ctx.registered.events.length, 0);
  assert.equal(typeof dispose, "function");
  if (previous !== undefined) process.env.DSH_WORKSPACES_PROBE = previous;
});

test("探针 apply：开闸后注册 ws_probe；未 inject 的服务读取抛错时降级为缺失而不是崩插件", async () => {
  const previous = process.env.DSH_WORKSPACES_PROBE;
  process.env.DSH_WORKSPACES_PROBE = "1";
  const ctx = fakeCtx({ services: { sandboxPolicy: { registerWritableRoot() {} } } }); // 故意不声明 inject
  applyProbe(ctx);
  assert.deepEqual(ctx.registered.tools.map((t) => t.name), ["ws_probe"]);
  const tool = ctx.registered.tools[0];
  const value = await tool.execute({ action: "inspect" }, {});
  assert.equal(value.ok, true, "读取服务抛错不应让 inspect 失败");
  assert.equal(value.data.services.sandboxPolicy.present, false, "safeGet 把抛错降级为缺失，inspect 才看得到真相");
  assert.equal(value.data.services.sessions.present, false);
  assert.equal(safeGet(ctx, "sandboxPolicy"), undefined, "safeGet 不抛错");
  assert.deepEqual(Object.keys(collectServices(ctx)).sort(), ["agents", "sandboxPolicy", "sessions", "tools"]);

  // 已声明 inject（真实宿主场景）：同一份 ctx 加声明后可正常读到
  const declaredCtx = fakeCtx({ services: { sandboxPolicy: { registerWritableRoot() {} } }, declared: new Set(["sandboxPolicy"]) });
  assert.equal(safeGet(declaredCtx, "sandboxPolicy").registerWritableRoot instanceof Function, true);
  if (previous === undefined) delete process.env.DSH_WORKSPACES_PROBE;
  else process.env.DSH_WORKSPACES_PROBE = previous;
});

test("沙箱服务缺失时 grant 报明确错误，而不是抛异常", () => {
  const services = collectServices(fakeCtx()); // 全 undefined
  const value = runProbe("grant", { path: "/tmp" }, { services, exec: { session: { header: { id: "s1" } } } });
  assert.equal(value.ok, false);
  // v0.8.0：宿主侧错误改为「码 + 原始 detail」，探针把码顶到 error 位。
  assert.equal(value.code ?? value.data?.code ?? value.error, "no-policy");
});

test("inspectServices：只报告存在的服务，方法名来自原型链", () => {
  class Policy {
    registerWritableRoot() {}
    overrideOf() {}
  }
  const shape = inspectServices({ sandboxPolicy: new Policy() });
  assert.equal(shape.sandboxPolicy.present, true);
  assert.ok(shape.sandboxPolicy.methods.includes("registerWritableRoot"));
  assert.ok(shape.sandboxPolicy.methods.includes("overrideOf"));
  assert.equal(shape.tools.present, false);
});

// ── v0.6 越界闸门装配 ────────────────────────────────────────────────
/** 造一个只含「边界 + 审批」两服务的主插件上下文，直接拿到 tools/pre-execute 的 handler。 */
function gateCtx({ roots, mode = "workspace-write", decide = "allowed-once", approvalImpl, withApproval = true }) {
  const calls = { approval: [], granted: [] };
  const policy = {
    resolve: () => ({ mode, workspaceRoot: roots[0] ?? null, additionalWritableRoots: roots.slice(1) }),
    registerWritableRoot: (session, dir) => {
      calls.granted.push({ session, dir });
      return () => {};
    },
  };
  const approval = {
    request: async (request) => {
      calls.approval.push(request);
      return approvalImpl === undefined ? decide : approvalImpl(request);
    },
  };
  const services = withApproval ? { sandboxPolicy: policy, approval } : { sandboxPolicy: policy };
  const declared = new Set(Object.keys(services));
  const ctx = fakeCtx({ services, declared });
  applyMain(ctx);
  const handler = ctx.registered.events.find((e) => e.event === "tools/pre-execute").handler;
  const run = async (exec) => {
    let nextCalled = 0;
    const value = await handler({ signal: new AbortController().signal, ...exec }, () => {
      nextCalled += 1;
      return { kind: "next" };
    });
    return { value, nextCalled };
  };
  return { calls, run };
}

test("闸门：边界内写入直接放行，不弹审批", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-gate-"));
  try {
    const { calls, run } = gateCtx({ roots: [dir] });
    const session = { header: { id: "s", cwd: dir } };
    const { value, nextCalled } = await run({ name: "write", arguments: { file_path: path.join(dir, "a.txt") }, agent: { session }, callId: "c1" });
    assert.deepEqual(value, { kind: "next" });
    assert.equal(nextCalled, 1);
    assert.equal(calls.approval.length, 0, "边界内不该打扰用户");
    assert.equal(calls.granted.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("闸门：边界外写入 → 弹原生审批 → 批准后授予最小目录并放行", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const inside = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-in-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-out-"));
  try {
    const { calls, run } = gateCtx({ roots: [inside] });
    const session = { header: { id: "s", cwd: inside } };
    const target = path.join(outside, "b.txt");
    const { value, nextCalled } = await run({ name: "write", arguments: { file_path: target }, agent: { session }, callId: "c2" });
    assert.deepEqual(value, { kind: "next" }, "批准后要交回宿主执行");
    assert.equal(nextCalled, 1);
    assert.equal(calls.approval.length, 1);
    const request = calls.approval[0];
    assert.equal(request.toolName, "write");
    assert.equal(request.callId, "c2");
    assert.match(request.reason, /b\.txt/);
    assert.deepEqual(calls.granted.map((g) => g.dir), [outside], "授予目标所在目录");
    assert.equal(calls.granted[0].session, session);
  } finally {
    fs.rmSync(inside, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("闸门：用户拒绝 → deny 且不授予、不执行", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const inside = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-in-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-out-"));
  try {
    const { calls, run } = gateCtx({ roots: [inside], decide: "rejected" });
    const session = { header: { id: "s", cwd: inside } };
    const { value, nextCalled } = await run({ name: "edit", arguments: { file_path: path.join(outside, "c.txt") }, agent: { session }, callId: "c3" });
    assert.equal(value.kind, "deny");
    assert.match(value.reason, /c\.txt/);
    assert.match(value.reason, /ws_workspace/);
    assert.equal(nextCalled, 0);
    assert.equal(calls.granted.length, 0);
  } finally {
    fs.rmSync(inside, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("闸门：审批服务抛错（如无 answerer）→ 按拒绝处理，不冒泡", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const inside = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-in-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-out-"));
  try {
    const { calls, run } = gateCtx({
      roots: [inside],
      approvalImpl: async () => {
        throw new Error("no answerer");
      },
    });
    const session = { header: { id: "s", cwd: inside } };
    const { value, nextCalled } = await run({ name: "write", arguments: { file_path: path.join(outside, "d.txt") }, agent: { session } });
    assert.equal(value.kind, "deny");
    assert.equal(nextCalled, 0);
    assert.equal(calls.granted.length, 0);
  } finally {
    fs.rmSync(inside, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("闸门：无 approval 服务 → 交回宿主策略（不静默放行）", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const inside = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-in-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-out-"));
  try {
    const { calls, run } = gateCtx({ roots: [inside], withApproval: false });
    const session = { header: { id: "s", cwd: inside } };
    const { value, nextCalled } = await run({ name: "write", arguments: { file_path: path.join(outside, "e.txt") }, agent: { session } });
    assert.deepEqual(value, { kind: "next" });
    assert.equal(nextCalled, 1);
    assert.equal(calls.granted.length, 0);
  } finally {
    fs.rmSync(inside, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("闸门：read-only 边界与非写工具、非写操作一律不打扰", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-gate-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-out-"));
  try {
    // read-only 边界：授予也写不进 → 不弹窗
    const ro = gateCtx({ roots: [dir], mode: "read-only" });
    const session = { header: { id: "s", cwd: dir } };
    assert.equal((await ro.run({ name: "write", arguments: { file_path: path.join(outside, "f.txt") }, agent: { session } })).nextCalled, 1);
    assert.equal(ro.calls.approval.length, 0);

    // 非写工具
    const gate = gateCtx({ roots: [dir] });
    assert.equal((await gate.run({ name: "read", arguments: { file_path: path.join(outside, "g.txt") }, agent: { session } })).nextCalled, 1);
    assert.equal(gate.calls.approval.length, 0);

    // 写工具但没解析出目标
    assert.equal((await gate.run({ name: "write", arguments: {}, agent: { session } })).nextCalled, 1);
    assert.equal(gate.calls.approval.length, 0);

    // 无会话身份
    assert.equal((await gate.run({ name: "write", arguments: { file_path: path.join(outside, "h.txt") } })).nextCalled, 1);
    assert.equal(gate.calls.approval.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("闸门：不可授予的系统目录越界 → 直接 deny，不弹审批", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-gate-"));
  try {
    const { calls, run } = gateCtx({ roots: [dir] });
    const session = { header: { id: "s", cwd: dir } };
    const { value, nextCalled } = await run({ name: "write", arguments: { file_path: "/usr/local/evil.sh" }, agent: { session } });
    assert.equal(value.kind, "deny");
    assert.match(value.reason, /无法自动放行/);
    assert.equal(nextCalled, 0);
    assert.equal(calls.approval.length, 0, "系统目录不该让用户做选择");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("闸门：apply_patch 多目标中只要有越界就弹审批，批准后放行", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const inside = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-in-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-out-"));
  try {
    const { calls, run } = gateCtx({ roots: [inside] });
    const session = { header: { id: "s", cwd: inside } };
    const input = ["*** Begin Patch", "*** Update File: ok.txt", `*** Add File: ${path.join(outside, "new.txt")}`, "*** End Patch"].join("\n");
    const { value, nextCalled } = await run({ name: "apply_patch", arguments: { input }, agent: { session } });
    assert.deepEqual(value, { kind: "next" });
    assert.equal(nextCalled, 1);
    assert.equal(calls.approval.length, 1);
    assert.match(calls.approval[0].reason, /new\.txt/);
    assert.deepEqual(calls.granted.map((g) => g.dir), [outside]);
  } finally {
    fs.rmSync(inside, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("v0.6 知情注入：注册 WORKSPACES_BOUNDARY(order 118)，文本含 RW/RO/待授予三态", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsws-prompt-"));
  const previousRegistry = process.env.DSH_WORKSPACES_REGISTRY;
  const previousManual = process.env.DSH_WORKSPACES_MANUAL;
  try {
    const rw = path.join(dir, "rw");
    const ro = path.join(dir, "ro");
    const pending = path.join(dir, "pending");
    for (const p of [rw, ro, pending]) fs.mkdirSync(p);
    const registryFile = path.join(dir, "ws.yaml");
    fs.writeFileSync(
      registryFile,
      `version: 1\nworkspaces:\n  - id: demo\n    name: 演示\n    roots:\n      - path: ${rw}\n        mode: rw\n      - path: ${ro}\n        mode: ro\n      - path: ${pending}\n        mode: rw\n`,
    );
    process.env.DSH_WORKSPACES_REGISTRY = registryFile;
    process.env.DSH_WORKSPACES_MANUAL = path.join(dir, "manual.yaml");

    const contexts = [];
    const ctx = fakeCtx();
    ctx.on = (event, handler) => {
      ctx.registered.events.push({ event, handler });
      return () => {};
    };
    ctx.systemPrompt = { context: (def) => { contexts.push(def); return () => {}; } };
    Object.defineProperty(ctx, "systemPrompt", { value: ctx.systemPrompt, configurable: true });
    // 让 bound 指向 demo 工作区的会话：走 agent/created 监听
    const session = { header: { id: "s-1", cwd: rw } };
    applyMain(ctx);
    const created = ctx.registered.events.find((e) => e.event === "agent/created").handler;
    created({ agent: { session }, source: "test" });

    const boundary = contexts.find((c) => c.name === "WORKSPACES_BOUNDARY");
    assert.ok(boundary, "必须注册运行期上下文");
    assert.equal(boundary.order, 118);
    const text = boundary.text({});
    assert.match(text, new RegExp(`RW ${rw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(text, /RO /);
    assert.match(text, /rw, not yet granted/);
    assert.match(text, /ws_workspace\(action=status\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    if (previousRegistry === undefined) delete process.env.DSH_WORKSPACES_REGISTRY;
    else process.env.DSH_WORKSPACES_REGISTRY = previousRegistry;
    if (previousManual === undefined) delete process.env.DSH_WORKSPACES_MANUAL;
    else process.env.DSH_WORKSPACES_MANUAL = previousManual;
  }
});
