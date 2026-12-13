FROM node:24-alpine

WORKDIR /app

COPY package*.json ./

RUN npm ci --omit=dev

COPY tools/ ./tools/
COPY src/ ./src/

RUN mkdir -p out && \
    for f in src/*.md; do \
      [ -f "$f" ] || continue; \
      node tools/build.js "$f" "out/$(basename "$f" .md).html"; \
    done

ENV NODE_ENV=production
ENV PORT=3000
ENV APP_ENV=production

EXPOSE 3000

USER node

CMD ["node", "tools/server.js"]
