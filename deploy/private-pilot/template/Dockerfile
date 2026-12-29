# Info: (20261229 - Luphia) 只讀取 assemble.mjs 建立的最小執行目錄。
FROM node:24.22.1-bookworm-slim
WORKDIR /srv
ENV NODE_ENV=production
COPY --chmod=0444 runtime.mjs LICENSE-jose.md ./
RUN install -d -m 0700 -o node -g node /srv/records && touch /srv/records/.scope && chown node:node /srv/records/.scope && chmod 0600 /srv/records/.scope
USER node
EXPOSE 10003
CMD ["node", "runtime.mjs"]
