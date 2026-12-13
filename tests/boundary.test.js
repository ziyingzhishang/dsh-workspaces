// v0.6.1 真实边界：审批得来的额外根要「出行 + 可收回」，未登记工作区的会话要按会话边界显示。
//
// 两个真机缺陷的回归：
//   ① 新批准的目录只让胶囊数字 +1，抽屉里没有行（active.roots 只含注册表根，extra 没人渲染）；
//   ② 切到未在 workspaces.yaml 登记的工作区的会话，胶囊仍是「工作区 · 未打开」。
// 契约见 docs/P1-CONTRACT.md §1/§4（v0.6.1 增补）。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../index.js";
import { buildActive } from "../lib/active.js";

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
      return () => {
        const index = record.findIndex((item) => item.id === (session?.header?.id ?? "") && item.dir === dir);
        if (index >= 0) record.splice(index, 1);
      };
    },
    /** 模拟宿主裁决：workspaceRoot = 会话 cwd，additional = 本会话已登记的额外根。 */
    resolve({ session }) {
      const id = session?.header?.id ?? "";
      const cwd = session?.header?.cwd;
      const extra = [...new Set(record.filter((item) => item.id === id).map((item) => item.dir))].filter((dir) => dir !== cwd);
      return { mode: "workspace-write", workspaceRoot: cwd, ...(extra.length > 0 ? { additionalWritableRoots: extra } : {}), sessionId: id };
    },
  };
  Object.defineProperty(ctx, "sandboxPolicy", { get: () => sandboxPolicy, configurable: true });
  return { ctx, registered };
}

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "dsws-boundary-"));
  const wsA = join(base, "a");
  const extra = join(base, "extra"); // 审批得来的额外根（不在注册表）
  const wsC = join(base, "c"); // 未登记工作区
  for (const dir of [wsA, extra, wsC]) mkdirSync(dir);
  const registryFile = join(base, "workspaces.yaml");
  writeFileSync(
    registryFile,
    `version: 1\nworkspaces:\n  - id: a\n    name: A 工作区\n    roots:\n      - path: ${JSON.stringify(wsA)}\n        mode: rw\n`,
  );
  const settingsFile = join(base, "settings.yaml");
  writeFileSync(settingsFile, "version: 1\nsubagentInherit: true\nworkspaces: []\n");
  const manualFile = join(base, "manual-roots.yaml");
  const record = [];
  const agents = [
    { session: { header: { id: "A", cwd: wsA, origin: "user" } } },
    { session: { header: { id: "C", cwd: wsC, origin: "user" } } },
  ];
  const { ctx, registered } = fakeCtx(agents, record);
  return { base, wsA, extra, wsC, registryFile, settingsFile, manualFile, record, ctx, agents, registered };
}

function withEnv(f, fn) {
  const env = {
    DSH_WORKSPACES_REGISTRY: f.registryFile,
    DSH_WORKSPACES_MANUAL: f.manualFile,
    DSH_WORKSPACES_SETTINGS: f.settingsFile,
    DSH_WORKSPACES_PROBE: "0",
    DSH_WORKSPACES_GATE: "/nonexistent/x.on",
  };
  const previous = {};
  for (const [key, value] of Object.entries(env)) {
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

const route = (f, path) => f.registered.routes.find((r) => r.path === `/api/dsh-workspaces/${path}`);
const status = async (f, session = "") => {
  const url = `http://127.0.0.1/api/dsh-workspaces/status${session ? `?session=${session}` : ""}`;
  return (await route(f, "status").fetch({ url })).json();
};
const post = async (f, path, body) => {
  const res = await route(f, path).fetch({ url: "http://127.0.0.1/x", json: async () => body });
  return { status: res.status, body: await res.json() };
};

test("buildActive：liveRoots 里的审批根/会话 cwd 变成行，且有来源与可收回标记", () => {
  const active = buildActive({
    workspaces: [],
    session: { header: { id: "S", cwd: "/tmp/proj" } },
    granted: [{ path: "/tmp/granted", source: "approval", at: "2026-12-11T00:00:00.000Z" }],
    checkExists: false,
    liveRoots: ["/tmp/proj", "/tmp/granted"],
    boundaryMode: "workspace-write",
  });

  assert.equal(active.workspaceId, null);
  assert.equal(active.unregistered, true, "cwd 未登记 → unregistered 标记");
  assert.equal(active.workspaceName, "proj", "未登记时名称取 cwd 末段（不再显示「工作区」）");
  assert.equal(active.boundaryMode, "workspace-write");
  assert.deepEqual(
    active.roots.map((root) => [root.path, root.source, root.revocable]),
    [
      ["/tmp/proj", "session", false],
      ["/tmp/granted", "approval", true],
    ],
    "cwd 是会话主边界（不可收），审批根可收回",
  );
  assert.deepEqual(active.extra, [{ path: "/tmp/granted", source: "approval" }], "旧字段口径不变");
});

test("buildActive：liveRoots 里已在注册表根的路径不重复出行", () => {
  const active = buildActive({
    workspaces: [{ id: "a", name: "A", roots: [{ path: "/tmp/proj", mode: "rw" }] }],
    session: { header: { id: "S", cwd: "/tmp/proj" } },
    granted: [{ path: "/tmp/proj", source: "auto" }],
    checkExists: false,
    liveRoots: ["/tmp/proj"],
  });
  assert.equal(active.roots.length, 1);
  assert.equal(active.roots[0].source, "registry");
  assert.equal(active.unregistered, false);
});

test("缺陷①：越界审批得来的额外根在 /status 里出行，/revoke-grant 能收回", async () => {
  const f = fixture();
  await withEnv(f, async () => {
    apply(f.ctx);
    // 走真实闸门：write 目标在边界外 → 原生审批卡（这里假答 allowed-once）→ 授本会话。
    f.ctx.approval = { request: async () => "allowed-once" };
    const gate = f.registered.events.find((e) => e.event === "tools/pre-execute").handler;
    const decision = await gate(
      { name: "write", arguments: { file_path: join(f.extra, "note.txt") }, agent: { session: f.agents[0].session } },
      async () => "allow",
    );
    assert.equal(decision, "allow", "批准后交回宿主放行");
    assert.equal(f.record.filter((item) => item.dir === f.extra).length, 1, "审批后授予了额外根");

    const view = await status(f, "A");
    const row = view.active.roots.find((root) => root.path === f.extra);
    assert.ok(row !== undefined, "新批准的目录必须出现在 rows 里，而不只是计数");
    assert.equal(row.revocable, true);
    assert.equal(row.source, "approval", "来源要能区分「审批」与「添加」");

    const revoked = await post(f, "revoke-grant", { sessionId: "A", path: f.extra });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.equal(revoked.body.ok, true);
    assert.equal(
      f.record.filter((item) => item.dir === f.extra).length,
      0,
      "收回后宿主登记必须真的被 dispose",
    );

    const after = await status(f, "A");
    assert.equal(after.active.roots.some((root) => root.path === f.extra), false, "收回后行必须消失");
  });
});

test("缺陷②：未登记工作区的会话按会话边界显示，不再「未打开」", async () => {
  const f = fixture();
  await withEnv(f, async () => {
    apply(f.ctx);
    const view = await status(f, "C");
    assert.equal(view.active.workspaceId, null, "确实没登记成工作区");
    assert.equal(view.active.unregistered, true);
    assert.equal(view.active.workspaceName, "c");
    const row = view.active.roots.find((root) => root.path === f.wsC);
    assert.ok(row !== undefined, "会话 cwd 必须作为行出现（UI 据此显示「N 根 · 会话边界」）");
    assert.equal(row.source, "session");
    assert.equal(row.revocable, false);
    assert.equal(view.active.boundaryMode, "workspace-write", "UI 需要真实模式来判断文案");
  });
});

test("revoke-grant 边界：cwd 主边界与已登记工作区根都被拒绝并给引导", async () => {
  const f = fixture();
  await withEnv(f, async () => {
    apply(f.ctx);
    const cwdTry = await post(f, "revoke-grant", { sessionId: "A", path: f.wsA });
    assert.equal(cwdTry.status, 400);
    assert.equal(cwdTry.body.code, "deny-main-boundary");

    // 已登记工作区的另一个根（同区但非 cwd）：引导走 W/R 或「移除」。
    const registeredTry = await post(f, "revoke-grant", { sessionId: "C", path: f.wsA });
    assert.equal(registeredTry.status, 400);
    assert.equal(registeredTry.body.code, "registered-root");

    const missing = await post(f, "revoke-grant", { sessionId: "C" });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, "missing-path");
  });
});
