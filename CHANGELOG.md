# Changelog

**English · [简体中文](CHANGELOG.zh-CN.md)**

Versioning follows `0.x` semantics: `0.8.x` is visible fixes and polish, `0.x.0` adds capability. Every entry states the **root cause**, not just what changed — this log doubles as a decision record.

## v0.8.4

**Packaging: the plugin is now installable from npm as `@ziyingzhishang/dsh-workspaces`.** It could not be published under its development name `@local/dsh-workspaces`: `@local` is a placeholder scope for local links, not an npm scope this account owns, so `npm publish` would be rejected. The name is now the published identity, which also makes `cordis.patch.yml` — the bundle patch that inserts the plugin row — name the same package users install.

- **Added**: `publishConfig.access = "public"` (scoped packages default to restricted), `engines.node >= 20` to match the documented prerequisite, and `prepublishOnly = npm run check && npm test` so a broken tree cannot reach the registry.
- **Changed**: README/CHANGELOG install instructions now lead with `pnpm add @ziyingzhishang/dsh-workspaces`; the previous "link a clone into the profile" flow survives as a *From source* section for development, since the GUI serves `client.js` straight from the working copy in that mode.
- **Unchanged**: the shipped tarball is the plugin itself only (`index.js`, `client.js`, `probe/index.js`, `lib/*.js`, `cordis.patch.yml`, plus the two CHANGELOG files). Tests, screenshot tooling and the `docs/` review notes stay in the repository — the docs are Chinese-only by decision, with the README and this log in English as the entry point.
- **Verified on a real machine**: installed from npm into `~/.dsh/profiles/desktop`, the plugin loads as running (enabled), the capsule shows "1 writable", the drawer opens with all three sections, and switching the host language 中文 ↔ English flips the drawer copy and the capsule's accessible label live, with no restart. What was *not* covered — the needs-access / no-folders states, and the missing description row on the plugin card (host-side registry-metadata cache, not a plugin issue) — is written down in [the verification note](docs/真机验证_v0.8.4_20261214.md) rather than glossed over.
- **Docs gate**: `npm run check` now runs `tools/check-docs.mjs` (also `npm run check:docs`), so a stale README cannot ride along with a release. It measures the suite instead of trusting the prose (badge, "N cases", the tree block), checks every relative link and image resolves, verifies the EN↔ZH pair links each other, rejects Chinese prose in the English files, requires every `docs/` note to be advertised, and holds `package.json` / the newest git tag / the top CHANGELOG entry to the same version. It immediately caught real drift: both READMEs still claimed *125 cases / 19 files* (the suite is 132 / 20), and neither linked the 2nd- and 3rd-round UI reviews. `--remote` additionally HEADs every linked path on `raw.githubusercontent.com`.

## v0.8.3

**Fix: in dark themes the "Add folder" button was a blank white pill.** The drawer's primary button paired `--dsw-alias-button-primary-fill` with `--dsw-alias-label-on-color`, assuming the classic "colored fill + white label" pairing. The host's dark themes invert that: the primary fill resolves to a **near-white** surface (`#f9fafb` in the bluish dark theme, `#fffbf3` in the warm one) while `label-on-color` stays `#ffffff` — white text on a white pill, i.e. the label was simply invisible. Confirmed against the real GUI: sampled pixels inside the pill are all near-white, with no glyph pixels at all.

The fix does **not** hard-code another color pair (any fixed pair breaks the next theme). `client.js` now ships a small runtime helper — `parseColor` / `contrastPair` / `accentPair` — that reads the *computed* value of `--dsw-alias-button-primary-fill`, actually measures the rendered background (a canvas probe, for themes that resolve tokens through `var()` chains and gradients), then picks white or near-black by WCAG contrast, and hoists the result onto the popover root as `--dsw-pri-bg` / `--dsw-pri-fg` / `--dsw-pri-hover`. The CSS now only talks to those three variables, so the button stays legible under any theme — including themes this plugin has never seen. If the token can't be resolved at all it falls back to the brand blue with white text, never to white-on-white.

- **Added**: `tests/theme.test.js` — the palette matrix (dark-inverted / light / brand-blue / unparseable) with the AA contrast floor, plus two structural guards: the primary button's CSS may only use `--dsw-pri-*` (never `label-on-color`), and `PopView`'s root must carry all three variables.
- **Fixed**: the screenshot pipeline was lying. `tools/render-shots.mjs` rendered with the plugin's own built-in fallbacks, so the theme-inverted case never appeared and the dark-mode regression was invisible in the README images. It now injects the **real host dark theme tokens** (sampled from the live GUI: surface `#2b2722`, primary fill `#fffbf3`, `label-on-color #ffffff`) and gives `accentPair` a fake `document` that returns those values, so the generated images exercise the same color path as the desktop app. The committed screenshots are regenerated from this.

## v0.8.2

- **Fix: the "subagents inherit" description was hard-clipped in the English drawer.** The inheritance block reused the section-title container `.dsw-sec-lab`, which is `white-space: nowrap` + `text-overflow: ellipsis` (designed for the single-line "section name + count" structure). The Chinese copy is short enough to fit; the English `New subagent sessions automatically get the same write boundary.` overflowed and was clipped, and because ellipsis doesn't render on child elements it broke mid-word. Now uses its own `.dsw-inherit-lab` (`flex:1; min-width:0`, wraps).
- **Fix: English copy read `1 folder(s) need re-granting`.** Added the singular key `pop.desc.attentionOne` (`1 folder needs re-granting`); `n > 1` still uses the plural key. The Chinese dictionary got the matching key, and `tests/i18n.test.js` still guards key-set parity.
- **Added**: `tools/render-shots.mjs` + `tools/render-shots.sh` — the README screenshot pipeline. It renders a static page with the **real** `client.js` components and real CSS (a fake React evaluates the real module and pulls `ChipView` / `PopView` from `__testViews` with the real `chipState` / `rootRows` data flow), then screenshots it with headless Chromium at 2x. Every pixel comes from shipped code — nothing is hand-drawn, so the images cannot drift from it.

## v0.8.1

**Fix: text in the drawer no longer scales with the host.** After v0.8.0 the bottom line "Subagents inherit workspace access" was visibly larger — and the root cause wasn't that line but **inheritance**: `.dsw-pop` never declared a `font-size`, so every node without an explicit size (that heading, the empty-state copy, the path line, the badges) inherited the host document default (14–16px), sitting next to 12.5px folder names like two systems stitched together. The fix **pins type to the drawer's own ladder**: `.dsw-pop` gets a 12px baseline fallback, a new `.dsw-sec-title` (12.5/500, same level as folder-row names), and everything else is re-laid out as a 0.5px-step ladder — heading 13 → row name 12.5 → buttons/empty state 12 → descriptions 11 → paths/sections 10.5 → badges 10 — which also unified the secondary text that used to mix 10.5/11/11.5 and deleted the dead styles left over from the v0.8.0 redraw (`.dsw-iconbtn` / `.dsw-lock` / `.dsw-ra-act` / `.dsw-btn--danger`). From here on "type may only come from the drawer's ladder, never from the host" is guarded by `tests/css.test.js` (the inheritance chain is written out as a table; miss one node and it fails). See `docs/dsh-workspaces-UI检讨_第三轮_字号.md`.

## v0.8.0

**The drawer becomes legible and language-aware**, three changes:

1. **Sections and paths visible** — the drawer has a fixed width and is split semantically into three sections (`Workspace folders` / `Added in this session` / `Needs attention`); each row's second line shows the real path in small mono type (middle-ellipsis, click to copy); the `W|R` toggle and "Remove / Grant again" stay with their own row and section instead of mixing.
2. **Copy follows the host language** — the client registers into the host's `ctx.locale` namespace (`dsh-workspaces`), so switching Chinese/English takes effect immediately in both preview and the desktop GUI; when the host has no locale service it silently falls back to the built-in zh/en dictionaries plus `<html lang>`.
3. **Error codes localized** — the host's `safety.js` / `routes.js` now return only machine codes (`not-absolute` / `outside-boundary` / `fs-unreadable` …) plus the raw OS detail; human copy moved to the client and is mapped per language, so `error` no longer contains hard-coded Chinese.

This also removes the v0.6.2 "temporarily add a directory" branch (pointless once native workspaces were merged in — an unregistered session now shows its real session boundary plus an add-folder affordance). See `docs/dsh-workspaces-UI检讨_第二轮_20261211.md`.

## v0.7.0

**Merging in the host's native workspaces** (fixing a defect found on a real machine): the plugin used to know only its own `workspaces.yaml`, so when "new session" landed on DSH's built-in `default-workspace` it was judged an "unregistered workspace" — the capsule degraded to `1 root · session boundary`, the drawer showed only the main root row, and there was no context to add folders, **even though it was a fully registered, genuinely writable workspace**.

Since v0.7 the workspace universe = **native `workspaceRegistry` ∪ YAML registry ∪ overlay**: two sources with the same main root (compared by physical realpath, which absorbs differences like `/tmp` → `/private/tmp`) merge into one workspace, `id`/`name`/`roots` following YAML (hand-written wins), `nativeId`/`sessionIds` taken from the native registry; native-only workspaces are merged in wholesale (`origin: native`). Resolution order: **session id hits `sessionIds` (host `attachSession`, most authoritative) → physical main root → id == directory name**. So `default-workspace` now shows its full root list, `W|R` can be toggled, "Add folder" is available, and the "subagents inherit" switch at the bottom is back.

When the host doesn't expose `workspaceRegistry`, it falls back to YAML-only (`native.available=false` plus a reason), behaving exactly like v0.6.

## v0.6.x

- **v0.6.3**: visual convergence — unified capsule colors, slimmer drawer, consistent `W|R` on root rows.
- **v0.6.2**: unregistered sessions could temporarily add a directory (`/add-temp`).
- **v0.6.1**: real boundaries — `roots` is no longer "registry ∪ overlay" but **∪ the host's live boundary**: approval roots and the session cwd both appear as rows, so the capsule's root count always equals the drawer's row count; approval roots can be withdrawn (`/revoke-grant`, no restart); unregistered sessions render by session boundary (dashed capsule) instead of falsely reporting "not opened".
- **v0.6.0**: out-of-boundary approval — listens on `tools/pre-execute`; an outside write raises the **native approval card** (no custom modal), approving grants the target directory (nearest existing ancestor when it doesn't exist), denying returns `deny`; `systemPrompt.context` injects the writable-root list every turn so the model knows its boundary. Any plugin error calls `next()` — never a bypass.

## v0.5.x

- **v0.5.2**: cold resolution index `lib/cold.js` — `sessionQuery → id/cwd`, lazy, 4s TTL, single-flight, so requests stop walking the session database.
- **v0.5.1**: routes resolve the session from `?session=` / `body.sessionId` instead of guessing "the first active one".
- **v0.5.0**: Host / Client split — the host exposes `/api/dsh-workspaces/*` and the `ws_workspace` tool; the client mounts on the `conversation.session.header.actions` slot and renders the capsule and drawer.

## v0.4.0

**Workspace-level fan-out**: one workspace = one sandbox-boundary group. Grant/revoke covers **every live session of the same workspace** (membership: `header.cwd` **exactly equals** the main root), returning `scope.sessions` and per-root `granted[{path,sessions}]`; partial failure doesn't abort. On `agent/created` the root session is auto-granted, and subagent sessions depend on the `subagentInherit` switch (global default `true`, overridable per workspace).

> Why membership doesn't use prefix matching: a retro proved it sucks in unrelated sessions whose cwd is a subdirectory of the root — see `docs/授权模型检讨_20261211.md`.

## v0.3.0

**Root entity model**: a workspace's roots = declared roots ∪ overlay roots, deduplicated by `path` and taking part at the same priority in longest-prefix matching and auto-granting; introduces `source` (`session` / `registry` / `manual` / `approval`), the `W`/`R` semantics, and "Remove deletes the registration, not the directory".

## v0.1.0 – v0.2.0

- **v0.2.0**: P0 permission-boundary probe (`ws_probe`: `status` / `inspect` / `grant` / `revoke`) behind two gates (`DSH_WORKSPACES_PROBE=1` or `~/.dsh/workspaces/probe.on`), with zero side effects while closed. Measurement results in `docs/P0-RESULTS.md`.
- **v0.1.0**: single-entry assembly — the main plugin assembles the probe module internally behind its gate, avoiding subpath-resolution risk from a second entry in the bundle patch.
