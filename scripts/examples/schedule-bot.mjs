import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

const origin = new URL(process.env.DOSVYAZI_URL ?? '');
const token = process.env.DOSVYAZI_BOT_TOKEN;
const cursorFile = process.env.DOSVYAZI_CURSOR_FILE;
if (!token || !cursorFile || (origin.protocol !== 'https:' &&
    !(origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)))) {
  throw new Error('Set DOSVYAZI_URL, DOSVYAZI_BOT_TOKEN and DOSVYAZI_CURSOR_FILE.');
}

async function request(path, method = 'GET', body) {
  const response = await fetch(new URL('/api/integrations/v1' + path, origin), {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    const error = new Error(`Dosvyazi request failed with HTTP ${response.status}.`);
    error.status = response.status;
    error.retryAfter = Number(response.headers.get('Retry-After'));
    throw error;
  }
  return response.json();
}

const command = {
  name: 'расписание', description: 'Show the game night schedule', publicResponse: false,
  arguments: [{ name: 'день', type: 'string', required: false }],
};
// This replaces the command list on the example installation.
await request('/commands', 'PUT', { commands: [command] });

let cursor = await readFile(cursorFile, 'utf8').catch(error => {
  if (error.code === 'ENOENT') return '';
  throw error;
});
for (;;) {
  try {
    let page;
    try { page = await request('/events' + (cursor ? '?after=' + encodeURIComponent(cursor) : '')); }
    catch (error) {
      if (error.status !== 410) throw error;
      cursor = '';
      continue;
    }
    for (const event of page.items) {
      const day = event.arguments['день'] ?? 'Friday';
      const path = `/interactions/${event.id}`;
      try {
        await request(path + '/respond', 'POST', { content: `${day}, 19:00.` });
      } catch (error) {
        if (![404, 409, 410].includes(error.status)) throw error;
      }
    }
    if (page.nextCursor && cursor !== page.nextCursor) {
      await writeFile(cursorFile, page.nextCursor, { mode: 0o600 });
      cursor = page.nextCursor;
    }
    await setTimeout(2500);
  } catch (error) {
    if ([401, 403, 404].includes(error.status)) throw error;
    await setTimeout(Math.max(4000, (error.retryAfter || 0) * 1000));
  }
}
