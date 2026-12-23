import { expect, test, type Page } from "@playwright/test";

/**
 * THE PHONE MENU of the new look (`docs/DESIGN.md`, "The phone"), without the
 * bottom tabs: servers and channels in one menu, and Back that closes it.
 * What is worth a browser here is the history: the router and our own entry
 * share it, and jsdom has neither.
 */
const API = process.env.E2E_API_URL ?? "http://localhost:3101";

test("servers and channels are one menu, and Back stays on the channel picked", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const suffix = `phone-menu-${Date.now().toString(36)}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer dev-local-token:${suffix}`,
  };
  const call = async (method: string, path: string, body?: unknown) =>
    (
      await fetch(`${API}${path}`, { method, headers, body: body && JSON.stringify(body) })
    ).json();
  const now = new Date().toISOString();
  await call("POST", "/api/me/age-check", { dateOfBirth: "1990-01-01" });
  await call("PATCH", "/api/me/preferences", { onboardedAt: now, firstRunDismissedAt: now });
  const first = await call("POST", "/api/servers", { name: "Alpha room" });
  const second = await call("POST", "/api/servers", { name: "Beta room" });

  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page: Page = await context.newPage();
  await page.addInitScript((s) => {
    localStorage.setItem("pqp:dev-user-suffix", s);
    localStorage.setItem("pqp-appearance", "pqp");
  }, suffix);
  const textOf = (made: { channels: { id: string; type: string }[] }) =>
    made.channels.find((one) => one.type === "text")!.id;
  await page.goto(`/app/server/${first.server.id}/channel/${textOf(first)}?lang=en`);

  const shell = page.locator("[data-phone-menu]");
  const rail = page.locator('nav[data-frame="rail"]');
  const button = page.getByRole("button", { name: /^Open servers and channels/ });
  await expect(button).toBeVisible({ timeout: 30_000 });
  await expect(rail).toBeHidden();
  const width = await page.locator("main").evaluate((el) => el.getBoundingClientRect().width);
  expect(width).toBe(390);

  await button.tap();
  await expect(shell).toHaveAttribute("data-phone-menu", "open");
  await expect(page.locator("main")).toHaveAttribute("inert", "");
  await page.goBack();
  await expect(shell).toHaveAttribute("data-phone-menu", "closed");
  await expect(page).toHaveURL(new RegExp(textOf(first)));

  // Server, then channel, in the same menu.
  await button.tap();
  await rail.getByRole("button", { name: /Beta room/ }).tap();
  await expect(page).toHaveURL(new RegExp(textOf(second)));
  await expect(shell).toHaveAttribute("data-phone-menu", "open");
  await page.locator('aside [aria-current="page"]').first().tap();
  await expect(shell).toHaveAttribute("data-phone-menu", "closed");
  // The entry under the menu's was written before the server changed.
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(new RegExp(textOf(second)));
  await context.close();
});
