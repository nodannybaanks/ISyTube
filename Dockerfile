FROM node:24-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg zip curl python3 ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# A versioned layer prevents Docker from silently retaining an old "latest".
ARG YTDLP_VERSION=2026.12.06
RUN curl -fsSL "https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/yt-dlp" -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp \
    && test "$(yt-dlp --version)" = "${YTDLP_VERSION}"

# Userspace Cloudflare WARP proxy (wgcf + wireproxy) to avoid datacenter IP 429/403 blocks.
ARG WGCF_VERSION=2.3.1
ARG WIREPROXY_VERSION=1.1.3
RUN ARCH="$(dpkg --print-architecture)" \
    && curl -fsSL "https://github.com/ViRb3/wgcf/releases/download/v${WGCF_VERSION}/wgcf_${WGCF_VERSION}_linux_${ARCH}" -o /usr/local/bin/wgcf \
    && chmod a+rx /usr/local/bin/wgcf \
    && curl -fsSL "https://github.com/windtf/wireproxy/releases/download/v${WIREPROXY_VERSION}/wireproxy_linux_${ARCH}.tar.gz" -o /tmp/wireproxy.tar.gz \
    && tar -xzf /tmp/wireproxy.tar.gz -C /usr/local/bin wireproxy \
    && rm -f /tmp/wireproxy.tar.gz \
    && chmod a+rx /usr/local/bin/wireproxy \
    && wireproxy -v

WORKDIR /app
COPY package.json server.mjs ./
COPY lib ./lib
COPY public ./public

RUN mkdir -p /app/.data/downloads && chown -R node:node /app
USER node

ENV HOST=0.0.0.0
ENV PORT=8742
ENV DOWNLOAD_TTL_MIN=30

EXPOSE 8742

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

CMD ["node", "server.mjs"]
