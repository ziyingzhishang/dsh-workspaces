// 越界写的「原生审批」闸门（v0.6，方向 A 的 V2「越界可批准」+ D3「复用原生审批卡」）。
//
// 接缝（app.asar 内 @deepseek-ai/dsh-tools/src/events.ts）：
//   ctx.on("tools/pre-execute", async (exec, next) => PreToolDecision)
//   —— waterfall，异步闸门，拿到 exec.name / exec.arguments / exec.agent / exec.signal。
// 审批接缝（@deepseek-ai/dsh-user-approval/src/index.ts:242）：
//   ctx.approval.request({ agent, toolName, callId?, reason?, signal? })
//   → 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'；无 answerer 时 fail-closed。
// 授权接缝仍是 sandboxPolicy.registerWritableRoot(session, dir)（见 lib/grants.js）。
//
// 这个模块只做纯计算（哪些目标路径 / 是否越界 / 该授予哪个目录 / 提示文案），
// 真正的「问人 + 授予」在 index.js 里做，保证单测不碰宿主服务。

import { existsSync, lstatSync, statSync } from "node:fs";
import { dirname, isAbsolute, normalize, resolve } from "node:path";
import { normalizeDir, isWithin } from "./active.js";
import { denyReason, expandHome } from "./safety.js";

/** 会落盘的 fs 工具及其目标参数（read/glob/grep 不拦：沙箱只约束写）。 */
export const WRITE_TOOLS = Object.freeze(["write", "edit", "apply_patch"]);

/** apply_patch 的操作头：`*** Add File: p` / `*** Update File: p` / `*** Delete File: p` / `*** Move to: p`。 */
const PATCH_HEADER = /^\*\*\* (?:Add File|Update File|Delete File|Move to):[ \t]*(.+?)[ \t]*$/gm;

/** 展开 ~ 后转为绝对路径；空串返回空串。 */
function absoluteOf(raw, cwd) {
  if (typeof raw !== "string") return "";
  let text = expandHome(raw.trim().replace(/^["']|["']$/g, ""));
  if (text === "") return "";
  if (!isAbsolute(text)) {
    if (typeof cwd !== "string" || cwd.trim() === "") return "";
    text = resolve(cwd, text);
  }
  return normalizeDir(normalize(text));
}

/**
 * 从一次工具调用里提取「会写哪些路径」（绝对、归一路径，去重）。
 * @param {string} name 工具名
 * @param {unknown} args 已解析参数（tools/pre-execute 给的是 frozen 深拷贝）
 * @param {string} [cwd] 会话 cwd（相对路径的解析基准）
 * @returns {string[]}
 */
export function targetsOf(name, args, cwd) {
  const found = [];
  const push = (raw) => {
    const abs = absoluteOf(raw, cwd);
    if (abs !== "") found.push(abs);
  };
  if (name === "write" || name === "edit") {
    push(args?.file_path);
  } else if (name === "apply_patch") {
    const text = typeof args?.input === "string" ? args.input : "";
    for (const match of text.matchAll(PATCH_HEADER)) push(match[1]);
  }
  return [...new Set(found)];
}

/**
 * 当前会话的写边界（只读快照）。
 * @param {object} resolved ctx.sandboxPolicy.resolve({session}) 的返回值
 * @returns {{mode: string|null, roots: string[]}}
 */
export function boundaryOf(resolved) {
  if (resolved === null || typeof resolved !== "object") return { mode: null, roots: [] };
  const roots = [resolved.workspaceRoot, ...(Array.isArray(resolved.additionalWritableRoots) ? resolved.additionalWritableRoots : [])]
    .map((item) => normalizeDir(item))
    .filter((item) => item !== "");
  return { mode: typeof resolved.mode === "string" ? resolved.mode : null, roots: [...new Set(roots)] };
}

/**
 * 第一个越界目标（全部在边界内时返回 null）。
 * @param {string[]} targets
 * @param {string[]} roots
 * @returns {string|null}
 */
export function firstOutside(targets, roots) {
  for (const target of targets) {
    if (!roots.some((root) => isWithin(root, target))) return target;
  }
  return null;
}

/** v0.8.0：denyReason 的错误码 → 审批卡上的人话（宿主侧唯一保留中文的展示层）。 */
const DENY_TEXT = {
  "deny-root": "不允许把根目录 / 作为可写根",
  "deny-home": "家目录范围过大",
  "deny-ancestor": "该路径是家目录的上级，范围过大",
  "deny-system": "系统目录下不允许作为可写根",
};

/**
 * 为一次越界写挑选「最小可授予目录」：从目标自身往上找第一个已存在、非符号链接的真实目录。
 * 为什么向上找：registerWritableRoot 要求目录已存在（执行侧每次调用都会校验），而 write
 * 的目标文件往往还不存在；授予它的父目录才能让这次写落地。
 * 为什么拒绝符号链接：`registerWritableRoot(link)` 等于批准了别处的任意目录。
 * 为什么复用 denyReason：越界批准不能成为绕过「不批系统目录 / 不批家目录」的后门。
 * @param {string} target 绝对路径（文件或目录）
 * @param {{existsSync?: Function, lstatSync?: Function, statSync?: Function}} [ops] 测试注入
 * @returns {{ok: true, path: string} | {ok: false, error: string}}
 */
export function grantCandidate(target, ops = {}) {
  const exists = ops.existsSync ?? existsSync;
  const lstat = ops.lstatSync ?? lstatSync;
  const stat = ops.statSync ?? statSync;
  const abs = normalizeDir(target);
  if (abs === "") return { ok: false, error: "目标路径为空" };

  let current = abs;
  for (let depth = 0; depth < 64; depth += 1) {
    let present = false;
    try {
      present = exists(current);
    } catch (error) {
      return { ok: false, error: `无法访问 ${current}：${error?.message ?? error}` };
    }
    if (present) {
      let entry;
      try {
        entry = lstat(current);
      } catch (error) {
        return { ok: false, error: `无法读取 ${current}：${error?.message ?? error}` };
      }
      if (entry.isSymbolicLink()) return { ok: false, error: `${current} 是符号链接，拒绝授予（避免批到别处）` };
      if (!entry.isDirectory()) {
        // 目标文件已存在但不是目录：授予它所在的目录。
        current = dirname(current);
        continue;
      }
      try {
        if (!stat(current).isDirectory()) return { ok: false, error: `${current} 不是目录` };
      } catch (error) {
        return { ok: false, error: `无法读取 ${current}：${error?.message ?? error}` };
      }
      const denied = denyReason(current);
      // v0.8.0：denyReason 已改返回错误码，审批卡/拒绝理由处再映射成人话。
      if (denied !== null) return { ok: false, error: `${current} 不允许作为可写根：${DENY_TEXT[denied] ?? denied}` };
      return { ok: true, path: current };
    }
    const parent = dirname(current);
    if (parent === current) return { ok: false, error: `从 ${abs} 上溯到根目录仍未找到已存在的目录` };
    current = parent;
  }
  return { ok: false, error: `路径层级过深：${abs}` };
}

/**
 * 审批卡上的理由文案（人话，明确「批的是什么、批多久」）。
 * @param {{toolName: string, target: string, grantPath: string}} input
 * @returns {string}
 */
export function approvalReason(input) {
  const tool = typeof input?.toolName === "string" ? input.toolName : "写入";
  return (
    `模型要用 ${tool} 修改当前工作区之外的文件：${input?.target}。` +
    `批准后，本会话（仅本会话、重启后失效）获得 ${input?.grantPath} 的写权限。`
  );
}

/** 拒绝文案（工具侧看到的错误）。 */
export function rejectMessage(target) {
  return `写入被拦下：${target} 不在当前工作区的可写根内，且未获批准。用 ws_workspace(action=grant) 或在工作区抽屉里添加该目录后重试。`;
}
