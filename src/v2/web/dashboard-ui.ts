/**
 * Public facade and static asset loader for the Lut Gholein-native darius v2 web UI.
 * Serves self-hosted Cinzel `.woff2` fonts (30 KB total), stylesheet, and vanilla JS
 * cleanly with zero external CDN dependencies and zero build step.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { LUT_GHOLEIN_CLIENT_JS } from "./client.ts";
import { LUT_GHOLEIN_CSS } from "./styles.ts";

export { escapeHtml } from "./atoms.ts";
export { parseUiPrefsFromCookie, type UiDensity, type UiTheme } from "./shell.ts";
export {
  buildFleetFinderPayload,
  renderApprovePageHtml,
  renderDjinnsPageHtml,
  renderFleetDashboardHtml,
  renderMemoryPageHtml,
  renderMilestoneDetailHtml,
  renderModelsKeysPageHtml,
  renderWorkersPageHtml,
  renderWorkspaceHtml,
  type ApprovePageRenderOptions,
  type ApprovePrefillAction,
  type DjinnsPageRenderOptions,
  type DjinnThreadItem,
  type FleetDashboardRenderOptions,
  type MemoryPageRenderOptions,
  type MilestoneDetailRenderOptions,
  type MilestoneSpecDetail,
  type MilestoneWorklogDetail,
  type ModelOverridePrefill,
  type ModelsKeysPageRenderOptions,
  type PasskeyUiState,
  type WorkersPageRenderOptions,
  type WorkspacePageRenderOptions,
  type WorkspaceStatsRow,
  type WorkspaceTab,
} from "./views.ts";

export interface StaticUiAsset {
  readonly contentType: string;
  readonly cacheControl: string;
  readonly text?: string;
  readonly bytes?: Uint8Array;
}

const ASSETS_DIR = join(dirname(fileURLToPath(import.meta.url)), "assets");
const FONT_CACHE = new Map<string, Uint8Array>();

function readFontAsset(filename: string): Uint8Array | null {
  const cached = FONT_CACHE.get(filename);
  if (cached !== undefined) return cached;
  const fullPath = join(ASSETS_DIR, filename);
  if (!existsSync(fullPath)) return null;
  const bytes = new Uint8Array(readFileSync(fullPath));
  FONT_CACHE.set(filename, bytes);
  return bytes;
}

/** Resolve one self-hosted static UI asset served under `/v2/ui/assets/:name`. */
export function resolveUiAsset(name: string): StaticUiAsset | null {
  if (name === "app.css") {
    return {
      contentType: "text/css; charset=utf-8",
      cacheControl: "public, max-age=300",
      text: LUT_GHOLEIN_CSS,
    };
  }
  if (name === "app.js") {
    return {
      contentType: "text/javascript; charset=utf-8",
      cacheControl: "public, max-age=300",
      text: LUT_GHOLEIN_CLIENT_JS,
    };
  }
  if (name === "cinzel-500.woff2" || name === "cinzel-600.woff2") {
    const bytes = readFontAsset(name);
    if (bytes === null) return null;
    return {
      contentType: "font/woff2",
      cacheControl: "public, max-age=31536000, immutable",
      bytes,
    };
  }
  return null;
}
