// 工作区注册表：~/.dsh/workspaces/workspaces.yaml（DSH_WORKSPACES_REGISTRY 可覆盖）。
// 职责边界：本模块只做「读取 + 归一 + 校验」，不碰 sandbox、不写盘（纯函数可单测）。
//
// 文件格式（v1）：
//   version: 1
//   workspaces:
//     - id: eco                      # 唯一、kebab-case，作为抽屉里的段 id
//       name: 生态设计项目            # 展示名，缺省回退 id
//       roots:
//         - path: /abs/path          # 物理绝对路径（支持 ~ 与 $HOME 展开）
//           mode: rw                 # rw | ro，缺省 rw；ro 只登记不授予
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import { loadYaml } from "./sdk.js";

/** 注册表文件位置（测试可用 env 重定向）。 */
export function registryPath() {
  return process.env.DSH_WORKSPACES_REGISTRY ?? join(homedir(), ".dsh/workspaces/workspaces.yaml");
}

/** 展开 ~ 与 $HOME；非字符串返回空串。 */
export function expandPath(input) {
  if (typeof input !== "string") return "";
  const trimmed = input.trim();
  if (trimmed === "") return "";
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  return trimmed.replace(/^\$HOME(?=\/|$)/, homedir());
}

const ROOT_MODES = new Set(["rw", "ro"]);

/**
 * 归一化注册表（纯函数）。
 * @param {unknown} raw - YAML 解析后的原始对象。
 * @returns {{version: number, workspaces: Array<{id: string, name: string, roots: Array<{path: string, mode: "rw"|"ro"}>}>, errors: string[]}}
 */
export function normalizeRegistry(raw) {
  const errors = [];
  const workspaces = [];
  const seenIds = new Set();

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { version: 1, workspaces, errors: ["注册表根必须是对象（含 workspaces 数组）"] };
  }

  const version = Number.isInteger(raw.version) ? raw.version : 1;
  if (version !== 1) errors.push(`不支持的 version: ${raw.version}（当前仅支持 1）`);

  const list = raw.workspaces;
  if (list !== undefined && !Array.isArray(list)) {
    return { version, workspaces, errors: [...errors, "workspaces 必须是数组"] };
  }

  for (const [index, item] of (list ?? []).entries()) {
    const where = `workspaces[${index}]`;
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      errors.push(`${where} 必须是对象`);
      continue;
    }
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (id === "") {
      errors.push(`${where}.id 缺失或为空`);
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`${where}.id 重复: ${id}`);
      continue;
    }
    seenIds.add(id);

    const name = typeof item.name === "string" && item.name.trim() !== "" ? item.name.trim() : id;
    const roots = [];
    const rawRoots = Array.isArray(item.roots) ? item.roots : [];
    if (!Array.isArray(item.roots)) errors.push(`${where}.roots 缺失或非数组`);

    for (const [rootIndex, root] of rawRoots.entries()) {
      const at = `${where}.roots[${rootIndex}]`;
      const candidate = typeof root === "string" ? root : root?.path;
      const path = normalize(expandPath(candidate));
      if (path === "") {
        errors.push(`${at}.path 缺失或为空`);
        continue;
      }
      if (!isAbsolute(path)) {
        errors.push(`${at}.path 必须是物理绝对路径: ${path}`);
        continue;
      }
      const rawMode = typeof root === "object" && root !== null ? root.mode : undefined;
      const mode = rawMode === undefined ? "rw" : String(rawMode);
      if (!ROOT_MODES.has(mode)) {
        errors.push(`${at}.mode 只接受 rw | ro: ${mode}`);
        continue;
      }
      if (roots.some((r) => r.path === path)) {
        errors.push(`${at}.path 与本工作区内其它根重复: ${path}`);
        continue;
      }
      roots.push({ path, mode });
    }

    workspaces.push({ id, name, roots });
  }

  return { version, workspaces, errors };
}

/**
 * 读取并归一化注册表。文件不存在 → 空注册表 + 提示（不抛错，插件必须能在未配置时正常加载）。
 * @returns {{ok: boolean, path: string, exists: boolean, version: number, workspaces: object[], errors: string[]}}
 */
export function loadRegistry() {
  const path = registryPath();
  const exists = existsSync(path);
  if (!exists) {
    return { ok: true, path, exists: false, version: 1, workspaces: [], errors: [] };
  }
  let raw;
  try {
    raw = loadYaml().parse(readFileSync(path, "utf8"));
  } catch (error) {
    return { ok: false, path, exists: true, version: 1, workspaces: [], errors: [`解析失败: ${error?.message ?? error}`] };
  }
  const normalized = normalizeRegistry(raw);
  return { ok: normalized.errors.length === 0, path, exists: true, ...normalized };
}

/** 所有 mode=rw 的根（去重后扁平列表），作为待授予集合。 */
export function writableRoots(registry) {
  const out = [];
  const seen = new Set();
  for (const workspace of registry?.workspaces ?? []) {
    for (const root of workspace.roots ?? []) {
      if (root.mode !== "rw") continue;
      if (seen.has(root.path)) continue;
      seen.add(root.path);
      out.push({ path: root.path, workspaceId: workspace.id });
    }
  }
  return out;
}
