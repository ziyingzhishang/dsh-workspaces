// Host 路由：/api/dsh-workspaces/*（抽屉 ↔ 服务层的薄适配，零业务逻辑）。
//
// 分发契约（本环境实测教训，来自 @local/agent-bridge/lib/routes.js）：
//   - 每条路由必须声明 requestBody: "buffered"（缺则分发层直接 HTTP 400）；
//   - GET 路由同时接受 HEAD；POST 用 await request.json() 读体；
//   - 返回标准 Response。
// 鉴权由 dsh-web 的签名 Cookie 承担：这些路由只能从 GUI 内部调用，不能裸 curl 验证。
// 接口契约见 docs/P1-CONTRACT.md（client 半区唯一依赖）。
import { loadRegistry, registryPath } from "./manifest.js";
import { diag } from "./diag.js";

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
 * @param {{getBound: () => object|undefined, snapshot: (session: object|null) => object, ensureFor: (session: object|null, options?: object) => object, revoke: (session: object|null, path: string) => object, addManual: (session: object|null, path: string) => object, setMode: (session: object|null, path: string, mode: string) => object, removeRoot: (session: object|null, path: string) => object, resolveSession: (exec?: object) => object|undefined}} controller
 */
export function makeHandlers(controller) {
  // requestedId：浏览器带来的 sessionId（v0.5）。抽屉挂在 slot 上，宿主只给 id 字符串。
  // v0.5.2：解析是异步的（可能走 sessionQuery 冷读持久化语料），且**不再回落到绑定会话**——
  // 带 session 参数却解析不到时返回 null，由上层标 pending，让客户端短退避重试。
  const normalizeRequested = (requestedId) =>
    typeof requestedId === "string" && requestedId.trim() !== "" ? requestedId.trim() : null;

  const sessionOf = async (requestedId, tag) => {
    const session = (await controller.resolveSession(undefined, requestedId ?? null)) ?? null;
    // v0.5.2 诊断（debug.on 存在时才写）：解析成了谁、是 live 命中还是冷读。
    diag("resolve", {
      tag: tag ?? null,
      requested: normalizeRequested(requestedId),
      resolved: session?.header?.id ?? null,
      cwd: session?.header?.cwd ?? null,
      via: session?.cold === true ? "cold" : session !== null ? "live" : "pending",
    });
    return session;
  };

  // 失败响应统一形状（v0.8.0）：{ ok:false, code, error }。error 只放原始 OS/宿主 detail（可 null），
  // 用户可见文案由客户端按 code 本地化。
  const fail = (code, error = null, status = 400) => json({ ok: false, code, error }, status);
  /** 内层结果（safety / grants / index）失败 → 透传其 code，error 只放 detail。 */
  const failFrom = (result) => fail(result?.code ?? "internal", result?.error ?? null, 400);

  return {
    status: async (request) => {
      let requested = null;
      let url = null;
      try {
        const parsed = new URL(request.url);
        requested = normalizeRequested(parsed.searchParams.get("session"));
        url = `${parsed.pathname}${parsed.search}`;
      } catch {
        /* 测试或非标准 Request（无 url）→ 回落绑定会话 */
      }
      const session = await sessionOf(requested, "status");
      const pending = requested !== null && session === null;
      // v0.5.1 诊断：请求原始 URL（判 ?session= 是否真的到达）+ 宿主可见的会话清单。
      let surface = null;
      try {
        surface = typeof controller.diagInfo === "function" ? controller.diagInfo() : null;
      } catch {
        surface = null;
      }
      diag("status", {
        method: request?.method ?? null,
        url,
        requested: typeof requested === "string" && requested !== "" ? requested : null,
        resolved: session?.header?.id ?? null,
        cwd: session?.header?.cwd ?? null,
        surface,
      });
      return json({ ...controller.snapshot(session ?? null), pending });
    },
    /** 只读：注册表原文解析结果（排查 YAML 写错时用）。 */
    registry: () => {
      const registry = loadRegistry();
      return json({ ok: registry.ok, path: registry.path, exists: registry.exists, version: registry.version, workspaces: registry.workspaces, errors: registry.errors });
    },
    path: () => json({ path: registryPath() }),
    /** 授予当前工作区的 rw 根；body.path 可指定单个根。 */
    grant: async (request) => {
      const body = await readJson(request);
      const session = await sessionOf(body.sessionId, "grant") ?? null;
      if (session === null) return fail("no-session", null, 409);
      const only = typeof body.path === "string" && body.path.trim() !== "" ? body.path.trim() : null;
      const result = controller.ensureFor(session, { source: "ui", only: only ?? undefined });
      return json(
        {
          ok: result.failed.length === 0,
          granted: result.granted,
          failed: result.failed,
          scope: result.scope ?? null,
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
      const body = await readJson(request);
      const session = await sessionOf(body.sessionId, "add") ?? null;
      if (session === null) return fail("no-session", null, 409);
      const result = controller.addManual(session, body?.path);
      if (!result.ok) return failFrom(result);
      return json({ ok: true, path: result.path ?? null, error: null, scope: result.scope ?? null, active: controller.snapshot(session).active });
    },
    /** 切换根的读写模式（v0.3：写覆盖层，行不消失）。body.path + body.mode 必填。 */
    setmode: async (request) => {
      const body = await readJson(request);
      const session = await sessionOf(body.sessionId, "setmode") ?? null;
      if (session === null) return fail("no-session", null, 409);
      if (typeof body.path !== "string" || body.path.trim() === "") return fail("missing-path");
      if (body.mode !== "rw" && body.mode !== "ro") return fail("missing-mode");
      const result = controller.setMode(session, body.path, body.mode);
      if (!result.ok) return failFrom(result);
      return json({ ok: true, path: result.path ?? null, mode: result.mode ?? null, changed: result.changed === true, error: null, appliedTo: result.appliedTo ?? null, scope: result.scope ?? null, active: controller.snapshot(session).active });
    },
    /** 移除覆盖层新增的根；body.path 必填。声明根不可移除。 */
    remove: async (request) => {
      const body = await readJson(request);
      const session = await sessionOf(body.sessionId, "remove") ?? null;
      if (session === null) return fail("no-session", null, 409);
      if (typeof body.path !== "string" || body.path.trim() === "") return fail("missing-path");
      const result = controller.removeRoot(session, body.path);
      if (!result.ok) return failFrom(result);
      return json({ ok: true, path: result.path ?? null, error: null, scope: result.scope ?? null, active: controller.snapshot(session).active });
    },
    /** 撤销单个根（等价 setmode ro，兼容旧调用）；body.path 必填。 */
    revoke: async (request) => {
      const body = await readJson(request);
      const session = await sessionOf(body.sessionId, "revoke") ?? null;
      if (session === null) return fail("no-session", null, 409);
      if (typeof body.path !== "string" || body.path.trim() === "") return fail("missing-path");
      const result = controller.revoke(session, body.path);
      if (!result.ok) return failFrom(result);
      return json({ ok: true, revoked: result.path, error: null, active: controller.snapshot(session).active });
    },
    /**
     * v0.6.1：收回「本会话级」的额外根（审批卡批准 / 添加目录得来的根），body.path 必填。
     * 与 /revoke 的区别：本路由 dispose 掉授予登记（根从边界里消失），不写覆盖层；
     * cwd 主边界与已登记工作区根会被拒绝并给出引导。
     */
    revokegrant: async (request) => {
      const body = await readJson(request);
      const session = await sessionOf(body.sessionId, "revoke-grant") ?? null;
      if (session === null) return fail("no-session", null, 409);
      if (typeof body.path !== "string" || body.path.trim() === "") return fail("missing-path");
      const result = controller.revokeSessionGrant(session, body.path);
      if (!result.ok) return failFrom(result);
      return json({ ok: true, path: result.path ?? null, source: result.source ?? null, error: null, active: result.active ?? controller.snapshot(session).active });
    },
    /** v0.4：设置子代理继承开关。body.workspaceId 省略 = 改全局默认；body.enabled 必填。 */
    inherit: async (request) => {
      const body = await readJson(request);
      if (typeof body.enabled !== "boolean") return fail("missing-enabled");
      const session = (await sessionOf(body.sessionId, "inherit")) ?? null;
      const snapshot = controller.snapshot(session ?? null);
      const workspaceId = typeof body.workspaceId === "string" && body.workspaceId.trim() !== "" ? body.workspaceId.trim() : (snapshot?.active?.workspaceId ?? null);
      const result = controller.setInherit(workspaceId, body.enabled);
      if (!result.ok) return failFrom(result);
      return json({
        ok: true,
        workspaceId: result.workspaceId ?? null,
        subagentInherit: result.subagentInherit ?? null,
        path: result.path ?? null,
        error: null,
        settings: snapshot.settings ?? null,
        active: controller.snapshot(session ?? null).active,
      });
    },
  };
}

/** 注册路由（十条）；返回 disposer。 */
export function registerRoutes(ctx, controller) {
  const handlers = makeHandlers(controller);
  const defs = [
    { path: "/api/dsh-workspaces/status", methods: ["GET", "HEAD"], fetch: (request) => handlers.status(request) },
    { path: "/api/dsh-workspaces/registry", methods: ["GET", "HEAD"], fetch: () => handlers.registry() },
    { path: "/api/dsh-workspaces/path", methods: ["GET", "HEAD"], fetch: () => handlers.path() },
    { path: "/api/dsh-workspaces/grant", methods: ["POST"], fetch: (request) => handlers.grant(request) },
    { path: "/api/dsh-workspaces/add", methods: ["POST"], fetch: (request) => handlers.add(request) },
    { path: "/api/dsh-workspaces/revoke", methods: ["POST"], fetch: (request) => handlers.revoke(request) },
    { path: "/api/dsh-workspaces/setmode", methods: ["POST"], fetch: (request) => handlers.setmode(request) },
    { path: "/api/dsh-workspaces/remove", methods: ["POST"], fetch: (request) => handlers.remove(request) },
    { path: "/api/dsh-workspaces/revoke-grant", methods: ["POST"], fetch: (request) => handlers.revokegrant(request) },
    { path: "/api/dsh-workspaces/inherit", methods: ["POST"], fetch: (request) => handlers.inherit(request) },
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
