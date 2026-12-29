#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
if [[ ${1:-} == --verify ]]; then
  distro=${2:-ubuntu:24.04}
  case "$distro" in ubuntu:24.04|debian:13-slim|debian:12-slim) ;; *) printf 'Unknown runtime: %s\n' "$distro" >&2; exit 1;; esac
  runtime=dh-runtime:${distro/:/-}
  deb=(DH-Linux/*.deb)
  [[ ${#deb[@]} == 1 && -f ${deb[0]} ]] || { printf 'Expected one DH-Linux/*.deb. Build first.\n' >&2; exit 1; }
  docker build -t "$runtime" --build-arg "DISTRO=$distro" - < scripts/linux-runtime.Dockerfile
  tar -cf - "${deb[0]}" scripts/linux-smoke.sh | docker run --rm -i --network none --shm-size 512m "$runtime" bash -ec '
    tar -xf -
    dpkg -i DH-Linux/*.deb
    . /etc/os-release; printf "%s\n" "$PRETTY_NAME"
    runuser -u dh-test -- dbus-run-session -- xvfb-run -a -s "-screen 0 1440x1000x24" bash scripts/linux-smoke.sh
  '
  exit
fi
image=dh-workbench-linux:bookworm
cache=dh-workbench-linux-$(docker info --format '{{.Architecture}}')
docker build -t "$image" - < scripts/linux.Dockerfile
# Pass only build inputs. The image and its package cache never contain user data or reference projects.
inputs=(index.html package.json package-lock.json tsconfig.json vite.config.ts public src scripts/linux-keyring.sh
  src-tauri/{build.rs,Cargo.toml,Cargo.lock,tauri.conf.json,tauri.linux.conf.json,icons,src})
container=(docker run --rm -i --mount "type=volume,src=$cache,dst=/dh-cache")
if [[ ${1:-} == --warm ]]; then
  tar -cf - "${inputs[@]}" | "${container[@]}" "$image" bash -ec '
    tar -xf -
    cargo test --release --locked --manifest-path src-tauri/Cargo.toml --lib
  '
  exit
fi
out=DH-Linux
mkdir -p "$out"
base=$(pwd); if command -v cygpath >/dev/null; then base=$(cygpath -m "$base"); fi
tar -cf - "${inputs[@]}" | "${container[@]}" "$image" bash -ec '
  tar -xf -
  npm ci --no-audit --no-fund --prefer-offline
  npm run linux -- --ci -- --locked
  cargo test --release --locked --manifest-path src-tauri/Cargo.toml --lib
  dbus-run-session -- bash -e scripts/linux-keyring.sh
  dpkg-deb -I "$CARGO_TARGET_DIR"/release/bundle/deb/*.deb
'
# Run WebKit and the packaged application without network or host credentials.
"${container[@]}" --network none --shm-size 512m --mount "type=bind,src=$base/$out,dst=/out" "$image" \
  dbus-run-session -- xvfb-run -a -s '-screen 0 1440x1000x24' bash -se < scripts/linux-smoke.sh
