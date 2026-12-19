import { openWorkspaceNavigation, communitySection, createInvitation, changeLanguage, audioSettings, communityOverview, joinVoice, workspaceLink, viewVoiceChannel, preferJoinMuted, closeSettings } from './workspace-navigation';
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import type { VoiceJoin } from '../../apps/web/src/api/voice';
import type { components } from '../../apps/web/src/api/schema';

// Load the installed SDK into isolated replay clients without relying on Vite's dev cache.
const livekitSdkFile = path.join(path.dirname(fileURLToPath(import.meta.resolve('livekit-client'))), 'livekit-client.umd.js');

async function register(page: Page, name: string) {
  await page.goto('/register');
  await page.getByLabel('Display name', { exact: true }).fill(name);
  await page.getByLabel('Email address', { exact: true }).fill(`voice-browser-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('Synthetic voice browser 42');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: `Welcome, ${name}.` })).toBeVisible();
}
async function create(page: Page) {
  await page.goto('/communities');
  await page.getByLabel('Community name', { exact: true }).fill('Voice browser crew');
  await page.getByRole('button', { name: 'Create community', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Voice browser crew', exact: true })).toBeVisible();
}
async function receivedEnergy(page: Page) {
  return page.evaluate(async () => {
    const element = [...document.querySelectorAll('audio')].find(audio => audio.srcObject instanceof MediaStream);
    if (!element || !(element.srcObject instanceof MediaStream)) return 0;
    const context = new AudioContext();
    try {
      await context.resume();
      const source = context.createMediaStreamSource(element.srcObject);
      const analyser = context.createAnalyser(); source.connect(analyser);
      await new Promise(resolve => setTimeout(resolve, 150));
      const samples = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(samples);
      return samples.reduce((sum, value) => sum + value * value, 0);
    } finally { await context.close(); }
  });
}

test('Speak revocation rotates live audio, rejoins listen-only, and Connect/View denies remain scoped', async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  await register(page, 'Voice policy owner'); await create(page);
  await communityOverview(page); const code = await createInvitation(page);
  const root = `/api/v1${new URL(page.url()).pathname}`;
  const csrf = await (await page.request.get('/api/v1/account/csrf')).json() as { requestToken: string };
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5174', viewport: page.viewportSize()!, permissions: ['microphone'] });
  try {
    const member = await context.newPage(); await register(member, 'Voice policy peer'); await member.goto('/communities');
    await member.getByLabel('Invitation code', { exact: true }).fill(code); await member.getByRole('button', { name: 'Join community', exact: true }).click();
    await viewVoiceChannel(member);
    await joinVoice(page);
    await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Connected');
    const oldResponse = member.waitForResponse(response => response.url().endsWith('/voice/join') && response.request().method() === 'POST');
    await joinVoice(member); const old: VoiceJoin = await (await oldResponse).json();
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Connected');
    await closeSettings(member); await member.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    await expect.poll(() => receivedEnergy(page), { timeout: 15000 }).toBeGreaterThan(0.001);
    async function deny(bits: number) {
      const policy = await (await page.request.get(root + '/access')).json() as components['schemas']['AccessPolicy'];
      const everyone = policy.roles.find(role => role.name === 'everyone')!.id;
      policy.voiceRules = [{ resourceId: everyone, roleId: everyone, allow: 0, deny: bits }];
      expect((await page.request.put(root + '/access', { headers: { 'X-CSRF-TOKEN': csrf.requestToken }, data: { clientRequestId: crypto.randomUUID(), policy } })).status()).toBe(200);
    }
    const listenerResponse = member.waitForResponse(response => response.url().endsWith('/voice/join') && response.request().method() === 'POST' && response.status() === 200);
    await deny(4096); const listener: VoiceJoin = await (await listenerResponse).json();
    expect(listener.canSpeak).toBe(false); expect(BigInt(listener.generation)).toBeGreaterThan(BigInt(old.generation));
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Connected · Muted', { timeout: 20000 });
    await expect(member.locator('.voice-participants li').filter({ hasText: 'Voice policy peer' })).toContainText('Listen only', { timeout: 12000 });
    await expect(member.getByRole('button', { name: 'Enable microphone', exact: true })).toBeDisabled();
    await closeSettings(member); await member.getByRole('button', { name: 'Deafen', exact: true }).click();
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Deafened');
    await closeSettings(member); await member.getByRole('button', { name: 'Undeafen', exact: true }).click();
    await expect(member.getByRole('region', { name: 'Voice controls' })).not.toContainText('Deafened');
    await expect(member.getByRole('button', { name: 'Enable microphone', exact: true })).toBeDisabled();
    await expect.poll(() => receivedEnergy(page)).toBeLessThan(0.001);
    const replay = await context.newPage(); await replay.goto('/about');
    await replay.addScriptTag({ path: livekitSdkFile });
    const observed = await replay.evaluate(async grant => {
      const sdk = (window as unknown as { LivekitClient: typeof import('livekit-client') }).LivekitClient; const room = new sdk.Room();
      try { await room.connect(grant.url, grant.token); await new Promise(resolve => setTimeout(resolve, 1000)); return room.remoteParticipants.size as number; }
      catch { return 0; } finally { await room.disconnect(); }
    }, old);
    expect(observed).toBe(0); await replay.close();
    await deny(2048 | 4096);
    await expect(member.getByRole('region', { name: 'Voice controls' })).toHaveCount(0, { timeout: 15000 });
    await expect(member.getByRole('button', { name: 'Join voice', exact: true })).toBeDisabled();
    await deny(1 | 2048 | 4096);
    await expect(member.getByRole('heading', { name: 'Voice unavailable.', exact: true })).toBeVisible();
    await workspaceLink(member, 'general'); await expect(member.getByRole('heading', { name: '#general' })).toBeVisible();
    expect(await member.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await member.screenshot({ path: info.outputPath('voice-private-text-accessible.png'), fullPage: true });
  } finally { await context.close(); }
});

test('members receive audio, keep voice through text navigation, mute/deafen and leave', async ({ page, browser }, info) => {
  test.setTimeout(65_000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await register(page, 'Voice owner'); await create(page);
  await expect(page.getByText('No one is in voice yet.')).toBeVisible();
  await communityOverview(page); const code = await createInvitation(page);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5174', viewport: page.viewportSize()!, permissions: ['microphone'] });
  try {
    const member = await context.newPage(); member.on('pageerror', error => errors.push(error.message));
    await register(member, 'Voice peer'); await member.goto('/communities');
    await member.getByLabel('Invitation code', { exact: true }).fill(code);
    await member.getByRole('button', { name: 'Join community', exact: true }).click();
    await expect(member.getByRole('heading', { name: 'Voice browser crew', exact: true })).toBeVisible();
    await joinVoice(page);
    await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Connected · Muted');
    await joinVoice(member);
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Connected · Muted');
    await closeSettings(page); await page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Mute microphone', exact: true })).toBeEnabled();
    await expect.poll(() => receivedEnergy(member), { timeout: 15_000 }).toBeGreaterThan(0.001);
    const ownerRow = member.locator('.voice-participants li').filter({ hasText: 'Voice owner' });
    await expect(ownerRow.getByLabel('Speaking', { exact: true })).toBeVisible({ timeout: 15_000 });
    await audioSettings(page);
    await page.getByRole('checkbox', { name: 'Noise suppression', exact: true }).uncheck();
    await expect(page.getByText('Noise suppression is off for this microphone.', { exact: true })).toBeVisible();
    await expect.poll(() => receivedEnergy(member)).toBeGreaterThan(0.001);
    await page.getByRole('checkbox', { name: 'Noise suppression', exact: true }).check();
    await expect(page.getByText('Noise suppression is on for this microphone.', { exact: true })).toBeVisible();
    await expect.poll(() => receivedEnergy(member)).toBeGreaterThan(0.001);
    await expect(page.getByRole('button', { name: 'Enable playback', exact: true })).toHaveCount(0);
    // Deafen restores the previous microphone intent, including an enabled mic.
    await closeSettings(page); await page.getByRole('button', { name: 'Deafen', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Deafened');
    await closeSettings(page); await page.getByRole('button', { name: 'Undeafen', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Mute microphone', exact: true })).toBeEnabled();
    await expect.poll(() => receivedEnergy(member)).toBeGreaterThan(0.001);
    await expect(member.getByText('2 in voice', { exact: true })).toBeVisible();
    await workspaceLink(page, 'general');
    await expect(page.getByRole('heading', { name: '#general' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Connected · Microphone on');
    await expect.poll(() => receivedEnergy(member)).toBeGreaterThan(0.001);
    await closeSettings(member); await member.getByRole('button', { name: 'Deafen', exact: true }).click();
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Deafened');
    expect(await member.locator('audio').evaluateAll(items => items.every(item => (item as HTMLMediaElement).muted))).toBe(true);
    await closeSettings(member); await member.getByRole('button', { name: 'Undeafen', exact: true }).click();
    await expect(member.getByRole('button', { name: 'Enable microphone', exact: true })).toBeEnabled();
    await closeSettings(page); await page.getByRole('button', { name: 'Mute microphone', exact: true }).click();
    await expect.poll(() => receivedEnergy(member)).toBeLessThan(0.001);
    await expect(ownerRow.getByLabel('Microphone muted', { exact: true })).toBeVisible();
    await audioSettings(member);
        expect(await member.getByLabel('Microphone device').isEnabled()).toBe(true);
    const input = await member.getByLabel('Microphone device').locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).find(value => value !== 'default'));
    expect(input).toBeTruthy();
    await member.getByLabel('Microphone device').selectOption(input!);
    await expect(member.getByLabel('Microphone device')).toHaveValue(input!);
    await closeSettings(member); await member.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    await expect.poll(() => receivedEnergy(page)).toBeGreaterThan(0.001);
    await closeSettings(member); await member.getByRole('button', { name: 'Mute microphone', exact: true }).click();
    await context.setOffline(true);
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Offline');
    await context.setOffline(false);
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Connected · Muted', { timeout: 20_000 });
    expect(await member.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await member.screenshot({ path: info.outputPath('voice-connected.png'), fullPage: true });
    await closeSettings(member); await member.getByRole('button', { name: 'Leave voice', exact: true }).click();
    await expect(member.getByRole('region', { name: 'Voice controls' })).toHaveCount(0);
    await expect(member.locator('audio')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Connected', { timeout: 20_000 });
    await closeSettings(page); await page.getByRole('button', { name: 'Leave voice', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Voice controls' })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

test('ban ends the member voice and an interrupted check can recover', async ({ page, browser }) => {
  test.setTimeout(55_000);
  await register(page, 'Voice moderator'); await create(page);
  await communityOverview(page); const code = await createInvitation(page);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5174', viewport: page.viewportSize()!, permissions: ['microphone'] });
  try {
    const member = await context.newPage(); await register(member, 'Banned voice peer'); await member.goto('/communities');
    await member.getByLabel('Invitation code', { exact: true }).fill(code); await member.getByRole('button', { name: 'Join community', exact: true }).click();
    await joinVoice(member);
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Connected · Muted');
    await member.route(/\/voice(?:\?.*)?$/, route => route.abort('connectionfailed'));
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Voice access check interrupted.', { timeout: 10_000 });
    await member.unroute(/\/voice(?:\?.*)?$/);
    await page.reload(); await communitySection(page, 'Members'); await page.getByRole('button', { name: 'Ban Banned voice peer', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm action', exact: true }).click();
    await expect(member.getByRole('region', { name: 'Voice controls' })).toHaveCount(0, { timeout: 15_000 });
    await expect(member.locator('audio')).toHaveCount(0);
    await expect(member.getByText('Voice access ended. Sign in or check your community membership.')).toBeVisible();
  } finally { await context.close(); }
});

test('voice check loading and failure have a retry action', async ({ page }, info) => {
  await register(page, 'Voice states');
  let release: () => void = () => {}; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/voice', async route => { await gate; await route.fulfill({ status: 503, json: { title: 'Voice control service is unavailable.' } }); });
  try {
    await create(page); await expect(page.getByText('Checking voice room…')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Join voice', exact: true })).toBeDisabled();
  } finally { release(); }
  await expect(page.getByRole('button', { name: 'Retry voice check', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('voice-unavailable.png'), fullPage: true });
  await page.unroute('**/voice'); await page.getByRole('button', { name: 'Retry voice check', exact: true }).click();
  await expect(page.getByText('No one is in voice yet.')).toBeVisible();
});

test('microphone denial remains muted and account change clears voice', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
  await register(page, 'Denied microphone'); await create(page);
  await joinVoice(page);
  await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Connected · Muted');
  await closeSettings(page); await page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Microphone access is blocked.');
  await expect(page.getByRole('button', { name: 'Enable microphone', exact: true })).toBeEnabled();
  await workspaceLink(page, 'My account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Voice controls' })).toHaveCount(0);
  await expect(page.locator('audio')).toHaveCount(0);
  await register(page, 'Next voice account');
  await expect(page.getByRole('region', { name: 'Voice controls' })).toHaveCount(0);
});

test('completed ban rotates current audio away from a replayed old grant', async ({ page, browser }) => {
  test.setTimeout(60_000);
  await register(page, 'Rotation owner'); await create(page);
  await communityOverview(page); const code = await createInvitation(page);
  const community = new URL(page.url()).pathname.split('/')[2]!;
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5174', permissions: ['microphone'] });
  try {
    const member = await context.newPage(); await register(member, 'Replay peer'); await member.goto('/communities');
    await member.getByLabel('Invitation code', { exact: true }).fill(code); await member.getByRole('button', { name: 'Join community', exact: true }).click();
    const oldResponse = member.waitForResponse(response => response.url().endsWith('/voice/join') && response.request().method() === 'POST');
    await joinVoice(member);
    const old: VoiceJoin = await (await oldResponse).json();
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Connected');
    await joinVoice(page);
    await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Connected');
    await page.reload(); // Reauthorize after navigation/reload; the worker retains the lease.
    await communitySection(page, 'Members'); await page.getByRole('button', { name: 'Ban Replay peer', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm action', exact: true }).click();
    await expect.poll(async () => {
      const response = await page.request.get(`/api/v1/communities/${community}/voice`);
      const state: { status: string; generation: string } = await response.json();
      return state.status === 'Ready' && BigInt(state.generation) > BigInt(old.generation);
    }, { timeout: 15_000 }).toBe(true);
    await joinVoice(page);
    await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Connected', { timeout: 20_000 });
    await closeSettings(page); await page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    const attacker = await context.newPage(); await attacker.goto('/about');
    await attacker.addScriptTag({ path: livekitSdkFile });
    const observed = await attacker.evaluate(async grant => {
      const sdk = (window as unknown as { LivekitClient: typeof import('livekit-client') }).LivekitClient;
      const room = new sdk.Room();
      let joined = false;
      try {
        await room.connect(grant.url, grant.token); joined = true;
        await new Promise(resolve => setTimeout(resolve, 1200));
        return { joined, remoteCount: room.remoteParticipants.size as number };
      } catch { return { joined, remoteCount: 0 }; }
      finally { await room.disconnect(); }
    }, old);
    // Self-hosted admission may succeed in the retired generation; it must never
    // expose an authorized current-generation peer, even before cleanup kicks in.
    expect(observed.remoteCount).toBe(0);
    await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Connected · Microphone on');
    await closeSettings(page); await page.getByRole('button', { name: 'Leave voice', exact: true }).click();
  } finally { await context.close(); }
});

test('lost join response retries the same request and reconnects automatically', async ({ page }) => {
  test.setTimeout(35_000);
  await register(page, 'Retrying voice'); await create(page);
  const requests: string[] = []; let first = true;
  await page.route('**/voice/join', async route => {
    const body: { clientRequestId: string } = route.request().postDataJSON(); requests.push(body.clientRequestId);
    if (first) { first = false; await route.fetch(); await route.abort('connectionfailed'); }
    else await route.continue();
  });
  await joinVoice(page);
  await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Connection interrupted');
  await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Connected · Muted', { timeout: 20_000 });
  expect(requests.length).toBeGreaterThanOrEqual(2); expect(new Set(requests).size).toBe(1);
  await expect(page.getByText('1 in voice', { exact: true })).toBeVisible();
  await closeSettings(page); await page.getByRole('button', { name: 'Leave voice', exact: true }).click();
});

test('moderator disconnect requires explicit rejoin, Russian persists and long names never overlap controls', async ({ page, browser }, info) => {
  test.setTimeout(75_000);
  const peerName = 'ParticipantWithALongName12345678901234567'.slice(0, 40);
  await register(page, 'Disconnect owner'); await create(page);
  await communityOverview(page); const code = await createInvitation(page);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5174', viewport: page.viewportSize()!, permissions: ['microphone'] });
  try {
    const member = await context.newPage(); await register(member, peerName); await member.goto('/communities');
    await member.getByLabel('Invitation code', { exact: true }).fill(code); await member.getByRole('button', { name: 'Join community', exact: true }).click();
    let joins = 0;
    member.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/voice/join')) joins++; });
    await joinVoice(page);
    await joinVoice(member);
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Connected');
    await closeSettings(member); await member.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    await expect(member.getByRole('button', { name: 'Mute microphone', exact: true })).toBeEnabled();
    const beforeSwitch = joins;
    await changeLanguage(member, 'ru');
    await expect(member.getByRole('region', { name: 'Управление голосом' })).toContainText('Подключено · Микрофон включён');
    await expect(member.locator('html')).toHaveAttribute('lang', 'ru');
    expect(joins).toBe(beforeSwitch);
    const row = page.locator('.voice-participants li').filter({ hasText: peerName });
    await expect(row).toBeVisible();
    const nameBox = await row.locator('.voice-participant-name').boundingBox();
    const buttonBox = await row.getByRole('button', { name: `Disconnect ${peerName}`, exact: true }).boundingBox();
    expect(nameBox && buttonBox && nameBox.x + nameBox.width + 6 <= buttonBox.x).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await member.screenshot({ path: info.outputPath('russian-voice.png'), fullPage: true });
    const beforeDisconnect = joins;
    await row.getByRole('button', { name: `Disconnect ${peerName}`, exact: true }).click();
    await expect(member.getByRole('region', { name: 'Управление голосом' })).toHaveCount(0, { timeout: 15_000 });
    await expect(member.getByRole('alert')).toContainText('Модератор отключил вас');
    // Longer than the client's automatic reconnect backoff: no fresh grant after moderation.
    await member.waitForTimeout(12_000);
    expect(joins).toBe(beforeDisconnect);
    await expect(member.getByRole('button', { name: 'Войти в голосовой канал', exact: true })).toBeEnabled();
    await member.reload();
    await expect(member.locator('html')).toHaveAttribute('lang', 'ru');
    await preferJoinMuted(member, true, true);
    await member.getByRole('button', { name: 'Войти в голосовой канал', exact: true }).click();
    await expect(member.getByRole('region', { name: 'Управление голосом' })).toContainText('Подключено · Микрофон выключен');
    await closeSettings(member); await member.getByRole('button', { name: 'Выйти из голосового канала', exact: true }).click();
    await closeSettings(page); await page.getByRole('button', { name: 'Leave voice', exact: true }).click();
  } finally { await context.close(); }
});

test('kick and invitation rejoin use a fresh voice grant and output volume survives deafen/reconnect', async ({ page, browser }, info) => {
  test.setTimeout(85_000);
  await register(page, 'Kick owner'); await create(page);
  await communityOverview(page); const code = await createInvitation(page);
  const community = new URL(page.url()).pathname.split('/')[2]!;
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5174', viewport: page.viewportSize()!, permissions: ['microphone'] });
  try {
    const member = await context.newPage(); await register(member, 'Kick peer'); await member.goto('/communities');
    await member.getByLabel('Invitation code', { exact: true }).fill(code); await member.getByRole('button', { name: 'Join community', exact: true }).click();
    const ids: string[] = [];
    member.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/voice/join')) ids.push((request.postDataJSON() as { clientRequestId: string }).clientRequestId); });
    await joinVoice(page);
    await closeSettings(page); await page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    await joinVoice(member);
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Connected');
    await expect.poll(() => member.locator('audio').count()).toBeGreaterThan(0);
    await audioSettings(member);
    const slider = member.getByRole('slider', { name: 'Output volume', exact: true });
    await slider.focus(); await slider.press('Home'); for (let i = 0; i < 25; i++) await slider.press('ArrowRight');
    await expect(slider).toHaveValue('25');
    await expect.poll(() => member.locator('audio').evaluateAll(elements => elements.every(e => (e as HTMLAudioElement).volume === 0.25))).toBe(true);
    await closeSettings(member); await member.getByRole('button', { name: 'Deafen', exact: true }).click();
    await expect.poll(() => member.locator('audio').evaluateAll(elements => elements.every(e => (e as HTMLAudioElement).muted))).toBe(true);
    await closeSettings(member); await member.getByRole('button', { name: 'Undeafen', exact: true }).click();
    await audioSettings(member);
    await expect(slider).toHaveValue('25');
    await communitySection(page, 'Members'); await page.getByRole('button', { name: 'Remove Kick peer', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm action', exact: true }).click();
    await expect(member.getByRole('region', { name: 'Voice controls' })).toHaveCount(0, { timeout: 20_000 });
    const old = ids[0];
    await member.goto('/communities'); await member.getByLabel('Invitation code', { exact: true }).fill(code);
    await member.getByRole('button', { name: 'Join community', exact: true }).click();
    await joinVoice(member);
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Connected');
    expect(ids.at(-1)).not.toBe(old);
    await expect(member.getByRole('alert')).toHaveCount(0);
    // A full-page navigation closes the disclosure; the saved volume remains in the client preference.
    await audioSettings(member);
    await expect(slider).toHaveValue('25');
    await expect.poll(() => member.locator('audio').count()).toBeGreaterThan(0);
    await expect.poll(() => member.locator('audio').evaluateAll(elements => elements.every(e => (e as HTMLAudioElement).volume === 0.25))).toBe(true);
    expect(await member.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await member.screenshot({ path: info.outputPath('voice-volume.png'), fullPage: true });
    await closeSettings(member); await member.getByRole('button', { name: 'Leave voice', exact: true }).click();
    let attempts = 0;
    await member.route('**/voice/join', async route => { attempts++; await route.fulfill({ status: 409, contentType: 'application/problem+json', body: JSON.stringify({ title: 'This voice request expired or changed. Start a new join.', code: 'voice_join_stale' }) }); });
    await joinVoice(member);
    await expect(member.getByRole('alert')).toContainText('Select Reconnect voice');
    await member.waitForTimeout(6000);
    await expect(member.getByRole('alert')).toContainText('Select Reconnect voice'); expect(attempts).toBe(1);
    await member.unroute('**/voice/join');
    // Leaving can still be rotating the SFU generation. A 409 here starts the
    // client's ten-second retry cooldown, beyond the five-second connection assertion.
    // This scenario tests explicit stale-request recovery once the real server is ready.
    await expect.poll(async () => {
      const response = await page.request.get(`/api/v1/communities/${community}/voice`);
      if (!response.ok()) return false;
      const state: { status: string; controlUnavailable: boolean } = await response.json();
      return state.status === 'Ready' && !state.controlUnavailable;
    }, { timeout: 20_000 }).toBe(true);
    await closeSettings(member); await member.getByRole('button', { name: 'Reconnect voice', exact: true }).click();
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('Connected');
    await closeSettings(member); await member.getByRole('button', { name: 'Leave voice', exact: true }).click();
    await closeSettings(page); await page.getByRole('button', { name: 'Leave voice', exact: true }).click();
  } finally { await context.close(); }
});

test('a transition 409 keeps voice pending and automatically joins after readiness returns', async ({ page }) => {
  test.setTimeout(40_000);
  await register(page, 'Transition retry owner'); await create(page);
  const community = new URL(page.url()).pathname.split('/')[2]!;
  let ready = false; let attempts = 0;
  await page.route(`**/api/v1/communities/${community}/voice`, async route => {
    const response = await route.fetch(); const state = await response.json();
    await route.fulfill({ response, json: { ...state, status: ready || attempts === 0 ? state.status : 'Pending' } });
  });
  await page.route('**/voice/join', async route => {
    attempts++;
    if (attempts === 1) await route.fulfill({ status: 409, contentType: 'application/problem+json', body: JSON.stringify({ title: 'Voice access is updating. Wait for the transition to complete.' }) });
    else await route.continue();
  });
  await joinVoice(page);
  await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Access updating');
  expect(attempts).toBe(1);
  // The client polls every two seconds and deliberately retries joins no sooner
  // than ten seconds after the last attempt. Await its actual second request.
  const retry = page.waitForResponse(response => response.url().endsWith('/voice/join') && response.request().method() === 'POST' && response.ok(), { timeout: 20_000 });
  ready = true;
  await retry;
  await expect(page.getByRole('region', { name: 'Voice controls' })).toContainText('Connected');
  expect(attempts).toBe(2);
  await closeSettings(page); await page.getByRole('button', { name: 'Leave voice', exact: true }).click();
});

test('blocked playback explains remote audio and the retry reports success', async ({ page, browser }) => {
  test.setTimeout(55_000);
  await register(page, 'Playback owner'); await create(page);
  await communityOverview(page); const code = await createInvitation(page);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5174', permissions: ['microphone'] });
  await context.addInitScript(() => {
    const state = window as unknown as { blockPlayback: boolean }; state.blockPlayback = true;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { return state.blockPlayback ? Promise.reject(new DOMException('Synthetic autoplay rejection', 'NotAllowedError')) : play.call(this); };
    const resume = AudioContext.prototype.resume;
    AudioContext.prototype.resume = function () { return state.blockPlayback ? Promise.reject(new DOMException('Synthetic autoplay rejection', 'NotAllowedError')) : resume.call(this); };
  });
  try {
    const member = await context.newPage(); await register(member, 'Playback peer'); await member.goto('/communities');
    await member.getByLabel('Invitation code', { exact: true }).fill(code); await member.getByRole('button', { name: 'Join community', exact: true }).click();
    await joinVoice(page);
    await joinVoice(member);
    await closeSettings(page); await page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    await expect(member.getByRole('button', { name: 'Allow audio playback', exact: true })).toBeVisible();
    await expect(member.getByRole('region', { name: 'Voice controls' })).toContainText('This does not play your own microphone.');
    await member.getByRole('button', { name: 'Allow audio playback', exact: true }).click();
    await expect(member.getByRole('alert')).toContainText('Playback could not start.');
    await member.evaluate(() => { (window as unknown as { blockPlayback: boolean }).blockPlayback = false; });
    await member.getByRole('button', { name: 'Allow audio playback', exact: true }).click();
    await expect(member.getByRole('button', { name: 'Allow audio playback', exact: true })).toHaveCount(0);
    await expect(member.getByRole('alert')).toHaveCount(0);
    await expect.poll(() => receivedEnergy(member), { timeout: 15_000 }).toBeGreaterThan(0.001);
    await closeSettings(member); await member.getByRole('button', { name: 'Leave voice', exact: true }).click();
    await closeSettings(page); await page.getByRole('button', { name: 'Leave voice', exact: true }).click();
  } finally { await context.close(); }
});

for (const [failure, message] of [
  ['NotAllowedError', 'Microphone access is blocked.'],
  ['NotFoundError', 'No microphone was found.'],
  ['NotReadableError', 'Microphone capture failed.'],
  ['OverconstrainedError', 'The microphone settings could not be applied.'],
  ['ended', 'Microphone'],
] as const) {
  test(`microphone ${failure} stays muted and explicit device retry recovers without stopping camera`, async ({ page, context }, info) => {
    await context.grantPermissions(['microphone', 'camera']);
    await page.addInitScript(({ failure }) => {
      const state = { failure: failure as string, tracks: [] as MediaStreamTrack[] };
      (window as unknown as { microphoneTest: typeof state }).microphoneTest = state;
      const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (constraints?.audio && !['none', 'ended'].includes(state.failure)) throw new DOMException('Synthetic microphone failure', state.failure);
        const stream = await acquire(constraints);
        if (constraints?.audio) {
          state.tracks.push(...stream.getAudioTracks());
          if (state.failure === 'ended') stream.getAudioTracks().forEach(track => track.stop());
        }
        return stream;
      };
    }, { failure });
    await register(page, 'Microphone recovery'); await create(page); await joinVoice(page);
    const dock = page.getByRole('region', { name: 'Voice controls', exact: true });
    await expect(dock).toContainText('Connected', { timeout: 20_000 });
    await closeSettings(page); await page.getByRole('button', { name: 'Enable camera', exact: true }).click();
    await closeSettings(page); await page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    await expect(dock.getByRole('alert')).toContainText(message);
    await expect(page.getByRole('button', { name: 'Enable microphone', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Stop camera', exact: true })).toBeEnabled();
    await changeLanguage(page, 'ru');
    await expect(dock).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Управление голосом' }).getByRole('alert')).toContainText(/микрофон|захват звука/i);
    await page.screenshot({ path: info.outputPath(`microphone-${failure}-ru.png`), fullPage: true });
    await changeLanguage(page, 'en');
    await audioSettings(page);
        const devices = page.getByLabel('Microphone device', { exact: true });
    const alternative = await devices.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).find(value => value !== 'default'));
    expect(alternative).toBeTruthy();
    await page.evaluate(() => { (window as unknown as { microphoneTest: { failure: string } }).microphoneTest.failure = 'none'; });
    await devices.selectOption(alternative!);
    await expect(page.getByRole('button', { name: 'Enable microphone', exact: true })).toBeEnabled();
    await closeSettings(page); await page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Mute microphone', exact: true })).toBeEnabled();
    await expect(dock.getByRole('alert')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { microphoneTest: { tracks: MediaStreamTrack[] } }).microphoneTest.tracks.at(-1)?.readyState)).toBe('live');
    await expect(page.getByRole('button', { name: 'Stop camera', exact: true })).toBeEnabled();
    await closeSettings(page); await page.getByRole('button', { name: 'Leave voice', exact: true }).click();
  });
}

test('voice seat limit and single-use guest link', async ({ page, browser }) => {
  await register(page, 'Channel owner');
  await create(page);
  await viewVoiceChannel(page);
  await page.getByText('Voice channel settings', { exact: true }).click();
  await page.getByLabel('Seat limit').selectOption('2');
  await expect(page.getByText('Seats taken · 0 / 2')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.Voice__AdmissionRequired !== 'true') {
    await expect(page.getByText('Create guest link')).toHaveCount(0);
    return;
  }
  await page.getByText('Create guest link').click();
  const link = await page.getByLabel('Guest link', { exact: true }).inputValue();
  const guest = await browser.newPage({ viewport: page.viewportSize()!, permissions: ['microphone'] });
  try {
    await guest.goto(link);
    await guest.locator('a[href="/login"]').click();
    await guest.getByRole('link', { name: 'Create an account' }).click();
    await guest.getByLabel('Display name', { exact: true }).fill('Voice guest');
    await guest.getByLabel('Email address', { exact: true }).fill(crypto.randomUUID() + '@example.test');
    await guest.getByLabel('Password', { exact: true }).fill('Synthetic voice browser 42');
    await guest.getByRole('button', { name: 'Create account', exact: true }).click();
    await guest.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(guest.getByText('Seats taken · 0 / 2')).toBeVisible();
    await expect(guest.getByText('Voice channel settings')).toHaveCount(0);
    await guest.getByRole('button', { name: 'Join voice', exact: true }).click();
    await expect(guest.getByText(/Connected ·/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Revoke access' }).click();
    await expect(guest.getByRole('button', { name: 'Retry voice check' })).toBeVisible({ timeout: 20000 });
  } finally { await guest.close(); }
});

test('voice moderator moves one speaker muted while the other stays connected', async ({ page, browser }) => {
  test.skip(process.env.Voice__AdmissionRequired !== 'true', 'Protected admission required');
  test.setTimeout(90000);
  await register(page, 'Voice owner'); await create(page);
  await communityOverview(page); const code = await createInvitation(page);
  await openWorkspaceNavigation(page);
  await page.getByRole('button', { name: 'Create voice channel', exact: true }).click();
  const creation = page.getByRole('dialog', { name: 'Create voice channel', exact: true });
  await creation.getByLabel('Channel name', { exact: true }).fill('Squad');
  await creation.getByRole('button', { name: 'Create voice channel', exact: true }).click();
  await expect(page).toHaveURL(/\/voice\//);
  await viewVoiceChannel(page);
  await joinVoice(page);
  const peer = await browser.newPage({ baseURL: 'http://127.0.0.1:5174', viewport: page.viewportSize()!, permissions: ['microphone'] });
  try {
    await register(peer, 'Squad peer'); await peer.goto('/communities');
    await peer.getByLabel('Invitation code', { exact: true }).fill(code);
    await peer.getByRole('button', { name: 'Join community', exact: true }).click();
    await viewVoiceChannel(peer); await joinVoice(peer); await closeSettings(peer);
    await peer.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    await expect.poll(() => receivedEnergy(page), { timeout: 15000 }).toBeGreaterThan(0.001);
    const rejoins: string[] = [];
    page.on('request', req => { if (req.url().endsWith('/voice/join')) rejoins.push(req.url()); });
    await page.getByLabel('Move Squad peer to').selectOption({ label: 'Squad' });
    await page.getByRole('button', { name: 'Move muted' }).click();
    const dock = peer.getByRole('region', { name: 'Voice controls' });
    await expect(dock).toContainText('Squad', { timeout: 20000 });
    await expect(dock).toContainText('Connected · Muted', { timeout: 15000 });
    await expect(peer.getByRole('heading', { name: 'Squad', exact: true })).toBeVisible();
    await expect(page.getByText('Seats taken · 1 / 16')).toBeVisible();
    expect(rejoins).toHaveLength(0);
  } finally { await peer.close(); }
});

test('soundboard sends a local effect to another listener and respects opt-out', async ({ page, browser }) => {
  await register(page, 'Board host'); await create(page);
  await communityOverview(page); const code = await createInvitation(page);
  const peer = await browser.newPage({ baseURL: 'http://127.0.0.1:5174', viewport: page.viewportSize()!, permissions: ['microphone'] });
  const tones: number[] = [];
  try {
    const clips: number[] = [];
    await peer.exposeFunction('recordClip', (seconds: number) => { clips.push(seconds); });
    await peer.exposeFunction('recordTone', (frequency: number) => { tones.push(frequency); });
    await peer.addInitScript(() => {
      const play = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (this.buffer?.sampleRate === 24000) void (window as unknown as { recordClip: (seconds: number) => Promise<void> }).recordClip(this.buffer.duration);
        play.apply(this, args);
      };
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (when) {
        void (window as unknown as { recordTone: (n: number) => Promise<void> }).recordTone(this.frequency.value);
        start.call(this, when);
      };
    });
    await register(peer, 'Board peer'); await peer.goto('/communities');
    await peer.getByLabel('Invitation code', { exact: true }).fill(code);
    await peer.getByRole('button', { name: 'Join community', exact: true }).click();
    await viewVoiceChannel(peer);
    for (const p of [page, peer]) {
      await joinVoice(p);
      await expect(p.getByRole('region', { name: 'Voice controls' })).toContainText('Connected', { timeout: 30000 });
      await p.getByRole('button', { name: 'Soundboard', exact: true }).click();
    }
    const panel = page.getByRole('dialog', { name: 'Soundboard' });
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const sent = page.waitForResponse(r => r.url().endsWith('/soundboard'));
    await panel.getByRole('button', { name: 'Coin' }).click();
    expect((await sent).status()).toBe(200);
    await expect.poll(() => tones).toContain(1319);
    await peer.getByLabel('Hear soundboard effects on this device').uncheck();
    const magic = panel.getByRole('button', { name: 'Magic' });
    await expect(magic).toBeEnabled({ timeout: 9000 });
    const second = page.waitForResponse(r => r.url().endsWith('/soundboard'));
    await magic.click();
    expect((await second).status()).toBe(200);
    await expect(panel.getByText('Played Magic')).toBeVisible({ timeout: 9000 });
    expect(tones).not.toContain(1175);
    await peer.getByLabel('Hear soundboard effects on this device').check();
    await expect(peer.getByRole('button', { name: 'Add sound', exact: true })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Add sound', exact: true }).click();
    const wav = Buffer.alloc(44 + 6 * 48000);
    wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
    for (let i = 0; i < 6 * 24000; i++) wav.writeInt16LE(Math.round(1000 * Math.sin(i / 6)), 44 + i * 2);
    await panel.locator('input[type=file]').setInputFiles({ name: 'Test chime.wav', mimeType: 'audio/wav', buffer: wav });
    await panel.getByLabel(/Clip start/).fill('1');
    await panel.getByLabel(/Clip end/).fill('3');
    await panel.getByLabel(/Gain/).fill('200');
    await panel.getByRole('button', { name: 'Preview on this device' }).click();
    await panel.getByRole('button', { name: 'Save sound' }).click();
    const clip = panel.getByRole('button', { name: 'Test chime', exact: true });
    await expect(clip).toBeVisible();
    const received = peer.waitForResponse(r => r.url().includes('/soundboard/') && r.request().method() === 'GET', { timeout: 8000 });
    await clip.click();
    const data = await (await received).body();
    expect(data.length).toBe(96000);
    await expect.poll(() => clips).toContain(2);
    expect(data.readInt16LE(1000)).toBeCloseTo(Math.round(1000 * Math.sin(24500 / 6)) * 2, -1);
    await panel.getByRole('button', { name: 'Delete', exact: true }).click();
    await panel.getByRole('button', { name: 'Confirm deletion' }).click();
    await expect(clip).toHaveCount(0);
  } finally { await peer.close(); }
});
