/** Server-side bot client. Requires Node.js 22.22+ with built-in fetch. */
export type SlashCommand = {
  name: string;
  description: string;
  arguments: { name: string; type: 'string' | 'number' | 'boolean'; required: boolean }[];
  publicResponse: boolean;
};
export type Installation = { id: string; communityId: string };
export type Invocation = {
  id: string; command: string; channelId: string; callerId: string; expiresAt: string;
  arguments: Record<string, string | number | boolean>;
  sourceMessageId?: string | null; sourceVersion?: number | null;
};
export type Events = { items: Invocation[]; nextCursor: string | null };
export type Reply = { id: string; status: string; response: string | null; messageId: string | null };

export class BotApiError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(status ? 'Dosvyazi API returned HTTP ' + status : 'Dosvyazi request failed');
    this.status = status;
  }
}

function transport(origin: string, token: string) {
  const url = new URL(origin);
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (!(url.protocol === 'https:' || local && url.protocol === 'http:') || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw new Error('Use an HTTPS origin or loopback URL');
  if (!token || /\s/.test(token)) throw new Error('Missing or invalid bot credential');
  return async function request<T>(method: string, path: string, body?: unknown, key?: string): Promise<T> {
    try {
      const result = await fetch(url.origin + '/api/integrations/v1' + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + token, ...(key ? { 'Idempotency-Key': key } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body === undefined ? null : JSON.stringify(body),
      });
      if (!result.ok) {
        await result.body?.cancel();
        throw new BotApiError(result.status);
      }
      return (result.status === 204 ? undefined : await result.json()) as T;
    } catch (error) {
      // Do not leak request URLs, headers, response bodies or platform-specific errors.
      throw error instanceof BotApiError ? error : new BotApiError(0);
    }
  };
}

function id(value: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) throw new Error('Expected a UUID');
  return value;
}

/** For private bot keys or short-lived installation credentials. */
export function bot(origin: string, token: string) {
  const request = transport(origin, token);
  return {
    register: (commands: SlashCommand[]) => request<SlashCommand[]>('PUT', '/commands', { commands }),
    events: (after?: string | null) => request<Events>('GET', '/events' + (after ? '?after=' + id(after) : '')),
    respond: (invocationId: string, content: string) =>
      request<Reply>('POST', '/interactions/' + id(invocationId) + '/respond', { content }),
    send: (channelId: string, content: string, requestId: string) =>
      request<{ id: string }>('POST', '/channels/' + id(channelId) + '/messages', { content }, id(requestId)),
  };
}

/** For application keys. Never put this client or an application key in browser code. */
export function application(origin: string, key: string) {
  const request = transport(origin, key);
  return {
    register: (commands: SlashCommand[]) => request<SlashCommand[]>('PUT', '/applications/commands', { commands }),
    installations: () => request<Installation[]>('GET', '/applications/installations'),
    connect: async (installationId: string) => {
      const credential = await request<{ token: string; expiresAt: string }>('POST', '/applications/installations/' + id(installationId) + '/token');
      return { ...bot(origin, credential.token), expiresAt: credential.expiresAt };
    },
  };
}

export function notify(origin: string, webhookKey: string, content: string, requestId: string) {
  return transport(origin, webhookKey)<void>('POST', '/webhooks', { content }, id(requestId));
}
