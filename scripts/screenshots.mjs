// Takes the README screenshots from the standalone demo (invented data) and fails on page errors.
// Run inside the Playwright image, e.g.:
//   docker run --rm -v "$PWD":/w -w /w mcr.microsoft.com/playwright:v1.49.1-noble \
//     sh -c "npm i --no-save --prefix /tmp/pw playwright@1.49.1 && NODE_PATH=/tmp/pw/node_modules node scripts/screenshots.mjs"
// Requires `pnpm build --demo` first (node scripts/build.mjs --demo).
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.NODE_PATH ? path.join(process.env.NODE_PATH, "playwright") : "playwright");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = process.env.OUT ?? path.join(root, "docs/screenshots");
const port = 4178;
const server = spawn(process.execPath, [path.join(root, "scripts/serve-demo.mjs"), String(port)], { stdio: "inherit" });
await new Promise((r) => setTimeout(r, 600));

const shots = [
  { name: "company-day", q: "a3d-time=day", w: 1440, h: 900 },
  { name: "ticket-journey", q: "a3d-time=day&ticket=ACME-101", w: 1440, h: 900 },
  { name: "agent-panel", q: "a3d-time=dusk&agent=c-acme-a8", w: 1440, h: 900 },
  { name: "company-night", q: "a3d-time=night", w: 1440, h: 900 },
  { name: "valley", q: "a3d-time=day&company=valley", w: 1440, h: 900 },
  { name: "mobile", q: "a3d-time=day&ticket=ACME-102", w: 390, h: 844 },
];

const only = process.env.SHOTS ? new Set(process.env.SHOTS.split(",")) : null;
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const errors = [];
try {
  for (const s of shots) {
    if (only && !only.has(s.name)) continue;
    const page = await browser.newPage({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 1, locale: s.name === "mobile" ? "es-ES" : "en-US" });
    page.on("pageerror", (e) => errors.push(`${s.name}: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && errors.push(`${s.name}: console: ${m.text()}`));
    await page.goto(`http://localhost:${port}/?a3d-freeze=1&a3d-quality=${s.name === "mobile" ? "low" : "high"}&${s.q}`);
    await page.waitForSelector(s.name === "valley" ? ".lb-company" : ".lb-zone", { timeout: 60_000 });
    if (s.q.includes("ticket=")) await page.waitForSelector(".panel .timeline, .panel .muted", { timeout: 30_000 });
    if (s.q.includes("agent=")) await page.waitForSelector(".panel .rows", { timeout: 30_000 });
    // Let the camera settle and the models stream in (software GL is slow).
    await page.waitForTimeout(9000);
    await page.screenshot({ path: path.join(out, `${s.name}.jpg`), type: "jpeg", quality: 82 });
    console.log("shot", s.name);
    await page.close();
  }
} finally {
  await browser.close();
  server.kill();
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
