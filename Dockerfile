# Velox Psych EHR (PEHR): API + web client + patient portal in one container
FROM node:22-alpine AS build
WORKDIR /app
COPY api/package.json api/package-lock.json api/
RUN cd api && npm ci
COPY api api
COPY shared shared
COPY web web
RUN cd api && npm run build && npm prune --omit=dev

FROM node:22-alpine
# Commit the image was built from; /healthz reports it so deploys can be verified
ARG GIT_SHA=dev
ENV NODE_ENV=production PORT=8080 APP_VERSION=$GIT_SHA
WORKDIR /app
RUN addgroup -S app && adduser -S app -G app
COPY --from=build /app/api/package.json api/package.json
COPY --from=build /app/api/node_modules api/node_modules
COPY --from=build /app/api/dist api/dist
COPY --from=build /app/api/migrations api/migrations
COPY --from=build /app/shared shared
COPY --from=build /app/web web
USER app
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "api/dist/api/src/server.js"]
