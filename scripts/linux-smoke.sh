#!/usr/bin/env bash
# Only run inside the isolated Linux test container, with D-Bus and Xvfb.
set -euo pipefail
export XDG_RUNTIME_DIR=$(mktemp -d) LIBGL_ALWAYS_SOFTWARE=1 GDK_BACKEND=x11
export XDG_DATA_HOME="$XDG_RUNTIME_DIR/data" XDG_CONFIG_HOME="$XDG_RUNTIME_DIR/config"
mkdir -p "$XDG_DATA_HOME" "$XDG_CONFIG_HOME"
if [[ -d /dh-cache/target/release/bundle/deb ]]; then
  deb=(/dh-cache/target/release/bundle/deb/*.deb)
  [[ ${#deb[@]} == 1 && -f ${deb[0]} ]]
  dpkg-deb --extract "${deb[0]}" "$XDG_RUNTIME_DIR/package"
  exe="$XDG_RUNTIME_DIR/package/usr/bin/dh"
else
  exe=/usr/bin/dh
fi
ldd "$exe" > "$XDG_RUNTIME_DIR/libraries"
if grep 'not found' "$XDG_RUNTIME_DIR/libraries"; then exit 1; fi
"$exe" &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
window=$(timeout 30s xdotool search --sync --all --limit 1 --onlyvisible --pid "$pid" --name '^DH$')
xdotool windowfocus --sync "$window"
sleep 3
kill -0 "$pid"
test -s "$XDG_DATA_HOME/dev.dh.workbench/dh.sqlite"
import -window "$window" "$XDG_RUNTIME_DIR/home.png"
xdotool key --clearmodifiers ctrl+comma
sleep 2
import -window "$window" "$XDG_RUNTIME_DIR/settings.png"
changed=$(compare -metric AE "$XDG_RUNTIME_DIR/home.png" "$XDG_RUNTIME_DIR/settings.png" null: 2>&1 || true)
printf 'DH on %s: changed pixels after opening settings: %s\n' "$(uname -m)" "$changed"
[[ $changed =~ ^[0-9]+$ && $changed -gt 10000 ]]
xdotool key Escape
kill -0 "$pid"
if [[ -d /out ]]; then
  cp "$XDG_RUNTIME_DIR"/{home,settings}.png /out/
  cp "${deb[0]}" /out/
  tar -czf "/out/DH-linux-$(uname -m).tar.gz" -C "$(dirname "$exe")" dh
fi
