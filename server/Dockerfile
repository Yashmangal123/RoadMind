# ---- Stage 1: build the React client (dev dependencies stay in this stage) ----
FROM node:22-alpine AS client
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci
COPY client ./
RUN npm run build

# ---- Stage 2: production server image ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=4000
COPY server/package*.json server/
RUN npm --prefix server ci --omit=dev && npm cache clean --force
COPY server server
COPY --from=client /app/client/dist client/dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:4000/api/health || exit 1
CMD ["node", "server/src/index.js"]
