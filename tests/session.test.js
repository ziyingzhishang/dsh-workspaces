// v0.5 会话级解析：GUI 传 sessionId，host 换回「同一个 Session 对象」再读状态/扇出。
// 背景：抽屉挂在 conversation.session.header.utilities 上，宿主只给 id 字符串；
// 授权账本按 Session 对象身份入账，若一律用绑定会话，切到别的会话会读到别人的工作区。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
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
  // 宿主 sessions 服务：只服务「非 live」会话（live 会话由 agents.list 命中）。
  const archived = new Map();
  Object.defineProperty(ctx, "sessions", {
    get: () => ({ get: (id) => archived.get(id) }),
    configurable: true,
  });
  // 宿主 sessionQuery 服务（v0.5.2 冷解析）：按持久化语料返回 SessionRecord[]。
  const persisted = [];
  Object.defineProperty(ctx, "sessionQuery", {
    get: () => ({ listSessions: async () => persisted.map((item) => ({ header: { id: item.id, cwd: item.cwd }, live: false, persisted: true })) }),
    configurable: true,
  });
  return { ctx, archived, persisted };
}

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "dsws-session-"));
  const wsA = join(base, "a");
  const wsB = join(base, "b");
  mkdirSync(wsA);
  mkdirSync(wsB);
  const registryFile = join(base, "workspaces.yaml");
  writeFileSync(
    registryFile,
    `version: 1\nworkspaces:\n  - id: a\n    name: A 工作区\n    roots:\n      - path: ${JSON.stringify(wsA)}\n        mode: rw\n  - id: b\n    name: B 工作区\n    roots:\n      - path: ${JSON.stringify(wsB)}\n        mode: rw\n`,
  );
  const settingsFile = join(base, "settings.yaml");
  writeFileSync(settingsFile, "version: 1\nsubagentInherit: true\nworkspaces: []\n");
  const manualFile = join(base, "manual-roots.yaml");
  const record = [];
  const agents = [
    { session: { header: { id: "A", cwd: wsA, origin: "user" } } },
    { session: { header: { id: "B", cwd: wsB, origin: "user" } } },
  ];
  const { ctx, archived, persisted } = fakeCtx(agents, record);
  return { base, wsA, wsB, registryFile, settingsFile, manualFile, record, ctx, agents, archived, persisted };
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

const ENV = (fixture) => ({
  DSH_WORKSPACES_REGISTRY: fixture.registryFile,
  DSH_WORKSPACES_MANUAL: fixture.manualFile,
  DSH_WORKSPACES_SETTINGS: fixture.settingsFile,
  DSH_WORKSPACES_PROBE: "0",
  DSH_WORKSPACES_GATE: "/nonexistent/x.on",
});

test("/status?session=B：按 sessionId 解析，不读绑定会话（A）的工作区", async () => {
  const f = fixture();
  await withEnv(ENV(f), async () => {
    apply(f.ctx);
    const onCreated = f.ctx.registered.events.find((e) => e.event === "agent/created").handler;
    onCreated({ agent: { session: f.agents[0].session }, source: "root" }); // 绑定 A
    const route = (path) => f.ctx.registered.routes.find((r) => r.path === `/api/dsh-workspaces/${path}`);
    const get = async (session) => {
      const url = `http://127.0.0.1/api/dsh-workspaces/status${session ? `?session=${session}` : ""}`;
      return (await route("status").fetch({ url })).json();
    };

    const boundView = await get();
    assert.equal(boundView.active.workspaceId, "a", "无 session 参数 → 绑定会话 A");
    assert.equal(boundView.active.workspaceName, "A 工作区");

    const bView = await get("B");
    assert.equal(bView.active.workspaceId, "b", "带 session=B → 解析到 B 的工作区");
    assert.equal(bView.active.workspaceName, "B 工作区");
    assert.equal(bView.active.cwd, f.wsB);

    const missingView = await get("nope");
    // v0.5.2 起不再回落到绑定会话：未知 id 标 pending，宁可不显示也不显示别人的工作区。
    assert.equal(missingView.pending, true, "未知 id → pending（不 500、不空转）");
    assert.equal(missingView.session, null);
    assert.equal(missingView.active.workspaceId, null);

    // 兼容老测试：fetch() 无参也必须不抛。
    const bare = await (await route("status").fetch()).json();
    assert.equal(bare.active.workspaceId, "a");
  });
});

test("/grant body.sessionId=B：扇出目标是 B 所在工作区，而不是绑定会话 A", async () => {
  const f = fixture();
  await withEnv(ENV(f), async () => {
    apply(f.ctx);
    const onCreated = f.ctx.registered.events.find((e) => e.event === "agent/created").handler;
    onCreated({ agent: { session: f.agents[0].session }, source: "root" });
    const route = (path) => f.ctx.registered.routes.find((r) => r.path === `/api/dsh-workspaces/${path}`);
    const post = async (path, body) => {
      const res = await route(path).fetch({ url: "http://127.0.0.1/x", json: async () => body });
      return { status: res.status, body: await res.json() };
    };

    // 装配期 replay 已给两个 live 会话补授各自工作区；这里验证的是「扇出目标」而非首次授予。
    const res = await post("grant", { sessionId: "B" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.granted, [{ path: f.wsB, sessions: 1 }]);
    assert.ok(
      f.record.some((item) => item.id === "B" && item.dir === f.wsB),
      "B 收到自己工作区的主根",
    );
    assert.equal(
      f.record.filter((item) => item.id === "A" && item.dir === f.wsB).length,
      0,
      "A 不能被授 B 工作区的根",
    );
    assert.equal(res.body.active.workspaceId, "b", "回执 active 也是 B 的视图");

    // 缺 sessionId → 仍是绑定会话 A（旧客户端兼容）。
    const legacy = await post("grant", {});
    assert.equal(legacy.status, 200);
    assert.equal(legacy.body.active.workspaceId, "a");
    assert.deepEqual(legacy.body.granted, [{ path: f.wsA, sessions: 1 }]);
  });
});

test("非 live 会话：sessionId 能经宿主 sessions 服务换回对象（历史会话也看得到状态）", async () => {
  const f = fixture();
  await withEnv(ENV(f), async () => {
    apply(f.ctx);
    const onCreated = f.ctx.registered.events.find((e) => e.event === "agent/created").handler;
    onCreated({ agent: { session: f.agents[0].session }, source: "root" });
    // 一个不在 live 列表里的会话（模拟切到历史会话页看标题栏）。
    f.archived.set("old", { header: { id: "old", cwd: f.wsB, origin: "user" } });
    const route = (path) => f.ctx.registered.routes.find((r) => r.path === `/api/dsh-workspaces/${path}`);
    const res = await route("status").fetch({ url: "http://127.0.0.1/api/dsh-workspaces/status?session=old" });
    const body = await res.json();
    assert.equal(body.active.workspaceId, "b");
    assert.equal(body.active.cwd, f.wsB);
  });
});

test("多键解析：GUI 给的 sessionId 是 agent id（≠ header.id）时也能换回同一会话", async () => {
  const f = fixture();
  // 真机形态：agents.list() 给的是 agent 对象，agent.id 才是 GUI 会话键，session.header.id 是内部 id。
  f.agents.push({ id: "agent-key-1", session: { header: { id: "S-internal-1", cwd: f.wsA, origin: "user" } } });
  await withEnv(ENV(f), async () => {
    apply(f.ctx);
    const onCreated = f.ctx.registered.events.find((e) => e.event === "agent/created").handler;
    onCreated({ agent: { session: f.agents[0].session }, source: "root" });
    const route = (path) => f.ctx.registered.routes.find((r) => r.path === `/api/dsh-workspaces/${path}`);
    const get = async (session) =>
      (await route("status").fetch({ url: `http://127.0.0.1/api/dsh-workspaces/status?session=${session}` })).json();

    const byAgentId = await get("agent-key-1");
    assert.equal(byAgentId.active.workspaceId, "a", "agent.id → 同一会话");
    assert.equal(byAgentId.session.id, "S-internal-1", "快照里回的是内部 header.id");

    const byInternalId = await get("S-internal-1");
    assert.equal(byInternalId.active.workspaceId, "a", "内部 id 仍然可用（向后兼容）");

    const byPrefixed = await get(encodeURIComponent("session:agent-key-1"));
    assert.equal(byPrefixed.active.workspaceId, "a", "带类型前缀的键归一后也能命中");
  });
});

// ── v0.5.2 竞态修复 ─────────────────────────────────────────────────────────
// 真机证据：切会话瞬间目标会话还没进 agents.list（26ms 后才 agent/created），
// 旧逻辑此时回落到「绑定会话」→ 读到另一个工作区的根，胶囊滞留。

test("切会话竞态：目标会话还没 live 时按持久化语料冷解析，不回落到绑定会话", async () => {
  const f = fixture();
  await withEnv(ENV(f), async () => {
    apply(f.ctx);
    const onCreated = f.ctx.registered.events.find((e) => e.event === "agent/created").handler;
    // 绑定会话是 A（工作区 a）。
    onCreated({ agent: { session: f.agents[0].session }, source: "root" });
    // 目标会话 C 在 B 工作区，还没 live，但已经落盘（sessionQuery 能读到）。
    f.persisted.push({ id: "C", cwd: f.wsB });
    const route = (path) => f.ctx.registered.routes.find((r) => r.path === `/api/dsh-workspaces/${path}`);
    const body = await (await route("status").fetch({ url: "http://127.0.0.1/api/dsh-workspaces/status?session=C" })).json();

    assert.equal(body.active.workspaceId, "b", "冷解析按目标会话的 cwd 判定工作区（不是绑定的 A）");
    assert.equal(body.active.cwd, f.wsB);
    assert.equal(body.session.id, "C");
    assert.equal(body.session.cold, true, "标 cold：客户端据此短退避重试到 live");
    assert.equal(body.pending, false);
    assert.deepEqual(body.active.missing, [f.wsB], "冷会话还没有授权账本 → 提示待授予");
    assert.equal(
      f.record.filter((item) => item.id === "A" && item.dir === f.wsB).length,
      0,
      "不得把 B 的根授给绑定会话 A",
    );
  });
});

test("未知会话：带 session 参数却解析不到 → pending，不回落绑定会话（不显示别人的工作区）", async () => {
  const f = fixture();
  await withEnv(ENV(f), async () => {
    apply(f.ctx);
    const onCreated = f.ctx.registered.events.find((e) => e.event === "agent/created").handler;
    onCreated({ agent: { session: f.agents[0].session }, source: "root" });
    const route = (path) => f.ctx.registered.routes.find((r) => r.path === `/api/dsh-workspaces/${path}`);
    const body = await (await route("status").fetch({ url: "http://127.0.0.1/api/dsh-workspaces/status?session=brand-new" })).json();

    assert.equal(body.pending, true);
    assert.equal(body.session, null, "不回落到绑定会话 A");
    assert.equal(body.active.workspaceId, null, "未知会话不谎报工作区");
  });
});
