# Build with Service as the context. No source tree, chat data or credentials in the image.
FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY deploy/package.json deploy/package-lock.json deploy/
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund && \
    npm --prefix deploy ci --ignore-scripts --omit=dev --no-audit --no-fund
COPY fields.mjs topics.mjs inputs.mjs safety.mjs firebase-target.mjs live.mjs remote.mjs edition.mjs ./
COPY feeds/ feeds/
COPY edge/event-match.mjs edge/
COPY safety/portable.mjs safety/setup.mjs safety/
COPY deploy/identity.mjs deploy/
ENV NEWSMAN_APPROVED_DIR=/approved
USER node
CMD ["node","remote.mjs"]
