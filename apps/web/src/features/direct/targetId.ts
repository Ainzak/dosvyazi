export function targetId(value: string) {
  const guid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
  if (guid.test(value.trim())) return value.trim();
  try { const url = new URL(value, location.origin); const id = url.pathname.match(/^\/profiles\/([^/]+)\/?$/)?.[1]; if (url.origin === location.origin && id && guid.test(id)) return id; } catch { /* Validate without navigating to untrusted links. */ }
  throw new Error('Paste a Dosvyazi profile link or user ID.');
}
