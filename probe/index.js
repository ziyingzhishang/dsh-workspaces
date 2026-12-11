// P0 探针插件入口（独立可卸）：@local/dsh-workspaces-probe。
//
// 加载契约（Loader 插件）：export function apply(ctx, config) + export const inject。
// 未声明的服务直接 ctx.<service> 会 application:failed（"cannot get property X without inject"），
// 所以 inject 只列真正用到的：tools（注册工具）、sandboxPolicy（授予可写根）。
// agent/created 是事件监听，不需要 inject。
//
// 开关（二选一，避免改 profile 配置即可启停探针）：
//   - 环境变量 DSH_WORKSPACES_PROBE=1
//   - 闸门文件 ~/.dsh/workspaces/probe.on 存在
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runProbe, renderProbe } from "../lib/probe.js";

export const name = "dsh-workspaces-probe";
// 注意：只 inject tools。sandboxPolicy 不写进 inject —— 探针的存在意义之一恰恰是
// 「在宿主没有该服务时也能加载并报告缺失」，写进 inject 会让插件直接 application:failed，
// 反而看不到诊断信息。改用 safeGet 宽容读取，缺失时交由 grantRoot 归一报错。
export const inject = ["tools"];

/** 宽容读取宿主服务：未 inject 的服务访问会抛错，这里降级为 undefined（fail-open 仅用于诊断）。 */
export function safeGet(ctx, key) {
  try {
    return ctx?.[key];
  } catch {
    return undefined;
  }
}

/** 收集探针要看的服务（inspect 与 grant 共用同一份形状）。 */
export function collectServices(ctx) {
  return {
    sandboxPolicy: safeGet(ctx, "sandboxPolicy"),
    sessions: safeGet(ctx, "sessions"),
    agents: safeGet(ctx, "agents"),
    tools: safeGet(ctx, "tools"),
  };
}

/** 探针闸门：放行条件见文件头注释。 */
export function probeEnabled() {
  if (process.env.DSH_WORKSPACES_PROBE === "1") return true;
  try {
    return existsSync(join(homedir(), ".dsh/workspaces/probe.on"));
  } catch {
    return false;
  }
}

/**
 * 装配探针。
 * @param {object} ctx - Cordis 插件上下文。
 * @returns {() => void} disposer（Fiber 卸载时调用）。
 */
export function apply(ctx) {
  if (!probeEnabled()) {
    // 静默不注册：探针未开启时插件零副作用（不注册工具、不监听事件）。
    return () => {};
  }

  /** agent/created 捕获到的最近根 Agent（探针取会话的兜底来源）。 */
  let bound;
  let rootAgents = 0;

  const disposeEvents = ctx.on("agent/created", ({ agent, source }) => {
    const session = agent?.session;
    if (session === undefined || session === null) return;
    if (session.header?.origin === "subagent") return;
    rootAgents += 1;
    bound = { session, origin: source ?? "root", ambiguous: rootAgents > 1 };
  });

  const disposeTool = ctx.tools.register({
    name: "ws_probe",
    description:
      "P0 权限边界探针。inspect=打印宿主服务形状；status=当前会话已授予的可写根 + 注册表差异；" +
      "plan=只算差异不授予；grant/revoke=对当前会话授予/撤销一个物理绝对目录（仅内存态，不影响配置）。" +
      "授予后必须用原生 write/bash 工具验证写入是否真的放行——探针自己不走沙箱，不能作为证据。",
    parameters: {
      action: {
        type: "string",
        required: true,
        enum: ["inspect", "status", "plan", "grant", "revoke"],
        description: "inspect / status / plan / grant / revoke",
      },
      path: { type: "string", description: "grant/revoke 用的物理绝对目录（如 /tmp/dsw-probe）" },
      label: { type: "string", description: "授予备注（可选）" },
    },
    output: {
      schema: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          action: { type: "string" },
          path: { type: "string" },
          error: { type: "string" },
          note: { type: "string" },
        },
      },
      render: (_args, value) => renderProbe(value),
    },
    execute: async (args, exec) => {
      try {
        return runProbe(args?.action, args ?? {}, { ctx, services: collectServices(ctx), exec, bound });
      } catch (error) {
        return { ok: false, action: args?.action, error: `探针内部异常：${error?.message ?? error}` };
      }
    },
  });

  return () => {
    try {
      disposeTool?.();
    } catch {
      /* 卸载期忽略 */
    }
    try {
      disposeEvents?.();
    } catch {
      /* 卸载期忽略 */
    }
  };
}
