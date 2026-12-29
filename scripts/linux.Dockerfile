FROM node:24-bookworm-slim
ARG RUST_VERSION=1.101.0
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get -o Acquire::Retries=4 update && apt-get -o Acquire::Retries=4 install -y --no-install-recommends \
    ca-certificates curl build-essential pkg-config libssl-dev libdbus-1-dev \
    libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev \
    git openssh-client file xdg-utils xvfb xauth xdotool dbus-x11 fonts-noto-cjk \
    gnome-keyring libsecret-tools imagemagick && rm -rf /var/lib/apt/lists/*
RUN mkdir /dh-cache && chown node:node /dh-cache
USER node
WORKDIR /home/node
ENV PATH=/home/node/.cargo/bin:$PATH
RUN set -eu; case "$(dpkg --print-architecture)" in amd64) arch=x86_64;; arm64) arch=aarch64;; *) exit 1;; esac; \
    dir=$(mktemp -d); url="https://static.rust-lang.org/rustup/archive/1.29.4/$arch-unknown-linux-gnu/rustup-init"; \
    curl --retry 4 -fsSL "$url" -o "$dir/rustup-init"; \
    hash=$(curl --retry 4 -fsSL "$url.sha256" | cut -d' ' -f1); \
    printf '%s  %s\n' "$hash" "$dir/rustup-init" | sha256sum -c -; chmod +x "$dir/rustup-init"; \
    "$dir/rustup-init" -y --no-modify-path --profile minimal --default-toolchain "$RUST_VERSION"; \
    rustc -V && cargo -V
ENV CARGO_HOME=/dh-cache/cargo CARGO_TARGET_DIR=/dh-cache/target CARGO_BUILD_JOBS=4 \
    CARGO_NET_RETRY=5 npm_config_cache=/dh-cache/npm
