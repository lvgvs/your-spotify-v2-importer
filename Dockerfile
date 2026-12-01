FROM node:22-alpine
WORKDIR /app

COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm rebuild fs-ext && npm cache clean --force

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
CMD ["node", "--max-old-space-size=1536", "scripts/importer-app.mjs"]
