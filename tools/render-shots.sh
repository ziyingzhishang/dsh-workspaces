#!/usr/bin/env bash
# 用本机 Chrome 无头模式把 tools/render-shots.mjs 生成的静态页截成 PNG（2x，适配 Retina）。
# 先 `node tools/render-shots.mjs` 生成 HTML，再跑本脚本。
set -euo pipefail

cd "$(dirname "$0")/.."

# 沙箱内 GChrome 会崩（crashpad 写不进 ~/Library），用 Playwright 的 headless shell 更稳：
#   npx playwright install chromium-headless-shell
CHROME="${CHROME:-$HOME/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell}"
[[ -x "$CHROME" ]] || CHROME="$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-mac-arm64/chrome-headless-shell 2>/dev/null | head -1)"
if [[ -z "${CHROME:-}" || ! -x "$CHROME" ]]; then
  echo "找不到 Chrome/headless shell（用 CHROME=/path/to/chrome 指定）" >&2
  exit 1
fi
USER_DATA_DIR="$(mktemp -d)"

shot() { # $1=html  $2=png  $3=宽  $4=高
  "$CHROME" --disable-gpu --hide-scrollbars --no-sandbox --user-data-dir="$USER_DATA_DIR" \
    --force-device-scale-factor=2 --window-size="$3,$4" \
    --screenshot="docs/img/$2" "file://$PWD/docs/img/$1" >/dev/null 2>&1
  echo "docs/img/$2  $(sips -g pixelWidth -g pixelHeight "docs/img/$2" | awk '/pixel/{printf "%s ", $2}')"
}

shot drawer-zh.html       drawer-zh.png       424 520
shot drawer-en.html       drawer-en.png       424 520
shot capsule-states.html  capsule-states.png  424 272
