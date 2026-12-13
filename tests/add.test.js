// /add 路由端到端：主动批准一个任意目录（会话级授权、不写注册表），并验证可撤销。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../index.js";

/** Cordis 式 ctx 替身：记录工具/路由/事件 + 捕获 registerWritableRoot 调用。 */
function fakeCtx(record) {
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
  const sandboxPolicy = {
    registerWritableRoot(_session, dir) {
      record.push(dir);
      return () => {};
    },
  };
  Object.defineProperty(ctx, "sandboxPolicy", { get: () => sandboxPolicy, configurable: true });
  return ctx;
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

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "dsws-add-"));
  const wsRoot = join(base, "ws");
  const extra = join(base, "extra");
  mkdirSync(wsRoot);
  mkdirSync(extra);
  const registryFile = join(base, "workspaces.yaml");
  writeFileSync(
    registryFile,
    `version: 1\nworkspaces:\n  - id: t\n    name: 测试工作区\n    roots:\n      - path: ${JSON.stringify(wsRoot)}\n        mode: rw\n`,
  );
  const manualFile = join(base, "manual-roots.yaml");
  const record = [];
  const ctx = fakeCtx(record);
  apply(ctx);
  const session = { header: { id: "s1", cwd: wsRoot, origin: "user" } };
  ctx.registered.events.find((e) => e.event === "agent/created").handler({ agent: { session }, source: "root" });
  const route = (path) => ctx.registered.routes.find((r) => r.path === `/api/dsh-workspaces/${path}`);
  const post = async (path, body) => {
    const res = await route(path).fetch({ json: async () => body });
    return { status: res.status, body: await res.json() };
  };
  return { base, wsRoot, extra, registryFile, manualFile, record, post };
}

test("/add：合法目录 → 真实授予 + 进覆盖层（active.roots 新增行），R 保留行、remove 才删除", async () => {
  const { extra, record, post, registryFile, manualFile } = fixture();
  await withEnv(
    { DSH_WORKSPACES_REGISTRY: registryFile, DSH_WORKSPACES_MANUAL: manualFile, DSH_WORKSPACES_PROBE: "0", DSH_WORKSPACES_GATE: "/nonexistent/x.on" },
    async () => {
      const added = await post("add", { path: extra });
      assert.equal(added.status, 200, JSON.stringify(added.body));
      assert.equal(added.body.ok, true);
      assert.equal(added.body.path, extra);
      assert.ok(record.includes(extra), "必须真的调用 sandboxPolicy.registerWritableRoot，不能只记账");
      const addedRow = (added.body.active.roots ?? []).find((item) => item.path === extra);
      assert.ok(addedRow !== undefined, "active.roots 应包含新根");
      assert.equal(addedRow.mode, "rw");
      assert.equal(addedRow.source, "manual", "新增根来源应为 manual（覆盖层）");

      const dup = await post("add", { path: extra });
      assert.equal(dup.status, 200);
      assert.equal(dup.body.ok, true, "重复添加幂等成功");

      // v0.3：R 只切 mode，行不消失（持久化到覆盖层）。
      const revoked = await post("revoke", { path: extra });
      assert.equal(revoked.body.ok, true);
      const roRow = (revoked.body.active.roots ?? []).find((item) => item.path === extra);
      assert.ok(roRow !== undefined, "切只读后行必须保留");
      assert.equal(roRow.mode, "ro");

      // 只有 remove 才真正删除根行。
      const removed = await post("remove", { path: extra });
      assert.equal(removed.body.ok, true);
      assert.equal((removed.body.active.roots ?? []).some((item) => item.path === extra), false, "remove 后根行消失");
    },
  );
});

test("/add：非法路径一律 400（错误码化）且不产生授予", async () => {
  const { base, record, post, registryFile, manualFile } = fixture();
  await withEnv(
    { DSH_WORKSPACES_REGISTRY: registryFile, DSH_WORKSPACES_MANUAL: manualFile, DSH_WORKSPACES_PROBE: "0", DSH_WORKSPACES_GATE: "/nonexistent/x.on" },
    async () => {
      const before = record.length;
      // v0.8.0：宿主侧只回错误码（error 里是原始 detail，多为 null），用户文案由客户端本地化。
      const cases = [
        ["relative/dir", "not-absolute"],
        [join(base, "nope"), "missing-dir"],
        ["/usr", "deny-system"],
        ["", "empty-path"],
      ];
      for (const [input, code] of cases) {
        const res = await post("add", { path: input });
        assert.equal(res.status, 400, `${input} 应被拒绝`);
        assert.equal(res.body.code, code, `${input} 的错误码`);
        assert.equal(res.body.ok, false);
      }
      assert.equal(record.length, before, "被拒绝的路径不得调用 registerWritableRoot");
    },
  );
});
