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

test("主插件 apply：注册 ws_status 工具 + 3 条只读路由 + agent/created 监听（闸门关）", () => {
  const previous = process.env.DSH_WORKSPACES_PROBE;
  delete process.env.DSH_WORKSPACES_PROBE;
  const ctx = fakeCtx();
  const dispose = applyMain(ctx);
  assert.deepEqual(ctx.registered.tools.map((t) => t.name), ["ws_status"]);
  assert.deepEqual(ctx.registered.routes.map((r) => r.path), [
    "/api/dsh-workspaces/status",
    "/api/dsh-workspaces/registry",
    "/api/dsh-workspaces/path",
  ]);
  assert.ok(ctx.registered.routes.every((r) => r.requestBody === "buffered"), "路由必须声明 requestBody");
  assert.deepEqual(ctx.registered.routes.map((r) => r.methods), [["GET", "HEAD"], ["GET", "HEAD"], ["GET", "HEAD"]]);
  assert.deepEqual(ctx.registered.events.map((e) => e.event), ["agent/created"]);
  assert.equal(ctx.registered.tools.some((t) => t.name === "ws_probe"), false, "闸门关时探针不装配");
  assert.equal(typeof dispose, "function");
  if (previous !== undefined) process.env.DSH_WORKSPACES_PROBE = previous;
});

test("主插件 apply：闸门开时同一入口内装配 ws_probe（单入口方案）", () => {
  const previous = process.env.DSH_WORKSPACES_PROBE;
  process.env.DSH_WORKSPACES_PROBE = "1";
  const ctx = fakeCtx();
  const dispose = applyMain(ctx);
  assert.deepEqual(ctx.registered.tools.map((t) => t.name), ["ws_status", "ws_probe"]);
  assert.equal(typeof dispose, "function");
  if (previous === undefined) delete process.env.DSH_WORKSPACES_PROBE;
  else process.env.DSH_WORKSPACES_PROBE = previous;
});

test("主插件 ws_status：注册表缺失时仍返回结构化结果，不抛错", async () => {
  const ctx = fakeCtx();
  applyMain(ctx);
  const tool = ctx.registered.tools[0];
  const value = await tool.execute({}, {});
  assert.equal(typeof value.ok, "boolean");
  assert.ok(Array.isArray(value.workspaces));
  assert.ok(Array.isArray(value.grants));
  const blocks = tool.output.render({}, value);
  assert.match(blocks[0].text, /dsh-workspaces 状态/);
});

test("renderStatus：有工作区/有授予/有错误三种行都渲染", () => {
  const blocks = renderStatus({
    ok: false,
    registryPath: "/tmp/ws.yaml",
    registryExists: true,
    workspaces: [{ id: "p", name: "项目 P", roots: [{ path: "/a", mode: "rw" }, { path: "/b", mode: "ro" }] }],
    grants: [{ path: "/a" }],
    diff: { toGrant: [], already: [{ path: "/a" }], extra: [] },
    errors: ["根路径必须是绝对路径"],
  });
  const text = blocks[0].text;
  assert.match(text, /项目 P/);
  assert.match(text, /RW \/a/);
  assert.match(text, /RO \/b/);
  assert.match(text, /已授予: 1 个/);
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
  assert.match(value.error, /sandboxPolicy/);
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
