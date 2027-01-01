# NEXORA — production image (Linux VPS). Data, backups and the master key live in volumes, never in the image.
FROM node:22-bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/Ninjazum/NEXORA" org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=7777 \
    NEXORA_DATA_DIR=/data \
    NEXORA_BACKUP_DIR=/backups \
    NEXORA_MASTER_KEY_FILE=/keys/master.key

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY packages ./packages
COPY server ./server
COPY public ./public
COPY scripts ./scripts
COPY mt5 ./mt5
COPY plugins ./plugins

# run as the unprivileged "node" user; volumes must be writable by it (uid 1000)
RUN mkdir -p /data /backups /keys && chown -R node:node /data /backups /keys
USER node
VOLUME ["/data", "/backups", "/keys"]
EXPOSE 7777

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:7777/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# SIGTERM → graceful shutdown (finishes running jobs, checkpoints the database)
STOPSIGNAL SIGTERM
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
