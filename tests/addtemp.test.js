// /add-temp 路由端到端（v0.6.2）：未登记工作区的会话也能「添加目录」——只授本会话（source=temporary），
// 不写覆盖层、不持久化；已登记工作区的会话必须被拒并引导用 /add。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../index.js";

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
  // 只实现 registerWritableRoot（不实现 resolve）——模拟老宿主：边界读不到，靠授予台账兜底出行。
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

/** registry 里只有 ws 工作区；loose 目录只当会话 cwd（未登记）。 */
function fixture() {
  const base = mkdtempSync(join(tmpdir(), "dsws-addtemp-"));
  const wsRoot = join(base, "ws");
  const loose = join(base, "loose");
  const extra = join(base, "extra");
  for (const dir of [wsRoot, loose, extra]) mkdirSync(dir);
  const registryFile = join(base, "workspaces.yaml");
  writeFileSync(
    registryFile,
    `version: 1\nworkspaces:\n  - id: t\n    name: 测试工作区\n    roots:\n      - path: ${JSON.stringify(wsRoot)}\n        mode: rw\n`,
  );
  const manualFile = join(base, "manual-roots.yaml");
  const record = [];
  const ctx = fakeCtx(record);
  apply(ctx);
  const boot = (session) => ctx.registered.events.find((e) => e.event === "agent/created").handler({ agent: { session }, source: "root" });
  const route = (path) => ctx.registered.routes.find((r) => r.path === `/api/dsh-workspaces/${path}`);
  const post = async (path, body) => {
    const res = await route(path).fetch({ json: async () => body });
    return { status: res.status, body: await res.json() };
  };
  return { base, wsRoot, loose, extra, registryFile, manualFile, record, boot, post };
}

const ENV = (registryFile, manualFile) => ({
  DSH_WORKSPACES_REGISTRY: registryFile,
  DSH_WORKSPACES_MANUAL: manualFile,
  DSH_WORKSPACES_PROBE: "0",
  DSH_WORKSPACES_GATE: "/nonexistent/x.on",
});

test("/add-temp：未登记会话 → 只授本会话（source=temporary，revocable）+ 真的登记沙箱根", async () => {
  const { loose, extra, record, registryFile, manualFile, boot, post } = fixture();
  boot({ header: { id: "s-loose", cwd: loose, origin: "user" } });
  await withEnv(ENV(registryFile, manualFile), async () => {
    const res = await post("add-temp", { path: extra });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.ok, true);
    assert.equal(res.body.temporary, true);
    assert.ok(record.includes(extra), "必须真的调用 sandboxPolicy.registerWritableRoot");

    const row = (res.body.active.roots ?? []).find((item) => item.path === extra);
    assert.ok(row !== undefined, "active.roots 应包含临时根行（否则用户加了却看不到）");
    assert.equal(row.mode, "rw");
    assert.equal(row.source, "temporary", "来源必须是 temporary，供 UI 显示「临时」tag");
    assert.equal(row.revocable, true, "临时根必须可收回");

    // 不写覆盖层：manual 文件不应被创建/写入。
    const { existsSync } = await import("node:fs");
    assert.equal(existsSync(manualFile), false, "临时授权不得写持久化覆盖层");

    // 重复添加幂等。
    const dup = await post("add-temp", { path: extra });
    assert.equal(dup.status, 200);
    assert.equal(dup.body.ok, true);
  });
});

test("/add-temp：已登记工作区的会话被拒（400）并引导用 /add", async () => {
  const { wsRoot, extra, record, registryFile, manualFile, boot, post } = fixture();
  boot({ header: { id: "s-reg", cwd: wsRoot, origin: "user" } });
  await withEnv(ENV(registryFile, manualFile), async () => {
    const res = await post("add-temp", { path: extra });
    assert.equal(res.status, 400);
    assert.equal(res.body.ok, false);
    assert.match(String(res.body.error), /已登记工作区/);
    assert.equal(record.includes(extra), false, "被拒时不得产生沙箱授予");
  });
});

test("/add-temp：非法路径 / 空路径 → 400 且不产生授予", async () => {
  const { loose, base, record, registryFile, manualFile, boot, post } = fixture();
  boot({ header: { id: "s-loose", cwd: loose, origin: "user" } });
  await withEnv(ENV(registryFile, manualFile), async () => {
    for (const input of ["", join(base, "no-such-dir"), "relative/path", "/"]) {
      const res = await post("add-temp", { path: input });
      assert.equal(res.status, 400, `输入 ${JSON.stringify(input)} 应被拒`);
      assert.equal(res.body.ok, false);
    }
    assert.deepEqual(record, [], "非法输入一律不授予");
  });
});
