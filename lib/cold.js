// v0.5.2 冷会话解析：切会话瞬间「目标会话还没进 agents.list」的竞态兜底。
//
// 真机证据（~/.dsh/workspaces/diag.log，2026-12-11T10:26:58）：
//   10:26:58.740 请求 session-bdb5b9f4 → 解析成 session-094c40cc（agentCount=2，目标不在列表里）
//   10:26:58.766 宿主 agent/created: bdb5b9f4 —— 即目标会话 26ms 后才 live
// 旧逻辑此时回落到「绑定会话」= 读到另一个工作区的根，胶囊随即滞留/显示未打开。
//
// 正确做法：用宿主 sessionQuery 服务（冷读持久化语料，不需要会话 live）按 id 取 header.cwd，
// 拿到 cwd 就足以判定工作区；绝不拿别的会话顶替。
export const DEFAULT_TTL_MS = 4000;

/**
 * 建一个 id → cwd 的冷索引（懒加载 + 4s TTL + 单飞，避免每次请求都扫一遍语料）。
 * @param {{serviceOf?: () => any, ttlMs?: number}} [options] serviceOf 返回宿主 sessionQuery 服务
 * @returns {{cwdOf: (id: string) => Promise<string|null>, refresh: () => Promise<Map<string,string>>, reset: () => void}}
 */
export function createColdIndex(options = {}) {
  const ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : DEFAULT_TTL_MS;
  const serviceOf = typeof options.serviceOf === "function" ? options.serviceOf : () => undefined;
  let map = new Map();
  let at = 0;
  let inflight = null;

  const currentService = () => {
    try {
      return serviceOf();
    } catch {
      return undefined;
    }
  };

  const refresh = () => {
    if (inflight !== null) return inflight;
    const service = currentService();
    if (typeof service?.listSessions !== "function") return Promise.resolve(map);
    inflight = Promise.resolve()
      .then(() => service.listSessions())
      .then((records) => {
        const next = new Map();
        for (const record of Array.isArray(records) ? records : []) {
          const id = record?.header?.id;
          const cwd = record?.header?.cwd;
          if (typeof id === "string" && id !== "" && typeof cwd === "string" && cwd !== "") next.set(id, cwd);
        }
        map = next;
        at = Date.now();
        return map;
      })
      .catch(() => map)
      .then((value) => {
        inflight = null;
        return value;
      });
    return inflight;
  };

  /**
   * 按会话 id 取 cwd。命中缓存且未过期直接返回；未命中则刷新一次语料（单飞）。
   * @param {string} id 会话 id（已归一）
   * @returns {Promise<string|null>} 绝对 cwd；查不到为 null（永不抛）
   */
  const cwdOf = async (id) => {
    if (typeof id !== "string" || id === "") return null;
    if (map.has(id) && Date.now() - at <= ttlMs) return map.get(id) ?? null;
    const fresh = await refresh();
    return fresh.get(id) ?? null;
  };

  return {
    cwdOf,
    refresh,
    reset: () => {
      map = new Map();
      at = 0;
      inflight = null;
    },
  };
}
