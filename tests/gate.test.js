// v0.6 越界闸门（lib/gate.js）单测：目标提取、边界判定、最小可授予目录、文案。
// 只测纯函数；「问人 + 授予」在 index.js 里，靠真机验证（见 docs/P1-CONTRACT.md §9）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { targetsOf, boundaryOf, firstOutside, grantCandidate, approvalReason, rejectMessage, WRITE_TOOLS } from "../lib/gate.js";

test("WRITE_TOOLS 只含落盘的 fs 工具", () => {
  assert.deepEqual([...WRITE_TOOLS], ["write", "edit", "apply_patch"]);
  assert.equal(WRITE_TOOLS.includes("read"), false);
  assert.equal(WRITE_TOOLS.includes("bash"), false);
});

test("targetsOf：write/edit 取 file_path，相对路径按 cwd 解析", () => {
  assert.deepEqual(targetsOf("write", { file_path: "/tmp/a.txt" }, "/x"), ["/tmp/a.txt"]);
  assert.deepEqual(targetsOf("edit", { file_path: "notes/b.md" }, "/x"), ["/x/notes/b.md"]);
  assert.deepEqual(targetsOf("write", {}, "/x"), []);
  assert.deepEqual(targetsOf("write", { file_path: "  " }, "/x"), []);
});

test("targetsOf：相对路径无 cwd 时不猜（返回空）", () => {
  assert.deepEqual(targetsOf("write", { file_path: "a.txt" }, ""), []);
});

test("targetsOf：~ 展开到 home", () => {
  const targets = targetsOf("write", { file_path: "~/proj/a.txt" }, "/x");
  assert.equal(targets.length, 1);
  assert.ok(targets[0].endsWith("/proj/a.txt"));
  assert.ok(targets[0].startsWith("/"));
});

test("targetsOf：apply_patch 解析四种操作头并去重", () => {
  const patch = [
    "*** Begin Patch",
    "*** Add File: src/new.ts",
    "*** Update File: docs/readme.md",
    "*** Delete File: /abs/gone.txt",
    "*** Update File: src/old.ts",
    "*** Move to: src/renamed.ts",
    "*** End Patch",
  ].join("\n");
  const targets = targetsOf("apply_patch", { input: patch }, "/repo");
  assert.deepEqual(targets, ["/repo/src/new.ts", "/repo/docs/readme.md", "/abs/gone.txt", "/repo/src/old.ts", "/repo/src/renamed.ts"]);
});

test("targetsOf：apply_patch 空 patch / 非字符串 input 返回空", () => {
  assert.deepEqual(targetsOf("apply_patch", { input: "" }, "/r"), []);
  assert.deepEqual(targetsOf("apply_patch", { input: 42 }, "/r"), []);
});

test("boundaryOf：workspaceRoot + additionalWritableRoots 归一去重", () => {
  const boundary = boundaryOf({ mode: "workspace-write", workspaceRoot: "/a/b/", additionalWritableRoots: ["/c", "/a/b", "", null] });
  assert.equal(boundary.mode, "workspace-write");
  assert.deepEqual(boundary.roots, ["/a/b", "/c"]);
  assert.deepEqual(boundaryOf(undefined), { mode: null, roots: [] });
});

test("firstOutside：全部在内返回 null，否则返回首个越界目标", () => {
  assert.equal(firstOutside(["/a/b/c.txt"], ["/a/b"]), null);
  assert.equal(firstOutside(["/a/b/c.txt", "/z/x.txt"], ["/a/b"]), "/z/x.txt");
  // 前缀相邻不算包含：/a/bc 不在 /a/b 内
  assert.equal(firstOutside(["/a/bc/x"], ["/a/b"]), "/a/bc/x");
});

test("grantCandidate：目标文件不存在 → 授予其父目录", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  try {
    const result = grantCandidate(join(dir, "sub", "new.txt"));
    assert.equal(result.ok, true);
    assert.equal(result.path, dir); // sub/ 不存在，上溯到已存在的 dir
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("grantCandidate：已存在目录 → 授予该目录本身", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  try {
    const inside = join(dir, "proj");
    mkdirSync(inside);
    const result = grantCandidate(join(inside, "a.txt"));
    assert.deepEqual(result, { ok: true, path: inside });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("grantCandidate：目标已存在但是普通文件 → 授予其目录", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  try {
    const file = join(dir, "a.txt");
    writeFileSync(file, "x");
    assert.deepEqual(grantCandidate(file), { ok: true, path: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("grantCandidate：符号链接拒绝（避免批准到别处）", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  try {
    const real = join(dir, "real");
    mkdirSync(real);
    const link = join(dir, "link");
    symlinkSync(real, link);
    const result = grantCandidate(join(link, "a.txt"));
    assert.equal(result.ok, false);
    assert.match(result.error, /符号链接/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("grantCandidate：系统目录/根/家目录走 denyReason 拒绝", () => {
  for (const bad of ["/", "/usr", "/System"]) {
    const result = grantCandidate(bad);
    assert.equal(result.ok, false, `${bad} 应被拒绝`);
    assert.match(result.error, /不允许|系统目录|根目录/);
  }
});

test("grantCandidate：空路径拒绝", () => {
  const result = grantCandidate("");
  assert.equal(result.ok, false);
});

test("grantCandidate：支持注入 fs 探针（不碰真实磁盘）", () => {
  const fake = {
    existsSync: (p) => p === "/opt",
    lstatSync: () => ({ isSymbolicLink: () => false, isDirectory: () => true }),
    statSync: () => ({ isDirectory: () => true }),
  };
  // /opt 在 SYSTEM_DENY 里 → 拒绝但不抛错
  const result = grantCandidate("/opt/x/y", fake);
  assert.equal(result.ok, false);
  assert.match(result.error, /系统目录/);
});

test("approvalReason / rejectMessage 文案带关键事实", () => {
  const reason = approvalReason({ toolName: "write", target: "/out/a.txt", grantPath: "/out" });
  assert.match(reason, /write/);
  assert.match(reason, /\/out\/a\.txt/);
  assert.match(reason, /\/out/);
  assert.match(reason, /仅本会话/);
  const rejected = rejectMessage("/out/a.txt");
  assert.match(rejected, /\/out\/a\.txt/);
  assert.match(rejected, /ws_workspace/);
});
