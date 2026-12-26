// Renders the share cards with headless Chromium, so the text on them is set
// by a browser and stays crisp. Run from client/:
//   node og/render-og.mjs            every card
//   node og/render-og.mjs streamers  only the files whose name has the word
//
// vem.html is the /vem card and needs network for Google Fonts, like the site
// itself. share.html is the default card and the /streamers one, and reads its
// fonts and captures from this repo. The jam card is drawn by
// scripts/og-image/.
/* global document, console, process */
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { chromium } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "public", "images");

const CARDS = [
  ["vem.html?lang=pt-BR", "og-vem.png"],
  ["vem.html?lang=en", "og-vem-en.png"],
  ["vem.html?lang=es", "og-vem-es.png"],
  ["share.html?card=product&lang=pt-BR", "og-image.jpg"],
  ["share.html?card=product&lang=en", "og-image-en.jpg"],
  ["share.html?card=streamers&lang=pt-BR", "og-streamers.jpg"],
  ["share.html?card=streamers&lang=en", "og-streamers-en.jpg"],
  ["share.html?card=streamers&lang=es", "og-streamers-es.jpg"],
];
const only = process.argv[2] ?? "";

const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
    deviceScaleFactor: 1,
  });
  for (const [source, file] of CARDS.filter(([, name]) => name.includes(only))) {
    await page.goto(`file://${join(here, source)}`);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode())));
    await page.screenshot({
      path: join(out, file),
      ...(file.endsWith(".jpg") ? { type: "jpeg", quality: 90 } : {}),
    });
    console.log(`wrote public/images/${file}`);
  }
} finally {
  await browser.close();
}
