import { application, BotApiError } from './dosvyazi.ts';

const origin = process.env.DOSVYAZI_URL;
const key = process.env.DOSVYAZI_APP_KEY;
if (!origin || !key) throw new Error('Set DOSVYAZI_URL and DOSVYAZI_APP_KEY');
const app = application(origin, key);
const sessions = new Map<string, Awaited<ReturnType<typeof app.connect>>>();
const cursors = new Map<string, string>();

function report(error: unknown) {
  console.error(error instanceof BotApiError ? error.message : 'Bot operation failed');
}

async function tick() {
  const installations = await app.installations();
  const active = new Set(installations.map(item => item.id));
  for (const id of sessions.keys()) if (!active.has(id)) { sessions.delete(id); cursors.delete(id); }
  for (const { id } of installations) {
    try {
      let session = sessions.get(id);
      if (!session || Date.parse(session.expiresAt) < Date.now() + 30000) {
        session = await app.connect(id);
        sessions.set(id, session);
      }
      const page = await session.events(cursors.get(id));
      for (const invocation of page.items) {
        if (invocation.command === 'ping') await session.respond(invocation.id, 'Pong!');
      }
      if (page.nextCursor) cursors.set(id, page.nextCursor);
    } catch (error) {
      if (error instanceof BotApiError && error.status === 410) cursors.delete(id);
      else {
        if (error instanceof BotApiError && error.status === 401) sessions.delete(id);
        report(error);
      }
    }
  }
}

console.log('Listening for /ping. Stop with Ctrl+C.');
do {
  try { await tick(); }
  catch (error) { report(error); process.exitCode = 1; }
  if (process.argv.includes('--once')) break;
  await new Promise(resolve => setTimeout(resolve, 3000));
} while (true);
