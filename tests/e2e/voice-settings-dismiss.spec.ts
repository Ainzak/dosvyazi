import { expect, test } from '@playwright/test';
import { workspaceLink, clickJoinVoice, viewVoiceChannel, settingsSection, userSettings } from './workspace-navigation';

test('full-screen settings open from the call and the gear, close by Esc or button and keep choices', async ({ page }, info) => {
  test.setTimeout(90_000);
  const mobile = info.project.name === 'mobile';
  await page.goto('/register');
  await page.getByLabel('Display name', { exact: true }).fill('Settings owner');
  await page.getByLabel('Email address', { exact: true }).fill(`dismiss-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('Synthetic settings owner 42');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Settings owner.' })).toBeVisible();
  const panel = page.locator('#voice-settings');
  const heading = (name: string) => panel.getByRole('heading', { level: 2, name, exact: true });
  const close = panel.getByRole('button', { name: 'Close settings', exact: true });

  // Outside voice: the gear opens settings; voice pages explain what needs a call and offer a mic test.
  await userSettings(page);
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
  const closeBounds = await close.boundingBox();
  expect(closeBounds?.width).toBe(mobile ? 44 : 36);
  expect(closeBounds?.height).toBe(closeBounds?.width);
  if (mobile) await expect(panel.getByRole('navigation', { name: 'Settings categories', exact: true })).toBeVisible();
  else await expect(heading('My account')).toBeVisible();
  await settingsSection(page, 'Voice & Video');
  await expect(panel.getByRole('note')).toContainText('Join a voice channel or call');
  const ptt = panel.getByRole('checkbox', { name: 'Push to Talk', exact: true });
  await ptt.check(); await expect(ptt).toBeChecked();
  await ptt.uncheck(); await expect(ptt).not.toBeChecked();
  await settingsSection(page, 'Appearance');
  await panel.getByRole('button', { name: 'Graphite', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('graphite');
  await page.screenshot({ path: info.outputPath('settings-appearance.png') });
  // A link inside settings navigates and closes them.
  if (mobile) await panel.getByRole('button', { name: 'Back to settings', exact: true }).click();
  await panel.getByRole('link', { name: 'About this build', exact: true }).click();
  await expect(page).toHaveURL(/\/about$/); await expect(panel).toBeHidden();

  await workspaceLink(page, 'Communities');
  await page.getByLabel('Community name', { exact: true }).fill('Dismiss crew');
  await page.getByRole('button', { name: 'Create community', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Dismiss crew', exact: true })).toBeVisible();
  await viewVoiceChannel(page);
  await clickJoinVoice(page);
  const dock = page.getByRole('region', { name: 'Voice controls', exact: true });
  await expect(dock).toContainText('Connected · Muted', { timeout: 20_000 });
  await workspaceLink(page, 'general');
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('Retained settings dismissal draft');

  // In a call, the sliders button opens Voice & Video directly.
  const toggle = dock.getByRole('button', { name: 'Audio and sharing settings', exact: true });
  await toggle.click(); await expect(heading('Voice & Video')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByRole('checkbox', { name: 'Push to Talk', exact: true })).toBeEnabled();
  await expect(panel.getByRole('slider', { name: 'Input volume', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('settings-voice.png') });
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden(); await expect(toggle).toBeFocused(); await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(draft).toHaveValue('Retained settings dismissal draft');

  // Choices persist across reopening.
  await toggle.click(); await settingsSection(page, 'Streaming');
  await panel.getByRole('checkbox', { name: 'Include screen audio when available', exact: true }).check();
  await panel.getByRole('checkbox', { name: 'Include screen audio when available', exact: true }).press('Escape');
  await expect(panel).toBeHidden(); await expect(toggle).toBeFocused();
  await toggle.click(); await settingsSection(page, 'Streaming');
  await expect(panel.getByRole('checkbox', { name: 'Include screen audio when available', exact: true })).toBeChecked();

  // Escape while recording a shortcut cancels the recording only.
  await settingsSection(page, 'Keybinds');
  const talk = panel.getByLabel('Push-to-talk shortcut', { exact: true });
  await talk.click(); await expect(talk).toHaveValue('Press a key combination…');
  await talk.press('Escape'); await expect(talk).toHaveValue('V'); await expect(panel).toBeVisible();
  await page.screenshot({ path: info.outputPath('settings-keybinds.png') });
  await close.click();
  await expect(panel).toBeHidden(); await expect(toggle).toBeFocused();
  // Nested widgets that stop bubbling don't block Esc (the dialog closes natively).
  await toggle.click(); await expect(heading('Voice & Video')).toBeVisible();
  await panel.evaluate(element => element.addEventListener('keydown', event => event.stopPropagation()));
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden(); await expect(toggle).toBeFocused();
  await expect(dock).toContainText('Connected · Muted');
  await dock.getByRole('button', { name: 'Leave voice', exact: true }).click();
  await expect(dock).toHaveCount(0, { timeout: 15_000 });
  await expect(panel).toBeHidden();
});
