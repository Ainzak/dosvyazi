import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { clickJoinVoice, closeSettings, settingsSection, viewVoiceChannel, workspaceLink } from './workspace-navigation';

type ShellCall = { cmd: string; binding: { code: string; ctrl: boolean; alt: boolean; shift: boolean } | null; action?: string; revision?: number };
declare global { interface Window { __shellCalls: ShellCall[]; __shellRefuses: boolean; __heartbeat?: ReturnType<typeof setInterval>; __sampler?: ReturnType<typeof setInterval>; __dropped: boolean } }

/** Stands in for the Tauri shell. Tests send the events that the native watcher would produce. */
async function emulateDesktopShell(page: Page, legacy: boolean) {
  await page.addInitScript(legacy => {
    window.__shellCalls = []; window.__shellRefuses = false;
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { invoke: async (cmd: string, args?: Omit<ShellCall, 'cmd'>) => {
      if (legacy && cmd !== 'set_push_to_talk') throw new Error('Legacy shell');
      window.__shellCalls.push({ ...args, cmd, binding: args?.binding ?? null });
      return !window.__shellRefuses && args?.binding != null;
    } } });
  }, legacy);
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

async function joinDesktopVoice(page: Page) {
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
  return dock;
}

test('desktop global push-to-talk holds through blur and hidden window, times out and ignores typing', async ({ page }) => {
  test.setTimeout(90_000);
  await emulateDesktopShell(page, true);
  const dock = await joinDesktopVoice(page);
  // Continuous mode: nothing is watched outside the window.
  expect(await lastBinding(page)).toBeNull();

  const panel = page.locator('#voice-settings');
  await dock.getByRole('button', { name: 'Audio and sharing settings', exact: true }).click();
  await panel.getByRole('checkbox', { name: 'Push to Talk', exact: true }).check();
  await expect(panel.getByRole('checkbox', { name: 'Push to Talk', exact: true })).toBeEnabled();
  await settingsSection(page, 'Keybinds');
  await expect(panel.getByText('Updated Windows builds can use the active shortcut', { exact: false })).toBeVisible();
  await closeSettings(page);
  await expect.poll(() => lastBinding(page)).toEqual({ code: 'KeyV', ctrl: false, alt: false, shift: false });

  const talking = () => expect(dock).toContainText('Connected · Microphone on', { timeout: 15_000 });
  const hold = dock.getByRole('button', { name: 'Push to Talk', exact: true });
  // The shell owns the key: the in-window keydown does not start a second, competing hold.
  await hold.focus(); await page.keyboard.down('KeyV');
  await page.waitForTimeout(300); await expect(hold).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.up('KeyV');

  // Held in a game: the window loses focus and is minimized, the heartbeat keeps the microphone open.
  await holdGlobally(page);
  await talking();
  // Sample every 10 ms: even a brief drop that the next heartbeat would repair is a cut in speech.
  await page.evaluate(() => {
    window.__dropped = false;
    window.__sampler = setInterval(() => { const button = [...document.querySelectorAll('button')].find(element => element.textContent?.trim() === 'Push to Talk'); if (button?.getAttribute('aria-pressed') !== 'true') window.__dropped = true; }, 10);
  });
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await setHidden(page, true);
  await page.waitForTimeout(1600);
  expect(await page.evaluate(() => { clearInterval(window.__sampler); return window.__dropped; })).toBe(false);
  await talking();
  await stopHeartbeat(page); await native(page, { pressed: false });
  await expect(hold).toHaveAttribute('aria-pressed', 'false');
  // Pressed while already minimized (the usual case in a game) also talks.
  await native(page, { pressed: true });
  await talking();
  await native(page, { pressed: false }); await expect(hold).toHaveAttribute('aria-pressed', 'false');
  await setHidden(page, false);

  // A stalled shell (no heartbeat, no release) closes the microphone by itself.
  await native(page, { pressed: true });
  await talking();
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
  await talking();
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
  await talking();
  await page.keyboard.up('KeyV'); await page.keyboard.up('Shift');
  await expect(hold).toHaveAttribute('aria-pressed', 'false');

  // Older shells can still use an in-window mute bind.
  await dock.getByRole('button', { name: 'Audio and sharing settings', exact: true }).click();
  const ptt = panel.getByRole('checkbox', { name: 'Push to Talk', exact: true });
  await ptt.uncheck(); await expect(ptt).toBeEnabled();
  await settingsSection(page, 'Keybinds');
  const mute = panel.getByLabel('Mute/unmute shortcut', { exact: true });
  await mute.click(); await mute.press('Numpad5'); await expect(mute).toHaveValue('NumPad 5');
  await closeSettings(page);
  await dock.getByRole('link').focus(); await page.keyboard.press('Numpad5');
  await expect(dock).toContainText('Connected · Microphone on');
  await page.keyboard.press('Numpad5'); await expect(dock).toContainText('Connected · Muted');

  // Leaving voice stops the watch.
  await dock.getByRole('button', { name: 'Leave voice', exact: true }).click();
  await expect(dock).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(() => lastBinding(page)).toBeNull();
});

test('desktop NumPad toggle owns a single shortcut and ignores stale events across voice modes', async ({ page }) => {
  test.setTimeout(90_000);
  await emulateDesktopShell(page, false);
  const dock = await joinDesktopVoice(page);
  const panel = page.locator('#voice-settings');
  const open = () => dock.getByRole('button', { name: 'Audio and sharing settings', exact: true }).click();
  const on = () => expect(dock).toContainText('Connected · Microphone on');
  const off = () => expect(dock).toContainText('Connected · Muted');
  const last = () => page.evaluate(() => window.__shellCalls.at(-1));
  const fire = (call: ShellCall | undefined, pressed: boolean) => page.evaluate(({ call, pressed }) => {
    window.dispatchEvent(new CustomEvent('dosvyazi:native-microphone-shortcut', { detail: { action: call?.action, revision: call?.revision, pressed } }));
  }, { call, pressed });
  await open();
  await settingsSection(page, 'Keybinds');
  const mute = panel.getByLabel('Mute/unmute shortcut', { exact: true });
  await expect(mute).toHaveValue('Not assigned');
  await mute.click(); await mute.press('Numpad5'); await expect(mute).toHaveValue('NumPad 5');
  await closeSettings(page);
  await expect.poll(last).toMatchObject({ cmd: 'set_microphone_shortcut_v2', action: 'mute', binding: { code: 'Numpad5' } });
  let muteCall = await last();
  await dock.getByRole('link').focus(); await page.keyboard.press('Numpad5'); await off();
  await setHidden(page, true);
  await fire(muteCall, true); await on();
  await fire(muteCall, false); await on();
  await fire(muteCall, true); await off();
  await setHidden(page, false);

  await page.getByRole('button', { name: 'Deafen', exact: true }).click();
  await expect.poll(last).toMatchObject({ binding: null });
  await fire(muteCall, true); await expect(dock).toContainText('Deafened');
  await page.getByRole('button', { name: 'Undeafen', exact: true }).click(); await off();
  await expect.poll(last).toMatchObject({ action: 'mute', binding: { code: 'Numpad5' } });
  await fire(muteCall, true); await off();
  muteCall = await last();

  await open();
  const ptt = panel.getByRole('checkbox', { name: 'Push to Talk', exact: true });
  await ptt.check(); await expect(ptt).toBeEnabled();
  await closeSettings(page);
  await expect.poll(last).toMatchObject({ action: 'talk', binding: { code: 'KeyV' } });
  await fire(muteCall, true); await off();
  const talkCall = await last();
  await fire(talkCall, true); await on();
  await fire(talkCall, false); await off();
  await fire(talkCall, true); await on();
  await expect(dock.getByRole('button', { name: 'Push to Talk' })).toHaveAttribute('aria-pressed', 'false', { timeout: 2500 });
  await open(); await ptt.uncheck(); await expect(ptt).toBeEnabled();
  await closeSettings(page);
  await expect.poll(last).toMatchObject({ action: 'mute', binding: { code: 'Numpad5' } });
  const freshMute = await last();
  await fire(muteCall, true); await off();
  await fire(freshMute, true); await on();
  await open(); await settingsSection(page, 'Keybinds');
  await panel.getByRole('button', { name: 'Clear mute shortcut', exact: true }).click();
  await expect(mute).toHaveValue('Not assigned');
  await closeSettings(page);
  await expect.poll(last).toMatchObject({ binding: null });
  await fire(freshMute, true); await on();
});
