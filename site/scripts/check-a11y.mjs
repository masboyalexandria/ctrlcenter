// Accessibility check for the built documentation site (#887): every page in
// dist/ is audited with axe-core (WCAG 2.1 A and AA plus axe's best-practice
// rules, the same tags the app's smoke check uses in scripts/page-check.mjs)
// in both color schemes, and checked at a phone's width (390px) for sideways
// scrolling. Any violation fails the run, so a regression like the search
// button's label-content-name-mismatch can't land.
//
// Needs Playwright's Chromium: `npx playwright-core install chromium`
// (or CHROMIUM_PATH pointing at a Chromium binary). Run after `npm run build`.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"];
const BASE = "/ctrlcenter";
const dist = fileURLToPath(new URL("../dist/", import.meta.url));

if (!fs.existsSync(path.join(dist, "index.html"))) {
  console.error("No dist/ to check — run `npm run build` first.");
  process.exit(2);
}

const axeSource = fs.readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8"
);

// Every built page, as the path a visitor asks for.
const pages = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith(".html")) {
      const rel = path.relative(dist, full).split(path.sep).join("/");
      pages.push(rel === "index.html" ? "/" : rel.endsWith("/index.html") ? `/${rel.slice(0, -"index.html".length)}` : `/${rel}`);
    }
  }
};
walk(dist);
pages.sort();

const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon", ".xml": "application/xml", ".txt": "text/plain", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  if (urlPath === BASE) urlPath = `${BASE}/`;
  if (!urlPath.startsWith(`${BASE}/`)) {
    res.writeHead(404).end();
    return;
  }
  let file = path.join(dist, urlPath.slice(BASE.length));
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (!fs.existsSync(file)) file = path.join(dist, "404.html");
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
);
const failures = [];
try {
  for (const scheme of ["light", "dark"]) {
    const context = await browser.newContext({ colorScheme: scheme });
    const page = await context.newPage();
    for (const p of pages) {
      await page.goto(origin + BASE + p, { waitUntil: "load" });
      // Starlight follows the color scheme when no theme is stored; say so
      // plainly if a page ever stops doing that, or half the audit is a lie.
      const theme = await page.evaluate(() => document.documentElement.dataset.theme);
      if (theme !== scheme) failures.push(`${p} (${scheme}): page rendered with data-theme="${theme}"`);
      await page.addScriptTag({ content: axeSource });
      const violations = await page.evaluate(async (tags) => {
        const { violations } = await window.axe.run(document, {
          runOnly: { type: "tag", values: tags },
          resultTypes: ["violations"],
        });
        return violations.map((v) => ({
          id: v.id,
          nodes: v.nodes.map(
            (n) => `${n.target.join(" ")} — ${(n.any[0] ?? n.all[0] ?? n.none[0])?.message ?? v.help}`
          ),
        }));
      }, AXE_TAGS);
      for (const v of violations)
        failures.push(`${p} (${scheme}): a11y ${v.id} (${v.nodes.length}): ${v.nodes.slice(0, 3).join(" | ")}`);
    }
    await context.close();
  }

  // A phone's width: nothing may scroll sideways.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  for (const p of pages) {
    await page.goto(origin + BASE + p, { waitUntil: "load" });
    const over = await page.evaluate(() => {
      const el = document.documentElement;
      return el.scrollWidth - el.clientWidth;
    });
    if (over > 1) failures.push(`${p} (390px): page scrolls sideways by ${over}px`);
  }
  await context.close();
} finally {
  await browser.close();
  server.close();
}

if (failures.length > 0) {
  console.error(`✋ ${failures.length} accessibility failure(s):`);
  for (const f of failures) console.error(`   - ${f}`);
  process.exit(1);
}
console.log(`ok    ${pages.length} pages: no axe violations in light or dark, no sideways scroll at 390px`);
