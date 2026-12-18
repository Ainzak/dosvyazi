# Conversation navigation

Channel messages and direct messages support one reply source and up to ten explicitly selected members. Use the message action menu to reply or bookmark, and the composer `@` button to choose a mention recipient. Typing an ordinary name does not notify anyone. Replies do not create threads. A reply source must be a live message in the same conversation; mention recipients must currently be allowed to view it. Blocking prevents new one-to-one messages in both directions.

References store message/user identifiers rather than copied quotations. The UI resolves the current source through an authorized API, including when a link points outside the latest history page. Edits appear in resolved references; deletion or loss of access makes the source unavailable. The focused source panel offers authorized attachments and deliberate playback without automatically downloading media or loading unbounded history. Conversation recovery invalidates source queries, with normal periodic refresh as a fallback. HTTP permission checks remain authoritative; previously displayed browser content cannot be recalled from a user's memory or screenshots.

## Notifications

Each user can choose **All new messages**, **Mentions and replies**, or **Quiet** for each channel or DM. Channels default to mentions/replies; DMs default to all new messages. The setting affects in-app notification delivery and filters pending alerts when reading the inbox. Existing unread counters are independent. Browser push, email and sounds are not part of this feature.

Sending creates recipient notice references in the same PostgreSQL transaction as the message. Retrying an accepted send does not create another notice. Explicit mentions and a reply to the same author produce one notice. Self-notifications, inaccessible resources and blocked direct contacts are excluded. Edits do not create additional notices. The Notifications page rechecks current source access and preferences; deleted or inaccessible messages are excluded. Dismissal and preference changes use payload-bound request receipts, so retrying an old command cannot restore a newer state.

## Private groups

Open **Direct messages → New group**, enter a name and select 2–15 other accounts. Choose recent contacts or paste a profile link or user ID. Creating a group starts a separate history. Existing one-to-one conversations stay private.

Open **Members** in the group header to view profiles or leave. The owner can add and remove people, with up to 16 members including the owner. Adding someone gives them immediate access to the full group history, including attachments. Leaving or removal ends server access, including file downloads. Previously saved copies remain on recipients' devices. If the owner leaves, the longest-standing remaining member takes over. Account ID breaks ties.

A block between two selected accounts prevents creating the group. A new member cannot join a group containing someone who blocked them or whom they blocked. Blocking someone after joining a shared group suppresses new message notices between those accounts. Both remain able to read and post in the group until one leaves or is removed. See [group calls and missed calls](direct-messages.md#group-calls).

## Private bookmarks

Bookmarks belong to the signed-in account, with an optional 500-character note and up to eight tags of 24 characters. Tags are normalized to lowercase. The limit is 1000 active bookmarks per account. Search filters private notes and exact tags; it is not a cross-community full-text message search. Results have bounded cursor pagination.

Notes and tags are visible only to their author. A bookmark does not grant source access: its current source is resolved again when listing or opening it. If access is lost or the message is deleted, the user's own note/tags remain and the source is unavailable. The user may still remove that bookmark. Opening a saved message's bookmark editor reads its existing metadata before saving, so adding a bookmark twice does not silently clear an earlier note. Mutations are serialized per account with PostgreSQL advisory transaction locks and payload-bound command receipts; the existing resource locks remain in place for message sends and references.

## Storage and operations

This module adds nullable reply IDs and UUID mention arrays to both message stores, plus conversation preferences, private bookmarks, notification references and command receipts in PostgreSQL. No additional service or external delivery provider is needed. Apply the additive migration before running the new API. Back up the database and private files using the deployment procedure before upgrading. The UI and API are deployed together for the new contracts. Generated TypeScript contracts come from the server's OpenAPI document.

## Polls and scheduled messages

In a group chat or a community text channel, open **+** beside the message field. These actions are unavailable in one-to-one chats, threads and forum topics.

- **Create poll** accepts a question and 2 to 10 distinct options. Participants with permission to send can choose one answer and change it until the author ends voting. The question, options and visibility stay fixed. By default, the results show totals and your own choice. The server stores each vote against an account to enforce one vote per person. Enable **Show who voted for each option** before publishing to show display names to everyone who can read the conversation.
- **Schedule message** starts with the text in the composer. Choose a time on your device within the next 30 days. Only text is included. Each account can have up to 50 pending messages. Reopen this panel in the same conversation to review or cancel your messages. The server stores the time in UTC and can deliver while the client is offline.
- The delivery worker checks due messages every three seconds, including overdue messages after a restart. It checks access again before publishing. Failed permission checks prevent delivery. Authors can dismiss failed items when they have access to the conversation. Cancellation and publication take an exclusive lock on the same item. A completed send cannot be cancelled.

## Community notifications

Open the notification bell in a text channel to set your personal community default. Choose all messages, mentions and replies, or quiet. Channels, threads and forum topics inherit this setting unless you select a different mode for that conversation. Previously saved choices remain explicit overrides. Choose **Use community default** to remove an override. The initial setting for communities is mentions and replies. Direct and group chats keep separate preferences. These settings affect in-app notices and leave unread counts unchanged.
