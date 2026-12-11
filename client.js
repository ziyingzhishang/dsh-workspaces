/* dsh-workspaces · client 半区（浏览器侧 ESM，单文件）。
 *
 * 形态对齐 A3 原型（docs/dsh-work-prototype/A3-chip-drawer-dsh.html）：
 *   - 会话标题栏挂一枚胶囊：状态点 + 工作区名 + 状态文案 + caret；
 *   - 点胶囊在胶囊正下方弹出一张 392px popover（不是右侧抽屉，也不铺全屏遮罩）；
 *   - popover = 头（工作区名 + id 徽标 + 一句解释）/ 体（根清单行）/ 脚（hint + 按钮组）；
 *   - 根行：图标 + 名称 + 标签（主根 / lost / 只读 / 目录不存在）+ 等宽路径 + 右侧 W/R 分段。
 *
 * 实现要点（真机踩过的坑）：
 *   1) popover 渲染在 shell.overlay 根层，位置用胶囊 getBoundingClientRect() 计算 —— 直接渲染在
 *      header 槽位会被祖先的 transform/overflow 建立包含块裁成空白横条；
 *   2) 胶囊自持数据（本地 state + 5s 轮询），不依赖跨槽位订阅：标题栏徽标正确性优先；
 *   3) 所有颜色走 DSH alias token 且必带回退值（smoke 断言 token 卫生）。
 */
window.__ModuleLoader__.load({
  id: "@local/dsh-workspaces",
  factory: (require) => {
    const React = require("react");
    const { useState, useEffect, useRef, useCallback } = React;
    const h = React.createElement;

    /* ============================== 样式 ============================== */
    const CSS = `
.dsw-chip{position:relative;display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 9px 0 8px;width:220px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:transparent;color:var(--dsw-alias-label-tertiary,#adb2b8);font-size:12px;line-height:1;cursor:pointer;white-space:nowrap;transition:background .15s ease,border-color .15s ease}
.dsw-chip:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));border-color:var(--dsw-alias-border-l3,rgba(128,128,128,.4))}
.dsw-chip--open{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}
.dsw-chip--idle{border-style:dashed}
.dsw-chip--on{border-color:var(--dsw-alias-state-business-primary,#3b82f6);background:var(--dsw-alias-state-business-tertiary,rgba(59,130,246,.1))}
.dsw-chip--scoped{border-color:var(--dsw-alias-border-l3,rgba(128,128,128,.4));border-style:dashed;background:transparent}
.dsw-chip--scoped .dsw-chip-dot{background:var(--dsw-alias-state-success-primary,#22c55e);box-shadow:0 0 0 2.5px var(--dsw-alias-state-success-tertiary,rgba(34,197,94,.16))}
.dsw-chip--warn{border-color:var(--dsw-alias-state-warn-primary,#f59e0b);background:var(--dsw-alias-state-warn-tertiary,rgba(245,158,11,.1))}
.dsw-chip-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-label-tertiary,#adb2b8)}
.dsw-chip--on .dsw-chip-dot{background:var(--dsw-alias-state-success-primary,#22c55e);box-shadow:0 0 0 2.5px var(--dsw-alias-state-success-tertiary,rgba(34,197,94,.16))}
.dsw-chip--warn .dsw-chip-dot{background:var(--dsw-alias-state-warn-primary,#f59e0b);box-shadow:0 0 0 2.5px var(--dsw-alias-state-warn-tertiary,rgba(245,158,11,.16))}
.dsw-chip-name{flex:1 1 auto;min-width:0;font-weight:500;color:var(--dsw-alias-label-primary,#f9fafb);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsw-chip-n{flex:none;min-width:78px;text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:var(--dsw-alias-label-caption,#8f949b)}
.dsw-chip-caret{flex:none;font-size:9px;color:var(--dsw-alias-label-caption,#8f949b);margin-left:1px;transition:transform .15s ease}
.dsw-chip--open .dsw-chip-caret{transform:rotate(180deg)}

.dsw-catch{position:fixed;inset:0;z-index:1200}
.dsw-pop{position:fixed;z-index:1201;width:392px;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2,#2c2c2e);border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));border-radius:12px;box-shadow:0 18px 44px var(--dsw-alias-bg-mask-1,rgba(0,0,0,.42)),0 2px 8px var(--dsw-alias-bg-mask-1,rgba(0,0,0,.28));overflow:hidden;animation:dsw-pop-in .14s ease}
@keyframes dsw-pop-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
.dsw-pop-hd{padding:12px 14px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-pop-title{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#f9fafb)}
.dsw-pop-mark{color:var(--dsw-alias-label-tertiary,#adb2b8);font-size:12px}
.dsw-pop-desc{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#adb2b8);margin-top:5px;line-height:1.6}
.dsw-pop-desc b{color:var(--dsw-alias-label-primary,#f9fafb);font-weight:500}
.dsw-pop-body{padding:8px;max-height:300px;overflow:auto}
.dsw-pop-ft{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:9px 12px;border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-pop-hint{flex:1 1 100%;font-size:11px;color:var(--dsw-alias-label-caption,#8f949b);line-height:1.45}

.dsw-rrow{display:flex;align-items:center;gap:9px;padding:8px;border-radius:8px;transition:background .15s ease}
.dsw-rrow:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}
.dsw-ri{width:22px;height:22px;flex:none;border-radius:6px;display:grid;place-items:center;font-size:11px;color:var(--dsw-alias-label-tertiary,#adb2b8);background:var(--dsw-alias-bg-layer-3,rgba(128,128,128,.14))}
.dsw-rb{flex:1;min-width:0}
.dsw-rn{display:flex;align-items:center;gap:6px;min-width:0;font-size:12.5px;font-weight:500;color:var(--dsw-alias-label-primary,#f9fafb)}
.dsw-ra{flex:none;display:flex;align-items:center;gap:8px;margin-left:auto}
.dsw-tag{height:15px;padding:0 5px;border-radius:3px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));font-size:9.5px;line-height:13px;font-weight:500;color:var(--dsw-alias-label-tertiary,#adb2b8)}
.dsw-tag--w{color:var(--dsw-alias-state-business-primary,#3b82f6);border-color:var(--dsw-alias-state-business-primary,#3b82f6);background:var(--dsw-alias-state-business-tertiary,rgba(59,130,246,.1))}
.dsw-tag--r{color:var(--dsw-alias-label-primary,#f9fafb);border-color:var(--dsw-alias-border-l3,rgba(128,128,128,.4))}
.dsw-tag--root{color:var(--dsw-alias-label-primary,#f9fafb);border-color:var(--dsw-alias-border-l3,rgba(128,128,128,.4))}
.dsw-tag--lost{color:var(--dsw-alias-state-error-primary,#ef4444);border-color:var(--dsw-alias-state-error-primary,#ef4444);background:var(--dsw-alias-state-error-secondary,rgba(239,68,68,.1))}
.dsw-tag--gone{color:var(--dsw-alias-state-warn-label,#fbbf24);border-color:var(--dsw-alias-state-warn-primary,#f59e0b)}
.dsw-seg{display:inline-flex;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));border-radius:6px;overflow:hidden}
.dsw-seg button{width:26px;height:22px;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#adb2b8);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;cursor:pointer}
.dsw-seg button+button{border-left:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-seg button.dsw-on{background:var(--dsw-alias-state-business-tertiary,rgba(59,130,246,.15));color:var(--dsw-alias-state-business-primary,#3b82f6)}
.dsw-seg button:disabled{cursor:not-allowed;opacity:.75}
.dsw-linkbtn{border:0;background:transparent;color:var(--dsw-alias-state-business-primary,#3b82f6);font-size:11px;cursor:pointer;padding:2px 0}
.dsw-linkbtn:hover{text-decoration:underline}
.dsw-linkbtn--danger{color:var(--dsw-alias-state-error-primary,#ef4444)}
.dsw-ra-act{display:inline-flex;align-items:center;gap:8px}
.dsw-btn{height:26px;padding:0 11px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:transparent;color:var(--dsw-alias-label-primary,#f9fafb);font-size:12px;cursor:pointer;transition:background .15s ease}
.dsw-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}
.dsw-btn--primary{background:var(--dsw-alias-button-primary-fill,#3b82f6);border-color:var(--dsw-alias-button-primary-fill,#3b82f6);color:var(--dsw-alias-label-on-color,#ffffff);font-weight:500}
.dsw-btn--primary:hover{background:var(--dsw-alias-button-primary-hover,#2f74e8)}
.dsw-btn--danger{color:var(--dsw-alias-state-error-primary,#ef4444);border-color:var(--dsw-alias-state-error-primary,#ef4444)}
.dsw-btn:disabled{opacity:.6;cursor:not-allowed}
.dsw-empty{padding:14px 10px;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#adb2b8)}
.dsw-pop-acts{display:flex;gap:6px;margin-left:auto}
.dsw-empty--warn{padding:4px 10px 8px;color:var(--dsw-alias-state-error-primary,#ef4444)}
.dsw-lock{font-size:9.5px;color:var(--dsw-alias-label-caption,#8f949b);white-space:nowrap}
.dsw-note{padding:6px 12px;font-size:11px;color:var(--dsw-alias-state-success-primary,#22c55e);border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-addrow{display:flex;align-items:center;gap:6px;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-addinput{flex:1;min-width:0;height:26px;padding:0 8px;box-sizing:border-box;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:var(--dsw-alias-bg-layer-1,#1c1c1e);color:var(--dsw-alias-label-primary,#f9fafb);font-size:11.5px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;outline:none}
.dsw-addinput:focus{border-color:var(--dsw-alias-state-business-primary,#3b82f6)}
.dsw-rname{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsw-pop-sec{display:flex;align-items:center;gap:8px;padding:9px 12px;border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-sec-lab{flex:1;min-width:0;font-size:11.5px;color:var(--dsw-alias-label-secondary,#d1d5db);line-height:1.4}
.dsw-sec-desc{font-size:10.5px;color:var(--dsw-alias-label-caption,#8f949b);margin-top:2px;line-height:1.4}
.dsw-iconbtn{width:22px;height:22px;padding:0;display:grid;place-items:center;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,#adb2b8);font-size:12px;line-height:1;cursor:pointer;transition:background .15s ease,color .15s ease,border-color .15s ease}
.dsw-iconbtn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));color:var(--dsw-alias-label-primary,#f9fafb)}
.dsw-iconbtn--danger:hover{background:var(--dsw-alias-state-error-secondary,rgba(239,68,68,.1));border-color:var(--dsw-alias-state-error-primary,#ef4444);color:var(--dsw-alias-state-error-primary,#ef4444)}
.dsw-iconbtn:disabled{opacity:.5;cursor:not-allowed}
.dsw-switch{position:relative;flex:none;width:28px;height:16px;padding:0;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:var(--dsw-alias-bg-layer-3,rgba(128,128,128,.14));cursor:pointer;transition:background .15s ease,border-color .15s ease}
.dsw-switch::after{content:"";position:absolute;top:2px;left:2px;width:10px;height:10px;border-radius:50%;background:var(--dsw-alias-label-tertiary,#adb2b8);transition:transform .15s ease,background .15s ease}
.dsw-switch[aria-checked="true"]{background:var(--dsw-alias-state-business-primary,#3b82f6);border-color:var(--dsw-alias-state-business-primary,#3b82f6)}
.dsw-switch[aria-checked="true"]::after{transform:translateX(12px);background:var(--dsw-alias-label-on-color,#fff)}
.dsw-switch:disabled{opacity:.55;cursor:not-allowed}
.dsw-switch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#3b82f6);outline-offset:2px}

`;

    /* ============================== 纯数据 ============================== */
    function stripTrailingSep(input) {
      const s = typeof input === "string" ? input.trim() : "";
      if (s.length <= 1) return s;
      return s.replace(/[\\/]+$/, "");
    }

    function isWithin(root, target) {
      if (root === "" || target === "") return false;
      if (root === target) return true;
      const prefix = root.endsWith("/") || root.endsWith("\\") ? root : root + "/";
      return target.startsWith(prefix);
    }

    function baseName(dir) {
      const s = stripTrailingSep(dir);
      const parts = s.split(/[\\/]/).filter(Boolean);
      return parts.length > 0 ? parts[parts.length - 1] : s;
    }

    /**
     * 胶囊状态（对齐 A3 原型三段文案）：
     *   idle  未打开：名称「工作区」+ 文案「未打开」，虚线边框；
     *   on    正常：名称 = 工作区名 +「N 根 · 已批准」或「N 根 · M 只读」；
     *   warn  有 lost：名称 = 工作区名 +「held/N 根 · M lost」，警示色。
     */
    function chipState(active) {
      const workspaceId = active?.workspaceId ?? null;
      // v0.6.1：根数以 active.roots 为准——审批得来的额外根现在也在里面，
      // 旧口径（expected+extra）会把「已批准」算少，和抽屉里的行对不上。
      const rows = Array.isArray(active?.roots) ? active.roots : null;
      const rw = rows !== null
        ? rows.filter((root) => root?.mode !== "ro").length
        : (active?.expected ?? []).length + (active?.extra ?? []).length;
      const ro = rows !== null ? rows.filter((root) => root?.mode === "ro").length : (active?.readonly ?? []).length;
      const missing = (active?.missing ?? []).length;
      if (workspaceId === null || workspaceId === undefined) {
        // 未登记工作区但会话有真实写边界（cwd = workspace-write）：显示「N 根 · 会话边界」。
        // 旧逻辑在这里直接说「未打开」，而越界审批根照样生效——用户看到 0 根却写得进去。
        if (rows === null || rows.length === 0) {
          return { cls: "idle", name: "工作区", text: "未打开", workspaceName: null };
        }
        const scoped = active?.workspaceName ?? baseName(active?.cwd ?? "");
        return {
          cls: "scoped",
          name: scoped === "" ? "工作区" : scoped,
          text: `${rw} 根 · 会话边界`,
          workspaceName: active?.workspaceName ?? null,
        };
      }
      const name = active?.workspaceName ?? "工作区";
      if (missing > 0) {
        const held = Math.max(0, rw - missing);
        return { cls: "warn", name, text: `${held}/${rw} 根 · ${missing} lost`, workspaceName: active.workspaceName };
      }
      return { cls: "on", name, text: ro > 0 ? `${rw} 根 · ${ro} 只读` : `${rw} 根 · 已批准`, workspaceName: active.workspaceName };
    }

    /**
     * 根清单行（v0.3）：直接消费 active.roots（{path, mode, source, overridden, exists, granted, lost}）。
     * 根是一等实体：W/R 只切 mode，行不因撤销而消失。兼容旧字段（expected/readonly/extra）作降级。
     * name 取路径末段（原型行首显示的是短名，路径走等宽小字）。
     */
    function rootRows(active) {
      const cwd = stripTrailingSep(active?.cwd);
      const list = Array.isArray(active?.roots)
        ? active.roots.map((r) => ({
            path: stripTrailingSep(r?.path),
            mode: r?.mode === "ro" ? "ro" : "rw",
            exists: r?.exists !== false,
            // v0.6.1：来源四态。registry=工作区声明根；manual=本会话添加；approval=越界审批；
            // session=会话 cwd 本身（宿主主边界，插件收不掉）。
            source: ["manual", "approval", "temporary", "session"].includes(r?.source) ? r.source : "registry",
            // 只有本会话级授予可收回；registry/session 由工作区声明或会话边界决定。
            revocable: r?.revocable === true,
            overridden: r?.overridden === true,
            granted: r?.granted !== false,
            lost: r?.lost === true,
          }))
        : [
            ...(active?.expected ?? []).map((r) => ({ path: stripTrailingSep(r?.path), mode: "rw", exists: r?.exists !== false, source: "registry", overridden: false, granted: true, lost: (active?.missing ?? []).some((m) => stripTrailingSep(m) === stripTrailingSep(r?.path)) })),
            ...(active?.readonly ?? []).map((r) => ({ path: stripTrailingSep(r?.path), mode: "ro", exists: r?.exists !== false, source: "registry", overridden: false, granted: true, lost: false })),
            ...(active?.extra ?? []).map((r) => ({ path: stripTrailingSep(r?.path), mode: "rw", exists: r?.exists !== false, source: "manual", overridden: false, granted: true, lost: false })),
          ];
      const all = list.filter((r) => r.path !== "");

      let mainPath = null;
      let best = -1;
      for (const r of all) {
        if (isWithin(r.path, cwd) && r.path.length > best) {
          mainPath = r.path;
          best = r.path.length;
        }
      }
      return all.map((r) => ({
        path: r.path,
        name: baseName(r.path),
        mode: r.mode,
        exists: r.exists,
        source: r.source,
        revocable: r.revocable === true,
        overridden: r.overridden,
        main: r.path === mainPath,
        lost: r.mode === "rw" && (r.lost === true || r.granted === false),
        icon: r.path === mainPath ? "⌂" : r.mode === "rw" ? "✎" : "◻",
      }));
    }

    /* ============================== 纯视图 ============================== */
    function ChipView(props) {
      const { state, open, onClick, innerRef } = props || {};
      return h(
        "button",
        {
          type: "button",
          ref: innerRef,
          className: `dsw-chip dsw-chip--${state.cls}${open ? " dsw-chip--open" : ""}`,
          title: state.workspaceName ?? "工作区边界",
          onClick,
        },
        h("span", { className: "dsw-chip-dot" }),
        h("span", { className: "dsw-chip-name" }, state.name),
        h("span", { className: "dsw-chip-n" }, state.text),
        h("span", { className: "dsw-chip-caret" }, "▾"),
      );
    }

    /**
     * 根行（v0.3 / v0.6.1）。根是 {path, mode} 一等实体，W/R 只是切 mode（写覆盖层，持久化）：
     *   - 主根：写权限来自会话 cwd 沙箱边界，插件按根撤销无效 → 只显示文字「不可撤销」，但主根若是新增根可移除；
     *   - 其余根（声明根 / 新增根，rw 或 ro）：W=切可写并授予，R=切只读并撤销，两种状态都保留行；
     *   - 新增根（source=manual）额外给「移除」（删覆盖层条目，行消失）；声明根不可移除；
     *   - v0.6.1 审批根（source=approval）给「收回」：登记根从沙箱边界撤掉，行随之消失；
     *     会话边界根（source=session）是宿主 cwd 决定的主边界，插件收不掉，只标注。
     * lost 行优先给「重新批准」。
     */
    function RootRowView(props) {
      const { row, busy, busyPath, onSetMode, onReapprove, onRemove, onRevokeGrant } = props || {};
      const r = row;
      const rowBusy = busy === true || busyPath === r.path;
      // v0.6.2：W/R 只对「能持久化的根」开放。registry=声明根、manual=本会话添加（写覆盖层）；
      // approval/temporary 是沙箱边界级授权，模式不可持久化，给了按钮只会报错，故不渲染。
      const canToggle = r.main !== true && (r.source === "registry" || r.source === "manual");
      // 撤销类动作统一成一个图标按钮（v0.6.2）：
      // manual = 从写覆盖层里删掉这条根；approval/temporary = 收回本会话的沙箱授权。
      // 对用户是同一个动作「把这条根从清单撤掉」，差异只是持久化位置，不该给两套图标。
      const canDrop = r.revocable === true || r.source === "manual";
      const dropTitle =
        r.source === "manual"
          ? "移除该根（持久化，不删磁盘目录）"
          : r.source === "approval"
            ? "收回本会话对该目录的授权"
            : r.source === "temporary"
              ? "收回本会话的临时授权"
              : "撤销该根";

      const seg = canToggle
        ? h(
            "div",
            { className: "dsw-seg" },
            h(
              "button",
              {
                type: "button",
                className: r.mode === "rw" ? "dsw-on" : "",
                disabled: rowBusy,
                "aria-pressed": r.mode === "rw" ? "true" : "false",
                title: "可写：授予本会话写权限（写覆盖层，持久化）",
                onClick: () => onSetMode?.(r.path, "rw"),
              },
              "W",
            ),
            h(
              "button",
              {
                type: "button",
                className: r.mode === "ro" ? "dsw-on" : "",
                disabled: rowBusy,
                "aria-pressed": r.mode === "ro" ? "true" : "false",
                title: "只读：撤销本会话对该根的写授权（写覆盖层，持久化）",
                onClick: () => onSetMode?.(r.path, "ro"),
              },
              "R",
            ),
          )
        : null;

      const dropBtn = canDrop
        ? h(
            "button",
            {
              type: "button",
              className: "dsw-iconbtn dsw-iconbtn--danger",
              disabled: rowBusy,
              title: dropTitle,
              "aria-label": dropTitle,
              onClick: () => (r.source === "manual" ? onRemove?.(r.path) : onRevokeGrant?.(r.path)),
            },
            "⊖",
          )
        : null;

      const lock =
        !canToggle && !canDrop
          ? h("span", { className: "dsw-lock", title: "主根的写权限来自会话 cwd 的沙箱边界，插件按根撤销无效" }, "不可撤销")
          : null;

      const reapprove = r.lost
        ? h(
            "button",
            { type: "button", className: "dsw-linkbtn", disabled: rowBusy, onClick: () => onReapprove?.(r.path) },
            "重新批准",
          )
        : null;

      return h(
        "div",
        { className: `dsw-rrow${r.main ? " dsw-rrow--main" : ""}`, title: r.path },
        h("div", { className: "dsw-ri" }, r.icon),
        h(
          "div",
          { className: "dsw-rb" },
          h(
            "div",
            { className: "dsw-rn" },
            h("span", { className: "dsw-rname" }, r.name),
            r.main ? h("span", { className: "dsw-tag dsw-tag--root" }, "主根") : null,
            r.source === "manual" ? h("span", { className: "dsw-tag dsw-tag--w" }, "新增") : null,
            r.source === "approval" ? h("span", { className: "dsw-tag dsw-tag--w" }, "审批") : null,
            r.source === "temporary" ? h("span", { className: "dsw-tag dsw-tag--w" }, "临时") : null,
            r.source === "session" ? h("span", { className: "dsw-tag" }, "会话边界") : null,
            r.mode === "ro" ? h("span", { className: "dsw-tag dsw-tag--r" }, "只读") : null,
            !r.exists ? h("span", { className: "dsw-tag dsw-tag--gone" }, "目录不存在") : null,
            r.lost ? h("span", { className: "dsw-tag dsw-tag--lost" }, "lost") : null,
          ),
        ),
        h("div", { className: "dsw-ra" }, reapprove, seg, dropBtn, lock),
      );
    }

    function PopView(props) {
      const {
        active, rows, busy, busyPath, error, note,
        addOpen, addPath, addBusy, addError, style,
        onGrant, onReapprove, onSetMode, onRemove, onRevokeGrant, onClose, onToggleInherit, inheritBusy,
        onToggleAdd, onAddChange, onAddSubmit, onAddCancel, onPick, canPick,
      } = props || {};
      const workspaceId = active?.workspaceId ?? null;
      const unregistered = active?.unregistered === true;
      const missingCount = (active?.missing ?? []).length;
      const rwCount = (active?.expected ?? []).length + (active?.extra ?? []).length;
      const scope = workspaceId !== null && active?.scope ? active.scope : null;

      let desc = null;
      if (workspaceId === null) {
        desc = unregistered
          ? "cwd 未登记为工作区：按会话实时边界显示。此处的「添加目录」只是本会话的临时授权，重开会话即失效。"
          : "当前会话的 cwd 不在任何已登记工作区内。";
      } else if (missingCount > 0) desc = `会话已恢复，授权不继承：已重建 ${Math.max(0, rwCount - missingCount)} 个根，还有 ${missingCount} 个 lost 需重新批准。`;
      else desc = "写边界生效中。W 授予本会话可写，R 撤销为只读（磁盘权限不变）。";

      // 底栏只留「添加」与「完成」：逐根移除即可，不做一键全撤。
      // v0.6.2：未登记会话同样给「添加目录」，走 /add-temp 只授本会话（不写覆盖层）。
      const canAdd = workspaceId !== null || unregistered;
      const buttons = [];
      if (canAdd) {
        const addLabel = addOpen ? "收起输入" : "＋ 添加目录";
        const addClick = addOpen || canPick !== true ? onToggleAdd : onPick;
        buttons.push(h("button", { key: "add", type: "button", className: "dsw-btn", onClick: addClick }, addLabel));
      }
      if (workspaceId !== null && missingCount > 0) {
        buttons.push(
          h(
            "button",
            { key: "grant", type: "button", className: "dsw-btn dsw-btn--primary", disabled: busy, onClick: onGrant },
            busy ? "批准中…" : "全部重新批准",
          ),
        );
      }
      buttons.push(h("button", { key: "done", type: "button", className: "dsw-btn", onClick: onClose }, "完成"));

      return h(
        "div",
        { className: "dsw-pop", role: "dialog", style },
        h(
          "div",
          { className: "dsw-pop-hd" },
          h(
            "div",
            { className: "dsw-pop-title", title: workspaceId !== null ? `工作区 id：${workspaceId}` : "会话实时边界" },
            h("span", { className: "dsw-pop-mark" }, "◈"),
            h("span", null, active?.workspaceName ?? "未匹配工作区"),
          ),
          h("div", { className: "dsw-pop-desc" }, desc),
        ),
        h(
          "div",
          { className: "dsw-pop-body" },
          (rows ?? []).length > 0
            ? (rows ?? []).map((row) =>
                h(RootRowView, { key: row.path, row, busy, busyPath, onSetMode, onReapprove, onRemove, onRevokeGrant }),
              )
            : h(
                "div",
                { className: "dsw-empty" },
                unregistered
                  ? "会话边界来自 cwd，无需登记；要让改动持久生效，写进 ~/.dsh/workspaces/workspaces.yaml。"
                  : workspaceId === null
                    ? "在 ~/.dsh/workspaces/workspaces.yaml 声明工作区后，会话 cwd 命中即自动识别。"
                    : "该工作区没有登记任何根目录。",
              ),
          error ? h("div", { className: "dsw-empty" }, error) : null,
        ),
        addOpen
          ? h(
              "div",
              { className: "dsw-addrow" },
              h("input", {
                className: "dsw-addinput",
                type: "text",
                spellCheck: false,
                placeholder: "绝对路径，如 ~/Documents/某项目",
                value: addPath ?? "",
                onChange: (e) => onAddChange?.(e?.target?.value ?? ""),
                onKeyDown: (e) => {
                  if (e?.key === "Enter") onAddSubmit?.();
                },
              }),
              h(
                "button",
                { type: "button", className: "dsw-btn dsw-btn--primary", disabled: addBusy, onClick: onAddSubmit },
                addBusy ? "添加中…" : "添加",
              ),
              h("button", { type: "button", className: "dsw-btn", onClick: onAddCancel }, "取消"),
            )
          : null,
        addError ? h("div", { className: "dsw-empty dsw-empty--warn" }, addError) : null,
        note ? h("div", { className: "dsw-note" }, note) : null,
        scope
          ? h(
              "div",
              { className: "dsw-pop-sec" },
              h(
                "div",
                { className: "dsw-sec-lab" },
                "子代理继承",
                h("div", { className: "dsw-sec-desc" }, `新建子代理会话是否自动继承本工作区授权 · 同区 ${scope.sessions} 个 live 会话`),
              ),
              scope.settingsErrors?.length
                ? h("span", { className: "dsw-tag dsw-tag--lost", title: scope.settingsErrors.join("；") }, "设置文件异常")
                : null,
              h("button", {
                type: "button",
                className: "dsw-switch",
                role: "switch",
                "aria-checked": scope.subagentInherit ? "true" : "false",
                "aria-label": "子代理继承",
                disabled: busy || inheritBusy === true,
                title: "控制新出现的子代理会话是否自动继承本工作区授权（已授的不会回收）",
                onClick: onToggleInherit,
              }),
            )
          : null,
        h(
          "div",
          { className: "dsw-pop-ft" },
          h(
            "div",
            { className: "dsw-pop-hint" },
            missingCount > 0
              ? "lost 根不会静默变可用，需重新批准"
              : workspaceId === null
                ? "临时授权仅本会话有效 · 收回后需重新添加"
                : "主根由会话边界决定 · W/R 切换会持久化，行不会消失",
            inheritBusy === true ? " · 设置中…" : null,
          ),
          h("div", { className: "dsw-pop-acts" }, buttons),
        ),
      );
    }

    /* ============================== store ============================== */
    // 胶囊挂会话标题栏，popover 挂 shell.overlay 根层；两者靠模块级 store 通信。
    const store = {
      active: null,
      open: false,
      anchor: null,
      busy: false,
      busyPath: null,
      busyInherit: false,
      settings: null,
      error: "",
      note: "",
      addOpen: false,
      addPath: "",
      addBusy: false,
      addError: "",
      loaded: false,
      subs: new Set(),
    };
    function emit() {
      for (const fn of store.subs) {
        try {
          fn();
        } catch (e) {
          /* 单个订阅方崩溃不影响其他订阅 */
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
    function useStore() {
      const [, force] = useState(0);
      useEffect(() => subscribe(() => force((v) => v + 1)), []);
      return store;
    }

    /** 整份状态响应（含 session/pending：v0.5.2 判定「解析是否已落到目标会话」用）。失败 null，不抛。 */
    async function fetchSnapshot() {
      try {
        const res = await fetch(withSession("/api/dsh-workspaces/status"), { credentials: "include" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (e) {
        return null;
      }
    }

    /** 只读快照（返回 active 块；失败 null，不抛）。 */
    async function fetchStatus() {
      const data = await fetchSnapshot();
      return data?.active ?? null;
    }

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    /**
     * 切会话瞬间读状态：host 侧对「还没 live 的目标会话」会回 cold（冷读持久化语料，只有工作区没授权账本）
     * 或 pending（刚建、还没落盘）。这两种都不是稳定态，短退避重试到 live 命中为止（实测竞态 ~26ms）。
     * @param {string|null} want 目标会话 id；null = 旧客户端形态，一次即可
     * @returns {Promise<object|null>} 状态响应体
     */
    async function fetchSettled(want) {
      let data = await fetchSnapshot();
      if (want === null) return data;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const settled = data !== null && data.pending !== true && data?.session?.cold !== true && data?.session !== null;
        if (settled) break;
        await sleep(200 * (attempt + 1));
        const next = await fetchSnapshot();
        if (next !== null) data = next;
      }
      return data;
    }

    // 宿主侧服务引用（apply 时注入）：避免组件层直接依赖 ctx。
    const env = { uiWorkspace: null, canPick: false };

    // 当前 GUI 正在看的会话 id（v0.5）：标题栏 slot 只给 id 字符串，而授权账本按 Session
    // 对象身份入账。所有请求都带上它，host 侧据此换回「同一个会话」，避免读到绑定会话的旧状态。
    let sessionParam = null;

    // 客户端版本戳（v0.5.1）：每个请求都带 cv=，host 侧诊断日志据此判断
    // 「浏览器里跑的是新版还是被缓存的旧 bundle」——旧 bundle 不会带这个参数。
    const CLIENT_VERSION = "0.6.2";

    /** 给服务端请求挂上当前会话（没有则原样返回，服务端回落绑定会话）。 */
    function withSession(url) {
      const sep = url.includes("?") ? "&" : "?";
      // prop=1/0 是「slot 到底有没有把 sessionId 传下来」的自证：host 诊断日志据此区分
      // 「客户端没拿到 id」与「拿到了但解析不到」两种病因，不必再靠猜。
      const hasSession = typeof sessionParam === "string" && sessionParam !== "";
      const versioned = `${url}${sep}cv=${CLIENT_VERSION}&prop=${hasSession ? 1 : 0}`;
      if (!hasSession) return versioned;
      return `${versioned}&session=${encodeURIComponent(sessionParam)}`;
    }

    let inFlight = null;
    function load() {
      if (inFlight === null) {
        inFlight = (async () => {
          try {
            const res = await fetch(withSession("/api/dsh-workspaces/status"), { credentials: "include" });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            patch({ active: data?.active ?? null, settings: data?.settings ?? null, error: "", loaded: true });
          } catch (e) {
            patch({ error: `读取失败：${e?.message ?? e}`, loaded: true });
          } finally {
            inFlight = null;
          }
        })();
      }
      return inFlight;
    }

    async function postJson(url, body) {
      const res = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...(body ?? {}), sessionId: sessionParam ?? null, cv: CLIENT_VERSION }),
      });
      let data = null;
      try {
        data = await res.json();
      } catch (e) {
        data = null;
      }
      if (!res.ok && res.status !== 207) {
        throw new Error(data?.error ?? `HTTP ${res.status}`);
      }
      return data;
    }

    /** 行内回执：2.6s 后自动消失（不打断右侧列表）。 */
    let noteTimer = null;
    function flashNote(text) {
      patch({ note: text });
      if (noteTimer !== null) clearTimeout(noteTimer);
      noteTimer = setTimeout(() => {
        noteTimer = null;
        patch({ note: "" });
      }, 2600);
    }

    /** 批准 / 重新授予：单根或全部（body.path 省略 = 全部）。 */
    async function grant(path) {
      const only = typeof path === "string" && path !== "" ? path : null;
      patch({ busy: only === null, busyPath: only, error: "" });
      try {
        const data = await postJson("/api/dsh-workspaces/grant", only ? { path: only } : {});
        if (data?.failed?.length > 0) {
          patch({ error: `部分根未授予：${data.failed.map((item) => item.error).join("；")}` });
        } else if (only !== null) {
          const entry = (data?.granted ?? []).find((item) => item.path === only) ?? null;
          flashNote(entry?.duplicate === true ? `已是可写：${baseName(only)}` : `已授予可写：${baseName(only)}`);
        }
        await load();
      } catch (e) {
        patch({ error: `授予失败：${e?.message ?? e}` });
      } finally {
        patch({ busy: Boolean(store.busy), busyPath: null });
      }
    }

    /** 切根的读写模式（v0.3：写覆盖层，持久化）。 */
    async function setMode(path, mode) {
      patch({ busy: true, busyPath: path, error: "" });
      try {
        const data = await postJson("/api/dsh-workspaces/setmode", { path, mode: mode === "ro" ? "ro" : "rw" });
        if (data?.ok === false) patch({ error: data?.error ?? "切换失败" });
        else flashNote(`${data?.changed === false ? "已是" : "已切换为"}${mode === "ro" ? "只读" : "可写"}：${baseName(path)}`);
        await load();
      } catch (e) {
        patch({ error: `切换失败：${e?.message ?? e}` });
      } finally {
        patch({ busy: false, busyPath: null });
      }
    }

    /** 移除新增根（删覆盖层登记 + 撤销授予）。 */
    async function removeRoot(path) {
      patch({ busy: true, busyPath: path, error: "" });
      try {
        const data = await postJson("/api/dsh-workspaces/remove", { path });
        if (data?.ok === false) patch({ error: data?.error ?? "移除失败" });
        else flashNote(`已移除：${baseName(path)}`);
        await load();
      } catch (e) {
        patch({ error: `移除失败：${e?.message ?? e}` });
      } finally {
        patch({ busy: false, busyPath: null });
      }
    }

    /**
     * 收回越界审批得来的额外根（v0.6.1）：撤销的是宿主 sandboxPolicy 登记，不动磁盘与注册表。
     * 为什么单独一个动作：它既不是覆盖层条目（不能走「移除」），也不该走 W/R（那会写覆盖层）。
     */
    async function revokeGrant(path) {
      patch({ busy: true, busyPath: path, error: "" });
      try {
        const data = await postJson("/api/dsh-workspaces/revoke-grant", { path });
        if (data?.ok === false) patch({ error: data?.error ?? "收回失败" });
        else flashNote(`已收回：${baseName(path)}`);
        await load();
      } catch (e) {
        patch({ error: `收回失败：${e?.message ?? e}` });
      } finally {
        patch({ busy: false, busyPath: null });
      }
    }

    /** v0.4：切换「子代理是否自动继承工作区授权」（写 settings.yaml 工作区覆盖）。 */
    async function toggleInherit() {
      const current = store.active?.scope?.subagentInherit;
      if (typeof current !== "boolean" || store.busyInherit === true) return;
      patch({ busyInherit: true, error: "" });
      try {
        const data = await postJson("/api/dsh-workspaces/inherit", { enabled: !current });
        if (data?.ok === false) patch({ error: data?.error ?? "设置失败" });
        else flashNote(`子代理${data?.subagentInherit === true ? "继承" : "不继承"}工作区授权（新会话生效）`);
        await load();
      } catch (e) {
        patch({ error: `设置失败：${e?.message ?? e}` });
      } finally {
        patch({ busyInherit: false });
      }
    }

    /** 撤销单根本会话授权（= 切成只读，兼容旧调用）。 */
    async function revoke(path) {
      patch({ busy: true, busyPath: path, error: "" });
      try {
        const data = await postJson("/api/dsh-workspaces/revoke", { path });
        flashNote(data?.ok === false ? data?.error ?? "该根当前未授予" : `已设为只读：${baseName(path)}`);
        await load();
      } catch (e) {
        patch({ error: `撤销失败：${e?.message ?? e}` });
      } finally {
        patch({ busy: false, busyPath: null });
      }
    }

    /**
     * 主动批准一个任意目录（会话级，不写注册表）：等价于人工授权一次。
     * pickedPath 有值时直接用它（原生选目录的返回值），否则读文本框。
     */
    async function addDir(pickedPath) {
      const value = (typeof pickedPath === "string" && pickedPath !== "" ? pickedPath : (store.addPath ?? "")).trim();
      if (value === "") {
        patch({ addError: "请选择一个目录" });
        return;
      }
      patch({ addBusy: true, addError: "" });
      // v0.6.2：已登记工作区走 /add（写覆盖层，持久化）；未登记会话走 /add-temp（只授本会话）。
      const temporary = (store.active?.workspaceId ?? null) === null;
      const url = temporary ? "/api/dsh-workspaces/add-temp" : "/api/dsh-workspaces/add";
      try {
        const data = await postJson(url, { path: value });
        patch({ addOpen: false, addPath: "" });
        await load();
        flashNote(
          temporary
            ? `已临时授权（仅本会话）：${baseName(data?.path ?? value)}`
            : `已批准为新根：${baseName(data?.path ?? value)}`,
        );
      } catch (e) {
        patch({ addError: `添加失败：${e?.message ?? e}` });
      } finally {
        patch({ addBusy: false });
      }
    }

    /**
     * 原生目录选择。两条路：桌面壳的全局快开（__DSH_DIRECTORY_PICKER__），否则宿主
     * uiWorkspace.pickDirectory()（原生面板在宿主侧弹出）。两者都不可用 → 返回 undefined，
     * 调用方降级为文本框手填（不是报错）。
     */
    async function pickDir() {
      try {
        const desktop = typeof globalThis !== "undefined" ? globalThis.__DSH_DIRECTORY_PICKER__ : undefined;
        if (desktop && typeof desktop.pick === "function") {
          const picked = await desktop.pick();
          return typeof picked === "string" && picked !== "" ? picked : null; // null = 用户取消
        }
        const uw = env?.uiWorkspace;
        if (uw && typeof uw.pickDirectory === "function") {
          const picked = await uw.pickDirectory();
          return typeof picked === "string" && picked !== "" ? picked : null;
        }
      } catch (e) {
        /* 面板不可用（未授权 / 已取消异常）→ 走文本框兜底 */
      }
      return undefined;
    }

    /** 点「添加目录」：优先原生面板，不可用则展开文本框。 */
    async function pickAndAdd() {
      if (store.addBusy === true) return;
      patch({ addError: "", note: "" });
      const picked = await pickDir();
      if (picked === undefined) {
        patch({ addOpen: true, addError: "", note: "当前环境不支持原生选目录，请手填路径" });
        return;
      }
      if (picked === null) return; // 取消
      await addDir(picked);
    }

    /**
     * popover 定位：挂在胶囊正下方，右侧/底部越界时回收。
     * 纯函数，便于 smoke 直接断言。
     */
    function positionPop(anchor, viewport) {
      const W = 392;
      const gap = 6;
      const vw = viewport?.width ?? 1024;
      const vh = viewport?.height ?? 768;
      const left = Math.max(8, Math.min((anchor?.left ?? 0) - 6, vw - W - 8));
      const below = (anchor?.bottom ?? 0) + gap;
      const above = (anchor?.top ?? 0) - gap;
      const placeAbove = below + 340 > vh && above > 340;
      return placeAbove
        ? { position: "fixed", left, bottom: Math.max(8, vh - above), width: W, maxHeight: Math.max(240, above - 16) }
        : { position: "fixed", left, top: below, width: W, maxHeight: Math.max(240, vh - below - 16) };
    }

    /* ============================== 胶囊 ============================== */
    // 只挂右侧 utilities（「···」区）：actions 槽紧贴标题文字，会被标题宽度推着走（真机实测）。
    // 自持数据（本地 state + 5s 轮询）：不依赖跨槽位订阅，标题栏徽标必须自洽。
    function Capsule(props) {
      const [snap, setSnap] = useState(null);
      const btnRef = useRef(null);
      const state = chipState(snap);
      // slot 运行时给的 sessionId（conversation.session.header.utilities 是 session 作用域）。
      const sessionId = typeof props?.sessionId === "string" && props.sessionId !== "" ? props.sessionId : null;

      useEffect(() => {
        let alive = true;
        sessionParam = sessionId;
        // 换会话：清掉行内回执，立即拉新会话的状态（snap 先留旧值，避免胶囊闪成「未打开」）。
        patch({ error: "", note: "", addError: "" });
        if (store.open) load();
        const tick = async () => {
          const data = await fetchSettled(sessionId);
          if (alive) setSnap(data?.active ?? null);
        };
        tick();
        const timer = setInterval(tick, 5000);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [sessionId]);

      const onToggle = useCallback(() => {
        const el = btnRef.current;
        const rect = el && typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
        const anchor = rect ? { left: rect.left, top: rect.top, bottom: rect.bottom, right: rect.right } : null;
        const nextOpen = !store.open;
        patch({ open: nextOpen, active: snap ?? store.active, anchor, addOpen: false, addError: "" });
        if (nextOpen) load();
      }, [snap]);

      return h(
        React.Fragment,
        null,
        h("style", null, CSS),
        h(ChipView, { state, open: store.open, onClick: onToggle, innerRef: btnRef }),
      );
    }

    /* ============================== popover（shell.overlay 根层） ============================== */
    function useViewport() {
      const [vp, setVp] = useState({ width: 1024, height: 768 });
      useEffect(() => {
        if (typeof window === "undefined") return undefined;
        const read = () => setVp({ width: window.innerWidth, height: window.innerHeight });
        read();
        window.addEventListener("resize", read);
        return () => window.removeEventListener("resize", read);
      }, []);
      return vp;
    }

    function PopOverlay() {
      const state = useStore();
      const vp = useViewport();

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

      // 打开期间轮询只读快照。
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
        // 透明点击层：点空白处收起（不铺暗色遮罩，与原型一致）。
        h("div", { className: "dsw-catch", onClick: () => patch({ open: false }) }),
        h(PopView, {
          active: state.active,
          rows: rootRows(state.active),
          busy: state.busy,
          busyPath: state.busyPath,
          error: state.error,
          note: state.note,
          addOpen: state.addOpen,
          addPath: state.addPath,
          addBusy: state.addBusy,
          addError: state.addError,
          style: positionPop(state.anchor, vp),
          onGrant: () => grant(null),
          onReapprove: (path) => grant(path),
          onSetMode: (path, mode) => setMode(path, mode),
          onRemove: (path) => removeRoot(path),
          onRevokeGrant: (path) => revokeGrant(path),
          onToggleInherit: () => toggleInherit(),
          inheritBusy: state.busyInherit === true,
          onPick: () => pickAndAdd(),
          canPick: env.canPick === true,
          onClose: () => patch({ open: false, addOpen: false, addPath: "", addError: "" }),
          onToggleAdd: () => patch({ addOpen: !store.addOpen, addPath: "", addError: "", note: "" }),
          onAddChange: (value) => patch({ addPath: value, addError: "" }),
          onAddSubmit: () => addDir(),
          onAddCancel: () => patch({ addOpen: false, addPath: "", addError: "" }),
        }),
      );
    }

    /* ============================== 注册 ============================== */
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
      // uiWorkspace / remoteAccess 必需显式声明注入，否则 ctx 上是 undefined（跨插件约束）。
      inject: ["slots", "uiWorkspace", "remoteAccess"],
      apply(ctx) {
        // 原生选目录能力：桌面壳快开 或 宿主 uiWorkspace，任一可用即可。
        try {
          env.uiWorkspace = ctx?.uiWorkspace ?? null;
          const hasDesktopPicker =
            typeof globalThis !== "undefined" &&
            globalThis.__DSH_DIRECTORY_PICKER__ &&
            typeof globalThis.__DSH_DIRECTORY_PICKER__.pick === "function";
          env.canPick = hasDesktopPicker || typeof env.uiWorkspace?.pickDirectory === "function";
        } catch (e) {
          env.canPick = false;
        }
        const disposers = [
          // 唯一挂点：右侧 utilities（「···」区）。actions 槽是标题紧邻区，挂那里会跟着标题宽度漂移。
          registerSlot(ctx, "conversation.session.header.utilities", "dsh-workspaces", Capsule, 40),
          // popover：宿主根层，位置由胶囊 rect 计算，避免 header 包含块裁切。
          registerSlot(ctx, "shell.overlay", "dsh-workspaces.pop", PopOverlay, 60),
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
      __testViews: {
        chipState,
        rootRows,
        positionPop,
        ChipView,
        RootRowView,
        PopView,
        Capsule,
        PopOverlay,
        CSS,
        store,
        patch,
        load,
      },
    };
  },
});
