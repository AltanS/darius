/**
 * Lut Gholein v2 Design System CSS.
 *
 * Diablo II, Act 2: Lut Gholein. The dark theme is sandstone at night: carved panels with
 * stepped corners, battlement friezes, and torch light from the top of the page. The light
 * theme is papyrus in daylight with visible fibers. Cinzel is for headings and the wordmark
 * only. Square corners everywhere. Gold marks the brand, focus, and primary actions, so a
 * state color never competes with it.
 */

/** The Papyrus palette, shared by the explicit light theme and the system theme in daylight. */
const PAPYRUS_TOKENS = `  --color-night: #ecdfbf;
  --color-deep: #e3d4ae;
  --color-surface: #f6edd5;
  --color-raised: #eadcb9;
  --color-sand: #c9b586;
  --color-sand-hi: #94794c;
  --color-parchment: #2a1d10;
  --color-muted: #65543a;
  --color-faint: #6b5a40;
  --color-gold: #8a6a1f;
  --color-gold-hi: #694c0c;
  --color-ok: #3d6623;
  --color-wait: #7d5200;
  --color-bad: #ab2417;
  --color-blood: #b03528;
  --color-run: #3a3fc4;
  --color-idle: #62594b;
  --color-late: #8a4a12;
  --color-ritual: #1f666b;
  --color-manual: #a81d53;
  --color-vigil: #7d27bb;

  --line-soft: #dccda5;
  --lip: rgb(255 255 255 / 0.75);
  --lip-soft: rgb(255 255 255 / 0.5);
  --cut: rgb(120 88 36 / 0.22);
  --shadow: rgb(84 56 14 / 0.3);
  --scrim: rgb(48 33 12 / 0.5);
  --stone-a: #fbf5e4;
  --stone-b: #f5ebd1;
  --niche: #efe2c2;
  --corner-ink: #94794c;
  --torch: rgb(255 226 150 / 0.75);
  --torch-far: rgb(255 238 190 / 0.6);
  --flame: #c8641a;
  --select-ink: #2a1d10;
  --gold-bar: #a07a24;
  --track: #e3d4ae;
  --on-solid: #fdf7e6;

  --gem-a: #5b4526;
  --gem-b: #a4802b;
  --gem-c: #7a6142;
  --gem-d: #c8a24e;
  --gem-lit: #3a2a12;
  --grain: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='420' height='420'%3E%3Cfilter id='h'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.006 0.42' numOctaves='3' seed='4' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0.42  0 0 0 0 0.29  0 0 0 0 0.11  0 0 0 1.5 -0.62'/%3E%3C/filter%3E%3Cfilter id='v'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.3 0.005' numOctaves='2' seed='9' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0.42  0 0 0 0 0.29  0 0 0 0 0.11  0 0 0 1.4 -0.62'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url%28%23h%29' opacity='0.34'/%3E%3Crect width='100%25' height='100%25' filter='url%28%23v%29' opacity='0.2'/%3E%3C/svg%3E");
  color-scheme: light;`;

export const LUT_GHOLEIN_CSS = `
@font-face {
  font-family: "Cinzel";
  font-style: normal;
  font-weight: 500;
  font-display: fallback;
  src: url("/v2/ui/assets/cinzel-500.woff2") format("woff2");
}
@font-face {
  font-family: "Cinzel";
  font-style: normal;
  font-weight: 600;
  font-display: fallback;
  src: url("/v2/ui/assets/cinzel-600.woff2") format("woff2");
}

/* 1. Tokens: dark Sandstone (torch-lit night) */
:root {
  --color-night: #15100b;
  --color-deep: #0f0b07;
  --color-surface: #211910;
  --color-raised: #2e2418;
  --color-sand: #51402b;
  --color-sand-hi: #8a6e4a;
  --color-parchment: #ecdfbd;
  --color-muted: #b09c77;
  --color-faint: #a18d6b;
  --color-gold: #c8a24e;
  --color-gold-hi: #ecc873;
  --color-ok: #82c057;
  --color-wait: #f0c659;
  --color-bad: #f0776a;
  --color-blood: #b8493c;
  --color-run: #93a0ff;
  --color-idle: #a0968a;
  --color-late: #e39a4b;
  --color-ritual: #55c4cb;
  --color-manual: #ee9abb;
  --color-vigil: #c897ea;

  --line-soft: #33281b;
  --lip: rgb(255 226 160 / 0.13);
  --lip-soft: rgb(255 226 160 / 0.07);
  --cut: rgb(0 0 0 / 0.55);
  --shadow: rgb(0 0 0 / 0.55);
  --scrim: rgb(8 5 2 / 0.72);
  --stone-a: #2a2015;
  --stone-b: #1c150d;
  --niche: #0d0905;
  --corner-ink: #8a6e4a;
  --torch: rgb(232 142 48 / 0.2);
  --torch-far: rgb(200 120 40 / 0.09);
  --flame: #ffb347;
  --select-ink: #fff5dc;
  --gold-bar: var(--color-gold);
  --track: #0d0905;
  --on-solid: #15100b;

  --gem-a: #e2d3ae;
  --gem-b: #c8a24e;
  --gem-c: #7a6142;
  --gem-d: #e2bd66;
  --gem-lit: #e2d3ae;

  --grain: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='320'%3E%3Cfilter id='a'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0.86  0 0 0 0 0.74  0 0 0 0 0.52  0 0 0 1.4 -0.35'/%3E%3C/filter%3E%3Cfilter id='b'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.003 0.05' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0.55  0 0 0 0 0.43  0 0 0 0 0.28  0 0 0 1.2 -0.45'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url%28%23a%29' opacity='0.07'/%3E%3Crect width='100%25' height='100%25' filter='url%28%23b%29' opacity='0.055'/%3E%3C/svg%3E");
  /* Mask art. The color always comes from the element, so both themes share one shape. */
  --merlon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='7'%3E%3Cpath d='M0 7V5.5H5V3H9V0H19V3H23V5.5H28V7Z'/%3E%3C/svg%3E");
  --corner-tl: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'%3E%3Cpath d='M0 0H16V2H8V5H5V8H2V16H0Z'/%3E%3C/svg%3E");
  --corner-tr: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'%3E%3Cpath d='M16 0H0V2H8V5H11V8H14V16H16Z'/%3E%3C/svg%3E");
  --corner-bl: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'%3E%3Cpath d='M0 16H16V14H8V11H5V8H2V0H0Z'/%3E%3C/svg%3E");
  --corner-br: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'%3E%3Cpath d='M16 16H0V14H8V11H11V8H14V0H16Z'/%3E%3C/svg%3E");

  --font-display: "Cinzel", "Trajan Pro", "Palatino Linotype", Georgia, serif;
  --font-sans: system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif;
  --font-mono: ui-monospace, "JetBrains Mono", "Cascadia Mono", "Noto Sans Mono", Menlo, monospace;

  --sidebar-w: 252px;
  --topbar-h: 56px;
  --tabbar-h: 62px;
  --gap-sect: 36px;
  --pad-card: 18px 20px;
  --pad-row: 11px 12px;
  --tap: 36px;
  --ease: cubic-bezier(0.2, 0.7, 0.2, 1);
  color-scheme: dark;
}

/* 2. Tokens: Papyrus (daylight on sandstone) */
:root[data-theme="light"] {
${PAPYRUS_TOKENS}
}
@media (prefers-color-scheme: light) {
  :root[data-theme="system"] {
${PAPYRUS_TOKENS}
  }
}

:root[data-density="compact"] {
  --gap-sect: 24px;
  --pad-card: 12px 14px;
  --pad-row: 7px 10px;
}
@media (pointer: coarse) {
  :root { --tap: 44px; }
}

/* 3. Base */
*, ::before, ::after {
  box-sizing: border-box;
  border-radius: 0;
}
[hidden] { display: none !important; }

html {
  background-color: var(--color-night);
  scrollbar-color: var(--color-sand) transparent;
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}
@media (min-width: 1024px) {
  html { scrollbar-gutter: stable; }
}
html:has(.rail.open), html:has(dialog[open]) { overflow: hidden; }

body {
  position: relative;
  isolation: isolate;
  margin: 0;
  min-height: 100dvh;
  color: var(--color-parchment);
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.5;
  background: var(--grain), var(--color-night);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  -webkit-tap-highlight-color: color-mix(in srgb, var(--color-gold) 22%, transparent);
}
/* Torch light falls from the top of the page. It sits behind all content. */
body::before {
  content: "";
  position: absolute;
  inset: 0 0 auto;
  height: min(620px, 100%);
  z-index: -1;
  pointer-events: none;
  background:
    radial-gradient(620px 420px at 22% -60px, var(--torch), transparent 72%),
    radial-gradient(900px 520px at 92% -140px, var(--torch-far), transparent 72%);
}

a { color: var(--color-gold-hi); text-decoration: none; }
a:hover { text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 3px; }
:focus-visible { outline: 2px solid var(--color-gold-hi); outline-offset: 2px; }
::selection { background: color-mix(in srgb, var(--color-gold) 38%, transparent); color: var(--select-ink); }
code, pre, kbd { font-family: var(--font-mono); }
svg { display: block; flex-shrink: 0; }
button { font-family: inherit; }

input, select, textarea {
  font: inherit;
  font-size: 14px;
  min-height: var(--tap);
  background: var(--niche);
  color: var(--color-parchment);
  border: 1px solid var(--color-sand);
  padding: 7px 10px;
  box-shadow: inset 0 2px 4px var(--lip-cut, transparent);
  transition: border-color 140ms, box-shadow 140ms;
}
input::placeholder, textarea::placeholder { color: var(--color-faint); opacity: 1; }
input:hover, select:hover, textarea:hover { border-color: var(--color-sand-hi); }
input:focus, select:focus, textarea:focus {
  border-color: var(--color-gold);
  box-shadow: 0 0 0 1px var(--color-gold);
  outline: none;
}
input:disabled, select:disabled, textarea:disabled { opacity: 0.55; cursor: not-allowed; }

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
.gem-edge { fill: var(--niche); }
.gem-a { fill: var(--gem-a); }
.gem-b { fill: var(--gem-b); }
.gem-c { fill: var(--gem-c); }
.gem-d { fill: var(--gem-d); stroke: var(--gem-lit); stroke-width: 0.75; }

/* Shared stone work: stepped corners and the battlement frieze */
.panel, .approve-card, .ms-summary { position: relative; }
.panel::after, .approve-card::after, .ms-summary::after {
  content: "";
  position: absolute;
  inset: -1px;
  pointer-events: none;
  background: var(--corner-tone, var(--corner-ink));
  -webkit-mask: var(--corner-tl) 0 0 no-repeat, var(--corner-tr) 100% 0 no-repeat, var(--corner-bl) 0 100% no-repeat, var(--corner-br) 100% 100% no-repeat;
  mask: var(--corner-tl) 0 0 no-repeat, var(--corner-tr) 100% 0 no-repeat, var(--corner-bl) 0 100% no-repeat, var(--corner-br) 100% 100% no-repeat;
}
.page-head::after, .rail-head::after, .tabbar::before {
  content: "";
  display: block;
  height: 7px;
  -webkit-mask: var(--merlon) 0 100% repeat-x;
  mask: var(--merlon) 0 100% repeat-x;
}

/* 4. Frame: one column on a phone, fixed sidebar and main column on a desktop */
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

/* Phone top bar */
.mbar {
  position: sticky;
  top: 0;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: calc(var(--topbar-h) + env(safe-area-inset-top));
  padding: calc(env(safe-area-inset-top) + 6px) max(10px, env(safe-area-inset-right)) 6px max(12px, env(safe-area-inset-left));
  background: linear-gradient(180deg, var(--color-deep), var(--stone-b));
  border-bottom: 1px solid var(--color-sand);
  box-shadow: 0 1px 0 var(--cut), 0 6px 18px -8px var(--shadow);
}
.mbar-brand {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-height: 44px;
  color: var(--color-parchment);
  font: 600 16px/1 var(--font-display);
  letter-spacing: 0.14em;
  text-transform: uppercase;
}
.mbar-brand:hover { text-decoration: none; }
.mbar-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}
.mbar-gem {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  min-width: 32px;
  min-height: 44px;
}
.mbar-scope {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 2px;
  min-width: 0;
  min-height: 44px;
  flex: 1;
  padding: 2px 4px;
  background: transparent;
  border: 0;
  color: var(--color-parchment);
  cursor: pointer;
  text-align: left;
}
.mbar-cap { font-size: 11px; color: var(--color-muted); line-height: 1.1; }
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
  top: 5px;
  right: 5px;
  width: 8px;
  height: 8px;
  border: 1.5px solid var(--color-deep);
  background: var(--color-bad);
  transform: rotate(45deg);
}
.icon-btn, .mbar-approve {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 44px;
  height: 44px;
  padding: 0 10px;
  background: linear-gradient(180deg, var(--stone-a), var(--stone-b));
  color: var(--color-parchment);
  border: 1px solid var(--color-sand);
  box-shadow: inset 0 1px 0 var(--lip);
  cursor: pointer;
  font-size: 13px;
  text-decoration: none;
  white-space: nowrap;
  transition: border-color 140ms, background-color 140ms, color 140ms;
}
.icon-btn:hover, .mbar-approve:hover { border-color: var(--color-sand-hi); color: var(--color-gold-hi); text-decoration: none; }
.mbar-approve { font-weight: 600; }
.mbar-approve.on { border-color: var(--color-gold); color: var(--color-gold-hi); }
.mbar-approve.has-pending {
  border-color: var(--color-wait);
  background: color-mix(in srgb, var(--color-wait) 14%, var(--stone-b));
  color: var(--color-wait);
}
.mbar-approve-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  background: var(--color-wait);
  color: var(--on-solid);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
}
@media (max-width: 380px) { .mbar-approve-label { display: none; } }
@media (max-width: 560px) { .mbar-left ~ .mbar-actions .mbar-approve-label { display: none; } }
@media (min-width: 1024px) { .mbar { display: none; } }

/* Lit strip: something waits for a decision */
.approve-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
  padding: 8px 8px 8px 14px;
  border: 1px solid color-mix(in srgb, var(--color-wait) 60%, var(--color-sand));
  background: linear-gradient(90deg, color-mix(in srgb, var(--color-wait) 17%, var(--stone-b)), var(--stone-b) 70%);
  box-shadow: inset 0 1px 0 var(--lip);
}
.approve-bar-text {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 9px;
  min-width: 0;
  font-size: 14px;
}
.approve-bar-text .ico { color: var(--color-wait); }
.approve-bar .act-btn { flex-shrink: 0; }

/* Phone tab bar: the city wall */
.tabbar {
  position: fixed;
  inset: auto 0 0;
  z-index: 35;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  padding-bottom: env(safe-area-inset-bottom);
  border-top: 1px solid var(--color-sand);
  background: linear-gradient(180deg, var(--stone-b), var(--color-deep));
  box-shadow: 0 -10px 24px -8px var(--shadow);
}
.tabbar::before {
  position: absolute;
  inset: auto 0 100%;
  background: var(--color-sand);
  pointer-events: none;
}
.tab {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: var(--tabbar-h);
  padding: 0 2px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--color-muted);
  text-decoration: none;
  transition: color 140ms;
}
.tab:hover { text-decoration: none; color: var(--color-parchment); }
.tab:active { background: color-mix(in srgb, var(--color-gold) 10%, transparent); }
.tab.on { color: var(--color-gold-hi); font-weight: 600; }
.tab-mark {
  position: absolute;
  inset: -1px 10% auto;
  height: 46px;
  border-top: 3px solid var(--gold-bar);
  background: radial-gradient(60% 100% at 50% 0, var(--torch), transparent);
  pointer-events: none;
}
.tab-ico-wrap { position: relative; display: inline-flex; line-height: 0; }
.tab-ico-wrap .sm-badge {
  position: absolute;
  top: -8px;
  left: 18px;
  padding: 0 4px;
  gap: 2px;
  font-size: 11px;
  line-height: 1.35;
  white-space: nowrap;
  background: var(--color-deep);
}
.tab-ico-wrap .sm-badge .ico { display: none; }
.tab-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }

/* Sidebar on a desktop, slide-in drawer on a phone */
.rail {
  display: flex;
  flex-direction: column;
  background: var(--grain), linear-gradient(180deg, var(--stone-b), var(--color-deep) 60%);
  border-right: 1px solid var(--color-sand);
  box-shadow: inset -1px 0 0 var(--lip-soft), 1px 0 0 var(--cut);
}
@media (max-width: 1023px) {
  .rail {
    position: fixed;
    inset: 0 auto 0 0;
    width: min(310px, 86vw);
    z-index: 50;
    padding-top: env(safe-area-inset-top);
    padding-bottom: env(safe-area-inset-bottom);
    overflow-y: auto;
    overscroll-behavior: contain;
    visibility: hidden;
    transform: translateX(-102%);
    transition: transform 240ms var(--ease), visibility 0s 240ms;
  }
  .rail.open {
    visibility: visible;
    transform: none;
    box-shadow: 10px 0 40px var(--shadow);
    transition: transform 240ms var(--ease), visibility 0s;
  }
}
.rail-scrim {
  position: fixed;
  inset: 0;
  z-index: 45;
  padding: 0;
  border: 0;
  background: var(--scrim);
  opacity: 0;
  visibility: hidden;
  transition: opacity 200ms, visibility 0s 200ms;
}
.rail-scrim.open { opacity: 1; visibility: visible; transition: opacity 200ms, visibility 0s; }
@media (min-width: 1024px) {
  .rail { position: sticky; top: 0; height: 100dvh; overflow-y: auto; scrollbar-width: thin; }
  .rail-scrim { display: none; }
}

.rail-head {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 16px 12px 20px 16px;
  border-bottom: 1px solid var(--color-sand);
}
.rail-head::after { position: absolute; inset: auto 0 0; background: var(--color-sand); }
.brand-link {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--color-parchment);
}
.brand-link:hover { text-decoration: none; color: var(--color-gold-hi); }
.brand-name {
  font: 600 18px/1 var(--font-display);
  letter-spacing: 0.16em;
  text-transform: uppercase;
}
.rail-tools { display: inline-flex; align-items: center; gap: 2px; }
.tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--tap);
  height: var(--tap);
  padding: 0;
  background: transparent;
  color: var(--color-muted);
  border: 1px solid transparent;
  cursor: pointer;
  transition: color 140ms, border-color 140ms, background-color 140ms;
}
.tool-btn:hover { color: var(--color-gold-hi); border-color: var(--color-sand); background: var(--color-surface); }
.theme-ico { display: none; }
:root[data-theme="dark"] .theme-dark,
:root[data-theme="light"] .theme-light,
:root[data-theme="system"] .theme-system { display: inline-flex; }

.finder-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 14px 12px 4px;
  min-height: var(--tap);
  padding: 7px 10px;
  background: var(--niche);
  color: var(--color-muted);
  border: 1px solid var(--color-sand);
  cursor: pointer;
  font-size: 14px;
  text-align: left;
  transition: border-color 140ms, color 140ms;
}
.finder-trigger:hover { border-color: var(--color-gold); color: var(--color-parchment); }
.finder-trigger-l { display: inline-flex; align-items: center; gap: 8px; }
.kbd {
  font-size: 12px;
  padding: 0 6px;
  background: var(--color-raised);
  border: 1px solid var(--color-sand);
  color: var(--color-muted);
}

.rail-sect {
  padding: 16px 16px 6px;
  font: 600 13px/1.3 var(--font-display);
  letter-spacing: 0.04em;
  color: var(--color-muted);
}
.rail-nav { display: flex; flex-direction: column; padding: 0 8px; gap: 1px; }
.rail-item {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: var(--tap);
  padding: 6px 10px 6px 12px;
  color: var(--color-parchment);
  font-size: 14.5px;
  text-decoration: none;
  transition: background-color 140ms, color 140ms;
}
.rail-item:hover { background: color-mix(in srgb, var(--color-raised) 70%, transparent); text-decoration: none; }
.rail-item.on { color: var(--color-gold-hi); font-weight: 600; }
.rail-item > :not(.rail-mark) { position: relative; }
.rail-mark {
  position: absolute;
  inset: 0;
  border: 1px solid var(--color-sand);
  background:
    linear-gradient(90deg, var(--gold-bar) 3px, transparent 3px),
    linear-gradient(90deg, color-mix(in srgb, var(--color-gold) 22%, var(--stone-b)), var(--stone-b));
  box-shadow: inset 0 1px 0 var(--lip);
}
.rail-item-l { display: inline-flex; align-items: center; gap: 10px; min-width: 0; }
.rail-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rail-ico { color: var(--color-muted); }
.rail-item:hover .rail-ico, .rail-item.on .rail-ico { color: var(--color-gold-hi); }
.rail-empty { padding: 8px 12px; }

.rail-foot {
  margin-top: auto;
  padding: 14px 16px;
  border-top: 1px solid var(--line-soft);
  font-size: 13px;
  color: var(--color-muted);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sse-line { display: inline-flex; align-items: center; gap: 9px; }
.sse-dot { width: 8px; height: 8px; background: var(--color-ok); display: inline-block; transform: rotate(45deg); }
.sse-dot.off { background: var(--color-late); }
.rail-ver { font-family: var(--font-mono); font-size: 12px; color: var(--color-faint); display: flex; justify-content: space-between; }

/* 5. Main column */
.wa {
  width: 100%;
  max-width: 1400px;
  margin-inline: auto;
  padding: 0 32px 72px;
}
@media (max-width: 1023px) {
  .wa { padding: 0 20px calc(var(--tabbar-h) + env(safe-area-inset-bottom) + 36px); }
}
@media (max-width: 640px) {
  .wa { padding-inline: 12px; }
}

/* Live notice */
.live-bar {
  position: fixed;
  z-index: 40;
  right: 24px;
  bottom: 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  max-width: 420px;
  padding: 10px 10px 10px 14px;
  background: var(--color-raised);
  border: 1px solid var(--color-gold);
  box-shadow: inset 0 1px 0 var(--lip), 0 14px 40px var(--shadow);
  font-size: 14px;
  opacity: 0;
  visibility: hidden;
  transform: translateY(14px);
  transition: opacity 200ms, transform 260ms var(--ease), visibility 0s 260ms;
}
.live-bar.show { opacity: 1; visibility: visible; transform: none; transition: opacity 200ms, transform 260ms var(--ease), visibility 0s; }
@media (max-width: 1023px) {
  .live-bar { inset: auto 12px calc(var(--tabbar-h) + env(safe-area-inset-bottom) + 18px); max-width: none; }
}

/* Page head */
.page-head { padding: 34px 0 24px; }
.page-head::after {
  margin-top: 22px;
  border-bottom: 0;
  background: linear-gradient(90deg, var(--color-sand-hi), var(--color-sand) 45%, transparent);
}
@media (min-width: 1024px) {
  .page-head:has(+ .st-tabs) { padding-bottom: 14px; }
  .page-head:has(+ .st-tabs)::after { display: none; }
}
.page-head-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}
.page-title-wrap { display: flex; align-items: center; gap: 16px; }
.page-title-text { min-width: 0; }
.page-title {
  margin: 0;
  font: 600 32px/1.15 var(--font-display);
  letter-spacing: 0.01em;
  color: var(--color-parchment);
  text-wrap: balance;
}
.page-seal {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 54px;
  height: 54px;
  color: var(--color-gold-hi);
  background: radial-gradient(circle at 50% 30%, var(--torch), transparent 75%), var(--niche);
  border: 1px solid var(--color-sand-hi);
  outline: 1px solid var(--color-sand);
  outline-offset: -5px;
  box-shadow: 0 1px 0 var(--lip);
}
.page-seal .ws-badge { width: auto; height: auto; border: 0; background: none; box-shadow: none; font-size: 23px; }
.page-seal .ws-badge.mono { font-size: 17px; }
.page-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 16px;
  margin-top: 5px;
  font-size: 13.5px;
  color: var(--color-muted);
}
.headline {
  margin: 18px 0 0;
  max-width: 70ch;
  font-size: 17px;
  line-height: 1.5;
  color: var(--color-parchment);
  text-wrap: pretty;
}
.headline a {
  color: var(--color-gold-hi);
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--color-gold) 55%, transparent);
  text-underline-offset: 3px;
}
.headline a:hover { text-decoration-color: currentColor; }
.headline .quiet-tail { color: var(--color-muted); }
@media (max-width: 640px) {
  .page-head { padding: 18px 0 14px; }
  .page-head::after { margin-top: 14px; }
  .page-title-wrap { gap: 12px; }
  .page-title { font-size: 23px; }
  .page-seal { width: 44px; height: 44px; outline-offset: -4px; }
  .page-seal .ico, .page-seal .page-title-ico { width: 22px; height: 22px; }
  .page-seal .ws-badge { font-size: 19px; }
  .headline { margin-top: 12px; font-size: 15.5px; }
}
.crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 13.5px; color: var(--color-muted); margin-bottom: 12px; }

/* Workspace tabs (desktop) */
.st-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  border-bottom: 1px solid var(--color-sand-hi);
  margin-bottom: 26px;
}
.st-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px 11px;
  color: var(--color-muted);
  font-size: 14.5px;
  font-weight: 500;
  text-decoration: none;
  transition: color 140ms;
}
.st-tab > :not(.st-mark) { position: relative; }
.st-tab:hover { color: var(--color-parchment); text-decoration: none; }
.st-tab.on { color: var(--color-gold-hi); font-weight: 600; }
.st-mark {
  position: absolute;
  inset: 0 0 -1px;
  border: 1px solid var(--color-sand-hi);
  border-top: 3px solid var(--gold-bar);
  border-bottom-color: var(--stone-b);
  background: linear-gradient(180deg, var(--stone-a), var(--stone-b));
}
.st-label { position: relative; }

/* Section head: label, diamond, fading rule */
.sect-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: var(--gap-sect) 0 14px;
}
.sect-head:first-child, .page-head + .sect-head { margin-top: 4px; }
.sect-label {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  font: 600 16px/1.2 var(--font-display);
  letter-spacing: 0.02em;
  color: var(--color-parchment);
}
.sect-label .ico { color: var(--color-gold); }
.sect-rule {
  position: relative;
  flex: 1;
  height: 1px;
  background: linear-gradient(90deg, var(--color-sand-hi), transparent);
}
.sect-rule::before {
  content: "";
  position: absolute;
  left: 0;
  top: -3px;
  width: 7px;
  height: 7px;
  background: var(--color-sand-hi);
  transform: rotate(45deg);
}

/* Board: 8/4 split on a desktop */
.board {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}
@media (min-width: 1100px) {
  .board { grid-template-columns: minmax(0, 8fr) minmax(0, 4.4fr); }
}
.board-col { display: flex; flex-direction: column; gap: 24px; min-width: 0; }
.board-col > * { min-width: 0; }

/* 6. Stone panels */
.panel {
  background: linear-gradient(180deg, var(--stone-a), var(--stone-b) 180px);
  border: 1px solid var(--color-sand);
  box-shadow: inset 0 1px 0 var(--lip), inset 0 -1px 0 var(--cut), 0 12px 28px -14px var(--shadow);
  padding: var(--pad-card);
}
.panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  min-height: 34px;
  padding-bottom: 12px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--color-sand);
  box-shadow: 0 1px 0 var(--lip-soft);
}
.panel-title {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  font: 600 16px/1.25 var(--font-display);
  letter-spacing: 0.01em;
  color: var(--color-parchment);
}
.panel-title .ico { color: var(--color-gold); }
.panel > .empty { border: 0; background: transparent; padding: 8px 2px; }
.panel-count { font-size: 13px; color: var(--color-muted); }

/* StateMark (distinct shape, tone and word) */
.sm {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--tone, var(--color-idle));
  font-size: 13.5px;
  font-weight: 600;
  white-space: nowrap;
}
.sm-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  font-size: 12px;
  font-weight: 700;
  font-family: var(--font-mono);
  color: var(--tone, var(--color-idle));
  border: 1px solid color-mix(in srgb, var(--tone, var(--color-idle)) 50%, transparent);
  background: color-mix(in srgb, var(--tone, var(--color-idle)) 12%, var(--stone-b));
}

/* 7. Buttons */
.act-btn, .act-btn-quiet, .act-btn-confirm, .act-btn-danger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: var(--tap);
  padding: 6px 14px;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.25;
  cursor: pointer;
  text-decoration: none;
  white-space: nowrap;
  box-shadow: inset 0 1px 0 var(--lip), 0 1px 0 var(--cut);
  transition: background-color 140ms, border-color 140ms, color 140ms, transform 90ms;
}
.act-btn:hover, .act-btn-quiet:hover, .act-btn-confirm:hover, .act-btn-danger:hover { text-decoration: none; }
.act-btn:active, .act-btn-quiet:active, .act-btn-danger:active { transform: translateY(1px); }
.act-btn {
  background-color: color-mix(in srgb, var(--color-gold) 14%, var(--stone-b));
  color: var(--color-gold-hi);
  border: 1px solid var(--color-gold);
}
.act-btn:hover { background-color: color-mix(in srgb, var(--color-gold) 26%, var(--stone-b)); }
.act-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.act-btn-quiet {
  background-color: var(--color-surface);
  color: var(--color-parchment);
  border: 1px solid var(--color-sand);
  font-weight: 500;
}
.act-btn-quiet:hover { border-color: var(--color-sand-hi); background-color: var(--color-raised); }
.act-btn-quiet:disabled { opacity: 0.5; cursor: not-allowed; }
.act-btn-danger {
  background-color: color-mix(in srgb, var(--color-bad) 7%, var(--stone-b));
  color: var(--color-bad);
  border: 1px solid var(--color-blood);
}
.act-btn-danger:hover { background-color: color-mix(in srgb, var(--color-bad) 16%, var(--stone-b)); }
.act-btn-danger:disabled { opacity: 0.5; cursor: not-allowed; }
.act-btn-confirm {
  background-color: color-mix(in srgb, var(--color-ok) 20%, var(--stone-b));
  color: var(--color-parchment);
  border: 1px solid var(--color-ok);
}
.act-btn-confirm:hover { background-color: color-mix(in srgb, var(--color-ok) 30%, var(--stone-b)); }
.act-btn-confirm:disabled { opacity: 0.48; cursor: not-allowed; }

/* Hold to confirm: the fill slides in behind the label with a lit leading edge */
[data-hold-confirm] {
  position: relative;
  overflow: hidden;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  touch-action: manipulation;
  --hold-ink: var(--color-ok);
}
.act-btn-danger[data-hold-confirm] { --hold-ink: var(--color-bad); }
[data-hold-confirm]::before {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, color-mix(in srgb, var(--hold-ink) 50%, transparent) calc(100% - 3px), var(--hold-ink) calc(100% - 3px));
  transform: translateX(-101%);
  transition: transform 220ms var(--ease);
  pointer-events: none;
}
[data-hold-confirm].is-holding::before { transition: transform var(--hold-ms, 1000ms) linear; transform: none; }
[data-hold-confirm].is-confirmed::before { transition: none; transform: none; background: color-mix(in srgb, var(--hold-ink) 62%, transparent); }
.hold-label {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
/* A thumb covers the button, so the card edge shows the same progress */
.att::before, .approve-card::before {
  content: "";
  position: absolute;
  z-index: 1;
  inset: -1px -1px auto;
  height: 4px;
  background: var(--hold-ink, var(--color-ok));
  transform: scaleX(0);
  transform-origin: 0 50%;
  transition: transform 220ms var(--ease);
  pointer-events: none;
}
.hold-active::before { transform: none; transition: transform var(--hold-ms, 1000ms) linear; }

/* 8. Attention cards: a wall niche with its light, then the facts, then the decision */
.att-list { display: flex; flex-direction: column; gap: 12px; }
.att-list > .approve-card { margin-bottom: 0; }
.att-list + .board { margin-top: 28px; }
.att {
  position: relative;
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr) auto;
  background: linear-gradient(180deg, var(--stone-a), var(--stone-b));
  border: 1px solid var(--color-sand);
  box-shadow: inset 0 1px 0 var(--lip), 0 8px 20px -12px var(--shadow);
  transition: border-color 160ms;
}
.att:hover { border-color: var(--color-sand-hi); }
.att-niche {
  grid-row: 1 / span 2;
  display: grid;
  justify-items: center;
  align-content: start;
  padding-top: 17px;
  color: var(--tone, var(--color-wait));
  background:
    radial-gradient(46px 60px at 50% 26px, color-mix(in srgb, var(--tone, var(--color-wait)) 30%, transparent), transparent),
    var(--niche);
  border-right: 1px solid var(--color-sand);
}
.att-body { min-width: 0; padding: 14px 16px; }
.att-lead { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; font-size: 13px; }
.att-sub { color: var(--color-muted); overflow-wrap: anywhere; }
.att-title { margin: 3px 0 0; font-size: 16.5px; font-weight: 600; line-height: 1.35; color: var(--color-parchment); text-wrap: pretty; }
.att-text { margin: 6px 0 0; max-width: 72ch; font-size: 14.5px; line-height: 1.5; color: var(--color-parchment); white-space: pre-line; overflow-wrap: anywhere; }
.att-note { margin: 4px 0 0; font-size: 13.5px; color: var(--color-muted); overflow-wrap: anywhere; }
.att-act { padding: 14px 14px 0 0; }
.att-foot { grid-column: 2 / -1; border-top: 1px solid var(--line-soft); }
.att-foot > summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 42px;
  padding: 0 16px;
  cursor: pointer;
  color: var(--color-gold-hi);
  font-size: 14px;
  font-weight: 600;
  list-style: none;
}
.att-foot > summary:hover { background: color-mix(in srgb, var(--color-raised) 60%, transparent); }
.att-foot > .decide { padding: 2px 16px 16px; }
.att-foot-open > .decide { padding-top: 14px; }

/* Decision controls, shared by the overview fold and the Approvals page */
.decide { display: flex; flex-direction: column; gap: 10px; }
.decide-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.decide input[type="text"] { width: 100%; }
.note-fold > summary { list-style: none; }
.note-fold[open] { flex: 1 1 100%; }
.note-fold[open] > summary { display: none; }
.decide .status-msg { margin-top: 0; }

/* Disclosure chevrons */
summary::-webkit-details-marker { display: none; }
.att-foot > summary::after, .fold > summary::after, .ws-adopt-fold > summary::after, .repo-fold > summary::after {
  content: "";
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  margin: -4px 4px 0 10px;
  border: solid currentColor;
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
  transition: transform 180ms var(--ease);
}
[open] > summary::after { transform: translateY(4px) rotate(225deg); }

@media (max-width: 640px) {
  .att { grid-template-columns: 44px minmax(0, 1fr); }
  .att-niche { grid-row: 1; padding-top: 14px; }
  .att-body { padding: 12px; }
  .att-act { display: none; }
  .att-foot { grid-column: 1 / -1; border-top-color: var(--color-sand); }
  .att-foot > summary { min-height: 48px; padding: 0 12px; }
  .att-foot > .decide { padding: 2px 12px 12px; }
  .att-foot-open > .decide { padding-top: 12px; }
  .decide-row > * { flex: 1 1 0; }
  .decide-row > .approve-btn-primary { flex: 1 1 100%; }
  .note-fold > summary { width: 100%; }
  .approve-bar { margin-top: 12px; padding-left: 12px; }
  .approve-bar-text .small { display: none; }
}

/* Workspace badge */
.ws-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid var(--color-sand);
  background: var(--niche);
  color: var(--color-gold-hi);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  flex-shrink: 0;
}
.ws-badge.mono { font-size: 11px; }

/* 9. Tables. In a narrow column, on a phone or a desktop, each row becomes a compact card. */
.tbl-wrap { container-type: inline-size; overflow-x: auto; scrollbar-width: thin; }
.tbl { width: 100%; border-collapse: collapse; font-size: 14px; }
.tbl th {
  text-align: left;
  padding: 6px 12px 8px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--color-muted);
  border-bottom: 1px solid var(--color-sand);
  white-space: nowrap;
}
.tbl td { padding: var(--pad-row); border-bottom: 1px solid var(--line-soft); vertical-align: middle; }
.tbl th:first-child, .tbl td:first-child { padding-left: 4px; }
.tbl th:last-child, .tbl td:last-child { padding-right: 4px; }
.tbl tbody tr:last-child td { border-bottom: 0; }
.tbl tbody tr { transition: background-color 120ms; }
.tbl tbody tr:hover { background-color: color-mix(in srgb, var(--color-raised) 55%, transparent); }
.btn-group { display: flex; flex-wrap: wrap; gap: 6px; }
.nowrap, time { white-space: nowrap; }
.cell-entity { display: inline-flex; align-items: center; gap: 9px; font-weight: 600; color: var(--color-parchment); min-width: 0; }
.cell-entity .ico { color: var(--color-gold); }
.cell-entity .sm .ico { color: inherit; }
.cell-entity a { color: var(--color-parchment); overflow-wrap: break-word; }
.cell-entity a:hover { color: var(--color-gold-hi); }
.cell-sub { margin-top: 2px; overflow-wrap: anywhere; }
.ws-slug-sub { overflow-wrap: anywhere; }
@media (max-width: 640px) {
  .col-hide-sm { display: none; }
  .tbl th, .tbl td { padding: 9px 6px; }
  /* The name column holds its longest word. The health text wraps first. */
  .tbl-ws th, .tbl-ws td { padding-inline: 4px; }
  .tbl-ws td:first-child { width: 44%; }
  .tbl-ws td > .sm { white-space: normal; }
  .panel { padding: 14px 12px; }
  .board, .board-col { gap: 16px; }
  .sect-head { margin: 26px 0 12px; }
}
@container (max-width: 560px) {
  .tbl-cards, .tbl-cards tbody { display: block; width: 100%; }
  .tbl-cards thead { display: none; }
  .tbl-cards tbody tr {
    display: flex;
    flex-wrap: wrap;
    gap: 9px 12px;
    padding: 13px 0;
    border-bottom: 1px solid var(--color-sand);
  }
  .tbl-cards tbody tr:first-child { padding-top: 2px; }
  .tbl-cards tbody tr:last-child { border-bottom: 0; padding-bottom: 2px; }
  .tbl-cards tbody tr:hover { background: transparent; }
  .tbl.tbl-cards tbody td {
    flex: 1 1 calc(50% - 6px);
    min-width: 0;
    padding: 0;
    border: 0;
    overflow-wrap: anywhere;
  }
  .tbl.tbl-cards tbody td::before {
    content: attr(data-label);
    display: block;
    font: 500 12px/1.4 var(--font-sans);
    color: var(--color-muted);
  }
  .tbl.tbl-cards tbody td.cell-primary { order: -2; flex: 1 1 56%; }
  .tbl.tbl-cards tbody td.cell-primary::before { display: none; }
  .tbl.tbl-cards tbody td.cell-state { order: -1; flex: 0 0 auto; }
  .tbl.tbl-cards tbody td.cell-state::before { display: none; }
  .tbl.tbl-cards tbody td.cell-actions { flex: 1 1 100%; }
  .tbl.tbl-cards tbody td.cell-actions::before { display: none; }
  .tbl.tbl-cards tbody td:empty { display: none; }
  .tbl-cards .btn-group > button { flex: 1 1 auto; padding-inline: 8px; font-size: 13px; }
}

/* FactsTable */
.facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  margin: 0;
  font-size: 14px;
}
.facts dt, .facts dd { margin: 0; padding: 7px 0; border-bottom: 1px solid var(--line-soft); }
.facts dt { padding-right: 20px; color: var(--color-muted); }
.facts dd { min-width: 0; color: var(--color-parchment); overflow-wrap: anywhere; }
.facts .sm { align-items: flex-start; white-space: normal; }
.facts .sm .ico { margin-top: 3px; }
.facts dt:last-of-type, .facts dd:last-of-type { border-bottom: 0; }
@media (max-width: 640px) {
  .facts { grid-template-columns: minmax(92px, max-content) minmax(0, 1fr); }
  .facts dt { max-width: 148px; padding-right: 14px; }
}

/* 10. Milestones */
.ms-list { display: flex; flex-direction: column; }
.ms-row {
  display: grid;
  grid-template-columns: 3.2rem minmax(0, 1fr) auto;
  gap: 4px 14px;
  align-items: center;
  padding: 12px 8px 12px 4px;
  border-bottom: 1px solid var(--line-soft);
  color: var(--color-parchment);
  text-decoration: none;
  transition: background-color 120ms;
}
.ms-row:last-child { border-bottom: 0; }
.ms-row:hover { background: color-mix(in srgb, var(--color-raised) 60%, transparent); text-decoration: none; }
.ms-num { font: 600 16px/1.2 var(--font-display); color: var(--color-gold-hi); white-space: nowrap; }
.ms-title { font-weight: 600; font-size: 15px; color: var(--color-parchment); }
.ms-row:hover .ms-title { color: var(--color-gold-hi); }
.ms-sum { font-size: 13.5px; color: var(--color-muted); margin-top: 1px; }
.ms-list-compact .ms-sum { display: none; }
.ms-list-compact .ms-row { grid-template-columns: 2.6rem minmax(0, 1fr); }
.ms-list-compact .ms-right { grid-column: 2; }
@media (max-width: 640px) {
  .ms-row { grid-template-columns: 2.6rem minmax(0, 1fr); align-items: start; padding: 13px 0; }
  .ms-row .ms-right { grid-column: 2; margin-top: 4px; }
  .ms-row .ms-sum { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .ms-list-compact .ms-sum { display: none; }
}
.prog { display: inline-flex; align-items: center; gap: 9px; font-family: var(--font-mono); font-size: 13px; color: var(--color-muted); }
.prog-bar {
  appearance: none;
  -webkit-appearance: none;
  width: 96px;
  height: 9px;
  padding: 1px;
  border: 1px solid var(--color-sand-hi);
  background: var(--track);
}
.prog-bar::-webkit-progress-bar { background: transparent; }
.prog-bar::-webkit-progress-value { background: linear-gradient(180deg, var(--color-gold-hi), var(--gold-bar)); }
.prog-bar::-moz-progress-bar { background: linear-gradient(180deg, var(--color-gold-hi), var(--gold-bar)); }

.ms-summary {
  --corner-tone: var(--color-gold);
  padding: 20px 22px;
  background: linear-gradient(180deg, var(--stone-a), var(--stone-b));
  border: 1px solid var(--color-sand-hi);
  box-shadow: inset 0 1px 0 var(--lip), 0 12px 28px -14px var(--shadow);
}
.ms-summary-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin-bottom: 10px; }
.ms-summary-head .ms-num { font-size: 20px; }
.ms-summary-text { margin: 0; font-size: 17px; line-height: 1.55; max-width: 70ch; text-wrap: pretty; }
@media (max-width: 640px) {
  .ms-summary { padding: 14px; }
  .ms-summary-text { font-size: 16px; }
}

/* Folds for specs, README and worklogs */
.fold { border: 1px solid var(--color-sand); background: var(--stone-b); margin-bottom: 8px; box-shadow: inset 0 1px 0 var(--lip-soft); }
.fold > summary {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 46px;
  padding: 9px 12px 9px 14px;
  cursor: pointer;
  list-style: none;
  font-weight: 600;
  transition: background-color 120ms;
}
.fold > summary > :first-child { flex: 1; min-width: 0; display: inline-flex; align-items: center; gap: 9px; }
.fold > summary:hover { background: var(--color-raised); }
.fold > summary::after { margin-left: auto; color: var(--color-muted); }
.fold-body { padding: 14px; border-top: 1px solid var(--line-soft); }
.check-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
.check-row { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 11px; align-items: start; font-size: 14.5px; }
.check-row > .sm { margin-top: 3px; }
.check-cmd { margin: 5px 0 0; font-size: 13px; color: var(--color-muted); background: var(--niche); padding: 6px 9px; border: 1px solid var(--line-soft); overflow-x: auto; }
@media (max-width: 640px) {
  .fold > summary .prog-bar { width: 52px; }
  .fold-body { padding: 12px; }
  .check-cmd { white-space: pre-wrap; overflow-wrap: anywhere; }
}

/* Safe AST Markdown */
.md { font-size: 14.5px; line-height: 1.6; color: var(--color-parchment); max-width: 74ch; }
.md h1, .md h2, .md h3, .md h4 { font-family: var(--font-display); font-weight: 600; margin: 18px 0 6px; }
.md h1 { font-size: 20px; }
.md h2 { font-size: 17.5px; }
.md h3, .md h4 { font-size: 16px; }
.md p { margin: 8px 0; }
.md > :first-child { margin-top: 0; }
.md > :last-child { margin-bottom: 0; }
.md ul, .md ol { margin: 8px 0; padding-left: 20px; }
.md li { margin: 4px 0; }
.md li::marker { color: var(--color-gold); }
.md code, .small code, .ws-banner-warn code { background: var(--niche); padding: 1px 5px; border: 1px solid var(--line-soft); font-size: 0.92em; overflow-wrap: anywhere; }
.md pre { background: var(--niche); padding: 12px 14px; border: 1px solid var(--color-sand); overflow-x: auto; font-size: 13px; }
.md pre code { border: 0; padding: 0; background: transparent; }
.md table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 13.5px; }
.md th, .md td { border: 1px solid var(--color-sand); padding: 6px 9px; text-align: left; }
.md th { background: var(--color-raised); }

/* Empty state */
.empty {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 18px 16px;
  color: var(--color-muted);
  border: 1px dashed var(--color-sand);
  background: color-mix(in srgb, var(--stone-b) 60%, transparent);
  font-size: 14.5px;
}
.empty .ico { color: var(--color-sand-hi); }
.empty-msg { flex: 1; }

/* 11. Forms */
.form-grid { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; }
.field { display: flex; flex-direction: column; gap: 5px; flex: 1 1 170px; min-width: 0; }
.field label, .ws-field > span { font-size: 13px; font-weight: 500; color: var(--color-muted); }
.form-grid > .status-msg, .form-grid > .approve-actions, .form-grid > .approve-hint { flex: 1 1 100%; margin-top: 0; }
.sql-box { width: 100%; min-height: 92px; font-family: var(--font-mono); font-size: 13.5px; resize: vertical; }
.chip-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
.chip {
  min-height: var(--tap);
  padding: 6px 12px;
  background: var(--color-surface);
  border: 1px solid var(--color-sand);
  color: var(--color-parchment);
  font-size: 13.5px;
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms, color 140ms, background-color 140ms;
}
.chip:hover { border-color: var(--color-gold); color: var(--color-gold-hi); }
.chip.on { border-color: var(--color-gold); color: var(--color-gold-hi); background: color-mix(in srgb, var(--color-gold) 14%, var(--stone-b)); }
.ws-filter-bar { margin-bottom: 18px; }
.ws-filter-input { width: min(460px, 100%); }
.prov-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 18px;
  padding: 10px 12px;
  background: var(--niche);
  border: 1px solid var(--line-soft);
  font-size: 13.5px;
  margin-bottom: 12px;
}
.status-msg { margin-top: 10px; font-size: 14px; color: var(--color-muted); }
.status-msg:empty { display: none; }
.status-msg.ok { color: var(--color-ok); }
.status-msg.err { color: var(--color-bad); }
.pk-notice, .ws-banner-warn {
  padding: 10px 12px;
  background: color-mix(in srgb, var(--color-wait) 11%, var(--stone-b));
  border: 1px solid color-mix(in srgb, var(--color-wait) 65%, var(--color-sand));
  font-size: 14px;
  line-height: 1.45;
}
.pk-notice { margin-top: 12px; }
.pk-notice strong { color: var(--color-gold-hi); }
@media (max-width: 640px) {
  .form-grid { flex-direction: column; align-items: stretch; }
  .form-grid .field { flex: 1 1 auto; width: 100%; }
  .form-grid > button { width: 100%; min-height: 48px; }
  input, select, textarea { font-size: 16px; width: 100%; }
  .sql-box { font-size: 16px; }
}

/* 12. Milestone Finder */
dialog.finder-dlg {
  width: min(700px, 94vw);
  max-height: 82dvh;
  margin-top: 9dvh;
  padding: 0;
  overflow: hidden;
  background: var(--stone-b);
  color: var(--color-parchment);
  border: 1px solid var(--color-gold);
  outline: 1px solid var(--color-sand);
  outline-offset: 3px;
  box-shadow: 0 30px 80px var(--shadow);
}
dialog.finder-dlg::backdrop { background: var(--scrim); }
.finder-top { display: flex; align-items: center; gap: 10px; padding: 10px 10px 10px 16px; border-bottom: 1px solid var(--color-sand); background: var(--niche); }
.finder-top > .ico { color: var(--color-gold); }
.finder-input { flex: 1; min-width: 0; border: 0; background: transparent; font-size: 17px; padding: 4px; }
.finder-input:focus { box-shadow: none; border: 0; }
.finder-input::-webkit-search-cancel-button { display: none; }
.finder-results { max-height: 58dvh; overflow-y: auto; overscroll-behavior: contain; padding: 8px 0; }
.finder-group { padding: 10px 16px 4px; font: 600 13.5px/1.3 var(--font-display); color: var(--color-muted); }
.finder-item {
  display: grid;
  grid-template-columns: 3rem minmax(0, 1fr) auto;
  gap: 2px 12px;
  align-items: center;
  padding: 9px 16px;
  color: var(--color-parchment);
}
.finder-item:hover { text-decoration: none; background: color-mix(in srgb, var(--color-raised) 60%, transparent); }
.finder-item.active { background: var(--color-raised); box-shadow: inset 3px 0 0 var(--gold-bar); }
.finder-foot { display: flex; justify-content: space-between; gap: 8px; padding: 9px 16px; border-top: 1px solid var(--line-soft); font-size: 13px; color: var(--color-muted); background: var(--niche); }
@media (max-width: 640px) {
  dialog.finder-dlg { width: calc(100vw - 16px); max-width: none; max-height: calc(100dvh - 16px); margin: 8px auto; }
  .finder-results { max-height: calc(100dvh - 136px); }
  .finder-item { grid-template-columns: 2.6rem minmax(0, 1fr); padding: 11px 12px; align-items: start; }
  .finder-item .finder-ws { grid-column: 2; font-size: 13px; }
  .finder-item .ms-sum { display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
  .finder-keys { display: none; }
}

/* 13. Djinn chat */
.dj-head-right { display: inline-flex; align-items: center; gap: 12px; }
.dj-chat-panel { display: flex; flex-direction: column; gap: 12px; }
.dj-chat-panel .panel-head { margin-bottom: 0; }
.dj-thread { display: flex; flex-direction: column; gap: 12px; max-height: 440px; overflow-y: auto; padding: 4px 4px 8px 0; scrollbar-width: thin; scrollbar-color: var(--color-sand) transparent; }
.dj-thread-tall { min-height: 240px; max-height: 60dvh; }
.dj-welcome { padding: 16px; background: var(--niche); border: 1px solid var(--color-sand); }
.dj-welcome-head { display: flex; align-items: center; gap: 9px; margin-bottom: 8px; color: var(--color-gold-hi); font-size: 15px; }
.dj-turn { padding: 11px 14px 12px; background: var(--niche); border: 1px solid var(--line-soft); }
.dj-turn-djinn { align-self: stretch; }
.dj-turn-operator {
  align-self: flex-end;
  max-width: min(84%, 58ch);
  background: color-mix(in srgb, var(--color-gold) 13%, var(--stone-b));
  border-color: color-mix(in srgb, var(--color-gold) 45%, var(--color-sand));
}
.dj-turn-head { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin-bottom: 5px; }
.dj-turn-role { display: inline-flex; align-items: center; gap: 7px; font-weight: 600; font-size: 13.5px; color: var(--color-gold-hi); }
.dj-turn-body { white-space: pre-wrap; word-break: break-word; font-size: 14.5px; line-height: 1.55; }
.dj-turn-body-md { white-space: normal; }
.dj-turn-meta { margin-top: 9px; font-size: 12.5px; color: var(--color-faint); }
.dj-thinking { color: var(--color-gold-hi); border-style: dashed; border-color: var(--color-sand-hi); }
.dj-composer { display: flex; flex-direction: column; background: var(--niche); border: 1px solid var(--color-sand-hi); transition: border-color 140ms, box-shadow 140ms; }
.dj-composer:focus-within { border-color: var(--color-gold); box-shadow: 0 0 0 1px var(--color-gold); }
.dj-composer-ws { padding: 8px; border-bottom: 1px solid var(--line-soft); }
.dj-composer-ws select { width: 100%; }
.dj-composer-input { width: 100%; min-height: 54px; max-height: 180px; padding: 11px 12px; border: 0; background: transparent; resize: none; font-size: 15px; line-height: 1.45; }
.dj-composer-input:focus, .dj-branch-input:focus { box-shadow: none; border: 0; }
.dj-branch-row { display: flex; align-items: center; gap: 8px; padding: 4px 6px 4px 12px; border-top: 1px solid var(--line-soft); color: var(--color-muted); }
.dj-branch-input { flex: 1; min-width: 0; border: 0; background: transparent; padding: 4px 6px; font-family: var(--font-mono); font-size: 13.5px; }
.dj-composer-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px; border-top: 1px solid var(--line-soft); }
.dj-composer-tools, .dj-composer-submit { display: inline-flex; align-items: center; gap: 12px; }
.dj-composer-submit { margin-left: auto; }
.dj-inline-msg { margin-top: 0; }
.dj-pill-btn { display: inline-flex; align-items: center; gap: 6px; min-height: var(--tap); padding: 4px 11px; background: transparent; color: var(--color-muted); border: 1px solid var(--color-sand); font-size: 13.5px; cursor: pointer; }
.dj-pill-btn:hover, .dj-pill-btn.active { border-color: var(--color-gold); color: var(--color-gold-hi); }
.dj-roster { display: flex; flex-direction: column; }
.dj-roster-item { padding: 12px 0; border-bottom: 1px solid var(--line-soft); }
.dj-roster-item:first-child { padding-top: 0; }
.dj-roster-item:last-child { border-bottom: 0; padding-bottom: 0; }
.dj-roster-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.dj-roster-top .cell-entity { align-items: flex-start; }
.dj-roster-top .cell-entity .ico { margin-top: 4px; }
.dj-roster-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 2px 10px; margin-top: 5px; }
.dj-roster-meta > span { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
.dj-rail-fold { margin: 0; border: 0; background: transparent; box-shadow: none; }
.dj-rail-fold > summary { padding: 0 2px; }
.dj-rail-fold > .fold-body { padding: 14px 0 0; }
.dj-preview { padding: 12px 14px; background: var(--niche); border: 1px solid var(--line-soft); }
@media (max-width: 640px) {
  .dj-thread-tall { min-height: 200px; max-height: clamp(220px, 100dvh - 540px, 54dvh); }
  .dj-chat-panel:has(.dj-composer-ws) .dj-thread-tall { max-height: clamp(200px, 100dvh - 635px, 54dvh); }
  /* The composer stays in reach above the tab bar while the thread is on screen. */
  .dj-chat-panel .dj-composer {
    position: sticky;
    z-index: 2;
    bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom) + 14px);
    box-shadow: 0 -10px 20px -8px var(--shadow);
  }
  .dj-chat-panel .dj-composer:focus-within { box-shadow: 0 0 0 1px var(--color-gold), 0 -10px 20px -8px var(--shadow); }
  .dj-turn-operator { max-width: 92%; }
  .dj-composer-input, .dj-branch-input { font-size: 16px; }
}

/* Worker repositories */
.repo-fold > summary { display: inline-flex; align-items: center; min-height: 28px; cursor: pointer; color: var(--color-gold-hi); font-weight: 600; list-style: none; }
@media (pointer: coarse) {
  .repo-fold > summary { min-height: 44px; }
}
.repo-list { margin-top: 6px; padding: 8px 10px; background: var(--niche); border: 1px solid var(--line-soft); color: var(--color-muted); line-height: 1.5; max-height: 180px; overflow-y: auto; }

/* Workspace adoption */
.ws-adopt-section { border-top: 1px solid var(--color-sand); margin-top: 6px; padding-top: 8px; display: flex; flex-direction: column; gap: 6px; }
.adopt-link-card { padding: 12px; border: 1px solid var(--color-gold); background: var(--niche); display: flex; flex-direction: column; gap: 6px; }
.adopt-link-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.badge-tag { display: inline-block; padding: 2px 8px; font-size: 12.5px; font-weight: 600; border: 1px solid var(--color-gold); color: var(--color-gold-hi); background: color-mix(in srgb, var(--color-gold) 10%, transparent); }
.badge-tag-ok { border-color: var(--color-ok); color: var(--color-ok); background: color-mix(in srgb, var(--color-ok) 10%, transparent); }
.ws-adopt-fold > summary { display: flex; align-items: center; justify-content: space-between; min-height: var(--tap); cursor: pointer; color: var(--color-gold-hi); font-weight: 600; font-size: 14px; list-style: none; }
.ws-adopt-body { margin: 4px 0 8px; display: flex; flex-direction: column; gap: 8px; }
.ws-adopt-filter { width: 100%; }
.ws-adopt-list { max-height: 260px; overflow-y: auto; border: 1px solid var(--line-soft); background: var(--niche); }
.ws-adopt-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 8px 8px 12px; border-bottom: 1px solid var(--line-soft); }
.ws-adopt-row:last-child { border-bottom: 0; }
.ws-adopt-meta { min-width: 0; overflow-wrap: anywhere; }
.ws-create-form { margin: 6px 0 8px; display: flex; flex-direction: column; gap: 12px; }
.ws-create-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
.ws-field { display: flex; flex-direction: column; gap: 5px; }
.ws-create-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }

/* 14. Approvals (/v2/ui/approve) */
.approve-col { max-width: 860px; }
.approve-card {
  --corner-tone: var(--color-gold);
  padding: 20px;
  margin-bottom: 16px;
  border: 1px solid var(--color-gold);
  background: radial-gradient(420px 200px at 50% -40px, var(--torch), transparent), linear-gradient(180deg, var(--stone-a), var(--stone-b));
  box-shadow: inset 0 1px 0 var(--lip), 0 14px 34px -14px var(--shadow);
}
.approve-card-done {
  --corner-tone: var(--color-ok);
  border-color: var(--color-ok);
  background: linear-gradient(180deg, color-mix(in srgb, var(--color-ok) 13%, var(--stone-a)), var(--stone-b));
}
.approve-card-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-bottom: 12px; }
.approve-card-title { display: flex; align-items: center; gap: 10px; margin: 0 0 10px; font: 600 21px/1.25 var(--font-display); color: var(--color-parchment); text-wrap: balance; }
.approve-card-title .ico { color: var(--color-gold-hi); }
.approve-card-done .approve-card-title .ico { color: var(--color-ok); }
.approve-hint { margin: 10px 0 0; font-size: 13.5px; color: var(--color-muted); }
.handoff-code {
  display: inline-block;
  padding: 3px 12px;
  border: 1px solid var(--color-gold);
  background: var(--niche);
  color: var(--color-gold-hi);
  font-family: var(--font-mono);
  font-size: 22px;
  letter-spacing: 0.12em;
}
.code-input { font-family: var(--font-mono); font-size: 20px; letter-spacing: 0.12em; text-transform: uppercase; }
.code-input::placeholder { text-transform: none; letter-spacing: 0.04em; font-size: 16px; }
.approve-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 16px; }
.approve-btn-primary { min-width: 250px; min-height: 48px; padding-inline: 22px; font-size: 16px; white-space: normal; text-wrap: balance; }
.approve-body-box { margin: 12px 0 0; padding: 12px 14px; border: 1px solid var(--line-soft); background: var(--niche); font-size: 15px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
@media (max-width: 640px) {
  .approve-card { padding: 16px 14px; }
  .approve-card-title { font-size: 19px; }
  .approve-btn-primary { width: 100%; min-width: 0; min-height: 58px; padding-inline: 12px; font-size: 16.5px; }
  .approve-actions > :not(.approve-btn-primary) { flex: 1 1 0; }
}

/* 15. Utilities */
.mono { font-family: var(--font-mono); font-size: 0.93em; }
.muted { color: var(--color-muted); }
.small { font-size: 13.5px; }
.block { display: block; }
.mt-0 { margin-top: 0; }
.mt-6 { margin-top: 6px; }
.mt-10 { margin-top: 10px; }
.mt-14 { margin-top: 14px; }
.mb-0 { margin-bottom: 0; }
.mb-14 { margin-bottom: 14px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

/* 16. Motion. Every rule here explains a state or a change of place. */
@media (prefers-reduced-motion: no-preference) {
  @view-transition { navigation: auto; }

  .flame { transform-box: fill-box; transform-origin: 50% 100%; }
  .mo-flame .flame { animation: flame 2.6s ease-in-out infinite; }
  .att-list > :nth-child(2n) .flame { animation-delay: -1.1s; }
  .att-list > :nth-child(3n) .flame { animation-delay: -1.9s; }
  .mo-pulse > .ico { animation: pulse 2s ease-in-out infinite; }
  .sse-dot.off, .dj-thinking { animation: pulse 1.4s ease-in-out infinite; }
  .sse-dot.beat { animation: beat 900ms var(--ease); }

  .att-list > *, .board-col > .panel, .approve-card { animation: rise 320ms var(--ease) backwards; }
  .att-list > :nth-child(2), .board-col > .panel:nth-child(2) { animation-delay: 45ms; }
  .att-list > :nth-child(3), .board-col > .panel:nth-child(3) { animation-delay: 90ms; }
  .att-list > :nth-child(n + 4), .board-col > .panel:nth-child(n + 4) { animation-delay: 130ms; }
  .approve-card-done .approve-card-title .ico { animation: stamp 380ms 120ms var(--ease) backwards; }
  .is-resolved { animation: settle 340ms 260ms ease-in forwards; }

  dialog.finder-dlg[open] { animation: drop 200ms var(--ease); }
  dialog.finder-dlg[open]::backdrop { animation: fade 200ms; }

  .mbar { view-transition-name: mbar; }
  .tabbar { view-transition-name: tabbar; }
  .tab-mark { view-transition-name: tab-mark; }
  .st-mark { view-transition-name: st-mark; }
  ::view-transition-old(root) { animation: fade 110ms reverse both; }
  ::view-transition-new(root) { animation: fade 180ms both; }
  ::view-transition-old(mbar), ::view-transition-old(tabbar) { display: none; }
  ::view-transition-new(mbar), ::view-transition-new(tabbar) { animation: none; }
  ::view-transition-group(tab-mark), ::view-transition-group(st-mark) { animation-duration: 240ms; animation-timing-function: var(--ease); }
}
@media (prefers-reduced-motion: no-preference) and (min-width: 1024px) {
  .rail { view-transition-name: rail; }
  .rail-mark { view-transition-name: rail-mark; }
  ::view-transition-old(rail) { display: none; }
  ::view-transition-new(rail) { animation: none; }
  ::view-transition-group(rail-mark) { animation-duration: 240ms; animation-timing-function: var(--ease); }
}
@media (prefers-reduced-motion: reduce) {
  /* The hold fill stays: it is the only sign of how long to press. */
  *, ::before, ::after { animation: none !important; }
  .rail, .rail.open, .rail-scrim, .live-bar { transition: none; }
  .act-btn:active, .act-btn-quiet:active, .act-btn-danger:active { transform: none; }
}
@keyframes flame {
  0%, 100% { transform: none; opacity: 1; }
  22% { transform: scale(0.94, 1.06) skewX(3deg); opacity: 0.88; }
  47% { transform: scale(1.03, 0.94) skewX(-3deg); opacity: 1; }
  71% { transform: scale(0.97, 1.03) skewX(1.5deg); opacity: 0.92; }
}
@keyframes pulse { 50% { opacity: 0.45; } }
@keyframes beat { 30% { transform: rotate(45deg) scale(1.9); background: var(--flame); } }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } }
@keyframes drop { from { opacity: 0; transform: translateY(-10px); } }
@keyframes fade { from { opacity: 0; } }
@keyframes stamp { from { opacity: 0; transform: scale(2.1) rotate(-14deg); } }
@keyframes settle { to { opacity: 0; transform: scale(0.985); } }

/* Chrome visibility, last so it wins over the base display rules */
@media (min-width: 1024px) {
  .tabbar, .rail-close-btn { display: none; }
}
@media (max-width: 1023px) {
  .rail .finder-trigger, .hide-mobile, .st-tabs { display: none; }
}
`;
