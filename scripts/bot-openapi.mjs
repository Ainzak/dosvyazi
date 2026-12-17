import { readFile, writeFile } from 'node:fs/promises';

const source = JSON.parse(await readFile(process.argv[2], 'utf8'));
const prefix = '/api/integrations/v1';
const registration = { commands: [{ name: 'ping', description: 'Check the bot', arguments: [], publicResponse: false }] };
const examples = {
  '/applications/commands': registration, '/commands': registration,
  '/channels/{channel}/messages': { content: 'Game night starts at seven.' },
  '/interactions/{id}/respond': { content: 'Pong!' },
  '/webhooks': { content: 'Build completed' },
};
const schemas = {};
const paths = {};
function includeReferences(value) {
  if (!value || typeof value !== 'object') return;
  if (value.$ref) {
    const key = value.$ref.split('/').pop();
    if (!(key in schemas)) {
      schemas[key] = source.components.schemas[key];
      if (!schemas[key]) throw new Error('Unresolved reference: ' + key);
      includeReferences(schemas[key]);
    }
  }
  for (const child of Object.values(value)) includeReferences(child);
}
for (const path of [...Object.keys(examples), '/applications/installations', '/applications/installations/{id}/token',
  '/events', '/events/stream', '/community/structure', '/channels/{channel}/messages/{message}']) {
  const operation = source.paths[prefix + path];
  for (const endpoint of Object.values(operation)) {
    const scheme = path.startsWith('/applications/') ? 'applicationKey' : path === '/webhooks' ? 'webhookKey' : 'botKey';
    endpoint.security = [{ [scheme]: [] }];
    if (examples[path]) endpoint.requestBody.content['application/json'].example = examples[path];
    if (path === '/webhooks') endpoint.responses = { 204: { description: 'Notification accepted' } };
    if (path === '/events/stream') endpoint.responses[200] = { description: 'SSE pages containing BotEventPage JSON. Resume with Last-Event-ID.',
      content: { 'text/event-stream': { schema: { type: 'string' } } } };
    for (const parameter of endpoint.parameters ?? []) {
      if (parameter.in === 'path' || parameter.name === 'Idempotency-Key') {
        parameter.required = true;
        parameter.example = 'de7e2a5a-8be8-4062-a8df-eaff45feb812';
      }
    }
    endpoint.responses[401] = { description: 'Invalid or expired credential' };
    endpoint.responses[429] = { description: 'Rate limit reached' };
  }
  paths[prefix + path] = operation;
  includeReferences(operation);
}
const bearer = description => ({ type: 'http', scheme: 'bearer', description });
const document = { openapi: source.openapi, info: { title: 'Dosvyazi bot quickstart', version: '1.0.0' },
  paths, components: { schemas, securitySchemes: {
    applicationKey: bearer('Server-side application key'),
    botKey: bearer('Private bot or short-lived installation key'),
    webhookKey: bearer('Channel-specific webhook key'),
  } } };
await writeFile(new URL('../apps/web/public/bot-api.openapi.json', import.meta.url), JSON.stringify(document, null, 2) + '\n');
