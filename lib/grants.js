// 可写根授予账本：把「打开某工作区」翻译成 ctx.sandboxPolicy.registerWritableRoot(session, dir)。
//
// 契约（来自 @deepseek-ai/dsh-sandbox-policy 文档与源码 dsh-sandbox-policy/src/index.ts:244）：
//   - 签名 registerWritableRoot(session: Session, directory: string): () => void，
//     session 为 Session 对象身份（Map 键），必须传「当前活跃会话」的原对象，不能传 id 字符串；
//   - 返回原始 Cordis effect 清理函数；插件卸载或显式调用即撤销该次注册；
//   - 注册时校验路径写法，且「使用授权前目录必须已存在」；不存在/非目录/符号链接目录在执行侧每次调用都会被拒；
//   - 授权不随 Session 历史保存或继承 —— resume / fork 出来的会话必须重新注册（这就是 UI 里「lost」徽标）；
//   - read-only 模式仍然只读（授予无效）；仅工作区写权限下生效；
//   - Windows 上仅文件工具消费这些授权，受限子进程忽略（bash 写不走）。
//
// 本模块只做「记账 + 归一错误」，不做策略判断：能否授予由 sandbox-policy 裁决。

/** 每个 Session（对象身份）→ Map<绝对路径, 记录>。用 WeakMap 避免持有会话导致泄漏。 */
const LEDGER = new WeakMap();

/**
 * 授予一个目录给指定会话。
 * @param {object} services - { sandboxPolicy }（来自 ctx）。
 * @param {object} session - 活跃 Session 对象。
 * @param {string} directory - 物理绝对路径。
 * @param {{label?: string, source?: string}} [meta]
 * @returns {{ok: boolean, path: string, code?: string, error?: string|null, at?: string}}
 */
export function grantRoot(services, session, directory, meta = {}) {
  if (session === null || typeof session !== "object") {
    return { ok: false, path: directory, code: "no-session", error: null };
  }
  const policy = services?.sandboxPolicy;
  if (policy === undefined || typeof policy.registerWritableRoot !== "function") {
    return { ok: false, path: directory, code: "no-policy", error: null };
  }
  const path = typeof directory === "string" ? directory.trim() : "";
  if (path === "") return { ok: false, path, code: "empty-path", error: null };

  let entries = LEDGER.get(session);
  if (entries === undefined) {
    entries = new Map();
    LEDGER.set(session, entries);
  }
  const existing = entries.get(path);
  if (existing !== undefined) {
    return { ok: true, path, at: existing.at, duplicate: true };
  }

  let dispose;
  try {
    dispose = policy.registerWritableRoot(session, path);
  } catch (error) {
    return { ok: false, path, code: "grant-failed", error: String(error?.message ?? error) };
  }
  const record = {
    path,
    label: meta.label ?? null,
    source: meta.source ?? "manual",
    at: new Date().toISOString(),
    dispose,
  };
  entries.set(path, record);
  return { ok: true, path, at: record.at };
}

/**
 * 读某会话下某个目录的授予记录（不撤销，只读；用于 UI 判断来源与是否可收回）。
 * @returns {{path: string, label: string|null, source: string, at: string}|null}
 */
export function grantRecord(session, directory) {
  const entries = session !== null && typeof session === "object" ? LEDGER.get(session) : undefined;
  const record = entries?.get(directory);
  if (record === undefined) return null;
  return { path: record.path, label: record.label ?? null, source: record.source ?? "manual", at: record.at };
}

/**
 * 撤销某会话下某个目录的授予。
 * @returns {{ok: boolean, path: string, error?: string}}
 */
export function revokeRoot(session, directory, reason = "manual") {
  const entries = session !== null && typeof session === "object" ? LEDGER.get(session) : undefined;
  if (entries === undefined) return { ok: false, path: directory, code: "not-granted", error: null };
  const record = entries.get(directory);
  if (record === undefined) return { ok: false, path: directory, code: "not-granted", error: null };
  entries.delete(directory);
  if (entries.size === 0) LEDGER.delete(session);
  try {
    record.dispose?.();
  } catch {
    /* 卸载期忽略：disposer 重复调用是安全的 */
  }
  return { ok: true, path: directory, reason };
}

/** 列出某会话已授予的根（按授予时间升序）。 */
export function listGrants(session) {
  const entries = session !== null && typeof session === "object" ? LEDGER.get(session) : undefined;
  if (entries === undefined) return [];
  return [...entries.values()]
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .map(({ path, label, source, at }) => ({ path, label, source, at }));
}

/** 某会话是否已持有该根（用于 UI 的「已授予 / lost」判定）。 */
export function hasGrant(session, directory) {
  const entries = session !== null && typeof session === "object" ? LEDGER.get(session) : undefined;
  return entries?.has(directory) === true;
}

/**
 * 计算「注册表期望授予集」与「当前已授予集」的差，供抽屉三段（已授予 / 待授予 / 额外）渲染。
 * @param {object} registry - loadRegistry() 结果。
 * @param {Array<{path: string}>} granted - listGrants(session) 结果。
 */
export function diffGrants(registry, granted) {
  const expected = new Map();
  for (const workspace of registry?.workspaces ?? []) {
    for (const root of workspace.roots ?? []) {
      if (root.mode === "rw") expected.set(root.path, { path: root.path, workspaceId: workspace.id, workspaceName: workspace.name, mode: root.mode });
    }
  }
  const grantedPaths = new Set((granted ?? []).map((g) => g.path));
  const toGrant = [];
  const already = [];
  for (const [path, item] of expected) {
    if (grantedPaths.has(path)) already.push(item);
    else toGrant.push(item);
  }
  const extra = (granted ?? [])
    .filter((g) => !expected.has(g.path))
    .map((g) => ({ path: g.path, source: g.source ?? "manual" }));
  return { toGrant, already, extra };
}
