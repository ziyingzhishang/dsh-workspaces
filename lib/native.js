// 原生工作区注册表适配（v0.7）：把 DSH 自带的 `ctx.workspaceRegistry` 当作工作区真相。
//
// 背景（docs/授权模型检讨_20261211.md §1.6）：DSH 原生就有工作区实体——落盘
// `~/.dsh/storages/workspace.json`，每条 `{id: uuid, path, title, sessionIds[]}`，
// 侧边栏的「项目」即此。插件早期另立 `workspaces.yaml` 当「工作区全集」，两者不同步：
// 本机原生有 4 个工作区（default-workspace / AI 统一 / Agent 上下文管理 / DSH 排版），
// YAML 只声明了 1 个 → 其余 3 个的会话在插件里被判「未登记工作区」，界面退化成
// 「会话边界」二类形态：主根不可撤销、额外根无 W|R、子代理继承不显示。
//
// 本模块只做「读 + 归一」，同步、宽容、不写盘：
//   - 宿主未挂载 @deepseek-ai/dsh-workspace / 未注入服务 → available=false，插件回退 YAML 行为；
//   - list() 若返回 Promise（宿主实现变化）→ 视为不可用并给出原因，渲染路径上不 await。
import { realpathSync } from "node:fs";
import { normalizeDir } from "./active.js";

/** 物理规范化：优先 realpath（原生侧存的已是 canonical），失败退回 normpath。 */
export function canonicalPath(input) {
  if (typeof input !== "string" || input.trim() === "") return "";
  try {
    return normalizeDir(realpathSync(input));
  } catch {
    return normalizeDir(input);
  }
}

/**
 * 读原生工作区列表（ctx.workspaceRegistry.list()）。
 * @param {object|null|undefined} registry - ctx.workspaceRegistry
 * @returns {{workspaces: Array<{nativeId: string, path: string, name: string, sessionIds: string[]}>, available: boolean, error: string|null}}
 */
export function listNativeWorkspaces(registry) {
  const empty = { workspaces: [], available: false, error: null };
  if (registry === null || registry === undefined) {
    return { ...empty, error: "宿主未提供 workspaceRegistry（@deepseek-ai/dsh-workspace 未挂载）" };
  }
  if (typeof registry.list !== "function") {
    return { ...empty, error: "workspaceRegistry 缺少 list()" };
  }
  let list;
  try {
    list = registry.list();
  } catch (error) {
    return { ...empty, error: `workspaceRegistry.list() 抛错：${error?.message ?? error}` };
  }
  // 防御：宿主若改成异步 list()，这里不能 await（snapshot 是同步纯函数）。
  if (list !== null && typeof list === "object" && typeof list.then === "function") {
    return { ...empty, error: "workspaceRegistry.list() 返回 Promise（当前按同步读取设计，未纳入）" };
  }

  const workspaces = [];
  const seenPaths = new Set();
  const seenIds = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const nativeId = typeof item?.id === "string" ? item.id.trim() : "";
    const path = canonicalPath(typeof item?.path === "string" ? item.path : "");
    if (nativeId === "" || path === "") continue;
    if (seenIds.has(nativeId) || seenPaths.has(path)) continue;
    seenIds.add(nativeId);
    seenPaths.add(path);
    const title = typeof item?.title === "string" && item.title.trim() !== "" ? item.title.trim() : path.split("/").pop();
    const sessionIds = (Array.isArray(item?.sessionIds) ? item.sessionIds : [])
      .map((id) => (typeof id === "string" ? id.trim() : ""))
      .filter((id) => id !== "");
    workspaces.push({ nativeId, path, name: title, sessionIds });
  }
  return { workspaces, available: true, error: null };
}
