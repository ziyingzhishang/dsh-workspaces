<div align="center">

# dsh-workspaces

**English · [简体中文](README.zh-CN.md)**

**One session, many writable roots.**<br>
Multi-root workspaces for DeepSeek Harness: grant directories to the current session on demand, revoke them whenever you want, and manage them across sessions.

[![version](https://img.shields.io/badge/version-0.8.4-blue.svg)](CHANGELOG.md)
[![npm](https://img.shields.io/badge/npm-%40ziyingzhishang%2Fdsh--workspaces-cb3837.svg)](https://www.npmjs.com/package/@ziyingzhishang/dsh-workspaces)
[![tests](https://img.shields.io/badge/tests-132%20passing-brightgreen.svg)](tests)
[![platform](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows-6a737d.svg)](#known-limitations-honest-list)
[![license](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)

<img src="docs/img/drawer-en.png" width="360" alt="Workspace drawer: sections for needs attention / workspace folders / added in this session, each row switches write/read and shows the real path">

</div>

---

## Why this exists

DSH's sandbox grants writable roots **per session** (`ctx.sandboxPolicy.registerWritableRoot`). Real work, however, hops between a repo, a docs vault and an assets folder. Both naive fixes are bad: re-running `/add-dir` or `cd`-ing around is fragmented and easy to forget; opening the root to `~` or a whole disk throws isolation away.

The middle path — **declarative workspaces + on-demand per-session grants + visible and revocable** — is what this plugin does.

| Without the plugin | With dsh-workspaces |
|---|---|
| A session can only write its cwd; editing docs in another repo means a new session or repeated `/add-dir` | Click "write" next to any declared root in the drawer; writable immediately |
| Out-of-boundary writes are denied; you guess the boundary by hand | Out-of-boundary writes raise the host's **native approval card**; approving grants it and remembers it (no second prompt in this session) |
| Which roots are actually writable, and which one lost its grant, is pure memory | Capsule + drawer show `write / read / needs access / lost / read-only` per root; counts and rows always agree |
| Each session is configured separately; the same workspace must be set up again and again | **Workspace-level fan-out**: one action covers every live session of the same workspace |
| A new session created on the host's built-in workspace is invisible to the plugin | **Native registry ∪ YAML ∪ overlay**: host-native workspaces just work |

## Screenshots

<table>
<tr>
<td width="50%"><img src="docs/img/drawer-en.png" alt="English drawer"><br><sub><b>Drawer (English)</b>: copy follows the host language; sections, buttons and error codes are all localized</sub></td>
<td width="50%"><img src="docs/img/drawer-zh.png" alt="Chinese drawer"><br><sub><b>Drawer (简体中文)</b>: three sections · real path per row (middle-ellipsis, click to copy) · per-row write/read</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/img/capsule-states.png" alt="Capsule states"><br><sub><b>The capsule next to the title, four states</b>: writable (green) · mixed (blue, writable N + read-only M) · needs access (amber, click to re-grant) · no folders (grey dashed)</sub></td>
</tr>
</table>

> These are not hand-drawn mockups: `tools/render-shots.mjs` renders a static page with the **real** `client.js` components, the real CSS and the real data flow (`chipState` / `rootRows`), then screenshots it headlessly. Change the code, run `npm run shots`, and the images follow — they cannot drift.

## Features

- **Multi-root workspaces**: one session, N roots, each `rw` or `ro`, granted on demand.
- **Capsule + drawer** (in the session title bar): boundary state at a glance, two or three clicks to grant, revoke or add a directory.
- **Workspace-level fan-out**: grant, revoke and mode switches apply to **every live session** of the workspace at once; subagent inheritance is switchable.
- **Out-of-boundary approval goes through the native card**: outside write → native approval → approving grants the target directory (nearest existing ancestor if it doesn't exist) → hand back to the host to execute; system directories, `/` and the home directory are refused outright. Any plugin error calls `next()`, so the plugin is **never a bypass**.
- **The model knows the boundary**: `systemPrompt.context` injects the current writable-root list every turn, so the model doesn't have to probe by trial and error.
- **Host-native workspaces included**: the `default-workspace` the host creates for "new session" needs no hand-written YAML — it is used directly (`origin: native`).
- **Bilingual**: follows the host's `ctx.locale` and switches between Chinese and English live; host error codes (`not-absolute` / `outside-boundary` …) are mapped to human text on the client.
- **Auditable**: `ws_workspace(status)` reports roots, their origin, their grant state and anything lost, at any time.
- **Zero build**: both Host and Client are plain JS (no bundler, no TS step); edit and restart.

## Quick start

Prerequisites: a working local DSH (DeepSeek Harness) profile, Node ≥ 20 (developed on Node 24).

There are two ways in: the app's plugin page (no terminal), or the command line below it.

### In the app (no terminal)

The desktop app ships a plugin manager that installs the package and registers its profile entry for you (a bundle that declares `dsh.bundle.patch` needs no extra manifest edit).

1. Open **Plugins** in the sidebar.
2. Click **Add plugin** and paste `@ziyingzhishang/dsh-workspaces` into **Package name or address** — the same field also accepts a GitHub address (`https://github.com/ziyingzhishang/dsh-workspaces`) or a local directory path.
3. Leave **Install source** on its default unless the package is unreachable from it (the picker offers *default*, *npm official*, *China mirror*, and *custom URL*).
4. Click **Install**. When it reports *Installed; restart DSH to load it*, click **Enable now**, then restart DSH.

Upgrading later: uninstall on the Plugins page, then install the new version — community plugins are not auto-updated.

### From the command line

**1) Install the plugin into your local profile** (from npm):

```bash
cd ~/.dsh/profiles/desktop
pnpm add @ziyingzhishang/dsh-workspaces
```

**2) Add it to the bundle list** — edit the profile's `package.json`:

```json
"dsh": { "profile": { "bundles": [ "...", "@ziyingzhishang/dsh-workspaces" ] } }
```

**3) Install dependencies and restart DSH**:

```bash
pnpm install
```

After the restart a workspace capsule should appear on the right of the session title bar, and the `ws_workspace` tool should be available. Open the drawer to add a directory.

### From source (for development)

```bash
git clone https://github.com/ziyingzhishang/dsh-workspaces.git
cd ~/.dsh/profiles/desktop
pnpm add "link:/absolute/path/to/dsh-workspaces"
```

Then the same bundle-list edit and restart. In source mode `client.js` is served straight from your working copy, so an edit plus a restart is all it takes.

> The published tarball is kept to the plugin itself (`index.js`, `client.js`, `probe/index.js`, `lib/*.js`, `cordis.patch.yml`); tests, tooling and the `docs/` review notes stay in the repo. `prepublishOnly` runs `npm run check && npm test` before every publish.

**(Optional) P0 permission-boundary probe**, for checking the host seams:

```bash
export DSH_WORKSPACES_PROBE=1     # or create an empty file ~/.dsh/workspaces/probe.on
```

```js
ws_probe({ action: "inspect" })                        // does the host expose sandboxPolicy / tools / sessions
ws_probe({ action: "grant", path: "/abs/path" })       // grant to the current session only
ws_probe({ action: "revoke", path: "/abs/path" })      // revoke
```

With the gate closed it has zero side effects: no tool registered, nothing written.

## Usage

### UI

| Where | Action | Result |
|---|---|---|
| Capsule in the title bar | Click | Open/close the drawer |
| Drawer · root row | `Write` / `Read` | Switch `rw` / `ro` (revoking read withdraws the grant, the row stays) |
| Drawer · root row | Click the path | Copy the real absolute path |
| Drawer · Needs attention | `Grant again` / `Grant all again` | Fix `lost` (grants dying after a session restore) |
| Drawer · footer | `+ Add folder` | Validate existence → grant to this session → write the overlay (idempotent) |
| Drawer · footer | `Subagents inherit` switch | Whether new subagent sessions automatically get the same write boundary |
| Drawer · Added in this session | `Remove` | Deletes the registration only, never the directory |

### Model-side tools

```js
ws_workspace({ action: "status" })                      // workspace / roots / grant state / lost
ws_workspace({ action: "grant" })                       // grant every rw root of the workspace (= re-grant / fix lost)
ws_workspace({ action: "revoke", path: "/abs/root" })   // revoke a single root
```

`ws_status()` remains as a read-only alias for `action: "status"`.

### Registries

`~/.dsh/workspaces/workspaces.yaml` (a missing file is treated as empty; `id`/`name` written here win over the native ones):

```yaml
version: 1
workspaces:
  - id: proj-a
    name: Project A
    roots:
      - path: /Users/me/code/proj-a      # must be an absolute path
        mode: rw                          # rw | ro, defaults to rw
      - path: /Users/me/docs/proj-a
        mode: ro
```

Settings file `~/.dsh/workspaces/settings.yaml` (global `subagentInherit`, overridable per workspace):

```yaml
version: 1
subagentInherit: true
workspaces:
  - id: proj-a
    subagentInherit: false
```

The overlay `~/.dsh/workspaces/manual-roots.yaml` is maintained by the plugin ("Add folder" and mode switches write it atomically); hand-editing it is fine too.

> Validation discipline: `id` is required and unique, roots must be absolute, `mode` accepts only `rw|ro`. A bad root is dropped and recorded in `errors` — it **never** fails the whole table.

## How it works

```mermaid
flowchart TD
  A[Host WorkspaceRegistry<br/>native workspaces · sessionIds] --> D[Workspace universe<br/>merged by realpath main root]
  B[workspaces.yaml<br/>declared roots + rw/ro] --> D
  C[manual-roots.yaml<br/>session-added roots · mode overrides] --> D
  D --> E[Resolve per session<br/>id hit → realpath main root → directory-name match]
  E --> F[sandboxPolicy.registerWritableRoot<br/>grant per root · workspace-level fan-out]
  F --> G[Capsule / drawer · ws_workspace tool<br/>systemPrompt.context boundary list]
  H[tools/pre-execute<br/>out-of-boundary write] --> I[Native approval.request card]
  I -->|approve| F
  I -->|deny| J[deny · back to the host]
```

Four host seams, **zero lines of DSH source changed**:

1. `sandboxPolicy.registerWritableRoot` — the only grant/revoke channel (it returns a dispose; revoking calls it).
2. `tools/pre-execute` — intercepts out-of-boundary writes; any plugin error calls `next()`, so the host policy still denies as usual.
3. `approval.request` — reuses the native approval card; no custom modal.
4. `systemPrompt.context` (`order: 118`) — feeds the writable-root list to the model every turn.

On the client side, the capsule is mounted in the `conversation.session.header.actions` slot and the drawer on the `shell.overlay` root layer; the two talk through a module-level store.

## Permission model

A workspace's roots = declared roots ∪ overlay roots ∪ **the host's live boundary**, deduplicated by `path` and taking part in longest-prefix matching and auto-granting at the same priority.

| Root kind | `source` | `W`/`R` switch | Removable | Notes |
|---|---|---|---|---|
| Session boundary root (= session cwd) | `session` | ✗ | ✗ | Write access comes from the session cwd sandbox boundary; revoking it per root is a no-op → shown but not revocable |
| Declared root | `registry` | ✓ | ✗ | From `workspaces.yaml`; switching to read-only revokes, the row stays |
| Added root | `manual` | ✓ | ✓ | Produced by "Add folder" in the session, written to the overlay |
| Approval root | `approval` | ✓ (`W` idempotent / `R` = withdraw) | ✗ (withdrawing makes it disappear) | Granted to this session after approving the out-of-boundary card; not written to the overlay, no restart needed |

`W` = switch to `rw` and grant; `R` = switch to `ro` and revoke. **Membership is decided by the main root only**: a session's `header.cwd` must **exactly equal** the workspace main root (`roots[0]`) to be a member — prefix matching would suck in unrelated sessions whose cwd is a subdirectory, see [the authorization-model review](docs/授权模型检讨_20261211.md).

## Known limitations (honest list)

- **Windows**: according to the host implementation, `registerWritableRoot` only affects file tools; shell processes may be unconstrained. Cross-platform behavior is unmeasured.
- **The main root cannot be revoked**: see the table above; "extra" grants on the session cwd only affect the ledger.
- **Fan-out covers live sessions only**: grants vanish when a session ends; after resume they must be re-granted automatically or via "Grant all again".
- **Membership considers the main root only**: if two workspaces' main roots are parent/child of each other, a cwd will only ever match the exactly-equal one.
- **"Remove" does not touch the disk**: it deletes the registration, not the directory.
- **Withdrawing an approval root is process-local**: it removes this process's `sandboxPolicy` registration (which was never persisted anyway), so nothing to clean up after a restart.
- **The client UI has not had a full real-GUI regression**: `npm run test:client` is a structural smoke test with a fake React (slots/tokens/copy/positioning); a human pass over the real click-flow is still recommended.
- **The GUI install path is verified up to the pre-install check only**: the *Add plugin* dialog resolves `@ziyingzhishang/dsh-workspaces` from both registries and answers *already installed* on this machine; a fresh install on a clean profile has not been replayed. The command-line path is the one exercised end to end.

## Development

```bash
npm test            # node --test "tests/*.test.js" — 132 cases, zero external dependencies
npm run test:client # client-side smoke (fake React, 9 assertion groups)
npm run check       # node --check on each entry point, then the documentation gate
npm run shots       # regenerate README screenshots: real components → headless Chromium (2x)
```

Coverage: registry and overlay normalization/merging/atomic IO, path expansion and safety interception, grant-ledger diffing, the active block (roots/lost/longest prefix), the probe's four actions, **ten routes** (add / setmode / remove / revoke-grant end to end), the plugin registration surface, the out-of-boundary gate (target extraction / boundary decision / grantable directory / approve · deny · throw · missing service · system directory — seven branches), live boundaries (approval roots as rows and their withdrawal, unregistered sessions shown by session boundary), the error-code contract (every host `code` has zh/en copy, placeholders paired, key sets identical), and the type ladder (the drawer root must have a baseline; every text-bearing class resolves to a drawer-local font size; the hierarchy is monotonic).

```
index.js            Host assembly: auto-grant + ws_workspace tool + routes + agent/created session binding
client.js           Client half: capsule next to the title + workspace drawer (plain JS, no build)
probe/index.js      P0 probe: ws_probe (status / inspect / grant / revoke), assembled behind the gate
lib/manifest.js     registry parsing and validation   lib/roots.js     overlay atomic IO and merging
lib/native.js       native WorkspaceRegistry adapter  lib/active.js    active workspace + active block
lib/grants.js       per-session grant ledger          lib/scope.js     workspace fan-out / subagent-inherit gate
lib/safety.js       path safety and grantability      lib/routes.js    10 HTTP routes
lib/settings.js     settings file atomic write        lib/cold.js      cold-session resolution index
lib/probe.js        probe implementation              lib/gate.js      probe gate
tools/              README screenshot generation (real components + headless capture)
tests/              20 node:test files, 132 cases
docs/               DESIGN · P0-RESULTS · P1-CONTRACT · two rounds of UI review (2nd and 3rd) · authorization-model review · v0.8.4 real-machine verification (Chinese)
```

Docs: [design seams and decisions](docs/DESIGN.md) · [P0 measurement results](docs/P0-RESULTS.md) · [Host↔Client contract](docs/P1-CONTRACT.md) · [probe runbook](docs/P0-PROBE-RUNBOOK.md) · [UI review, 2nd round](docs/dsh-workspaces-UI检讨_第二轮_20261211.md) · [UI review, 3rd round: type ladder](docs/dsh-workspaces-UI检讨_第三轮_字号.md) · [authorization-model review](docs/授权模型检讨_20261211.md) · [v0.8.4 real-machine verification](docs/真机验证_v0.8.4_20261214.md) · [changelog](CHANGELOG.md) · [简体中文](README.zh-CN.md)

> `docs/` design and measurement notes are Chinese-only for now (they target implementors); the README and changelog are bilingual.

## License

[MIT](LICENSE) © 2026 Stone Ray
