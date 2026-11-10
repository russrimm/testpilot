# MCP-only image: serves the live-data tools at /mcp (and /healthz). No chat API, UI or Copilot sign-in.
# Build:  docker build -t testpilot-mcp .
# Run:    docker run -p 3002:3002 -e MCP_API_KEY=<long random key> testpilot-mcp
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY server ./server
ENV HOST=0.0.0.0 PORT=3002 NODE_ENV=production
EXPOSE 3002
USER node
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3002/healthz || exit 1
CMD ["npx", "tsx", "server/mcp-http.ts"]
