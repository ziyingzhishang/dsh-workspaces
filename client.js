/* ==========================================================================
 * @local/dsh-workspaces — Client 半区（plain JS 动态模块，无构建步骤）
 * 标题旁「工作区」胶囊（三段状态）+ 点开后的工作区抽屉（A3 形态）。
 *
 * 硬约束（docs/P1-CONTRACT.md）：
 *   - 数据只经三条路由 /api/dsh-workspaces/{status,grant,revoke}，不直连引擎；
 *   - 胶囊挂 conversation.session.header.actions，若该槽不渲染回退
 *     conversation.session.header.utilities（同组件 + 单例守卫，避免双显）；
 *   - CSS 只用 --dsw-alias-* 实名 token 且每个 var() 带逗号回退；
 *   - 三段胶囊文案：未打开 →「工作区」；正常 →「3 根 · 1 只读」；
 *     有 lost →「1/3 根 · 2 lost」+ 警示色。
 * ========================================================================== */
window.__ModuleLoader__.load({
  id: "@local/dsh-workspaces",
  factory(require) {
    const React = require("react");
    const { useState, useEffect, useCallback } = React;
    const h = React.createElement;

    /* ---------------------------- 样式（实名 token + 回退） ---------------------------- */
    const CSS = `
.dsw-host{position:relative;display:inline-flex}
.dsw-chip{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:13px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-primary,#f9fafb);font-size:12px;line-height:1;cursor:pointer;transition:background .15s ease,border-color .15s ease}
.dsw-chip:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
.dsw-chip--open{border-color:var(--dsw-alias-state-business-primary,#3b82f6)}
.dsw-chip-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-label-tertiary,#adb2b8);flex:none}
.dsw-chip--on .dsw-chip-dot{background:var(--dsw-alias-state-success-primary,#22c55e)}
.dsw-chip--warn .dsw-chip-dot{background:var(--dsw-alias-state-warn-primary,#f59e0b)}
.dsw-chip--warn{color:var(--dsw-alias-state-warn-label,#fbbf24);border-color:var(--dsw-alias-state-warn-primary,#f59e0b)}
.dsw-chip-text{white-space:nowrap}
.dsw-mask{position:fixed;inset:var(--dsh-frame-chrome-top,0px) 0 0;z-index:1000;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.42));backdrop-filter:var(--dsw-mask-blur,none)}
.dsw-panel{position:fixed;top:var(--dsh-frame-chrome-top,0px);right:0;bottom:0;z-index:1001;width:320px;background:var(--dsw-alias-bg-base,#151517);border-left:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));display:flex;flex-direction:column;box-shadow:-12px 0 32px rgba(0,0,0,.35)}
.dsw-hd{padding:14px 16px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(255,255,255,.06));display:flex;align-items:flex-start}
.dsw-hd-main{flex:1;min-width:0}
.dsw-hd-name{font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary,#f9fafb)}
.dsw-hd-id{font-size:12px;color:var(--dsw-alias-label-caption,#666a70);margin-top:2px}
.dsw-close{background:none;border:none;color:var(--dsw-alias-label-tertiary,#adb2b8);font-size:18px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px}
.dsw-close:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#f9fafb)}
.dsw-body{flex:1;overflow-y:auto;padding:10px 0}
.dsw-empty{padding:16px;font-size:13px;color:var(--dsw-alias-label-tertiary,#adb2b8);line-height:1.6}
.dsw-rows{padding:0 12px}
.dsw-row{display:flex;align-items:flex-start;gap:10px;padding:8px 6px;border-radius:8px}
.dsw-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.05))}
.dsw-badge{flex:none;width:22px;height:18px;border-radius:4px;font-size:11px;font-weight:700;line-height:18px;text-align:center;margin-top:1px}
.dsw-badge--rw{background:var(--dsw-alias-state-business-tertiary,rgba(59,130,246,.18));color:var(--dsw-alias-state-business-primary,#3b82f6)}
.dsw-badge--ro{background:var(--dsw-alias-bg-layer-3,#353638);color:var(--dsw-alias-label-tertiary,#adb2b8)}
.dsw-row-main{flex:1;min-width:0}
.dsw-row-path{font-size:12px;color:var(--dsw-alias-label-primary,#f9fafb);word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.dsw-row--lost .dsw-row-path{color:var(--dsw-alias-state-warn-label,#fbbf24)}
.dsw-row-meta{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}
.dsw-tag{font-size:11px;line-height:1;padding:2px 6px;border-radius:4px}
.dsw-tag--main{background:var(--dsw-alias-state-business-tertiary,rgba(59,130,246,.18));color:var(--dsw-alias-state-business-primary,#3b82f6)}
.dsw-tag--lost{background:var(--dsw-alias-state-warn-tertiary,rgba(245,158,11,.18));color:var(--dsw-alias-state-warn-label,#fbbf24)}
.dsw-tag--missing-dir{background:var(--dsw-alias-bg-layer-3,#353638);color:var(--dsw-alias-state-error-primary,#ef4444)}
.dsw-banner{margin:10px 16px 4px;padding:10px 12px;border-radius:8px;background:var(--dsw-alias-state-warn-tertiary,rgba(245,158,11,.16));border:1px solid var(--dsw-alias-state-warn-primary,rgba(245,158,11,.4))}
.dsw-banner-text{font-size:13px;color:var(--dsw-alias-state-warn-label,#fbbf24)}
.dsw-error{margin:10px 16px 4px;padding:8px 12px;border-radius:8px;font-size:12px;color:var(--dsw-alias-state-error-primary,#ef4444);background:var(--dsw-alias-bg-layer-3,#353638)}
.dsw-hint{padding:10px 16px;font-size:11px;color:var(--dsw-alias-label-caption,#666a70);border-top:1px solid var(--dsw-alias-border-l1,rgba(255,255,255,.06))}
.dsw-ft{padding:12px 16px;border-top:1px solid var(--dsw-alias-border-l1,rgba(255,255,255,.06))}
.dsw-grant{width:100%;height:34px;border-radius:8px;border:none;cursor:pointer;font-size:13px;font-weight:600;color:var(--dsw-alias-label-on-color,#fff);background:var(--dsw-alias-button-primary-fill,#3b82f6)}
.dsw-grant:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#2f6bd6)}
.dsw-grant:disabled{opacity:.6;cursor:not-allowed}
`;

    /* ---------------------------- 纯函数 ---------------------------- */
    /** 去掉尾斜杠（POSIX；宿主为 macOS/Linux）。 */
    function stripTrailingSep(input) {
      if (typeof input !== "string") return "";
      let out = input.trim();
      while (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1);
      return out;
    }

    /** root 是否是 target 的祖先或自身（按路径段比较，避免 /a/bc 命中 /a/b）。 */
    function isWithin(root, target) {
      const r = stripTrailingSep(root);
      const t = stripTrailingSep(target);
      if (r === "" || t === "") return false;
      if (r === t) return true;
      return t.startsWith(r + "/");
    }

    /**
     * 胶囊三段状态（契约 §3 文案）：
     *   - 未打开（workspaceId 为空）→「工作区」
     *   - 正常（无 lost）→「N 根 · M 只读」（无只读根时「N 根」）
     *   - 有 lost →「held/N 根 · M lost」+ 警示色
     */
    function chipState(active) {
      const workspaceId = active?.workspaceId ?? null;
      if (workspaceId === null || workspaceId === undefined) {
        return { cls: "idle", text: "工作区", workspaceName: null };
      }
      const rw = (active?.expected ?? []).length;
      const ro = (active?.readonly ?? []).length;
      const missing = (active?.missing ?? []).length;
      if (missing > 0) {
        const held = Math.max(0, rw - missing);
        return { cls: "warn", text: `${held}/${rw} 根 · ${missing} lost`, workspaceName: active.workspaceName };
      }
      return { cls: "on", text: ro > 0 ? `${rw} 根 · ${ro} 只读` : `${rw} 根`, workspaceName: active.workspaceName };
    }

    /**
     * 抽屉根列表：合并 rw（expected）+ ro（readonly）根，逐根标出
     * 主根（cwd 最长前缀命中）、lost（rw 未授予）、目录存在性。
     */
    function rootRows(active) {
      const cwd = stripTrailingSep(active?.cwd);
      const expected = (active?.expected ?? []).map((r) => ({
        path: stripTrailingSep(r?.path),
        mode: "rw",
        exists: r?.exists !== false,
      }));
      const readonly = (active?.readonly ?? []).map((r) => ({
        path: stripTrailingSep(r?.path),
        mode: "ro",
        exists: r?.exists !== false,
      }));
      const all = [...expected, ...readonly].filter((r) => r.path !== "");

      let mainPath = null;
      let best = -1;
      for (const r of all) {
        if (isWithin(r.path, cwd) && r.path.length > best) {
          mainPath = r.path;
          best = r.path.length;
        }
      }
      const missing = new Set((active?.missing ?? []).map((p) => stripTrailingSep(p)).filter(Boolean));
      return all.map((r) => ({
        path: r.path,
        mode: r.mode,
        exists: r.exists,
        main: r.path === mainPath,
        lost: r.mode === "rw" && missing.has(r.path),
      }));
    }

    /* ---------------------------- 纯视图 ---------------------------- */
    function ChipView(props) {
      const { state, open, onClick } = props || {};
      return h(
        "button",
        {
          type: "button",
          className: `dsw-chip dsw-chip--${state.cls}${open ? " dsw-chip--open" : ""}`,
          title: state.workspaceName ?? "工作区",
          onClick,
        },
        h("span", { className: "dsw-chip-dot" }),
        h("span", { className: "dsw-chip-text" }, state.text),
      );
    }

    function RootRowView(row) {
      return h(
        "div",
        { className: `dsw-row${row.lost ? " dsw-row--lost" : ""}` },
        h("span", { className: `dsw-badge dsw-badge--${row.mode}` }, row.mode === "rw" ? "W" : "R"),
        h(
          "div",
          { className: "dsw-row-main" },
          h("div", { className: "dsw-row-path" }, row.path),
          h(
            "div",
            { className: "dsw-row-meta" },
            row.main ? h("span", { className: "dsw-tag dsw-tag--main" }, "主根") : null,
            row.lost ? h("span", { className: "dsw-tag dsw-tag--lost" }, "lost") : null,
            !row.exists ? h("span", { className: "dsw-tag dsw-tag--missing-dir" }, "目录不存在") : null,
          ),
        ),
      );
    }

    function DrawerView(props) {
      const { active, rows, busy, error, onGrant, onClose } = props || {};
      const workspaceId = active?.workspaceId ?? null;
      const missingCount = (active?.missing ?? []).length;
      return h(
        "div",
        { className: "dsw-drawer", role: "dialog", "aria-modal": "true" },
        h("div", { className: "dsw-mask", onClick: onClose }),
        h(
          "div",
          { className: "dsw-panel" },
          h(
            "div",
            { className: "dsw-hd" },
            h(
              "div",
              { className: "dsw-hd-main" },
              h("div", { className: "dsw-hd-name" }, active?.workspaceName ?? "未匹配工作区"),
              h("div", { className: "dsw-hd-id" }, workspaceId ?? "cwd 不在任何已登记工作区"),
            ),
            h("button", { type: "button", className: "dsw-close", title: "关闭", onClick: onClose }, "×"),
          ),
          h(
            "div",
            { className: "dsw-body" },
            workspaceId == null
              ? h(
                  "div",
                  { className: "dsw-empty" },
                  "当前会话未落在任何已登记工作区。在 ~/.dsh/workspaces/workspaces.yaml 声明工作区后自动识别。",
                )
              : (rows ?? []).length === 0
                ? h("div", { className: "dsw-empty" }, "该工作区没有登记任何根目录。")
                : h("div", { className: "dsw-rows" }, (rows ?? []).map((r) => h(RootRowView, { key: r.path, ...r }))),
            missingCount > 0
              ? h(
                  "div",
                  { className: "dsw-banner" },
                  h("span", { className: "dsw-banner-text" }, `${missingCount} 根未授予 · 一键重授`),
                )
              : null,
            error ? h("div", { className: "dsw-error" }, error) : null,
          ),
          h("div", { className: "dsw-hint" }, "已打开的终端/构建进程要重启才拿到权限"),
          h(
            "div",
            { className: "dsw-ft" },
            h(
              "button",
              { type: "button", className: "dsw-grant", disabled: busy, onClick: onGrant },
              busy ? "授予中…" : "重新授予",
            ),
          ),
        ),
      );
    }

    /* ------------------- 模块级 store（胶囊 ↔ 抽屉跨槽位共享） ------------------- */
    // 胶囊挂在会话标题栏，抽屉挂在 shell.overlay（宿主根层）。
    // 教训（真机复现）：把 position:fixed 的抽屉渲染在 header slot 里，会被祖先的
    // transform/overflow 建立包含块，裁成一条空白横条 —— 所以抽屉必须走根层 overlay。
    const store = { active: null, open: false, busy: false, error: "", loaded: false, subs: new Set() };
    function emit() {
      for (const fn of store.subs) {
        try {
          fn();
        } catch (e) {
          /* 订阅方崩溃不影响其他订阅 */
        }
      }
    }
    function patch(next) {
      Object.assign(store, next);
      emit();
    }
    function subscribe(fn) {
      store.subs.add(fn);
      return () => store.subs.delete(fn);
    }

    /** 取只读快照（返回 active 块；失败返回 null，不抛）。 */
    async function fetchStatus() {
      try {
        const res = await fetch("/api/dsh-workspaces/status", { credentials: "include" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        return data?.active ?? null;
      } catch (e) {
        return null;
      }
    }

    let inFlight = null;
    /** 读只读快照（并发去重）。 */
    function load() {
      if (inFlight === null) {
        inFlight = (async () => {
          try {
            const res = await fetch("/api/dsh-workspaces/status", { credentials: "include" });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            patch({ active: data?.active ?? null, error: "", loaded: true });
          } catch (e) {
            patch({ error: `读取失败：${e?.message ?? e}`, loaded: true });
          } finally {
            inFlight = null;
          }
        })();
      }
      return inFlight;
    }

    /** 重新授予（= 修复 lost）。 */
    async function grantAll() {
      patch({ busy: true, error: "" });
      try {
        const res = await fetch("/api/dsh-workspaces/grant", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await load();
      } catch (e) {
        patch({ error: `授予失败：${e?.message ?? e}` });
      } finally {
        patch({ busy: false });
      }
    }

    /** 订阅 store；store 是不可变替换式更新，订阅方在 emit 后重渲染。 */
    function useStore() {
      const [, force] = useState(0);
      useEffect(() => subscribe(() => force((v) => v + 1)), []);
      return store;
    }

    // 单例守卫：actions 与 utilities 同时注册时，只让第一个真正挂载的实例渲染，
    // 避免会话标题左右两侧各出现一枚胶囊。
    let capsuleClaimed = false;

    /* ---------------------------- 胶囊（会话标题栏） ---------------------------- */
    // 刻意让胶囊自持数据（本地 state + 轮询），不依赖跨槽位订阅：
    // 真机出现过「抽屉有数据、胶囊停在 idle」——订阅链在 slot 重建时不可靠，
    // 标题栏徽标正确性比省一次 fetch 重要得多（本地接口，5s 轮询代价可忽略）。
    function Capsule() {
      const [claim] = useState(() => {
        if (capsuleClaimed) return false;
        capsuleClaimed = true;
        return true;
      });
      const [snap, setSnap] = useState(null);

      useEffect(
        () => () => {
          if (claim) capsuleClaimed = false;
        },
        [claim],
      );

      useEffect(() => {
        if (!claim) return undefined;
        let alive = true;
        const tick = async () => {
          const next = await fetchStatus();
          if (alive) setSnap(next);
        };
        tick();
        const timer = setInterval(tick, 5000);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [claim]);

      if (!claim) return null;
      const state = chipState(snap);
      return h(
        "div",
        { className: "dsw-host" },
        h("style", null, CSS),
        h(ChipView, {
          state,
          open: store.open,
          onClick: () => {
            patch({ open: !store.open, active: snap ?? store.active });
            if (!store.open) load();
          },
        }),
      );
    }

    /* ---------------------------- 抽屉（shell.overlay 根层） ---------------------------- */
    function DrawerOverlay() {
      const state = useStore();

      // ESC 关闭。
      useEffect(() => {
        if (!state.open) return undefined;
        const onKey = (e) => {
          if (e?.key === "Escape") patch({ open: false });
        };
        if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
          window.addEventListener("keydown", onKey);
          return () => window.removeEventListener("keydown", onKey);
        }
        return undefined;
      }, [state.open]);

      // 打开期间轮询只读快照（契约 §1）。
      useEffect(() => {
        if (!state.open) return undefined;
        const timer = setInterval(load, 3000);
        return () => clearInterval(timer);
      }, [state.open]);

      if (!state.open) return null;
      return h(
        React.Fragment,
        null,
        h("style", null, CSS),
        h(DrawerView, {
          active: state.active,
          rows: rootRows(state.active),
          busy: state.busy,
          error: state.error,
          onGrant: grantAll,
          onClose: () => patch({ open: false }),
        }),
      );
    }

    /* ---------------------------- 注册 ---------------------------- */
    function registerSlot(ctx, slotName, id, Component, order) {
      try {
        const dispose = ctx.slots.inject(slotName, () =>
          ctx.slots.register({ name: slotName, id, order }, Component),
        );
        return typeof dispose === "function" ? dispose : () => {};
      } catch (e) {
        return () => {};
      }
    }

    return {
      inject: ["slots"],
      apply(ctx) {
        const disposers = [
          // 主槽：会话标题动作区；回退：右侧 utilities（同组件 + 单例守卫防双显）。
          registerSlot(ctx, "conversation.session.header.actions", "dsh-workspaces", Capsule, 40),
          registerSlot(ctx, "conversation.session.header.utilities", "dsh-workspaces", Capsule, 40),
          // 抽屉：宿主根层 overlay，避免被 header 的包含块裁切。
          registerSlot(ctx, "shell.overlay", "dsh-workspaces.drawer", DrawerOverlay, 60),
        ];
        return function () {
          for (let i = 0; i < disposers.length; i++) {
            try {
              disposers[i]();
            } catch (e) {
              /* 卸载期忽略 */
            }
          }
        };
      },
      // 测试钩子：纯状态机 + 纯视图 + store（smoke 假 React 直驱三态与抽屉标记）。
      __testViews: { chipState, rootRows, ChipView, RootRowView, DrawerView, Capsule, DrawerOverlay, CSS, store, patch, load },
    };
  },
});
