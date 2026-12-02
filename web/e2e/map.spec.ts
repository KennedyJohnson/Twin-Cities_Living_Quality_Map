import { test, expect } from '@playwright/test';

test('homepage loads with map, search, and legend', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByPlaceholder(/search for an address/i)).toBeVisible();
  await expect(page.locator('.leaflet-container')).toBeVisible();
  await expect(page.getByRole('button', { name: /Map layers/ })).toBeVisible();
  await expect(page.getByLabel('Color districts by')).toBeVisible();

  // District boundaries should render as SVG paths once GeoJSON loads.
  await expect(page.locator('.leaflet-container path').first()).toBeVisible({ timeout: 15000 });
});

test('clicking a district shows details in the sidebar', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByText('Click a district on the map to view details')).toBeVisible();

  // District polygons are drawn on a canvas (no DOM paths), so click at a
  // district's name label - the labels are non-interactive DOM markers that
  // pass clicks through to the map underneath.
  const label = page.locator('.district-name-label').first();
  await expect(label).toBeVisible({ timeout: 15000 });
  const box = await label.boundingBox();
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

  await expect(page.getByText('Scores by category', { exact: false })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText(/Population:/)).toBeVisible();
});

test('changing the score selector updates the legend title', async ({ page }) => {
  await page.goto('/');

  const select = page.getByLabel('Color districts by');
  await expect(select).toBeVisible();

  const legendTitle = page.locator('.legend-title').first();
  await expect(legendTitle).toHaveText('Overall Living Quality Score');

  await select.selectOption('safety');
  await expect(legendTitle).toHaveText('Safety & Health');
});

const clickLabel = async (page: import('@playwright/test').Page, i: number) => {
  const labels = page.locator('.district-name-label');
  await expect(labels.nth(i)).toBeVisible({ timeout: 15000 });
  const box = await labels.nth(i).boundingBox();
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
};

test('weights in the URL hash apply on load', async ({ page }) => {
  await page.goto('/#weights=safety:10,opportunity:0,amenities:0,transportation:0,affordability:0');

  await expect(page.getByRole('button', { name: /your weights on/ })).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: /Find Your Match/ }).click();
  await expect(page.getByLabel('Safety & Health weight')).toHaveValue('10');
  await expect(page.getByLabel('Opportunity weight')).toHaveValue('0');
});

test('moving a weight slider updates the hash, reset clears it', async ({ page }) => {
  await page.goto('/');

  await page.getByRole('button', { name: /Find Your Match/ }).click();
  const slider = page.getByLabel('Transportation weight');
  await slider.focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(slider).toHaveValue('2');
  await expect.poll(() => page.evaluate(() => window.location.hash)).toContain('transportation:2');

  await page.getByRole('button', { name: 'Reset to equal weights' }).click();
  await expect(slider).toHaveValue('5');
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('');
});

test('one dropdown colors by a score or a Census metric', async ({ page }) => {
  await page.goto('/');
  const select = page.getByLabel('Color districts by');
  await select.selectOption('median_household_income');
  await expect(page.locator('.legend-title').first()).toHaveText('Median Household Income');
  await expect.poll(() => page.evaluate(() => window.location.search)).toContain('color=median_household_income');
  await select.selectOption('health_score');
  await expect.poll(() => page.evaluate(() => window.location.search)).toBe('');
});

test('selected district is written to and restored from the URL', async ({ page }) => {
  await page.goto('/');
  await clickLabel(page, 0);
  await expect(page.getByText('Scores by category', { exact: false })).toBeVisible({ timeout: 10000 });
  await expect.poll(() => page.evaluate(() => window.location.search)).toMatch(/[?&]d=\d+/);
  const name = await page.locator('.district-title').innerText();

  const url = page.url();
  await page.goto('about:blank');
  await page.goto(url);
  await expect(page.locator('.district-title')).toHaveText(name, { timeout: 15000 });
});

test('a district link shows its rank', async ({ page }) => {
  await page.goto('/?d=101');
  await expect(page.getByText(/#\d+ of 28/).first()).toBeVisible({ timeout: 15000 });
});

test('compare mode: pick a second district, Deselect all exits compare', async ({ page }) => {
  await page.goto('/');

  await clickLabel(page, 0);
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByRole('button', { name: /Click another district/ })).toBeVisible();
  await clickLabel(page, 1);
  await expect(page.getByRole('button', { name: 'Exit compare' }).first()).toBeVisible({ timeout: 10000 });
  await expect(page.getByText(/^vs /).first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.location.search)).toMatch(/vs=\d+/);

  await page.getByRole('button', { name: 'Deselect all' }).click();
  await expect(page.getByRole('button', { name: 'Exit compare' })).toHaveCount(0);
  await expect(page.getByText(/^vs /)).toHaveCount(0);
});

test('clicking inside the selected district scores that spot', async ({ page }) => {
  await page.goto('/');
  await clickLabel(page, 0);
  await expect(page.getByText(/Click anywhere inside/)).toBeVisible({ timeout: 10000 });
  // Let the zoom-to-district animation settle, then click the same district
  // again: now a 1-mile radius score at that spot.
  await page.waitForTimeout(1500);
  await clickLabel(page, 0);
  await expect(page.locator('.district-subtitle')).toContainText('1-mile radius', { timeout: 20000 });
  await expect.poll(() => page.evaluate(() => window.location.search), { timeout: 20000 }).toMatch(/at=/);
});

test('/data-sources redirects to the Methods page', async ({ page }) => {
  await page.goto('/data-sources');
  await expect(page).toHaveURL(/\/about/);
  await expect(page.locator('#data-sources')).toBeVisible();
});
