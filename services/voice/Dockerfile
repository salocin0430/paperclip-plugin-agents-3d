# Agents 3D voice relay. Build context: this folder.
# The model runs through Claude Code (installed here, pinned). Credentials are NOT in the image: mount a
# Claude login folder at /home/voice/.claude, or pass ANTHROPIC_API_KEY at run time (see docs/SERVICES.md).
FROM node:22-slim
ARG CLAUDE_CODE_VERSION=2.1.319
RUN npm install -g --no-audit --no-fund "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && npm cache clean --force
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional --no-audit --no-fund && npm cache clean --force
COPY src ./src
ENV NODE_ENV=production LISTEN=0.0.0.0:5184 HOME=/home/voice
USER 1000:1000
CMD ["node", "src/main.mjs"]
