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

test("denyReason：拒绝根目录、家目录本身、家目录上级、系统目录", () => {
  const home = "/Users/x";
  assert.match(denyReason("/", home), /根目录/);
  assert.match(denyReason(home, home), /家目录/);
  assert.match(denyReason("/Users", home), /上级/);
  assert.match(denyReason("/System/Library", home), /系统目录/);
  assert.match(denyReason("/usr/local/lib", home), /系统目录/);
  assert.equal(denyReason("/tmp/ok", home), null);
  assert.equal(denyReason("/Users/x/项目", home), null);
});

test("guardAddPath：拒绝相对路径 / 空值 / 不存在 / 文件 / 符号链接", () => {
  const base = mkdtempSync(join(tmpdir(), "dsws-safety-"));
  const dir = join(base, "proj");
  mkdirSync(dir);
  const file = join(base, "file.txt");
  writeFileSync(file, "x");
  const link = join(base, "link");
  symlinkSync(dir, link);

  assert.equal(guardAddPath("", "/Users/x").ok, false);
  assert.match(guardAddPath("relative/dir", "/Users/x").error, /绝对路径/);
  assert.match(guardAddPath(join(base, "nope"), "/Users/x").error, /不存在/);
  assert.match(guardAddPath(file, "/Users/x").error, /不是目录/);
  assert.match(guardAddPath(link, "/Users/x").error, /符号链接/);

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
  assert.match(guardAddPath("~", fakeHome).error, /家目录/);
  // 真机的 homedir 不应被本用例写入
  assert.ok(homedir().length > 0);
});
