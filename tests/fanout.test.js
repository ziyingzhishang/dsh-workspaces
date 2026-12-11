// v0.4 工作区级扇出端到端：一次操作覆盖同工作区全部 live 会话；子代理继承开关。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../index.js";

function fakeCtx(agents, record) {
  const registered = { tools: [], routes: [], events: [] };
  const ctx = {
    agents: { list: () => agents },
    on(event, handler) {
      registered.events.push({ event, handler });
      return () => {};
    },
    tools: { register: (def) => (registered.tools.push(def), () => {}) },
    connection: { fetch: { register: (def) => (registered.routes.push(def), () => {}) } },
    registered,
  };
  const sandboxPolicy = {
    registerWritableRoot(session, dir) {
      record.push({ id: session?.header?.id ?? "", dir });
      return () => {};
    },
  };
  Object.defineProperty(ctx, "sandboxPolicy", { get: () => sandboxPolicy, configurable: true });
  return ctx;
}

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "dsws-fanout-"));
  const wsRoot = join(base, "ws");
  const other = join(base, "other");
  mkdirSync(wsRoot);
  mkdirSync(other);
  const registryFile = join(base, "workspaces.yaml");
  writeFileSync(registryFile, `version: 1\nworkspaces:\n  - id: t\n    name: 测试工作区\n    roots:\n      - path: ${JSON.stringify(wsRoot)}\n        mode: rw\n`);
  const settingsFile = join(base, "settings.yaml");
  // 子代理默认不继承：使扇出行为在测试里可观测（B 初始没有授权）。
  writeFileSync(settingsFile, "version: 1\nsubagentInherit: false\nworkspaces: []\n");
  const manualFile = join(base, "manual-roots.yaml");
  const record = [];
  const agents = [
    { session: { header: { id: "A", cwd: wsRoot, origin: "user" } } },
    { session: { header: { id: "B", cwd: wsRoot, origin: "subagent" } } },
    { session: { header: { id: "C", cwd: other, origin: "user" } } },
  ];
  const ctx = fakeCtx(agents, record);
  return { base, wsRoot, registryFile, settingsFile, manualFile, record, ctx, agents };
}

function withEnv(changes, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(changes)) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

test("/grant 扇出：同区所有 live 会话都收到该根（含被关闭继承的子代理）", async () => {
  const { base, wsRoot, registryFile, settingsFile, manualFile, record, ctx, agents } = fixture();
  await withEnv(
    { DSH_WORKSPACES_REGISTRY: registryFile, DSH_WORKSPACES_MANUAL: manualFile, DSH_WORKSPACES_SETTINGS: settingsFile, DSH_WORKSPACES_PROBE: "0", DSH_WORKSPACES_GATE: "/nonexistent/x.on" },
    async () => {
      apply(ctx);
      // 装配时补授：A（root）拿到；B（子代理 + 继承关）跳过；C 不属于本工作区。
      assert.deepEqual(record.map((item) => item.id), ["A"]);
      // 绑定当前会话（agent/created 的 root 分支）。
      ctx.registered.events.find((e) => e.event === "agent/created").handler({ agent: { session: agents[0].session }, source: "root" });
      const route = (path) => ctx.registered.routes.find((r) => r.path === `/api/dsh-workspaces/${path}`);
      const post = async (path, body) => {
        const res = await route(path).fetch({ json: async () => body });
        return { status: res.status, body: await res.json() };
      };

      const granted = await post("grant", {});
      assert.equal(granted.status, 200, JSON.stringify(granted.body));
      assert.equal(granted.body.ok, true);
      assert.equal(granted.body.scope.sessions, 2, "同区 live 会话 = A + B");
      assert.deepEqual(granted.body.granted, [{ path: wsRoot, sessions: 2 }]);
      // B 在扇出中拿到授权（此前被继承开关跳过，说明扇出不是只授当前会话）。
      assert.ok(record.some((item) => item.id === "B" && item.dir === wsRoot));
      assert.equal(record.some((item) => item.id === "C"), false, "别的会话不能被误授");

      const status = await (await route("status").fetch()).json();
      assert.equal(status.active.scope.sessions, 2);
      assert.equal(status.active.scope.subagentInherit, false);
      assert.equal(status.active.roots.find((r) => r.path === wsRoot).appliedTo, 2, "面板显示该根被 2 个会话持有");
      assert.equal(status.settings.subagentInherit, false);
      assert.equal(status.settings.path, settingsFile);
    },
  );
});

test("/inherit 开关：写 settings.yaml，新会话按开关自动继承（扇出只授当前会话）", async () => {
  const { registryFile, settingsFile, manualFile, record, ctx, agents, wsRoot } = fixture();
  await withEnv(
    { DSH_WORKSPACES_REGISTRY: registryFile, DSH_WORKSPACES_MANUAL: manualFile, DSH_WORKSPACES_SETTINGS: settingsFile, DSH_WORKSPACES_PROBE: "0", DSH_WORKSPACES_GATE: "/nonexistent/x.on" },
    async () => {
      apply(ctx);
      const onCreated = ctx.registered.events.find((e) => e.event === "agent/created").handler;
      onCreated({ agent: { session: agents[0].session }, source: "root" });
      const route = (path) => ctx.registered.routes.find((r) => r.path === `/api/dsh-workspaces/${path}`);
      const post = async (path, body) => {
        const res = await route(path).fetch({ json: async () => body });
        return { status: res.status, body: await res.json() };
      };

      const bad = await post("inherit", {});
      assert.equal(bad.status, 400, "缺 enabled 必须 400");

      const off = await post("inherit", { enabled: true });
      assert.equal(off.status, 200, JSON.stringify(off.body));
      assert.equal(off.body.ok, true);
      assert.equal(off.body.subagentInherit, true);
      assert.match(readFileSync(settingsFile, "utf8"), /subagentInherit: true/);

      record.length = 0;
      const sub = { header: { id: "S1", cwd: wsRoot, origin: "subagent" } };
      onCreated({ agent: { session: sub }, source: "subagent" });
      assert.deepEqual(record.map((item) => item.id), ["S1"], "继承开后新的子代理会话自动补授");

      const on2 = await post("inherit", { enabled: false });
      assert.equal(on2.body.subagentInherit, false);
      record.length = 0;
      const sub2 = { header: { id: "S2", cwd: wsRoot, origin: "subagent" } };
      onCreated({ agent: { session: sub2 }, source: "subagent" });
      assert.deepEqual(record, [], "继承关后新子代理会话不再自动授权");
      // root 会话不受该开关影响。
      record.length = 0;
      onCreated({ agent: { session: { header: { id: "R2", cwd: wsRoot, origin: "user" } } }, source: "root" });
      assert.deepEqual(record.map((item) => item.id), ["R2"]);
    },
  );
});
