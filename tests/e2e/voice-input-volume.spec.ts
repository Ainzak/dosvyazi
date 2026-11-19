import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { audioSettings, joinVoice, closeSettings } from './workspace-navigation';

async function setup(page: Page) {
  await page.goto('/register');
  await page.getByLabel('Display name', { exact: true }).fill('Input volume owner');
  await page.getByLabel('Email address', { exact: true }).fill(`input-volume-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('Synthetic input volume 42');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Input volume owner.' })).toBeVisible();
  await page.goto('/communities');
  await page.getByLabel('Community name', { exact: true }).fill('Input volume crew');
  await page.getByRole('button', { name: 'Create community', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Input volume crew', exact: true })).toBeVisible();
}
const dock = (page: Page) => page.getByRole('region', { name: 'Voice controls', exact: true });
const slider = (page: Page) => page.getByRole('slider', { name: 'Input volume', exact: true });
/** Loudest meter reading over ~2 s: the fake microphone is a repeating tone, so peaks are what we compare. */
async function peak(page: Page) {
  const meter = page.getByRole('meter', { name: 'Microphone level', exact: true });
  let best = -100;
  for (let i = 0; i < 20; i++) { best = Math.max(best, Number(await meter.getAttribute('aria-valuenow') ?? await meter.evaluate(element => (element as HTMLMeterElement).value))); await page.waitForTimeout(100); }
  return best;
}

test('input volume scales the outgoing microphone, is limited, persists per device and keeps browser processing', async ({ page, context }) => {
  test.setTimeout(90_000);
  await context.grantPermissions(['microphone']);
  await setup(page);
  await joinVoice(page);
  await expect(dock(page)).toContainText('Connected · Muted', { timeout: 20_000 });
  await closeSettings(page); await page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
  await expect(dock(page)).toContainText('Microphone on', { timeout: 15_000 });
  await audioSettings(page);
  await expect(slider(page)).toHaveValue('100');
  const normal = await peak(page);
  expect(normal).toBeGreaterThan(-45);

  // Silence at 0 %: the microphone stays on but nothing audible is sent.
  await slider(page).fill('0');
  await expect(dock(page)).toContainText('Microphone on', { timeout: 15_000 });
  await expect.poll(() => peak(page), { timeout: 10_000 }).toBeLessThan(-55);

  // Compare within our chain (browser auto gain drifts between capture paths), below the limiter:
  // halving the volume (50 % → 25 %) is about 6 dB quieter; whole-dB readings of a pulsing tone after
  // browser auto gain vary by a few dB, so the check is "clearly quieter, roughly proportional".
  await slider(page).fill('50');
  await expect.poll(() => peak(page), { timeout: 10_000 }).toBeGreaterThan(-50);
  const half = await peak(page);
  await slider(page).fill('25');
  await expect.poll(async () => half - await peak(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(3.5);
  expect(half - await peak(page)).toBeLessThan(10);
  await slider(page).fill('100');
  await expect.poll(() => peak(page), { timeout: 10_000 }).toBeGreaterThan(half);
  const full = await peak(page);

  // Boost never makes it quieter, and the limiter keeps it below full scale. The fake tone is already
  // loud, so at 200 % the limiter, not the gain, decides the level.
  await slider(page).fill('200');
  await expect.poll(() => peak(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(full - 1.5);
  expect(await peak(page)).toBeLessThan(-0.5);

  // The browser noise-suppression toggle still works on our chain and the mic stays on.
  const suppression = page.getByRole('checkbox', { name: 'Noise suppression', exact: true });
  const before = await suppression.isChecked();
  await suppression.setChecked(!before);
  await expect(dock(page)).toContainText('Microphone on', { timeout: 15_000 });
  await expect(suppression).toBeChecked({ checked: !before });
  await expect(page.getByRole('alert')).toHaveCount(0);

  // Saved for this input device.
  expect(await page.evaluate(() => localStorage.getItem('dosvyazi-input-gain:default'))).toBe('200');
  await closeSettings(page); await page.getByRole('button', { name: 'Leave voice', exact: true }).click();
  await expect(dock(page)).toHaveCount(0, { timeout: 15_000 });
  await page.reload();
  await joinVoice(page);
  await expect(dock(page)).toContainText('Connected', { timeout: 20_000 });
  await audioSettings(page);
  await expect(slider(page)).toHaveValue('200');
});
