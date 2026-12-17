/**
 * Fail-closed cross-site request forgery (CSRF) guard for mutating Control Plane requests.
 * Checks Sec-Fetch-Site, Origin, Referer, and Content-Type on every non-safe HTTP method.
 */

export type CsrfAuthKind = "bearer" | "tailnet_device" | "cookie" | "none";

export interface CsrfCheckInput {
  readonly method: string;
  readonly host: string | null;
  readonly origin: string | null;
  readonly referer: string | null;
  readonly secFetchSite: string | null;
  readonly contentType: string | null;
  readonly authKind: CsrfAuthKind;
  readonly bodyLength?: number;
}

export type CsrfCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 403; readonly reason: string };

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

const ALLOWED_AMBIENT_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "application/json",
  "application/octet-stream",
]);

const FORBIDDEN_SIMPLE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "text/plain",
  "application/x-www-form-urlencoded",
  "multipart/form-data",
]);

function reject(reason: string): CsrfCheckResult {
  return { ok: false, status: 403, reason };
}

function normalizeHeader(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function parseMediaType(contentType: string | null): string | null {
  const normalized = normalizeHeader(contentType);
  if (normalized === null) return null;
  const semi = normalized.indexOf(";");
  const media = (semi === -1 ? normalized : normalized.slice(0, semi)).trim().toLowerCase();
  return media.length === 0 ? null : media;
}

function normalizeHostForProtocol(rawHost: string, protocol: string): string {
  const lower = rawHost.trim().toLowerCase();
  if (protocol === "https:" && lower.endsWith(":443")) {
    return lower.slice(0, -":443".length);
  }
  if (protocol === "http:" && lower.endsWith(":80")) {
    return lower.slice(0, -":80".length);
  }
  return lower;
}

interface ParsedHttpOrigin {
  readonly host: string;
  readonly protocol: string;
}

function parseHttpOrigin(rawUrl: string): ParsedHttpOrigin | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.host.length === 0) return null;
    return { host: parsed.host.toLowerCase(), protocol: parsed.protocol };
  } catch {
    return null;
  }
}

function verifyUrlHostMatch(
  headerName: "Origin" | "Referer",
  rawUrl: string,
  requestHost: string | null,
): CsrfCheckResult {
  const parsed = parseHttpOrigin(rawUrl);
  if (parsed === null) {
    return reject(`invalid ${headerName} header`);
  }
  if (requestHost === null) {
    return reject(`missing Host header for ${headerName} verification`);
  }
  const normalizedHost = normalizeHostForProtocol(requestHost, parsed.protocol);
  if (parsed.host !== normalizedHost) {
    return reject(`${headerName} host does not match request Host`);
  }
  return { ok: true };
}

/**
 * Evaluate a Control Plane request for cross-site request forgery risks.
 * Safe methods pass; mutating requests fail closed on cross-site signals,
 * mismatched Origin/Referer hosts, and browser-simple Content-Types on ambient auth.
 */
export function checkCrossSiteRequest(input: CsrfCheckInput): CsrfCheckResult {
  const method = input.method.trim().toUpperCase();
  if (SAFE_METHODS.has(method)) {
    return { ok: true };
  }

  const secFetchSiteRaw = normalizeHeader(input.secFetchSite);
  const secFetchSite = secFetchSiteRaw === null ? null : secFetchSiteRaw.toLowerCase();
  if (secFetchSite === "cross-site") {
    return reject("cross-site request rejected by Sec-Fetch-Site");
  }

  const host = normalizeHeader(input.host);
  const origin = normalizeHeader(input.origin);
  const referer = normalizeHeader(input.referer);

  if (origin !== null) {
    if (origin.toLowerCase() === "null") {
      return reject("null Origin header rejected");
    }
    const originCheck = verifyUrlHostMatch("Origin", origin, host);
    if (!originCheck.ok) return originCheck;
  } else if (referer !== null) {
    const refererCheck = verifyUrlHostMatch("Referer", referer, host);
    if (!refererCheck.ok) return refererCheck;
  }

  const isAmbientAuth = input.authKind === "tailnet_device" || input.authKind === "cookie";
  if (!isAmbientAuth) {
    return { ok: true };
  }

  const mediaType = parseMediaType(input.contentType);
  if (mediaType !== null && FORBIDDEN_SIMPLE_MEDIA_TYPES.has(mediaType)) {
    return reject(`forbidden Content-Type ${mediaType} for ambient-auth mutation`);
  }

  const isBrowserRequest = origin !== null || secFetchSite !== null;
  if (isBrowserRequest) {
    if (secFetchSite !== null && secFetchSite !== "same-origin") {
      return reject(`Sec-Fetch-Site ${secFetchSite} is not same-origin`);
    }
    if (mediaType === null || !ALLOWED_AMBIENT_MEDIA_TYPES.has(mediaType)) {
      return reject("browser mutating request requires application/json or application/octet-stream Content-Type");
    }
    return { ok: true };
  }

  if (mediaType !== null) {
    if (!ALLOWED_AMBIENT_MEDIA_TYPES.has(mediaType)) {
      return reject(`unsupported Content-Type ${mediaType} for ambient-auth mutation`);
    }
    return { ok: true };
  }

  if (referer === null && input.bodyLength === 0) {
    return { ok: true };
  }

  return reject("ambient-auth mutating request requires application/json or application/octet-stream Content-Type");
}
