# darius v2 Control Plane production image.
# Zero external npm dependencies; runs Bun directly with psql for one-shot migrations
# and a pinned SHA-256-verified DuckDB CLI for ZSTD Parquet event sink uploads.
FROM oven/bun:1-debian

ARG DUCKDB_VERSION=2.0.1
ARG DUCKDB_SHA256=b676268be4d39e4e41a904442c9796c9914e645cc085c7505f048f2c992b5eca

RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client tini ca-certificates curl \
  && curl -fsSL "https://github.com/duckdb/duckdb/releases/download/v${DUCKDB_VERSION}/duckdb-cli-linux-amd64.tar.gz" -o /tmp/duckdb.tar.gz \
  && echo "${DUCKDB_SHA256}  /tmp/duckdb.tar.gz" | sha256sum -c - \
  && tar -xzf /tmp/duckdb.tar.gz -C /usr/local/bin duckdb \
  && chmod 0755 /usr/local/bin/duckdb \
  && /usr/local/bin/duckdb --version \
  && rm -f /tmp/duckdb.tar.gz \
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
