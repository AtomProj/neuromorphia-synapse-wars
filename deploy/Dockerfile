# ============================================================================
# NEUROMORPHIA · NEURONS — Production Docker Image for Russian VPS (motomov.ru)
# ============================================================================
FROM node:22-alpine

WORKDIR /app

# Install minimal runtime deps (express, pg, nodemailer — zero Google/Firebase bloat!)
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund

# Copy server, backend, sources & build script
COPY build.mjs server.js ./
COPY backend ./backend
COPY src ./src

# Build production static bundle (./public/index.html + ./public/vps-client.js)
RUN node build.mjs && mkdir -p /app/data && chown -R node:node /app

USER node

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}${BASE_PATH}/api/health" >/dev/null 2>&1 || exit 1

CMD ["node", "server.js"]
