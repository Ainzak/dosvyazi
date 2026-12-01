import { expect, test } from '@playwright/test';
import { closeSettings, closeWorkspaceNavigation, joinVoice, settingsSection, userSettings } from './workspace-navigation';

test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

test('voice actions play distinct local sounds and the setting survives reload', async ({ page }) => {
  const frequencies: number[] = [];
  await page.exposeFunction('captureVoiceTone', (frequency: number) => { frequencies.push(frequency); });
  await page.addInitScript(() => {
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when) {
      if (this.context.state === 'running')
        void (window as unknown as { captureVoiceTone: (frequency: number) => Promise<void> }).captureVoiceTone(this.frequency.value);
      start.call(this, when);
    };
  });
  await page.goto('/register');
  await page.getByLabel('Display name', { exact: true }).fill('Voice sounds tester');
  await page.getByLabel('Email address', { exact: true }).fill(`sounds-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('Synthetic voice sounds passphrase');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Voice sounds tester.' })).toBeVisible();
  await page.goto('/communities');
  await page.getByLabel('Community name', { exact: true }).fill('Voice sounds room');
  await page.getByRole('button', { name: 'Create community', exact: true }).click();
  await joinVoice(page);
  const enable = page.getByRole('button', { name: 'Enable microphone', exact: true });
  const mute = page.getByRole('button', { name: 'Mute microphone', exact: true });
  await expect.poll(() => frequencies.slice()).toEqual([480, 720]);
  await enable.click();
  await expect.poll(() => frequencies.slice()).toEqual([480, 720, 640, 840]);
  await mute.click();
  await expect.poll(() => frequencies.slice()).toEqual([480, 720, 640, 840, 640, 420]);
  await page.getByRole('button', { name: 'Leave voice', exact: true }).click();
  const expected = [480, 720, 640, 840, 640, 420, 720, 480];
  await expect.poll(() => frequencies.slice()).toEqual(expected);
  await userSettings(page);
  await settingsSection(page, 'Voice & Video');
  await page.getByRole('checkbox', { name: 'Voice activity sounds' }).uncheck();
  await page.reload();
  await userSettings(page);
  await settingsSection(page, 'Voice & Video');
  await expect(page.getByRole('checkbox', { name: 'Voice activity sounds' })).not.toBeChecked();
  await closeSettings(page);
  await closeWorkspaceNavigation(page);
  await joinVoice(page);
  await enable.click();
  await expect(mute).toBeEnabled();
  expect(frequencies).toEqual(expected);
});
