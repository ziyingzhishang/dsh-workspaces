// 工作区根覆盖层（v0.3）：插件自有的「工作区根增改」持久层，不改用户注册表 workspaces.yaml。
//
// 为什么需要它：DSH 沙箱里「只读」= 没有授权（账本里没这条），若根的列表从活账本反推，
// 一旦切只读行就消失（v0.2 真机缺陷）。所以根必须是一等实体：{path, mode}，账本只是 rw 成员的执行结果。
//
// 文件：~/.dsh/workspaces/manual-roots.yaml（DSH_WORKSPACES_MANUAL 可覆盖）
//   version: 1
//   workspaces:
//     - id: ai-unified
//       roots:
//         - { path: /Users/x/note, mode: ro, addedAt: '2026-12-11T08:00:00.000Z' }
//
// 语义：overlay 条目 = 对「该工作区根集合」的增改。同 path 已存在于注册表时，mode 以 overlay 为准
// （source 仍记 registry，标 overridden）；不存在时作为新增根（source=manual）。
// 本模块只做「纯函数归一 + 原子读写」，不碰 sandbox、不做安全判断（安全在 lib/safety.js）。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { loadYaml } from "./sdk.js";
import { normalizeDir, primaryRootOf } from "./active.js";
import { canonicalPath } from "./native.js";

const ROOT_MODES = new Set(["rw", "ro"]);

/** 覆盖层文件位置（测试可用 env 重定向）。 */
export function manualPath() {
  return process.env.DSH_WORKSPACES_MANUAL ?? join(homedir(), ".dsh/workspaces/manual-roots.yaml");
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 归一化覆盖层（纯函数）：任何脏数据都收敛成 {version, map, errors}，不抛错。
 * @param {unknown} raw
 * @returns {{version: number, map: Map<string, Array<{path: string, mode: "rw"|"ro", addedAt: string}>>, errors: string[]}}
 */
export function normalizeManual(raw) {
  const errors = [];
  const map = new Map();
  if (raw === undefined || raw === null) return { version: 1, map, errors };
  if (!isPlainObject(raw)) return { version: 1, map, errors: ["覆盖层根必须是对象（含 workspaces 数组）"] };

  const version = Number.isInteger(raw.version) ? raw.version : 1;
  if (version !== 1) errors.push(`不支持的 version: ${raw.version}（当前仅支持 1）`);
  const list = raw.workspaces;
  if (list !== undefined && !Array.isArray(list)) {
    return { version, map, errors: [...errors, "workspaces 必须是数组"] };
  }

  for (const [index, item] of (list ?? []).entries()) {
    const where = `workspaces[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`${where} 必须是对象`);
      continue;
    }
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (id === "") {
      errors.push(`${where}.id 必填（非空字符串）`);
      continue;
    }
    if (!Array.isArray(item.roots)) {
      errors.push(`${where}.roots 必须是数组`);
      continue;
    }
    const roots = [];
    const seen = new Set();
    for (const [rootIndex, root] of item.roots.entries()) {
      const at = `${where}.roots[${rootIndex}]`;
      if (!isPlainObject(root)) {
        errors.push(`${at} 必须是对象`);
        continue;
      }
      const path = normalizeDir(typeof root.path === "string" ? root.path : "");
      if (path === "" || !path.startsWith("/")) {
        errors.push(`${at}.path 必填且为绝对路径：${path || "(空)"}`);
        continue;
      }
      if (seen.has(path)) {
        errors.push(`${at}.path 重复：${path}`);
        continue;
      }
      seen.add(path);
      const mode = ROOT_MODES.has(root.mode) ? root.mode : "rw";
      roots.push({ path, mode, addedAt: typeof root.addedAt === "string" ? root.addedAt : "" });
    }
    map.set(id, roots);
  }
  return { version, map, errors };
}

/** 读覆盖层（不存在 = 空，不是错误）。 */
export function readManual(file) {
  const target = file ?? manualPath();
  if (!existsSync(target)) return { path: target, exists: false, ...normalizeManual(null) };
  try {
    const yaml = loadYaml();
    const parsed = yaml.parse(readFileSync(target, "utf8"));
    return { path: target, exists: true, ...normalizeManual(parsed) };
  } catch (error) {
    return { path: target, exists: true, version: 1, map: new Map(), errors: [`读取失败：${error?.message ?? error}`] };
  }
}

/** 归一数据 → 可写对象。 */
export function toRaw(normalized) {
  const workspaces = [];
  for (const [id, roots] of normalized.map ?? []) {
    workspaces.push({ id, roots: roots.map((root) => ({ path: root.path, mode: root.mode, ...(root.addedAt ? { addedAt: root.addedAt } : {}) })) });
  }
  return { version: 1, workspaces };
}

/** 原子写（临时文件 + rename），失败返回 {ok:false}，不抛。 */
export function writeManual(normalized, file) {
  const target = file ?? manualPath();
  try {
    const yaml = loadYaml();
    mkdirSync(dirname(target), { recursive: true });
    const text = yaml.stringify(toRaw(normalized));
    const tmp = `${target}.tmp-${process.pid}`;
    writeFileSync(tmp, text, "utf8");
    renameSync(tmp, target);
    return { ok: true, path: target };
  } catch (error) {
    return { ok: false, path: target, error: `写入失败：${error?.message ?? error}` };
  }
}

/**
 * 增改一条根记录（纯函数，返回新 map，不改入参）。
 * @param {Map} map
 * @param {string} id
 * @param {string} path
 * @param {"rw"|"ro"} mode
 */
export function upsertRoot(map, id, path, mode) {
  const next = new Map(map);
  const dir = normalizeDir(path);
  const roots = [...(next.get(id) ?? [])];
  const index = roots.findIndex((root) => root.path === dir);
  const at = new Date().toISOString();
  if (index >= 0) roots[index] = { path: dir, mode, addedAt: roots[index].addedAt || at };
  else roots.push({ path: dir, mode, addedAt: at });
  next.set(id, roots);
  return next;
}

/** 删除一条根记录（纯函数）。 */
export function dropRoot(map, id, path) {
  const next = new Map(map);
  const dir = normalizeDir(path);
  const roots = (next.get(id) ?? []).filter((root) => root.path !== dir);
  if (roots.length === 0) next.delete(id);
  else next.set(id, roots);
  return next;
}

/**
 * 合并「注册表声明根 ∪ 覆盖层条目」→ 该工作区的根集合（顺序：声明根在前，新增根追加）。
 * 同 path 时 mode 以 overlay 为准，source 保留 registry（overridden=true）。
 * @param {{roots?: Array<{path: string, mode: string}>}} workspace
 * @param {Array<{path: string, mode: string, addedAt?: string}>} overlayRoots
 */
export function mergeWorkspaceRoots(workspace, overlayRoots) {
  const merged = [];
  const index = new Map();
  // v0.7：universe 里的 workspace 已带覆盖层结果（roots），再次合并会把手动根误标成 registry。
  // declaredRoots 保存「未叠覆盖层」的声明根，作为一切再合并的基准。
  const declared = Array.isArray(workspace?.declaredRoots) ? workspace.declaredRoots : workspace?.roots ?? [];
  for (const root of declared) {
    const path = normalizeDir(root.path);
    if (path === "") continue;
    const entry = { path, mode: root.mode === "ro" ? "ro" : "rw", source: "registry", overridden: false, addedAt: "" };
    index.set(path, merged.length);
    merged.push(entry);
  }
  for (const root of overlayRoots ?? []) {
    const path = normalizeDir(root.path);
    if (path === "") continue;
    const mode = root.mode === "ro" ? "ro" : "rw";
    const at = index.get(path);
    if (at !== undefined) {
      merged[at] = { ...merged[at], mode, overridden: merged[at].mode !== mode };
      continue;
    }
    index.set(path, merged.length);
    merged.push({ path, mode, source: "manual", overridden: false, addedAt: root.addedAt ?? "" });
  }
  return merged;
}

/**
 * 覆盖层作用到全部工作区，返回「合并后的 workspaces」（供 active 解析与授予使用）。
 * @param {Array} workspaces - 注册表解析结果
 * @param {Map} map - 覆盖层 map
 */
export function mergeWorkspaces(workspaces, map) {
  return (workspaces ?? []).map((workspace) => ({
    ...workspace,
    roots: mergeWorkspaceRoots(workspace, map?.get(workspace.id) ?? []),
  }));
}

/**
 * 合并「原生工作区 ∪ YAML 声明 ∪ 覆盖层」→ 工作区全集（v0.7）。
 *
 * 真相优先级：原生 `ctx.workspaceRegistry` > YAML。理由：侧边栏项目就是原生实体，
 * 用户在其中新建项目不会写 YAML；以原生为准才能做到「会话在哪个项目里，胶囊就长那个项目的样」。
 * YAML 保留两类作用：① 给原生工作区追加额外根（同一主根 path 即视作同一工作区）；
 * ② 声明原生里没有的工作区（兼容手工配置 / 无 @deepseek-ai/dsh-workspace 的宿主）。
 *
 * id 选择：与原生同 path 的 YAML 工作区，沿用 YAML 的 id（settings / manual-roots 里已按它落盘，
 * 换 id 会丢配置）；纯原生工作区用原生 uuid 作 id。展示名一律用原生 title。
 *
 * @param {{native?: Array<{nativeId: string, path: string, name: string, sessionIds?: string[]}>,
 *   yaml?: Array<{id: string, name: string, roots: Array<{path: string, mode: string}>}>,
 *   manual?: Map<string, Array<{path: string, mode: string, addedAt?: string}>>}} input
 * @returns {Array<{id: string, name: string, nativeId: string|null, origin: "native"|"native+yaml"|"yaml",
 *   sessionIds: string[], roots: Array<{path: string, mode: string, source: string, overridden: boolean, addedAt: string}>}>}
 */
export function mergeWorkspaceUniverse({ native = [], yaml = [], manual = new Map() } = {}) {
  // 两侧都取物理真实路径再比：macOS 的 /var → /private/var、~ 软链、/tmp 软链都会让
  // 「同一目录」的两个字符串不相等，按字面量比会把 YAML 工作区误判成「原生没有」。
  const yamlByPath = new Map();
  for (const workspace of yaml ?? []) {
    const primary = canonicalPath(primaryRootOf(workspace));
    if (primary === "" || yamlByPath.has(primary)) continue;
    yamlByPath.set(primary, workspace);
  }

  const list = [];
  const byPath = new Map();
  const push = (workspace) => {
    const primary = primaryRootOf(workspace);
    if (primary === "" || byPath.has(primary)) return null;
    byPath.set(primary, workspace);
    list.push(workspace);
    return workspace;
  };

  // ① 原生工作区：主根 = 该工作区 path（与宿主 workspace.path 同语义）
  for (const item of native ?? []) {
    const path = normalizeDir(item?.path ?? "");
    if (path === "") continue;
    const matched = yamlByPath.get(canonicalPath(path)) ?? null;
    const roots = [{ path, mode: "rw" }];
    // 同一主根上 YAML 声明的额外根，按声明顺序追加（主根永远在前）。
    // 去重按物理路径：/tmp 与 /private/tmp、~ 软链写出的同一目录不能变成两行。
    const seen = new Set([canonicalPath(path)]);
    for (const root of matched?.roots ?? []) {
      const extra = normalizeDir(root?.path ?? "");
      const key = canonicalPath(extra);
      if (extra === "" || key === "" || seen.has(key)) continue;
      seen.add(key);
      roots.push({ path: extra, mode: root?.mode === "ro" ? "ro" : "rw" });
    }
    push({
      id: matched?.id ?? item.nativeId,
      name: item.name,
      nativeId: item.nativeId,
      origin: matched === null ? "native" : "native+yaml",
      sessionIds: Array.isArray(item.sessionIds) ? [...item.sessionIds] : [],
      roots,
    });
  }

  // ② 只在 YAML 里声明、且原生没有同 path 实体的工作区（兼容手工配置）
  for (const workspace of yaml ?? []) {
    const primary = canonicalPath(primaryRootOf(workspace));
    if (primary === "" || byPath.has(primary)) continue;
    push({
      id: workspace.id,
      name: typeof workspace.name === "string" && workspace.name.trim() !== "" ? workspace.name : workspace.id,
      nativeId: null,
      origin: "yaml",
      sessionIds: [],
      roots: (workspace.roots ?? []).map((root) => ({ path: normalizeDir(root.path), mode: root?.mode === "ro" ? "ro" : "rw" })),
    });
  }

  // ③ 覆盖层（新增根 / mode 改写的唯一持久层），按 id 对齐；原生的 sessionIds 不参与写入。
  // declaredRoots 保留「声明根」原件：setMode/removeRoot 需要它来重新叠覆盖层（否则会把手动根误标 registry）。
  return list.map((workspace) => ({
    ...workspace,
    declaredRoots: workspace.roots.map((root) => ({ ...root })),
    roots: mergeWorkspaceRoots(workspace, manual?.get(workspace.id) ?? []),
  }));
}

/**
 * 找一条根记录所属的工作区 id（用于 setmode/remove 定位）。
 * 先按合并后的最长前缀匹配，再退回覆盖层里显式登记过该路径的工作区。
 * @returns {string|null}
 */
export function workspaceIdOfRoot(mergedWorkspaces, map, path) {
  const dir = normalizeDir(path);
  if (dir === "") return null;
  let best = null;
  let bestLen = -1;
  for (const workspace of mergedWorkspaces ?? []) {
    for (const root of workspace.roots ?? []) {
      if (root.path === dir && root.path.length > bestLen) {
        best = workspace.id;
        bestLen = root.path.length;
      }
    }
  }
  if (best !== null) return best;
  for (const [id, roots] of map ?? []) {
    if ((roots ?? []).some((root) => root.path === dir)) return id;
  }
  return null;
}
