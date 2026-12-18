# Direct messages

Any signed-in account can immediately start a one-to-one conversation from another user's profile or a shared profile link/user ID in Messages. Shared community membership and request acceptance are not required. Account emails remain private. Each one-to-one conversation has two immutable participants and a unique normalized pair; repeated/concurrent creation returns that same conversation.

The inbox and conversation support plain text, live updates with history recovery, bounded older pages, private unread state, normal attachments/image viewing and recorded voice messages. Mark as read updates only the caller's state; there are no public read receipts or presence tracking. An unconfirmed send retains its draft and command ID for an exact retry. Text and captions can be edited/deleted by their author with version checks; community management permissions grant no DM access. A message deletion hides its content and denies new file requests, while private physical-file cleanup is retried by the existing worker.

Block direct contact prevents new messages, edits, attachments and calls in both directions. Existing participants retain their earlier history and downloads. Either participant may remove their own block; an old retried block/unblock command cannot overwrite newer intent. Blocking here does not change community membership or community voice permissions. Leaving or being banned from a community does not remove global DM participation. See [private groups](conversation-navigation.md#private-groups) for group access and blocking.

## Personal calls

The conversation header starts a one-to-one call. The recipient explicitly answers or declines; the caller can cancel. Incoming calls appear throughout the signed-in workspace. A ringing call expires after 45 seconds. Joining follows your microphone preference. Camera and screen sharing start off. Both participants can then explicitly enable their devices, share a screen with optional audio, control volume, choose independent quality profiles, use microphone processing/PTT, select received media and open shared video fullscreen. The persistent voice controls survive in-app navigation.

One account can reserve one outgoing or active call, or one community voice session. Answering does not silently end a community voice session. The accepted participant is bound to the answering account session; another device must not silently take it over. Calls have separate records and opaque rooms, not hidden communities. Community moderators cannot enter or manage them.

Calling requires `Voice__AdmissionRequired=true` and the existing API signaling route with no public SFU signaling bypass. `/api/v1/direct-calls` provides current calls, start/accept/end, media join, state and heartbeat; signaling uses `/livekit/direct/rtc` and its validation variants. Initial and SFU-refreshed grants are checked against the live call, both participants' sessions/stamps, blocking, exact room and media sources. Admission holds the same account/conversation writers through the pinned SFU's registration acknowledgment. Ambiguous admission has a durable deadline and ends the affected one-to-one call for cleanup.

Active participant leases expire after 35 seconds without renewal. For one-to-one calls, ending, blocking, session revocation and lease expiry close future admission; the worker retries removal of the call's media room. A failed SFU control operation does not erase the durable end intent. Existing media removal depends on control-service recovery; a signed token is not cryptographically destroyed. Normal deployments keep `Voice__WorkerEnabled=true`. Incoming notifications use bounded HTTP polling and require an open signed-in app; offline OS push and background native calling are not provided.

Call reads have their own 120/account/minute budget, separate from message reads. Start/join/command limits reuse the existing bounded policies. Camera and screen permissions remain explicit after reconnect. Browser/OS support determines screen-audio source isolation; the app requests selected-window audio and exclusion of its own playback, with entire-system audio available as an explicit choice. These browser preferences are not a guarantee that every operating system isolates an application.

## Group calls

Choose **Start group call** in a private group. The caller connects immediately. Other members can join explicitly, dismiss the invitation or join later from the conversation. The incoming banner lasts up to 45 seconds. Blocking suppresses incoming group banners between those users, but both still have access to their shared group.

There is one active call per group. Leaving stops your own media. The last departure ends the call. Removing a member from the conversation revokes their call identity and the worker removes it from the media room. Rejoining requires a new identity. A failed group signaling attempt does not end the other participants' sessions. Group calls share the existing camera, screen sharing and audio controls.

## Missed calls

Open **Direct messages → Missed calls** to see the last 50 unanswered one-to-one calls in local time. Each item opens the original conversation. Only the recipient can see these entries. Declines, cancellations, answered calls and group invitations are excluded.

## Server boundaries

Controller routes live under `/api/v1/direct-messages`; `/hubs/direct-messages` supplies content-free change hints. Every HTTP operation checks the authenticated database session and explicit participation. Downloads additionally require a matching conversation attachment and a nondeleted message. A third account cannot enumerate another inbox cursor, read history/events/files, mutate or subscribe to a conversation. SignalR groups are not used as authorization: each publication checks current sessions and participants, and revoked sessions are removed/aborted. Browser hub transports require exact same-origin headers; mutations require identity-bound CSRF tokens.

Database account locks in UUID order serialize creation, blocking, writes and publications across hosts; conversation locks serialize message ordering and version changes. This ordering also coordinates session logout/password reset. Messages, commands and a durable change journal/outbox use PostgreSQL; media reuses the existing private filesystem store, quota and upload concurrency gate. No additional database, broker, object store or external service is introduced.

The default limits are 12 conversation-start attempts, 60 command attempts and 120 read-state attempts per account/minute. A serialized database check also caps new DM messages at 60/account/minute across text and media routes. Inbox/history pages contain up to 50 items; journal catch-up pages contain 100 events. Old journal cursors request a fresh snapshot after seven days. Retries are payload-bound, including original voice recording bytes, and mutations recheck blocking after waiting for locks.

The UI subscribes to its own inbox/selected conversation and recovers through authorized HTTP, with a five-second fallback refresh. Normal connection establishment stays quiet; offline/interrupted updates show an explanation and a manual check action. There is no end-to-end encryption: access is enforced by the application, while HTTPS protects transport. Operator database/file access remains outside participant UI permissions.

## Verification and deployment

Apply migrations through `GroupCalls` before starting this API version. Back up PostgreSQL, private files and Data Protection keys together. `DirectMessages__WorkerEnabled=false` disables hint delivery for isolated fixtures; durable history remains available. Normal operator deployments keep it enabled. See [development checks](development.md) and [private media limits](attachments.md).

PostgreSQL tests exercise unique pairs, repeated sends/changes, blocking/retry order, private media/deletion, version conflicts, personal unread state, bounded pagination, third-account HTTP/hub denial, exact origin and revoked-session delivery. Browser tests use synthetic accounts/audio to exercise profile entry, live exchange, retries/offline recovery, files, voice messages and both UI languages at desktop/mobile sizes. Physical devices and remote friend acceptance remain separate checks.
