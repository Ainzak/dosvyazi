import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const origin = new URL(process.env.DOSVYAZI_URL ?? '');
const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
if ((origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback)) ||
    origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
  throw new Error('DOSVYAZI_URL must be an HTTPS origin or a local HTTP origin.');
}

const token = process.env.DOSVYAZI_BOT_TOKEN;
if (!token || !/^[a-f0-9-]{36}\.[a-f0-9]{64}$/.test(token)) throw new Error('Set DOSVYAZI_BOT_TOKEN to the installation key.');

const server = new McpServer({ name: 'dosvyazi-community', version: '1.0.0' });
const uuid = z.string().uuid();
const categoryInput = { categoryId: uuid.optional(), parentRef: z.string().min(1).max(32).optional() };
const name = z.string().trim().min(1).max(80);
const operation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('createRole'), name, ref: z.string().optional() }),
  z.strictObject({ op: z.literal('setRule'), roleId: uuid.optional(), roleRef: z.string().optional(), resourceId: uuid.optional(),
    targetRef: z.string().optional(), permission: z.enum(['view','send','connect','speak','camera','screen']), decision: z.enum(['allow','deny','inherit']) }),
  z.strictObject({ op: z.literal('createCategory'), name, ref: z.string().min(1).max(32).optional() }),
  z.strictObject({ op: z.literal('renameCategory'), resourceId: uuid, name }),
  z.strictObject({ op: z.literal('createChannel'), ref: z.string().optional(), kind: z.enum(['Text', 'Voice']), name, ...categoryInput }),
  z.strictObject({ op: z.literal('renameChannel'), resourceId: uuid, name }),
  z.strictObject({ op: z.literal('moveChannel'), resourceId: uuid, ...categoryInput }),
]);

async function invoke(path, method, requestId, body) {
  try {
    const response = await fetch(new URL('/api/integrations/v1' + path, origin), {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(requestId ? { 'Idempotency-Key': requestId } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json().catch(() => undefined);
    if (!response.ok) {
      return { isError: true, content: [{ type: 'text', text: `Dosvyazi HTTP ${response.status}: ${result?.title ?? 'Request failed.'}` }] };
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid response.');
    if (typeof result.reviewPath === 'string') result.reviewUrl = new URL(result.reviewPath, origin).href;
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result };
  } catch {
    const retry = requestId ? ` Retry with the same request ID ${requestId}.` : '';
    return { isError: true, content: [{ type: 'text', text: 'Could not confirm the Dosvyazi request.' + retry }] };
  }
}

server.registerTool('community_get_structure', {
  description: 'Read the visible categories, channels and current configuration revision.',
  inputSchema: z.strictObject({}),
  annotations: { readOnlyHint: true, openWorldHint: false },
}, () => invoke('/community/structure', 'GET'));

server.registerTool('community_list_roles', { description: 'List community roles, ranks and grants.' }, () => invoke('/community/roles', 'GET'));
server.registerTool('community_explain_access', {
  description: 'Simulate everyone plus a single role on a channel. Deny overrides allow.',
  inputSchema: z.strictObject({ roleId: uuid, channelId: uuid }),
}, ({ roleId, channelId }) => invoke('/community/roles/' + roleId + '/channels/' + channelId, 'GET'));

server.registerTool('community_preview_changes', {
  description: 'Create a preview for the owner to review. Use the latest configuration revision. Keep the review URL for the owner.',
  inputSchema: z.strictObject({ baseRevision: z.string().regex(/^\d+$/), operations: z.array(operation).min(1).max(25), requestId: uuid.optional() }),
}, ({ requestId, ...body }) => invoke('/community/change-plans', 'POST', requestId ?? randomUUID(), body));

server.registerTool('community_apply_changes', {
  description: 'Apply a saved plan after the owner approves it in Dosvyazi, unless the installation is allowed to create the selected channels automatically.',
  inputSchema: z.strictObject({ planId: uuid, requestId: uuid.optional() }),
  annotations: { idempotentHint: true },
}, ({ planId, requestId }) => invoke(`/community/change-plans/${planId}/apply`, 'POST', requestId ?? planId));

await server.connect(new StdioServerTransport());
