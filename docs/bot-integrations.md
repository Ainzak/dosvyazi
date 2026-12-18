# Bot integrations

A community owner or a member with both Manage Roles and Manage Channels can create a private bot under **Integrations** in the community overview. Select a community role, the bot capabilities and the text channels where it may send messages. A bot needs current view and send rights in each selected channel. Delegated managers can assign lower-ranked roles within their own grants and choose channels they can access. Community-wide structure access, automated changes and remote MCP consent require the owner. The integration displays the credential once. Store it in the bot process's secret configuration. The key expires after 90 days. Replacing it immediately invalidates the old key, and disabling the bot revokes access while preserving existing messages.

Integrations are available by default. Operators can set `Integrations__Enabled=false` to disable them or set `Integrations__CommunityId` to restrict an instance to one community. Apply migrations before starting a new release. Use HTTPS outside local development.

Disabling integrations stops new bot activity. Existing bot messages remain visible. After any bot has posted, keep a build that understands bot author records when rolling back feature exposure. A schema downgrade requires a reviewed data migration or a restore from before the rollout.

## Run the sample bot

Use Node.js 24 or 22.22. The [TypeScript client](../sdk/bot/dosvyazi.ts) and [sample](../sdk/bot/ping.ts) run without installing dependencies.

1. Open **Communities → Bot applications** (`/bot-applications`). Expand **Run your first bot with /ping** and save both TypeScript files together in an empty directory.
2. Enter a name and description. Enable **Accept slash commands** only. Create the application and save the one-time key in a secret store.
3. In **Developer tools**, select **Add /ping example** and **Publish to all installations**. Publishing replaces the command list across existing installations. Use a new application for this tutorial.
4. Choose **Install bot** or share the installation link with an administrator. Choose a community, keep slash commands enabled, allow a text channel and confirm. Only share the installation link. Keep the application key on the server running your code.
5. In that directory, start the sample. In PowerShell 7, replace the example origin with the address shown in the guide.

```powershell
$env:DOSVYAZI_URL = 'https://chat.example.org'
$env:DOSVYAZI_APP_KEY = Read-Host -MaskInput 'Application key'
try { node ping.ts } finally { Remove-Item Env:DOSVYAZI_APP_KEY }
```

6. In the allowed text channel, type `/ping`, select your bot and run the command. Only the caller sees **Pong!**. Stop the process with Ctrl+C. The sample polls every three seconds and keeps cursors in memory. Persist a cursor per installation for a long-running integration.

Use **Refresh usage** in **Developer tools** to see installations and the past 24 hours of invocations, replies and expirations for active installations. A bot has 15 minutes to answer. Recent authenticated failures show only time, server operation and HTTP status. The API keeps a shared in-memory buffer of 512 failures, showing up to ten per app from the last day. A restart clears the buffer. For a missing command, check channel and role access. For a command without a reply, check the bot process and key expiration.

The [OpenAPI quickstart](../apps/web/public/bot-api.openapi.json) includes request examples and the credential type for each operation. To regenerate it, run `node scripts/bot-openapi.mjs path/to/openapi.json` with the API's OpenAPI export.

Use `application(origin, key)` to register commands, list installations and open a scoped session with `connect(installationId)`. Refresh the session before `expiresAt`. Use `bot(origin, key)` for a standalone bot. Both scoped and standalone clients support `events(after)`, `respond(invocationId, content)` and `send(channelId, content, requestId)`. Use `notify(origin, webhookKey, content, requestId)` for webhooks. Pass a stable UUID when retrying the same send or notification. The SDK rejects redirects and requires HTTPS except on loopback. Handle `BotApiError.status` (zero for a transport or decoding error).

## HTTP API

The prefix is `/api/integrations/v1`. Authenticate with `Authorization: Bearer <bot-key>`. The credential identifies the community. `GET /community/structure` returns the current revision and visible top-level text, forum and voice channels and the categories that contain them. `POST /channels/{channelId}/messages` sends a plain-text message up to 4,000 characters. A successful post returns HTTP 201 with the message and `authorKind: "bot"`.

Use a new UUID in `Idempotency-Key` for each intended message. If a request times out, retry with the same UUID and body. Reusing the UUID in the same channel with different content returns 409. A hidden channel or channel outside the installation returns 404. An invalid key returns 401. A missing capability or send permission returns 403. For 429, wait for `Retry-After`.

```sh
curl -X POST "$DOSVYAZI_URL/api/integrations/v1/channels/$DOSVYAZI_CHANNEL/messages" \
  -H "Authorization: Bearer $DOSVYAZI_BOT_TOKEN" \
  -H "Idempotency-Key: $DOSVYAZI_MESSAGE_ID" \
  -H 'Content-Type: application/json' \
  -d '{"content":"Game night starts at seven."}'
```

```powershell
$messageId = [guid]::NewGuid().ToString()
Invoke-RestMethod -Method Post -Uri "$env:DOSVYAZI_URL/api/integrations/v1/channels/$env:DOSVYAZI_CHANNEL/messages" `
  -Headers @{ Authorization = "Bearer $env:DOSVYAZI_BOT_TOKEN"; 'Idempotency-Key' = $messageId } `
  -ContentType 'application/json' -Body (@{ content = 'Game night starts at seven.' } | ConvertTo-Json)
```

The development OpenAPI document includes the integration endpoints and response types at `/openapi/v1.json`.

## Install links and commands

Open **Bot applications** from the community directory to create a reusable application. Share its install link on the bot's website or directly with an administrator. The administrator selects an eligible community, reviews the permissions, and confirms the installation. The bot runs on infrastructure controlled by its operator. The operator authenticates to `GET /applications/installations` with the application key, then exchanges it at `POST /applications/installations/{id}/token` for a 15-minute credential. That credential works for exactly one installation. Replacing the application key also invalidates previously issued installation credentials.

Register a shared application's commands once with `PUT /applications/commands` and the application key. All enabled installations receive that command list, and new users see the commands in allowed channels as soon as they install the application with **Accept slash commands**. Replacing the list updates existing installations and preserves their rules for commands that keep their name. For a private bot, register commands with its key using `PUT /commands`. Existing shared bots may continue using per-installation registration until their application publishes a shared list.

Use each installation's credential to poll `GET /events?after={cursor}` and respond with `POST /interactions/{id}/respond`. Pass `{"content":"Your result"}` to respond. Poll results can repeat. The invocation ID identifies the response, and a repeated identical response is safe. Persist `nextCursor` after handling a batch. HTTP 410 means the cursor expired and polling can resume without it. Commands return a private response unless the command definition requests a public response and the bot can post to the channel.

### Live delivery

Open `GET /api/integrations/v1/events/stream` with the installation's Bearer token and an SSE client that supports headers. The stream delivers the same pages as polling, including slash commands and card interactions. It never streams channel history. Each SSE data frame contains JSON with `items` and `nextCursor`. The frame ID is the page cursor. An empty page can advance it when entries are expired, answered or no longer permitted.

Only one stream per installation is allowed on a server. Expect HTTP 409 for a parallel connection. Ignore comment heartbeats. Reconnect with backoff after disconnect or the five-minute stream lifetime, renewing short-lived credentials when needed. Supply `Last-Event-ID` or `?after=` with the last **processed** page cursor. The header takes precedence. A 410 means restart from the available queue. Delivery is at least once. Deduplicate by invocation ID across reconnects and polling, use that ID for idempotent downstream operations and checkpoint only after processing all items. The response window is 15 minutes. Cursors expire after 24 hours.

### Incoming notifications

In **Community settings → Integrations**, expand **Incoming webhook** on a private bot with permission to send messages. Select an allowed text channel and create a key. Save it as a secret. The key permits text delivery only to that channel. It expires with the bot key. Replacing the bot key revokes all webhook keys for that bot. Use a separate private bot when independent rotation is needed.

```sh
curl -X POST "$DOSVYAZI_URL/api/integrations/v1/webhooks" \
  -H "Authorization: Bearer $WEBHOOK_TOKEN" \
  -H "Idempotency-Key: $NOTIFICATION_UUID" \
  -H "Content-Type: application/json" \
  --data '{"content":"Build completed"}'
```

Use a new UUID per notification and repeat the same UUID and text for retries. Success returns HTTP 204. Reusing the UUID with different text returns HTTP 409. Never include a key in the URL. The server checks the installation and current channel permissions for every request.

To port a Discord.js bot, map the command builder to the JSON definitions sent to `PUT /commands`, replace the interaction event handler with the poll loop, and replace `interaction.reply()` with the response request. A runnable Russian-named `/расписание` command is in [schedule-bot.mjs](../scripts/examples/schedule-bot.mjs). Set `DOSVYAZI_URL`, `DOSVYAZI_BOT_TOKEN`, and `DOSVYAZI_CURSOR_FILE` before running it with Node.

## Interactive channel messages

Use the existing message POST with a fresh idempotency key and an optional card. Register the referenced slash commands first. Give the bot both sending and command access to this channel.

```json
{
  "content": "Choose a team for tonight.",
  "card": {
    "title": "Game night",
    "description": "Two teams, five places each.",
    "actions": [{"label":"Join","command":"signup","choices":{"team":["Blue","Red"]}}]
  }
}
```

Each button opens the registered command form. The example expects a string argument called `team`. Up to five distinct commands are supported. Each string dropdown can contain 1–20 choices. The server verifies the source message, version, selected values, bot and caller permissions at invocation. Treat all arguments as untrusted. Standalone slash invocations remain available separately. Card events include `sourceMessageId` and `sourceVersion` to identify the originating card.

To replace your own message send `PUT /api/integrations/v1/channels/{channelId}/messages/{messageId}` with `{"expectedVersion":1,"content":"Registration closed","card":null}`. A matching retry of the latest edit succeeds. Conflicting edits return 409. A bot cannot edit a user's or another installation's message.

## Role administration

With structure access and a role granting Manage Roles, Manage Channels and View, use `GET /api/integrations/v1/community/roles` and `GET /api/integrations/v1/community/roles/{role}/channels/{channel}`. The MCP equivalents are `community_list_roles` and `community_explain_access`. The latter simulates everyone plus one role on a managed channel. A member can have additional roles. An explicit denial wins over all allowances.

An example operations array for a change plan:

```json
[
  {"op":"createRole","name":"Spectators","ref":"audience"},
  {"op":"createChannel","name":"Final","kind":"Voice","ref":"final"},
  {"op":"setRule","roleRef":"audience","targetRef":"final","permission":"speak","decision":"deny"}
]
```

Existing targets use `roleId` and `resourceId`. Rules accept view, send, connect, speak, camera or screen where applicable, with allow, deny or inherit. A new role starts at rank 1 with no grants. Only lower-ranked roles other than everyone can be changed. Membership assignments remain manual. Denying one role does not create an exclusive allowlist. Every role plan requires owner review, even in an automatic category. Verify effective access after application.

## Gathering proposals

A private integration with structure read, plan and apply permissions and a role with View, Manage Roles and Manage Channels can propose a gathering. Use the current revision from `community_get_structure`. The local and remote MCP servers accept `community_preview_gathering` with these arguments.

```json
{
  "baseRevision": "17",
  "requestId": "c76259f1-d7eb-443f-8bf5-87fa47c68693",
  "gathering": {
    "title": "Weekend practice",
    "localStart": "2030-05-04T19:00",
    "timeZoneId": "Europe/Moscow",
    "game": "Chess",
    "description": "Review the opening together",
    "recipients": ["Player A", "Player B"],
    "reminderMinutes": 15,
    "voiceRoom": true
  }
}
```

For HTTP, post to `/api/integrations/v1/community/change-plans` with the UUID as `Idempotency-Key`, the current `baseRevision` and a single operation `{"op":"createGathering","gathering":{...}}`. Use 1–50 distinct current members, identified by exact unique display name or ID. Exclude the owner. The optional reminder (5, 15, 60 or 1440 minutes) is personal to the owner. Invitees control their own reminders. No chat access is required.

Open the review link in Dosvyazi and check the event time, time zone, invitee names and IDs, room and reminder. Approval binds the exact list to the plan. Then call `community_apply_changes` with its ID within 15 minutes. This creates the gathering with the owner as organizer, sends in-app invitations and optionally schedules a restricted voice room in one transaction. Retry with the same request ID. A changed recipient, expired reminder or outdated community revision requires a new proposal.

## Administration safeguards

In **Community settings → Integrations → Role preview and spam controls**, select one role to inspect the combined rights of that role and everyone. Choose a permission and expected value to highlight mismatches on applicable visible channels. Threads and temporary voice rooms are excluded. The bot endpoint `GET /api/integrations/v1/community/roles/{role}/preview` and MCP tool `community_preview_role` additionally restrict the list to channels the integration can see.

The owner can set independent limits per installation across the community. Count new bot messages over the previous minute (1–120) and new plans over the previous hour (1–250). Blank fields keep server defaults. Webhooks and public command replies share the posting allowance. Retries with the original idempotency key do not consume additional slots. The API returns HTTP 429 at the limit.

To undo a plan consisting only of renames, moves or permission rules, use `community_preview_changes` with the current revision and a single operation `{"op":"rollback","resourceId":"<applied-plan-id>"}`. Use the same installation and MCP grant while the original plan is retained and before any further policy edits. The owner checks the inverse changes, confirms the source plan and approves the rollback. Apply the new plan separately. Creation and invitation actions cannot be undone this way. The moderation audit records review and application outcomes.

## Local MCP

Create a private bot, grant structure permissions, and select a role with Manage Channels. Configure the MCP client to run `node /absolute/path/to/scripts/bot-mcp.mjs` with `DOSVYAZI_URL` and `DOSVYAZI_BOT_TOKEN` in the child environment. Install the repository's locked npm dependencies first. Ask the agent to create a tournament category, a text channel for rules and two voice channels. Open the review link and approve the batch in Dosvyazi. The agent can then apply it.

## Remote MCP

Set `Mcp__Enabled=true` and `Mcp__PublicOrigin=https://chat.example.com`. Register each supported client's exact ID, name and redirect URI through `Mcp__Clients__0__Id`, `Mcp__Clients__0__Name` and `Mcp__Clients__0__RedirectUri`. For production, mount PKCS#12 signing and encryption certificates and configure `Mcp__SigningCertificatePath`, `Mcp__EncryptionCertificatePath` and their corresponding `CertificatePassword` settings. Local development on loopback uses temporary keys. Apply migrations before starting with remote MCP enabled.

Route `/mcp`, `/oauth/mcp/*`, `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration` and `/.well-known/oauth-protected-resource/mcp` through the TLS proxy to the API. The repository Caddy templates include these routes. The client connects to `https://chat.example.com/mcp`, requests that resource in OAuth with S256 PKCE, and selects `structure.read`, optionally `structure.plan`, and optionally `structure.apply` when planning is also granted. Revoke a connection under **Connected AI clients** in the community's integrations.

For account-based chat access, request `chat.read` separately from structure scopes. Sign in to Dosvyazi and select the communities the client may access. A private bot installation is unnecessary for this scope. Use `account_list_communities` and `account_list_text_channels` to discover names and IDs. Call `account_read_channel_messages` with the community and text-channel names or IDs to read recent messages. If a name matches multiple resources, select an ID from the list. Each call checks the account's current membership and channel permissions. This scope covers ordinary community text channels and returns message text, authors and timestamps. Revoke it under **Account → AI chat access**.

The `Dosvyazi.Integrations` meter exposes request counts by route and status, request duration and sampled pending-command counts. Route tags use route templates and omit community IDs, query strings and tokens.
