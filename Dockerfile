FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
  && mkdir -p /app/.var \
  && chown node:node /app/.var
COPY src ./src
COPY public ./public
COPY twiggy_genie_v1/*.json ./twiggy_genie_v1/
ENV PORT=3000 HOST=0.0.0.0 TWIGGY_DB=/app/.var/twiggy.sqlite
USER node
EXPOSE 3000
CMD ["node", "src/server.mjs"]
