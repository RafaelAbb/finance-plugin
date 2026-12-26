# Build in the full image, run in the slim one (same Debian release). SQLite is Node's own (node:sqlite).
FROM node:22-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
# FINANCE_HOST=all: a container is reached from outside itself. Which addresses reach the container is set
# where it is run (docker-compose.yml publishes it to this machine only).
ENV NODE_ENV=production DATA_DIR=/data NODE_NO_WARNINGS=1 FINANCE_HOST=all
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY assets ./assets
# /data is the volume. Some hosts mount volumes owned by root while the image runs as the node
# user; there, run the container as root or give the folder to that user.
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
