FROM node:22-alpine
WORKDIR /app

COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --chown=node:node src ./src
COPY --chown=node:node web/app ./web/app
COPY --chown=node:node scripts/importer-app.mjs ./scripts/

RUN mkdir /data && chown node:node /data
USER node

ENV IMPORTER_DATA_DIR=/data \
    IMPORTER_BIND=0.0.0.0 \
    IMPORTER_PORT=8787 \
    NODE_ENV=production

EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=5s --retries=30 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.IMPORTER_PORT||8787)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "--max-old-space-size=1536", "scripts/importer-app.mjs"]
