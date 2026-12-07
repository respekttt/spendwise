# Образ застосунку (ADR 013, «Образ»): лише production-залежності, server/, packages/ і public/; процес не root.
# Версія Bun — та сама, що в package.json (`packageManager`).

FROM oven/bun:1.4.4 AS deps
WORKDIR /app
COPY package.json bun.lock ./
# Workspace-пакети (ADR 016): без їхніх package.json bun install не знайде workspace:*.
COPY packages/expense-list/package.json ./packages/expense-list/
RUN bun install --frozen-lockfile --production --ignore-scripts

FROM oven/bun:1.4.4
WORKDIR /app
LABEL org.opencontainers.image.source=https://github.com/respekttt/spendwise
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DB_PATH=/data/spendwise.db
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
# node_modules/@spendwise/* — лише посилання на packages/.
COPY packages ./packages
COPY public ./public
# Каталог БД належить користувачу процесу: інакше SQLite не створить файл без тому.
RUN mkdir /data && chown bun:bun /data
USER bun
EXPOSE 3000
# Наприкінці: зміна SHA не скидає кеш шарів вище.
ARG GIT_SHA
ENV GIT_SHA=$GIT_SHA
# Не `bun run start`: індекси й дані — окремі кроки агента (ADR 014).
CMD ["bun", "server/main.js"]
