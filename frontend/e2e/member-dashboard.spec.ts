import { expect, test, type Page } from "@playwright/test";

const PASSWORD = process.env.DEMO_PASSWORD ?? "YPGymDemo123!";

async function login(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/app/);
  // The URL changes before the app has re-checked the new session and re-mounted the page (header included),
  // so a click or a full page load straight away can be lost. The dashboard renders only after that check.
  await expect(page.getByTestId("member-gym")).toBeVisible();
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

for (const [email, gym] of [["memberdist1@ypgym.dev", "District 1"], ["memberdist11@ypgym.dev", "District 11"]] as const) {
  for (const [label, viewport] of [["390px", { width: 390, height: 844 }], ["1280px", { width: 1280, height: 900 }]] as const) {
    test(`dashboard for ${gym} at ${label}`, async ({ page }) => {
      const urls: string[] = [];
      page.on("request", (request) => urls.push(request.url()));
      await page.setViewportSize(viewport);
      await login(page, email);
      await expect(page.getByTestId("member-gym")).toHaveText(`YPGym ${gym}`);
      await expect(page.getByRole("heading", { name: "Live occupancy" })).toBeVisible();
      await expect(page.getByRole("tab")).toHaveCount(0);
      await expect(page.locator(".header-greeting")).toBeVisible({ visible: label === "1280px" });
      await expect(page.getByRole("heading", { name: `YPGym ${gym}'s Occupancy` })).toBeVisible();
      await expect(page.getByLabel("Rotating YPGym attendance QR code")).toBeVisible();
      await expect(page.getByText(/Refreshes in/)).toBeVisible();
      await expect(page.getByRole("link", { name: "Open full QR page" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Quick actions" })).toBeVisible();
      await expect(page.getByRole("link", { name: "QR code", exact: true })).toHaveCount(0);
      const other = gym === "District 1" ? "11" : "1";
      expect(urls.filter((url) => url.includes("gym_id"))).toEqual([]);
      void other;
      await noHorizontalScroll(page);
      await page.screenshot({ path: `test-results/dashboard-${gym.replace(" ", "")}-${label}.png`, fullPage: true });

      await page.getByRole("link", { name: "Open full QR page" }).click();
      await expect(page).toHaveURL(/\/app\/qr/);
      await expect(page.getByText(`Your gym: YPGym ${gym}`)).toBeVisible();
      await expect(page.getByRole("heading", { name: `YPGym ${gym}'s Occupancy` })).toBeVisible();
      await noHorizontalScroll(page);
      await page.screenshot({ path: `test-results/qr-${gym.replace(" ", "")}-${label}.png`, fullPage: true });
    });
  }
}

test("header bell opens the important notifications and closes with Escape", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, "memberdist1@ypgym.dev");
  const bell = page.locator(".header-notifications__button");
  await bell.click();
  await expect(page.getByRole("link", { name: "Open inbox" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: "Open inbox" })).toBeHidden();
  await expect(bell).toBeFocused();
  await noHorizontalScroll(page);
});

test("membership status shows on the profile and membership pages", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, "memberdist1@ypgym.dev");
  for (const path of ["/app/profile", "/memberships"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Membership status" })).toBeVisible();
    await noHorizontalScroll(page);
  }
});

test("the QR code changes when the token rotates", async ({ page }) => {
  let issued = 0;
  await page.route("**/attendance/qr-token/me", async (route) => {
    issued += 1;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ token: `rotating-token-${issued}`, issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 8_000).toISOString(), ttl_seconds: 8, membership_status: "active" }),
    });
  });
  await login(page, "memberdist1@ypgym.dev");
  const code = page.getByLabel("Rotating YPGym attendance QR code");
  await expect(code).toBeVisible();
  const first = await code.innerHTML();
  await expect.poll(async () => code.innerHTML(), { timeout: 15_000 }).not.toBe(first);
  expect(issued).toBeGreaterThanOrEqual(2);
});
