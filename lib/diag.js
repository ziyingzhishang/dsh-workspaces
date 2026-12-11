// v0.5.1 故障定位用的一行式诊断日志（默认关闭，零副作用）。
//
// 为什么需要：v0.5 会话级解析在真机上失效，但失败点有两个候选——
//   (a) client 侧 slot 的 props.sessionId 没拿到 → 请求里根本没有 ?session=；
//   (b) 请求带了 ?session=，host 侧 sessionById 解析不到 → 回落 bound 会话。
// 两者在浏览器外无法区分（GUI 的 fetch 请求不进宿主 stdout），故把「请求怎么来的 / 解析成谁」
// 直接落盘。判读方式：
//   - 日志里根本没有 url 含 session= 的记录 → 病因 (a)，改 client 侧取 id 方式；
//   - 有 session=xxx，但 resolved 为 null 或等于 bound → 病因 (b)，改 host 侧解析。
//
// 开关：存在 ~/.dsh/workspaces/debug.on 即开启；DSH_WORKSPACES_DEBUG=0 强制关闭。
// 日志：~/.dsh/workspaces/diag.log（覆盖：DSH_WORKSPACES_DIAG_LOG）。
// 判读完删掉 debug.on 即可回到零开销。
import { appendFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// 包内开关：放在插件目录里的 debug.on 与 ~/.dsh 下等价（便于开发者在自己的
// 会话工作区里直接开关，不必碰用户主目录）。
const PACKAGE_FLAG = join(dirname(dirname(fileURLToPath(import.meta.url))), "debug.on");

/** 诊断开关文件位置。 */
export function diagFlagPath() {
  return process.env.DSH_WORKSPACES_DEBUG_FLAG ?? join(homedir(), ".dsh/workspaces/debug.on");
}

/** 诊断日志位置。 */
export function diagLogPath() {
  return process.env.DSH_WORKSPACES_DIAG_LOG ?? join(homedir(), ".dsh/workspaces/diag.log");
}

/** 当前是否记录诊断（默认关闭）：包内 debug.on 或 ~/.dsh/workspaces/debug.on 任一存在即开。 */
export function diagEnabled() {
  if (process.env.DSH_WORKSPACES_DEBUG === "0") return false;
  try {
    return existsSync(PACKAGE_FLAG) || existsSync(diagFlagPath());
  } catch {
    return false;
  }
}

/**
 * 追加一条 JSONL 诊断（永不抛错：诊断本身不允许影响功能）。
 * @param {string} event
 * @param {Record<string, unknown>} data
 */
export function diag(event, data = {}) {
  if (!diagEnabled()) return;
  try {
    appendFileSync(diagLogPath(), `${JSON.stringify({ at: new Date().toISOString(), event, ...data })}\n`);
  } catch {
    /* 只读盘 / 目录缺失 → 静默放弃 */
  }
}
