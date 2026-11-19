import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { clickJoinVoice, closeSettings, settingsSection, viewVoiceChannel, workspaceLink } from './workspace-navigation';

type ShellCall = { cmd: string; binding: { code: string; ctrl: boolean; alt: boolean; shift: boolean } | null };
declare global { interface Window { __shellCalls: ShellCall[]; __shellRefuses: boolean; __heartbeat?: ReturnType<typeof setInterval>; __sampler?: ReturnType<typeof setInterval>; __dropped: boolean } }

/** Stands in for the Tauri shell: records `set_push_to_talk` calls; key events are dispatched by the test. */
async function emulateDesktopShell(page: Page) {
  await page.addInitScript(() => {
    window.__shellCalls = []; window.__shellRefuses = false;
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { invoke: async (cmd: string, args?: { binding?: ShellCall['binding'] }) => {
      window.__shellCalls.push({ cmd, binding: args?.binding ?? null });
      return !window.__shellRefuses && args?.binding != null;
    } } });
  });
}
const native = (page: Page, detail: unknown) => page.evaluate(value => { window.dispatchEvent(new CustomEvent('dosvyazi:native-ptt', { detail: value })); }, detail);
const holdGlobally = (page: Page) => page.evaluate(() => {
  window.dispatchEvent(new CustomEvent('dosvyazi:native-ptt', { detail: { pressed: true } }));
  window.__heartbeat = setInterval(() => window.dispatchEvent(new CustomEvent('dosvyazi:native-ptt', { detail: { pressed: true } })), 250);
});
const stopHeartbeat = (page: Page) => page.evaluate(() => clearInterval(window.__heartbeat));
const lastBinding = (page: Page) => page.evaluate(() => window.__shellCalls.at(-1)?.binding ?? null);
const setHidden = (page: Page, hidden: boolean) => page.evaluate(value => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

test('desktop global push-to-talk holds through blur and hidden window, times out and ignores typing', async ({ page }) => {
  test.setTimeout(90_000);
  await emulateDesktopShell(page);
  await page.goto('/register');
  await page.getByLabel('Display name', { exact: true }).fill('Global talk owner');
  await page.getByLabel('Email address', { exact: true }).fill(`native-ptt-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('Synthetic global talk 42');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Global talk owner.' })).toBeVisible();
  await workspaceLink(page, 'Communities');
  await page.getByLabel('Community name', { exact: true }).fill('Global talk crew');
  await page.getByRole('button', { name: 'Create community', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Global talk crew', exact: true })).toBeVisible();
  await viewVoiceChannel(page);
  await clickJoinVoice(page);
  const dock = page.getByRole('region', { name: 'Voice controls', exact: true });
  await expect(dock).toContainText('Connected · Muted', { timeout: 20_000 });
  // Continuous mode: nothing is watched outside the window.
  expect(await lastBinding(page)).toBeNull();

  const panel = page.locator('#voice-settings');
  await dock.getByRole('button', { name: 'Audio and sharing settings', exact: true }).click();
  await panel.getByRole('checkbox', { name: 'Hold to transmit microphone audio', exact: true }).check();
  await expect(panel.getByRole('checkbox', { name: 'Hold to transmit microphone audio', exact: true })).toBeEnabled();
  await settingsSection(page, 'Keybinds');
  await expect(panel.getByText('also works while another program, such as a game, is in focus')).toBeVisible();
  await closeSettings(page);
  await expect.poll(() => lastBinding(page)).toEqual({ code: 'KeyV', ctrl: false, alt: false, shift: false });

  const talking = page.getByRole('button', { name: 'Mute microphone', exact: true });
  const hold = dock.getByRole('button', { name: 'Hold to talk', exact: true });
  // The shell owns the key: the in-window keydown does not start a second, competing hold.
  await hold.focus(); await page.keyboard.down('KeyV');
  await page.waitForTimeout(300); await expect(hold).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.up('KeyV');

  // Held in a game: the window loses focus and is minimized, the heartbeat keeps the microphone open.
  await holdGlobally(page);
  await expect(talking).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  // Sample every 10 ms: even a brief drop that the next heartbeat would repair is a cut in speech.
  await page.evaluate(() => {
    window.__dropped = false;
    window.__sampler = setInterval(() => { const button = [...document.querySelectorAll('button')].find(element => element.textContent?.trim() === 'Hold to talk'); if (button?.getAttribute('aria-pressed') !== 'true') window.__dropped = true; }, 10);
  });
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await setHidden(page, true);
  await page.waitForTimeout(1600);
  expect(await page.evaluate(() => { clearInterval(window.__sampler); return window.__dropped; })).toBe(false);
  await expect(talking).toHaveAttribute('aria-pressed', 'true');
  await stopHeartbeat(page); await native(page, { pressed: false });
  await expect(hold).toHaveAttribute('aria-pressed', 'false');
  // Pressed while already minimized (the usual case in a game) also talks.
  await native(page, { pressed: true });
  await expect(talking).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await native(page, { pressed: false }); await expect(hold).toHaveAttribute('aria-pressed', 'false');
  await setHidden(page, false);

  // A stalled shell (no heartbeat, no release) closes the microphone by itself.
  await native(page, { pressed: true });
  await expect(talking).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expect(hold).toHaveAttribute('aria-pressed', 'false', { timeout: 2500 });

  // Malformed events never open the microphone.
  for (const detail of [null, {}, { pressed: 'true' }, { pressed: 1 }]) await native(page, detail);
  await page.waitForTimeout(300); await expect(hold).toHaveAttribute('aria-pressed', 'false');

  // Typing in this window is not talking; the held key starts talking once the text field loses focus.
  await workspaceLink(page, 'general');
  const draft = page.getByLabel('Message', { exact: true }); await draft.focus();
  await holdGlobally(page);
  await page.waitForTimeout(600); await expect(hold).toHaveAttribute('aria-pressed', 'false');
  await dock.getByRole('link').focus();
  await expect(talking).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await stopHeartbeat(page); await native(page, { pressed: false });
  await expect(hold).toHaveAttribute('aria-pressed', 'false');

  // If the shell refuses the key (rate limit, unsupported key), the in-window shortcut keeps working.
  await page.evaluate(() => { window.__shellRefuses = true; });
  await dock.getByRole('button', { name: 'Audio and sharing settings', exact: true }).click();
  await settingsSection(page, 'Keybinds');
  const talk = panel.getByLabel('Push-to-talk shortcut', { exact: true });
  await talk.click(); await talk.press('Shift+KeyV'); await expect(talk).toHaveValue('Shift + V');
  await closeSettings(page);
  await expect.poll(() => lastBinding(page)).toEqual({ code: 'KeyV', ctrl: false, alt: false, shift: true });
  await native(page, { pressed: true });
  await page.waitForTimeout(300); await expect(hold).toHaveAttribute('aria-pressed', 'false');
  await hold.focus(); await page.keyboard.down('Shift'); await page.keyboard.down('KeyV');
  await expect(talking).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await page.keyboard.up('KeyV'); await page.keyboard.up('Shift');
  await expect(hold).toHaveAttribute('aria-pressed', 'false');

  // Leaving voice stops the watch.
  await dock.getByRole('button', { name: 'Leave voice', exact: true }).click();
  await expect(dock).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(() => lastBinding(page)).toBeNull();
});
