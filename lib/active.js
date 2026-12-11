// 「当前活跃工作区」解析 + active 块（纯函数，便于单测）。
//
// 判定规则（v0.4，docs/P1-CONTRACT.md §1）：
//   1) 主根精确相等：session.cwd === 工作区主根（roots[0]）；
//   2) 无命中时退回「工作区 id == cwd 目录名」；
//   3) 仍无 → null（UI 显示「不在任何已登记工作区」）。
//
// 为什么 v0.4 把「最长前缀匹配」改掉：宿主 WorkspaceRegistry.attachSession 的成员规则是
// `realpath(header.cwd) !== workspace.path → throw`（app.asar 内 WorkspaceEntity.attachSession），
// 即 DSH 的「同工作区」= 同一 cwd。子目录会话在宿主里根本不属于该工作区；若我们按前缀纳入扇出，
// 就会出现「宿主认为不是同区、插件却授了权」的越权，且把外部新增根下的会话误判进该工作区。
//
// v0.3：根是一等实体 {path, mode}。入参 workspaces 应是「注册表 ∪ 覆盖层」合并后的结果
// （合并规则见 lib/roots.js mergeWorkspaces），本模块只按 mode 归类并对照账本，不碰 sandbox、不写盘。
import { existsSync } from "node:fs";
import { normalize, sep } from "node:path";

/** 归一化目录：去尾斜杠、消除 . 与 ..；非字符串返回空串。 */
export function normalizeDir(input) {
  if (typeof input !== "string") return "";
  const trimmed = input.trim();
  if (trimmed === "") return "";
  let normalized = normalize(trimmed);
  if (normalized.length > 1 && normalized.endsWith(sep)) normalized = normalized.slice(0, -1);
  return normalized;
}

/** root 是否是 target 的祖先或自身（按路径段比较，避免 /a/bc 命中 /a/b）。 */
export function isWithin(root, target) {
  if (root === "" || target === "") return false;
  if (root === target) return true;
  const prefix = root.endsWith(sep) ? root : root + sep;
  return target.startsWith(prefix);
}

/**
 * 工作区主根（roots[0]）：会话归属只认同这一个根，与宿主 workspace.path 语义对齐。
 * 约定见 docs/P1-CONTRACT.md §1：roots[0] 必须是工作区目录本体，其余为追加根。
 * @param {{roots?: Array<{path?: string}>}} workspace
 * @returns {string} 归一路径；无根时为空串
 */
export function primaryRootOf(workspace) {
  for (const root of workspace?.roots ?? []) {
    const path = normalizeDir(root?.path);
    if (path !== "") return path;
  }
  return "";
}

/**
 * 解析当前 cwd 属于哪个工作区（v0.4：主根精确相等）。
 * @param {Array<{id: string, name: string, roots: Array<{path: string, mode: string}>}>} workspaces
 * @param {string|null} cwd
 * @returns {{workspace: object|null, matchedBy: "primary"|"id"|"none", matchedRoot: string|null}}
 */
export function resolveActiveWorkspace(workspaces, cwd) {
  const dir = normalizeDir(cwd ?? "");
  if (dir !== "") {
    const byPrimary = (workspaces ?? []).find((workspace) => primaryRootOf(workspace) === dir);
    if (byPrimary !== undefined) return { workspace: byPrimary, matchedBy: "primary", matchedRoot: dir };
  }
  if (dir !== "") {
    const base = dir.split(sep).pop();
    const byId = (workspaces ?? []).find((workspace) => workspace?.id === base);
    if (byId !== undefined) return { workspace: byId, matchedBy: "id", matchedRoot: null };
  }
  return { workspace: null, matchedBy: "none", matchedRoot: null };
}

/**
 * 构造 active 块（client 抽屉的唯一数据源）。
 * @param {{workspaces: Array, session: object|null, granted: Array<{path: string, at?: string, source?: string}>, checkExists?: boolean,
 *   liveRoots?: string[], boundaryMode?: string|null}} input
 *   workspaces：已合并覆盖层的工作区数组（root 可带 source/overridden 标记）
 *   liveRoots：宿主 sandboxPolicy.resolve 的实时可写根（workspaceRoot + additionalWritableRoots），
 *     用于把「审批得来的额外根」与「未登记会话的 cwd 边界」也变成行（v0.6.1）
 */
export function buildActive({ workspaces, session, granted, checkExists = true, liveRoots = [], boundaryMode = null }) {
  const cwd = session?.header?.cwd ?? null;
  const { workspace, matchedBy } = resolveActiveWorkspace(workspaces, cwd);
  const grantedList = granted ?? [];
  const grantedPaths = new Set(grantedList.map((item) => item.path));

  /** @type {Array<{path: string, mode: "rw"|"ro", source: string, overridden: boolean, exists: boolean, granted: boolean, lost: boolean}>} */
  const roots = [];
  for (const root of workspace?.roots ?? []) {
    const path = normalizeDir(root.path);
    if (path === "") continue;
    const mode = root.mode === "ro" ? "ro" : "rw";
    const exists = checkExists ? existsSync(path) : true;
    const granted = grantedPaths.has(path);
    roots.push({
      path,
      mode,
      source: root.source === "manual" ? "manual" : "registry",
      overridden: root.overridden === true,
      addedAt: root.addedAt ?? "",
      exists,
      granted,
      lost: mode === "rw" && !granted,
    });
  }

  const expected = roots.filter((root) => root.mode === "rw").map((root) => ({ path: root.path, mode: "rw", exists: root.exists, source: root.source }));
  const readonly = roots.filter((root) => root.mode === "ro").map((root) => ({ path: root.path, mode: "ro", exists: root.exists, source: root.source }));
  const missing = roots.filter((root) => root.lost).map((root) => root.path);

  // extra 的口径保持 v0.4：只算「不属于注册表根」的会话级授予（审批 / 添加），供旧字段消费者使用。
  const rootPaths = new Set(roots.map((root) => root.path));
  const extra = grantedList
    .filter((item) => !rootPaths.has(item.path))
    .map((item) => ({ path: item.path, source: item.source ?? "manual" }));

  // ── v0.6.1：把实时沙箱边界里「不在注册表根」的目录也补成行 ──────────────────
  // 缺陷背景：审批得来的额外根只进了 extra（计数），client 只渲染 active.roots → 用户批准了目录
  // 却看不到行、也没法收回。这里把 liveRoots 并入 roots：
  //   source="session"：会话 cwd 本身（沙箱主边界，收不掉）；
  //   source=grant 记录来源（approval/manual/auto）：本会话级授权，可撤销。
  const cwdDir = normalizeDir(cwd ?? "");
  for (const item of liveRoots ?? []) {
    const path = normalizeDir(item);
    if (path === "" || rootPaths.has(path)) continue;
    rootPaths.add(path);
    const record = grantedList.find((entry) => normalizeDir(entry?.path ?? "") === path) ?? null;
    const isCwd = path === cwdDir;
    roots.push({
      path,
      mode: "rw",
      source: isCwd ? "session" : (record?.source ?? "manual"),
      overridden: false,
      addedAt: record?.at ?? "",
      exists: checkExists ? existsSync(path) : true,
      granted: true,
      lost: false,
      // 只有「本会话级授予」能收：cwd 主边界由会话决定，撤销无意义。
      revocable: !isCwd,
    });
  }

  return {
    workspaceId: workspace?.id ?? null,
    workspaceName: workspace?.name ?? (cwdDir === "" ? null : cwdDir.split(sep).pop()),
    matchedBy,
    // v0.6.1：cwd 不在注册表时，UI 仍应按「会话实时边界」显示，而不是一句「未打开」。
    unregistered: workspace === null,
    boundaryMode,
    cwd,
    roots,
    expected,
    readonly,
    granted: grantedList,
    missing,
    extra,
    lost: missing.length > 0,
  };
}
