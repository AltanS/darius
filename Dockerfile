# darius v2 Control Plane production image.
# Zero external npm dependencies; runs Bun directly with psql for one-shot migrations.
FROM oven/bun:1-debian

RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client tini ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
COPY src ./src
COPY sql ./sql
COPY bin ./bin
COPY skills ./skills

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4747

USER bun
EXPOSE 4747

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["bun", "src/v2/main.ts"]
