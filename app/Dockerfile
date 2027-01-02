# Info: (20261220 - Luphia) CAFECA 錢包服務。Caloud 專案從 app/ 建置，舊版 App 也能使用 GitHub Actions 發布的映像。
# Info: (20261207 - Luphia)   docker build --build-arg CAFECA_NETWORK=borgchain -t cafeca-app ./app
# Info: (20261207 - Luphia) 網路（deployments/networks.json）以 build arg 指定並在建置時寫進程式；
# Info: (20261220 - Luphia) 合約地址由後台儲存在 /app/data，未設定時沿用 CAFECA_DEPLOYMENT。

ARG NODE_VERSION=24.22.1

# Info: (20261220 - Luphia) Bookworm 內建 node-gyp 所需的 Python、make 和 g++，避免 Caloud 建置時升級 libc6 需要硬連結。
FROM node:${NODE_VERSION}-bookworm AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 ONNXRUNTIME_NODE_INSTALL=skip
COPY package.json package-lock.json ./
COPY scripts/fetch-models.mjs scripts/fetch-models.mjs
# Info: (20261220 - Luphia) CPU 版 ONNX 已隨套件提供。pkcs11js 是 optionalDependency，編譯失敗時 npm 仍可能回報成功。
# Info: (20261230 - Luphia) 若新相依套件的安裝腳本未經審查，建置時就停止。
RUN npm ci --strict-allow-scripts --no-audit --no-fund && node -e "require('pkcs11js')"
COPY . .
ARG CAFECA_NETWORK=borgchain
ENV CAFECA_NETWORK=${CAFECA_NETWORK}
RUN CAFECA_STANDALONE=1 npm run build && test -s .next/standalone/server.js \
  && test -s .next/standalone/scripts/pilot-supply.cjs \
  && test -s .next/standalone/scripts/deploy-worker.cjs \
  && test -s .next/standalone/scripts/deployment-wallet.cjs \
  && test -s .next/standalone/scripts/web-deployment.cjs \
  && test -s .next/standalone/scripts/activation-evidence.cjs

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
# Info: (20261207 - Luphia) KYC 影音處理需要 ffmpeg
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=10002 \
    HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/.next/standalone ./
# Info: (20261220 - Luphia) HSM 介面在執行時動態載入，Next.js 的檔案追蹤可能略過原生模組。
COPY --from=build /app/node_modules/pkcs11js ./node_modules/pkcs11js
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/content ./content
COPY --from=build --chown=node:node /app/models ./models
COPY --from=build --chown=node:node /app/scripts/probe.mjs ./scripts/probe.mjs
COPY --from=build --chown=node:node /app/scripts/serve.mjs /app/scripts/asset-handoff.mjs ./scripts/
# Info: (20270102 - Luphia) 只列映像原有的公開 JS 和 CSS。舊版補檔留在容器自身，排除在本版清單外。
RUN node scripts/asset-handoff.mjs --catalog \
  && chown node:node .next .next/static/chunks models
# Info: (20261221 - Luphia) 節點啟動程式在 Next.js 之外執行，需一併複製 DAG-CBOR 解碼器的依賴。
COPY --from=build /app/node_modules/@ipld/dag-cbor ./node_modules/@ipld/dag-cbor
COPY --from=build /app/node_modules/cborg ./node_modules/cborg
COPY --from=build /app/node_modules/multiformats ./node_modules/multiformats
COPY --from=build --chown=node:node /app/scripts/borg-peer.mjs /app/scripts/borg-bootstrap.mjs /app/scripts/borg-prefetch.mjs ./scripts/
COPY --from=build --chown=node:node /app/scripts/borg-repair.mjs /app/scripts/borg-watch.mjs ./scripts/
COPY --from=build --chown=node:node /app/scripts/borg/genesis.json ./scripts/borg/genesis.json
# Info: (20261207 - Luphia) data/ 放在 Caloud 的 named volume（store.json、事件索引、KYC 檔案）
RUN mkdir -p /app/data /app/deployments /app/borg-bootstrap /app/borg-history-init /app/borg-evidence \
  && install -d -m 0700 -o node -g node /app/deployment-inbox /app/deployment-outbox /app/funding-ledger \
  && printf 'CAFECA public deliveries\n' > /app/deployment-inbox/.scope \
  && printf 'CAFECA admin proofs\n' > /app/deployment-outbox/.scope \
  && printf 'CAFECA reward receipts\n' > /app/funding-ledger/.scope \
  && printf 'CAFECA dedicated reader\n' > /app/borg-evidence/.scope \
  && chown node:node /app/data /app/deployments /app/borg-bootstrap /app/borg-history-init /app/borg-evidence
# Info: (20261230 - Luphia) 最後一層只寫入 Caloud 提供的公開版本，執行時不以環境變數覆蓋映像版本。
ARG CALOUD_COMMIT
RUN printf '%s' "${CALOUD_COMMIT:-}" > .cafeca-build-commit && chmod 0444 .cafeca-build-commit
USER node
RUN test -s public/mediapipe/face_landmarker.task \
  && node -e "import('./scripts/borg-watch.mjs')" \
  && node -e "require('pkcs11js'); require('onnxruntime-node'); require('sharp'); import('@huggingface/transformers')"
EXPOSE 10002
# Info: (20270102 - Luphia) 單一寫入者交接時盡快確認新站就緒。首度成功後仍每 30 秒檢查一次。
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=1s --retries=3 \
  CMD node -e "const fs=require('node:fs'); fs.accessSync('data',fs.constants.R_OK|fs.constants.W_OK); fetch('http://127.0.0.1:'+(process.env.PORT||10002)+'/.well-known/cafeca-configuration').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "scripts/serve.mjs"]
