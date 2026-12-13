// v0.4 会话扇出（纯函数）：把「工作区」展开成「同一批 live 会话」。
//
// 背景（docs/授权模型检讨_20261211.md）：DSH 的运行时授权通道只有会话级
// `sandboxPolicy.registerWritableRoot(session, dir)`，没有工作区维度；插件要做「工作区授权」，
// 只能把一次操作扇出到同工作区的每个 live 会话上，并在新会话出现时补授。
//
// 归属规则（与宿主 WorkspaceRegistry.attachSession 一致）：session.cwd === 工作区主根（roots[0]），
// 精确相等，不做前缀包含 —— 前缀会把子目录会话与外部新增根下的会话误并进本工作区。
import { normalizeDir, primaryRootOf } from "./active.js";

/**
 * 由宿主 agent 列表提取会话视图（同步、只读、对脏数据免疫）。
 * @param {unknown} agents - ctx.agents.list() 的返回值
 * @returns {Array<{session: object, id: string, cwd: string, origin: "root"|"subagent"}>}
 */
export function liveSessionViews(agents) {
  const list = Array.isArray(agents) ? agents : [];
  const views = [];
  for (const agent of list) {
    const session = agent?.session ?? agent;
    if (session === null || typeof session !== "object") continue;
    const header = session.header;
    const cwd = normalizeDir(typeof header?.cwd === "string" ? header.cwd : "");
    if (cwd === "") continue;
    views.push({ session, id: typeof header?.id === "string" ? header.id : "", cwd, origin: header?.origin === "subagent" ? "subagent" : "root" });
  }
  return views;
}

/**
 * 同工作区的 live 会话视图（精确 cwd 相等）。
 * @param {Array<{id: string, roots: Array<{path: string}>}>} workspaces
 * @param {Array} agents
 * @param {string|null} workspaceId
 * @param {string|null} [includeCwd] - 额外并入的 cwd（新建会话的 header.cwd 尚未进列表时用）
 */
export function sessionsOfWorkspace(workspaces, agents, workspaceId, includeCwd) {
  const workspace = (workspaces ?? []).find((item) => item?.id === workspaceId);
  if (workspace === null || workspace === undefined) return [];
  const primary = primaryRootOf(workspace);
  // v0.7：原生工作区带 sessionIds（宿主 attachSession 的结果），成员以它为准；
  // 尚未 attach 的新会话仍按 cwd === 主根兜底，二者取并集。YAML-only 工作区没有 sessionIds，
  // 行为与 v0.4 完全一致。
  const ids = new Set((Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []).filter((id) => typeof id === "string" && id !== ""));
  const want = new Set(primary === "" ? [] : [primary]);
  if (typeof includeCwd === "string" && includeCwd.trim() !== "") want.add(normalizeDir(includeCwd));
  return liveSessionViews(agents).filter((view) => (view.id !== "" && ids.has(view.id)) || (want.size > 0 && want.has(view.cwd)));
}

/**
 * 该会话是否应自动继承工作区授权（子代理开关）。
 * @param {{subagentInherit?: boolean, workspaces?: Map<string, {subagentInherit?: boolean}>}} settings
 * @param {string|null} workspaceId
 * @param {"root"|"subagent"} origin
 * @returns {boolean}
 */
export function shouldAutoGrant(settings, workspaceId, origin) {
  if (origin !== "subagent") return true;
  const override = workspaceId === null ? undefined : settings?.workspaces?.get(workspaceId)?.subagentInherit;
  if (typeof override === "boolean") return override;
  return settings?.subagentInherit !== false;
}

/**
 * 扇出结果聚合：把「逐会话」结果压成「逐根」结果，便于 UI 显示「3 个会话已授予」。
 * @param {Array<{path: string, ok: boolean, duplicate?: boolean, error?: string, sessionId?: string}>} results
 * @returns {{granted: Array<{path: string, sessions: number}>, failed: Array<{path: string, sessions: number, error: string}>, okCount: number, failCount: number}}
 */
export function aggregate(results) {
  const byPath = new Map();
  for (const item of results ?? []) {
    const path = normalizeDir(item?.path ?? "");
    if (path === "") continue;
    const entry = byPath.get(path) ?? { path, ok: 0, bad: 0, code: null, errors: [] };
    if (item.ok) entry.ok += 1;
    else {
      entry.bad += 1;
      // v0.8.0：失败项也带错误码，客户端按 code 本地化（error 只放原始 detail）。
      if (entry.code === null && typeof item.code === "string") entry.code = item.code;
      if (entry.errors.length < 3 && item.error) entry.errors.push(item.error);
    }
    byPath.set(path, entry);
  }
  const granted = [];
  const failed = [];
  let okCount = 0;
  let failCount = 0;
  for (const entry of byPath.values()) {
    okCount += entry.ok;
    failCount += entry.bad;
    if (entry.bad === 0) granted.push({ path: entry.path, sessions: entry.ok });
    else failed.push({ path: entry.path, sessions: entry.bad, code: entry.code, error: entry.errors.join("；") || null });
  }
  return { granted, failed, okCount, failCount };
}
