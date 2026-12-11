// dsh-workspaces bundle — Host 半区装配（v0.2：自动授予 + 状态面 + 探针）。
//
// Loader 插件契约：export function apply(ctx, config) + export const inject
// （ctx.<service> 未声明 inject 会 application:failed："cannot get property X without inject"）。
//
// v0.2 装配内容：
//   1) 会话级自动授予：每个 agent/created 的会话，按其 cwd 解析出所属工作区，
//      把该工作区的 rw 根用 sandboxPolicy.registerWritableRoot(session, dir) 授予（唯一执行面）；
//   2) ws_workspace 工具（status / grant / revoke 三动作）+ ws_status 只读别名；
//   3) 路由 /api/dsh-workspaces/{status,registry,path,grant,revoke}，供 client 半区（胶囊/抽屉）读取；
//   4) P0 探针（闸门开启时）共享同一 ctx。
//
// 关键约束（P0 实测）：授予绑定会话对象、进程 spawn 时固定、撤销即时、resume/子 agent 不继承。
// 因此这里对「每个新会话」都重新授予；已持有则不重复注册（grantRoot 内部幂等）。
import { loadRegistry, registryPath } from "./lib/manifest.js";
import { listGrants, grantRoot, revokeRoot } from "./lib/grants.js";
import { buildActive, normalizeDir } from "./lib/active.js";
import { registerRoutes } from "./lib/routes.js";
import { guardAddPath } from "./lib/safety.js";
import { apply as applyProbe, probeEnabled } from "./probe/index.js";

export const name = "dsh-workspaces";
export const inject = ["tools", "connection"];

/**
 * 宽容读服务：未 inject 时 ctx.<key> 会抛错。
 * 授予是核心能力，但宿主缺 sandboxPolicy 时应「报告缺失」而不是让整个插件装配失败
 * （与探针同一条纪律，见 docs/DESIGN.md 决策 3）。
 */
function readService(ctx, key) {
  try {
    const direct = ctx?.[key];
    if (direct !== undefined && direct !== null) return direct;
  } catch {
    /* 未 inject，落到反射读取 */
  }
  try {
    return ctx?.get?.(key);
  } catch {
    return undefined;
  }
}

/** 渲染 ws_workspace / ws_status 的文本视图（纯函数，便于核对格式）。 */
export function renderStatus(value) {
  const lines = [];
  const active = value?.active ?? {};
  const rootCount = (active.expected ?? []).length + (active.readonly ?? []).length;
  lines.push(`${value?.ok ? "✅" : "⚠️"} dsh-workspaces v0.2`);
  lines.push(`注册表: ${value?.registryPath}${value?.registryExists ? "" : "（尚未创建）"}`);
  lines.push(
    active.workspaceId === null || active.workspaceId === undefined
      ? `当前工作区: 未匹配（cwd=${active.cwd ?? "未知"}）`
      : `当前工作区: ${active.workspaceId} · ${active.workspaceName}（${rootCount} 根，匹配方式 ${active.matchedBy}）`,
  );
  for (const root of active.expected ?? []) {
    const held = (active.granted ?? []).some((item) => item.path === root.path);
    lines.push(`  ${held ? "✅" : "⛔"} RW ${root.path}${root.exists ? "" : "（目录不存在）"}${held ? "" : " ← 待授予"}`);
  }
  for (const root of active.readonly ?? []) lines.push(`  ℹ️ RO ${root.path}${root.exists ? "" : "（目录不存在）"}`);
  for (const item of active.extra ?? []) lines.push(`  ➕ 额外 ${item.path}（不在注册表内）`);
  const missing = (active.missing ?? []).length;
  lines.push(
    missing === 0
      ? `授予状态: ${(active.expected ?? []).length} 根全部已授予${(active.extra ?? []).length > 0 ? `，另有 ${active.extra.length} 个额外根` : ""}`
      : `授予状态: ${missing} 根未授予（lost）→ 用 action=grant 重新授予`,
  );
  if ((value?.errors ?? []).length > 0) lines.push(`注册表问题: ${value.errors.join("；")}`);
  return [{ type: "text", text: lines.join("\n") }];
}

export function apply(ctx) {
  /** agent/created 捕获的最近活跃根 Agent（工具未带 exec.agent 时的兜底）。 */
  let bound;
  const known = new Map(); // sessionId -> { session, workspaceId }（仅用于诊断，WeakMap 语义在 ledger 里）
  const services = () => ({ sandboxPolicy: readService(ctx, "sandboxPolicy") });

  /** 只读快照：注册表 + 当前会话持有情况 + active 块。 */
  const snapshot = (session) => {
    const registry = loadRegistry();
    const granted = session === undefined || session === null ? [] : listGrants(session);
    const active = buildActive({ workspaces: registry.workspaces, session, granted });
    const expectedRw = new Set(active.expected.map((root) => root.path));
    const grantedPaths = new Set(granted.map((item) => item.path));
    return {
      ok: registry.errors.length === 0,
      registryPath: registry.path,
      registryExists: registry.exists,
      workspaces: registry.workspaces,
      errors: registry.errors,
      session: session === undefined || session === null ? null : { id: session.header?.id ?? null, cwd: session.header?.cwd ?? null },
      grants: granted,
      diff: {
        toGrant: active.missing.map((path) => ({ path })),
        already: [...expectedRw].filter((path) => grantedPaths.has(path)).map((path) => ({ path })),
        extra: active.extra,
      },
      active,
      updatedAt: new Date().toISOString(),
    };
  };

  /**
   * 给会话授予其所属工作区的全部 rw 根。
   * @returns {{granted: Array<{path: string, duplicate?: boolean}>, failed: Array<{path: string, error: string}>, active: object}}
   */
  const ensureFor = (session, options = {}) => {
    const source = options.source ?? "auto";
    const empty = { granted: [], failed: [], active: buildActive({ workspaces: [], session, granted: [] }) };
    if (session === undefined || session === null || typeof session !== "object") {
      return { ...empty, failed: [{ path: "", error: "缺少活跃 Session 对象（授予必须绑定会话）" }] };
    }
    const registry = loadRegistry();
    const before = buildActive({ workspaces: registry.workspaces, session, granted: listGrants(session) });
    if (before.workspaceId === null) return { ...empty, active: before };

    const only = typeof options.only === "string" && options.only.trim() !== "" ? normalizeDir(options.only) : null;
    const targets = only === null ? before.expected : before.expected.filter((root) => root.path === only);
    if (only !== null && targets.length === 0) {
      return { granted: [], failed: [{ path: only, error: "该路径不是当前工作区的 rw 根（或不在注册表内）" }], active: before };
    }

    const granted = [];
    const failed = [];
    for (const root of targets) {
      const result = grantRoot(services(), session, root.path, { label: before.workspaceName, source });
      if (result.ok) granted.push({ path: result.path, ...(result.duplicate ? { duplicate: true } : {}) });
      else failed.push({ path: result.path, error: result.error ?? "未知原因" });
    }
    const after = buildActive({ workspaces: registry.workspaces, session, granted: listGrants(session) });
    return { granted, failed, active: after };
  };

  const revoke = (session, path) => {
    const target = normalizeDir(path);
    if (target === "") return { ok: false, path: target, error: "缺少 path" };
    const result = revokeRoot(session, target, "manual");
    return { ...result, active: buildActive({ workspaces: loadRegistry().workspaces, session, granted: listGrants(session) }) };
  };

  /**
   * 主动批准一个任意目录（GUI「添加目录」用它）：本会话级授权，不写注册表。
   * 与 ensureFor 共用 grantRoot 执行面，区别只在来源：先过 safety 闸门，再以 source=manual 登记。
   */
  const addManual = (session, inputPath) => {
    const guard = guardAddPath(inputPath);
    if (!guard.ok) return { ok: false, path: "", error: guard.error };
    try {
      const result = grantRoot(services(), session, guard.path, { label: "手动批准", source: "manual" });
      return {
        ok: result.ok === true,
        path: guard.path,
        error: result.ok === true ? null : (result.error ?? "授予失败"),
        active: buildActive({ workspaces: loadRegistry().workspaces, session, granted: listGrants(session) }),
      };
    } catch (error) {
      return { ok: false, path: guard.path, error: `内部异常：${error?.message ?? error}` };
    }
  };

  const resolveSession = (exec) => {
    const fromExec = exec?.agent?.session;
    if (fromExec !== undefined && fromExec !== null) return fromExec;
    return bound?.session;
  };

  const disposeEvents = ctx.on("agent/created", ({ agent, source }) => {
    const session = agent?.session;
    if (session === undefined || session === null) return;
    const isRoot = session.header?.origin !== "subagent";
    if (isRoot) {
      const previous = bound?.session;
      bound = { session, origin: source ?? "root" };
      // 根 Agent 切换（多窗口/新会话）不算歧义：以最新的活跃会话为准。
      if (previous !== undefined && previous !== session) known.delete(previous.header?.id);
    }
    known.set(session.header?.id ?? String(Math.random()), { session, at: new Date().toISOString() });
    // 自动授予：每个新会话各自重新授予（P0 实测：授权不继承）。
    try {
      const result = ensureFor(session, { source: "auto" });
      if (result.failed.length > 0) {
        console.warn(`[dsh-workspaces] 自动授予部分失败（${result.failed.length}）：${result.failed.map((item) => `${item.path}: ${item.error}`).join("；")}`);
      }
    } catch (error) {
      console.warn(`[dsh-workspaces] 自动授予异常：${error?.message ?? error}`);
    }
  });

  const toolOutput = {
    schema: {
      type: "object",
      properties: {
        ok: { type: "boolean" },
        action: { type: "string" },
        registryPath: { type: "string" },
        active: { type: "object" },
        granted: { type: "array" },
        failed: { type: "array" },
        errors: { type: "array" },
      },
    },
    render: (_args, value) => renderStatus(value),
  };

  const disposeTool = ctx.tools.register({
    name: "ws_workspace",
    description:
      "工作区与可写根管理。action=status 读取当前工作区、各根与授予状态；action=grant 把当前工作区的 rw 根授予本会话（= 重新授予 / 修复 lost）；" +
      "action=revoke 撤销某个根（需 path）。授予只对本会话生效，resume 与子 agent 需重新授予。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["status", "grant", "revoke"], description: "缺省 status" },
        path: { type: "string", description: "action=revoke 时必填：要撤销的绝对路径" },
      },
    },
    output: toolOutput,
    execute: async (args, exec) => {
      const action = typeof args?.action === "string" ? args.action : "status";
      const session = resolveSession(exec);
      try {
        if (action === "grant") {
          const result = ensureFor(session, { source: "tool" });
          return { ...snapshot(session), action, granted: result.granted, failed: result.failed };
        }
        if (action === "revoke") {
          const result = revoke(session, args?.path);
          return { ...snapshot(session), action, revoked: { ok: result.ok, path: result.path, error: result.error ?? null } };
        }
        return { ...snapshot(session), action: "status" };
      } catch (error) {
        return { ok: false, action, registryPath: registryPath(), registryExists: false, active: {}, errors: [`内部异常：${error?.message ?? error}`] };
      }
    },
  });

  // v0.1 兼容别名：只读状态（旧的 ws_status 提示词仍可用）。
  const disposeAlias = ctx.tools.register({
    name: "ws_status",
    description: "只读别名：等价于 ws_workspace(action=status)。读取工作区注册表与当前会话已授予的可写根。",
    parameters: {},
    output: toolOutput,
    execute: async (_args, exec) => snapshot(resolveSession(exec)),
  });

  const disposeRoutes = registerRoutes(ctx, {
    getBound: () => bound,
    snapshot,
    ensureFor,
    revoke,
    addManual,
    resolveSession,
  });

  // P0 探针：闸门开才装配（零副作用保持）；与主插件共享同一个 ctx，便于读 sandboxPolicy。
  const disposeProbe = probeEnabled() ? applyProbe(ctx) : undefined;

  return () => {
    for (const dispose of [disposeProbe, disposeAlias, disposeTool, disposeRoutes, disposeEvents]) {
      try {
        dispose?.();
      } catch {
        /* 卸载期忽略 */
      }
    }
  };
}
