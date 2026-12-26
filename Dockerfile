# CloudScale - production image (Module 4: containerisation)
FROM node:20-alpine

ENV NODE_ENV=production
WORKDIR /app

# Install production dependencies first (better layer caching)
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

# Copy application source
COPY server.js ./
COPY src ./src
COPY public ./public

# Run as a non-root user (security best practice)
USER node

# Cloud platforms inject PORT at runtime; 3000 is the local default.
ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/health || exit 1

CMD ["node", "server.js"]
