// Host 路由：/api/dsh-workspaces/*（抽屉 ↔ 服务层的薄适配，零业务逻辑）。
//
// 分发契约（本环境实测教训，来自 @local/agent-bridge/lib/routes.js）：
//   - 每条路由必须声明 requestBody: "buffered"（缺则分发层直接 HTTP 400）；
//   - GET 路由同时接受 HEAD；POST 用 await request.json() 读体；
//   - 返回标准 Response。
// 鉴权由 dsh-web 的签名 Cookie 承担：这些路由只能从 GUI 内部调用，不能裸 curl 验证。
// 接口契约见 docs/P1-CONTRACT.md（client 半区唯一依赖）。
import { loadRegistry, registryPath } from "./manifest.js";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function readJson(request) {
  try {
    const value = await request.json();
    return value !== null && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/**
 * 组装处理器。
 * @param {{getBound: () => object|undefined, snapshot: (session: object|null) => object, ensureFor: (session: object|null, options?: object) => object, revoke: (session: object|null, path: string) => object, addManual: (session: object|null, path: string) => object, resolveSession: (exec?: object) => object|undefined}} controller
 */
export function makeHandlers(controller) {
  const sessionOf = () => controller.resolveSession(undefined) ?? controller.getBound?.()?.session;
  return {
    status: () => json(controller.snapshot(sessionOf() ?? null)),
    /** 只读：注册表原文解析结果（排查 YAML 写错时用）。 */
    registry: () => {
      const registry = loadRegistry();
      return json({ ok: registry.ok, path: registry.path, exists: registry.exists, version: registry.version, workspaces: registry.workspaces, errors: registry.errors });
    },
    path: () => json({ path: registryPath() }),
    /** 授予当前工作区的 rw 根；body.path 可指定单个根。 */
    grant: async (request) => {
      const session = sessionOf() ?? null;
      if (session === null) return json({ ok: false, error: "没有活跃会话，无法授予" }, 409);
      const body = await readJson(request);
      const only = typeof body.path === "string" && body.path.trim() !== "" ? body.path.trim() : null;
      const result = controller.ensureFor(session, { source: "ui", only: only ?? undefined });
      return json(
        {
          ok: result.failed.length === 0,
          granted: result.granted,
          failed: result.failed,
          active: controller.snapshot(session).active,
          requested: only ?? "all",
        },
        result.failed.length === 0 ? 200 : 207,
      );
    },
    /**
     * 主动批准一个任意目录（本会话级，不写注册表）。body.path 必填。
     * 等价于一次人工授权：先过 lib/safety.js 的闸门，再走同一个 grantRoot 执行面。
     */
    add: async (request) => {
      const session = sessionOf() ?? null;
      if (session === null) return json({ ok: false, error: "没有活跃会话，无法添加目录" }, 409);
      const body = await readJson(request);
      const result = controller.addManual(session, body?.path);
      return json(
        { ok: result.ok, path: result.path ?? null, error: result.error ?? null, active: controller.snapshot(session).active },
        result.ok ? 200 : 400,
      );
    },
    /** 撤销单个根；body.path 必填。 */
    revoke: async (request) => {
      const session = sessionOf() ?? null;
      if (session === null) return json({ ok: false, error: "没有活跃会话，无法撤销" }, 409);
      const body = await readJson(request);
      if (typeof body.path !== "string" || body.path.trim() === "") return json({ ok: false, error: "缺少 path" }, 400);
      const result = controller.revoke(session, body.path);
      return json({ ok: result.ok, revoked: result.path, error: result.error ?? null, active: controller.snapshot(session).active }, result.ok ? 200 : 400);
    },
  };
}

/** 注册六条路由；返回 disposer。 */
export function registerRoutes(ctx, controller) {
  const handlers = makeHandlers(controller);
  const defs = [
    { path: "/api/dsh-workspaces/status", methods: ["GET", "HEAD"], fetch: () => handlers.status() },
    { path: "/api/dsh-workspaces/registry", methods: ["GET", "HEAD"], fetch: () => handlers.registry() },
    { path: "/api/dsh-workspaces/path", methods: ["GET", "HEAD"], fetch: () => handlers.path() },
    { path: "/api/dsh-workspaces/grant", methods: ["POST"], fetch: (request) => handlers.grant(request) },
    { path: "/api/dsh-workspaces/add", methods: ["POST"], fetch: (request) => handlers.add(request) },
    { path: "/api/dsh-workspaces/revoke", methods: ["POST"], fetch: (request) => handlers.revoke(request) },
  ];
  const disposers = defs.map((def) => ctx.connection.fetch.register({ ...def, requestBody: "buffered" }));
  return () =>
    disposers.forEach((dispose) => {
      try {
        dispose?.();
      } catch {
        /* 卸载期忽略 */
      }
    });
}
