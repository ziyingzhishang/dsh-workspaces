// v0.5.2 冷索引：sessionQuery → id/cwd 的缓存层（TTL + 单飞 + 服务缺失容错）。
import test from "node:test";
import assert from "node:assert/strict";
import { createColdIndex } from "../lib/cold.js";

const records = (...pairs) => pairs.map(([id, cwd]) => ({ header: { id, cwd }, live: false, persisted: true }));

test("cwdOf：命中语料；缺失 id 返回 null", async () => {
  const index = createColdIndex({ serviceOf: () => ({ listSessions: async () => records(["A", "/a"]) }) });
  assert.equal(await index.cwdOf("A"), "/a");
  assert.equal(await index.cwdOf("B"), null);
});

test("cwdOf：TTL 内复用缓存，过期或未命中才重新列语料（单飞不重复扫）", async () => {
  let calls = 0;
  const index = createColdIndex({
    ttlMs: 50,
    serviceOf: () => ({
      listSessions: async () => {
        calls += 1;
        return records(["A", "/a"]);
      },
    }),
  });
  await index.cwdOf("A");
  await index.cwdOf("A");
  assert.equal(calls, 1, "TTL 内第二次命中不重扫");

  await new Promise((resolve) => setTimeout(resolve, 60));
  await index.cwdOf("A");
  assert.equal(calls, 2, "过期后重扫（保持语料新鲜）");

  // 并发未命中：只扫一次。
  const before = calls;
  await Promise.all([index.cwdOf("X"), index.cwdOf("Y"), index.cwdOf("Z")]);
  assert.equal(calls, before + 1, "并发查询走同一个单飞 refresh");
});

test("服务缺失/抛错：cwdOf 返回 null，永不抛（插件必须能在无 sessionQuery 的宿主里存活）", async () => {
  const absent = createColdIndex({ serviceOf: () => undefined });
  assert.equal(await absent.cwdOf("A"), null);

  const throwing = createColdIndex({
    serviceOf: () => ({
      listSessions: async () => {
        throw new Error("persistence down");
      },
    }),
  });
  assert.equal(await throwing.cwdOf("A"), null);

  const broken = createColdIndex({
    serviceOf: () => {
      throw new Error("service accessor exploded");
    },
  });
  assert.equal(await broken.cwdOf("A"), null);
});

test("记录里 cwd 缺失或非字符串的条目被丢弃（不留 undefined 值）", async () => {
  const index = createColdIndex({
    serviceOf: () => ({
      listSessions: async () => [
        { header: { id: "no-cwd" } },
        { header: { id: "", cwd: "/empty-id" } },
        { header: { id: "ok", cwd: "/ok" } },
        null,
      ],
    }),
  });
  assert.equal(await index.cwdOf("no-cwd"), null);
  assert.equal(await index.cwdOf(""), null);
  assert.equal(await index.cwdOf("ok"), "/ok");
});
