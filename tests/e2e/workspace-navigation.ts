import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';

// The same navigation is persistent on desktop and opened explicitly on phones.
export async function workspaceLink(page: Page, name: string) {
  await openWorkspaceNavigation(page);
  let link = page.getByRole('link', { name, exact: true });
  if (!await link.isVisible() && ['Messages', 'Communities', 'Sticker packs', 'Notifications', 'Bookmarks', 'My bookmarks'].includes(name)) {
    await page.getByRole('link', { name: 'Dosvyazi home', exact: true }).click(); await openWorkspaceNavigation(page);
  }
  if (name === 'Bookmarks') link = page.getByRole('link', { name: 'My bookmarks', exact: true });
  // A route change (for example a finished community join) closes the phone drawer; open it again if needed.
  if (!await link.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) await openWorkspaceNavigation(page);
  // Voice channel links join with one click. Unless a test chose otherwise, join muted like the earlier explicit flow.
  if (await link.evaluate(element => !!element.closest('.voice-channel-entry'))) await preferJoinMuted(page);
  await link.click();
}

export async function preferJoinMuted(page: Page, muted = true, overwrite = false) {
  await page.evaluate(({ muted, overwrite }) => {
    if (overwrite || localStorage.getItem('dosvyazi-join-muted') === null) localStorage.setItem('dosvyazi-join-muted', String(muted));
  }, { muted, overwrite });
}

/** The voice page's explicit Join voice button, joining muted unless the test chose otherwise. */
export async function clickJoinVoice(page: Page) {
  await preferJoinMuted(page, true, true);
  await page.getByRole('button', { name: 'Join voice', exact: true }).click();
}

/** Opens a voice channel page without joining it (the sidebar link joins with one click). */
export async function viewVoiceChannel(page: Page, name = 'Voice room') {
  await openWorkspaceNavigation(page);
  const link = page.getByRole('link', { name, exact: true });
  if (!await link.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) await openWorkspaceNavigation(page);
  const href = await link.getAttribute('href');
  await closeWorkspaceNavigation(page);
  // In-app navigation keeps an existing voice session, unlike a full page load.
  await page.evaluate(target => { history.pushState(null, '', target); dispatchEvent(new PopStateEvent('popstate')); }, href!);
  await expect(page).toHaveURL(url => url.pathname === href);
}

export async function openWorkspaceNavigation(page: Page) {
  const menu = page.getByRole('button', { name: /^(Open navigation|Открыть навигацию)$/ });
  const drawer = page.getByRole('dialog', { name: /^(Workspace navigation|Навигация)$/ });
  if (await menu.isVisible() && !await drawer.isVisible()) await menu.click();
}

export async function closeWorkspaceNavigation(page: Page) {
  if (await page.getByRole('dialog', { name: /^(Workspace navigation|Навигация)$/ }).isVisible()) await page.keyboard.press('Escape');
}

export async function audioSettings(page: Page, section?: string | RegExp) {
  // The call's sliders button opens full-screen settings on Voice & Video.
  const panel = page.locator('#voice-settings');
  if (!await panel.isVisible()) await page.getByRole('button', { name: /^(Audio and sharing settings|Настройки звука и трансляции)$/ }).click();
  await expect(panel).toBeVisible();
  if (section) await settingsSection(page, section);
}

/** Switches the open settings window to a category (on phones via Back to the category list). */
export async function settingsSection(page: Page, name: string | RegExp) {
  const panel = page.locator('#voice-settings');
  const item = panel.getByRole('navigation', { name: /^(Settings categories|Разделы настроек)$/ }).getByRole('button', { name, exact: true });
  if (!await item.isVisible()) await panel.getByRole('button', { name: /^(Back to settings|Назад к настройкам)$/ }).click();
  await item.click();
  await expect(panel.getByRole('heading', { level: 2, name, exact: true })).toBeVisible();
}

/** Opens settings from the bottom gear (inside the navigation drawer on phones). */
export async function userSettings(page: Page) {
  const panel = page.locator('#voice-settings');
  if (await panel.isVisible()) return;
  await openWorkspaceNavigation(page);
  await page.getByRole('button', { name: /^(User settings|Настройки пользователя)$/ }).click();
  await expect(panel).toBeVisible();
}

/** Settings are modal like Discord's: close them before using the call dock. No-op when closed. */
export async function closeSettings(scope: Page | Locator) {
  const page = 'page' in scope && typeof scope.page === 'function' ? (scope as Locator).page() : scope as Page;
  const panel = page.locator('#voice-settings');
  if (!await panel.isVisible()) return;
  await panel.getByRole('button', { name: /^(Close settings|Закрыть настройки)$/ }).click();
  await expect(panel).toBeHidden();
}

export async function startScreenShare(page: Page, audio?: boolean) {
  await closeSettings(page);
  await page.getByRole('button', { name: 'Share screen', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Share your screen', exact: true });
  if (audio !== undefined) await dialog.getByRole('checkbox', { name: 'Include screen audio when available', exact: true }).setChecked(audio);
  await dialog.getByRole('button', { name: 'Choose source', exact: true }).click();
}

export async function composerTools(page: Page) {
  const trigger = page.getByRole('button', { name: /^(Attach \/ record|Файл \/ запись)$/ });
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
}

export async function messageAction(scope: Page | Locator, name: string) {
  const page = 'page' in scope ? scope.page() : scope;
  const action = scope.getByRole('button', { name, exact: true });
  // Wait for the message itself; quick actions (like Reply) are in its hover toolbar, the rest in "…".
  if (!('goto' in scope)) await scope.waitFor({ state: 'visible' });
  if (!await action.isVisible()) await scope.locator('.message-action-menu').filter({ has: page.getByRole('button', { name, exact: true, includeHidden: true }) }).locator('summary').click();
  await action.click();
}

/** Opens the community name menu in the sidebar (or drawer on phones). */
export async function communityMenu(page: Page) {
  await openWorkspaceNavigation(page);
  const trigger = page.locator('.community-menu-trigger');
  if (!await trigger.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) await openWorkspaceNavigation(page);
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
}

export async function communityOverview(page: Page) {
  const match = new URL(page.url()).pathname.match(/^\/communities\/([^/]+)/);
  if (!match || new URL(page.url()).pathname === '/communities/' + match[1]) return;
  await page.goto('/communities/' + match[1]);
}

export async function communitySection(page: Page, name: string) {
  const dialog = page.locator('.community-settings');
  if (!await dialog.isVisible()) {
    await communityMenu(page);
    await page.locator('.community-menu-panel a[href$="#community-settings"]').click();
  }
  if (await dialog.locator('.settings-back').isVisible()) {
    if (await dialog.locator('.access-editor .about-link').isVisible()) await dialog.locator('.access-editor .about-link').click();
    await dialog.locator('.settings-back').click();
  }
  await dialog.locator('.settings-nav').getByRole('button', { name, exact: true }).click();
}

export async function closeCommunitySettings(page: Page) {
  await page.locator('.community-settings .settings-close button').click();
  await expect(page.locator('.community-settings')).toHaveCount(0);
}

export async function createInvitation(page: Page) {
  await communityMenu(page);
  await page.getByRole('button', { name: 'Invite people', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite people', exact: true });
  await dialog.getByRole('button', { name: 'Create invitation', exact: true }).click();
  await expect(dialog.getByLabel('Invitation link', { exact: true })).toHaveValue(/\/invite\/[a-f0-9]{64}$/);
  const link = await dialog.getByLabel('Invitation link', { exact: true }).inputValue();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await closeWorkspaceNavigation(page);
  return new URL(link).pathname.split('/').at(-1)!;
}

export async function confirmPendingAction(page: Page) {
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm action', exact: true }).click();
}

export async function joinVoice(page: Page) {
  // A community-join mutation can still be awaiting its response. Opening the
  // mobile drawer before that navigation completes correctly closes it again.
  if (/^\/communities\/?$/.test(new URL(page.url()).pathname)) await expect(page).toHaveURL(/\/communities\/[^/]+/);
  await preferJoinMuted(page, true, true);
  const button = page.getByRole('button', { name: 'Join voice', exact: true });
  if (await button.isVisible()) await button.click();
  else await workspaceLink(page, 'Voice room');
}

export async function channelSearch(page: Page) {
  const trigger = page.getByRole('button', { name: /^(Search this channel|Поиск в этом канале)$/ });
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
}

export async function changeLanguage(page: Page, locale: 'en' | 'ru') {
  const language = page.getByRole('button', { name: locale === 'ru' ? 'Русский' : 'English', exact: true });
  if (await language.isVisible()) { await language.click(); return; }
  const drawer = page.getByRole('dialog', { name: /^(Workspace navigation|Навигация)$/ });
  const wasOpen = await drawer.isVisible();
  await userSettings(page);
  await settingsSection(page, /^(Language|Язык)$/);
  await language.click();
  await page.locator('#voice-settings').getByRole('button', { name: /^(Close settings|Закрыть настройки)$/ }).click();
  await expect(page.locator('#voice-settings')).toBeHidden();
  if (!wasOpen && await drawer.isVisible()) await closeWorkspaceNavigation(page);
}
