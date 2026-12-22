FROM node:22-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
COPY --from=builder /app/dist/node-server.mjs ./dist/node-server.mjs
COPY --from=builder /app/dist/public-assets ./dist/public-assets
COPY --from=builder /app/migrations ./migrations
RUN chown -R node:node /app
USER node
EXPOSE 8080
CMD ["node", "dist/node-server.mjs"]
