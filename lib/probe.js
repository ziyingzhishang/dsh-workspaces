// P0 探针核心：回答一个窄问题 —— 「在我这台机器的这个 DSH 版本上，
//   ① 插件能否拿到『调用它的那个活跃 Session 对象』；
//   ② registerWritableRoot(session, dir) 是否真的把工作区外的目录变成可写；
//   ③ 该授权在 resume/新会话里是否丢失（lost 语义）；④ read-only 下是否仍然只读」。
//
// 设计原则（P0 只观测、不生产）：
//   - 探针不改注册表、不改 profile 配置；grant/revoke 只作用于当前进程内的当前会话；
//   - 一切结论必须来自真实工具调用，不写死假设：拿不到 Session 时返回 ok:false + 候选诊断，
//     而不是伪造成功；
//   - 「能否写入」的判定必须由模型走**原生 write/bash 工具**执行（沙箱在工具执行层），
//     插件内部直接 fs.writeFile 会绕过策略，不能作为证据 —— 见 docs/P0-PROBE-RUNBOOK.md。
import { existsSync, statSync } from "node:fs";
import { listGrants, grantRoot, revokeRoot, diffGrants } from "./grants.js";
import { loadRegistry } from "./manifest.js";

/** 收集与探针相关的宿主服务形状（只读诊断，不触碰内部状态）。 */
export function inspectServices(services) {
  const serviceKeys = Object.keys(services ?? {}).filter((key) =>
    /sandbox|session|agent|tool|connection|projection/i.test(key) && !key.startsWith("_") && !key.startsWith("$"),
  );
  const shape = (value) => {
    if (value === null || value === undefined) return { present: false };
    const methods = [];
    let target = value;
    // 服务多为 class 实例：方法在原型链上，取两级足够覆盖 Service 基类。
    const seen = new Set();
    while (target !== null && target !== undefined && seen.size < 3) {
      seen.add(target);
      for (const name of Object.getOwnPropertyNames(target)) {
        if (name === "constructor" || name.startsWith("_")) continue;
        let descriptor;
        try {
          descriptor = Object.getOwnPropertyDescriptor(target, name);
        } catch {
          continue;
        }
        if (typeof descriptor?.value === "function" && !methods.includes(name)) methods.push(name);
      }
      target = Object.getPrototypeOf(target);
    }
    return { present: true, methods: methods.sort() };
  };
  return {
    serviceKeys: serviceKeys.sort(),
    sandboxPolicy: shape(services?.sandboxPolicy),
    sessions: shape(services?.sessions),
    agents: shape(services?.agents),
    tools: shape(services?.tools),
  };
}

/**
 * 判定某路径当前是否「看起来可写」（仅做存在性/类型预检；真正裁决在工具执行层）。
 * @returns {{path: string, exists: boolean, isDirectory: boolean, note: string}}
 */
export function precheckDirectory(path) {
  if (typeof path !== "string" || path.trim() === "") {
    return { path: String(path ?? ""), exists: false, isDirectory: false, note: "路径为空" };
  }
  try {
    const stat = statSync(path);
    return {
      path,
      exists: true,
      isDirectory: stat.isDirectory(),
      isSymbolicLink: stat.isSymbolicLink?.() ?? false,
      note: stat.isDirectory() ? "ok" : "存在但不是目录（registerWritableRoot 会拒绝）",
    };
  } catch (error) {
    return { path, exists: false, isDirectory: false, note: `不存在或不可访问：${error?.code ?? ""} ${error?.message ?? error}`.trim() };
  }
}

/**
 * 尝试从工具执行上下文里取到「当前活跃 Session 对象」。
 *
 * 取法按可靠性排序，命中即返回，并把候选诊断一起带出（探针的价值就在这份证据）：
 *   1. exec.agent.session —— 工具批次属于某个 Agent 时最直接；
 *   2. exec.session —— 部分执行器把会话直接放在 exec 上；
 *   3. bound —— apply() 期间通过 agent/created 事件捕获到的最近活跃根 Agent。
 * 拿不到时返回 { session: null, candidates: [...] }，绝不伪造。
 */
export function resolveSession(exec, bound, services) {
  const candidates = [];
  const push = (source, session) => {
    if (session !== null && typeof session === "object") candidates.push({ source, session });
  };
  push("exec.agent.session", exec?.agent?.session);
  push("exec.session", exec?.session);
  push("exec.context.session", exec?.context?.session);

  if (candidates.length > 0) {
    return { session: candidates[0].session, source: candidates[0].source, candidates: candidates.map((c) => c.source) };
  }
  if (bound?.session !== undefined && bound.session !== null) {
    return {
      session: bound.session,
      source: `agent/created bound (${bound.origin ?? "root"})`,
      candidates: ["agent/created bound"],
      ambiguous: bound.ambiguous === true,
    };
  }
  // 兜底：从 sessions / agents 服务里枚举。注意这里取到的可能是「会话快照对象」而非
  // sandbox-policy 内部 Map 使用的那个 Session 身份对象；能否授予以 grant 的实际结果为准。
  for (const { source, session } of collectFromServices(services)) {
    if (session?.header?.id === undefined) continue;
    return {
      session,
      source: `${source}(兜底)`,
      candidates: [source],
      warning: "会话来自服务枚举，非工具批次直传；若 registerWritableRoot 拒绝，多半是身份对象不匹配。",
    };
  }
  return { session: null, source: null, candidates: [], hint: "exec 未携带 agent/session 且未捕获到根 Agent；请在会话里先触发一次 agent/created（正常对话即可）后重试" };
}

/** 宽容枚举 sessions / agents 服务暴露的会话入口（方法名未知，逐个试）。 */
function collectFromServices(services) {
  const out = [];
  const take = (label, value) => {
    const items = Array.isArray(value) ? value : [value];
    for (const item of items) if (item !== null && typeof item === "object") out.push({ source: label, session: item });
  };
  for (const [key, method] of [
    ["sessions", "current"],
    ["sessions", "active"],
    ["sessions", "list"],
    ["sessions", "all"],
    ["agents", "current"],
    ["agents", "active"],
    ["agents", "list"],
    ["agents", "all"],
  ]) {
    const service = services?.[key];
    const fn = service?.[method];
    if (typeof fn !== "function") continue;
    try {
      take(`${key}.${method}`, fn.call(service));
    } catch {
      /* 方法签名不符就跳过 */
    }
  }
  return out;
}

/**
 * 递归剔除 undefined / function —— 工具输出必须是「无损 JSON」：
 * 带 undefined 键或函数值时宿主会报 `value is not lossless JSON`，把真实结论吞掉。
 */
export function toLosslessJson(value) {
  if (Array.isArray(value)) return value.map((item) => toLosslessJson(item));
  if (value === null || typeof value !== "object") {
    return typeof value === "function" ? undefined : value;
  }
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined || typeof item === "function") continue;
    out[key] = toLosslessJson(item);
  }
  return out;
}

/**
 * 探针主入口。所有动作返回统一信封，便于模型与人类阅读。
 * @param {string} action - inspect | status | grant | revoke | plan
 * @param {object} args - { path?, label? }
 * @param {{ctx: object, exec?: object, bound?: object}} env
 */
export function runProbe(action, args, env) {
  const { exec, bound } = env;
  // services 可显式传入（探针做宽容读取后的形状）；否则回落到 ctx 直读（单测/裸环境）。
  const services = env.services ?? env.ctx ?? {};
  const registry = loadRegistry();

  if (action === "inspect") {
    return {
      ok: true,
      action,
      data: {
        services: inspectServices(services),
        registry: { path: registry.path, exists: registry.exists, workspaces: registry.workspaces.length, errors: registry.errors },
        bound: bound === undefined ? null : { origin: bound.origin ?? "root", sessionId: bound.session?.header?.id ?? null, ambiguous: bound.ambiguous ?? false },
      },
      note: "服务形状是 P1 的实现依据：sandboxPolicy 需有 registerWritableRoot；sessions/agents 的方法名决定后续取会话方式。",
    };
  }

  const resolved = resolveSession(exec, bound, services);

  if (action === "status") {
    const grants = resolved.session === null ? [] : listGrants(resolved.session);
    return {
      ok: resolved.session !== null,
      action,
      data: {
        session: resolved.session === null ? null : { id: resolved.session.header?.id ?? null, cwd: resolved.session.header?.cwd ?? null },
        resolvedBy: resolved.source,
        candidates: resolved.candidates,
        grants,
        diff: diffGrants(registry, grants),
        registry: { path: registry.path, exists: registry.exists, workspaces: registry.workspaces.length, errors: registry.errors },
      },
      ...(resolved.session === null ? { note: resolved.hint } : {}),
    };
  }

  if (action === "plan") {
    const grants = resolved.session === null ? [] : listGrants(resolved.session);
    return {
      ok: true,
      action,
      data: { diff: diffGrants(registry, grants), note: "plan 只给差异，不授予。" },
    };
  }

  if (action === "grant" || action === "revoke") {
    if (resolved.session === null) {
      return { ok: false, action, error: resolved.hint, data: { candidates: resolved.candidates } };
    }
    const path = args?.path;
    if (action === "grant") {
      const pre = precheckDirectory(path);
      if (!pre.isDirectory) return { ok: false, action, path: String(path ?? ""), error: `目录预检失败：${pre.note}`, data: { pre } };
      const result = grantRoot(services, resolved.session, pre.path, { label: args?.label ?? null, source: "probe" });
      return {
        ok: result.ok,
        action,
        path: pre.path,
        // v0.8.0：grantRoot 改为「码 + 原始 detail」，diag 输出把码顶上来，保持可读。
        error: result.error ?? result.code ?? null,
        data: {
          sessionId: resolved.session.header?.id ?? null,
          resolvedBy: resolved.source,
          grants: listGrants(resolved.session),
          precheck: pre,
          hint: result.ok
            ? "授予已登记。下一步请用**原生 write 工具**往该目录写一个文件：成功=授权生效；被拒=授权未生效（把错误原文记进 P0 结果表）。"
            : "授予失败：先看 error。若是路径/权限问题按提示修正；若是 inject 缺失，说明 sandboxPolicy 服务未就绪。",
        },
      };
    }
    const result = revokeRoot(resolved.session, path, "probe");
    return {
      ok: result.ok,
      action,
      path: String(path ?? ""),
      error: result.error ?? result.code ?? null,
      data: { sessionId: resolved.session.header?.id ?? null, grants: listGrants(resolved.session) },
    };
  }

  return { ok: false, action, error: `未知 action: ${action ?? "(缺省)"}（inspect / status / plan / grant / revoke）` };
}

/** 渲染探针结果（工具 render 共用；纯函数，可单测）。 */
export function renderProbe(value) {
  const lines = [];
  const head = value?.ok === true ? "✅" : "❌";
  lines.push(`${head} ws_probe ${value?.action ?? "?"}${value?.path ? ` · ${value.path}` : ""}`);
  if (value?.error) lines.push(`error: ${value.error}`);
  const data = value?.data ?? {};
  if (data.sessionId) lines.push(`session: ${data.sessionId}（取自 ${data.resolvedBy ?? "?"}）`);
  if (data.resolvedBy && !data.sessionId) lines.push(`resolvedBy: ${data.resolvedBy}`);
  if (Array.isArray(data.candidates) && data.candidates.length > 0) lines.push(`candidates: ${data.candidates.join(" / ")}`);
  if (Array.isArray(data.grants) && data.action !== undefined) {
    lines.push(data.grants.length === 0 ? "grants: （空）" : `grants: ${data.grants.length}\n${data.grants.map((g) => `  - ${g.path}${g.source ? ` [${g.source}]` : ""}`).join("\n")}`);
  }
  if (data.diff) {
    lines.push(`待授予 ${data.diff.toGrant.length} · 已授予 ${data.diff.already.length} · 额外 ${data.diff.extra.length}`);
  }
  if (data.services) {
    const s = data.services;
    lines.push(`services: ${s.serviceKeys.join(", ") || "（无匹配）"}`);
    for (const key of ["sandboxPolicy", "sessions", "agents", "tools"]) {
      const shape = s[key];
      lines.push(`  ${key}: ${shape.present ? shape.methods.join(", ") : "缺失"}`);
    }
  }
  if (data.registry) {
    lines.push(`registry: ${data.registry.path}${data.registry.exists ? "" : "（未创建）"} · 工作区 ${data.registry.workspaces ?? "?"} 个`);
    if (data.registry.errors?.length) lines.push(`registry errors: ${data.registry.errors.join("；")}`);
  }
  if (data.precheck) lines.push(`precheck: ${data.precheck.note}`);
  if (data.hint ?? value?.note) lines.push(`提示: ${data.hint ?? value.note}`);
  return [{ type: "text", text: lines.join("\n") }];
}

/** 供单测与 runbook 复用的预检导出（避免测试直接碰 fs 语义的分支判断）。 */
export const __internals = { existsSync };
