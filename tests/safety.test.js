// lib/safety.js 单测：手动添加目录的路径闸门（真 fs，临时目录）。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { denyReason, expandHome, guardAddPath } from "../lib/safety.js";

test("expandHome：~ / ~/x 展开，其余原样，非字符串返回空串", () => {
  assert.equal(expandHome("~/docs", "/Users/x"), "/Users/x/docs");
  assert.equal(expandHome("~", "/Users/x"), "/Users/x");
  assert.equal(expandHome("  /tmp/a  ", "/Users/x"), "/tmp/a");
  assert.equal(expandHome("~other/x", "/Users/x"), "~other/x", "只认裸 ~ 与 ~/，不猜 ~user");
  assert.equal(expandHome(undefined, "/Users/x"), "");
});

test("denyReason：拒绝根目录、家目录本身、家目录上级、系统目录（v0.8.0 返回错误码）", () => {
  const home = "/Users/x";
  assert.equal(denyReason("/", home), "deny-root");
  assert.equal(denyReason(home, home), "deny-home");
  assert.equal(denyReason("/Users", home), "deny-ancestor");
  assert.equal(denyReason("/System/Library", home), "deny-system");
  assert.equal(denyReason("/usr/local/lib", home), "deny-system");
  assert.equal(denyReason("/tmp/ok", home), null);
  assert.equal(denyReason("/Users/x/项目", home), null);
});

test("guardAddPath：拒绝相对路径 / 空值 / 不存在 / 文件 / 符号链接（返回错误码）", () => {
  const base = mkdtempSync(join(tmpdir(), "dsws-safety-"));
  const dir = join(base, "proj");
  mkdirSync(dir);
  const file = join(base, "file.txt");
  writeFileSync(file, "x");
  const link = join(base, "link");
  symlinkSync(dir, link);

  assert.deepEqual(guardAddPath("", "/Users/x"), { ok: false, code: "empty-path", error: null });
  assert.equal(guardAddPath("relative/dir", "/Users/x").code, "not-absolute");
  assert.equal(guardAddPath(join(base, "nope"), "/Users/x").code, "missing-dir");
  assert.equal(guardAddPath(file, "/Users/x").code, "not-dir");
  assert.equal(guardAddPath(link, "/Users/x").code, "symlink");

  const okResult = guardAddPath(dir, "/Users/x");
  assert.deepEqual(okResult, { ok: true, path: dir });
  // 结尾斜杠归一化
  assert.deepEqual(guardAddPath(`${dir}/`, "/Users/x"), { ok: true, path: dir });
});

test("guardAddPath：~ 展开后接受家目录内的真实目录（用 home 参数隔离真机）", () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "dsws-home-"));
  const sub = join(fakeHome, "工作区");
  mkdirSync(sub);
  assert.deepEqual(guardAddPath("~/工作区", fakeHome), { ok: true, path: sub });
  assert.equal(guardAddPath("~", fakeHome).code, "deny-home");
  // 真机的 homedir 不应被本用例写入
  assert.ok(homedir().length > 0);
});
