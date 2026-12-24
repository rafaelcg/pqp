// Renders the public jam site's share card, jam-template.html, to
// client/public/images/og-jam.png (pt-BR) and og-jam-en.png:
//
//   pnpm --filter @pqp/client og:image
//
// The default card, the /streamers one and /vem's are drawn by og/render-og.mjs.
// Fonts come from client/src/assets/fonts. Needs a Playwright Chromium
// (`pnpm --filter @pqp/client exec playwright install chromium`).
import { chromium } from "@playwright/test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, "../../public/images");
const template = pathToFileURL(resolve(here, "jam-template.html")).href;

// PNG, because it is flat opaque shapes and a JPEG's ringing is visible on them
// at thumbnail size.
const targets = [
  { lang: "pt", file: "og-jam.png" },
  { lang: "en", file: "og-jam-en.png" },
];

const browser = await chromium.launch();
try {
  for (const { lang, file } of targets) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
    await page.goto(`${template}?lang=${lang}`, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: resolve(out, file),
      type: "png",
      clip: { x: 0, y: 0, width: 1200, height: 630 },
    });
    await page.close();
    console.log("wrote", file);
  }
} finally {
  await browser.close();
}
