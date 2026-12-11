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
  return { base, wsRoot, extra, registryFile, record, post };
}

test("/add：合法目录 → 真实授予 + 出现在 active.extra，且可被 /revoke 撤销", async () => {
  const { extra, record, post, registryFile } = fixture();
  await withEnv(
    { DSH_WORKSPACES_REGISTRY: registryFile, DSH_WORKSPACES_PROBE: "0", DSH_WORKSPACES_GATE: "/nonexistent/x.on" },
    async () => {
      const added = await post("add", { path: extra });
      assert.equal(added.status, 200, JSON.stringify(added.body));
      assert.equal(added.body.ok, true);
      assert.equal(added.body.path, extra);
      assert.ok(record.includes(extra), "必须真的调用 sandboxPolicy.registerWritableRoot，不能只记账");
      assert.ok(
        (added.body.active.extra ?? []).some((item) => item.path === extra),
        "active.extra 应包含新根",
      );

      const dup = await post("add", { path: extra });
      assert.equal(dup.status, 200);
      assert.equal(dup.body.ok, true, "重复添加幂等成功");

      const revoked = await post("revoke", { path: extra });
      assert.equal(revoked.body.ok, true);
      assert.equal((revoked.body.active.extra ?? []).length, 0, "撤销后 extra 清空");
    },
  );
});

test("/add：非法路径一律 400 且不产生授予", async () => {
  const { base, record, post, registryFile } = fixture();
  await withEnv(
    { DSH_WORKSPACES_REGISTRY: registryFile, DSH_WORKSPACES_PROBE: "0", DSH_WORKSPACES_GATE: "/nonexistent/x.on" },
    async () => {
      const before = record.length;
      const cases = [
        ["relative/dir", /绝对路径/],
        [join(base, "nope"), /不存在/],
        ["/usr", /系统目录/],
        ["", /请输入/],
      ];
      for (const [input, pattern] of cases) {
        const res = await post("add", { path: input });
        assert.equal(res.status, 400, `${input} 应被拒绝`);
        assert.match(res.body.error ?? "", pattern, `${input} 的拒绝原因`);
      }
      assert.equal(record.length, before, "被拒绝的路径不得调用 registerWritableRoot");
    },
  );
});
