// dsh-workspaces bundle — Host 半区装配（v0.1：注册表 + 状态面 + 探针）。
//
// Loader 插件契约：export function apply(ctx, config) + export const inject
// （ctx.<service> 未声明 inject 会 application:failed："cannot get property X without inject"）。
//
// v0.1 装配内容：
//   1) ws_status 工具：注册表（~/.dsh/workspaces/workspaces.yaml）解析结果 + 当前会话已授予的可写根 + 差异；
//   2) 只读路由 /api/dsh-workspaces/{status,registry,path}（供抽屉读取）；
//   3) 无写盘、无授予：可写根授予（registerWritableRoot）属 P1，待 P0 探针结论后接入。
//
// 探针随主插件装配（单入口）：闸门（DSH_WORKSPACES_PROBE=1 或 ~/.dsh/workspaces/probe.on）
// 关闭时零副作用（不注册工具、不监听事件）。曾尝试在 cordis.patch.yml 里用
// `@local/dsh-workspaces/probe` 作为第二个 plugin 名，但那依赖「bundle patch 的 name 支持
// 包子路径解析」这一未经验证的假设；一旦解析失败会让整张组合表装配报错，风险不对称，故合并为单入口。
import { loadRegistry, registryPath } from "./lib/manifest.js";
import { listGrants, diffGrants } from "./lib/grants.js";
import { registerRoutes } from "./lib/routes.js";
import { apply as applyProbe, probeEnabled } from "./probe/index.js";

export const name = "dsh-workspaces";
export const inject = ["tools", "connection"];

/** 渲染 ws_status（纯函数，便于核对格式）。 */
export function renderStatus(value) {
  const lines = [];
  lines.push(`${value?.ok ? "✅" : "⚠️"} dsh-workspaces 状态`);
  lines.push(`注册表: ${value?.registryPath}${value?.registryExists ? "" : "（尚未创建）"}`);
  const workspaces = value?.workspaces ?? [];
  if (workspaces.length === 0) {
    lines.push("工作区: （空）");
  } else {
    lines.push(`工作区: ${workspaces.length} 个`);
    for (const workspace of workspaces) {
      lines.push(`  - ${workspace.id} · ${workspace.name}`);
      for (const root of workspace.roots ?? []) lines.push(`      ${root.mode === "rw" ? "RW" : "RO"} ${root.path}`);
    }
  }
  const grants = value?.grants ?? [];
  lines.push(grants.length === 0 ? "当前会话已授予: （空 —— 新会话/恢复的会话默认没有任何额外可写根）" : `当前会话已授予: ${grants.length} 个（${grants.map((g) => g.path).join(", ")}）`);
  const diff = value?.diff ?? { toGrant: [], already: [], extra: [] };
  lines.push(`差异: 待授予 ${diff.toGrant.length} · 已授予 ${diff.already.length} · 额外 ${diff.extra.length}`);
  if ((value?.errors ?? []).length > 0) lines.push(`注册表问题: ${value.errors.join("；")}`);
  return [{ type: "text", text: lines.join("\n") }];
}

export function apply(ctx) {
  /** agent/created 捕获的最近活跃根 Agent（用于把状态绑定到当前会话）。 */
  let bound;
  let rootAgents = 0;
  const disposeEvents = ctx.on("agent/created", ({ agent, source }) => {
    const session = agent?.session;
    if (session === undefined || session === null) return;
    if (session.header?.origin === "subagent") return;
    rootAgents += 1;
    bound = { session, origin: source ?? "root", ambiguous: rootAgents > 1 };
  });

  const getBound = () => bound;

  const disposeTool = ctx.tools.register({
    name: "ws_status",
    description:
      "读取 DSH Workspaces 注册表（~/.dsh/workspaces/workspaces.yaml）与当前会话已授予的可写根，输出工作区/根/差异表。" +
      "只读：不授予、不写盘。授予动作属 P1，当前由 ws_probe 探针在会话内临时验证。",
    parameters: {},
    output: {
      schema: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          registryPath: { type: "string" },
          registryExists: { type: "boolean" },
          workspaces: { type: "array" },
          errors: { type: "array" },
        },
      },
      render: (_args, value) => renderStatus(value),
    },
    execute: async () => {
      try {
        const registry = loadRegistry();
        const session = bound?.session;
        const grants = session === undefined || session === null ? [] : listGrants(session);
        return {
          ok: registry.errors.length === 0,
          registryPath: registry.path,
          registryExists: registry.exists,
          workspaces: registry.workspaces,
          errors: registry.errors,
          session: session === undefined || session === null ? null : { id: session.header?.id ?? null, cwd: session.header?.cwd ?? null },
          grants,
          diff: diffGrants(registry, grants),
          note: `注册表路径：${registryPath()}`,
        };
      } catch (error) {
        return { ok: false, registryPath: registryPath(), registryExists: false, workspaces: [], errors: [`内部异常：${error?.message ?? error}`] };
      }
    },
  });

  const disposeRoutes = registerRoutes(ctx, getBound);

  // P0 探针：闸门开才装配（零副作用保持）；与主插件共享同一个 ctx，便于读 sandboxPolicy。
  const disposeProbe = probeEnabled() ? applyProbe(ctx) : undefined;

  return () => {
    for (const dispose of [disposeProbe, disposeTool, disposeRoutes, disposeEvents]) {
      try {
        dispose?.();
      } catch {
        /* 卸载期忽略 */
      }
    }
  };
}
