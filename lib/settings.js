// v0.4 工作区设置覆盖层：目前只有一项「子代理是否继承工作区授权」。
//
// 文件：~/.dsh/workspaces/settings.yaml（DSH_WORKSPACES_SETTINGS 可覆盖）
//   version: 1
//   subagentInherit: true          # 全局默认（默认 true = 继承）
//   workspaces:
//     - id: ai-unified
//       subagentInherit: false     # 按工作区关闭
//
// 语义：子代理（session.header.origin === 'subagent'）出现时，若其所属工作区允许继承，
// 则自动把该工作区的 rw 根授予它；关掉后新子代理不再自动获得，已授的也不回收（回收需显式撤权）。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { loadYaml } from "./sdk.js";

/** 设置文件位置（测试可用 env 重定向）。 */
export function settingsPath() {
  return process.env.DSH_WORKSPACES_SETTINGS ?? join(homedir(), ".dsh/workspaces/settings.yaml");
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 归一化设置（纯函数）：脏数据收敛成 {version, subagentInherit, workspaces, errors}，不抛错。
 * @param {unknown} raw
 * @returns {{version: number, subagentInherit: boolean, workspaces: Map<string, {subagentInherit?: boolean}>, errors: string[]}}
 */
export function normalizeSettings(raw) {
  const errors = [];
  const workspaces = new Map();
  let version = 1;
  let subagentInherit = true;
  if (raw !== null && raw !== undefined) {
    if (!isPlainObject(raw)) {
      errors.push("settings 顶层应是对象");
    } else {
      if (typeof raw.version === "number" && Number.isFinite(raw.version)) version = raw.version;
      if (typeof raw.subagentInherit === "boolean") subagentInherit = raw.subagentInherit;
      const list = Array.isArray(raw.workspaces) ? raw.workspaces : [];
      for (const item of list) {
        if (!isPlainObject(item) || typeof item.id !== "string" || item.id.trim() === "") {
          errors.push("workspaces 条目缺少 id");
          continue;
        }
        const entry = {};
        if (typeof item.subagentInherit === "boolean") entry.subagentInherit = item.subagentInherit;
        if (Object.keys(entry).length > 0) workspaces.set(item.id, entry);
      }
    }
  }
  return { version, subagentInherit, workspaces, errors };
}

/** 读设置（文件缺失 = 全默认；解析失败不抛，errors 上报）。 */
export function readSettings(file) {
  const target = file ?? settingsPath();
  if (!existsSync(target)) return { path: target, exists: false, ...normalizeSettings(null) };
  try {
    const yaml = loadYaml();
    const parsed = yaml.parse(readFileSync(target, "utf8"));
    return { path: target, exists: true, ...normalizeSettings(parsed) };
  } catch (error) {
    return { path: target, exists: true, ...normalizeSettings(null), errors: [`读取失败：${error?.message ?? error}`] };
  }
}

/** 归一数据 → 可写对象。 */
export function toRawSettings(normalized) {
  const workspaces = [];
  for (const [id, entry] of normalized.workspaces ?? []) {
    if (typeof entry?.subagentInherit === "boolean") workspaces.push({ id, subagentInherit: entry.subagentInherit });
  }
  return { version: 1, subagentInherit: normalized.subagentInherit !== false, workspaces };
}

/** 原子写（临时文件 + rename），失败返回 {ok:false}，不抛。 */
export function writeSettings(normalized, file) {
  const target = file ?? settingsPath();
  try {
    const yaml = loadYaml();
    mkdirSync(dirname(target), { recursive: true });
    const text = yaml.stringify(toRawSettings(normalized));
    const tmp = `${target}.tmp-${process.pid}`;
    writeFileSync(tmp, text, "utf8");
    renameSync(tmp, target);
    return { ok: true, path: target };
  } catch (error) {
    return { ok: false, path: target, error: `写入失败：${error?.message ?? error}` };
  }
}

/**
 * 设置一条工作区覆盖（纯函数，返回新 Map，不改入参）。
 * @param {Map<string, {subagentInherit?: boolean}>} workspaces
 * @param {string} id
 * @param {boolean} enabled
 */
export function upsertInherit(workspaces, id, enabled) {
  const next = new Map(workspaces);
  next.set(id, { ...(next.get(id) ?? {}), subagentInherit: enabled === true });
  return next;
}

/** 生效的子代理继承开关（工作区覆盖 > 全局）。 */
export function effectiveInherit(settings, workspaceId) {
  const override = workspaceId === null || workspaceId === undefined ? undefined : settings?.workspaces?.get(workspaceId)?.subagentInherit;
  if (typeof override === "boolean") return override;
  return settings?.subagentInherit !== false;
}
