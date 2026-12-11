// v0.5.1 诊断日志：默认关闭、开启后一行一条 JSONL、失败不影响功能。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diag, diagEnabled, diagLogPath, diagFlagPath } from "../lib/diag.js";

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

test("诊断默认关闭或可强制关闭：DSH_WORKSPACES_DEBUG=0 时不写日志", async () => {
  const base = mkdtempSync(join(tmpdir(), "dsws-diag-"));
  const flag = join(base, "debug.on");
  const log = join(base, "diag.log");
  writeFileSync(flag, "");
  await withEnv({ DSH_WORKSPACES_DEBUG_FLAG: flag, DSH_WORKSPACES_DIAG_LOG: log, DSH_WORKSPACES_DEBUG: "0" }, () => {
    assert.equal(diagEnabled(), false);
    diag("status", { requested: "x" });
    assert.equal(existsSync(log), false, "强制关闭时不能落盘");
  });
});

test("开关文件存在 → 写 JSONL；事件与字段可判读", async () => {
  const base = mkdtempSync(join(tmpdir(), "dsws-diag-"));
  const flag = join(base, "debug.on");
  const log = join(base, "diag.log");
  writeFileSync(flag, "");
  await withEnv({ DSH_WORKSPACES_DEBUG_FLAG: flag, DSH_WORKSPACES_DIAG_LOG: log, DSH_WORKSPACES_DEBUG: undefined }, () => {
    delete process.env.DSH_WORKSPACES_DEBUG;
    assert.equal(diagLogPath(), log);
    assert.equal(diagFlagPath(), flag);
    diag("status", { url: "/api/dsh-workspaces/status?session=B&cv=0.5.1&prop=1", requested: "B", resolved: "b-internal" });
    const lines = readFileSync(log, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.event, "status");
    assert.equal(entry.requested, "B");
    assert.equal(entry.resolved, "b-internal");
    assert.match(entry.at, /^\d{4}-\d{2}-\d{2}T/);
  });
});

test("日志不可写时静默放弃（诊断不影响功能）", async () => {
  const base = mkdtempSync(join(tmpdir(), "dsws-diag-"));
  const flag = join(base, "debug.on");
  writeFileSync(flag, "");
  await withEnv(
    { DSH_WORKSPACES_DEBUG_FLAG: flag, DSH_WORKSPACES_DIAG_LOG: join(base, "missing-dir", "diag.log"), DSH_WORKSPACES_DEBUG: undefined },
    () => {
      delete process.env.DSH_WORKSPACES_DEBUG;
      assert.doesNotThrow(() => diag("status", {}));
    },
  );
});
