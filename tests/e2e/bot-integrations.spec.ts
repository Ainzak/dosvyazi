import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { communitySection } from './workspace-navigation';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createInvitation } from './workspace-navigation';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { components } from '../../apps/web/src/api/schema';

const oauthTest = test.extend<{ oauthCallback: string }>({
  oauthCallback: async ({ baseURL }, use) => {
    const app = new URL(baseURL!);
    const redirect = process.env.Mcp__Clients__0__RedirectUri ?? new URL('/mcp-test-callback', app).href;
    const callback = new URL(redirect);
    if (callback.origin === app.origin) {
      await use(redirect);
      return;
    }
    if (callback.protocol !== 'http:' || callback.hostname !== '127.0.0.1') throw new Error('Use an isolated loopback callback for this test.');
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      response.end('OAuth callback received.');
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(Number(callback.port), callback.hostname, resolve);
    });
    try { await use(redirect); }
    finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  },
});

async function register(page: Page, name: string) {
  await page.goto('/register');
  await page.getByLabel('Display name', { exact: true }).fill(name);
  await page.getByLabel('Email address', { exact: true }).fill(`bot-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('Synthetic integration passphrase 42');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: `Welcome, ${name}.` })).toBeVisible();
}

async function createCommunity(page: Page, name: string) {
  await page.goto('/communities');
  await page.getByLabel('Community name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Create community', exact: true }).click();
  await expect(page).toHaveURL(/\/communities\/[a-f0-9-]+$/);
  const id = new URL(page.url()).pathname.split('/').at(-1)!;
  const detail = await page.request.get(`/api/v1/communities/${id}`);
  expect(detail.ok()).toBeTruthy();
  const data = await detail.json() as { channels: { id: string; name: string }[] };
  return { id, general: data.channels.find(channel => channel.name === 'general')!.id };
}

test('private bot posts once, is visible to another member and loses access when revoked', async ({ page, browser }) => {
  test.setTimeout(75_000);
  await register(page, 'Bot owner');
  const other = await createCommunity(page, 'Other bot community');
  const { id, general } = await createCommunity(page, 'Bot community');
  const invitation = await createInvitation(page);
  const peer = await browser.newContext({ baseURL: 'http://127.0.0.1:5174' });
  try {
    const member = await peer.newPage();
    await register(member, 'Bot observer');
    await member.goto('/communities');
    await member.getByLabel('Invitation code', { exact: true }).fill(invitation);
    await member.getByRole('button', { name: 'Join community', exact: true }).click();
    const management = `/api/v1/communities/${id}/integrations`;
    await expect.poll(async () => (await member.request.get(`/api/v1/communities/${id}`)).status()).toBe(200);
    expect((await member.request.get(management)).status()).toBe(404);
    const channelUrl = `/communities/${id}/channels/${general}`;
    await member.goto(channelUrl);
    await expect(member.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();

    await communitySection(page, 'Integrations');
    const botName = page.getByLabel('Bot name', { exact: true });
    await expect(botName).toBeHidden();
    await page.getByText('Create a private bot', { exact: true }).click();
    await botName.fill('Schedule bot');
    expect(await botName.evaluate(input => {
      const label = input.closest('label');
      return !!label && getComputedStyle(input).outlineOffset === '-2px' &&
        input.getBoundingClientRect().top > label.getBoundingClientRect().top;
    })).toBe(true);
    await page.getByRole('checkbox', { name: 'general', exact: true }).check();
    await page.getByRole('button', { name: 'Create bot', exact: true }).click();
    const tokenInput = page.getByLabel('Copy this key now. It is shown once.');
    await expect(tokenInput).toBeVisible();
    const credential = await tokenInput.inputValue();
    const headers = { Authorization: `Bearer ${credential}`, 'Idempotency-Key': crypto.randomUUID() };
    const origin = '/api/integrations/v1';
    const send = (channel: string, content: string) =>
      page.request.post(`${origin}/channels/${channel}/messages`, { headers, data: { content } });
    const structure = await page.request.get(`${origin}/community/structure`, { headers });
    expect(structure.status()).toBe(200);
    expect((await structure.json() as { channels: { id: string }[] }).channels.some(channel => channel.id === other.general)).toBe(false);
    expect((await send(other.general, 'Cross-community message')).status()).toBe(404);
    const first = await send(general, 'Game night starts at seven.');
    expect(first.status()).toBe(201);
    const message = await first.json() as { id: string; authorKind: string };
    expect(message.authorKind).toBe('bot');
    const retry = await send(general, 'Game night starts at seven.');
    expect(retry.status()).toBe(201);
    expect((await retry.json() as { id: string }).id).toBe(message.id);
    expect((await send(general, 'Different text')).status()).toBe(409);
    await expect(member.getByText('Game night starts at seven.', { exact: true })).toHaveCount(1);
    await expect(member.locator('.bot-message-author summary').getByText('Schedule bot', { exact: true })).toBeVisible();
    await expect(member.locator('.bot-message-author summary').getByText('Bot', { exact: true })).toBeVisible();

    await page.getByText('Incoming webhook', { exact: true }).click();
    await page.getByRole('button', { name: 'Create webhook key' }).click();
    const hook = page.getByLabel('Webhook key', { exact: true });
    await expect(hook).toBeVisible();
    const webhook = { Authorization: 'Bearer ' + await hook.inputValue(), 'Idempotency-Key': crypto.randomUUID() };
    const notify = (content = 'Build completed') => page.request.post(origin + '/webhooks', { headers: webhook, data: { content } });
    expect((await notify()).status()).toBe(204);
    expect((await notify()).status()).toBe(204);
    expect((await notify('Different build')).status()).toBe(409);
    await expect(member.getByText('Build completed', { exact: true })).toHaveCount(1);
    expect((await page.request.get(origin + '/community/structure', { headers: webhook })).status()).toBe(401);
    expect((await page.request.post(origin + '/webhooks', { headers, data: { content: 'Wrong token' } })).status()).toBe(401);
    await page.getByRole('button', { name: 'Replace bot key' }).click();
    await expect(tokenInput).toBeVisible();
    const replacement = await tokenInput.inputValue();
    expect((await notify()).status()).toBe(401);
    expect(replacement !== credential).toBe(true);
    expect((await send(general, 'Revoked key')).status()).toBe(401);
    await page.getByRole('button', { name: 'Disable bot', exact: true }).click();
    await expect(page.getByText('Disabled', { exact: true })).toBeVisible();
    expect((await page.request.get(`${origin}/community/structure`, { headers: { Authorization: `Bearer ${replacement}` } })).status()).toBe(401);
    await member.reload();
    await expect(member.getByText('Game night starts at seven.', { exact: true })).toBeVisible();
    await expect(member.locator('.message-row').filter({ hasText: 'Game night starts at seven.' }).locator('.bot-message-author summary').getByText('Schedule bot', { exact: true })).toBeVisible();
  } finally {
    await peer.close();
  }
});

test('local MCP previews a channel batch and applies it only after owner review', async ({ page }) => {
  test.setTimeout(75_000);
  await register(page, 'Plan owner');
  const { id, general } = await createCommunity(page, 'Plan community');
  const root = `/api/v1/communities/${id}`;
  const csrf = (await (await page.request.get('/api/v1/account/csrf')).json() as { requestToken: string }).requestToken;
  const access = await page.request.get(`${root}/access`);
  const policy = await access.json() as components['schemas']['AccessPolicy'];
  const role = { id: crypto.randomUUID(), name: 'Channel manager bot', rank: 3, grants: 97 };
  policy.roles.push(role);
  expect((await page.request.put(`${root}/access`, {
    headers: { 'X-CSRF-TOKEN': csrf }, data: { clientRequestId: crypto.randomUUID(), policy },
  })).status()).toBe(200);
  const setup = await page.request.post(`${root}/integrations`, {
    headers: { 'X-CSRF-TOKEN': csrf }, data: { requestId: crypto.randomUUID(), name: 'Planner', settings: {
      roleId: role.id, channelIds: [general], readStructure: true, sendMessages: false, planChanges: true, applyChanges: true,
    } },
  });
  expect(setup.status()).toBe(201);
  const token = (await setup.json() as { token: string }).token;
  const mcp = new Client({ name: 'dosvyazi-integration-test', version: '1.0.0' });
  await mcp.connect(new StdioClientTransport({
    command: process.execPath, args: ['scripts/bot-mcp.mjs'],
    env: { DOSVYAZI_URL: 'http://127.0.0.1:5174', DOSVYAZI_BOT_TOKEN: token },
  }));
  try {
    expect((await mcp.listTools()).tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['community_preview_role', 'community_preview_gathering']));
    expect((await mcp.callTool({ name: 'community_list_roles' })).isError).not.toBe(true);
    const structure = await mcp.callTool({ name: 'community_get_structure' });
    expect(structure.isError).not.toBe(true);
    const baseRevision = (structure.structuredContent as components['schemas']['BotStructure']).revision;
    const selfGrant = await mcp.callTool({ name: 'community_preview_changes', arguments: { baseRevision, operations: [
      { op: 'setRule', resourceId: general, roleId: role.id, permission: 'send', decision: 'allow' },
    ] } });
    expect(selfGrant.isError).toBe(true);
    const invalid = await mcp.callTool({ name: 'community_preview_changes', arguments: { baseRevision, operations: [
      { op: 'createCategory', ref: 'tournament', name: 'Discarded category' },
      { op: 'createChannel', kind: 'Voice', name: 'Side room', parentRef: 'unknown' },
    ] } });
    expect(invalid.isError).toBe(true);
    const preview = await mcp.callTool({ name: 'community_preview_changes', arguments: { baseRevision, operations: [
      { op: 'createCategory', ref: 'tournament', name: 'Tournament' },
      { op: 'createChannel', kind: 'Text', name: 'rules', parentRef: 'tournament' },
      { op: 'createChannel', kind: 'Voice', name: 'Team Alpha', parentRef: 'tournament' },
      { op: 'createChannel', kind: 'Voice', name: 'Team Beta', parentRef: 'tournament', ref: 'beta' },
      { op: 'createRole', name: 'Spectators', ref: 'spectators' },
      { op: 'setRule', targetRef: 'beta', roleRef: 'spectators', permission: 'speak', decision: 'deny' },
    ] } });
    expect(preview.isError).not.toBe(true);
    const proposed = preview.structuredContent as components['schemas']['StructurePlanDto'] & { reviewUrl: string };
    const planId = proposed.id;
    const apply = () => mcp.callTool({ name: 'community_apply_changes', arguments: { planId } });
    expect((await apply()).isError).toBe(true);
    await page.goto(proposed.reviewUrl);
    await expect(page.getByRole('region', { name: 'Bot change plans' }).getByText('Team Alpha', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Approve plan', exact: true }).click();
    await expect(page.getByText('approved · Tournament · 6')).toBeVisible();
    const result = await apply();
    expect(result.isError).not.toBe(true);
    const applied = result.structuredContent as components['schemas']['StructurePlanDto'];
    expect(applied.status).toBe('applied');
    expect(((await apply()).structuredContent as components['schemas']['StructurePlanDto']).appliedRevision).toBe(applied.appliedRevision);
    const current = await mcp.callTool({ name: 'community_get_structure' });
    const changed = current.structuredContent as components['schemas']['BotStructure'];
    expect(changed.categories).toEqual([expect.objectContaining({ name: 'Tournament' })]);
    expect(changed.channels).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'rules', kind: 'Text' }),
      expect.objectContaining({ name: 'Team Alpha', kind: 'Voice' }),
      expect.objectContaining({ name: 'Team Beta', kind: 'Voice' }),
    ]));
    const explained = await mcp.callTool({ name: 'community_explain_access', arguments: {
      roleId: applied.changes[4]!.resourceId, channelId: applied.changes[3]!.resourceId,
    } });
    expect(explained.structuredContent).toMatchObject({ effective: { speak: false, connect: true } });
    const stale = await mcp.callTool({ name: 'community_preview_changes', arguments: { baseRevision: changed.revision, operations: [
      { op: 'createChannel', kind: 'Text', name: 'Stale channel' },
    ] } });
    expect(stale.isError).not.toBe(true);
    const revisedPolicy = await (await page.request.get(`${root}/access`)).json() as components['schemas']['AccessPolicy'];
    expect((await page.request.put(`${root}/access`, {
      headers: { 'X-CSRF-TOKEN': csrf }, data: { clientRequestId: crypto.randomUUID(), policy: revisedPolicy },
    })).status()).toBe(200);
    const staleId = (stale.structuredContent as components['schemas']['StructurePlanDto']).id;
    expect((await page.request.put(`${root}/integrations/change-plans/${staleId}/review`, {
      headers: { 'X-CSRF-TOKEN': csrf }, data: { approve: true },
    })).status()).toBe(409);
  } finally {
    await mcp.close();
  }
});

test('slash commands return a private reply and lose delivery after channel access is removed', async ({ page }) => {
  await register(page, 'Commands owner');
  const { id, general } = await createCommunity(page, 'Commands community');
  const root = `/api/v1/communities/${id}`;
  const csrf = (await (await page.request.get('/api/v1/account/csrf')).json() as { requestToken: string }).requestToken;
  const settings = { roleId: id, channelIds: [general], readStructure: false, sendMessages: true, commandsEnabled: true };
  const setup = await page.request.post(`${root}/integrations`, {
    headers: { 'X-CSRF-TOKEN': csrf }, data: { requestId: crypto.randomUUID(), name: 'Schedule bot', settings },
  });
  expect(setup.status()).toBe(201);
  const installed = await setup.json() as { token: string; bot: { id: string } };
  const headers = { Authorization: `Bearer ${installed.token}` };
  const api = '/api/integrations/v1';
  expect((await page.request.put(`${api}/commands`, { headers, data: { commands: [{
    name: 'расписание', description: 'Show game night plans', arguments: [
      { name: 'day', type: 'string', required: true },
      { name: 'starts_at', type: 'string', required: true },
      { name: 'title', type: 'string', required: false },
    ], publicResponse: false,
  }] } })).status()).toBe(200);
  await page.goto(`/communities/${id}/channels/${general}`);
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('/');
  await page.getByRole('button', { name: '/расписание · Schedule bot' }).click();
  const form = page.getByRole('form', { name: '/расписание · Schedule bot' });
  await expect(form.getByLabel('day')).toBeFocused();
  expect(await form.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await form.getByLabel('day').press('Escape');
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused();
  await page.getByRole('button', { name: '/расписание · Schedule bot' }).click();
  await page.getByLabel('day', { exact: true }).fill('Friday');
  await page.getByLabel('starts_at', { exact: true }).fill('19:00');
  await page.getByRole('button', { name: 'Run bot command' }).click();
  await expect(page.getByText(/Waiting for the bot/)).toBeVisible();
  const eventsResponse = await page.request.get(`${api}/events`, { headers });
  expect(eventsResponse.ok()).toBeTruthy();
  const events = await eventsResponse.json() as { items: { id: string; arguments: { day: string } }[]; nextCursor: string };
  expect(events.items).toHaveLength(1);
  const event = events.items[0]!;
  expect(event.arguments.day).toBe('Friday');
  const streamUrl = new URL(api + '/events/stream', page.url());
  const openStream = (cursor?: string) => fetch(streamUrl, {
    headers: cursor ? { ...headers, 'Last-Event-ID': cursor } : headers, signal: AbortSignal.timeout(10000),
  });
  const stream = await openStream();
  expect(stream.status).toBe(200);
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  let frame = '';
  while (!frame.includes('\n\n')) frame += (await reader.read()).value;
  expect(frame).toContain('id: ' + event.id);
  expect(frame).toContain('"day":"Friday"');
  expect((await openStream()).status).toBe(409);
  await reader.cancel();
  await expect.poll(async () => (await openStream(crypto.randomUUID())).status).toBe(410);
  const resumed = await openStream(events.nextCursor);
  const resumedReader = resumed.body!.pipeThrough(new TextDecoderStream()).getReader();
  expect((await resumedReader.read()).value).toContain(': connected');
  const response = { headers, data: { content: 'Friday, 19:00.' } };
  expect((await page.request.post(`${api}/interactions/${event.id}/respond`, response)).status()).toBe(200);
  expect((await page.request.post(`${api}/interactions/${event.id}/respond`, response)).status()).toBe(200);
  await expect(page.getByRole('region', { name: 'Bot command response' }).getByText('Friday, 19:00.')).toBeVisible();
  const snapshot = await page.request.get(`${root}/channels/${general}/messages`);
  expect((await snapshot.json() as { messages: unknown[] }).messages).toEqual([]);
  const url = api + '/channels/' + general + '/messages';
  const post = { headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() }, data: { content: 'Pick a time',
    card: { title: 'Party signup', actions: [{ label: 'Sign up', command: 'расписание', choices: { day: ['Friday', 'Saturday'] } }] } } };
  const created = await page.request.post(url, post);
  expect(created.status()).toBe(201);
  const card = await created.json() as { id: string };
  await page.getByRole('button', { name: 'Sign up', exact: true }).click();
  await form.getByLabel('day').selectOption('Saturday');
  await form.getByLabel('starts_at').fill('20:00');
  await form.getByRole('button', { name: 'Run bot command' }).click();
  await expect.poll(async () => (await (await page.request.get(api + '/events?after=' + events.nextCursor, { headers })).json()).items)
    .toMatchObject([{ sourceMessageId: card.id, arguments: { day: 'Saturday' } }]);
  const next = (await resumedReader.read()).value;
  expect(next).toContain('"day":"Saturday"');
  expect(next).not.toContain(event.id);
  await resumedReader.cancel();
  const edit = { headers, data: { expectedVersion: 1, content: 'Signup closed', card: null } };
  expect((await page.request.put(url + '/' + card.id, edit)).status()).toBe(200);
  expect((await page.request.put(url + '/' + card.id, edit)).status()).toBe(200);
  await expect(page.getByText('Signup closed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign up', exact: true })).toHaveCount(0);
  expect((await page.request.put(`${root}/integrations/${installed.bot.id}`, {
    headers: { 'X-CSRF-TOKEN': csrf }, data: { ...settings, channelIds: [] },
  })).status()).toBe(200);
  const after = await page.request.get(`${api}/events?after=${events.nextCursor}`, { headers });
  expect((await after.json() as { items: unknown[] }).items).toEqual([]);
  expect((await page.request.post(`${api}/interactions/${event.id}/respond`, response)).status()).toBe(404);
});

test('a bot application installs by link for owners and admins with commands already registered', async ({ page, browser, baseURL }) => {
  test.setTimeout(75_000);
  await register(page, 'Application developer');
  const first = await createCommunity(page, 'First bot installation');
  const second = await createCommunity(page, 'Second bot installation');
  const invite = await createInvitation(page);
  await page.goto('/bot-applications');
  await page.getByLabel('Bot name', { exact: true }).fill('Reusable bot');
  await page.getByLabel('Description', { exact: true }).fill('Posts scheduled announcements.');
  await page.getByRole('checkbox', { name: 'Send messages', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Accept slash commands', exact: true }).check();
  await page.getByRole('button', { name: 'Create application', exact: true }).click();
  const appKey = await page.getByLabel('Copy this key now. It is shown once.').inputValue();
  const link = await page.getByLabel('Installation link').inputValue();
  const api = '/api/integrations/v1';
  const applicationHeaders = { Authorization: `Bearer ${appKey}` };
  const registerCommands = (description: string) => page.request.put(`${api}/applications/commands`, {
    headers: applicationHeaders, data: { commands: [{ name: 'schedule', description, arguments: [], publicResponse: false }] },
  });
  expect((await registerCommands('View the schedule')).status()).toBe(200);
  const install = async (installer: Page, group: typeof first) => {
    await installer.goto(link);
    await installer.getByRole('combobox', { name: 'Community', exact: true }).selectOption(group.id);
    await expect(installer.getByRole('checkbox', { name: 'general', exact: true })).toBeChecked();
    await installer.getByRole('button', { name: 'Install bot', exact: true }).click();
    await expect(installer).toHaveURL(new RegExp(`/communities/${group.id}#community-integrations$`));
    await expect(installer.getByRole('heading', { name: 'Reusable bot · Bot' })).toBeVisible();
  };
  await install(page, first);
  const csrf = (await (await page.request.get('/api/v1/account/csrf')).json() as { requestToken: string }).requestToken;
  const firstRoot = `/api/v1/communities/${first.id}`;
  const firstPolicy = await (await page.request.get(`${firstRoot}/access`)).json() as components['schemas']['AccessPolicy'];
  const replacementRole = { id: crypto.randomUUID(), name: 'Bot replacement role', rank: 1, grants: 3 };
  firstPolicy.roles.push(replacementRole);
  expect((await page.request.put(`${firstRoot}/access`, {
    headers: { 'X-CSRF-TOKEN': csrf }, data: { clientRequestId: crypto.randomUUID(), policy: firstPolicy },
  })).status()).toBe(200);
  await page.reload();
  const installedBot = page.getByRole('listitem', { name: 'Reusable bot' });
  await expect(page.getByLabel('Bot name', { exact: true })).toBeHidden();
  await expect(installedBot.getByText('Current bot role: everyone')).toBeVisible();
  await page.getByText('Change bot role and permissions', { exact: true }).click();
  const editRole = installedBot.getByRole('combobox', { name: 'Bot role', exact: true });
  await editRole.selectOption(replacementRole.id);
  await expect(installedBot.getByText('Current bot role: everyone')).toBeVisible();
  await page.getByRole('button', { name: 'Save bot permissions', exact: true }).click();
  await expect(installedBot.getByText('Bot role and permissions saved.')).toBeVisible();
  await expect(installedBot.getByText('Current bot role: Bot replacement role')).toBeVisible();
  await page.reload();
  await page.getByText('Change bot role and permissions', { exact: true }).click();
  await expect(installedBot.getByText('Current bot role: Bot replacement role')).toBeVisible();
  await expect(editRole).toHaveValue(replacementRole.id);
  const adminContext = await browser.newContext({ baseURL });
  try {
    const admin = await adminContext.newPage();
    await register(admin, 'Community admin');
    await admin.goto('/communities');
    await admin.getByLabel('Invitation code', { exact: true }).fill(invite);
    await admin.getByRole('button', { name: 'Join community', exact: true }).click();
    const root = `/api/v1/communities/${second.id}`;
    await expect.poll(async () => (await admin.request.get(root)).status()).toBe(200);
    const adminCsrf = (await (await admin.request.get('/api/v1/account/csrf')).json() as { requestToken: string }).requestToken;
    const requestInstall = (roleId: string, channelId = second.general) => admin.request.post(new URL(link).pathname.replace('/bot-applications/', '/api/v1/bot-applications/'), {
      headers: { 'X-CSRF-TOKEN': adminCsrf }, data: { communityId: second.id, roleId, channelIds: [channelId],
        capabilities: { commandsEnabled: true, sendMessages: true, readStructure: false } },
    });
    expect((await requestInstall(second.id)).status()).toBe(404);
    const profile = await (await admin.request.get('/api/v1/account/me')).json() as { id: string };
    const policy = await (await page.request.get(`${root}/access`)).json() as components['schemas']['AccessPolicy'];
    const adminRole = { id: crypto.randomUUID(), name: 'Community manager', rank: 10, grants: 96 };
    const higherRole = { id: crypto.randomUUID(), name: 'Higher role', rank: 20, grants: 3 };
    const privateChannel = crypto.randomUUID();
    policy.roles.push(adminRole, higherRole);
    policy.channels.push({ id: privateChannel, name: 'private', categoryId: null, kind: 'Text' });
    policy.channelRules.push({ resourceId: privateChannel, roleId: second.id, allow: 0, deny: 1 });
    policy.members = policy.members.filter(member => member.userId !== profile.id);
    policy.members.push({ userId: profile.id, roleIds: [adminRole.id] });
    expect((await page.request.put(`${root}/access`, {
      headers: { 'X-CSRF-TOKEN': csrf }, data: { clientRequestId: crypto.randomUUID(), policy },
    })).status()).toBe(200);
    expect((await requestInstall(higherRole.id)).status()).toBe(403);
    expect((await requestInstall(second.id, privateChannel)).status()).toBe(403);
    await install(admin, second);
  } finally {
    await adminContext.close();
  }
  const list = await page.request.get(`${api}/applications/installations`, { headers: applicationHeaders });
  expect(list.status()).toBe(200);
  const installations = await list.json() as { id: string; communityId: string }[];
  expect(installations).toHaveLength(2);
  const firstId = installations.find(item => item.communityId === first.id)!.id;
  const secondId = installations.find(item => item.communityId === second.id)!.id;
  const commands = (group: typeof first) => page.request.get(`/api/v1/communities/${group.id}/channels/${group.general}/bot-commands`);
  for (const group of [first, second])
    expect(await (await commands(group)).json()).toMatchObject([{ definition: { name: 'schedule', description: 'View the schedule' } }]);
  expect((await registerCommands('Updated schedule')).status()).toBe(200);
  for (const group of [first, second])
    expect(await (await commands(group)).json()).toMatchObject([{ definition: { name: 'schedule', description: 'Updated schedule' } }]);
  const exchange = async (id: string) => {
    const response = await page.request.post(`${api}/applications/installations/${id}/token`, { headers: applicationHeaders });
    expect(response.status()).toBe(200);
    return (await response.json() as { token: string }).token;
  };
  const firstKey = await exchange(firstId);
  const secondKey = await exchange(secondId);
  const post = (token: string, channel: string) => page.request.post(`${api}/channels/${channel}/messages`, {
    headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': crypto.randomUUID() }, data: { content: 'Reusable update' },
  });
  expect((await post(appKey, first.general)).status()).toBe(403);
  expect((await post(firstKey, second.general)).status()).toBe(404);
  expect((await post(firstKey, first.general)).status()).toBe(201);
  expect((await page.request.delete(`/api/v1/communities/${first.id}/integrations/${firstId}`, { headers: { 'X-CSRF-TOKEN': csrf } })).status()).toBe(200);
  expect((await post(firstKey, first.general)).status()).toBe(401);
  expect((await post(secondKey, second.general)).status()).toBe(201);
});

oauthTest('remote MCP discovers OAuth, honors read-only consent and revokes access', async ({ page, oauthCallback }) => {
  test.skip(process.env.Mcp__Enabled !== 'true', 'Requires the configured test OAuth client.');
  await register(page, 'Remote MCP owner');
  const { id, general } = await createCommunity(page, 'Remote MCP community');
  const root = `/api/v1/communities/${id}`;
  const csrf = (await (await page.request.get('/api/v1/account/csrf')).json() as { requestToken: string }).requestToken;
  const setup = await page.request.post(`${root}/integrations`, { headers: { 'X-CSRF-TOKEN': csrf }, data: {
    requestId: crypto.randomUUID(), name: 'Remote reader', settings: { roleId: id, channelIds: [general], readStructure: true, sendMessages: false },
  } });
  expect(setup.status()).toBe(201);
  const origin = 'http://127.0.0.1:5174';
  const resource = origin + '/mcp';
  const metadata = await page.request.get('/.well-known/oauth-protected-resource/mcp');
  expect(metadata.status()).toBe(200);
  expect((await metadata.json() as { resource: string }).resource).toBe(resource);
  const discovery = await page.request.get('/.well-known/oauth-authorization-server');
  expect(discovery.status()).toBe(200);
  const unauthenticated = await page.request.post('/mcp', { data: {} });
  expect(unauthenticated.status()).toBe(401);
  expect(unauthenticated.headers()['www-authenticate']).toContain('resource_metadata=');
  const redirect = oauthCallback;
  const verifier = randomBytes(48).toString('base64url');
  const parameters = new URLSearchParams({
    client_id: 'dosvyazi-e2e', redirect_uri: redirect, response_type: 'code', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), resource, scope: 'structure.read offline_access', state: crypto.randomUUID(),
  });
  const wrongResource = new URLSearchParams(parameters);
  wrongResource.set('resource', origin + '/different-resource');
  const rejected = await page.request.get('/oauth/mcp/authorize?' + wrongResource, { maxRedirects: 0 });
  if (rejected.status() === 302) expect(new URL(rejected.headers()['location']!).searchParams.get('error')).toBe('invalid_target');
  else expect(await rejected.text()).toContain('invalid_target');
  await page.goto('/oauth/mcp/authorize?' + parameters);
  await expect(page.getByRole('heading', { name: 'Connect an AI client' })).toBeVisible();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page).toHaveURL(/mcp-test-callback\?.*code=/);
  const callback = new URL(page.url());
  expect(callback.searchParams.get('state')).toBe(parameters.get('state'));
  const token = await page.request.post('/oauth/mcp/token', { form: {
    grant_type: 'authorization_code', client_id: 'dosvyazi-e2e', redirect_uri: redirect, resource, code_verifier: verifier,
    code: callback.searchParams.get('code')!,
  } });
  expect(token.status()).toBe(200);
  const { access_token: accessToken, refresh_token: refreshToken } = await token.json() as { access_token: string; refresh_token: string };
  expect(refreshToken).toBeTruthy();
  const mcp = new Client({ name: 'dosvyazi-remote-test', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(resource), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
  try {
    expect((await mcp.listTools()).tools.map(tool => tool.name)).toContain('account_read_channel_messages');
    expect((await mcp.callTool({ name: 'community_get_structure' })).isError).not.toBe(true);
    expect((await mcp.callTool({ name: 'account_list_communities' })).isError).toBe(true);
    expect((await mcp.callTool({ name: 'community_preview_gathering', arguments: {
      baseRevision: '1', gathering: { title: 'Denied', localStart: '2030-01-01T10:00', timeZoneId: 'UTC', recipients: ['Test'] },
    } })).isError).toBe(true);
    expect((await mcp.callTool({ name: 'community_apply_changes', arguments: { planId: crypto.randomUUID() } })).isError).toBe(true);
    const grants = await page.request.get(`${root}/integrations/mcp-grants`);
    const rows = await grants.json() as { id: string }[];
    expect(rows).toHaveLength(1);
    expect((await page.request.delete(`${root}/integrations/mcp-grants/${rows[0]!.id}`, { headers: { 'X-CSRF-TOKEN': csrf } })).status()).toBe(204);
    expect((await mcp.callTool({ name: 'community_get_structure' })).isError).toBe(true);
    const refresh = await page.request.post('/oauth/mcp/token', { form: {
      grant_type: 'refresh_token', client_id: 'dosvyazi-e2e', resource, refresh_token: refreshToken,
    } });
    expect(refresh.status()).toBe(400);
  } finally {
    await mcp.close();
  }
});

oauthTest('an account MCP client reads an approved channel by name and loses access after disconnect', async ({ page, browser, baseURL, oauthCallback }) => {
  test.skip(process.env.Mcp__Enabled !== 'true', 'Requires the configured test OAuth client.');
  test.setTimeout(75_000);
  await register(page, 'Chat owner');
  const shared = await createCommunity(page, 'Shared agent community');
  const invite = await createInvitation(page);
  const root = `/api/v1/communities/${shared.id}`;
  const csrf = (await (await page.request.get('/api/v1/account/csrf')).json() as { requestToken: string }).requestToken;
  const policy = await (await page.request.get(`${root}/access`)).json() as components['schemas']['AccessPolicy'];
  const hidden = crypto.randomUUID();
  policy.channels.push({ id: hidden, categoryId: null, name: 'hidden-agent-test', kind: 'Text' });
  policy.channelRules.push({ resourceId: hidden, roleId: shared.id, allow: 0, deny: 1 });
  expect((await page.request.put(`${root}/access`, {
    headers: { 'X-CSRF-TOKEN': csrf }, data: { clientRequestId: crypto.randomUUID(), policy },
  })).status()).toBe(200);
  for (const content of ['Earlier note', 'Latest note'])
    expect((await page.request.post(`${root}/channels/${shared.general}/messages`, {
      headers: { 'X-CSRF-TOKEN': csrf }, data: { content, clientMessageId: crypto.randomUUID() },
    })).status()).toBe(201);
  const context = await browser.newContext({ baseURL });
  try {
    const member = await context.newPage();
    await register(member, 'Chat reader');
    const unshared = await createCommunity(member, 'Unshared agent community');
    await member.goto('/communities');
    await member.getByLabel('Invitation code', { exact: true }).fill(invite);
    await member.getByRole('button', { name: 'Join community', exact: true }).click();
    await expect.poll(async () => (await member.request.get(root)).status()).toBe(200);

    const resource = new URL('/mcp', baseURL!).href;
    const verifier = randomBytes(48).toString('base64url');
    const parameters = new URLSearchParams({
      client_id: 'dosvyazi-e2e', redirect_uri: oauthCallback, response_type: 'code', code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), resource, scope: 'chat.read offline_access', state: crypto.randomUUID(),
    });
    await member.goto('/oauth/mcp/authorize?' + parameters);
    await expect(member.getByRole('checkbox', { name: 'Unshared agent community', exact: true })).not.toBeChecked();
    await member.getByRole('checkbox', { name: 'Shared agent community', exact: true }).check();
    await member.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(member).toHaveURL(/mcp-test-callback\?.*code=/);
    const callback = new URL(member.url());
    expect(callback.searchParams.get('state')).toBe(parameters.get('state'));
    const token = await member.request.post('/oauth/mcp/token', { form: {
      grant_type: 'authorization_code', client_id: 'dosvyazi-e2e', redirect_uri: oauthCallback, resource, code_verifier: verifier,
      code: callback.searchParams.get('code')!,
    } });
    expect(token.status()).toBe(200);
    const access = await token.json() as { access_token: string; refresh_token: string };
    const mcp = new Client({ name: 'dosvyazi-account-test', version: '1.0.0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(resource), { requestInit: { headers: { Authorization: `Bearer ${access.access_token}` } } }));
    try {
      const list = await mcp.callTool({ name: 'account_list_communities' });
      expect(JSON.stringify(list)).toContain('Shared agent community');
      expect(JSON.stringify(list)).not.toContain('Unshared agent community');
      const channels = await mcp.callTool({ name: 'account_list_text_channels', arguments: { community: shared.id } });
      expect(JSON.stringify(channels)).toContain('general');
      expect(JSON.stringify(channels)).not.toContain('hidden-agent-test');
      const read = (community: string, channel: string) =>
        mcp.callTool({ name: 'account_read_channel_messages', arguments: { community, channel, limit: 1 } });
      const history = await read('shared agent community', '#general');
      expect(history.structuredContent).toMatchObject({ messages: [{ content: 'Latest note', authorName: 'Chat owner' }] });
      expect((await read(shared.id, hidden)).isError).toBe(true);
      expect((await read(unshared.id, unshared.general)).isError).toBe(true);
      expect((await mcp.callTool({ name: 'community_get_structure' })).isError).toBe(true);
      await member.goto('/account');
      await member.getByRole('button', { name: 'Disconnect AI client', exact: true }).click();
      await expect(member.getByText('No AI clients can read your community chats.')).toBeVisible();
      expect((await read(shared.id, shared.general)).isError).toBe(true);
      const refresh = await member.request.post('/oauth/mcp/token', { form: {
        grant_type: 'refresh_token', client_id: 'dosvyazi-e2e', resource, refresh_token: access.refresh_token,
      } });
      expect(refresh.status()).toBe(400);
    } finally {
      await mcp.close();
    }
  } finally {
    await context.close();
  }
});

test('developer guide installs a working bot and restricts usage to the owner', async ({ page, browser, baseURL }, info) => {
  test.setTimeout(75_000);
  await register(page, 'Sample developer');
  const group = await createCommunity(page, 'Developer playground');
  await page.goto('/bot-applications');
  await page.getByText('Run your first bot with /ping').click();
  for (const name of ['dosvyazi.ts', 'ping.ts']) {
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name, exact: true }).click();
    await (await download).saveAs(info.outputPath(name));
  }
  const spec = await (await page.request.get('/bot-api.openapi.json')).json();
  expect(spec.paths['/api/integrations/v1/applications/commands'].put.requestBody.content['application/json'].example.commands[0].name).toBe('ping');
  await page.getByLabel('Bot name', { exact: true }).fill('Sample bot');
  await page.getByLabel('Description', { exact: true }).fill('Checks connectivity.');
  await page.getByRole('checkbox', { name: 'Accept slash commands', exact: true }).check();
  await page.getByRole('button', { name: 'Create application', exact: true }).click();
  const key = await page.getByLabel('Copy this key now. It is shown once.').inputValue();
  const link = await page.getByLabel('Installation link').inputValue();
  const root = '/api/v1' + new URL(link).pathname.replace('/install', '');
  const dashboard = async () => (await page.request.get(root + '/dashboard')).json() as Promise<components['schemas']['DeveloperSummary']>;
  const revision = (await dashboard()).revision;
  await page.route('**/dashboard', route => route.abort(), { times: 1 });
  await page.getByText('Developer tools', { exact: true }).click();
  await expect(page.locator('.developer-tools [role=alert]')).toBeVisible();
  await page.getByRole('button', { name: 'Refresh usage' }).click();
  await page.getByRole('button', { name: 'Add /ping example' }).click();
  await page.getByRole('button', { name: 'Add argument' }).click();
  await expect(page.getByLabel('Argument name')).toBeVisible();
  await page.getByRole('button', { name: 'Remove argument' }).click();
  expect(await page.locator('.developer-portal').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Publish to all installations' }).click();
  await expect(page.getByText('Commands published.', { exact: true })).toBeVisible();
  const { commands } = await dashboard();
  expect(commands[0]?.name).toBe('ping');
  async function publish(actor: Page, list = commands) {
    const csrf = (await (await actor.request.get('/api/v1/account/csrf')).json()).requestToken;
    return actor.request.put(root + '/commands', { data: { revision, commands: list }, headers: { 'X-CSRF-TOKEN': csrf } });
  }
  expect((await publish(page)).status()).toBe(200);
  expect((await publish(page, [])).status()).toBe(409);
  const peer = await browser.newContext({ baseURL: baseURL! });
  try {
    const visitor = await peer.newPage();
    await register(visitor, 'Sample visitor');
    expect((await visitor.request.get(root + '/dashboard')).status()).toBe(404);
    expect((await publish(visitor)).status()).toBe(404);
  } finally { await peer.close(); }
  const invalid = await page.request.put('/api/integrations/v1/applications/commands', {
    headers: { Authorization: 'Bearer ' + key },
    data: { commands: [{ name: 'bad name', description: 'private value', arguments: [], publicResponse: false }] },
  });
  expect(invalid.status()).toBe(422);
  await expect.poll(async () => (await dashboard()).failures[0]?.status).toBe(422);
  const summary = JSON.stringify(await dashboard());
  expect(summary.includes(key)).toBe(false);
  expect(summary).not.toContain('private value');
  await page.getByRole('link', { name: 'Install bot', exact: true }).click();
  await page.getByRole('combobox', { name: 'Community', exact: true }).selectOption(group.id);
  await expect(page.getByRole('checkbox', { name: 'general', exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'Install bot', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/communities/' + group.id + '#community-integrations$'));
  await page.goto('/communities/' + group.id + '/channels/' + group.general);
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('/ping');
  await page.getByRole('button', { name: '/ping · Sample bot' }).click();
  await page.getByRole('button', { name: 'Run bot command' }).click();
  await expect(page.getByText(/Waiting for the bot/)).toBeVisible();
  const { stderr } = await promisify(execFile)(process.execPath, [info.outputPath('ping.ts'), '--once'], {
    env: { ...process.env, DOSVYAZI_URL: new URL(link).origin, DOSVYAZI_APP_KEY: key }, timeout: 20000,
  });
  expect(stderr).not.toContain('failed');
  await expect(page.getByText(/Pong!/)).toBeVisible();
  expect(await dashboard()).toMatchObject({ installations: 1, invocations: 1, answered: 1, expired: 0 });
});

test('reviewed gatherings, role visibility, rollback and per-bot quotas', async ({ page, browser, baseURL }) => {
  test.setTimeout(110_000);
  await register(page, 'Event owner');
  const { id, general } = await createCommunity(page, 'Team planning');
  const code = await createInvitation(page);
  const peer = await browser.newContext({ baseURL: baseURL! });
  const client = new Client({ name: 'review-test', version: '1.0.0' });
  try {
    const member = await peer.newPage();
    await register(member, 'Event guest');
    await member.goto('/communities');
    await member.getByLabel('Invitation code', { exact: true }).fill(code);
    await member.getByRole('button', { name: 'Join community', exact: true }).click();
    const root = '/api/v1/communities/' + id;
    const management = root + '/integrations';
    await expect.poll(async () => (await member.request.get(root)).status()).toBe(200);
    const headers = { 'X-CSRF-TOKEN': (await (await page.request.get('/api/v1/account/csrf')).json()).requestToken };
    const policy = await (await page.request.get(root + '/access')).json() as components['schemas']['AccessPolicy'];
    const manager = crypto.randomUUID(), guest = crypto.randomUUID();
    policy.roles.push({ id: manager, name: 'Manager', grants: 99, rank: 3 }, { id: guest, name: 'Guests', grants: 1, rank: 1 });
    policy.channelRules.push({ resourceId: general, roleId: guest, allow: 0, deny: 1 });
    expect((await page.request.put(root + '/access', { headers, data: { clientRequestId: crypto.randomUUID(), policy } })).status()).toBe(200);
    expect((await member.request.get(management + '/roles/' + guest + '/preview')).status()).toBe(404);
    expect((await member.request.get(management + '/limits')).status()).toBe(404);
    const bot = await page.request.post(management, { headers, data: {
      requestId: crypto.randomUUID(), name: 'Event planner', settings: {
        roleId: manager, channelIds: [general], readStructure: true, sendMessages: true, planChanges: true, applyChanges: true,
      },
    } });
    expect(bot.status()).toBe(201);
    const token = (await bot.json()).token;
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ['scripts/bot-mcp.mjs'],
      env: { DOSVYAZI_URL: new URL(page.url()).origin, DOSVYAZI_BOT_TOKEN: token } }));
    const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
    const structure = async () => (await call('community_get_structure')).structuredContent as components['schemas']['BotStructure'];
    const baseRevision = (await structure()).revision;
    const gathering = {
      title: 'Weekend practice', game: 'Chess', localStart: new Date(Date.now() + 86400000).toISOString().slice(0, 16),
      timeZoneId: 'UTC', recipients: ['Event guest'], reminderMinutes: 15, voiceRoom: true,
    };
    const propose = (recipients: string[], requestId = crypto.randomUUID()) =>
      call('community_preview_gathering', { baseRevision, requestId, gathering: { ...gathering, recipients } });
    expect((await propose(['Unknown player'])).isError).toBe(true);
    expect((await propose(['Event guest', 'Event guest'])).isError).toBe(true);
    type Plan = components['schemas']['StructurePlanDto'] & { reviewUrl: string };
    const requestId = crypto.randomUUID();
    const planned = await propose(gathering.recipients, requestId);
    expect(planned.isError, JSON.stringify(planned.content)).not.toBe(true);
    const event = planned.structuredContent as Plan;
    expect((await propose(gathering.recipients, requestId)).structuredContent).toMatchObject({ id: event.id });
    const apply = (planId: string) => call('community_apply_changes', { planId });
    const eventPath = root + '/gatherings/' + event.changes[0]!.resourceId;
    expect((await apply(event.id)).isError).toBe(true);
    expect((await member.request.get(eventPath)).status()).toBe(404);
    expect((await page.request.put(management + '/change-plans/' + event.id + '/review', { headers, data: { approve: true } })).status()).toBe(409);
    await page.goto(event.reviewUrl);
    const region = page.getByRole('region', { name: 'Bot change plans' });
    await expect(region.getByText('Event guest')).toBeVisible({ timeout: 20000 });
    await expect(region.getByText('Your reminder: 15 min before the start')).toBeVisible();
    expect(await region.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await region.getByRole('button', { name: 'Approve invitations' }).click();
    await expect(region.getByText('approved · Weekend practice · 1')).toBeVisible();
    expect((await member.request.get(eventPath)).status()).toBe(404);
    const result = await apply(event.id);
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    expect((await apply(event.id)).structuredContent).toMatchObject({ status: 'applied' });
    expect(await (await member.request.get(eventPath)).json()).toMatchObject({ voiceEnabled: true, invites: [{ name: 'Event guest' }] });
    expect(await (await page.request.get(eventPath + '/preparation')).json()).toMatchObject({ reminder: { minutes: 15 } });
    expect(await (await member.request.get(eventPath + '/preparation')).json()).toMatchObject({ reminder: { minutes: null } });
    const simulate = async () => (await call('community_preview_role', { roleId: guest })).structuredContent as components['schemas']['RolePreview'];
    expect((await simulate()).channels.some(c => c.id === general)).toBe(false);
    expect((await simulate()).channels.some(c => c.name === gathering.title)).toBe(false);
    await page.getByText('Role preview and spam controls', { exact: true }).click();
    await page.getByLabel('Preview role').selectOption(guest);
    await expect(page.getByRole('button', { name: 'Refresh preview' })).toBeEnabled();
    await expect(page.locator('.admin-safety')).not.toContainText('general');
    await page.getByLabel('Preview role').selectOption(manager);
    await expect(page.locator('.admin-safety')).toContainText('general');
    await page.getByLabel('Check permission').selectOption('send');
    await expect(page.getByText('Mismatches in visible channels: 1')).toBeVisible();
    await page.getByLabel('Messages per minute').fill('1');
    await page.getByLabel('Plans per hour').fill('3');
    await page.getByRole('button', { name: 'Save limits' }).click();
    await expect(page.getByText('Limits saved.')).toBeVisible();
    const send = (key: string) => page.request.post('/api/integrations/v1/channels/' + general + '/messages', {
      headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': key }, data: { content: 'Practice' },
    });
    const sendId = crypto.randomUUID();
    expect((await send(sendId)).status()).toBe(201);
    expect((await send(sendId)).status()).toBe(201);
    expect((await send(crypto.randomUUID())).status()).toBe(429);
    const preview = async (operations: unknown[]) => call('community_preview_changes', { baseRevision: (await structure()).revision, operations });
    const review = async (proposal: Plan, button: string) => {
      await page.goto(proposal.reviewUrl);
      const card = region.locator('details').filter({ hasText: proposal.id }).first();
      await card.getByRole('button', { name: button }).click({ timeout: 20000 });
      await expect(card.locator('summary')).toContainText('approved');
      expect((await apply(proposal.id)).structuredContent).toMatchObject({ status: 'applied' });
    };
    const forward = await preview([
      { op: 'renameChannel', resourceId: general, name: 'practice' },
      { op: 'setRule', resourceId: general, roleId: guest, permission: 'view', decision: 'inherit' },
    ]);
    expect(forward.isError, JSON.stringify(forward.content)).not.toBe(true);
    const plan = forward.structuredContent as Plan;
    await review(plan, 'Approve plan');
    expect((await simulate()).channels.some(c => c.name === 'practice')).toBe(true);
    const undo = await preview([{ op: 'rollback', resourceId: plan.id }]);
    expect(undo.isError, JSON.stringify(undo.content)).not.toBe(true);
    const inverse = undo.structuredContent as Plan;
    expect((await apply(inverse.id)).isError).toBe(true);
    await review(inverse, 'Approve rollback');
    expect((await simulate()).channels.some(c => c.id === general)).toBe(false);
    expect((await structure()).channels.some(c => c.name === 'general')).toBe(true);
    const limited = await preview([{ op: 'renameChannel', resourceId: general, name: 'too-many' }]);
    expect(JSON.stringify(limited.content)).toContain('429');
  } finally { await client.close(); await peer.close(); }
});
