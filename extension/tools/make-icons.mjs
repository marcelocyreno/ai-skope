/**
 * Draws the AI Skope icon at every size it is asked for.
 *
 * The mark is the reticle the product is built on, in the aim colour, on a
 * graphite tile. The tile is what lets it sit on any toolbar, light or dark,
 * and gives it the weight of its neighbours in the Dock; the bare reticle it
 * replaces was thin lines on nothing.
 *
 * One geometry does not survive 16px, so each size has its own: heavier and
 * simpler when small, with the lens detail coming in as there is room for it.
 *
 *     node tools/make-icons.mjs
 *
 * Chromium is the renderer because the tests already bring it.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const EXT = join(here, "../icons");
const DESIGN = join(here, "../../design/icons");

/** In a 100-unit tile. `from`/`to` are where a tick starts and ends, from the centre. */
const SMALL = { ring: 21, stroke: 11, dot: 0, from: 21, to: 41, tick: 11 };
const MEDIUM = { ring: 21.5, stroke: 8, dot: 6, from: 21, to: 40, tick: 8 };
const LARGE = { ring: 23.5, stroke: 7, dot: 5.5, from: 23.5, to: 38.5, tick: 7, lens: true };
const geometry = (px) => (px <= 20 ? SMALL : px <= 48 ? MEDIUM : LARGE);

/**
 * `margin` is the empty border, as a share of the canvas. In the browser the
 * tile nearly fills it; macOS wants 100 of 1024 on each side, or the icon
 * stands taller than the rest of the Dock.
 */
function svg(px, { margin, shadow = false }) {
  const g = geometry(px);
  const scale = (1 - 2 * margin) / 100;
  // Written out rather than rotated: a rotated tick takes its gradient along,
  // and shows a seam where it meets the ring.
  const ticks = [[0, -1], [0, 1], [-1, 0], [1, 0]]
    .map(([x, y]) => `<path d="M${50 + x * g.from} ${50 + y * g.from}L${50 + x * g.to} ${50 + y * g.to}"/>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 1 1">
  <defs>
    <linearGradient id="tile" x2="0" y2="1"><stop stop-color="#39434F"/><stop offset="1" stop-color="#14181D"/></linearGradient>
    <linearGradient id="edge" x2="0" y2="1"><stop stop-color="#fff" stop-opacity=".34"/><stop offset=".5" stop-color="#fff" stop-opacity=".08"/><stop offset="1" stop-color="#fff" stop-opacity=".12"/></linearGradient>
    <linearGradient id="aim" gradientUnits="userSpaceOnUse" x1="50" y1="10" x2="50" y2="90"><stop stop-color="#FFC065"/><stop offset="1" stop-color="#E8830F"/></linearGradient>
    <radialGradient id="lens" cx=".5" cy=".3" r=".75"><stop stop-color="#4FA3B3" stop-opacity=".85"/><stop offset="1" stop-color="#0E1317" stop-opacity=".9"/></radialGradient>
    <filter id="drop" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="1.2" stdDeviation="1.3" flood-opacity=".35"/></filter>
  </defs>
  <g transform="translate(${margin} ${margin}) scale(${scale})">
    <rect width="100" height="100" rx="22.5" fill="url(#tile)"${shadow ? ' filter="url(#drop)"' : ""}/>
    <rect x=".6" y=".6" width="98.8" height="98.8" rx="21.9" fill="none" stroke="url(#edge)" stroke-width="1.2"/>
    ${g.lens ? `<circle cx="50" cy="50" r="${g.ring}" fill="url(#lens)"/>` : ""}
    <g fill="none" stroke="url(#aim)" stroke-linecap="${g.lens ? "round" : "butt"}">
      <g stroke-width="${g.tick}">${ticks}</g>
      <circle cx="50" cy="50" r="${g.ring}" stroke-width="${g.stroke}"/>
    </g>
    ${g.dot ? `<circle cx="50" cy="50" r="${g.dot}" fill="#FFC065"/>` : ""}
  </g>
</svg>`;
}

const browser = await chromium.launch();
const page = await browser.newPage();

async function png(px, options, file) {
  await page.setViewportSize({ width: px, height: px });
  await page.setContent(`<style>*{margin:0}svg{display:block}</style>${svg(px, options)}`);
  await page.screenshot({ path: file, omitBackground: true });
  console.log(file);
}

for (const px of [16, 32, 48, 128]) await png(px, { margin: px <= 48 ? 0 : 0.03 }, join(EXT, `icon${px}.png`));

const MAC = { margin: 100 / 1024, shadow: true };
writeFileSync(join(DESIGN, "app-icon.svg"), svg(1024, MAC));
if (process.platform === "darwin") {
  const work = mkdtempSync(join(tmpdir(), "skope-icon-"));
  const set = join(work, "AISkope.iconset");
  mkdirSync(set);
  for (const pt of [16, 32, 128, 256, 512]) {
    await png(pt, MAC, join(set, `icon_${pt}x${pt}.png`));
    await png(pt * 2, MAC, join(set, `icon_${pt}x${pt}@2x.png`));
  }
  execFileSync("iconutil", ["-c", "icns", set, "-o", join(DESIGN, "app-icon.icns")]);
  rmSync(work, { recursive: true });
}
await browser.close();
