ARG DISTRO=ubuntu:24.04
FROM ${DISTRO}
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get -o Acquire::Retries=4 update && apt-get -o Acquire::Retries=4 install -y --no-install-recommends \
    libwebkit2gtk-4.1-0 libdbus-1-3 xvfb xauth xdotool dbus-x11 fonts-noto-cjk imagemagick \
    && rm -rf /var/lib/apt/lists/*
RUN useradd -m dh-test
WORKDIR /home/dh-test
