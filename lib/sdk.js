// 依赖解析器：宿主 Loader 环境与裸 node（测试/smoke）双环境可用。
// 契约来源：@local/agent-bridge/lib/sdk.js（同环境实测结论）——
//   - 工作区 link: 包的物理路径不在 node_modules 链上，裸标识符解析会失败；
//     从 $DSH_PROFILE_DIR/node_modules（默认 ~/.dsh/profiles/desktop/node_modules）
//     建 createRequire 基点可稳定解析（与 bridge.mjs require("yaml") 的既有做法一致）。
// 解析顺序：自身包目录链 → profile node_modules 链 → 父目录链；都失败则抛错（fail-closed，不硬编）。
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 部署 profile 的 node_modules 根（DSH_PROFILE_DIR 可覆盖，便于测试与多 profile）。 */
export function profileNodeModules() {
  return join(process.env.DSH_PROFILE_DIR ?? join(homedir(), ".dsh/profiles/desktop"), "node_modules");
}

function resolveFrom(base, specifier) {
  try {
    return createRequire(join(base, "_resolver_probe.js")).resolve(specifier);
  } catch {
    return undefined;
  }
}

const cache = new Map();

/** 同步加载一个可 require(ESM) 的包导出；带缓存。 */
export function loadPackage(specifier) {
  const hit = cache.get(specifier);
  if (hit) return hit;
  const resolved =
    resolveFrom(HERE, specifier) ??
    resolveFrom(profileNodeModules(), specifier) ??
    resolveFrom(join(HERE, ".."), specifier);
  if (resolved === undefined) {
    throw new Error(`dsh-workspaces: cannot resolve "${specifier}"（自身包链与 ${profileNodeModules()} 均未命中，fail-closed）`);
  }
  const mod = createRequire(resolved)(resolved);
  cache.set(specifier, mod);
  return mod;
}

/** yaml（与 DSH 同款）：parse / parseDocument / stringify。 */
export function loadYaml() {
  return loadPackage("yaml");
}
