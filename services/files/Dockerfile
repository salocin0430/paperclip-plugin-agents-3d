# Agents 3D documents service. Build context: this folder.
FROM node:22-alpine
WORKDIR /srv
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
# Only the service itself: test/ (stubbed Paperclip) never reaches the image.
COPY src ./src
ENV NODE_ENV=production LISTEN=0.0.0.0:5186
USER 1000:1000
CMD ["node", "src/main.mjs"]
