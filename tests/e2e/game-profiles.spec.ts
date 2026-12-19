import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

async function write(page: Page, path: string, method: string, data?: unknown) {
  const { requestToken } = await (await page.request.get('/api/v1/account/csrf')).json() as { requestToken: string };
  return page.request.fetch(path, { method, ...(data === undefined ? {} : { data }), headers: { 'X-CSRF-TOKEN': requestToken } });
}

async function register(page: Page, name: string) {
  await page.goto('/register');
  await page.getByLabel('Display name', { exact: true }).fill(name);
  await page.getByLabel('Email address', { exact: true }).fill(`games-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('Synthetic game profile passphrase 42');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: `Welcome, ${name}.` })).toBeVisible();
  return (await (await page.request.get('/api/v1/account/me')).json() as { id: string }).id;
}

test('a collection preserves old profile text and current game updates live with block privacy', async ({ page, context, browser, baseURL }, info) => {
  const owner = await register(page, 'Game owner');
  const profile = '/api/v1/profiles/me';
  const legacy = { about: '', interests: '', games: 'Games from the old text field', lookingFor: '' };
  expect((await write(page, profile, 'PUT', legacy)).ok()).toBe(true);
  const viewerContext = await browser.newContext({ baseURL: baseURL!, viewport: page.viewportSize()! });
  try {
    const viewer = await viewerContext.newPage();
    const contact = await register(viewer, 'Game viewer');
    await page.goto(`/profiles/${owner}#profile-games`);
    const create = page.getByRole('button', { name: 'Add game', exact: true });
    await create.click();
    await page.getByRole('searchbox', { name: 'Game title' }).fill('Dota 2');
    await page.getByRole('button', { name: 'Dota 2', exact: true }).click();
    const games = page.getByRole('region', { name: 'Games', exact: true });
    await expect(games.getByText('Dota 2', { exact: true })).toBeVisible();
    await create.click();
    await page.getByLabel('Add to list').selectOption('wanted');
    await page.getByRole('searchbox', { name: 'Game title' }).fill('Synthetic custom title');
    await page.getByRole('button', { name: 'Add custom title' }).click();
    await expect(games.getByText('Synthetic custom title', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Games I play', { exact: true })).toHaveValue(legacy.games);
    await expect(games.getByText('Synthetic custom title', { exact: true })).toBeVisible();
    await expect(games.getByRole('button', { name: 'Set current game' })).toHaveCount(0);
    await expect(games.getByRole('heading', { name: 'Current game' })).toHaveCount(0);
    const connected = viewer.waitForEvent('websocket', { predicate: socket => socket.url().includes('/hubs/game-activity') });
    await viewer.goto(`/profiles/${owner}`);
    await connected;
    await expect(viewer.getByText('Synthetic custom title', { exact: true })).toBeVisible();
    const saved = await (await page.request.get(`/api/v1/profile-games/${owner}`)).json() as { game: { title: string; id: string } }[];
    const gameId = saved.find(entry => entry.game.title === 'Dota 2')!.game.id;
    const activityId = crypto.randomUUID();
    expect((await write(page, '/api/v1/profile-games/me/activity', 'PUT', {
      id: activityId, gameId, automatic: true, replaces: null,
    })).ok()).toBe(true);
    const card = viewer.locator('.current-game');
    await expect(card.getByRole('heading', { name: 'Dota 2' })).toBeVisible({ timeout: 5000 });
    expect(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await viewer.screenshot({ path: info.outputPath('game-profile.png') });
    const created = await write(page, '/api/v1/communities', 'POST', { name: 'Game community', clientRequestId: crypto.randomUUID() });
    expect(created.ok()).toBe(true);
    const community = await created.json() as { id: string; channels: { id: string }[] };
    const invite = await write(page, `/api/v1/communities/${community.id}/invites`, 'POST', { clientRequestId: crypto.randomUUID(), lifetimeHours: 1, maxUses: 5 });
    expect(invite.ok()).toBe(true);
    const { code } = await invite.json() as { code: string };
    expect((await write(viewer, '/api/v1/communities/join', 'POST', { code })).ok()).toBe(true);
    await viewer.goto(`/communities/${community.id}/channels/${community.channels[0]!.id}`);
    const toggle = viewer.getByRole('button', { name: /(?:Show|Hide) member list/ });
    await expect(toggle).toBeVisible();
    if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
    const members = viewer.getByRole('complementary', { name: 'Member list' });
    await expect(members.getByText('Playing Dota 2', { exact: true })).toBeVisible();
    await members.getByRole('link', { name: /Game owner/ }).click();
    await expect(card).toBeVisible();
    const response = await write(page, '/api/v1/direct-messages', 'POST', { userId: contact, clientRequestId: crypto.randomUUID() });
    expect(response.ok()).toBe(true);
    const { id } = await response.json() as { id: string };
    expect((await write(page, `/api/v1/direct-messages/${id}/block`, 'PUT', { blocked: true, clientRequestId: crypto.randomUUID() })).ok()).toBe(true);
    await expect(card).toHaveCount(0, { timeout: 5000 });
    const path = `/api/v1/profile-games/activity?users=${owner}`;
    expect(await (await viewer.request.get(path)).json()).toEqual([]);
    expect((await context.request.get(path)).ok()).toBe(true);
    expect((await write(page, `/api/v1/profile-games/me/activity/${activityId}`, 'DELETE')).status()).toBe(204);
    await expect(page.locator('.current-game')).toHaveCount(0);
  } finally {
    await viewerContext.close();
  }
});

test('desktop game binding persists and publishes only while the program is running', async ({ page, browser, baseURL }) => {
  await page.addInitScript(() => {
    let running = true;
    let failed = false;
    window.addEventListener('dosvyazi:test-fail-scan', () => { failed = true; });
    window.addEventListener('dosvyazi:test-exit-game', () => { running = false; });
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {
      invoke: (command: string, args: { matches?: string[] | null }) => {
        if (command === 'windows_game_presence_v1') return Promise.resolve(args.matches?.includes('dosvyazi-test-game.exe')
          ? { mode: 'Ranked', map: 'Harbor', phase: 'Lobby', partySize: 2, partyMax: 5, startedAt: null } : null);
        if (command === 'game_detection_available') return Promise.resolve(true);
        if (command === 'windows_game_processes' && failed) { failed = false; return Promise.reject(new Error('Unavailable')); }
        if (command === 'windows_game_processes') return Promise.resolve(
          running && (!args.matches || args.matches.includes('dosvyazi-test-game.exe')) ? ['dosvyazi-test-game.exe'] : []);
        return Promise.resolve(false);
      },
    } });
  });
  test.setTimeout(75_000);
  const owner = await register(page, 'Windows game owner');
  const peer = await browser.newContext({ baseURL: baseURL! });
  try {
    const viewer = await peer.newPage();
    await register(viewer, 'Windows game viewer');
    await viewer.goto(`/profiles/${owner}`);
    await page.goto(`/profiles/${owner}#profile-games`);
    await page.getByText('Windows game detection', { exact: true }).click();
    await expect(page.getByLabel('Show my running game')).not.toBeChecked();
    await expect(viewer.locator('.current-game')).toHaveCount(0);
    const auto = page.getByLabel('Start automatically when a game is detected');
    await expect(auto).not.toBeChecked();
    const published: string[] = [];
    page.on('request', request => {
      if (request.method() === 'PUT' && request.url().includes('/me/activity')) published.push(request.url());
    });
    await page.evaluate(() => window.dispatchEvent(new Event('dosvyazi:test-fail-scan')));
    await auto.check();
    await expect(page.getByText('Game detection failed. Retrying automatically…')).toBeVisible();
    await expect(page.getByText('Waiting for a recognized game')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Link a running game' }).click();
    await expect(page.getByLabel('Running program')).toHaveValue('dosvyazi-test-game.exe');
    await page.getByRole('searchbox', { name: 'Game title' }).fill('Dota 2');
    await page.getByRole('button', { name: 'Dota 2', exact: true }).click();
    await expect(page.getByText('Gaming mode active')).toBeVisible();
    await expect(page.getByLabel('Show my running game')).not.toBeChecked();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(page.locator('html')).toHaveAttribute('data-game-background', '');
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).animationPlayState)).toBe('paused');
    const restored = page.waitForEvent('websocket', { predicate: socket => socket.url().includes('/hubs/game-activity') });
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await restored;
    await expect(page.locator('html')).not.toHaveAttribute('data-game-background');
    const card = viewer.locator('.current-game');
    await expect(card).toHaveCount(0);
    expect(published).toHaveLength(0);
    await page.getByLabel('Keep microphone cues', { exact: false }).uncheck();
    await page.getByLabel('Show my running game').check();
    await expect(card.getByRole('heading', { name: 'Dota 2' })).toBeVisible({ timeout: 15_000 });
    await page.reload();
    await page.getByText('Windows game detection', { exact: true }).click();
    await expect(page.getByText('Dota 2 · dosvyazi-test-game.exe')).toBeVisible();
    await expect(auto).toBeChecked();
    await expect(page.getByLabel('Keep microphone cues')).not.toBeChecked();
    const sharing = page.getByLabel('Match details').last();
    await expect(card).not.toContainText('Harbor');
    await sharing.check();
    await expect(card).toContainText('Ranked · Harbor', { timeout: 15_000 });
    await expect(card).toContainText('Party 2/5');
    await sharing.uncheck();
    await expect(card).not.toContainText('Harbor', { timeout: 15_000 });
    await page.evaluate(() => window.dispatchEvent(new Event('dosvyazi:test-exit-game')));
    await expect(card).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText('Waiting for a recognized game')).toBeVisible();
    await expect(page.locator('html')).not.toHaveAttribute('data-game-background');
  } finally {
    await peer.close();
  }
});

test('the API rejects manual status and protects a newer detection from stale writes', async ({ page }) => {
  const owner = await register(page, 'Game activity owner');
  const result = await page.request.get('/api/v1/games?q=Dota%202');
  const { games } = await result.json() as { games: { id: string | null }[] };
  const gameId = games.find(game => game.id)?.id;
  expect(gameId).toBeTruthy();
  const path = '/api/v1/profile-games/me/activity';
  const manual = { id: crypto.randomUUID(), gameId, automatic: false, replaces: null, hours: 2 };
  expect((await write(page, path, 'PUT', manual)).status()).toBe(422);
  expect((await write(page, path, 'PUT', { ...manual, automatic: true })).status()).toBe(422);
  const activityPath = `/api/v1/profile-games/activity?users=${owner}`;
  expect(await (await page.request.get(activityPath)).json()).toEqual([]);
  const first = { id: crypto.randomUUID(), gameId, automatic: true, replaces: null };
  expect((await write(page, path, 'PUT', first)).ok()).toBe(true);
  expect((await write(page, path, 'PUT', first)).ok()).toBe(true);
  expect((await write(page, `${path}/${first.id}/lease`, 'PUT')).status()).toBe(204);
  const match = { gameId, revision: 0, details: { map: 'Harbor' } };
  const details = path + '/' + first.id + '/details';
  expect((await write(page, details, 'PUT', { ...match, details: { map: 'https://example.test' } })).status()).toBe(422);
  expect((await write(page, details, 'PUT', match)).status()).toBe(204);
  expect((await write(page, details, 'PUT', match)).status()).toBe(409);
  const second = { id: crypto.randomUUID(), gameId, automatic: true, replaces: first.id };
  expect((await write(page, path, 'PUT', second)).ok()).toBe(true);
  expect((await write(page, `${path}/${first.id}/lease`, 'PUT')).status()).toBe(404);
  expect((await write(page, path, 'PUT', first)).status()).toBe(409);
  expect((await write(page, `${path}/${first.id}?automatic=true`, 'DELETE')).status()).toBe(204);
  expect((await write(page, details, 'PUT', match)).status()).toBe(404);
  const active = await page.request.get(activityPath);
  expect(await active.json()).toMatchObject([{ id: second.id, automatic: true }]);
});

test('avatar and cover crop, persistence and removal for a second viewer', async ({ page, browser }) => {
  const id = await register(page, 'Image owner');
  const viewer = await browser.newPage({ baseURL: 'http://127.0.0.1:5174', viewport: page.viewportSize()! });
  try {
    await register(viewer, 'Image viewer');
    await page.goto('/profiles/' + id);
    const file = Buffer.from(await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 360; c.height = 180;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#008855'; ctx.fillRect(0, 0, 180, 180);
      ctx.fillStyle = '#3355ff'; ctx.fillRect(180, 0, 180, 180);
      return c.toDataURL().split(',')[1]!;
    }), 'base64');
    for (const kind of ['avatar', 'cover']) {
      await page.getByRole('button', { name: 'Change ' + kind }).click();
      const dialog = page.getByRole('dialog', { name: 'Change ' + kind });
      await dialog.getByLabel('Image file').setInputFiles({ name: 'two.png', mimeType: 'image/png', buffer: file });
      await dialog.getByLabel(/Zoom/).fill('200');
      await dialog.getByLabel('Horizontal position').fill('100');
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await dialog.getByRole('button', { name: 'Save image' }).click();
      await expect(dialog).toHaveCount(0);
    }
    await viewer.goto(page.url());
    await expect(viewer.getByRole('button', { name: 'Change avatar' })).toHaveCount(0);
    for (const [selector, width] of [['.profile-portrait', 160], ['.profile-cover', 720]] as const) {
      const img = viewer.locator(selector + ' img');
      await expect(img).toHaveJSProperty('naturalWidth', width);
      expect(await img.evaluate(element => {
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.drawImage(element as HTMLImageElement, 0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data[2];
      })).toBe(255);
    }
    await page.reload();
    await page.getByRole('button', { name: 'Remove avatar' }).click();
    await page.locator('.profile-images').getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.locator('.profile-portrait img')).toHaveCount(0);
    await viewer.reload();
    await expect(viewer.locator('.profile-cover img')).toHaveJSProperty('naturalWidth', 720);
    await expect(viewer.locator('.profile-portrait img')).toHaveCount(0);
  } finally { await viewer.close(); }
});
