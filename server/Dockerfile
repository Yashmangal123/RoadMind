FROM node:22-alpine
WORKDIR /app
COPY server/package*.json server/
RUN npm --prefix server ci --omit=dev
COPY server server
COPY client/package*.json client/
RUN npm --prefix client ci
COPY client client
RUN npm --prefix client run build
ENV NODE_ENV=production PORT=4000
EXPOSE 4000
CMD ["node", "server/src/index.js"]
