import type { VoiceClient } from './VoiceClient';

/**
 * One-click voice entry used by the sidebar and the voice page: joins the channel,
 * or moves there from another community voice channel. A personal call is never ended implicitly.
 */
export async function enterVoiceChannel(client: VoiceClient, community: string, channel: string, label: string, guestPage = false) {
  const current = client.snapshot();
  if (current.call || (current.community === community && current.channel === channel)) return;
  if (current.status === 'Joining' || current.status === 'Leaving') return;
  if (current.community) await client.leave();
  if (!client.snapshot().community && !client.snapshot().call) await client.join(community, label, true, channel, guestPage);
}
