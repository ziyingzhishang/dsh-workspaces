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
import { readManual, writeManual, mergeWorkspaces, mergeWorkspaceRoots, upsertRoot, dropRoot, workspaceIdOfRoot } from "./lib/roots.js";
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
  lines.push(`${value?.ok ? "✅" : "⚠️"} dsh-workspaces v0.3`);
  lines.push(`注册表: ${value?.registryPath}${value?.registryExists ? "" : "（尚未创建）"}`);
  lines.push(
    active.workspaceId === null || active.workspaceId === undefined
      ? `当前工作区: 未匹配（cwd=${active.cwd ?? "未知"}）`
      : `当前工作区: ${active.workspaceId} · ${active.workspaceName}（${rootCount} 根，匹配方式 ${active.matchedBy}）`,
  );
  const rows = active.roots ?? [
    ...(active.expected ?? []).map((root) => ({ ...root, mode: "rw", granted: (active.granted ?? []).some((item) => item.path === root.path) })),
    ...(active.readonly ?? []).map((root) => ({ ...root, mode: "ro", granted: true })),
  ];
  for (const root of rows) {
    const tag = root.mode === "ro" ? "RO" : "RW";
    const mark = root.mode === "ro" ? "ℹ️" : root.granted ? "✅" : "⛔";
    const source = root.source === "manual" ? "（新增）" : "";
    lines.push(`  ${mark} ${tag} ${root.path}${source}${root.exists ? "" : "（目录不存在）"}${root.mode === "rw" && !root.granted ? " ← 待授予" : ""}`);
  }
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

  /** 注册表 ∪ 覆盖层（v0.3：根为 {path, mode} 一等实体）。 */
  const merged = () => {
    const registry = loadRegistry();
    const manual = readManual();
    return { registry, manual, workspaces: mergeWorkspaces(registry.workspaces, manual.map) };
  };

  /** 只读快照：注册表 + 覆盖层 + 当前会话持有情况 + active 块。 */
  const snapshot = (session) => {
    const { registry, manual, workspaces } = merged();
    const granted = session === undefined || session === null ? [] : listGrants(session);
    const active = buildActive({ workspaces, session, granted });
    const expectedRw = new Set(active.expected.map((root) => root.path));
    const grantedPaths = new Set(granted.map((item) => item.path));
    return {
      ok: registry.errors.length === 0,
      registryPath: registry.path,
      registryExists: registry.exists,
      workspaces: registry.workspaces,
      manualPath: manual.path,
      manualExists: manual.exists,
      manualErrors: manual.errors,
      manualOverlayCount: [...manual.map.values()].reduce((sum, roots) => sum + roots.length, 0),
      errors: [...registry.errors, ...manual.errors],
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
    const { workspaces } = merged();
    const before = buildActive({ workspaces, session, granted: listGrants(session) });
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
    const after = buildActive({ workspaces, session, granted: listGrants(session) });
    return { granted, failed, active: after };
  };

  /** v0.3：撤销 = 切换为只读（根行保留，覆盖层持久化 mode=ro）。 */
  const revoke = (session, path) => setMode(session, path, "ro");

  /** 解析某个根属于哪个工作区（合并后最长前缀优先）；workspace 取注册表原始对象，供合并覆盖层。 */
  const locate = (path) => {
    const { registry, manual, workspaces } = merged();
    const id = workspaceIdOfRoot(workspaces, manual.map, path);
    const workspace = id === null ? null : registry.workspaces.find((item) => item.id === id) ?? null;
    return { id, workspace, manual };
  };

  /**
   * 切换根的读写模式（写覆盖层，持久化）。
   * @param {object} session
   * @param {string} path
   * @param {"rw"|"ro"} mode
   */
  const setMode = (session, path, mode) => {
    const target = normalizeDir(path);
    const nextMode = mode === "ro" ? "ro" : "rw";
    if (target === "") return { ok: false, path: target, error: "缺少 path" };
    if (mode !== "rw" && mode !== "ro") return { ok: false, path: target, error: `mode 只能是 rw/ro（收到 ${mode}）` };
    const { id, workspace, manual } = locate(target);
    if (id === null || workspace === null) return { ok: false, path: target, error: "该路径不属于任何工作区根，无法切换模式" };
    const before = mergeWorkspaceRoots(workspace, manual.map.get(id) ?? []);
    const root = before.find((item) => item.path === target);
    if (root === undefined) return { ok: false, path: target, error: "该路径不是当前工作区的根（先添加，再切换模式）" };
    if (root.source === "registry" && root.mode === nextMode && !root.overridden) {
      // 仍是覆盖层没有覆盖过的声明根且模式相同：无需写盘，但 rw 需要确保已授予。
      const granted = nextMode === "rw" ? grantRoot(services(), session, target, { label: workspace.name, source: "manual" }) : { ok: true };
      return {
        ok: granted.ok === true,
        path: target,
        mode: nextMode,
        changed: false,
        error: granted.ok === true ? null : (granted.error ?? "授予失败"),
        active: buildActive({ workspaces: merged().workspaces, session, granted: listGrants(session) }),
      };
    }
    if (root.mode === nextMode) {
      return {
        ok: true,
        path: target,
        mode: nextMode,
        changed: false,
        error: null,
        active: buildActive({ workspaces: merged().workspaces, session, granted: listGrants(session) }),
      };
    }

    const written = writeManual({ version: manual.version ?? 1, map: upsertRoot(manual.map, id, target, nextMode) });
    if (!written.ok) return { ok: false, path: target, error: written.error };
    const applied = nextMode === "rw" ? grantRoot(services(), session, target, { label: workspace.name, source: "manual" }) : revokeRoot(session, target, "manual");
    if (applied.ok !== true) {
      // 执行面失败 → 覆盖层回滚，保持账本与根集合一致。
      writeManual({ version: manual.version ?? 1, map: manual.map });
      return { ok: false, path: target, error: applied.error ?? "授予/撤销失败（已回滚覆盖层）" };
    }
    return {
      ok: true,
      path: target,
      mode: nextMode,
      changed: true,
      error: null,
      active: buildActive({ workspaces: merged().workspaces, session, granted: listGrants(session) }),
    };
  };

  /** 移除一个根（仅覆盖层新增根）：删覆盖层条目 + 撤销授予；声明根不可移除。 */
  const removeRoot = (session, path) => {
    const target = normalizeDir(path);
    if (target === "") return { ok: false, path: target, error: "缺少 path" };
    const { id, workspace, manual } = locate(target);
    if (id === null || workspace === null) return { ok: false, path: target, error: "该路径不属于任何工作区根" };
    const mergedRoots = mergeWorkspaceRoots(workspace, manual.map.get(id) ?? []);
    const root = mergedRoots.find((item) => item.path === target);
    if (root === undefined) return { ok: false, path: target, error: "该路径不是当前工作区的根" };
    if (root.source !== "manual") {
      return { ok: false, path: target, error: "这是注册表声明的根，不能移除；可切换为只读（R）" };
    }
    const written = writeManual({ version: manual.version ?? 1, map: dropRoot(manual.map, id, target) });
    if (!written.ok) return { ok: false, path: target, error: written.error };
    revokeRoot(session, target, "manual");
    return { ok: true, path: target, removed: true, error: null, active: buildActive({ workspaces: merged().workspaces, session, granted: listGrants(session) }) };
  };

  /**
   * 主动批准一个任意目录（GUI「添加目录」用它）：本会话级授权，不写注册表。
   * 与 ensureFor 共用 grantRoot 执行面，区别只在来源：先过 safety 闸门，再以 source=manual 登记。
   */
  const addManual = (session, inputPath) => {
    const guard = guardAddPath(inputPath);
    if (!guard.ok) return { ok: false, path: "", error: guard.error };
    try {
      // 新增根的归属 = 当前活跃工作区（按会话 cwd 解析），而不是路径本身（它还不是任何根）。
      const { workspaces, manual } = merged();
      const active = buildActive({ workspaces, session, granted: listGrants(session) });
      const id = active.workspaceId;
      const workspace = id === null ? null : workspaces.find((item) => item.id === id) ?? null;
      if (id === null || workspace === null) {
        return { ok: false, path: guard.path, error: "当前不在任何已登记工作区内，无法确定把这个目录加到哪个工作区" };
      }
      const existing = mergeWorkspaceRoots(workspace, manual.map.get(id) ?? []).find((item) => item.path === guard.path);
      if (existing !== undefined) {
        // 已是该工作区的根：等价于「切到读写」，不重复登记。
        const switched = setMode(session, guard.path, "rw");
        return { ...switched, duplicate: true };
      }
      const written = writeManual({ version: manual.version ?? 1, map: upsertRoot(manual.map, id, guard.path, "rw") });
      if (!written.ok) return { ok: false, path: guard.path, error: written.error };
      const result = grantRoot(services(), session, guard.path, { label: workspace.name, source: "manual" });
      if (result.ok !== true) {
        writeManual({ version: manual.version ?? 1, map: manual.map }); // 回滚
        return { ok: false, path: guard.path, error: result.error ?? "授予失败（已回滚覆盖层）" };
      }
      return {
        ok: true,
        path: guard.path,
        workspaceId: id,
        error: null,
        active: buildActive({ workspaces: merged().workspaces, session, granted: listGrants(session) }),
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
      "action=setmode 切换某个根的读写模式（需 path + mode=rw|ro，写覆盖层持久化）；action=remove 移除覆盖层新增的根（需 path）；action=revoke 等价 setmode(path, ro)。授予只对本会话生效，resume 与子 agent 需重新授予。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["status", "grant", "revoke", "setmode", "remove"], description: "缺省 status" },
        path: { type: "string", description: "action=revoke/setmode/remove 时必填：目标绝对路径" },
        mode: { type: "string", enum: ["rw", "ro"], description: "action=setmode 时必填" },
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
        if (action === "revoke" || action === "setmode") {
          const result = setMode(session, args?.path, action === "revoke" ? "ro" : args?.mode);
          return { ...snapshot(session), action, mode: { ok: result.ok, path: result.path, mode: result.mode ?? null, changed: result.changed === true, error: result.error ?? null } };
        }
        if (action === "remove") {
          const result = removeRoot(session, args?.path);
          return { ...snapshot(session), action, removed: { ok: result.ok, path: result.path, error: result.error ?? null } };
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
    setMode,
    removeRoot,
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
