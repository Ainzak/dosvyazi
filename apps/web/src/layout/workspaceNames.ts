export function initials(name: string) {
  return Array.from(name.trim()).slice(0, 2).join('').toLocaleUpperCase();
}
/** Remembers the last text channel per community so the rail opens it, like Discord. */
export const lastChannelKey = (community: string) => `dosvyazi-last-channel:${community}`;
