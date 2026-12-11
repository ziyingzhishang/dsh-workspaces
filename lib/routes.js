// Host 路由：/api/dsh-workspaces/*（面板/抽屉 ↔ 服务层的薄适配，零业务逻辑）。
//
// 分发契约（本环境实测教训，来自 @local/agent-bridge/lib/routes.js）：
//   - 每条路由必须声明 requestBody: "buffered"（缺则分发层直接 HTTP 400）；
//   - GET 路由同时接受 HEAD；
//   - 返回标准 Response。
// 鉴权由 dsh-web 的签名 Cookie 承担：这些路由只能从 GUI 内部调用，不能裸 curl 验证。
import { loadRegistry, registryPath } from "./manifest.js";
import { listGrants, diffGrants } from "./grants.js";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * 组装处理器。bound 由 index.js 维护（agent/created 捕获的活跃根 Agent）。
 * @param {() => object|undefined} getBound
 */
export function makeHandlers(getBound) {
  const snapshot = () => {
    const registry = loadRegistry();
    const bound = getBound?.();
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
    };
  };

  return {
    status: () => json(snapshot()),
    /** 只读：注册表原文解析结果（排查 YAML 写错时用）。 */
    registry: () => {
      const registry = loadRegistry();
      return json({ ok: registry.ok, path: registry.path, exists: registry.exists, version: registry.version, workspaces: registry.workspaces, errors: registry.errors });
    },
    path: () => json({ path: registryPath() }),
  };
}

/** 注册三条只读路由；返回 disposer。 */
export function registerRoutes(ctx, getBound) {
  const handlers = makeHandlers(getBound);
  const defs = [
    { path: "/api/dsh-workspaces/status", methods: ["GET", "HEAD"], fetch: () => handlers.status() },
    { path: "/api/dsh-workspaces/registry", methods: ["GET", "HEAD"], fetch: () => handlers.registry() },
    { path: "/api/dsh-workspaces/path", methods: ["GET", "HEAD"], fetch: () => handlers.path() },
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
