FROM node:24-bookworm-slim AS builder
WORKDIR /build
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_DIVE_PREVIEW=0
COPY package*.json ./
COPY dashboard/package*.json dashboard/
RUN npm ci --ignore-scripts --omit=dev && npm ci --prefix dashboard --ignore-scripts
COPY . .
RUN npm run build:dashboard && node scripts/bundle.js /runtime

FROM node:24-bookworm-slim
WORKDIR /srv/dive
COPY --from=builder /runtime/ ./
RUN install -d -o node -g node -m 700 .dive
USER node
ENV DIVE_CONTAINER=1
CMD ["node", "mac.js", "--server"]
