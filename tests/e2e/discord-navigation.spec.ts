import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { closeWorkspaceNavigation, communityMenu, createInvitation, openWorkspaceNavigation, preferJoinMuted, workspaceLink } from './workspace-navigation';
test.use({ serviceWorkers: 'block' });

async function register(page: Page, name: string) {
  await page.goto('/register');
  await page.getByLabel('Display name', { exact: true }).fill(name);
  await page.getByLabel('Email address', { exact: true }).fill(`navigation-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('Synthetic navigation passphrase 42');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: `Welcome, ${name}.` })).toBeVisible();
}
const dock = (page: Page) => page.getByRole('region', { name: 'Voice controls', exact: true });
const inRoom = (page: Page) => page.getByRole('list', { name: 'In Voice room', exact: true });

test('community menu, one-click voice, sidebar voice names, join preference and member list', async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  await register(page, 'Nav owner');
  await page.goto('/communities');
  await page.getByLabel('Community name', { exact: true }).fill('Discord habits');
  await page.getByRole('button', { name: 'Create community', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Discord habits', exact: true })).toBeVisible();

  // Owner menu: community actions live under the community name, not in the channel list.
  await communityMenu(page);
  const menu = page.getByRole('group', { name: 'Community menu', exact: true });
  for (const name of ['Invite people', 'Create channel']) await expect(menu.getByRole('button', { name, exact: true })).toBeVisible();
  for (const name of ['Community settings', 'Plan a gathering', 'My permissions']) await expect(menu.getByRole('link', { name, exact: true })).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Leave community', exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('community-menu.png') });
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await closeWorkspaceNavigation(page);
  const code = await createInvitation(page);

  const memberContext = await browser.newContext({ baseURL: 'http://127.0.0.1:5174', viewport: page.viewportSize()!, permissions: ['microphone'] });
  try {
    const member = await memberContext.newPage();
    await register(member, 'Nav member'); await member.goto('/communities');
    await member.getByLabel('Invitation code', { exact: true }).fill(code);
    await member.getByRole('button', { name: 'Join community', exact: true }).click();
    await expect(member.getByRole('heading', { name: 'Discord habits', exact: true })).toBeVisible();
    // Ordinary members see no management actions, but can leave.
    await communityMenu(member);
    const memberMenu = member.getByRole('group', { name: 'Community menu', exact: true });
    await expect(memberMenu.getByRole('button', { name: 'Leave community', exact: true })).toBeVisible();
    await expect(memberMenu.getByRole('button', { name: 'Invite people', exact: true })).toHaveCount(0);
    await expect(memberMenu.getByRole('button', { name: 'Create channel', exact: true })).toHaveCount(0);
    await member.keyboard.press('Escape'); await closeWorkspaceNavigation(member);

    // One click on the voice channel joins, with the remembered mute choice.
    await preferJoinMuted(member, true, true);
    await workspaceLink(member, 'Voice room');
    await expect(member).toHaveURL(/\/communities\/[^/]+\/voice$/);
    await expect(dock(member)).toContainText('Connected · Muted', { timeout: 20_000 });
    await expect(member.getByRole('button', { name: 'Join voice', exact: true })).toHaveCount(0);

    // Someone outside voice sees who is connected, from #general.
    await workspaceLink(page, 'general');
    await openWorkspaceNavigation(page);
    await expect(inRoom(page)).toContainText('Nav member', { timeout: 15_000 });
    await closeWorkspaceNavigation(page);
    const members = page.getByRole('complementary', { name: 'Member list', exact: true });
    const toggle = page.getByRole('button', { name: /^(Show|Hide) member list$/ });
    if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
    await expect(members).toContainText('Owner — 1');
    await expect(members.getByRole('listitem').filter({ hasText: 'Nav member' }).getByLabel('In voice')).toBeVisible();
    await expect(members.getByRole('listitem').filter({ hasText: 'Nav owner' })).toContainText(' · You');
    await page.screenshot({ path: info.outputPath('member-list.png') });
    await page.getByRole('button', { name: 'Hide member list', exact: true }).click();
    await expect(members).toHaveCount(0);

    // The user panel sets the join state before joining; first use is unmuted and the choice persists.
    if (!(info.project.name === 'mobile')) {
      const mute = page.getByRole('button', { name: 'Mute microphone', exact: true });
      await expect(mute).toBeEnabled();
      await mute.click();
      await expect(page.getByRole('button', { name: 'Enable microphone', exact: true })).toHaveAttribute('aria-pressed', 'false');
      expect(await page.evaluate(() => localStorage.getItem('dosvyazi-join-muted'))).toBe('true');
      await page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    } else await preferJoinMuted(page, false, true);
    await workspaceLink(page, 'Voice room');
    await expect(dock(page)).toContainText('Connected · Microphone on', { timeout: 20_000 });
    await openWorkspaceNavigation(page);
    await expect(inRoom(page)).toContainText('Nav owner');
    await expect(inRoom(page).getByRole('listitem').filter({ hasText: 'Nav member' }).getByLabel('Microphone muted')).toBeVisible({ timeout: 20_000 });
    await page.screenshot({ path: info.outputPath('sidebar-voice.png') });
    await closeWorkspaceNavigation(page);

    // Leaving removes the name for everyone.
    await member.getByRole('button', { name: 'Leave voice', exact: true }).click();
    await expect(dock(member)).toHaveCount(0, { timeout: 15_000 });
    await openWorkspaceNavigation(page);
    await expect(inRoom(page)).not.toContainText('Nav member', { timeout: 15_000 });
    await closeWorkspaceNavigation(page);

    // The rail opens the last text channel, like Discord.
    await openWorkspaceNavigation(page);
    await page.getByRole('link', { name: 'Open Discord habits', exact: true }).click();
    await expect(page).toHaveURL(/\/communities\/[^/]+\/channels\/[^/]+$/);
    await expect(dock(page)).toContainText('Connected');
  } finally { await memberContext.close(); }
});

test('chat groups follow-up messages, keeps quick reply on the message and tools in the header', async ({ page }) => {
  await register(page, 'Chat owner');
  await page.goto('/communities');
  await page.getByLabel('Community name', { exact: true }).fill('Chat habits');
  await page.getByRole('button', { name: 'Create community', exact: true }).click();
  await workspaceLink(page, 'general');
  const input = page.getByLabel('Message', { exact: true });
  await expect(input).toHaveAttribute('placeholder', 'Message #general');
  for (const text of ['first line', 'second line', 'third line']) { await input.fill(text); await input.press('Enter'); await expect(input).toHaveValue(''); }
  const rows = page.getByRole('list', { name: 'Messages', exact: true }).locator('li');
  await expect(rows).toHaveCount(3);
  // One header for the group; the author stays available to assistive technology on every row.
  await expect(rows.nth(0)).not.toHaveClass(/is-grouped/);
  await expect(rows.nth(1)).toHaveClass(/is-grouped/); await expect(rows.nth(2)).toHaveClass(/is-grouped/);
  await expect(rows.nth(2).locator('.message-avatar')).toHaveCount(0);
  await expect(rows.nth(2)).toContainText('Chat owner');
  // No reaction row until someone reacts.
  expect((await rows.nth(1).locator('.message-reactions').boundingBox())?.height ?? 0).toBeLessThan(1);
  // Reply is a direct message tool, not hidden in the "…" menu.
  await rows.nth(1).getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancel reply', exact: true })).toBeVisible();
  const header = page.locator('.workspace-topbar');
  await expect(header.getByRole('link', { name: 'Message threads', exact: true })).toBeVisible();
  await header.locator('.conversation-notifications > summary').click();
  await expect(header.getByLabel('Notify me about', { exact: true })).toBeVisible();
  await page.mouse.click(5, 450);
  await expect(header.getByLabel('Notify me about', { exact: true })).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('chat-grouping.png') });
});
