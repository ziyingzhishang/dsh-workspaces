// v0.7 原生工作区真相：ctx.workspaceRegistry.list() 决定「工作区全集」，YAML 退为补充。
//
// 背景（真机复现）：DSH 原生注册表里有 4 个工作区（default-workspace / AI 统一 /
// Agent 上下文管理 / DSH 排版），插件自己的 workspaces.yaml 只声明了 1 个。其余 3 个的会话
// 打开胶囊显示「1 根 · 会话边界」——主根不可撤销、新增目录没有移除按钮、子代理继承整块不渲染。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listNativeWorkspaces, canonicalPath } from "../lib/native.js";
import { mergeWorkspaceUniverse } from "../lib/roots.js";
import { buildActive, resolveActiveWorkspace } from "../lib/active.js";
import { sessionsOfWorkspace } from "../lib/scope.js";
import { apply, renderStatus } from "../index.js";

/* ---------------- [1] listNativeWorkspaces：读 + 归一 + 防御 ---------------- */

test("[1] listNativeWorkspaces：服务缺失/缺 list/抛错/异步 都降级为空列表并给原因", () => {
  const missing = listNativeWorkspaces(undefined);
  assert.equal(missing.available, false);
  assert.match(missing.error, /workspaceRegistry/);
  assert.deepEqual(missing.workspaces, []);

  const noList = listNativeWorkspaces({});
  assert.equal(noList.available, false);
  assert.match(noList.error, /list\(\)/);

  const boom = listNativeWorkspaces({ list: () => { throw new Error("boom"); } });
  assert.equal(boom.available, false);
  assert.match(boom.error, /boom/);

  // 宿主哪天把 list() 改异步：渲染路径不能 await → 明确判不可用，而不是拿到 Promise 当数组
  const asyncList = listNativeWorkspaces({ list: async () => [] });
  assert.equal(asyncList.available, false);
  assert.match(asyncList.error, /Promise/);
});

test("[1] listNativeWorkspaces：归一 uuid/path/title/sessionIds，脏条目丢弃", () => {
  const result = listNativeWorkspaces({
    list: () => [
      { id: "3e61", path: "/tmp/dsws-native/a", title: "A 项目", sessionIds: ["s1", "", 42, "s2"] },
      { id: "cd55", path: "/tmp/dsws-native/b", title: "  ", sessionIds: null },
      { id: "", path: "/tmp/dsws-native/c" },
      { id: "dup", path: "/tmp/dsws-native/a" },
    ],
  });
  assert.equal(result.available, true);
  assert.equal(result.error, null);
  assert.equal(result.workspaces.length, 2);
  assert.deepEqual(result.workspaces[0], { nativeId: "3e61", path: "/tmp/dsws-native/a", name: "A 项目", sessionIds: ["s1", "s2"] });
  assert.equal(result.workspaces[1].name, "b", "title 为空 → 回退目录名");
});

/* ---------------- [2] mergeWorkspaceUniverse：原生 ∪ YAML ∪ 覆盖层 ---------------- */

test("[2] mergeWorkspaceUniverse：同 path 的 YAML 与原生合并成一个工作区（沿用 YAML id）", () => {
  const native = [
    { nativeId: "u-ai", path: "/w/ai", name: "AI 统一", sessionIds: ["s1"] },
    { nativeId: "u-dw", path: "/w/dw", name: "default-workspace", sessionIds: ["s2", "s3"] },
  ];
  const yaml = [
    { id: "ai-unified", name: "AI 统一（YAML 名）", roots: [{ path: "/w/ai", mode: "rw" }, { path: "/w/notes", mode: "ro" }] },
    { id: "manual-only", name: "手写工作区", roots: [{ path: "/w/old", mode: "rw" }] },
  ];
  const manual = new Map([["u-dw", [{ path: "/w/added", mode: "rw" }]]]);
  const list = mergeWorkspaceUniverse({ native, yaml, manual });

  assert.equal(list.length, 3, "两个原生 + 一个仅 YAML 声明");

  const ai = list.find((item) => item.id === "ai-unified");
  assert.ok(ai, "同 path 命中的 YAML id 必须沿用（settings / manual-roots 按它落盘）");
  assert.equal(ai.nativeId, "u-ai");
  assert.equal(ai.origin, "native+yaml");
  assert.equal(ai.name, "AI 统一", "展示名以原生 title 为准（侧边栏就是它）");
  assert.deepEqual(ai.roots.map((root) => [root.path, root.mode]), [["/w/ai", "rw"], ["/w/notes", "ro"]]);
  assert.deepEqual(ai.declaredRoots.map((root) => root.path), ["/w/ai", "/w/notes"], "declaredRoots 不叠覆盖层");

  const dw = list.find((item) => item.id === "u-dw");
  assert.equal(dw.origin, "native");
  assert.deepEqual(dw.roots.map((root) => [root.path, root.source, root.mode]), [["/w/dw", "registry", "rw"], ["/w/added", "manual", "rw"]]);

  const onlyYaml = list.find((item) => item.id === "manual-only");
  assert.equal(onlyYaml.origin, "yaml");
  assert.equal(onlyYaml.nativeId, null);
  assert.equal(onlyYaml.roots[0].source, "registry", "无原生实体时行为保持 v0.6 不变");
});

test("[2] mergeWorkspaceUniverse：YAML 重复声明同一主根只取第一条；无原生时全部来自 YAML", () => {
  const yaml = [
    { id: "a", name: "A", roots: [{ path: "/w/x", mode: "rw" }] },
    { id: "b", name: "B", roots: [{ path: "/w/x", mode: "rw" }] },
  ];
  const list = mergeWorkspaceUniverse({ native: [], yaml });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "a");
});

/* ---------------- [3] 归属：sessionIds 优先，cwd 兜底 ---------------- */

const universe = mergeWorkspaceUniverse({
  native: [
    { nativeId: "u-dw", path: "/w/dw", name: "default-workspace", sessionIds: ["s-dw"] },
    { nativeId: "u-ai", path: "/w/ai", name: "AI 统一", sessionIds: ["s-ai"] },
  ],
});

test("[3] resolveActiveWorkspace：会话 id 命中优先于 cwd（原生 attachSession 语义）", () => {
  // 真机场景：default-workspace 的会话，cwd 就是 /w/dw，但归属仍由 sessionIds 说了算
  const bySession = resolveActiveWorkspace(universe, "/w/dw", "s-dw");
  assert.equal(bySession.matchedBy, "session");
  assert.equal(bySession.workspace.id, "u-dw");
  assert.equal(bySession.matchedRoot, "/w/dw");

  // 会话 id 不属于任何工作区时，退回主根精确匹配（新会话尚未 attach 的窗口）
  const byPrimary = resolveActiveWorkspace(universe, "/w/ai", "s-new");
  assert.equal(byPrimary.matchedBy, "primary");
  assert.equal(byPrimary.workspace.id, "u-ai");

  const none = resolveActiveWorkspace(universe, "/tmp/elsewhere", "s-x");
  assert.equal(none.workspace, null);
  assert.equal(none.matchedBy, "none");
});

test("[3] buildActive：原生工作区的会话不再是 unregistered（真机缺陷回归）", () => {
  const workspace = universe.find((item) => item.id === "u-dw");
  const active = buildActive({
    workspaces: universe,
    session: { header: { id: "s-dw", cwd: "/w/dw" } },
    granted: [{ path: "/w/dw" }],
    checkExists: false,
  });
  assert.equal(active.workspaceId, "u-dw");
  assert.equal(active.workspaceName, "default-workspace");
  assert.equal(active.matchedBy, "session");
  assert.equal(active.nativeId, "u-dw");
  assert.equal(active.origin, "native");
  assert.equal(active.unregistered, false, "v0.7 前这里是 true → 胶囊退化成「会话边界」");
  assert.equal(active.roots.length, 1);
  assert.equal(active.roots[0].source, "registry", "工作区声明的根 → 走注册表语义（不可移除）");
  assert.equal(active.missing.length, 0);
});

test("[3] sessionsOfWorkspace：sessionIds 与 cwd 取并集，不误并其它工作区的会话", () => {
  // s-dw 的 cwd 已漂到别处（attachSession 后 cwd 变更是允许的），仍属于本工作区
  // s-new 尚未 attach，但 cwd === 主根 → 兜底纳入
  const agents = [
    { session: { header: { id: "s-dw", cwd: "/w/elsewhere" } } },
    { session: { header: { id: "s-new", cwd: "/w/dw" } } },
    { session: { header: { id: "s-ai", cwd: "/w/ai" } } },
    { session: { header: { id: "s-out", cwd: "/tmp/other" } } },
  ];
  const views = sessionsOfWorkspace(universe, agents, "u-dw");
  assert.deepEqual(views.map((view) => view.id), ["s-dw", "s-new"]);
});

/* ---------------- [4] 端到端：宿主挂 workspaceRegistry 时，状态/自动授予都走原生 ---------------- */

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

test("[4] 端到端：YAML 只声明 ai，原生的 default-workspace 会话也能自动授予 + 状态显示来源", async () => {
  const base = mkdtempSync(join(tmpdir(), "dsws-native-"));
  const dirAi = join(base, "ai");
  const dirDw = join(base, "dw");
  mkdirSync(dirAi);
  mkdirSync(dirDw);
  const registryFile = join(base, "workspaces.yaml");
  writeFileSync(
    registryFile,
    `version: 1\nworkspaces:\n  - id: ai-unified\n    name: AI 统一\n    roots:\n      - path: ${JSON.stringify(dirAi)}\n        mode: rw\n`,
  );
  const manualFile = join(base, "manual-roots.yaml");
  const settingsFile = join(base, "settings.yaml");
  writeFileSync(settingsFile, "version: 1\nsubagentInherit: true\nworkspaces: []\n");

  const record = [];
  const sessionDw = { header: { id: "session-dw", cwd: dirDw, origin: "user" } };
  const nativeRegistry = {
    list: () => [
      { id: "u-ai", path: dirAi, title: "AI 统一", sessionIds: ["session-ai"] },
      { id: "u-dw", path: dirDw, title: "default-workspace", sessionIds: ["session-dw"] },
    ],
  };
  const ctx = {
    agents: { list: () => [{ session: sessionDw }] },
    on: () => () => {},
    tools: { register: () => () => {} },
    connection: { fetch: { register: () => () => {} } },
    workspaceRegistry: nativeRegistry,
    sandboxPolicy: { registerWritableRoot: (session, dir) => (record.push({ id: session?.header?.id ?? "", dir }), () => {}) },
  };

  await withEnv(
    { DSH_WORKSPACES_REGISTRY: registryFile, DSH_WORKSPACES_MANUAL: manualFile, DSH_WORKSPACES_SETTINGS: settingsFile, DSH_WORKSPACES_PROBE: "0", DSH_WORKSPACES_GATE: "/nonexistent/x.on" },
    async () => {
      const tool = { def: null };
      // 只认 ws_workspace（别名 ws_status 也走同一个注册口，别被它覆盖）
      ctx.tools = { register: (def) => (def.name === "ws_workspace" ? (tool.def = def) : null, () => {}) };
      await apply(ctx, {});

      const status = await tool.def.execute({ action: "status" }, { agent: { session: sessionDw } });
      assert.equal(status.active.workspaceId, "u-dw");
      assert.equal(status.active.workspaceName, "default-workspace");
      assert.equal(status.active.matchedBy, "session");
      assert.equal(status.active.unregistered, false);
      assert.equal(status.native.available, true);
      assert.equal(status.native.count, 2);
      assert.equal(status.universe.length, 2);
      assert.ok(status.universe.some((item) => item.id === "ai-unified" && item.origin === "native+yaml"));
      const text = renderStatus(status).map((block) => block.text).join("\n");
      assert.match(text, /dsh-workspaces v0\.7\.0/);
      assert.match(text, /工作区来源: 原生 WorkspaceRegistry 2 个/);

      // 自动授予：v0.7 前这个会话 workspaceId=null → autoGrant 直接返回、一根都不授
      const granted = await tool.def.execute({ action: "grant" }, { agent: { session: sessionDw } });
      assert.ok(Array.isArray(granted.granted), `keys=${Object.keys(granted)} granted=${JSON.stringify(granted.granted)} failed=${JSON.stringify(granted.failed)}`);
      assert.equal(granted.granted.length, 1);
      assert.equal(granted.granted[0].path, canonicalPath(dirDw));
      assert.ok(record.some((item) => item.dir === canonicalPath(dirDw)), "必须真的 registerWritableRoot");
    },
  );
});

test("[5] 真实 cordis 宿主形态：ctx.workspaceRegistry 直接读会抛，只能走 ctx.reflect.get 才能拿到服务", async () => {
  // 这条是 v0.7 的生死线：DSH 里未 inject 的服务，`ctx.workspaceRegistry` 直接访问会抛
  // "cannot get property X without inject"；正解是 dsh-relay 同款的 ctx.reflect.get(name, false)。
  const base = mkdtempSync(join(tmpdir(), "dsws-reflect-"));
  const dirDw = join(base, "dw");
  mkdirSync(dirDw);
  const registryFile = join(base, "workspaces.yaml");
  writeFileSync(registryFile, "version: 1\nworkspaces: []\n");
  const manualFile = join(base, "manual-roots.yaml");
  const settingsFile = join(base, "settings.yaml");
  writeFileSync(settingsFile, "version: 1\nsubagentInherit: true\nworkspaces: []\n");

  const sessionDw = { header: { id: "session-r", cwd: dirDw, origin: "user" } };
  const nativeRegistry = { list: () => [{ id: "u-r", path: dirDw, title: "reflect-only", sessionIds: ["session-r"] }] };
  const baseCtx = {
    agents: { list: () => [{ session: sessionDw }] },
    on: () => () => {},
    tools: { register: () => () => {} },
    connection: { fetch: { register: () => () => {} } },
    reflect: { get: (name) => (name === "workspaceRegistry" ? nativeRegistry : undefined) },
  };
  const ctx = new Proxy(baseCtx, {
    get(target, prop, receiver) {
      if (prop === "workspaceRegistry" || prop === "sandboxPolicy") {
        throw new Error(`cannot get property "${String(prop)}" without inject`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  await withEnv(
    { DSH_WORKSPACES_REGISTRY: registryFile, DSH_WORKSPACES_MANUAL: manualFile, DSH_WORKSPACES_SETTINGS: settingsFile, DSH_WORKSPACES_PROBE: "0", DSH_WORKSPACES_GATE: "/nonexistent/x.on" },
    async () => {
      const tool = { def: null };
      ctx.tools = { register: (def) => (def.name === "ws_workspace" ? (tool.def = def) : null, () => {}) };
      await apply(ctx, {});
      const status = await tool.def.execute({ action: "status" }, { agent: { session: sessionDw } });
      assert.equal(status.native.available, true, `native.error=${status.native.error}`);
      assert.equal(status.active.workspaceId, "u-r");
      assert.equal(status.active.matchedBy, "session");
      assert.equal(status.active.unregistered, false);
    },
  );
});

test("[4] 原生不可用（宿主没挂）时退回 YAML 行为，状态里明确写原因", async () => {
  const base = mkdtempSync(join(tmpdir(), "dsws-native-off-"));
  const registryFile = join(base, "workspaces.yaml");
  writeFileSync(registryFile, "version: 1\nworkspaces: []\n");
  const ctx = {
    agents: { list: () => [] },
    on: () => () => {},
    tools: { register: () => () => {} },
    connection: { fetch: { register: () => () => {} } },
    sandboxPolicy: { registerWritableRoot: () => () => {} },
  };
  await withEnv(
    { DSH_WORKSPACES_REGISTRY: registryFile, DSH_WORKSPACES_MANUAL: join(base, "m.yaml"), DSH_WORKSPACES_PROBE: "0", DSH_WORKSPACES_GATE: "/nonexistent/x.on" },
    async () => {
      const tool = { def: null };
      ctx.tools = { register: (def) => (def.name === "ws_workspace" ? (tool.def = def) : null, () => {}) };
      await apply(ctx, {});
      const status = await tool.def.execute({ action: "status" }, {});
      assert.equal(status.native.available, false);
      assert.match(renderStatus(status).map((block) => block.text).join("\n"), /仅 YAML（原生不可用：宿主未提供 workspaceRegistry/);
    },
  );
});

test("canonicalPath：合法路径规范化，不存在路径退回 normpath 不抛错", () => {
  assert.equal(canonicalPath("/tmp/dsws-native/a/"), "/tmp/dsws-native/a");
  assert.equal(canonicalPath(""), "");
  assert.equal(canonicalPath("/nonexistent/dsws/../x"), "/nonexistent/x");
});
