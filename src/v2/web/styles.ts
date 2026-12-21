/**
 * Lut Gholein v2 Design System CSS.
 *
 * Diablo II, Act 2: Lut Gholein. Sandstone grain on dark sand, stone frames,
 * parchment ink, item colors for states, unique-item gold reserved for brand,
 * focus, and primary action buttons. Square corners everywhere. Cinzel for
 * display headings and wordmark only. Full calibrated Papyrus light theme.
 */

export const LUT_GHOLEIN_CSS = `
@font-face {
  font-family: "Cinzel";
  font-style: normal;
  font-weight: 500;
  font-display: swap;
  src: url("/v2/ui/assets/cinzel-500.woff2") format("woff2");
}
@font-face {
  font-family: "Cinzel";
  font-style: normal;
  font-weight: 600;
  font-display: swap;
  src: url("/v2/ui/assets/cinzel-600.woff2") format("woff2");
}

:root {
  --color-night: #15100b;
  --color-deep: #100c08;
  --color-surface: #1f1811;
  --color-raised: #2a2117;
  --color-sand: #4a3a27;
  --color-sand-hi: #7a6142;
  --color-parchment: #e2d3ae;
  --color-muted: #a38f6b;
  --color-faint: #9a8565;
  --color-gold: #c8a24e;
  --color-gold-hi: #e2bd66;
  --color-ok: #72b04a;
  --color-wait: #e6cf5c;
  --color-bad: #e8665a;
  --color-blood: #c2463a;
  --color-run: #8080ff;
  --color-idle: #958d7d;
  --color-late: #d98b3a;
  --color-ritual: #4cc0c8;
  --color-manual: #ec8fb4;
  --color-vigil: #c088e8;

  --line-soft: #2a2117;
  --hi-line: rgb(163 143 107 / 0.16);
  --hi-line-soft: rgb(163 143 107 / 0.12);
  --shadow: rgb(0 0 0 / 0.5);
  --scrim: rgb(8 6 4 / 0.68);
  --card-a: #221a12;
  --card-b: #1d160f;
  --select-ink: #fff5dc;
  --gold-bar: var(--color-gold);
  --track: var(--color-sand);
  --on-solid: #15100b;

  --gem-a: #e2d3ae;
  --gem-b: #c8a24e;
  --gem-c: #7a6142;
  --gem-d: #e2bd66;
  --gem-lit: #e2d3ae;

  --grain: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='320'%3E%3Cfilter id='a'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0.86  0 0 0 0 0.74  0 0 0 0 0.52  0 0 0 1.4 -0.35'/%3E%3C/filter%3E%3Cfilter id='b'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.003 0.05' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0.55  0 0 0 0 0.43  0 0 0 0 0.28  0 0 0 1.2 -0.45'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url%28%23a%29' opacity='0.06'/%3E%3Crect width='100%25' height='100%25' filter='url%28%23b%29' opacity='0.06'/%3E%3C/svg%3E");

  --font-display: "Cinzel", "Trajan Pro", "Palatino Linotype", Georgia, serif;
  --font-sans: system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif;
  --font-mono: ui-monospace, "JetBrains Mono", "Cascadia Mono", "Noto Sans Mono", Menlo, monospace;

  --sidebar-w: 248px;
  --topbar-h: 54px;
  --tabbar-h: 64px;
  --gap-sect: 36px;
  --pad-card: 16px 18px;
  --pad-row: 11px 14px;
  color-scheme: dark;
}

:root[data-theme="light"] {
  --color-night: #f0e6c9;
  --color-deep: #ebdfc0;
  --color-surface: #f9f3e0;
  --color-raised: #ebdfc0;
  --color-sand: #d3c39c;
  --color-sand-hi: #7a6142;
  --color-parchment: #2a1f14;
  --color-muted: #6f6045;
  --color-faint: #70614a;
  --color-gold: #795f25;
  --color-gold-hi: #5c4712;
  --color-ok: #466c2d;
  --color-wait: #716111;
  --color-bad: #bd281a;
  --color-blood: #b03528;
  --color-run: #4343ff;
  --color-idle: #696255;
  --color-late: #8f561c;
  --color-ritual: #236d72;
  --color-manual: #bb205d;
  --color-vigil: #8f2cd6;

  --line-soft: #e3d6b3;
  --hi-line: rgb(255 255 255 / 0.65);
  --hi-line-soft: rgb(255 255 255 / 0.45);
  --shadow: rgb(60 40 10 / 0.18);
  --scrim: rgb(40 30 15 / 0.44);
  --card-a: #fbf6e6;
  --card-b: #f6efd9;
  --select-ink: #2a1f14;
  --gold-bar: #886b2a;
  --track: #d8c9a0;
  --on-solid: #fbf5e4;

  --gem-a: #5b4526;
  --gem-b: #a4802b;
  --gem-c: #7a6142;
  --gem-d: #c8a24e;
  --gem-lit: #3a2a12;
  --grain: none;
  color-scheme: light;
}

@media (prefers-color-scheme: light) {
  :root[data-theme="system"] {
    --color-night: #f0e6c9;
    --color-deep: #ebdfc0;
    --color-surface: #f9f3e0;
    --color-raised: #ebdfc0;
    --color-sand: #d3c39c;
    --color-sand-hi: #7a6142;
    --color-parchment: #2a1f14;
    --color-muted: #6f6045;
    --color-faint: #70614a;
    --color-gold: #795f25;
    --color-gold-hi: #5c4712;
    --color-ok: #466c2d;
    --color-wait: #716111;
    --color-bad: #bd281a;
    --color-blood: #b03528;
    --color-run: #4343ff;
    --color-idle: #696255;
    --color-late: #8f561c;
    --color-ritual: #236d72;
    --color-manual: #bb205d;
    --color-vigil: #8f2cd6;
    --line-soft: #e3d6b3;
    --hi-line: rgb(255 255 255 / 0.65);
    --hi-line-soft: rgb(255 255 255 / 0.45);
    --shadow: rgb(60 40 10 / 0.18);
    --scrim: rgb(40 30 15 / 0.44);
    --card-a: #fbf6e6;
    --card-b: #f6efd9;
    --select-ink: #2a1f14;
    --gold-bar: #886b2a;
    --track: #d8c9a0;
    --on-solid: #fbf5e4;
    --gem-a: #5b4526;
    --gem-b: #a4802b;
    --gem-c: #7a6142;
    --gem-d: #c8a24e;
    --gem-lit: #3a2a12;
    --grain: none;
    color-scheme: light;
  }
}

:root[data-density="compact"] {
  --gap-sect: 24px;
  --pad-card: 11px 14px;
  --pad-row: 7px 12px;
}

*, ::before, ::after {
  box-sizing: border-box;
  border-radius: 0;
}

html {
  background-color: var(--color-night);
}
@media (min-width: 1024px) {
  html { scrollbar-gutter: stable; }
}

body {
  margin: 0;
  min-height: 100dvh;
  color: var(--color-parchment);
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.5;
  background: var(--grain), radial-gradient(1400px 900px at 0 0, var(--color-raised) 0%, transparent 70%), var(--color-night);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

a { color: var(--color-gold); text-decoration: none; }
a:hover { text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 3px; }
:focus-visible { outline: 2px solid var(--color-gold); outline-offset: 2px; }
::selection { background: color-mix(in srgb, var(--color-gold) 35%, transparent); color: var(--select-ink); }
code, pre, kbd { font-family: var(--font-mono); }

input, select, textarea {
  font: inherit;
  font-size: 14px;
  background: var(--color-night);
  color: var(--color-parchment);
  border: 1px solid var(--color-sand);
  padding: 7px 10px;
}
input:focus, select:focus, textarea:focus {
  border-color: var(--color-gold);
  outline: none;
}

/* Tone classes */
.tone-ok { --tone: var(--color-ok); }
.tone-wait { --tone: var(--color-wait); }
.tone-bad { --tone: var(--color-bad); }
.tone-run { --tone: var(--color-run); }
.tone-late { --tone: var(--color-late); }
.tone-idle { --tone: var(--color-idle); }
.tone-gold { --tone: var(--color-gold); }
.tone-ritual { --tone: var(--color-ritual); }
.tone-vigil { --tone: var(--color-vigil); }
.tone-manual { --tone: var(--color-manual); }

/* Gem SVG facets */
.gem-edge { fill: var(--color-deep); }
.gem-a { fill: var(--gem-a); }
.gem-b { fill: var(--gem-b); }
.gem-c { fill: var(--gem-c); }
.gem-d { fill: var(--gem-d); stroke: var(--gem-lit); stroke-width: 0.75; }

/* Frame: 1-column mobile, 248px fixed sidebar + main desktop */
.app {
  display: flex;
  flex-direction: column;
  min-height: 100dvh;
}
@media (min-width: 1024px) {
  .app {
    display: grid;
    grid-template-columns: var(--sidebar-w) minmax(0, 1fr);
    align-items: start;
  }
}

/* Mobile top bar (single crisp bar, hidden on desktop) */
.mbar {
  position: sticky;
  top: 0;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: calc(var(--topbar-h) + env(safe-area-inset-top));
  padding: calc(env(safe-area-inset-top) + 6px) 10px 6px 12px;
  background: var(--color-deep);
  border-bottom: 1px solid var(--color-sand);
}
.mbar-brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--color-parchment);
  font: 600 15px/1 var(--font-display);
  letter-spacing: 0.16em;
  text-transform: uppercase;
}
.mbar-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.mbar-gem {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.mbar-scope {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 1px;
  min-width: 0;
  flex: 1;
  padding: 2px 4px;
  background: transparent;
  border: 0;
  color: var(--color-parchment);
  cursor: pointer;
  text-align: left;
}
.mbar-cap {
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--color-muted);
  line-height: 1.1;
}
.mbar-now {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.2;
}
.mbar-now .ws-badge { width: 18px; height: 18px; font-size: 10px; }
.mbar-now-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mbar-actions { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
.mbar-menu-btn { position: relative; }
.mbar-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 8px;
  height: 8px;
  border: 1.5px solid var(--color-deep);
  background: var(--color-bad);
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 40px;
  height: 40px;
  padding: 0 8px;
  background: var(--color-surface);
  color: var(--color-parchment);
  border: 1px solid var(--color-sand);
  cursor: pointer;
  font-size: 13px;
}
.icon-btn:hover { border-color: var(--color-sand-hi); background: var(--color-raised); }
.mbar-approve {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 40px;
  padding: 0 10px;
  background: var(--color-surface);
  color: var(--color-parchment);
  border: 1px solid var(--color-sand);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-decoration: none;
  white-space: nowrap;
}
.mbar-approve:hover { border-color: var(--color-sand-hi); background: var(--color-raised); text-decoration: none; }
.mbar-approve.on {
  border-color: var(--color-gold);
  color: var(--color-gold-hi);
}
.mbar-approve.has-pending {
  border-color: var(--color-wait);
  background: color-mix(in srgb, var(--color-wait) 16%, var(--color-surface));
  color: var(--color-wait);
}
.mbar-approve-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  background: var(--color-wait);
  color: var(--on-solid);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
}
@media (max-width: 370px) {
  .mbar-approve-label { display: none; }
}
.rail-item.has-pending {
  border-left: 2px solid var(--color-wait);
  background: color-mix(in srgb, var(--color-wait) 8%, transparent);
}
.approve-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 16px;
  padding: 10px 14px;
  border: 1px solid var(--color-wait);
  background: color-mix(in srgb, var(--color-wait) 11%, var(--color-surface));
  box-shadow: inset 3px 0 0 var(--color-wait);
}
.approve-bar-text {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--color-parchment);
  font-size: 13px;
}
.approve-bar-text .ico { color: var(--color-wait); }
@media (min-width: 1024px) { .mbar { display: none; } }

/* Mobile bottom footer tab bar (Lut Gholein 5-tab bar, hidden on desktop) */
.tabbar {
  position: fixed;
  inset: auto 0 0;
  z-index: 35;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  padding-bottom: env(safe-area-inset-bottom);
  border-top: 1px solid var(--color-sand);
  background: var(--color-deep);
  box-shadow: 0 -4px 16px var(--shadow);
}
.tab {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: var(--tabbar-h);
  min-height: 44px;
  margin-top: -1px;
  padding: 0 2px;
  border-top: 2px solid transparent;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.02em;
  color: var(--color-muted);
  text-decoration: none;
}
.tab:hover { text-decoration: none; color: var(--color-parchment); }
.tab.on {
  border-top-color: var(--gold-bar, var(--color-gold));
  color: var(--color-gold-hi);
  font-weight: 600;
}
.tab-ico-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 0;
}
.tab-ico-wrap .sm-badge {
  position: absolute;
  top: -7px;
  left: 12px;
  padding: 0 4px;
  gap: 2px;
  font-size: 10px;
  line-height: 1.35;
  white-space: nowrap;
  background: var(--color-deep);
}
.tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
@media (max-width: 380px) {
  .tab { font-size: 10.5px; letter-spacing: 0; }
}

/* Sidebar (Places, simplified flat Lut Gholein rail) */
.rail {
  display: none;
  flex-direction: column;
  background: var(--color-deep);
  border-right: 1px solid var(--color-sand);
}
.rail.open {
  display: flex;
  position: fixed;
  inset: 0 auto 0 0;
  width: min(290px, 86vw);
  z-index: 50;
  box-shadow: 6px 0 28px var(--shadow);
  overflow-y: auto;
}
.rail-scrim {
  display: none;
  position: fixed;
  inset: 0;
  z-index: 45;
  background: var(--scrim);
  border: 0;
}
.rail-scrim.open { display: block; }
@media (min-width: 1024px) {
  .rail {
    display: flex;
    position: sticky;
    top: 0;
    height: 100dvh;
    overflow-y: auto;
  }
  .rail-scrim { display: none !important; }
}

.rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 16px 14px 12px;
  border-bottom: 1px solid var(--line-soft);
}
.brand-link {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--color-parchment);
  text-decoration: none;
}
.brand-link:hover { text-decoration: none; color: var(--color-gold-hi); }
.brand-name {
  font: 600 17px/1 var(--font-display);
  letter-spacing: 0.2em;
  text-transform: uppercase;
}
.rail-tools { display: inline-flex; align-items: center; gap: 4px; }
.tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  background: transparent;
  color: var(--color-muted);
  border: 1px solid transparent;
  cursor: pointer;
}
.tool-btn:hover { color: var(--color-parchment); border-color: var(--color-sand); background: var(--color-surface); }

.finder-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 12px 12px 6px;
  padding: 8px 10px;
  background: var(--color-surface);
  color: var(--color-muted);
  border: 1px solid var(--color-sand);
  cursor: pointer;
  font-size: 13px;
  text-align: left;
}
.finder-trigger:hover { border-color: var(--color-gold); color: var(--color-parchment); }
.finder-trigger-l { display: inline-flex; align-items: center; gap: 8px; }
.kbd {
  font-size: 11px;
  padding: 1px 5px;
  background: var(--color-night);
  border: 1px solid var(--color-sand);
  color: var(--color-muted);
}

.rail-sect {
  padding: 12px 14px 4px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--color-faint);
}
.rail-nav { display: flex; flex-direction: column; padding: 0 8px; gap: 2px; }
.rail-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  color: var(--color-parchment);
  font-size: 14px;
  border-left: 2px solid transparent;
  text-decoration: none;
}
.rail-item:hover {
  background: var(--color-surface);
  text-decoration: none;
  color: var(--color-gold-hi);
}
.rail-item.on {
  background: var(--color-surface);
  border-left-color: var(--color-gold);
  color: var(--color-gold-hi);
  font-weight: 600;
}
.rail-item-l { display: inline-flex; align-items: center; gap: 9px; min-width: 0; }
.rail-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rail-ico { color: var(--color-muted); flex-shrink: 0; }
.rail-item.on .rail-ico { color: var(--color-gold); }

.rail-foot {
  margin-top: auto;
  padding: 12px 14px;
  border-top: 1px solid var(--line-soft);
  font-size: 12px;
  color: var(--color-muted);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sse-line { display: inline-flex; align-items: center; gap: 7px; }
.sse-dot { width: 7px; height: 7px; background: var(--color-ok); display: inline-block; }
.sse-dot.off { background: var(--color-wait); }
.rail-ver { font-family: var(--font-mono); font-size: 11px; color: var(--color-faint); display: flex; justify-content: space-between; }

/* Main column */
.wa {
  width: 100%;
  max-width: 1440px;
  margin-inline: auto;
  padding: 0 24px 64px;
}
@media (max-width: 1023px) {
  .wa { padding: 0 16px calc(var(--tabbar-h) + env(safe-area-inset-bottom) + 28px); }
}
@media (max-width: 640px) {
  .wa { padding: 0 10px calc(var(--tabbar-h) + env(safe-area-inset-bottom) + 24px); }
}

/* Live update banner (SSE) */
.live-bar {
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
  padding: 10px 14px;
  background: color-mix(in srgb, var(--color-gold) 12%, var(--color-surface));
  border: 1px solid var(--color-gold);
  font-size: 13px;
}
.live-bar.show { display: flex; }

/* Page Head & Calm Editorial Headline */
.page-head {
  padding: 36px 0 24px;
}
@media (max-width: 640px) { .page-head { padding: 16px 0 14px; } }
.page-head-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
}
.page-title-wrap { display: flex; align-items: flex-start; gap: 12px; flex-wrap: nowrap; }
.page-title {
  margin: 0;
  font: 600 30px/1.15 var(--font-display);
  letter-spacing: 0.02em;
  color: var(--color-parchment);
  min-width: 0;
}
@media (max-width: 640px) { .page-title { font-size: 23px; } }
.page-title-ico { color: var(--color-gold); flex-shrink: 0; margin-top: 4px; }
.page-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 16px;
  margin-top: 8px;
  font-size: 13px;
  color: var(--color-muted);
}
.headline {
  margin: 12px 0 0;
  max-width: 72ch;
  font-size: 16px;
  line-height: 1.5;
  color: var(--color-parchment);
}
.headline a {
  color: var(--color-parchment);
  text-decoration: underline;
  text-decoration-color: var(--color-sand-hi);
  text-underline-offset: 3px;
}
.headline a:hover { color: var(--color-gold-hi); text-decoration-color: var(--color-gold); }
.headline .quiet-tail { color: var(--color-muted); }

/* Horizontal workspace tabs (Lut Gholein 3px gold bar) */
.st-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 20px;
  border-bottom: 1px solid var(--color-sand);
  margin-bottom: 24px;
}
.st-tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 9px 2px 10px;
  color: var(--color-muted);
  font-size: 14px;
  font-weight: 500;
  border-bottom: 3px solid transparent;
  margin-bottom: -1px;
  text-decoration: none;
}
.st-tab:hover { color: var(--color-parchment); text-decoration: none; }
.st-tab.on {
  color: var(--color-parchment);
  border-bottom-color: var(--color-gold);
  font-weight: 600;
}

/* Section head: sand rule with 4x4px square sandstone ticks */
.sect-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: var(--gap-sect) 0 14px;
}
.sect-head:first-child { margin-top: 0; }
.sect-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font: 600 12px/1 var(--font-sans);
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--color-muted);
  white-space: nowrap;
}
.sect-rule {
  flex: 1;
  height: 1px;
  background: var(--color-sand);
  position: relative;
}
.sect-rule::before, .sect-rule::after {
  content: "";
  position: absolute;
  top: -1.5px;
  width: 4px;
  height: 4px;
  background: var(--color-sand-hi);
}
.sect-rule::before { left: 0; }
.sect-rule::after { right: 0; }

/* 12-column Lut Gholein board (8/4 split on desktop) */
.board {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 28px;
  align-items: start;
}
@media (min-width: 960px) {
  .board {
    grid-template-columns: minmax(0, 8fr) minmax(0, 4fr);
  }
}
.board-col { display: flex; flex-direction: column; gap: 22px; min-width: 0; }

/* Stone panels & cards */
.panel {
  background: linear-gradient(180deg, var(--card-a), var(--card-b));
  border: 1px solid var(--color-sand);
  box-shadow: inset 0 1px 0 var(--hi-line), 0 4px 14px var(--shadow);
  padding: var(--pad-card);
}
.panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  padding-bottom: 10px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--line-soft);
}
.panel-title {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font: 600 13px/1.25 var(--font-sans);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-parchment);
}
.panel-title svg, .sect-label svg, .cell-entity svg, .sm svg, .empty svg, .ws-badge { flex-shrink: 0; }
.panel > .empty { border: 0; background: transparent; padding: 8px 2px; }
.panel-count {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--color-muted);
}

/* StateMark (distinct shape + tone + word) */
.sm {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--tone, var(--color-idle));
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}
.sm-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  font-size: 12px;
  font-weight: 600;
  font-family: var(--font-mono);
  color: var(--tone, var(--color-idle));
  border: 1px solid color-mix(in srgb, var(--tone, var(--color-idle)) 45%, transparent);
  background: color-mix(in srgb, var(--tone, var(--color-idle)) 10%, transparent);
}

/* ActionButton: the gold bordered primary action */
.act-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 12px;
  background: transparent;
  color: var(--color-gold-hi);
  border: 1px solid var(--color-gold);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
  white-space: nowrap;
}
.act-btn:hover {
  background: color-mix(in srgb, var(--color-gold) 14%, transparent);
  text-decoration: none;
}
.act-btn:disabled { opacity: 0.5; cursor: wait; }
.act-btn-quiet {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 11px;
  background: var(--color-surface);
  color: var(--color-parchment);
  border: 1px solid var(--color-sand);
  font-size: 13px;
  cursor: pointer;
  text-decoration: none;
  white-space: nowrap;
}
.act-btn-quiet:hover { border-color: var(--color-sand-hi); background: var(--color-raised); text-decoration: none; }
/* Lut Gholein green-ish confirm button + 1-second hold-to-confirm fill bar */
.act-btn-confirm {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 6px 14px;
  background: color-mix(in srgb, var(--color-ok) 18%, var(--color-surface));
  color: var(--color-parchment);
  border: 1px solid var(--color-ok);
  box-shadow: inset 0 1px 0 var(--hi-line-soft);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
  white-space: nowrap;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  touch-action: manipulation;
}
.act-btn-confirm:hover {
  background: color-mix(in srgb, var(--color-ok) 28%, var(--color-surface));
  text-decoration: none;
}
.act-btn-confirm:disabled { opacity: 0.48; cursor: not-allowed; }
.act-btn-confirm[data-hold-confirm]::before,
.act-btn-danger[data-hold-confirm]::before {
  content: "";
  position: absolute;
  inset: 0;
  background: var(--color-ok);
  opacity: 0.46;
  transform: scaleX(0);
  transform-origin: left center;
  transition: transform 140ms ease-out;
  pointer-events: none;
}
.act-btn-danger[data-hold-confirm] {
  position: relative;
  overflow: hidden;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  touch-action: manipulation;
}
.act-btn-danger[data-hold-confirm]::before {
  background: var(--color-bad);
  opacity: 0.34;
}
.act-btn-confirm[data-hold-confirm].is-holding::before,
.act-btn-danger[data-hold-confirm].is-holding::before {
  transition: transform var(--hold-ms, 1000ms) linear;
  transform: scaleX(1);
}
.act-btn-confirm[data-hold-confirm].is-confirmed::before,
.act-btn-danger[data-hold-confirm].is-confirmed::before {
  transition: none;
  transform: scaleX(1);
  opacity: 0.65;
}
.hold-label {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.act-btn-danger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  background: transparent;
  color: var(--color-bad);
  border: 1px solid var(--color-blood);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.act-btn-danger:hover { background: color-mix(in srgb, var(--color-bad) 14%, transparent); }

/* Attention cards (Needs You) */
.att-list { display: flex; flex-direction: column; gap: 10px; }
.att {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px 16px;
  padding: 13px 16px;
  background: color-mix(in srgb, var(--tone, var(--color-wait)) 6%, var(--color-surface));
  border: 1px solid var(--color-sand);
  box-shadow: inset 3px 0 0 var(--tone, var(--color-wait)), inset 0 1px 0 var(--hi-line-soft);
}
.att:hover { border-color: var(--tone, var(--color-sand-hi)); }
@media (min-width: 720px) {
  .att {
    grid-template-columns: 11.5rem minmax(0, 1fr) auto;
    align-items: start;
  }
}
.att-lead { display: flex; flex-direction: column; gap: 4px; }
.att-sub { font-size: 12px; color: var(--color-muted); font-family: var(--font-mono); }
.att-body { min-width: 0; }
.att-title { font-size: 15px; font-weight: 600; color: var(--color-parchment); }
.att-note { margin: 4px 0 0; font-size: 14px; color: var(--color-muted); }
.att-foot {
  grid-column: 1 / -1;
  padding-top: 10px;
  border-top: 1px solid var(--line-soft);
}
.att-foot summary {
  cursor: pointer;
  color: var(--color-gold);
  font-size: 13px;
  font-weight: 600;
  list-style: none;
}
.att-foot summary::-webkit-details-marker { display: none; }
.att-form {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
  align-items: center;
}
.att-form input[type="text"] { flex: 1 1 240px; min-width: 0; }

/* Workspace glyph badge */
.ws-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 1px solid var(--color-sand);
  background: var(--color-raised);
  color: var(--color-gold);
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
}

/* Dense Lut Gholein tables */
.tbl-wrap { overflow-x: auto; }
.tbl { width: 100%; border-collapse: collapse; font-size: 14px; }
.tbl th {
  text-align: left;
  padding: 8px 10px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-muted);
  border-bottom: 1px solid var(--color-sand);
}
.tbl td {
  padding: var(--pad-row);
  border-bottom: 1px solid var(--line-soft);
  vertical-align: middle;
}
.tbl tr:last-child td { border-bottom: 0; }
.tbl tr:hover td { background: color-mix(in srgb, var(--color-raised) 55%, transparent); }
@media (max-width: 640px) {
  .col-hide-sm { display: none; }
  .tbl th, .tbl td { padding: 8px 6px; }
  .panel { padding: 12px; }
  .board { gap: 16px; }
  .board-col { gap: 16px; }
  .ms-summary { padding: 14px; }
  .sect-head { margin: 22px 0 10px; }

  /* Card-stacked responsive tables on mobile (zero horizontal clipping) */
  .tbl-cards thead { display: none; }
  .tbl-cards, .tbl-cards tbody { display: block; width: 100%; }
  .tbl-cards tbody tr {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 11px 0;
    border-bottom: 1px solid var(--line-soft);
  }
  .tbl-cards tbody tr:first-child { padding-top: 2px; }
  .tbl-cards tbody tr:last-child { border-bottom: 0; padding-bottom: 2px; }
  .tbl-cards tbody tr:hover td { background: transparent; }
  .tbl-cards tbody td {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    padding: 0;
    border: 0;
    text-align: right;
    overflow-wrap: anywhere;
  }
  .tbl-cards tbody td::before {
    content: attr(data-label);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--color-muted);
    text-align: left;
    flex-shrink: 0;
  }
  .tbl-cards tbody td.cell-primary {
    display: block;
    text-align: left;
  }
  .tbl-cards tbody td.cell-primary::before { display: none; }
  .tbl-cards tbody td.cell-actions {
    display: block;
    text-align: left;
    margin-top: 4px;
  }
  .tbl-cards tbody td.cell-actions::before { display: none; }
  .tbl-cards .btn-group { gap: 6px; }
  .tbl-cards .btn-group > button { flex: 1 1 auto; min-height: 36px; padding: 6px 8px; font-size: 12px; }
}
.btn-group { display: flex; flex-wrap: wrap; gap: 5px; }
.nowrap { white-space: nowrap; }
.cell-entity { display: inline-flex; align-items: center; gap: 8px; font-weight: 600; color: var(--color-parchment); min-width: 0; }
.cell-entity a { color: var(--color-parchment); overflow-wrap: anywhere; }
.cell-entity a:hover { color: var(--color-gold-hi); }
.ws-slug-sub { overflow-wrap: anywhere; }

/* FactsTable */
.facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 8px 18px;
  margin: 0;
  font-size: 14px;
}
.facts dt { color: var(--color-muted); font-size: 13px; }
.facts dd { margin: 0; color: var(--color-parchment); min-width: 0; overflow-wrap: anywhere; }

/* Milestones & square progress bar */
.ms-list { display: flex; flex-direction: column; }
.ms-row {
  display: grid;
  grid-template-columns: 3.6rem minmax(0, 1fr) auto;
  gap: 6px 14px;
  align-items: center;
  padding: var(--pad-row);
  border-bottom: 1px solid var(--line-soft);
  color: var(--color-parchment);
  text-decoration: none;
}
.ms-row:last-child { border-bottom: 0; }
.ms-row:hover { background: var(--color-raised); text-decoration: none; }
.ms-num { font-family: var(--font-mono); font-size: 12px; color: var(--color-gold); font-weight: 600; }
.ms-title { font-weight: 600; color: var(--color-parchment); }
.ms-row:hover .ms-title { color: var(--color-gold-hi); }
.ms-sum { font-size: 13px; color: var(--color-muted); margin-top: 2px; }
.ms-list-compact .ms-row {
  grid-template-columns: 3.1rem minmax(0, 1fr);
  align-items: start;
}
.ms-list-compact .ms-sum { display: none; }
.ms-list-compact .ms-right { grid-column: 2; margin-top: 2px; }
@media (max-width: 640px) {
  .ms-row,
  .ms-list-compact .ms-row {
    grid-template-columns: auto minmax(0, 1fr);
    gap: 5px 10px;
    align-items: center;
    padding: 11px 2px;
  }
  .ms-row .ms-num,
  .ms-list-compact .ms-row .ms-num { grid-row: 1; grid-column: 1; }
  .ms-row .ms-right,
  .ms-list-compact .ms-row .ms-right { grid-row: 1; grid-column: 2; justify-self: end; margin-top: 0; }
  .ms-row .ms-body,
  .ms-list-compact .ms-row .ms-body { grid-row: 2; grid-column: 1 / -1; min-width: 0; }
  .ms-row .ms-sum {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    margin-top: 4px;
  }
  .ms-list-compact .ms-sum { display: none; }
}
.prog {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--color-muted);
}
.prog-bar {
  appearance: none;
  -webkit-appearance: none;
  width: 84px;
  height: 6px;
  border: 0;
  background: var(--track);
}
.prog-bar::-webkit-progress-bar { background: var(--track); }
.prog-bar::-webkit-progress-value { background: var(--gold-bar); }
.prog-bar::-moz-progress-bar { background: var(--gold-bar); }
.empty-msg { flex: 1; }

/* Milestone top summary panel */
.ms-summary {
  padding: 20px 22px;
  background: linear-gradient(180deg, var(--card-a), var(--card-b));
  border: 1px solid var(--color-sand-hi);
  box-shadow: inset 0 1px 0 var(--hi-line), inset 3px 0 0 var(--color-gold);
}
.ms-summary-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  margin-bottom: 10px;
}
.ms-summary-text {
  margin: 0;
  font-size: 16px;
  line-height: 1.55;
  color: var(--color-parchment);
  max-width: 78ch;
}

/* Folds (<details>) for specs, readme, worklogs */
.fold {
  border: 1px solid var(--color-sand);
  background: var(--color-surface);
  margin-bottom: 10px;
}
.fold > summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 14px;
  cursor: pointer;
  list-style: none;
  font-weight: 600;
}
.fold > summary::-webkit-details-marker { display: none; }
.fold > summary:hover { background: var(--color-raised); }
.fold-body {
  padding: 14px 16px;
  border-top: 1px solid var(--line-soft);
}
.check-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.check-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 10px;
  align-items: start;
  font-size: 14px;
}
.check-cmd { margin-top: 4px; font-size: 12px; color: var(--color-muted); background: var(--color-night); padding: 4px 8px; border: 1px solid var(--line-soft); overflow-x: auto; }

/* Safe AST Markdown */
.md { font-size: 14px; line-height: 1.6; color: var(--color-parchment); max-width: 78ch; }
.md h1, .md h2, .md h3, .md h4 { font-family: var(--font-display); margin: 18px 0 8px; color: var(--color-parchment); }
.md h1 { font-size: 20px; }
.md h2 { font-size: 17px; }
.md h3 { font-size: 15px; }
.md p { margin: 8px 0; }
.md ul, .md ol { margin: 8px 0; padding-left: 20px; }
.md li { margin: 4px 0; }
.md code { background: var(--color-night); padding: 1px 5px; border: 1px solid var(--line-soft); font-size: 13px; overflow-wrap: anywhere; }
.md pre { background: var(--color-night); padding: 12px 14px; border: 1px solid var(--color-sand); overflow-x: auto; font-size: 13px; }
.md pre code { border: 0; padding: 0; background: transparent; }
.md table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 13px; }
.md th, .md td { border: 1px solid var(--color-sand); padding: 6px 9px; text-align: left; }
.md th { background: var(--color-raised); }

/* Empty state */
.empty {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px;
  color: var(--color-muted);
  border: 1px dashed var(--color-sand);
  background: color-mix(in srgb, var(--color-surface) 60%, transparent);
  font-size: 14px;
}

/* Forms & interactive workspaces / models / memory */
.form-grid { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.field { display: flex; flex-direction: column; gap: 4px; flex: 1 1 170px; min-width: 0; }
.field label { font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--color-muted); }
.sql-box { width: 100%; min-height: 92px; font-family: var(--font-mono); font-size: 13px; resize: vertical; }
.chip-row { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.chip {
  padding: 5px 10px;
  background: var(--color-surface);
  border: 1px solid var(--color-sand);
  color: var(--color-parchment);
  font-size: 12px;
  cursor: pointer;
}
.chip:hover { border-color: var(--color-gold); color: var(--color-gold-hi); }

.prov-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 9px 12px;
  background: var(--color-night);
  border: 1px solid var(--color-sand);
  font-size: 13px;
  margin-bottom: 12px;
}
.status-msg { margin-top: 10px; font-size: 13px; color: var(--color-muted); }
.status-msg:empty { display: none; }
.status-msg.ok { color: var(--color-ok); }
.status-msg.err { color: var(--color-bad); }
.pk-notice {
  margin-top: 12px;
  padding: 10px 12px;
  background: color-mix(in srgb, var(--color-wait) 12%, var(--color-surface));
  border: 1px solid var(--color-wait);
  font-size: 13px;
  color: var(--color-parchment);
}
.pk-notice strong { color: var(--color-gold-hi); }

/* Milestone Finder native <dialog> */
dialog.finder-dlg {
  width: min(680px, 94vw);
  max-height: 82dvh;
  padding: 0;
  background: var(--color-surface);
  color: var(--color-parchment);
  border: 1px solid var(--color-gold);
  box-shadow: 0 20px 56px var(--shadow);
}
dialog.finder-dlg::backdrop { background: var(--scrim); }
.finder-top {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--color-sand);
  background: var(--color-deep);
}
.finder-input {
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--color-parchment);
  font-size: 15px;
  padding: 4px;
}
.finder-input:focus { outline: none; border: 0; }
.finder-results { max-height: 58dvh; overflow-y: auto; padding: 8px 0; }
.finder-group {
  padding: 8px 14px 4px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--color-faint);
}
.finder-item {
  display: grid;
  grid-template-columns: 3.4rem minmax(0, 1fr) auto;
  gap: 4px 10px;
  align-items: center;
  padding: 9px 14px;
  color: var(--color-parchment);
  text-decoration: none;
  border-left: 2px solid transparent;
}
.finder-item:hover, .finder-item.active {
  background: var(--color-raised);
  border-left-color: var(--color-gold);
  text-decoration: none;
}
.finder-foot {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  border-top: 1px solid var(--line-soft);
  font-size: 12px;
  color: var(--color-muted);
  background: var(--color-deep);
}

@media (max-width: 640px) {
  .form-grid { flex-direction: column; align-items: stretch; gap: 10px; }
  .form-grid .field { flex: 1 1 auto; width: 100%; }
  .form-grid > button, .form-grid .act-btn, .form-grid .act-btn-quiet { width: 100%; min-height: 42px; }
  input, select, textarea { font-size: 16px; min-height: 42px; width: 100%; }
  .chip { padding: 8px 11px; min-height: 36px; }
  .check-cmd { white-space: pre-wrap; overflow-wrap: anywhere; }
  .fold > summary { padding: 11px 12px; }
  .fold-body { padding: 12px; }
  .facts { grid-template-columns: minmax(0, 1fr); gap: 3px; }
  .facts dt { margin-top: 8px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; }
  .facts dt:first-child { margin-top: 0; }

  dialog.finder-dlg {
    width: calc(100vw - 16px);
    max-width: none;
    max-height: calc(100dvh - 16px);
    margin: 8px auto;
  }
  .finder-results { max-height: calc(100dvh - 132px); }
  .finder-item {
    grid-template-columns: auto minmax(0, 1fr);
    gap: 4px 10px;
    padding: 10px 12px;
  }
  .finder-item .ms-num { grid-row: 1; grid-column: 1; }
  .finder-item .finder-ws { grid-row: 1; grid-column: 2; justify-self: end; font-size: 12px; }
  .finder-item .finder-body { grid-row: 2; grid-column: 1 / -1; min-width: 0; }
  .finder-item .ms-title {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .finder-item .ms-sum {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .finder-keys { display: none; }
}

.mono { font-family: var(--font-mono); font-size: 13px; }
.muted { color: var(--color-muted); }
.small { font-size: 13px; }
.block { display: block; }
.mt-10 { margin-top: 10px; }
.mt-14 { margin-top: 14px; }
.rail-empty { padding: 8px 10px; }
.crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 13px; color: var(--color-muted); margin-bottom: 6px; }
.ws-filter-bar { margin-bottom: 14px; }
.ws-filter-input { width: min(420px, 100%); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

.mt-0 { margin-top: 0; }
.mb-0 { margin-bottom: 0; }

/* Master Djinn Conversation Thread & Chat Composer */
.dj-head-right { display: inline-flex; align-items: center; gap: 10px; }
.dj-chat-panel { display: flex; flex-direction: column; gap: 12px; }
.dj-thread {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 440px;
  overflow-y: auto;
  padding: 6px 4px 10px 2px;
  scrollbar-width: thin;
  scrollbar-color: var(--color-sand) transparent;
}
.dj-thread-tall { min-height: 240px; max-height: 62dvh; }
.dj-thread::-webkit-scrollbar { width: 6px; }
.dj-thread::-webkit-scrollbar-track { background: transparent; }
.dj-thread::-webkit-scrollbar-thumb { background: var(--color-sand); }
.dj-welcome {
  padding: 14px 16px;
  background: var(--color-deep);
  border: 1px solid var(--color-sand);
}
.dj-welcome-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  color: var(--color-gold-hi);
  font-size: 14px;
}
.dj-turn {
  padding: 11px 14px;
  background: var(--color-deep);
  border: 1px solid var(--color-sand);
  max-width: min(94%, 72ch);
}
.dj-turn-operator {
  align-self: flex-end;
  max-width: min(84%, 58ch);
  background: color-mix(in srgb, var(--color-gold) 9%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-gold) 45%, var(--color-sand));
  border-left: 2px solid var(--color-gold);
}
.dj-turn-djinn {
  align-self: flex-start;
  width: 100%;
  border-left: 2px solid var(--color-sand-hi);
}
.dj-turn-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 6px;
}
.dj-turn-role {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--color-muted);
}
.dj-turn-operator .dj-turn-role { color: var(--color-gold-hi); }
.dj-turn-time { font-size: 12px; }
.dj-turn-body {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 14px;
  line-height: 1.55;
  color: var(--color-parchment);
}
.dj-turn-body-md { white-space: normal; }
.dj-turn-body-md .md { font-size: 14px; line-height: 1.55; max-width: none; }
.dj-turn-body-md .md > :first-child { margin-top: 0; }
.dj-turn-body-md .md > :last-child { margin-bottom: 0; }
.dj-turn-body-md .md ul,
.dj-turn-body-md .md ol { margin: 6px 0; padding-left: 18px; }
.dj-turn-body-md .md li { margin: 4px 0; }
.dj-turn-meta { margin-top: 8px; font-size: 11px; color: var(--color-faint); }
.dj-thinking {
  font-style: italic;
  color: var(--color-gold-hi);
  border-style: dashed;
}

/* Unified Chat Composer (no competing branch box beside the input) */
.dj-composer {
  display: flex;
  flex-direction: column;
  background: var(--color-night);
  border: 1px solid var(--color-sand);
}
.dj-composer:focus-within { border-color: var(--color-gold); }
.dj-composer-ws {
  padding: 8px 10px;
  border-bottom: 1px solid var(--line-soft);
  background: var(--color-deep);
}
.dj-composer-ws select { width: 100%; border-color: var(--color-sand); }
.dj-composer-input {
  width: 100%;
  min-height: 54px;
  max-height: 180px;
  padding: 10px 12px;
  border: 0;
  background: transparent;
  color: var(--color-parchment);
  resize: none;
  font-size: 15px;
  line-height: 1.45;
}
.dj-composer-input:focus { outline: none; border: 0; }
.dj-branch-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-top: 1px solid var(--line-soft);
  background: var(--color-deep);
  color: var(--color-muted);
}
.dj-branch-row[hidden] { display: none; }
.dj-branch-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  padding: 4px 6px;
  font-family: var(--font-mono);
  font-size: 13px;
}
.dj-branch-input:focus { outline: none; border: 0; }
.dj-composer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  border-top: 1px solid var(--line-soft);
  background: var(--color-deep);
}
.dj-composer-tools { display: inline-flex; align-items: center; gap: 10px; }
.dj-composer-submit { display: inline-flex; align-items: center; gap: 10px; margin-left: auto; }
.dj-inline-msg { margin-top: 0; }
.dj-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  background: transparent;
  color: var(--color-muted);
  border: 1px solid var(--color-sand);
  font-size: 12px;
  cursor: pointer;
}
.dj-pill-btn:hover,
.dj-pill-btn.active { border-color: var(--color-gold); color: var(--color-gold-hi); }

/* Compact right-rail Djinn roster & Overview preview */
.dj-roster { display: flex; flex-direction: column; gap: 8px; }
.dj-roster-item {
  padding: 10px 12px;
  background: var(--color-deep);
  border: 1px solid var(--line-soft);
}
.dj-roster-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dj-roster-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
}
.dj-rail-fold { margin-bottom: 0; border: 0; background: transparent; }
.dj-rail-fold > summary { padding: 4px 2px; }
.dj-rail-fold > .fold-body { padding: 12px 0 0; }
.dj-preview {
  padding: 11px 14px;
  background: var(--color-deep);
  border: 1px solid var(--line-soft);
  border-left: 2px solid var(--color-sand-hi);
}
@media (max-width: 640px) {
  .dj-thread-tall { min-height: 200px; max-height: 54dvh; }
  .dj-turn { max-width: 100%; }
  .dj-turn-operator { max-width: 92%; }
  .dj-composer-input { font-size: 16px; min-height: 48px; }
  .dj-branch-input { font-size: 16px; min-height: 36px; }
}

/* Expandable worker repository list (keeps worker cards compact when dozens of repos are discovered) */
.repo-fold summary {
  cursor: pointer;
  color: var(--color-gold);
  font-weight: 600;
  list-style: none;
}
.repo-fold summary::-webkit-details-marker { display: none; }
.repo-fold summary::after { content: " +"; color: var(--color-muted); }
.repo-fold[open] summary::after { content: " -"; }
.repo-list {
  margin-top: 6px;
  padding: 8px 10px;
  background: var(--color-night);
  border: 1px solid var(--line-soft);
  color: var(--color-muted);
  text-align: left;
  line-height: 1.5;
  max-height: 180px;
  overflow-y: auto;
}

/* Workspace adoption & creation inside the Overview Workspaces panel */
.ws-adopt-section {
  border-top: 1px solid var(--line-soft);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ws-banner-warn {
  padding: 8px 10px;
  border: 1px solid var(--color-gold);
  background: color-mix(in srgb, var(--color-gold) 10%, transparent);
  font-size: 13px;
  line-height: 1.45;
}
.adopt-link-card {
  padding: 10px 12px;
  border: 1px solid var(--color-gold);
  background: var(--color-night);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.adopt-link-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.badge-tag {
  display: inline-block;
  padding: 1px 6px;
  margin-right: 6px;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  border: 1px solid var(--color-gold);
  color: var(--color-gold);
}
.ws-adopt-fold summary {
  cursor: pointer;
  color: var(--color-gold);
  font-weight: 600;
  font-size: 13px;
  list-style: none;
}
.ws-adopt-fold summary::-webkit-details-marker { display: none; }
.ws-adopt-fold summary::after { content: " +"; color: var(--color-muted); }
.ws-adopt-fold[open] summary::after { content: " -"; }
.ws-adopt-body {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ws-adopt-filter {
  width: 100%;
  padding: 6px 8px;
  background: var(--color-night);
  border: 1px solid var(--line-soft);
  color: var(--color-ink);
  font-size: 13px;
}
.ws-adopt-list {
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--line-soft);
  background: var(--color-night);
}
.ws-adopt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--line-soft);
}
.ws-adopt-row:last-child { border-bottom: none; }
.ws-adopt-meta { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.ws-create-form {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ws-create-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 8px;
}
.ws-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ws-field input,
.ws-field select {
  padding: 6px 8px;
  background: var(--color-night);
  border: 1px solid var(--line-soft);
  color: var(--color-ink);
  font-size: 13px;
}
.ws-create-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

/* Phone-first Approvals & pre-filled confirmation screen (/v2/ui/approve) */
.approve-card {
  padding: 16px;
  border: 1px solid var(--color-gold);
  background: var(--color-surface);
  margin-bottom: 18px;
}
.approve-card-done {
  border-color: var(--color-ok);
  background: color-mix(in srgb, var(--color-ok) 10%, var(--color-surface));
  box-shadow: inset 3px 0 0 var(--color-ok);
}
.badge-tag-ok {
  border-color: var(--color-ok);
  color: var(--color-ok);
}
.approve-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}
.approve-card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--color-parchment);
}
.approve-card-done .approve-card-title .ico { color: var(--color-ok); }
.approve-hint {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--color-muted);
}
.handoff-code {
  display: inline-block;
  padding: 2px 8px;
  border: 1px solid var(--color-gold);
  background: var(--color-night);
  color: var(--color-gold-hi);
  font-family: var(--font-mono);
  font-size: 16px;
  letter-spacing: 0.14em;
}
.approve-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
}
.approve-btn-primary {
  width: 100%;
  min-height: 48px;
  justify-content: center;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0.03em;
}
@media (min-width: 640px) {
  .approve-btn-primary {
    width: auto;
    min-width: 240px;
    padding: 0 22px;
  }
}
.approve-body-box {
  margin: 10px 0 0;
  padding: 10px 12px;
  border: 1px solid var(--line-soft);
  background: var(--color-night);
  font-size: 13px;
  white-space: pre-wrap;
  word-break: break-word;
}

/* Responsive chrome visibility (placed last to win cascade over base flex/inline-flex rules) */
@media (min-width: 1024px) {
  .tabbar,
  .rail-close-btn { display: none; }
}
@media (max-width: 1023px) {
  .rail .finder-trigger,
  .hide-mobile,
  .st-tabs { display: none; }
}
`;
