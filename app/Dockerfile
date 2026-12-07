# CAFECA 錢包服務容器映像（部署到 Caloud；計畫 D-1）
# 在 GitHub Actions 建置並推送到 ghcr.io/cafeca-io/cafeca-app，Caloud 的 compose 只引用映像（不使用 build）。
#   docker build --build-arg CAFECA_NETWORK=borgchain -t cafeca-app ./app
# 部署位址（deployments/<network>.json）在建置時寫進程式，所以網路以 build arg 指定。

ARG NODE_VERSION=24.22.1

FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY scripts/fetch-models.mjs scripts/fetch-models.mjs
# postinstall 會下載 MediaPipe 與 KYC 模型（public/mediapipe、models/kyc）
RUN npm ci
COPY . .
ARG CAFECA_NETWORK=borgchain
ENV CAFECA_NETWORK=${CAFECA_NETWORK}
RUN npm run build

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
# KYC 影音處理需要 ffmpeg
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=10002 \
    HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/content ./content
COPY --from=build --chown=node:node /app/models ./models
COPY --from=build --chown=node:node /app/deployments ./deployments
COPY --from=build --chown=node:node /app/scripts/probe.mjs ./scripts/probe.mjs
# data/ 放在 Caloud 的 named volume（store.json、事件索引、KYC 檔案）
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 10002
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||10002)+'/.well-known/cafeca-configuration').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
