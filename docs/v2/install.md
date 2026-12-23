# Install & Runtimes

Darius ships with zero runtime npm dependencies and runs TypeScript directly on Bun or Node.js.

## Runtime requirements

| Component | Requirement | Notes |
|---|---|---|
| CLI & MCP client | Bun 1.1+ or Node.js 22.6+ | Works on Linux and macOS |
| Control Plane | Bun 1.1+ and PostgreSQL 17 | Optional S3 bucket for Parquet event archival |
| Machine Worker | Bun 1.1+ and rootless Podman | Linux recommended for `--network=none` OCI sandboxes |

## Install the CLI

From a source checkout:

```bash
git clone https://github.com/AltanS/darius.git
cd darius
bun install
./bin/darius --version
```

Or use the installer script (downloads a release tarball and links `~/.local/bin/darius`):

```bash
bash scripts/install.sh
```

On NixOS or Nix with flakes enabled:

```bash
nix run github:AltanS/darius -- --version
```

Update an existing CLI installation with:

```bash
darius update
```

## Control Plane container image

The repository root `Dockerfile` builds the Control Plane server image (Bun runtime + `psql` for migrations). Run database migrations before starting a new release:

```bash
docker build -t darius-control-plane .
docker run --rm -e DATABASE_URL="$DATABASE_URL" darius-control-plane bun src/v2/migrate.ts
```

See [Self-Hosting Control Plane & Workers](self-hosting.md) for full production configuration.
