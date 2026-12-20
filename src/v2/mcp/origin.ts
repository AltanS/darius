/**
 * Control Plane origin normalization and strict origin-scoped console token
 * resolution shared by `darius v2 push-tracker` and `darius mcp`.
 *
 * Security invariants:
 * - Embedded URL credentials (`user:pass@host`) are refused.
 * - Non-loopback URLs must use `https://`.
 * - The stored console token (`v2-secrets.json`) is sent ONLY to the exact
 *   stored console origin (`v2-console.json`), never to an arbitrary `--url`
 *   or `DARIUS_V2_URL`.
 */

import { UsageError } from "../../core/model.ts";
import { loadConsoleConfig, readConsoleSecret } from "../console/config-store.ts";

export interface ResolvedControlPlaneConnection {
  readonly controlPlaneUrl: string | null;
  readonly bearerToken: string | null;
  readonly tokenSource: "env" | "console_secret" | "none";
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "127.0.0.1" || lower === "localhost" || lower === "::1" || lower === "[::1]";
}

/** Validate Control Plane URL, block credentials and non-loopback HTTP, and normalize to origin only. */
export function normalizeControlPlaneOrigin(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new UsageError(`invalid Control Plane URL: ${raw}`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new UsageError("Control Plane URL must not include embedded credentials");
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
    throw new UsageError("Control Plane URL must use https:// (http:// is allowed only for localhost / 127.0.0.1)");
  }
  return parsed.origin;
}

/** Best-effort origin normalization for stored config comparisons. */
export function tryNormalizeOrigin(raw: string | null): string | null {
  if (raw === null || raw.trim().length === 0) return null;
  try {
    return new URL(raw.trim()).origin;
  } catch {
    return null;
  }
}

function envNonEmpty(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}

/**
 * Resolve the Control Plane origin and bearer token from explicit URL flag,
 * `DARIUS_V2_URL`, and `v2-console.json`, enforcing strict origin isolation
 * for stored console secrets.
 */
export function resolveControlPlaneConnection(opts: {
  readonly urlOverride?: string | null;
}): ResolvedControlPlaneConnection {
  const consoleCfg = loadConsoleConfig();
  const consoleRemoteUrl = consoleCfg.mode === "remote" ? consoleCfg.db.remoteUrl : null;
  const override = opts.urlOverride?.trim();
  const rawUrl =
    (override !== undefined && override.length > 0 ? override : undefined) ??
    envNonEmpty("DARIUS_V2_URL") ??
    consoleRemoteUrl;

  if (rawUrl === null) {
    return { controlPlaneUrl: null, bearerToken: null, tokenSource: "none" };
  }

  const controlPlaneUrl = normalizeControlPlaneOrigin(rawUrl);
  const consoleOrigin = tryNormalizeOrigin(consoleRemoteUrl);
  const envToken = envNonEmpty("DARIUS_V2_TOKEN");
  if (envToken !== undefined) {
    return { controlPlaneUrl, bearerToken: envToken, tokenSource: "env" };
  }

  if (consoleCfg.auth.mode === "token" && consoleOrigin === controlPlaneUrl) {
    const stored = readConsoleSecret("control_plane_token");
    if (stored !== null && stored.length > 0) {
      return { controlPlaneUrl, bearerToken: stored, tokenSource: "console_secret" };
    }
  }

  return { controlPlaneUrl, bearerToken: null, tokenSource: "none" };
}
