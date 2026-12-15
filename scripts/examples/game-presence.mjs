import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// One writer per running game. Companions pass the game's PID, not their own.
export function gamePresence(pid = process.pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0xffffffff) throw new RangeError('Invalid game PID');
  const folder = join(process.env.LOCALAPPDATA, 'Dosvyazi', 'Presence');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, pid + '.json');
  const temp = file + '.' + process.pid + '.tmp';
  return {
    update(details) {
      const data = Buffer.from(JSON.stringify({ version: 1, details }));
      if (data.length > 2048) throw new RangeError('Snapshot too large');
      writeFileSync(temp, data, { mode: 0o600 });
      renameSync(temp, file);
    },
    clear() { rmSync(file, { force: true }); },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const presence = gamePresence();
  const start = Math.floor(Date.now() / 1000);
  const tick = () => {
    const now = Math.floor(Date.now() / 1000);
    const age = (now - start) % 120;
    const phase = age < 30 ? 'Lobby' : age < 90 ? 'In match' : 'Results';
    presence.update({ mode: 'Demo', phase, map: 'Harbor', partySize: age < 30 ? 2 : 3, partyMax: 5,
      startedAt: phase === 'In match' ? now - age + 30 : null });
  };
  tick();
  const timer = setInterval(tick, 10000);
  process.on('SIGINT', () => { clearInterval(timer); presence.clear(); });
}
