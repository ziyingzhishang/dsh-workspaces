// 手动添加目录的路径闸门（纯函数 + 真实 fs，便于单测）。
//
// 背景：注册表里声明的 rw 根是「设计期」的授权，用户想临时把某个目录也纳入写边界时走 /add。
// 这个动作等价于一次主动批准，所以入参必须比注册表更严：
//   1) 允许 ~ 展开，但最终必须是绝对路径；
//   2) 必须是已存在的真实目录（不跟随符号链接，避免「批准 /tmp/x 实际批到别处」）；
//   3) 拒绝系统目录与家目录祖先——误批 / 或 /Users 等于把整台机器交给会话。
//
// 这里不做「是否在注册表内」的判断：重复添加由 grantRoot 幂等吸收，client 会显示「已是可写」。
import { existsSync, lstatSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, normalize } from "node:path";

/** 允许穿透 /var 与 /private 拒绝清单的临时区（macOS 的 mkdtemp 落在 /var/folders）。 */
const TEMP_ALLOW = ["/var/folders/", "/private/var/folders/"];

/** 明确不接受的系统目录（等于/后代都拒绝）。 */
const SYSTEM_DENY = [
  "/System",
  "/Library",
  "/private",
  "/usr",
  "/bin",
  "/sbin",
  "/etc",
  "/var",
  "/dev",
  "/Volumes",
  "/Applications",
  "/cores",
  "/opt",
];

function stripSep(input) {
  if (typeof input !== "string") return "";
  return input.length > 1 ? input.replace(/\/+$/, "") : input;
}

/** 展开 ~ / ~/xxx；其余原样返回（不做路径猜测）。 */
export function expandHome(input, home = homedir()) {
  if (typeof input !== "string") return "";
  const s = input.trim();
  if (s === "~") return home;
  if (s.startsWith("~/")) return `${home}${s.slice(1)}`;
  return s;
}

/**
 * 命中拒绝规则时返回错误码（v0.8.0：不再写死中文，由客户端本地化），否则 null。
 * 码：deny-root / deny-home / deny-ancestor / deny-system。
 */
export function denyReason(abs, home = homedir()) {
  if (abs === "/") return "deny-root";
  if (abs === home) return "deny-home";
  if (home.startsWith(`${abs}/`)) return "deny-ancestor";
  for (const denied of SYSTEM_DENY) {
    const hit = abs === denied || abs.startsWith(`${denied}/`);
    if (!hit) continue;
    if (TEMP_ALLOW.some((prefix) => abs.startsWith(prefix))) return null;
    return "deny-system";
  }
  return null;
}

/**
 * 校验一个「手动添加」的目录。
 * 失败返回 { ok:false, code, error }：code 供客户端本地化，error 只放原始 OS detail（多为 null）。
 * @param {string} input 用户输入的路径（可含 ~）
 * @param {string} [home]
 * @returns {{ok: true, path: string} | {ok: false, code: string, error: string|null}}
 */
export function guardAddPath(input, home = homedir()) {
  const raw = expandHome(input, home);
  if (raw === "") return { ok: false, code: "empty-path", error: null };
  if (!isAbsolute(raw)) return { ok: false, code: "not-absolute", error: null };
  const abs = stripSep(normalize(raw));
  const denied = denyReason(abs, home);
  if (denied !== null) return { ok: false, code: denied, error: null };

  try {
    if (!existsSync(abs)) return { ok: false, code: "missing-dir", error: null };
  } catch (error) {
    return { ok: false, code: "fs-unreadable", error: String(error?.message ?? error) };
  }
  try {
    if (lstatSync(abs).isSymbolicLink()) return { ok: false, code: "symlink", error: null };
    const stat = statSync(abs);
    if (!stat.isDirectory()) return { ok: false, code: "not-dir", error: null };
  } catch (error) {
    return { ok: false, code: "fs-unreadable", error: String(error?.message ?? error) };
  }
  return { ok: true, path: abs };
}
