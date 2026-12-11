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
import { listGrants, grantRoot, revokeRoot, grantRecord } from "./lib/grants.js";
import { buildActive, normalizeDir } from "./lib/active.js";
import { readManual, writeManual, mergeWorkspaces, mergeWorkspaceUniverse, mergeWorkspaceRoots, upsertRoot, dropRoot, workspaceIdOfRoot } from "./lib/roots.js";
import { listNativeWorkspaces } from "./lib/native.js";
import { readSettings, writeSettings, normalizeSettings, toRawSettings, upsertInherit, effectiveInherit } from "./lib/settings.js";
import { sessionsOfWorkspace, shouldAutoGrant, aggregate } from "./lib/scope.js";
import { registerRoutes } from "./lib/routes.js";
import { diag } from "./lib/diag.js";
import { createColdIndex } from "./lib/cold.js";
import { guardAddPath } from "./lib/safety.js";
import { WRITE_TOOLS, targetsOf, boundaryOf, firstOutside, grantCandidate, approvalReason, rejectMessage } from "./lib/gate.js";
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
    /* 未 inject 时 ctx.<key> 会抛 "cannot get property X without inject" */
  }
  // 正解：DSH 自家的「读可选服务」姿势（与 dsh-relay 等内置插件的 ctx.reflect.get("launchEnvironment") 同款）。
  // 我们不在 inject 里声明 workspaceRegistry/sandboxPolicy：服务可能缺失，声明了会让插件等它而挂起。
  try {
    const viaReflect = ctx?.reflect?.get?.(key, false);
    if (viaReflect !== undefined && viaReflect !== null) return viaReflect;
  } catch {
    /* reflect 不可用（老宿主） */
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
  lines.push(`${value?.ok ? "✅" : "⚠️"} dsh-workspaces v0.7.0`);
  lines.push(`注册表: ${value?.registryPath}${value?.registryExists ? "" : "（尚未创建）"}`);
  const native = value?.native ?? {};
  lines.push(
    native.available
      ? `工作区来源: 原生 WorkspaceRegistry ${native.count ?? 0} 个 ∪ YAML/覆盖层（合计 ${(value?.universe ?? []).length} 个）`
      : `工作区来源: 仅 YAML（原生不可用：${native.error ?? "未知"}）`,
  );
  lines.push(
    active.workspaceId === null || active.workspaceId === undefined
      ? `当前工作区: 未匹配（cwd=${active.cwd ?? "未知"}）`
      : `当前工作区: ${active.workspaceId} · ${active.workspaceName}（${rootCount} 根，匹配方式 ${active.matchedBy}${active.origin ? `，来源 ${active.origin}` : ""}）`,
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
  const scope = active.scope ?? {};
  if (active.workspaceId !== null && active.workspaceId !== undefined) {
    lines.push(`工作区授予: ${scope.sessions ?? 0} 个 live 会话同区持有 rw 根（子代理继承：${scope.subagentInherit === false ? "关" : "开"}）`);
    const partial = (active.roots ?? []).filter((root) => root.mode === "rw" && typeof root.appliedTo === "number" && root.appliedTo < (scope.sessions ?? 0));
    if (partial.length > 0) lines.push(`扇出缺口: ${partial.map((root) => `${root.path}（${root.appliedTo}/${scope.sessions}）`).join("、")}`);
  }
  return [{ type: "text", text: lines.join("\n") }];
}

export function apply(ctx) {
  /** agent/created 捕获的最近活跃根 Agent（工具未带 exec.agent 时的兜底）。 */
  let bound;
  const known = new Map(); // sessionId -> { session, workspaceId }（仅用于诊断，WeakMap 语义在 ledger 里）
  const services = () => ({
    sandboxPolicy: readService(ctx, "sandboxPolicy"),
    workspaceRegistry: readService(ctx, "workspaceRegistry"),
  });

  /**
   * v0.6.1：读会话的**实时沙箱边界**（宿主裁决结果，不是我们的期望值）。
   * 返回 { mode, roots } 或 null（服务缺失/未注入 → 退回旧的「只信注册表」行为）。
   * roots 顺序：workspaceRoot（会话 cwd）在前，additionalWritableRoots 在后。
   */
  const liveBoundary = (session) => {
    if (session === null || session === undefined) return null;
    const policy = readService(ctx, "sandboxPolicy");
    if (policy === null || policy === undefined || typeof policy.resolve !== "function") return null;
    try {
      const resolved = policy.resolve({ session });
      if (resolved === null || typeof resolved !== "object") return null;
      const roots = [];
      if (typeof resolved.workspaceRoot === "string" && resolved.workspaceRoot !== "") roots.push(resolved.workspaceRoot);
      for (const extraRoot of resolved.additionalWritableRoots ?? []) {
        if (typeof extraRoot === "string" && extraRoot !== "") roots.push(extraRoot);
      }
      return { mode: resolved.mode ?? null, roots };
    } catch {
      return null;
    }
  };

  /** buildActive 的统一入口：注入实时边界，保证每个 active 快照口径一致。 */
  const activeOf = (input) => {
    const boundary = liveBoundary(input?.session);
    return buildActive({
      ...input,
      liveRoots: boundary?.roots ?? input?.liveRoots ?? [],
      boundaryMode: boundary?.mode ?? input?.boundaryMode ?? null,
    });
  };

  /**
   * 工作区全集 = 原生 WorkspaceRegistry ∪ YAML 声明 ∪ 覆盖层 ∪ 设置（v0.7）。
   * 原生列表每次现读：用户在 GUI 里新建/改名项目后，下一次快照就能看到（list() 是内存同步读，代价可忽略）。
   */
  const merged = () => {
    const registry = loadRegistry();
    const manual = readManual();
    const settings = readSettings();
    const native = listNativeWorkspaces(readService(ctx, "workspaceRegistry"));
    return {
      registry,
      manual,
      settings,
      native,
      workspaces: mergeWorkspaceUniverse({ native: native.workspaces, yaml: registry.workspaces, manual: manual.map }),
    };
  };

  // ── v0.4 工作区扇出 ────────────────────────────────────────────────────
  // 宿主没有「工作区级授权」通道（见 docs/授权模型检讨_20261211.md），
  // 所以一次工作区级操作 = 对同工作区每个 live 会话分别调用 registerWritableRoot。
  // 归集口径：cwd 精确等于工作区主根（roots[0]），与宿主 WorkspaceRegistry.attachSession 一致。
  // 监听器纪律：agent/created 的序列监听器若抛错会阻断建会话/恢复会话，故此处全量防御。

  /** 宿主 live 会话原始列表（同步；服务缺失/未注入时为空数组，永不抛）。 */
  const agentList = () => {
    try {
      const agents = readService(ctx, "agents");
      const list = typeof agents?.list === "function" ? agents.list() : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };

  /** 同工作区 live 会话视图（只含 cwd === 主根的会话）。 */
  const scopeViews = (workspaceId) => {
    if (workspaceId === null || workspaceId === undefined) return [];
    try {
      return sessionsOfWorkspace(merged().workspaces, agentList(), workspaceId);
    } catch {
      return [];
    }
  };

  /** 扇出目标：同区 live 会话；opts.session 额外并入（新会话可能还没进列表）。 */
  const scopeTargets = (workspaceId, options = {}) => {
    const views = scopeViews(workspaceId);
    const session = options.session;
    if (session !== undefined && session !== null && !views.some((view) => view.session === session)) {
      views.unshift({ session, id: session.header?.id ?? "", cwd: normalizeDir(session.header?.cwd ?? "") });
    }
    if (options.scope === "session") return views.filter((view) => view.session === session);
    return views;
  };

  /** 把若干根授予「同工作区每个 live 会话」，逐会话收集再按根聚合。 */
  const fanoutGrant = (workspaceId, paths, options = {}) => {
    const list = (Array.isArray(paths) ? paths : []).map((path) => normalizeDir(path)).filter((path) => path !== "");
    const views = scopeTargets(workspaceId, options);
    const results = [];
    for (const view of views) {
      for (const path of list) {
        const result = grantRoot(services(), view.session, path, { label: options.label ?? null, source: options.source ?? "auto" });
        results.push({ path: result.path ?? path, ok: result.ok === true, duplicate: result.duplicate === true, error: result.error, sessionId: view.id });
      }
    }
    return { ...aggregate(results), sessions: views.length, results };
  };

  /** 从「同工作区每个 live 会话」撤销一个根（与授权对称）。 */
  const fanoutRevoke = (workspaceId, path, options = {}) => {
    const target = normalizeDir(path);
    if (target === "") return { ok: false, granted: [], failed: [{ path: target, sessions: 0, error: "缺少 path" }], sessions: 0 };
    const views = scopeTargets(workspaceId, options);
    const results = views.map((view) => {
      const result = revokeRoot(view.session, target, options.source ?? "manual");
      // 幂等：会话本来就没持有（例如先切 R 再 remove）→ 视为成功，不算失败。
      const idempotent = result.ok !== true && /未被授予|没有已授予的根/.test(result.error ?? "");
      return { path: target, ok: result.ok === true || idempotent, error: idempotent ? undefined : result.error, sessionId: view.id };
    });
    const merged = aggregate(results);
    return { ...merged, ok: merged.failed.length === 0, sessions: views.length, results };
  };

  /** 只读快照：注册表 + 覆盖层 + 当前会话持有情况 + active 块。 */
  const snapshot = (session) => {
    const { registry, manual, settings, native, workspaces } = merged();
    const granted = session === undefined || session === null ? [] : listGrants(session);
    // 兜底同 addTemporary：宿主没有 sandboxPolicy.resolve 时（老版本/单测替身），
    // 用本会话授予台账当边界，保证「授了就有行」；有实时边界时 activeOf 会优先用宿主裁决结果。
    const active = activeOf({ workspaces, session, granted, liveRoots: granted.map((item) => item.path) });
    const expectedRw = new Set(active.expected.map((root) => root.path));
    const grantedPaths = new Set(granted.map((item) => item.path));
    // v0.4 工作区扇出面：同区 live 会话数 + 每根「几个会话持有」（只读诊断，不触发授予）
    let scoped = [];
    try {
      scoped = scopeViews(active.workspaceId);
    } catch {
      scoped = [];
    }
    const holdings = scoped.map((view) => new Set(listGrants(view.session).map((item) => item.path)));
    for (const root of active.roots) root.appliedTo = holdings.filter((set) => set.has(root.path)).length;
    active.scope = {
      sessions: scoped.length,
      sessionIds: scoped.map((view) => view.id).filter((id) => id !== "").slice(0, 12),
      subagentInherit: effectiveInherit(settings, active.workspaceId),
      settingsPath: settings.path,
      settingsErrors: settings.errors,
    };
    return {
      ok: registry.errors.length === 0,
      registryPath: registry.path,
      registryExists: registry.exists,
      workspaces: registry.workspaces,
      // v0.7：工作区真相来源。available=false 表示宿主没挂 @deepseek-ai/dsh-workspace，
      // 此时插件退回「只认 YAML」的老行为（界面会显示「未登记工作区」）。
      native: { available: native.available, error: native.error, count: native.workspaces.length },
      universe: workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        nativeId: workspace.nativeId ?? null,
        origin: workspace.origin ?? "yaml",
        sessions: (workspace.sessionIds ?? []).length,
        roots: (workspace.roots ?? []).map((root) => ({ path: root.path, mode: root.mode })),
      })),
      manualPath: manual.path,
      manualExists: manual.exists,
      manualErrors: manual.errors,
      manualOverlayCount: [...manual.map.values()].reduce((sum, roots) => sum + roots.length, 0),
      settings: {
        path: settings.path,
        exists: settings.exists,
        subagentInherit: settings.subagentInherit,
        workspaces: [...settings.workspaces].map(([id, entry]) => ({ id, ...entry })),
        errors: settings.errors,
      },
      errors: [...registry.errors, ...manual.errors, ...settings.errors],
      session:
        session === undefined || session === null
          ? null
          : { id: session.header?.id ?? null, cwd: session.header?.cwd ?? null, cold: session.cold === true },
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
   * 授予：默认按工作区扇出到同区每个 live 会话；options.scope="session" 时只授当前会话（新会话补授）。
   * 返回的 granted/failed 是「按根聚合」的结果（sessions = 成功/失败的会话数）。
   */
  const ensureFor = (session, options = {}) => {
    const source = options.source ?? "auto";
    const emptyScope = { sessions: 0, okCount: 0, failCount: 0 };
    const empty = { granted: [], failed: [], active: activeOf({ workspaces: [], session, granted: [] }), scope: emptyScope };
    if (session === undefined || session === null || typeof session !== "object") {
      return { ...empty, failed: [{ path: "", sessions: 0, error: "缺少活跃 Session 对象（授予必须绑定会话）" }] };
    }
    const { workspaces } = merged();
    const before = activeOf({ workspaces, session, granted: listGrants(session) });
    if (before.workspaceId === null) return { ...empty, active: before };

    const only = typeof options.only === "string" && options.only.trim() !== "" ? normalizeDir(options.only) : null;
    const targets = (only === null ? before.expected : before.expected.filter((root) => root.path === only)).map((root) => root.path);
    if (only !== null && targets.length === 0) {
      return { granted: [], failed: [{ path: only, sessions: 0, error: "该路径不是当前工作区的 rw 根（或不在注册表内）" }], active: before, scope: emptyScope };
    }

    const result = fanoutGrant(before.workspaceId, targets, { label: before.workspaceName, source, scope: options.scope, session });
    const after = activeOf({ workspaces: merged().workspaces, session, granted: listGrants(session) });
    return {
      granted: result.granted,
      failed: result.failed,
      active: after,
      scope: { sessions: result.sessions, okCount: result.okCount, failCount: result.failCount },
    };
  };

  /** 自动授予（新会话 / 热重载补授共用）：子代理默认继承，但工作区可关。同步、绝不抛。 */
  const autoGrant = (session, source) => {
    try {
      const { workspaces, settings } = merged();
      const active = activeOf({ workspaces, session, granted: [] });
      const origin = session.header?.origin === "subagent" ? "subagent" : "root";
      if (!shouldAutoGrant(settings, active.workspaceId, origin)) return { skipped: "subagent-inherit-off", active };
      return ensureFor(session, { source, scope: "session" });
    } catch (error) {
      return { granted: [], failed: [{ path: "", sessions: 0, error: `自动授予异常：${error?.message ?? error}` }], active: {}, skipped: null };
    }
  };

  /** v0.3：撤销 = 切换为只读（根行保留，覆盖层持久化 mode=ro）。 */
  const revoke = (session, path) => setMode(session, path, "ro");

  /** 解析某个根属于哪个工作区（合并后最长前缀优先）；workspace 取注册表原始对象，供合并覆盖层。 */
  const locate = (path) => {
    const { manual, workspaces } = merged();
    const id = workspaceIdOfRoot(workspaces, manual.map, path);
    const workspace = id === null ? null : workspaces.find((item) => item.id === id) ?? null;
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
      // 仍是覆盖层没有覆盖过的声明根且模式相同：无需写盘，但 rw 需要确保已授予（工作区扇出）。
      const granted = nextMode === "rw" ? fanoutGrant(id, [target], { label: workspace.name, source: "manual", session }) : { ok: true, failed: [], sessions: 0, failCount: 0 };
      const failed = granted.failed ?? [];
      return {
        ok: failed.length === 0,
        path: target,
        mode: nextMode,
        changed: false,
        error: failed.length === 0 ? null : (failed[0]?.error ?? "授予失败"),
        appliedTo: (granted.sessions ?? 0) - (granted.failCount ?? 0),
        active: activeOf({ workspaces: merged().workspaces, session, granted: listGrants(session) }),
        scope: { sessions: granted.sessions ?? 0, failed },
      };
    }
    if (root.mode === nextMode) {
      return {
        ok: true,
        path: target,
        mode: nextMode,
        changed: false,
        error: null,
        active: activeOf({ workspaces: merged().workspaces, session, granted: listGrants(session) }),
      };
    }

    const written = writeManual({ version: manual.version ?? 1, map: upsertRoot(manual.map, id, target, nextMode) });
    if (!written.ok) return { ok: false, path: target, error: written.error };
    // v0.4：写盘后扇出到同工作区全部 live 会话（当前会话也在这批里）。部分失败不回滚覆盖层，
    // 失败会话留在 lost（UI 显示扇出缺口），再执行一次 grant 即可补齐。
    const applied = nextMode === "rw"
      ? fanoutGrant(id, [target], { label: workspace.name, source: "manual", session })
      : fanoutRevoke(id, target, { source: "manual", session });
    const failed = applied.failed ?? [];
    const after = activeOf({ workspaces: merged().workspaces, session, granted: listGrants(session) });
    if (failed.length > 0) {
      return {
        ok: false,
        path: target,
        mode: nextMode,
        changed: true,
        error: failed.map((item) => `${item.sessions} 个会话失败：${item.error}`).join("；"),
        appliedTo: (applied.sessions ?? 0) - (applied.failCount ?? 0),
        active: after,
        scope: { sessions: applied.sessions ?? 0, failed },
      };
    }
    return {
      ok: true,
      path: target,
      mode: nextMode,
      changed: true,
      error: null,
      appliedTo: applied.sessions ?? 0,
      active: after,
      scope: { sessions: applied.sessions ?? 0, failed: [] },
    };
  };

  /**
   * v0.6.1：收回「本会话级」的一个根（审批卡批准 / 添加目录得来的额外根）。
   *
   * 与 revoke(=setMode ro，写覆盖层) 的区别：那些根不在注册表/覆盖层里，没有可写的 mode，
   * 收掉的唯一办法是 dispose 掉 registerWritableRoot 的登记（grants.revokeRoot）。
   * 边界：
   *   - 会话 cwd（沙箱主边界）收不掉 —— 只能换会话或切只读；
   *   - 属于已登记工作区的根走 setMode/removeRoot（会持久化，语义不同），这里报错引导。
   * @returns {{ok: boolean, path: string, source?: string|null, error?: string, active?: object}}
   */
  const revokeSessionGrant = (session, path) => {
    const target = normalizeDir(path);
    if (target === "") return { ok: false, path: target, error: "缺少 path" };
    if (session === null || session === undefined) return { ok: false, path: target, error: "缺少活跃 Session 对象" };
    const cwd = normalizeDir(session.header?.cwd ?? "");
    if (target === cwd) {
      return { ok: false, path: target, error: "会话 cwd 是沙箱主边界，收不掉；可切换只读或换会话" };
    }
    const { id } = locate(target);
    if (id !== null) {
      return { ok: false, path: target, error: "该路径属于已登记工作区的根：请用 W/R 或「移除」（会持久化），不走会话级收回" };
    }
    const record = grantRecord(session, target);
    if (record === null) {
      return { ok: false, path: target, error: "该目录没有本会话级的授予记录（可能已收回或非本会话授予）" };
    }
    const revoked = revokeRoot(session, target, "ui");
    const active = activeOf({ workspaces: merged().workspaces, session, granted: listGrants(session) });
    if (!revoked.ok) return { ok: false, path: target, error: revoked.error ?? "收回失败", active };
    return { ok: true, path: target, source: record.source ?? null, active };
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
    // v0.4：撤销必须与授权对称扇出，否则会出现「本会话已撤销、同区其它会话还能写」的假象。
    const revoked = fanoutRevoke(id, target, { source: "manual", session });
    return {
      ok: revoked.failed.length === 0,
      path: target,
      removed: true,
      error: revoked.failed.length === 0 ? null : revoked.failed.map((item) => `${item.sessions} 个会话撤销失败：${item.error}`).join("；"),
      active: activeOf({ workspaces: merged().workspaces, session, granted: listGrants(session) }),
      scope: { sessions: revoked.sessions, failed: revoked.failed },
    };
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
      const active = activeOf({ workspaces, session, granted: listGrants(session) });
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
      const result = fanoutGrant(id, [guard.path], { label: workspace.name, source: "manual", session });
      if (result.failed.length > 0) {
        // 部分失败不回滚覆盖层（同 setMode）：失败会话留 lost，重试 grant 补齐。
        return {
          ok: false,
          path: guard.path,
          workspaceId: id,
          error: result.failed.map((item) => `${item.sessions} 个会话失败：${item.error}`).join("；"),
          active: activeOf({ workspaces: merged().workspaces, session, granted: listGrants(session) }),
          scope: { sessions: result.sessions, failed: result.failed },
        };
      }
      return {
        ok: true,
        path: guard.path,
        workspaceId: id,
        error: null,
        appliedTo: result.sessions,
        active: activeOf({ workspaces: merged().workspaces, session, granted: listGrants(session) }),
        scope: { sessions: result.sessions, failed: [] },
      };
    } catch (error) {
      return { ok: false, path: guard.path, error: `内部异常：${error?.message ?? error}` };
    }
  };

  /**
   * v0.6.2：未登记工作区的会话「添加目录」——只对本会话做临时授权，不写覆盖层。
   * 为什么需要：没有 workspaceId 就没有归属工作区，/add 只能 400，客户端只好把按钮藏起来，
   * 用户看到的是「有边界、能写，但没有添加入口」。
   * 与 addManual 的差别只在归属：source="temporary"，只登记当前会话，重开/切会话即失效；
   * 要持久化并扇出到同区会话，得先把 cwd 登记成工作区。
   */
  const addTemporary = (session, inputPath) => {
    const guard = guardAddPath(inputPath);
    if (!guard.ok) return { ok: false, path: "", error: guard.error };
    if (session === null || session === undefined || typeof session !== "object") {
      return { ok: false, path: guard.path, error: "缺少活跃 Session 对象：临时授权必须绑定会话" };
    }
    try {
      const active = activeOf({ workspaces: merged().workspaces, session, granted: listGrants(session) });
      if (active.workspaceId !== null) {
        return {
          ok: false,
          path: guard.path,
          workspaceId: active.workspaceId,
          error: "当前会话属于已登记工作区：请用「添加目录」（会持久化并扇出到同区会话）",
        };
      }
      const result = grantRoot(services(), session, guard.path, { label: "临时", source: "temporary" });
      // 兜底：老宿主没有 sandboxPolicy.resolve 时，边界读不到（activeOf 的 liveRoots 会为空），
      // 容易造成「授予成功但抽屉没有行」。这里把本会话已授予的路径当边界兜底，有 resolve 时会被覆盖。
      const after = activeOf({
        workspaces: merged().workspaces,
        session,
        granted: listGrants(session),
        liveRoots: listGrants(session).map((item) => item.path),
      });
      if (!result.ok) {
        return { ok: false, path: guard.path, workspaceId: null, error: result.error ?? "临时授权失败", active: after };
      }
      return {
        ok: true,
        path: guard.path,
        workspaceId: null,
        temporary: true,
        duplicate: result.duplicate === true,
        error: null,
        appliedTo: 1,
        active: after,
        scope: { sessions: 1, failed: [] },
      };
    } catch (error) {
      return { ok: false, path: guard.path, error: `内部异常：${error?.message ?? error}` };
    }
  };

  /**
   * 按 session id 取会话对象（live agent 优先，其次宿主 sessions 服务）。
   * 为什么需要：抽屉挂在 slot 上时，宿主只给浏览器 sessionId 字符串；而授权账本按
   * Session 对象身份入账（WeakMap），必须换回同一个对象才能读到 granted/lost，
   * 也才能对「你正在看的那个会话」执行扇出（v0.5）。
   */
  /**
   * 会话身份键归一（v0.5.1）。
   * 为什么要归一：浏览器 slot 给的 sessionId 与 DSH 内部 session.header.id 未必同一个键
   * （GUI 会话键可能是 agent id / conversation id / 带前缀的形态）。真机失败正是这种情况，
   * 所以匹配前先剥掉常见类型前缀再比，避免「键名不同 → 一律解析失败 → 永远回落绑定会话」。
   */
  const normalizeId = (value) => {
    let text = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (text === "") return "";
    // 只剥「类型前缀 + 分隔符」（session:xxx / agent-yyy），不碰普通 id；
    // 连剥多层以兼容 "session:agent-abc" 这类套娃键。
    for (let depth = 0; depth < 3; depth += 1) {
      const next = text.replace(/^(?:sess(?:ion)?|agent|conv(?:ersation)?|thread|chat)[-_:/]+/, "");
      if (next === text) break;
      text = next;
    }
    return text;
  };

  /** 一个会话可能被宿主用哪个键指向（多键匹配，命中任一即同一会话）。 */
  const idKeysOf = (session) =>
    [
      session?.header?.id,
      session?.id,
      session?.header?.agentId,
      session?.header?.conversationId,
      session?.header?.threadId,
      session?.agent?.id,
      session?.agentId,
    ].filter((key) => typeof key === "string" && key.trim() !== "");

  /** agent 条目上的键（agents.list() 可能返回 agent 包裹对象，其 id 才是 GUI 会话键）。 */
  const keysOfAgent = (agent) => {
    const session = agent?.session ?? agent;
    return [...new Set([...idKeysOf(session), agent?.id, agent?.agentId, agent?.conversationId, agent?.threadId])].filter(
      (key) => typeof key === "string" && key.trim() !== "",
    );
  };

  const sessionById = (requestedId) => {
    const target = normalizeId(requestedId);
    if (target === "") return undefined;
    for (const agent of agentList()) {
      const session = agent?.session ?? agent;
      for (const key of keysOfAgent(agent)) {
        if (normalizeId(key) === target) {
          // v0.5.1 诊断：命中的是哪个键（判 GUI 会话键与 header.id 的关系）。
          diag("byId-match", { requested: requestedId, matchedBy: key, headerId: session?.header?.id ?? null, via: "agents" });
          return session;
        }
      }
    }
    try {
      const store = readService(ctx, "sessions");
      if (typeof store?.get === "function") {
        for (const key of [requestedId, target]) {
          const session = store.get(key);
          if (session !== undefined && session !== null && typeof session === "object") {
            diag("byId-match", { requested: requestedId, matchedBy: key, headerId: session?.header?.id ?? null, via: "sessions" });
            return session;
          }
        }
      }
    } catch {
      /* 历史会话读不到（或 store 未就绪）→ 交给 bound 兜底 */
    }
    return undefined;
  };

  // v0.5.2 冷解析：切会话瞬间目标会话可能还没 live（实测竞态 ~26ms），
  // 用宿主 sessionQuery 冷读持久化语料的 header.cwd 判定工作区，绝不用别的会话顶替。
  const coldIndex = createColdIndex({ serviceOf: () => readService(ctx, "sessionQuery") });

  /** 按 id 冷查 cwd（异步；查不到返回 undefined）。 */
  const coldSessionById = async (requestedId) => {
    const raw = typeof requestedId === "string" ? requestedId.trim() : "";
    const target = normalizeId(requestedId);
    const keys = [];
    if (raw !== "" && raw !== target) keys.push(raw);
    if (target !== "") keys.push(target);
    for (const key of keys) {
      let cwd = null;
      try {
        cwd = await coldIndex.cwdOf(key);
      } catch {
        cwd = null;
      }
      if (typeof cwd === "string" && cwd !== "") {
        diag("byId-cold", { requested: requestedId, matchedBy: key, cwd, via: "sessionQuery" });
        // 合成最小会话壳：只提供 header（快照/扇出只依赖 header.cwd 与 header.id）。
        // cold=true 让客户端知道「授权账本还没就绪」，可短退避重试到 live。
        return { header: { id: key, cwd }, cold: true };
      }
    }
    return undefined;
  };

  const resolveSession = async (exec, requestedId) => {
    const fromExec = exec?.agent?.session;
    if (fromExec !== undefined && fromExec !== null) return fromExec;
    const byId = sessionById(requestedId);
    if (byId !== undefined) return byId;
    const wanted = typeof requestedId === "string" && requestedId.trim() !== "" ? requestedId.trim() : null;
    // 旧客户端不带 session 参数 → 仍是绑定会话（向后兼容）。
    if (wanted === null) return bound?.session;
    const cold = await coldSessionById(wanted);
    if (cold !== undefined) return cold;
    // 目标确实未知（刚建还没落盘）：返回 null，让上层报 pending，绝不回落到别的会话。
    diag("resolve-miss", { requested: wanted });
    return null;
  };

  /** 设置子代理继承开关（工作区级覆盖；workspaceId=null 时改全局默认）。同步、不抛。 */
  const setInherit = (workspaceId, enabled) => {
    try {
      const { settings } = merged();
      const id = typeof workspaceId === "string" && workspaceId.trim() !== "" ? workspaceId.trim() : null;
      const next = {
        version: settings.version ?? 1,
        subagentInherit: settings.subagentInherit !== false,
        workspaces: settings.workspaces,
      };
      if (id === null) next.subagentInherit = enabled === true;
      else next.workspaces = upsertInherit(settings.workspaces, id, enabled === true);
      const written = writeSettings(next);
      if (!written.ok) return { ok: false, path: written.path, error: written.error ?? "写入设置失败" };
      return { ok: true, path: written.path, workspaceId: id, subagentInherit: id === null ? next.subagentInherit : effectiveInherit(next, id), error: null };
    } catch (error) {
      return { ok: false, path: null, error: `内部异常：${error?.message ?? error}` };
    }
  };

  // v0.4：装配时对已存在会话补授一次（插件热重载后账本为空，已打开的会话需要重新登记）。
  // 只授当前会话（scope=session），避免把「本来就该独立受限」的子代理批量放权；子代理是否继承走 settings。
  try {
    for (const agent of agentList()) {
      const session = agent?.session ?? agent;
      if (session === null || typeof session !== "object") continue;
      try {
        autoGrant(session, "replay");
      } catch {
        /* 单会话失败不影响其它 */
      }
    }
  } catch {
    /* agents 服务未就绪（首次装配早于会话恢复）→ 交给 agent/created */
  }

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
    // v0.5.1 诊断：切会话时 bound 是否被改写（判「胶囊不跟随」是不是只因 bound 未更新）。
    diag("agent-created", { id: session.header?.id ?? null, cwd: session.header?.cwd ?? null, isRoot, source: source ?? null, bound: bound?.session?.header?.id ?? null });
    // 自动授予：新会话自己需要一次（P0 实测：授权不继承）；子代理是否自动继承由工作区设置决定。
    // 纪律：这里的序列监听器若抛错会阻断建会话/恢复会话，故 autoGrant 内部全量 catch，外层再兜一层。
    try {
      const result = autoGrant(session, "auto");
      if (result.skipped === "subagent-inherit-off") {
        console.info(`[dsh-workspaces] 子代理会话 ${session.header?.id ?? "?"} 按工作区设置不继承授权`);
      } else if ((result.failed ?? []).length > 0) {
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
      "工作区与可写根管理。action=status 读取当前工作区、各根与授予状态（含工作区扇出：几个 live 会话持有）；action=grant 把当前工作区的 rw 根授予同工作区全部活跃会话（= 重新授予 / 修复 lost）；" +
      "action=setmode 切换某个根的读写模式（需 path + mode=rw|ro，写覆盖层持久化，同样扇出到同区全部会话）；action=remove 移除覆盖层新增的根（需 path）；action=revoke 等价 setmode(path, ro)；" +
      "action=inherit 设置子代理是否自动继承工作区授权（需 inherit=true|false，可选 workspaceId；省略 = 改全局默认）。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["status", "grant", "revoke", "setmode", "remove", "inherit"], description: "缺省 status" },
        path: { type: "string", description: "action=revoke/setmode/remove 时必填：目标绝对路径" },
        mode: { type: "string", enum: ["rw", "ro"], description: "action=setmode 时必填" },
        inherit: { type: "boolean", description: "action=inherit 时必填：子代理是否自动继承工作区授权" },
        workspaceId: { type: "string", description: "action=inherit 时可选：只改该工作区的覆盖；省略 = 全局默认" },
      },
    },
    output: toolOutput,
    execute: async (args, exec) => {
      const action = typeof args?.action === "string" ? args.action : "status";
      const session = await resolveSession(exec);
      try {
        if (action === "grant") {
          const result = ensureFor(session, { source: "tool" });
          return { ...snapshot(session), action, granted: result.granted, failed: result.failed, scope: result.scope };
        }
        if (action === "revoke" || action === "setmode") {
          const result = setMode(session, args?.path, action === "revoke" ? "ro" : args?.mode);
          return {
            ...snapshot(session),
            action,
            mode: { ok: result.ok, path: result.path, mode: result.mode ?? null, changed: result.changed === true, error: result.error ?? null, appliedTo: result.appliedTo ?? null },
            scope: result.scope ?? null,
          };
        }
        if (action === "remove") {
          const result = removeRoot(session, args?.path);
          return { ...snapshot(session), action, removed: { ok: result.ok, path: result.path, error: result.error ?? null }, scope: result.scope ?? null };
        }
        if (action === "inherit") {
          const id = typeof args?.workspaceId === "string" && args.workspaceId.trim() !== "" ? args.workspaceId.trim() : (snapshot(session)?.active?.workspaceId ?? null);
          const result = setInherit(id, args?.inherit);
          return { ...snapshot(session), action, inheritSet: { ok: result.ok, workspaceId: result.workspaceId ?? null, subagentInherit: result.subagentInherit ?? null, error: result.error ?? null } };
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
    execute: async (_args, exec) => snapshot(await resolveSession(exec)),
  });

  /**
   * v0.5.1 诊断面：宿主侧「按 id 能看见哪些会话」。用于区分病因 (a) 请求没带 id 与
   * 病因 (b) 带了但解析不到——只有 debug.on 存在时才会被写入日志。
   */
  const diagInfo = () => {
    try {
      const agents = agentList().map((agent) => {
        const session = agent?.session ?? agent;
        return {
          headerId: session?.header?.id ?? null,
          keys: keysOfAgent(agent),
          agentId: agent?.id ?? null,
          cwd: session?.header?.cwd ?? null,
        };
      });
      return { bound: bound?.session?.header?.id ?? null, agents: agents.slice(0, 12), agentCount: agents.length };
    } catch {
      return null;
    }
  };

  const disposeRoutes = registerRoutes(ctx, {
    diagInfo,
    getBound: () => bound,
    snapshot,
    ensureFor,
    revoke,
    addManual,
    addTemporary,
    setMode,
    removeRoot,
    setInherit,
    resolveSession,
    revokeSessionGrant,
  });

  // ── v0.6 越界批准（方向 A 的 V2「越界可批准」+ D3「复用原生审批卡」）──────────
  // 接缝：tools/pre-execute（异步 waterfall）。命中只做三件事：算边界、问人、授予。
  // 纪律：插件自身异常一律交回 next()（宿主策略仍会拒绝越界写），绝不因插件报错而放行。
  const approveOutsideWrite = async (exec) => {
    const session = exec?.agent?.session;
    if (session === null || typeof session !== "object") return null; // 无会话身份 → 不越俎代庖
    const policy = readService(ctx, "sandboxPolicy");
    if (policy === null || typeof policy.resolve !== "function") return null;
    let resolved;
    try {
      resolved = policy.resolve({ session });
    } catch {
      return null;
    }
    const boundary = boundaryOf(resolved);
    // read-only / danger-full-access 不归本闸门管：前者授予也写不进，后者本来就不设限。
    if (boundary.mode !== "workspace-write") return null;
    const targets = targetsOf(exec.name, exec.arguments, session.header?.cwd);
    if (targets.length === 0) return null;
    const outside = firstOutside(targets, boundary.roots);
    if (outside === null) return null; // 全部在边界内 → 交回宿主

    const candidate = grantCandidate(outside);
    if (!candidate.ok) {
      return { kind: "deny", reason: `写入 ${outside} 超出当前工作区的可写根，且无法自动放行：${candidate.error}` };
    }
    const approval = readService(ctx, "approval");
    if (approval === null || typeof approval.request !== "function") return null; // 无审批服务 → 交回宿主拒绝
    let outcome;
    try {
      outcome = await approval.request({
        agent: exec.agent,
        toolName: exec.name,
        ...(exec.callId === undefined ? {} : { callId: exec.callId }),
        ...(exec.signal === undefined ? {} : { signal: exec.signal }),
        reason: approvalReason({ toolName: exec.name, target: outside, grantPath: candidate.path }),
      });
    } catch (error) {
      // 例如不在 turn 内 / 无 answerer：按「没批准」处理，不让异常冒泡到工具层。
      diag("approval-error", { id: session.header?.id ?? null, target: outside, error: String(error?.message ?? error) });
      return { kind: "deny", reason: rejectMessage(outside) };
    }
    if (outcome !== "allowed-once") {
      diag("approval-denied", { id: session.header?.id ?? null, target: outside, outcome });
      // 三种未批准要给模型不同的话：人拒绝 / 被取消 / 根本没通道，模型才能正确向用户解释。
      if (outcome === "unavailable") {
        return { kind: "deny", reason: `写入 ${outside} 超出当前工作区的可写根，且当前没有可用的审批通道（APPROVAL_UNAVAILABLE）。` };
      }
      if (outcome === "cancelled") {
        return { kind: "deny", reason: `写入 ${outside} 的越界审批被取消（APPROVAL_CANCELLED），未授予任何目录。` };
      }
      return { kind: "deny", reason: rejectMessage(outside) };
    }
    // 只授本会话：一次越界批准不该悄悄给同工作区的其它会话放权（那是「添加根」的语义）。
    const granted = grantRoot({ sandboxPolicy: policy }, session, candidate.path, { label: "越界批准（本会话）", source: "approval" });
    if (granted.ok !== true) {
      return { kind: "deny", reason: `已批准写入 ${outside}，但授予 ${candidate.path} 失败：${granted.error}` };
    }
    diag("approval-granted", { id: session.header?.id ?? null, target: outside, root: candidate.path });
    console.info(`[dsh-workspaces] 越界写已批准：授予本会话 ${candidate.path}（目标 ${outside}）`);
    return null;
  };

  const disposeGate = ctx.on("tools/pre-execute", async (exec, next) => {
    let decision = null;
    try {
      if (Array.isArray(WRITE_TOOLS) && WRITE_TOOLS.includes(exec?.name)) decision = await approveOutsideWrite(exec);
    } catch (error) {
      console.warn(`[dsh-workspaces] 越界审批闸门异常（交回宿主策略）：${error?.message ?? error}`);
      decision = null;
    }
    return decision ?? next();
  });

  // ── v0.6 模型知情：把「当前会话的可写根」写进运行期上下文 ────────────────
  // 为什么要注入：越界批准改的是运行时边界；模型看不见「哪些根可写」就只能盲试，
  // 而盲试的代价是一次审批弹窗。只读上下文（order 118，夹在 approval-policy 与 subagent 之间），每次装配重算。
  const boundaryText = () => {
    try {
      const session = bound?.session;
      if (session === undefined || session === null) return "";
      const active = snapshot(session)?.active ?? {};
      const rows = active.roots ?? [
        ...(active.expected ?? []).map((root) => ({ ...root, mode: "rw" })),
        ...(active.readonly ?? []).map((root) => ({ ...root, mode: "ro" })),
      ];
      if (rows.length === 0) return "";
      const lines = [`Workspace writable roots for this session (cwd ${active.cwd ?? "?"}):`];
      for (const root of rows) {
        const state = root.mode === "ro" ? "read-only" : root.granted === false ? "rw, not yet granted" : "writable";
        lines.push(`- ${root.mode === "ro" ? "RO" : "RW"} ${root.path} (${state})`);
      }
      lines.push(
        "Writes outside these roots are blocked; the harness asks the user at that moment, and an approved outside directory is granted for this session only.",
        "Use ws_workspace(action=status) for the live view; ws_workspace(action=grant) re-grants lost roots; action=setmode changes rw/ro.",
      );
      if (active.workspaceId === null || active.workspaceId === undefined) {
    lines.push("提示: cwd 不在任何工作区 → 抽屉按「会话实时边界」显示；把该目录建为 DSH 项目（或写进 workspaces.yaml）后就能用 W/R 与子代理继承。");
  }
  return lines.join("\n");
    } catch {
      return "";
    }
  };

  const disposePrompt = (() => {
    const prompt = readService(ctx, "systemPrompt");
    if (prompt === null || prompt === undefined || typeof prompt.context !== "function") return undefined;
    try {
      return prompt.context({ name: "WORKSPACES_BOUNDARY", order: 118, text: () => boundaryText() });
    } catch (error) {
      console.warn(`[dsh-workspaces] 运行期上下文注入失败（不影响授权）：${error?.message ?? error}`);
      return undefined;
    }
  })();

  // P0 探针：闸门开才装配（零副作用保持）；与主插件共享同一个 ctx，便于读 sandboxPolicy。
  const disposeProbe = probeEnabled() ? applyProbe(ctx) : undefined;

  return () => {
    for (const dispose of [disposeProbe, disposePrompt, disposeGate, disposeAlias, disposeTool, disposeRoutes, disposeEvents]) {
      try {
        dispose?.();
      } catch {
        /* 卸载期忽略 */
      }
    }
  };
}
