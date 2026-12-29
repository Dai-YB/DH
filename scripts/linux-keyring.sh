#!/usr/bin/env bash
# Only the container builder has this disposable home. Never use the host login keyring.
set -euo pipefail
[[ -f /.dockerenv && -d /dh-cache && -n ${DBUS_SESSION_BUS_ADDRESS:-} ]]
export XDG_RUNTIME_DIR=$(mktemp -d) DH_TEST_KEYRING=isolated
export XDG_DATA_HOME="$XDG_RUNTIME_DIR/data" XDG_CONFIG_HOME="$XDG_RUNTIME_DIR/config"
mkdir -p "$XDG_DATA_HOME" "$XDG_CONFIG_HOME"
printf 'temporary-keyring' | gnome-keyring-daemon --unlock --components=secrets
cargo test --release --offline --locked --manifest-path src-tauri/Cargo.toml --lib tests::linux_secret_service_roundtrip -- --ignored --exact
