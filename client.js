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
  id: "@ziyingzhishang/dsh-workspaces",
  factory: (require) => {
    const React = require("react");
    const { useState, useEffect, useRef, useCallback } = React;
    const h = React.createElement;

    /* ============================== 样式 ============================== */
    const CSS = `
.dsw-chip{position:relative;display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 9px 0 8px;max-width:300px;min-width:0;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:transparent;color:var(--dsw-alias-label-tertiary,#adb2b8);font-size:12px;line-height:1;cursor:pointer;white-space:nowrap;transition:background .15s ease,border-color .15s ease}
.dsw-chip:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));border-color:var(--dsw-alias-border-l3,rgba(128,128,128,.4))}
.dsw-chip--open{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}
.dsw-chip--idle{border-style:dashed}
/* 一个视觉语言：有写边界即主色（业务蓝）；异常态才换警示色。 */
.dsw-chip--on{border-color:var(--dsw-alias-state-business-primary,#3b82f6);background:var(--dsw-alias-state-business-tertiary,rgba(59,130,246,.1))}
.dsw-chip--warn{border-color:var(--dsw-alias-state-warn-primary,#f59e0b);background:var(--dsw-alias-state-warn-tertiary,rgba(245,158,11,.1))}
.dsw-chip-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-label-tertiary,#adb2b8)}
.dsw-chip--on .dsw-chip-dot{background:var(--dsw-alias-state-success-primary,#22c55e);box-shadow:0 0 0 2.5px var(--dsw-alias-state-success-tertiary,rgba(34,197,94,.16))}
.dsw-chip--warn .dsw-chip-dot{background:var(--dsw-alias-state-warn-primary,#f59e0b);box-shadow:0 0 0 2.5px var(--dsw-alias-state-warn-tertiary,rgba(245,158,11,.16))}
.dsw-chip-name{flex:0 1 auto;min-width:0;max-width:132px;font-weight:500;color:var(--dsw-alias-label-primary,#f9fafb);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsw-chip-n{flex:none;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:var(--dsw-alias-label-caption,#8f949b);max-width:170px;overflow:hidden;text-overflow:ellipsis}
.dsw-chip-caret{flex:none;font-size:9px;color:var(--dsw-alias-label-caption,#8f949b);margin-left:1px;transition:transform .15s ease}
.dsw-chip--open .dsw-chip-caret{transform:rotate(180deg)}
.dsw-chip:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#3b82f6);outline-offset:2px}

.dsw-catch{position:fixed;inset:0;z-index:1200}
.dsw-pop{position:fixed;z-index:1201;width:392px;box-sizing:border-box;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-primary,#f9fafb);background:var(--dsw-alias-bg-layer-2,#2c2c2e);border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));border-radius:12px;box-shadow:0 18px 44px var(--dsw-alias-bg-mask-1,rgba(0,0,0,.42)),0 2px 8px var(--dsw-alias-bg-mask-1,rgba(0,0,0,.28));overflow:hidden;animation:dsw-pop-in .14s ease}
@keyframes dsw-pop-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
.dsw-pop:focus{outline:none}
.dsw-pop:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#3b82f6);outline-offset:2px}
.dsw-pop-hd{padding:12px 14px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-pop-title{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#f9fafb)}
.dsw-pop-mark{color:var(--dsw-alias-label-tertiary,#adb2b8);font-size:12px}
.dsw-pop-desc{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#adb2b8);margin-top:5px;line-height:1.6}
.dsw-pop-desc b{color:var(--dsw-alias-label-primary,#f9fafb);font-weight:500}
.dsw-pop-body{padding:4px 6px 8px;max-height:320px;overflow:auto}
.dsw-pop-ft{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:9px 12px;border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-pop-hint{flex:1 1 100%;font-size:11px;color:var(--dsw-alias-label-caption,#8f949b);line-height:1.45}

.dsw-sec{display:flex;align-items:baseline;gap:6px;padding:8px 8px 3px;font-size:10.5px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-caption,#8f949b)}
.dsw-sec-lab{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsw-inherit-lab{flex:1;min-width:0}
.dsw-sec-n{flex:none;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.dsw-rrow{display:flex;align-items:flex-start;gap:9px;padding:7px 8px;border-radius:8px;transition:background .15s ease}
.dsw-rrow:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}
.dsw-rrow--main .dsw-rname{font-weight:600}
.dsw-rrow--attention{background:var(--dsw-alias-state-error-secondary,rgba(239,68,68,.07))}
.dsw-rrow--attention:hover{background:var(--dsw-alias-state-error-secondary,rgba(239,68,68,.12))}
.dsw-rb{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.dsw-rn{display:flex;align-items:center;gap:6px;min-width:0;font-size:12.5px;font-weight:500;color:var(--dsw-alias-label-primary,#f9fafb)}
.dsw-rname{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsw-rpath{appearance:none;border:0;background:transparent;margin:0;padding:0;text-align:left;max-width:100%;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;line-height:1.5;color:var(--dsw-alias-label-caption,#8f949b);cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsw-rpath:hover{color:var(--dsw-alias-label-secondary,#d1d5db);text-decoration:underline}
.dsw-rpath:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#3b82f6);outline-offset:2px;border-radius:3px}
.dsw-ra{flex:none;display:flex;align-items:center;gap:6px;margin-left:auto;margin-top:1px}
.dsw-tag{height:16px;padding:0 5px;border-radius:3px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));font-size:10px;line-height:15px;font-weight:500;color:var(--dsw-alias-label-tertiary,#adb2b8);white-space:nowrap}
.dsw-tag--w{color:var(--dsw-alias-state-business-primary,#3b82f6);border-color:var(--dsw-alias-state-business-primary,#3b82f6);background:var(--dsw-alias-state-business-tertiary,rgba(59,130,246,.1))}
.dsw-tag--r{color:var(--dsw-alias-label-primary,#f9fafb);border-color:var(--dsw-alias-border-l3,rgba(128,128,128,.4))}
.dsw-tag--root{color:var(--dsw-alias-label-primary,#f9fafb);border-color:var(--dsw-alias-border-l3,rgba(128,128,128,.4))}
.dsw-tag--lost{color:var(--dsw-alias-state-error-primary,#ef4444);border-color:var(--dsw-alias-state-error-primary,#ef4444);background:var(--dsw-alias-state-error-secondary,rgba(239,68,68,.1))}
.dsw-tag--gone{color:var(--dsw-alias-state-warn-label,#fbbf24);border-color:var(--dsw-alias-state-warn-primary,#f59e0b)}
.dsw-seg{display:inline-flex;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));border-radius:6px;overflow:hidden}
.dsw-seg button{min-width:24px;height:22px;padding:0 7px;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#adb2b8);font-size:11px;white-space:nowrap;cursor:pointer}
.dsw-seg button+button{border-left:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-seg button.dsw-on{background:var(--dsw-alias-state-business-tertiary,rgba(59,130,246,.15));color:var(--dsw-alias-state-business-primary,#3b82f6);font-weight:500}
.dsw-seg button:disabled{cursor:not-allowed;opacity:.75}
.dsw-seg button:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#3b82f6);outline-offset:-2px}
.dsw-linkbtn{border:0;background:transparent;color:var(--dsw-alias-state-business-primary,#3b82f6);font-size:11px;cursor:pointer;padding:2px 0}
.dsw-linkbtn:hover{text-decoration:underline}
.dsw-linkbtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#3b82f6);outline-offset:2px;border-radius:3px}
.dsw-linkbtn--danger{color:var(--dsw-alias-state-error-primary,#ef4444)}
.dsw-btn{height:26px;padding:0 11px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:transparent;color:var(--dsw-alias-label-primary,#f9fafb);font-size:12px;cursor:pointer;transition:background .15s ease}
.dsw-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}
.dsw-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#3b82f6);outline-offset:2px}
/* 主按钮：底色沿用宿主的 primary 填充 token，但前景/悬停颜色由运行时按实际底色算。
   坑：宿主暗色主题里 --dsw-alias-button-primary-fill 解析成近白（brand-primary → neutral-bluish-50），
   而 --dsw-alias-label-on-color 也是 #fff —— 两个 token 语义不同，硬配就是白底白字（v0.8.2 真机 bug）。 */
.dsw-btn--primary{background:var(--dsw-pri-bg,var(--dsw-alias-button-primary-fill,#3b82f6));border-color:var(--dsw-pri-bg,var(--dsw-alias-button-primary-fill,#3b82f6));color:var(--dsw-pri-fg,#ffffff);font-weight:500}
.dsw-btn--primary:hover{background:var(--dsw-pri-hover,var(--dsw-alias-button-primary-hover,#2f74e8))}
.dsw-btn:disabled{opacity:.6;cursor:not-allowed}
.dsw-empty{padding:14px 10px;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#adb2b8)}
.dsw-empty--warn{padding:4px 10px 8px;color:var(--dsw-alias-state-error-primary,#ef4444)}
.dsw-pop-acts{display:flex;gap:6px;margin-left:auto}
.dsw-note{padding:6px 12px;font-size:11px;color:var(--dsw-alias-state-success-primary,#22c55e);border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-addrow{display:flex;align-items:center;gap:6px;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-addinput{flex:1;min-width:0;height:26px;padding:0 8px;box-sizing:border-box;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:var(--dsw-alias-bg-layer-1,#1c1c1e);color:var(--dsw-alias-label-primary,#f9fafb);font-size:11.5px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;outline:none}
.dsw-addinput:focus{border-color:var(--dsw-alias-state-business-primary,#3b82f6)}
.dsw-pop-sec{display:flex;align-items:center;gap:8px;padding:9px 12px;border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}
.dsw-sec-title{font-size:12.5px;font-weight:500;line-height:1.35;color:var(--dsw-alias-label-primary,#f9fafb)}
.dsw-sec-desc{font-size:11px;color:var(--dsw-alias-label-caption,#8f949b);margin-top:2px;line-height:1.45}
.dsw-switch{position:relative;flex:none;width:28px;height:16px;padding:0;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:var(--dsw-alias-bg-layer-3,rgba(128,128,128,.14));cursor:pointer;transition:background .15s ease,border-color .15s ease}
.dsw-switch::after{content:"";position:absolute;top:2px;left:2px;width:10px;height:10px;border-radius:50%;background:var(--dsw-alias-label-tertiary,#adb2b8);transition:transform .15s ease,background .15s ease}
.dsw-switch[aria-checked="true"]{background:var(--dsw-alias-state-business-primary,#3b82f6);border-color:var(--dsw-alias-state-business-primary,#3b82f6)}
.dsw-switch[aria-checked="true"]::after{transform:translateX(12px);background:var(--dsw-alias-label-on-color,#fff)}
.dsw-switch:disabled{opacity:.55;cursor:not-allowed}
.dsw-switch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#3b82f6);outline-offset:2px}
`;

    /* ============================== 国际化 ============================== */
    // 语言跟着宿主 DSH 走：优先用宿主 locale 服务（ctx.locale.bind），拿不到时退回
    // document.documentElement.lang（宿主把 zh 同步为 zh-CN，其余为 BCP 47 原值）。
    const NS = "dsh-workspaces";
    const DICT = {
      zh: {
        "chip.workspace": "工作区",
        "chip.title": "工作区：{name}",
        "chip.aria": "工作区 {name}：{text}，点击查看目录与写权限",
        "chip.empty": "无目录",
        "chip.writable": "{n} 个可写",
        "chip.mixed": "{rw} 可写 · {ro} 只读",
        "chip.warn": "{n} 个待授权",

        "tag.main": "主目录",
        "tag.mainTitle": "主目录：写权限来自会话启动目录的沙箱边界，插件不能撤销",
        "tag.readonly": "只读",
        "tag.missing": "目录不存在",
        "tag.needsGrant": "需授权",
        "tag.temporary": "本会话",
        "tag.temporaryTitle": "只授予本会话的目录（越界审批或手动添加）",

        "mode.rw": "可写",
        "mode.ro": "只读",

        "row.write": "写",
        "row.read": "读",
        "row.modeLabel": "写权限",
        "row.writeTitle": "切换为可写：允许本会话在此目录写入",
        "row.writeTitleSession": "保留本会话的写授权",
        "row.readTitle": "切换为只读：保留目录登记，收回本会话写权限",
        "row.revokeTitle": "收回：撤销本会话对该目录的写授权",
        "row.remove": "移除",
        "row.removeTitle": "从工作区移除该目录（磁盘文件不受影响）",
        "row.reapprove": "重新授权",
        "row.copyHint": "点击复制路径",
        "row.copied": "已复制：{name}",
        "row.copyFailed": "复制失败，请手动选择路径",

        "sec.attention": "需要处理",
        "sec.workspace": "工作区目录",
        "sec.extra": "本会话另加",

        "pop.aria": "工作区目录与写权限",
        "pop.workspaceId": "工作区 {id}",
        "pop.desc.attention": "{n} 个目录需要重新授权（重启后授权失效）",
        "pop.desc.attentionOne": "1 个目录需要重新授权（重启后授权失效）",
        "pop.empty": "这个工作区还没有目录。",
        "pop.emptyHint": "点下方「添加目录」把项目目录加进来。",
        "pop.inherit": "子代理继承工作区授权",
        "pop.inheritDesc": "开启后，新建的子代理会话自动获得同一写边界。",
        "pop.saving": "保存中…",
        "pop.add": "＋ 添加目录",
        "pop.addPlaceholder": "绝对路径，如 ~/Documents/某项目",
        "pop.adding": "添加中…",
        "pop.addSubmit": "添加",
        "pop.cancel": "取消",
        "pop.done": "完成",
        "pop.grantAll": "全部重新授权",
        "pop.granting": "授权中…",

        "note.granted": "已可写：{name}",
        "note.alreadyWritable": "已是可写：{name}",
        "note.modeChanged": "{mode}：{name}",
        "note.removed": "已从工作区移除：{name}",
        "note.revoked": "已收回写权限：{name}",
        "note.inheritOn": "子代理将继承工作区授权",
        "note.inheritOff": "子代理不再继承工作区授权",
        "note.added": "已添加目录：{name}",
        "note.partialGrant": "部分目录未授予：{detail}",

        "err.no-session": "没有活跃会话，请稍后重试",
        "err.missing-path": "缺少目录路径",
        "err.missing-mode": "缺少读写模式",
        "err.missing-enabled": "缺少开关状态",
        "err.empty-path": "请选择或填写目录路径",
        "err.not-absolute": "需要绝对路径（支持 ~/ 开头）",
        "err.deny-root": "不能把根目录 / 作为可写目录",
        "err.deny-home": "家目录范围过大，请添加其中的具体项目目录",
        "err.deny-ancestor": "不能添加家目录的上级目录",
        "err.deny-system": "系统目录不能作为可写目录",
        "err.missing-dir": "目录不存在",
        "err.symlink": "不接受符号链接，请填真实路径",
        "err.not-dir": "不是目录",
        "err.fs-unreadable": "无法访问：{detail}",
        "err.no-policy": "宿主未提供沙箱策略服务",
        "err.not-granted": "该目录没有授予本会话",
        "err.invalid-mode": "读写模式只能是 rw / ro",
        "err.no-workspace": "该目录不属于任何已登记工作区",
        "err.not-a-root": "该目录不是当前工作区的根目录",
        "err.declared-root": "这是工作区声明里的根，只能切只读，不能移除",
        "err.deny-main-boundary": "会话主目录是沙箱边界，收不回来；可切成只读",
        "err.registered-root": "这是已登记工作区的根，请用 W/R 或「移除」",
        "err.grant-failed": "授权失败：{detail}",
        "err.write-failed": "写注册表失败：{detail}",
        "err.revoke-failed": "收回失败：{detail}",
        "err.internal": "宿主内部错误：{detail}",
        "err.generic": "操作失败：{detail}",
        "err.load": "读取失败：{detail}",
        "err.pickUnsupported": "当前环境不支持系统选目录，请手填路径",
        "err.grantFailed": "授权失败：{detail}",
        "err.setModeFailed": "切换失败：{detail}",
        "err.removeFailed": "移除失败：{detail}",
        "err.revokeFailed": "收回失败：{detail}",
        "err.inheritFailed": "保存失败：{detail}",
        "err.addFailed": "添加失败：{detail}",
      },
      en: {
        "chip.workspace": "Workspace",
        "chip.title": "Workspace: {name}",
        "chip.aria": "Workspace {name}: {text}. Click to review folders and write access.",
        "chip.empty": "No folders",
        "chip.writable": "{n} writable",
        "chip.mixed": "{rw} writable · {ro} read-only",
        "chip.warn": "{n} to re-grant",

        "tag.main": "Main",
        "tag.mainTitle": "Main folder: write access comes from the session's sandbox boundary and cannot be revoked here",
        "tag.readonly": "Read-only",
        "tag.missing": "Missing",
        "tag.needsGrant": "Needs access",
        "tag.temporary": "This session",
        "tag.temporaryTitle": "Granted to this session only (approval or manual add)",

        "mode.rw": "writable",
        "mode.ro": "read-only",

        "row.write": "Write",
        "row.read": "Read",
        "row.modeLabel": "Write access",
        "row.writeTitle": "Make writable: allow this session to write here",
        "row.writeTitleSession": "Keep this session's write access",
        "row.readTitle": "Make read-only: keep the entry, withdraw write access for this session",
        "row.revokeTitle": "Revoke: withdraw this session's write access to this folder",
        "row.remove": "Remove",
        "row.removeTitle": "Remove this folder from the workspace (files on disk are untouched)",
        "row.reapprove": "Grant again",
        "row.copyHint": "Click to copy path",
        "row.copied": "Copied: {name}",
        "row.copyFailed": "Copy failed, please select the path manually",

        "sec.attention": "Needs attention",
        "sec.workspace": "Workspace folders",
        "sec.extra": "Added in this session",

        "pop.aria": "Workspace folders and write access",
        "pop.workspaceId": "Workspace {id}",
        "pop.desc.attention": "{n} folders need re-granting (access expired after restart)",
        "pop.desc.attentionOne": "1 folder needs re-granting (access expired after restart)",
        "pop.empty": "This workspace has no folders yet.",
        "pop.emptyHint": "Use \u201cAdd folder\u201d below to add a project folder.",
        "pop.inherit": "Subagents inherit workspace access",
        "pop.inheritDesc": "New subagent sessions automatically get the same write boundary.",
        "pop.saving": "Saving\u2026",
        "pop.add": "+ Add folder",
        "pop.addPlaceholder": "Absolute path, e.g. ~/Documents/my-project",
        "pop.adding": "Adding\u2026",
        "pop.addSubmit": "Add",
        "pop.cancel": "Cancel",
        "pop.done": "Done",
        "pop.grantAll": "Grant all again",
        "pop.granting": "Granting\u2026",

        "note.granted": "Writable: {name}",
        "note.alreadyWritable": "Already writable: {name}",
        "note.modeChanged": "{mode}: {name}",
        "note.removed": "Removed from workspace: {name}",
        "note.revoked": "Write access revoked: {name}",
        "note.inheritOn": "Subagents will inherit workspace access",
        "note.inheritOff": "Subagents will no longer inherit workspace access",
        "note.added": "Folder added: {name}",
        "note.partialGrant": "Some folders were not granted: {detail}",

        "err.no-session": "No active session, please retry",
        "err.missing-path": "Missing folder path",
        "err.missing-mode": "Missing read/write mode",
        "err.missing-enabled": "Missing toggle state",
        "err.empty-path": "Choose or enter a folder path",
        "err.not-absolute": "An absolute path is required (~/... is supported)",
        "err.deny-root": "The filesystem root / cannot be writable",
        "err.deny-home": "The home folder is too broad; add a specific project folder",
        "err.deny-ancestor": "A parent of the home folder cannot be added",
        "err.deny-system": "System folders cannot be writable",
        "err.missing-dir": "Folder does not exist",
        "err.symlink": "Symbolic links are not accepted; use the real path",
        "err.not-dir": "Not a folder",
        "err.fs-unreadable": "Cannot access: {detail}",
        "err.no-policy": "The host sandbox policy service is unavailable",
        "err.not-granted": "This folder is not granted to this session",
        "err.invalid-mode": "Mode must be rw or ro",
        "err.no-workspace": "This folder does not belong to any registered workspace",
        "err.not-a-root": "This folder is not a root of the current workspace",
        "err.declared-root": "This root is declared in the workspace file: switch it to read-only instead",
        "err.deny-main-boundary": "The session folder is the sandbox boundary and cannot be revoked; make it read-only instead",
        "err.registered-root": "This is a root of a registered workspace; use W/R or Remove",
        "err.grant-failed": "Grant failed: {detail}",
        "err.write-failed": "Could not write the workspace file: {detail}",
        "err.revoke-failed": "Revoke failed: {detail}",
        "err.internal": "Host internal error: {detail}",
        "err.generic": "Operation failed: {detail}",
        "err.load": "Load failed: {detail}",
        "err.pickUnsupported": "No native folder picker in this environment; type the path instead",
        "err.grantFailed": "Grant failed: {detail}",
        "err.setModeFailed": "Switch failed: {detail}",
        "err.removeFailed": "Remove failed: {detail}",
        "err.revokeFailed": "Revoke failed: {detail}",
        "err.inheritFailed": "Save failed: {detail}",
        "err.addFailed": "Add failed: {detail}",
      },
    };

    /** 宿主 locale 绑定出的翻译函数；未注入时为 null，落到内置字典。 */
    let translate = null;

    function normLang(raw) {
      const id = String(raw === null || raw === undefined ? "" : raw).trim().toLowerCase();
      return id.startsWith("zh") ? "zh" : "en";
    }

    function docLang() {
      try {
        // 没有 DOM（如冒烟测试/非浏览器环境）→ 中文，避免 Node 的 navigator.language=en 把界面切成英文。
        if (typeof document === "undefined" || !document.documentElement) return "zh";
        const lang = document.documentElement.lang;
        if (typeof lang === "string" && lang !== "") return normLang(lang);
        const nav = typeof navigator !== "undefined" && navigator ? navigator.language : "";
        return normLang(nav);
      } catch (e) {
        return "zh";
      }
    }

    /**
     * 取文案。三路兜底：宿主 locale（跟随设置即时切换）→ 内置字典（按 html lang）→ 键名。
     * @param {string} key 字典键
     * @param {object} [vars] {name} 占位替换
     */
    function t(key, vars) {
      let text = null;
      if (typeof translate === "function") {
        try {
          const hit = translate(key);
          if (typeof hit === "string" && hit !== "" && hit !== key) text = hit;
        } catch (e) {
          text = null;
        }
      }
      if (text === null) {
        const lang = docLang();
        const table = DICT[lang] || DICT.zh;
        text = table[key] || DICT.zh[key] || key;
      }
      if (vars && typeof text === "string") {
        const names = Object.keys(vars);
        for (let i = 0; i < names.length; i += 1) text = text.split("{" + names[i] + "}").join(String(vars[names[i]]));
      }
      return text;
    }

    /** 宿主失败响应 → 本地化文案：code 优先，detail 兜底。 */
    function serverError(data, key) {
      const code = typeof data?.code === "string" ? data.code : "";
      const detail = typeof data?.error === "string" ? data.error : "";
      if (code !== "") {
        const errKey = "err." + code;
        const text = t(errKey, { detail });
        if (text !== errKey) return text;
      }
      return t(key || "err.generic", { detail });
    }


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
    /**
     * 胶囊状态（纯函数，便于 smoke 断言）：
     *   null        —— 没有工作区（插件只管 DSH 工作区，不猜会话目录）
     *   on / warn / idle —— 正常 / 有目录待重新授权 / 工作区还没目录
     */
    function chipState(active) {
      const workspaceId = active?.workspaceId ?? null;
      if (workspaceId === null || workspaceId === undefined) return null;
      const rows = Array.isArray(active?.roots) ? active.roots : [];
      const rw = rows.filter((root) => root?.mode !== "ro").length;
      const ro = rows.filter((root) => root?.mode === "ro").length;
      const needsGrant = rows.filter((root) => root?.mode !== "ro" && (root?.lost === true || root?.granted === false)).length;
      const name = active?.workspaceName ?? t("chip.workspace");
      const base = { name, workspaceName: active?.workspaceName ?? null, title: t("chip.title", { name }), count: rows.length };
      if (needsGrant > 0) return { ...base, cls: "warn", text: t("chip.warn", { n: needsGrant }) };
      if (rows.length === 0) return { ...base, cls: "idle", text: t("chip.empty") };
      if (ro > 0) return { ...base, cls: "on", text: t("chip.mixed", { rw, ro }) };
      return { ...base, cls: "on", text: t("chip.writable", { n: rw }) };
    }

    /** 路径中段省略：保留开头与结尾，中间给「…」。 */
    function displayPath(path) {
      const s = String(path ?? "");
      if (s.length <= 46) return s;
      return `${s.slice(0, 12)}…${s.slice(-30)}`;
    }

    /**
     * 目录行（v0.8.0）：直接消费 active.roots（{path, mode, source, overridden, exists, granted, lost}）。
     * 每行给出：名称 + 标签（主目录/只读/需授权/不存在/本会话）+ 等宽路径（可点复制）+ 写/读分段 + 移除。
     */
    function rootRows(active) {
      const cwd = stripTrailingSep(active?.cwd);
      const list = Array.isArray(active?.roots)
        ? active.roots.map((r) => ({
            path: stripTrailingSep(r?.path),
            mode: r?.mode === "ro" ? "ro" : "rw",
            exists: r?.exists !== false,
            // 来源四态：registry=工作区声明；manual=本会话添加；approval=越界审批；session=会话 cwd 本身。
            source: ["manual", "approval", "temporary", "session"].includes(r?.source) ? r.source : "registry",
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
      return all.map((r) => {
        const lost = r.mode === "rw" && (r.lost === true || r.granted === false);
        const sessionScoped = r.source === "manual" || r.source === "approval" || r.source === "temporary";
        return {
          path: r.path,
          name: baseName(r.path),
          mode: r.mode,
          exists: r.exists,
          source: r.source,
          revocable: r.revocable === true,
          overridden: r.overridden,
          main: r.path === mainPath,
          lost,
          group: lost ? "attention" : sessionScoped ? "extra" : "workspace",
        };
      });
    }

    /* ============================== 纯视图 ============================== */
    function ChipView(props) {
      const { state, open, onClick, innerRef } = props || {};
      if (!state) return null;
      const label = t("chip.aria", { name: state.name, text: state.text });
      return h(
        "button",
        {
          type: "button",
          ref: innerRef,
          className: `dsw-chip dsw-chip--${state.cls}${open ? " dsw-chip--open" : ""}`,
          title: state.title,
          "aria-label": label,
          "aria-haspopup": "dialog",
          "aria-expanded": open ? "true" : "false",
          onClick,
        },
        h("span", { className: "dsw-chip-dot", "aria-hidden": "true" }),
        h("span", { className: "dsw-chip-name" }, state.name),
        h("span", { className: "dsw-chip-n" }, state.text),
        h("span", { className: "dsw-chip-caret", "aria-hidden": "true" }, "▾"),
      );
    }

    /**
     * 目录行（v0.8.0）：
     *   - 主目录（会话 cwd 决定的边界）：只标注，不给写/读开关；
     *   - 工作区声明目录：写/读切换（写覆盖层，持久化）；
     *   - 本会话另加（手动/审批）：写/读切换 + 移除（收回本会话授权）；
     *   - 待授权（lost）：优先给「重新授权」。
     */
    function RootRowView(props) {
      const { row, busy, busyPath, onSetMode, onReapprove, onRemove, onCopy } = props || {};
      const r = row;
      const rowBusy = busy === true || busyPath === r.path;
      const sessionScoped = r.source === "manual" || r.source === "approval" || r.source === "temporary";
      const canToggle = r.main !== true && r.source !== "session";

      const tags = [];
      if (r.main) tags.push(h("span", { key: "main", className: "dsw-tag dsw-tag--root", title: t("tag.mainTitle") }, t("tag.main")));
      if (sessionScoped) tags.push(h("span", { key: "tmp", className: "dsw-tag dsw-tag--w", title: t("tag.temporaryTitle") }, t("tag.temporary")));
      if (r.mode === "ro") tags.push(h("span", { key: "ro", className: "dsw-tag dsw-tag--r" }, t("tag.readonly")));
      if (!r.exists) tags.push(h("span", { key: "gone", className: "dsw-tag dsw-tag--gone" }, t("tag.missing")));
      if (r.lost) tags.push(h("span", { key: "lost", className: "dsw-tag dsw-tag--lost" }, t("tag.needsGrant")));

      const reapprove = r.lost
        ? h(
            "button",
            { type: "button", className: "dsw-linkbtn", disabled: rowBusy, onClick: () => onReapprove?.(r.path) },
            t("row.reapprove"),
          )
        : null;

      const seg = canToggle
        ? h(
            "div",
            { className: "dsw-seg", role: "group", "aria-label": t("row.modeLabel") },
            h(
              "button",
              {
                type: "button",
                className: r.mode === "rw" ? "dsw-on" : "",
                "aria-pressed": r.mode === "rw" ? "true" : "false",
                disabled: rowBusy,
                title: sessionScoped ? t("row.writeTitleSession") : t("row.writeTitle"),
                onClick: () => onSetMode?.(r.path, "rw", r.source),
              },
              t("row.write"),
            ),
            h(
              "button",
              {
                type: "button",
                className: r.mode === "ro" ? "dsw-on" : "",
                "aria-pressed": r.mode === "ro" ? "true" : "false",
                disabled: rowBusy,
                title: sessionScoped ? t("row.revokeTitle") : t("row.readTitle"),
                onClick: () => onSetMode?.(r.path, "ro", r.source),
              },
              t("row.read"),
            ),
          )
        : null;

      const dropBtn = sessionScoped
        ? h(
            "button",
            { type: "button", className: "dsw-linkbtn dsw-linkbtn--danger", disabled: rowBusy, title: t("row.removeTitle"), onClick: () => onRemove?.(r.path) },
            t("row.remove"),
          )
        : null;

      const pathBtn = h(
        "button",
        {
          type: "button",
          className: "dsw-rpath",
          title: typeof onCopy === "function" ? `${r.path}\n${t("row.copyHint")}` : r.path,
          onClick: () => onCopy?.(r.path),
        },
        displayPath(r.path),
      );

      return h(
        "div",
        { className: `dsw-rrow${r.main ? " dsw-rrow--main" : ""}${r.lost ? " dsw-rrow--attention" : ""}` },
        h(
          "div",
          { className: "dsw-rb" },
          h("div", { className: "dsw-rn" }, h("span", { className: "dsw-rname", title: r.name }, r.name), tags),
          pathBtn,
        ),
        h("div", { className: "dsw-ra" }, reapprove, seg, dropBtn),
      );
    }

    /* ---------------------- 主按钮对比色（深/浅主题自适应） ---------------------- */
    const PRI_FALLBACK_FILL = "#3b82f6";

    /** 解析 `#rgb` / `#rrggbb` / `#rrggbbaa` / `rgb()` / `rgba()`；其他形态返回 null（交给探针兜底）。 */
    function parseColor(text) {
      const s = String(text ?? "").trim();
      if (s === "") return null;
      const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
      if (hex) {
        let body = hex[1];
        if (body.length === 3 || body.length === 4) body = body.split("").map((c) => c + c).join("");
        const a = body.length === 8 ? parseInt(body.slice(6, 8), 16) / 255 : 1;
        return { r: parseInt(body.slice(0, 2), 16), g: parseInt(body.slice(2, 4), 16), b: parseInt(body.slice(4, 6), 16), a };
      }
      const fn = /^rgba?\(([^)]*)\)$/i.exec(s);
      if (!fn) return null;
      const parts = fn[1].split(/[\s,/]+/).filter((p) => p !== "");
      if (parts.length < 3) return null;
      const num = (p) => {
        const m = /^([0-9.]+)(%?)$/.exec(p);
        if (!m) return null;
        const v = Number(m[1]);
        return m[2] === "%" ? (v / 100) * 255 : v;
      };
      const rgb = parts.slice(0, 3).map(num);
      if (rgb.some((v) => v === null || Number.isNaN(v))) return null;
      const alpha = parts.length > 3 ? num(parts[3]) : 1;
      const a = alpha === null ? 1 : alpha > 1 ? alpha / 255 : alpha;
      return { r: rgb[0], g: rgb[1], b: rgb[2], a };
    }

    /** WCAG 相对亮度（0 = 纯黑，1 = 纯白）。 */
    function relativeLuminance(rgb) {
      const lin = (v) => {
        const c = Math.max(0, Math.min(255, v)) / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
    }

    function toHex(rgb) {
      const h2 = (v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0");
      return `#${h2(rgb.r)}${h2(rgb.g)}${h2(rgb.b)}`;
    }

    /** 与底色混色：ratio>0 越亮（向白），ratio<0 越暗（向黑）。 */
    function shift(rgb, ratio) {
      const target = ratio >= 0 ? 255 : 0;
      const k = Math.abs(ratio);
      return { r: rgb.r + (target - rgb.r) * k, g: rgb.g + (target - rgb.g) * k, b: rgb.b + (target - rgb.b) * k };
    }

    /**
     * 给定填充色，算出可用的一对 `{bg, fg, hover}`：
     *  - 解析不了（未定义 / 现代色彩空间 / 透明）→ 退回品牌蓝 + 白字（永不出现白底白字）；
     *  - 浅底（亮度 > 0.55）→ 深字，悬停压暗；深底 → 白字，悬停提亮。
     */
    function contrastPair(fillText) {
      const rgb = parseColor(fillText);
      if (!rgb || rgb.a === 0) return { bg: PRI_FALLBACK_FILL, fg: "#ffffff", hover: "#2f74e8" };
      const lum = relativeLuminance(rgb);
      const light = lum > 0.55;
      return {
        bg: toHex(rgb),
        fg: light ? "#101114" : "#ffffff",
        hover: toHex(shift(rgb, light ? -0.08 : 0.14)),
      };
    }

    /** 读宿主 token → 解析成实际颜色；token 链未替换时用 1×1 探针让浏览器代算。 */
    function resolveTokenColor(name, doc, fallbackFill) {
      if (!doc) return null;
      let raw = "";
      try {
        const cs = doc.defaultView?.getComputedStyle?.(doc.documentElement ?? doc.body);
        raw = String(cs?.getPropertyValue?.(name) ?? "").trim();
      } catch (e) {
        /* 读 token 失败：继续走探针 */
      }
      const direct = parseColor(raw);
      if (direct) return direct;
      try {
        const probe = doc.createElement("span");
        probe.style.cssText = "position:absolute;left:-9999px;top:-9999px;width:1px;height:1px;pointer-events:none";
        probe.style.background = `var(${name}, ${fallbackFill})`;
        doc.body.appendChild(probe);
        const computed = doc.defaultView?.getComputedStyle?.(probe)?.backgroundColor ?? "";
        probe.remove?.();
        return parseColor(computed);
      } catch (e) {
        return null;
      }
    }

    /**
     * 主按钮配色（弹层挂载时算一次；主题切换 = 重开弹层，重新算）。
     * 真机暗色主题下 primary 填充是近白色，必须把前景一起算出来，否则就是白底白字。
     */
    function accentPair(doc) {
      const d = doc || (typeof document !== "undefined" ? document : null);
      const rgb = resolveTokenColor("--dsw-alias-button-primary-fill", d, PRI_FALLBACK_FILL);
      return contrastPair(rgb ? toHex(rgb) : "");
    }

    function PopView(props) {
      const {
        active, rows, busy, busyPath, error, note, addOpen, addPath, addBusy, addError, style,
        onGrant, onReapprove, onSetMode, onRemove, onCopy, onClose, onToggleInherit, inheritBusy,
        onToggleAdd, onAddChange, onAddSubmit, onAddCancel, onPick, canPick, popRef,
      } = props || {};
      const workspaceId = active?.workspaceId ?? null;
      // 宿主主题色随明暗切换（暗色下 primary 填充是近白），前景色必须跟着实际底色算。
      const [pair] = useState(() => accentPair());
      const themedStyle = { ...(style ?? {}), "--dsw-pri-bg": pair.bg, "--dsw-pri-fg": pair.fg, "--dsw-pri-hover": pair.hover };
      const list = rows ?? [];
      const attention = list.filter((r) => r.group === "attention");
      const workspaceRows = list.filter((r) => r.group === "workspace");
      const extraRows = list.filter((r) => r.group === "extra");
      const scope = workspaceId !== null && active?.scope ? active.scope : null;
      const name = active?.workspaceName ?? t("chip.workspace");

      const rowViews = (items) =>
        items.map((row) =>
          h(RootRowView, { key: row.path, row, busy, busyPath, onSetMode, onReapprove, onRemove, onCopy }),
        );

      const section = (key, label, items) =>
        h(
          "div",
          { key, className: "dsw-sec" },
          h("span", { className: "dsw-sec-lab" }, label),
          h("span", { className: "dsw-sec-n" }, String(items.length)),
        );

      // 只有一类时不加分类标题（单工作区常见形态，标题反而添噪）。
      const grouped = attention.length > 0 || extraRows.length > 0;
      const body = [];
      if (list.length === 0) {
        body.push(
          h(
            "div",
            { key: "empty", className: "dsw-empty" },
            h("div", null, t("pop.empty")),
            h("div", { className: "dsw-sec-desc" }, t("pop.emptyHint")),
          ),
        );
      } else {
        if (attention.length > 0) body.push(section("sec-attention", t("sec.attention"), attention), ...rowViews(attention));
        if (workspaceRows.length > 0) {
          if (grouped) body.push(section("sec-workspace", t("sec.workspace"), workspaceRows));
          body.push(...rowViews(workspaceRows));
        }
        if (extraRows.length > 0) body.push(section("sec-extra", t("sec.extra"), extraRows), ...rowViews(extraRows));
      }

      const buttons = [];
      if (attention.length > 0) {
        buttons.push(
          h(
            "button",
            { key: "all", type: "button", className: "dsw-btn", disabled: busy, onClick: () => onGrant?.() },
            busy ? t("pop.granting") : t("pop.grantAll"),
          ),
        );
      }
      if (!addOpen) {
        buttons.push(
          h(
            "button",
            {
              key: "add",
              type: "button",
              className: "dsw-btn dsw-btn--primary",
              disabled: addBusy || busy,
              onClick: canPick === true ? onPick : onToggleAdd,
            },
            t("pop.add"),
          ),
        );
      }
      buttons.push(h("button", { key: "done", type: "button", className: "dsw-btn", onClick: onClose }, t("pop.done")));

      return h(
        "div",
        {
          ref: popRef,
          className: "dsw-pop",
          style: themedStyle,
          role: "dialog",
          "aria-label": t("pop.aria"),
          tabIndex: -1,
          onClick: (e) => e?.stopPropagation?.(),
        },
        h(
          "div",
          { className: "dsw-pop-hd" },
          h(
            "div",
            { className: "dsw-pop-title" },
            h("span", { className: "dsw-pop-mark", "aria-hidden": "true" }, "▤"),
            h("span", { className: "dsw-rname", title: name }, name),
            workspaceId !== null
              ? h("span", { className: "dsw-tag", title: t("pop.workspaceId", { id: workspaceId }) }, "DSH")
              : null,
          ),
          attention.length > 0 ? h("div", { className: "dsw-pop-desc" }, t(attention.length === 1 ? "pop.desc.attentionOne" : "pop.desc.attention", { n: attention.length })) : null,
        ),
        h("div", { className: "dsw-pop-body" }, ...body),
        addOpen
          ? h(
              "div",
              { className: "dsw-addrow" },
              h("input", {
                className: "dsw-addinput",
                type: "text",
                spellCheck: false,
                "aria-label": t("pop.add"),
                placeholder: t("pop.addPlaceholder"),
                value: addPath ?? "",
                onChange: (e) => onAddChange?.(e?.target?.value ?? ""),
                onKeyDown: (e) => {
                  if (e?.key === "Enter") onAddSubmit?.();
                },
              }),
              h(
                "button",
                { type: "button", className: "dsw-btn dsw-btn--primary", disabled: addBusy, onClick: onAddSubmit },
                addBusy ? t("pop.adding") : t("pop.addSubmit"),
              ),
              h("button", { type: "button", className: "dsw-btn", onClick: onAddCancel }, t("pop.cancel")),
            )
          : null,
        addError ? h("div", { className: "dsw-empty dsw-empty--warn" }, addError) : null,
        note ? h("div", { className: "dsw-note", role: "status" }, note) : null,
        scope
          ? h(
              "div",
              { className: "dsw-pop-sec" },
              h(
                "div",
                { className: "dsw-inherit-lab" },
                h("div", { className: "dsw-sec-title" }, t("pop.inherit")),
                h("div", { className: "dsw-sec-desc" }, t("pop.inheritDesc")),
              ),
              scope.settingsErrors?.length
                ? h("span", { className: "dsw-tag dsw-tag--lost", title: scope.settingsErrors.join("; ") }, "!")
                : null,
              h("button", {
                type: "button",
                className: "dsw-switch",
                role: "switch",
                "aria-checked": scope.subagentInherit ? "true" : "false",
                "aria-label": t("pop.inherit"),
                disabled: busy || inheritBusy === true,
                onClick: onToggleInherit,
              }),
            )
          : null,
        h(
          "div",
          { className: "dsw-pop-ft" },
          inheritBusy === true ? h("div", { className: "dsw-pop-hint" }, t("pop.saving")) : null,
          h("div", { className: "dsw-pop-acts" }, ...buttons),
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
    const CLIENT_VERSION = "0.8.0";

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
            patch({ error: errText(e, "err.load"), loaded: true });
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
        const err = new Error(typeof data?.error === "string" && data.error !== "" ? data.error : `HTTP ${res.status}`);
        err.code = typeof data?.code === "string" ? data.code : null;
        err.detail = typeof data?.error === "string" ? data.error : null;
        throw err;
      }
      return data;
    }

    /**
     * 宿主失败 → 文案。三路：抛出错误带的 code → 响应体的 code → 原始 detail 兜底。
     * @param {any} e 捕获到的错误（可带 code/detail）
     * @param {string} key 兜底字典键
     */
    function errText(e, key) {
      const code = typeof e?.code === "string" ? e.code : "";
      if (code !== "") {
        const text = t("err." + code);
        if (text !== "err." + code) return text;
      }
      const detail = typeof e?.detail === "string" && e.detail !== "" ? e.detail : typeof e?.message === "string" ? e.message : String(e);
      return t(key, { detail });
    }

    /** 响应体 ok:false 时的文案（不走异常路径的接口）。 */
    function bodyError(data, key) {
      return serverError(data, key);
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
        if (Array.isArray(data?.failed) && data.failed.length > 0) {
          const detail = data.failed.map((item) => item?.code || item?.error).filter(Boolean).join("; ");
          patch({ error: t("note.partialGrant", { detail }) });
        } else if (only !== null) {
          const entry = (data?.granted ?? []).find((item) => item.path === only) ?? null;
          const name = baseName(only);
          flashNote(entry?.duplicate === true ? t("note.alreadyWritable", { name }) : t("note.granted", { name }));
        }
        await load();
      } catch (e) {
        patch({ error: errText(e, "err.grantFailed") });
      } finally {
        patch({ busy: false, busyPath: null });
      }
    }

    /**
     * W/R 的统一入口。同一条目录行的两种来源，动作映射不同：
     *   registry/manual —— 切 mode（写覆盖层，持久化，行保留）；
     *   approval/temporary —— R 是「收回本会话的沙箱授权」（行随之消失），W 已是可写（幂等）。
     */
    async function setMode(path, mode, source) {
      const sessionScoped = source === "approval" || source === "temporary";
      if (sessionScoped && mode !== "ro") {
        flashNote(t("note.granted", { name: baseName(path) }));
        return;
      }
      if (sessionScoped) return revokeGrant(path);
      patch({ busy: true, busyPath: path, error: "" });
      try {
        const data = await postJson("/api/dsh-workspaces/setmode", { path, mode: mode === "ro" ? "ro" : "rw" });
        if (data?.ok === false) patch({ error: bodyError(data, "err.setModeFailed") });
        else flashNote(t("note.modeChanged", { mode: t(mode === "ro" ? "mode.ro" : "mode.rw"), name: baseName(path) }));
        await load();
      } catch (e) {
        patch({ error: errText(e, "err.setModeFailed") });
      } finally {
        patch({ busy: false, busyPath: null });
      }
    }

    /** 移除目录（删覆盖层登记 + 撤销本会话授予）。 */
    async function removeRoot(path) {
      patch({ busy: true, busyPath: path, error: "" });
      try {
        const data = await postJson("/api/dsh-workspaces/remove", { path });
        if (data?.ok === false) patch({ error: bodyError(data, "err.removeFailed") });
        else flashNote(t("note.removed", { name: baseName(path) }));
        await load();
      } catch (e) {
        patch({ error: errText(e, "err.removeFailed") });
      } finally {
        patch({ busy: false, busyPath: null });
      }
    }

    /**
     * 收回本会话级授予（手动添加 / 越界审批得来的目录）：撤销宿主 sandboxPolicy 登记，
     * 不动磁盘与工作区注册表。
     */
    async function revokeGrant(path) {
      patch({ busy: true, busyPath: path, error: "" });
      try {
        const data = await postJson("/api/dsh-workspaces/revoke-grant", { path });
        if (data?.ok === false) patch({ error: bodyError(data, "err.revokeFailed") });
        else flashNote(t("note.revoked", { name: baseName(path) }));
        await load();
      } catch (e) {
        patch({ error: errText(e, "err.revokeFailed") });
      } finally {
        patch({ busy: false, busyPath: null });
      }
    }

    /** 切换「子代理是否自动继承工作区授权」（写 settings 工作区覆盖）。 */
    async function toggleInherit() {
      const current = store.active?.scope?.subagentInherit;
      if (typeof current !== "boolean" || store.busyInherit === true) return;
      patch({ busyInherit: true, error: "" });
      try {
        const data = await postJson("/api/dsh-workspaces/inherit", { enabled: !current });
        if (data?.ok === false) patch({ error: bodyError(data, "err.inheritFailed") });
        else flashNote(t(data?.subagentInherit === true ? "note.inheritOn" : "note.inheritOff"));
        await load();
      } catch (e) {
        patch({ error: errText(e, "err.inheritFailed") });
      } finally {
        patch({ busyInherit: false });
      }
    }

    /** 路径复制（点等宽路径小字）：clipboard API，失败回退 execCommand，再失败给手选提示。 */
    async function copyPath(path) {
      const text = String(path ?? "");
      if (text === "") return;
      const name = baseName(text) === "" ? text : baseName(text);
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          await navigator.clipboard.writeText(text);
        } else if (typeof document !== "undefined" && document.body && typeof document.execCommand === "function") {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        } else {
          throw new Error("no clipboard");
        }
        flashNote(t("row.copied", { name }));
      } catch (e) {
        flashNote(t("row.copyFailed"));
      }
    }

    /**
     * 把目录加进当前 DSH 工作区（会话级授予 + 写覆盖层登记）。
     * 插件只面向 DSH 工作区目录：没有工作区的会话不提供加目录入口。
     */
    async function addDir(pickedPath) {
      const value = (typeof pickedPath === "string" && pickedPath !== "" ? pickedPath : (store.addPath ?? "")).trim();
      if (value === "") {
        patch({ addError: t("err.empty-path") });
        return;
      }
      patch({ addBusy: true, addError: "" });
      try {
        const data = await postJson("/api/dsh-workspaces/add", { path: value });
        patch({ addOpen: false, addPath: "" });
        await load();
        flashNote(t("note.added", { name: baseName(data?.path ?? value) }));
      } catch (e) {
        patch({ addError: errText(e, "err.addFailed") });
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
        patch({ addOpen: true, addError: "", note: t("err.pickUnsupported") });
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
      const popRef = useRef(null);

      // 打开后把焦点放进弹层（键盘可 Tab 遍历行内按钮；ESC 收起）。
      useEffect(() => {
        if (!state.open) return;
        const node = popRef.current;
        if (node && typeof node.focus === "function") node.focus();
      }, [state.open]);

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
          onSetMode: (path, mode, source) => setMode(path, mode, source),
          onRemove: (path) => removeRoot(path),
          onCopy: (path) => copyPath(path),
          popRef,
          onToggleInherit: () => toggleInherit(),
          inheritBusy: state.busyInherit === true,
          onPick: () => pickAndAdd(),
          canPick: env.canPick === true,
          onClose: () => patch({ open: false, addOpen: false, addPath: "", addError: "", note: "" }),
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
        // 文案跟随宿主语言：注册进宿主 locale 命名空间后，设置里切语言即时生效。
        // 宿主没有 locale 服务（旧版本）时静默降级到内置字典 + <html lang>。
        const disposers = [];
        try {
          const locale = ctx?.locale;
          if (locale && typeof locale.register === "function" && typeof locale.bind === "function") {
            try {
              const off = locale.register("dsh-workspaces", { zh: DICT.zh, en: DICT.en });
              if (typeof off === "function") disposers.push(off);
            } catch (e) {
              // 已注册过（热更新/重复 apply）：直接绑定即可
            }
            translate = locale.bind("dsh-workspaces");
            if (typeof locale.subscribe === "function") {
              const unsubscribe = locale.subscribe(() => {
                try {
                  emit();
                } catch (err) {
                  /* ignore */
                }
              });
              if (typeof unsubscribe === "function") disposers.push(unsubscribe);
            }
          }
        } catch (e) {
          translate = null;
        }
        disposers.push(
          // 唯一挂点：右侧 utilities（「···」区）。actions 槽是标题紧邻区，挂那里会跟着标题宽度漂移。
          registerSlot(ctx, "conversation.session.header.utilities", "dsh-workspaces", Capsule, 40),
          // popover：宿主根层，位置由胶囊 rect 计算，避免 header 包含块裁切。
          registerSlot(ctx, "shell.overlay", "dsh-workspaces.pop", PopOverlay, 60),
        );
        return function () {
          for (let i = 0; i < disposers.length; i++) {
            try {
              disposers[i]();
            } catch (e) {
              /* 卸载期忽略 */
            }
          }
          translate = null;
        };
      },
      __testViews: {
        chipState,
        rootRows,
        displayPath,
        positionPop,
        t,
        DICT,
        serverError,
        ChipView,
        RootRowView,
        PopView,
        Capsule,
        PopOverlay,
        CSS,
        contrastPair,
        parseColor,
        relativeLuminance,
        accentPair,
        store,
        patch,
        load,
      },
    };
  },
});
